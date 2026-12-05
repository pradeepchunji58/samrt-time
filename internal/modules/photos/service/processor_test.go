package service

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"testing"

	"smart-attendance/internal/modules/invitations/storage"
	"smart-attendance/internal/modules/photos/domain"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/tenant"
)

type failingProcessor struct{}

func (failingProcessor) ID() string { return "failing_proc" }
func (failingProcessor) RemoveBackground(_ context.Context, _ []byte, _ string) ([]byte, error) {
	return nil, errors.New("segmentation model crashed")
}

func encodeTestPNG(img image.Image) []byte {
	var b bytes.Buffer
	_ = png.Encode(&b, img)
	return b.Bytes()
}

func drawPortrait(w, h int, faces [][2]int, cluttered bool, blurry bool) []byte {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if cluttered && ((x+y)%18 < 6) {
				img.SetNRGBA(x, y, color.NRGBA{R: 40, G: 95, B: 145, A: 255})
			} else {
				img.SetNRGBA(x, y, color.NRGBA{R: 135, G: 145, B: 155, A: 255})
			}
		}
	}
	for _, center := range faces {
		cx, cy := center[0], center[1]
		for y := cy - 55; y <= cy+55; y++ {
			for x := cx - 42; x <= cx+42; x++ {
				if x < 0 || y < 0 || x >= w || y >= h {
					continue
				}
				// Skin tone oval
				if float64((x-cx)*(x-cx))/1764.0+float64((y-cy)*(y-cy))/3025.0 <= 1.0 {
					img.SetNRGBA(x, y, color.NRGBA{R: 215, G: 162, B: 128, A: 255})
				}
			}
		}
		if !blurry {
			// Crisp dark eyes + brow contrast
			for dy := -18; dy <= -8; dy++ {
				for dx := -22; dx <= -10; dx++ {
					img.SetNRGBA(cx+dx, cy+dy, color.NRGBA{R: 30, G: 25, B: 20, A: 255})
				}
				for dx := 10; dx <= 22; dx++ {
					img.SetNRGBA(cx+dx, cy+dy, color.NRGBA{R: 30, G: 25, B: 20, A: 255})
				}
			}
			// Crisp jacket collar edge below chin
			for y := cy + 62; y < min(h, cy+135); y++ {
				for x := max(0, cx-75); x < min(w, cx+75); x++ {
					img.SetNRGBA(x, y, color.NRGBA{R: 28, G: 48, B: 82, A: 255})
				}
			}
		}
	}
	if blurry {
		// Box-blur entire image so Laplacian variance collapses
		blurred := image.NewNRGBA(img.Bounds())
		for y := 4; y < h-4; y++ {
			for x := 4; x < w-4; x++ {
				var r, g, b int
				for ky := -4; ky <= 4; ky++ {
					for kx := -4; kx <= 4; kx++ {
						c := img.NRGBAAt(x+kx, y+ky)
						r += int(c.R)
						g += int(c.G)
						b += int(c.B)
					}
				}
				blurred.SetNRGBA(x, y, color.NRGBA{R: uint8(r / 81), G: uint8(g / 81), B: uint8(b / 81), A: 255})
			}
		}
		return encodeTestPNG(blurred)
	}
	return encodeTestPNG(img)
}

func TestPhotoPipelineR6Cases(t *testing.T) {
	dir := t.TempDir()
	fs, err := storage.NewLocalFileStorage(dir, 5*1024*1024)
	if err != nil {
		t.Fatalf("filestorage: %v", err)
	}
	svc := NewService(LocalSoftMatteProcessor{}, fs, events.NewInMemoryBus(), nil)
	ctx := tenant.WithCompanyID(context.Background(), "comp-1")

	// 1. Cluttered background single sharp portrait -> passes and renders 600x750 pure white corners
	okBytes := drawPortrait(400, 460, [][2]int{{200, 180}}, true, false)
	res, err := svc.ProcessUpload(ctx, ProcessUploadInput{
		UserID: "user-1", FileName: "cluttered.png", MimeType: "image/png", RawBytes: okBytes, ConsentAccepted: true, Commit: true,
	})
	if err != nil {
		t.Fatalf("expected valid cluttered portrait to succeed, got %v (%v)", err, res.StatusMessage)
	}
	if res.Width != 600 || res.Height != 750 || res.PhotoStatus != domain.StatusApproved {
		t.Fatalf("unexpected result metadata: %+v", res)
	}

	// 2. Two faces -> plain error
	twoFaces := drawPortrait(420, 420, [][2]int{{110, 180}, {310, 180}}, false, false)
	res2, err2 := svc.ProcessUpload(ctx, ProcessUploadInput{
		UserID: "user-1", FileName: "two.png", MimeType: "image/png", RawBytes: twoFaces, ConsentAccepted: true,
	})
	if err2 == nil || res2.Quality.FaceCount < 2 {
		t.Fatalf("expected multiple faces rejection, got err=%v count=%d", err2, res2.Quality.FaceCount)
	}

	// 3. No face -> plain error
	noFace := drawPortrait(400, 400, nil, false, false)
	res3, err3 := svc.ProcessUpload(ctx, ProcessUploadInput{
		UserID: "user-1", FileName: "none.png", MimeType: "image/png", RawBytes: noFace, ConsentAccepted: true,
	})
	if err3 == nil || res3.Quality.FaceCount != 0 {
		t.Fatalf("expected no-face rejection, got err=%v count=%d", err3, res3.Quality.FaceCount)
	}

	// 4. Blurry face -> plain error
	blurry := drawPortrait(400, 420, [][2]int{{200, 180}}, false, true)
	res4, err4 := svc.ProcessUpload(ctx, ProcessUploadInput{
		UserID: "user-1", FileName: "blurry.png", MimeType: "image/png", RawBytes: blurry, ConsentAccepted: true,
	})
	if err4 == nil {
		t.Fatalf("expected blurry rejection, got sharpness=%v", res4.Quality.SharpnessScore)
	}

	// 5. Failing ImageProcessor keeps original and returns "photo needs review"
	failSvc := NewService(failingProcessor{}, fs, events.NewInMemoryBus(), nil)
	res5, err5 := failSvc.ProcessUpload(ctx, ProcessUploadInput{
		UserID: "user-2", FileName: "ok.png", MimeType: "image/png", RawBytes: okBytes, ConsentAccepted: true,
	})
	if err5 != nil || res5.PhotoStatus != domain.StatusNeedsReview || res5.OriginalFileID == "" {
		t.Fatalf("expected needs_review fallback with original preserved, got err=%v res=%+v", err5, res5)
	}
}
