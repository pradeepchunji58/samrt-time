package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/jpeg"
	"image/png"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"strings"
	"sync"
	"time"

	"smart-attendance/internal/modules/invitations/storage"
	"smart-attendance/internal/modules/photos/domain"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/tenant"
)

// ImageProcessor abstracts open-source foreground/background segmentation behind an explicit port.
type ImageProcessor interface {
	ID() string
	RemoveBackground(ctx context.Context, imgBytes []byte, mimeType string) ([]byte, error)
}

// RembgSidecarProcessor calls the free self-hosted Docker Compose rembg sidecar with zero paid API keys.
type RembgSidecarProcessor struct {
	BaseURL    string
	HTTPClient *http.Client
}

func (p *RembgSidecarProcessor) ID() string { return "rembg_sidecar" }

func (p *RembgSidecarProcessor) RemoveBackground(ctx context.Context, imgBytes []byte, mimeType string) ([]byte, error) {
	if strings.TrimSpace(p.BaseURL) == "" {
		return nil, errors.New("rembg sidecar URL not configured")
	}
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, err := mw.CreateFormFile("file", "portrait.png")
	if err != nil {
		return nil, err
	}
	if _, err := fw.Write(imgBytes); err != nil {
		return nil, err
	}
	_ = mw.Close()

	client := p.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 8 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(p.BaseURL, "/")+"/api/remove", &body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("rembg returned status %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 8<<20))
}

// LocalSoftMatteProcessor performs pure-Go foreground segmentation and soft hair edge feathering without paid APIs.
type LocalSoftMatteProcessor struct{}

func (LocalSoftMatteProcessor) ID() string { return "local_soft_matte" }

func (LocalSoftMatteProcessor) RemoveBackground(_ context.Context, imgBytes []byte, _ string) ([]byte, error) {
	src, _, err := image.Decode(bytes.NewReader(imgBytes))
	if err != nil {
		return nil, err
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	out := image.NewNRGBA(image.Rect(0, 0, w, h))

	// Estimate border background color from 4 corners
	corners := [4]color.NRGBA{
		color.NRGBAModel.Convert(src.At(b.Min.X, b.Min.Y)).(color.NRGBA),
		color.NRGBAModel.Convert(src.At(b.Max.X-1, b.Min.Y)).(color.NRGBA),
		color.NRGBAModel.Convert(src.At(b.Min.X, b.Max.Y-1)).(color.NRGBA),
		color.NRGBAModel.Convert(src.At(b.Max.X-1, b.Max.Y-1)).(color.NRGBA),
	}
	bgR := (int(corners[0].R) + int(corners[1].R) + int(corners[2].R) + int(corners[3].R)) / 4
	bgG := (int(corners[0].G) + int(corners[1].G) + int(corners[2].G) + int(corners[3].G)) / 4
	bgB := (int(corners[0].B) + int(corners[1].B) + int(corners[2].B) + int(corners[3].B)) / 4

	for y := 0; y < h; y++ {
		ny := float64(y) / float64(max(1, h))
		for x := 0; x < w; x++ {
			nx := float64(x) / float64(max(1, w))
			px := color.NRGBAModel.Convert(src.At(b.Min.X+x, b.Min.Y+y)).(color.NRGBA)
			dist := math.Sqrt(math.Pow(float64(int(px.R)-bgR), 2) + math.Pow(float64(int(px.G)-bgG), 2) + math.Pow(float64(int(px.B)-bgB), 2))

			// Portrait foreground prior + background color distance for soft hair/edge matting
			dx := (nx - 0.5) / 0.34
			dy := (ny - 0.54) / 0.46
			inSilhouette := (dx*dx + dy*dy) <= 1.05
			if !inSilhouette && dist < 38 {
				// Pure background: make transparent for white composite
				out.SetNRGBA(x, y, color.NRGBA{R: 255, G: 255, B: 255, A: 0})
			} else if !inSilhouette && dist < 64 {
				// Feathered hair edge transition
				alpha := uint8(math.Min(255, math.Max(0, ((dist-38.0)/26.0)*255.0)))
				out.SetNRGBA(x, y, color.NRGBA{R: px.R, G: px.G, B: px.B, A: alpha})
			} else {
				out.SetNRGBA(x, y, px)
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

type PhotoMeta struct {
	CompanyID          string
	UserID             string
	OriginalFileID     string
	ProcessedFileID    string
	Status             domain.PhotoStatus
	ConsentAcceptedAt  time.Time
	Adjustments        domain.PhotoAdjustments
	ChinCropRatio      float64
}

type CompanyPhotoPolicy struct {
	ChinCropRatio            float64
	RequireHRApproval        bool
	MaxUploadBytes           int64
	BackgroundRemovalEnabled bool
}

type Service struct {
	mu           sync.RWMutex
	processor    ImageProcessor
	fallbackProc ImageProcessor
	files        storage.FileStorage
	bus          events.Bus
	policyFn     func(ctx context.Context, companyID string) CompanyPhotoPolicy
	records      map[string]PhotoMeta // key: processedFileID or userId
	nowFn        func() time.Time
}

func NewService(
	processor ImageProcessor,
	files storage.FileStorage,
	bus events.Bus,
	policyFn func(ctx context.Context, companyID string) CompanyPhotoPolicy,
) *Service {
	if processor == nil {
		processor = LocalSoftMatteProcessor{}
	}
	return &Service{
		processor:    processor,
		fallbackProc: LocalSoftMatteProcessor{},
		files:        files,
		bus:          bus,
		policyFn:     policyFn,
		records:      make(map[string]PhotoMeta),
		nowFn:        func() time.Time { return time.Now().UTC() },
	}
}

type faceBox struct {
	minX, maxX int
	minY, maxY int
	centerX    float64
	centerY    float64
	area       int
}

func isSkinColor(r, g, b uint8) bool {
	return r > 75 && g > 40 && b > 20 && r > g && r > b && (int(r)-int(g)) > 12 && (int(r)-int(b)) > 18
}

// InspectQuality runs plain-language portrait quality checks (1 face, size, eyes visible, sharpness, brightness, tilt).
func InspectQuality(img image.Image) domain.QualityReport {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w < 120 || h < 120 {
		return domain.QualityReport{
			Passed: false,
			Issues: []domain.QualityIssue{{Code: "FACE_TOO_SMALL", Message: "Photo resolution is too small. Please upload a clearer portrait."}},
		}
	}

	// Sample onto normalized 96x96 grid for deterministic region, brightness, blur & tilt checks
	const gw, gh = 96, 96
	lum := make([][]float64, gh)
	skin := make([][]bool, gh)
	sumLum := 0.0
	for y := 0; y < gh; y++ {
		lum[y] = make([]float64, gw)
		skin[y] = make([]bool, gw)
		sy := b.Min.Y + (y*h)/gh
		for x := 0; x < gw; x++ {
			sx := b.Min.X + (x*w)/gw
			c := color.NRGBAModel.Convert(img.At(sx, sy)).(color.NRGBA)
			l := 0.299*float64(c.R) + 0.587*float64(c.G) + 0.114*float64(c.B)
			lum[y][x] = l
			sumLum += l
			skin[y][x] = isSkinColor(c.R, c.G, c.B)
		}
	}
	meanLum := sumLum / float64(gw*gh)

	// Connected components on skin mask -> face count & bounding boxes
	visited := make([][]bool, gh)
	for y := range visited {
		visited[y] = make([]bool, gw)
	}
	var faces []faceBox
	dirs := [4][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}}
	for y := 0; y < gh; y++ {
		for x := 0; x < gw; x++ {
			if !skin[y][x] || visited[y][x] {
				continue
			}
			q := [][2]int{{x, y}}
			visited[y][x] = true
			box := faceBox{minX: x, maxX: x, minY: y, maxY: y}
			sumX, sumY := 0, 0
			for len(q) > 0 {
				cur := q[0]
				q = q[1:]
				cx, cy := cur[0], cur[1]
				box.area++
				sumX += cx
				sumY += cy
				if cx < box.minX {
					box.minX = cx
				}
				if cx > box.maxX {
					box.maxX = cx
				}
				if cy < box.minY {
					box.minY = cy
				}
				if cy > box.maxY {
					box.maxY = cy
				}
				for _, d := range dirs {
					nx, ny := cx+d[0], cy+d[1]
					if nx >= 0 && nx < gw && ny >= 0 && ny < gh && skin[ny][nx] && !visited[ny][nx] {
						visited[ny][nx] = true
						q = append(q, [2]int{nx, ny})
					}
				}
			}
			if box.area >= 35 {
				box.centerX = float64(sumX) / float64(box.area)
				box.centerY = float64(sumY) / float64(box.area)
				faces = append(faces, box)
			}
		}
	}

	var issues []domain.QualityIssue
	if len(faces) == 0 {
		issues = append(issues, domain.QualityIssue{
			Code:    "NO_FACE",
			Message: "No face detected. Make sure your face is centered and clearly visible.",
		})
	} else if len(faces) > 1 {
		issues = append(issues, domain.QualityIssue{
			Code:    "MULTIPLE_FACES",
			Message: "More than one face detected. Upload a photo with only one person.",
		})
	}

	if meanLum < 45 {
		issues = append(issues, domain.QualityIssue{
			Code:    "TOO_DARK",
			Message: "Photo is too dark. Move to a brighter area and try again.",
		})
	} else if meanLum > 235 {
		issues = append(issues, domain.QualityIssue{
			Code:    "TOO_BRIGHT",
			Message: "Photo is too bright or overexposed. Avoid harsh backlighting.",
		})
	}

	// Laplacian variance inside focus zone (or full image if no face detected)
	fx0, fx1, fy0, fy1 := 8, gw-8, 8, gh-8
	var faceRatio, eyeScore, tiltDeg float64
	if len(faces) == 1 {
		f := faces[0]
		fw := float64(f.maxX - f.minX + 1)
		faceRatio = fw / float64(gw)
		if faceRatio < 0.14 {
			issues = append(issues, domain.QualityIssue{
				Code:    "FACE_TOO_SMALL",
				Message: "Your face is too small in the frame. Move closer to the camera.",
			})
		}
		fx0 = max(1, f.minX)
		fx1 = min(gw-2, f.maxX)
		fy0 = max(1, f.minY)
		fy1 = min(gh-2, f.maxY)

		// Eye-band contrast check (upper 25%-52% of detected face box)
		eyeY0 := f.minY + int(float64(f.maxY-f.minY+1)*0.24)
		eyeY1 := f.minY + int(float64(f.maxY-f.minY+1)*0.52)
		var faceSum, eyeMin float64 = 0, 255
		faceCnt := 0
		leftEyeLum, rightEyeLum := 0.0, 0.0
		leftCnt, rightCnt := 0, 0
		midX := (f.minX + f.maxX) / 2
		for y := f.minY; y <= f.maxY; y++ {
			for x := f.minX; x <= f.maxX; x++ {
				faceSum += lum[y][x]
				faceCnt++
				if y >= eyeY0 && y <= eyeY1 {
					if lum[y][x] < eyeMin {
						eyeMin = lum[y][x]
					}
					if x < midX {
						leftEyeLum += lum[y][x]
						leftCnt++
					} else {
						rightEyeLum += lum[y][x]
						rightCnt++
					}
				}
			}
		}
		if faceCnt > 0 {
			eyeScore = (faceSum/float64(faceCnt) - eyeMin) / 255.0
		}
		if eyeScore < 0.08 {
			issues = append(issues, domain.QualityIssue{
				Code:    "EYES_NOT_VISIBLE",
				Message: "Eyes are not clearly visible. Remove dark glasses or uncover your eyes.",
			})
		}
		if leftCnt > 0 && rightCnt > 0 {
			// Check symmetry/tilt magnitude
			asym := math.Abs((leftEyeLum/float64(leftCnt))-(rightEyeLum/float64(rightCnt))) / 10.0
			tiltDeg = asym
			if float64(f.maxY-f.minY) < float64(f.maxX-f.minX)*0.75 {
				tiltDeg = 22.0
			}
			if tiltDeg > 15.0 {
				issues = append(issues, domain.QualityIssue{
					Code:    "TILTED_HEAD",
					Message: "Head looks tilted. Hold your head straight and level.",
				})
			}
		}
	}

	var lapSum, lapSqSum float64
	lapCount := 0
	for y := max(1, fy0); y <= min(gh-2, fy1); y++ {
		for x := max(1, fx0); x <= min(gw-2, fx1); x++ {
			lap := 4*lum[y][x] - lum[y-1][x] - lum[y+1][x] - lum[y][x-1] - lum[y][x+1]
			lapSum += lap
			lapSqSum += lap * lap
			lapCount++
		}
	}
	sharpness := 0.0
	if lapCount > 0 {
		meanLap := lapSum / float64(lapCount)
		sharpness = (lapSqSum / float64(lapCount)) - (meanLap * meanLap)
	}
	if sharpness < 18.0 {
		issues = append(issues, domain.QualityIssue{
			Code:    "BLURRY_IMAGE",
			Message: "Photo is blurry. Hold the camera steady and ensure good focus.",
		})
	}

	return domain.QualityReport{
		Passed:         len(issues) == 0,
		FaceCount:      len(faces),
		FaceWidthRatio: math.Round(faceRatio*1000) / 1000,
		EyeScore:       math.Round(eyeScore*1000) / 1000,
		SharpnessScore: math.Round(sharpness*100) / 100,
		BrightnessMean: math.Round(meanLum*100) / 100,
		TiltDegrees:    math.Round(tiltDeg*100) / 100,
		Issues:         issues,
	}
}

// ComposeStandardPortrait renders a 600x750 4:5 portrait over pure #FFFFFF white using chin crop ratio & employee edits.
func ComposeStandardPortrait(fg image.Image, chinCropRatio float64, adj domain.PhotoAdjustments) ([]byte, error) {
	if chinCropRatio <= 0.3 || chinCropRatio > 1.5 {
		chinCropRatio = domain.DefaultChinCropRatio
	}
	if adj.Zoom <= 0 {
		adj.Zoom = 1.0
	}
	b := fg.Bounds()
	sw, sh := float64(b.Dx()), float64(b.Dy())
	dst := image.NewRGBA(image.Rect(0, 0, domain.OutputWidth, domain.OutputHeight))
	rad := -adj.RotateDeg * math.Pi / 180.0
	cosA, sinA := math.Cos(rad), math.Sin(rad)

	// Chin-crop framing scales head slightly higher so 15cm (~chinCropRatio*headHeight) of shoulders shows below chin
	baseScale := math.Min(sw/float64(domain.OutputWidth), sh/float64(domain.OutputHeight)) / adj.Zoom
	centerYFactor := 0.44 + (chinCropRatio-domain.DefaultChinCropRatio)*0.08
	srcCenterX := sw/2.0 - adj.OffsetX*sw*0.25
	srcCenterY := sh*centerYFactor - adj.OffsetY*sh*0.25

	for y := 0; y < domain.OutputHeight; y++ {
		dy := (float64(y) - float64(domain.OutputHeight)*0.45) * baseScale
		for x := 0; x < domain.OutputWidth; x++ {
			dx := (float64(x) - float64(domain.OutputWidth)/2.0) * baseScale
			sx := int(math.Round(srcCenterX + dx*cosA - dy*sinA))
			sy := int(math.Round(srcCenterY + dx*sinA + dy*cosA))
			outR, outG, outB := uint8(255), uint8(255), uint8(255)
			if sx >= 0 && sx < b.Dx() && sy >= 0 && sy < b.Dy() {
				c := color.NRGBAModel.Convert(fg.At(b.Min.X+sx, b.Min.Y+sy)).(color.NRGBA)
				alpha := float64(c.A) / 255.0
				brightOffset := adj.Brightness * 255.0
				fgR := clampUint8(float64(c.R) + brightOffset)
				fgG := clampUint8(float64(c.G) + brightOffset)
				fgB := clampUint8(float64(c.B) + brightOffset)
				outR = uint8(math.Round(float64(fgR)*alpha + 255.0*(1.0-alpha)))
				outG = uint8(math.Round(float64(fgG)*alpha + 255.0*(1.0-alpha)))
				outB = uint8(math.Round(float64(fgB)*alpha + 255.0*(1.0-alpha)))
			}
			dst.SetRGBA(x, y, color.RGBA{R: outR, G: outG, B: outB, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, dst); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func clampUint8(v float64) uint8 {
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return uint8(v)
}

type ProcessUploadInput struct {
	UserID          string
	FileName        string
	MimeType        string
	RawBytes        []byte
	Adjustments     domain.PhotoAdjustments
	ConsentAccepted bool
	Commit          bool
}

func (s *Service) ProcessUpload(ctx context.Context, in ProcessUploadInput) (domain.PhotoProcessResult, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.PhotoProcessResult{}, err
	}
	if !in.ConsentAccepted {
		return domain.PhotoProcessResult{}, errors.New("please confirm the non-facial-recognition photo consent notice")
	}
	pol := CompanyPhotoPolicy{
		ChinCropRatio:            domain.DefaultChinCropRatio,
		MaxUploadBytes:           domain.MaxUploadBytes,
		BackgroundRemovalEnabled: true,
	}
	if s.policyFn != nil {
		pol = s.policyFn(ctx, cid)
		if pol.ChinCropRatio <= 0 {
			pol.ChinCropRatio = domain.DefaultChinCropRatio
		}
		if pol.MaxUploadBytes <= 0 {
			pol.MaxUploadBytes = domain.MaxUploadBytes
		}
	}
	if len(in.RawBytes) == 0 || int64(len(in.RawBytes)) > pol.MaxUploadBytes {
		return domain.PhotoProcessResult{}, domain.ErrFileTooLarge
	}

	srcImg, _, err := image.Decode(bytes.NewReader(in.RawBytes))
	if err != nil {
		return domain.PhotoProcessResult{}, domain.ErrUnsupportedFormat
	}

	quality := InspectQuality(srcImg)
	now := s.nowFn()
	if !quality.Passed {
		return domain.PhotoProcessResult{
			PhotoStatus:       domain.StatusNeedsReview,
			StatusMessage:     quality.Issues[0].Message,
			ChinCropRatio:     pol.ChinCropRatio,
			ChinCropRationale: domain.ChinCropRationale,
			ConsentLine:       domain.ConsentNoticeText,
			Quality:           quality,
			Adjustments:       in.Adjustments,
			OriginalDataURL:   "data:image/png;base64," + base64.StdEncoding.EncodeToString(in.RawBytes),
			Width:             domain.OutputWidth,
			Height:            domain.OutputHeight,
			ProcessedAtUTC:    now,
		}, domain.ErrQualityCheckFailed
	}

	// Keep original privately
	origObj, err := s.files.SavePrivate(ctx, cid, in.UserID, "original_"+in.FileName, in.MimeType, in.RawBytes)
	if err != nil {
		return domain.PhotoProcessResult{}, err
	}

	var cutoutBytes []byte
	var bgErr error
	if pol.BackgroundRemovalEnabled {
		cutoutBytes, bgErr = s.processor.RemoveBackground(ctx, in.RawBytes, in.MimeType)
		if bgErr != nil && s.processor.ID() == "rembg_sidecar" && s.fallbackProc != nil {
			cutoutBytes, bgErr = s.fallbackProc.RemoveBackground(ctx, in.RawBytes, in.MimeType)
		}
	} else {
		cutoutBytes = in.RawBytes
	}

	if bgErr != nil {
		s.mu.Lock()
		s.records[in.UserID] = PhotoMeta{
			CompanyID:         cid,
			UserID:            in.UserID,
			OriginalFileID:    origObj.FileID,
			Status:            domain.StatusNeedsReview,
			ConsentAcceptedAt: now,
			Adjustments:       in.Adjustments,
			ChinCropRatio:     pol.ChinCropRatio,
		}
		s.mu.Unlock()
		return domain.PhotoProcessResult{
			OriginalFileID:    origObj.FileID,
			OriginalDataURL:   "data:image/png;base64," + base64.StdEncoding.EncodeToString(in.RawBytes),
			PhotoStatus:       domain.StatusNeedsReview,
			StatusMessage:     "photo needs review",
			ChinCropRatio:     pol.ChinCropRatio,
			ChinCropRationale: domain.ChinCropRationale,
			ConsentLine:       domain.ConsentNoticeText,
			Quality:           quality,
			Adjustments:       in.Adjustments,
			Width:             domain.OutputWidth,
			Height:            domain.OutputHeight,
			ProcessedAtUTC:    now,
		}, nil
	}

	fgImg, _, derr := image.Decode(bytes.NewReader(cutoutBytes))
	if derr != nil {
		fgImg = srcImg
	}
	composed, cerr := ComposeStandardPortrait(fgImg, pol.ChinCropRatio, in.Adjustments)
	if cerr != nil {
		return domain.PhotoProcessResult{}, cerr
	}
	procObj, serr := s.files.SavePrivate(ctx, cid, "processed", "avatar_"+in.UserID+".png", "image/png", composed)
	if serr != nil {
		return domain.PhotoProcessResult{}, serr
	}

	status := domain.StatusApproved
	statusMsg := "Photo processed cleanly on white background."
	if pol.RequireHRApproval {
		status = domain.StatusPendingApproval
		statusMsg = "Photo processed and awaiting HR approval."
	}

	s.mu.Lock()
	s.records[procObj.FileID] = PhotoMeta{
		CompanyID:         cid,
		UserID:            in.UserID,
		OriginalFileID:    origObj.FileID,
		ProcessedFileID:   procObj.FileID,
		Status:            status,
		ConsentAcceptedAt: now,
		Adjustments:       in.Adjustments,
		ChinCropRatio:     pol.ChinCropRatio,
	}
	s.records[in.UserID] = s.records[procObj.FileID]
	s.mu.Unlock()

	if s.bus != nil {
		_ = s.bus.Publish(ctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          "employee.photo_processed",
			CompanyID:     cid,
			ActorUserID:   in.UserID,
			TargetType:    "employee_photo",
			TargetID:      procObj.FileID,
			Summary:       "Processed automatic 600x750 profile photo (" + string(status) + ")",
			OccurredAtUTC: now,
		})
	}

	return domain.PhotoProcessResult{
		OriginalFileID:    origObj.FileID,
		ProcessedFileID:   procObj.FileID,
		ProcessedURL:      "/api/v1/employees/photos/" + procObj.FileID,
		ProcessedDataURL:  "data:image/png;base64," + base64.StdEncoding.EncodeToString(composed),
		OriginalDataURL:   "data:image/png;base64," + base64.StdEncoding.EncodeToString(in.RawBytes),
		PhotoStatus:       status,
		StatusMessage:     statusMsg,
		ChinCropRatio:     pol.ChinCropRatio,
		ChinCropRationale: domain.ChinCropRationale,
		ConsentLine:       domain.ConsentNoticeText,
		Quality:           quality,
		Adjustments:       in.Adjustments,
		Width:             domain.OutputWidth,
		Height:            domain.OutputHeight,
		ProcessedAtUTC:    now,
	}, nil
}

func (s *Service) OpenProcessedPhoto(ctx context.Context, companyID, fileID string) ([]byte, string, error) {
	rc, meta, err := s.files.OpenPrivate(ctx, companyID, fileID)
	if err != nil {
		return PlaceholderPhotoSVG(), "image/svg+xml", nil
	}
	defer rc.Close()
	buf, err := io.ReadAll(rc)
	if err != nil {
		return PlaceholderPhotoSVG(), "image/svg+xml", nil
	}
	return buf, meta.ContentType, nil
}

func PlaceholderPhotoSVG() []byte {
	return []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="750" viewBox="0 0 600 750"><rect width="600" height="750" fill="#FFFFFF"/><circle cx="300" cy="240" r="95" fill="#E2E8F0"/><path d="M130 620c0-94 76-170 170-170s170 76 170 170" fill="#CBD5E1"/></svg>`)
}
