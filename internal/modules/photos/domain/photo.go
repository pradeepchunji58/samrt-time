package domain

import (
	"errors"
	"time"
)

const (
	OutputWidth          = 600
	OutputHeight         = 750
	MaxUploadBytes       = 2 * 1024 * 1024
	DefaultChinCropRatio = 0.70
	ChinCropRationale    = "Adult head height averages ~21.5 cm; 15 cm below the chin adds ~0.70x head height to frame neck, shoulders, and upper chest inside a 4:5 portrait."
	ConsentNoticeText    = "This profile photo is used only for employee identification and reports, and is not used for facial recognition."
)

type PhotoStatus string

const (
	StatusApproved        PhotoStatus = "approved"
	StatusPendingApproval PhotoStatus = "pending_approval"
	StatusNeedsReview     PhotoStatus = "needs_review"
)

var (
	ErrFileTooLarge       = errors.New("photo exceeds the 2 MB maximum upload size")
	ErrUnsupportedFormat  = errors.New("please upload a JPEG, PNG, or WebP photo")
	ErrQualityCheckFailed = errors.New("photo failed quality checks")
)

type QualityIssue struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type QualityReport struct {
	Passed         bool           `json:"passed"`
	FaceCount      int            `json:"faceCount"`
	FaceWidthRatio float64        `json:"faceWidthRatio"`
	EyeScore       float64        `json:"eyeScore"`
	SharpnessScore float64        `json:"sharpnessScore"`
	BrightnessMean float64        `json:"brightnessMean"`
	TiltDegrees    float64        `json:"tiltDegrees"`
	Issues         []QualityIssue `json:"issues"`
}

type PhotoAdjustments struct {
	Zoom       float64 `json:"zoom"`       // 1.0 default
	OffsetX    float64 `json:"offsetX"`    // -1.0..1.0 normalized pan
	OffsetY    float64 `json:"offsetY"`    // -1.0..1.0 normalized pan
	RotateDeg  float64 `json:"rotateDeg"`  // -30..30 degrees
	Brightness float64 `json:"brightness"` // -0.4..0.4 delta
}

type PhotoProcessResult struct {
	OriginalFileID    string           `json:"originalFileId"`
	ProcessedFileID   string           `json:"processedFileId,omitempty"`
	ProcessedURL      string           `json:"processedUrl,omitempty"`
	ProcessedDataURL  string           `json:"processedDataUrl,omitempty"`
	OriginalDataURL   string           `json:"originalDataUrl,omitempty"`
	PhotoStatus       PhotoStatus      `json:"photoStatus"`
	StatusMessage     string           `json:"statusMessage"`
	ChinCropRatio     float64          `json:"chinCropRatio"`
	ChinCropRationale string           `json:"chinCropRationale"`
	ConsentLine       string           `json:"consentLine"`
	Quality           QualityReport    `json:"quality"`
	Adjustments       PhotoAdjustments `json:"adjustments"`
	Width             int              `json:"width"`
	Height            int              `json:"height"`
	ProcessedAtUTC    time.Time        `json:"processedAtUtc"`
}
