package domain

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

var (
	ErrInvitationNotFound      = errors.New("invitation not found")
	ErrDuplicateInvitation     = errors.New("duplicate invitation keys for company")
	ErrInvalidInvitationInput  = errors.New("invalid invitation input")
	ErrActivationInvalid       = errors.New("activation details could not be verified")
	ErrActivationLocked        = errors.New("too many failed activation attempts")
	ErrSubmissionNotFound      = errors.New("onboarding submission not found")
	ErrInvalidTransition       = errors.New("invalid onboarding status transition")
)

type NationalIDType string

const (
	IDTypeSaudiNationalID NationalIDType = "SaudiNationalID"
	IDTypeIqama           NationalIDType = "Iqama"
	IDTypePassport        NationalIDType = "Passport"
)

type InvitationStatus string

const (
	StatusInvited          InvitationStatus = "Invited"
	StatusVerified         InvitationStatus = "Verified"
	StatusSubmitted        InvitationStatus = "Submitted"
	StatusChangesRequested InvitationStatus = "ChangesRequested"
	StatusApproved         InvitationStatus = "Approved"
	StatusRejected         InvitationStatus = "Rejected"
	StatusRevoked          InvitationStatus = "Revoked"
	StatusExpired          InvitationStatus = "Expired"
)

type Invitation struct {
	ID                  string           `json:"id"`
	CompanyID           string           `json:"companyId"`
	EmailNormalized     string           `json:"emailNormalized"`
	MobileE164          string           `json:"mobileE164"`
	NationalIDType      NationalIDType   `json:"nationalIdType"`
	NationalIDEncrypted string           `json:"-"`
	NationalIDMasked    string           `json:"nationalIdMasked"`
	CompositeKeyHash    string           `json:"compositeKeyHash"`
	FullName            string           `json:"fullName,omitempty"`
	Department          string           `json:"department,omitempty"`
	WorkSiteID          string           `json:"workSiteId,omitempty"`
	ManagerID           string           `json:"managerId,omitempty"`
	JoiningDate         string           `json:"joiningDate,omitempty"`
	Status              InvitationStatus `json:"status"`
	ExpiresAtUTC        time.Time        `json:"expiresAtUtc"`
	ResentCount         int              `json:"resentCount"`
	CreatedBy           string           `json:"createdBy"`
	CreatedAtUTC        time.Time        `json:"createdAtUtc"`
	UpdatedAtUTC        time.Time        `json:"updatedAtUtc"`
}

type ActivationTicket struct {
	ID             string     `json:"id"`
	CompanyID      string     `json:"companyId"`
	InvitationID   string     `json:"invitationId"`
	CodeHash       string     `json:"-"`
	CodeLast4      string     `json:"codeLast4"`
	Attempts       int        `json:"attempts"`
	MaxAttempts    int        `json:"maxAttempts"`
	ExpiresAtUTC   time.Time  `json:"expiresAtUtc"`
	UsedAtUTC      *time.Time `json:"usedAtUtc,omitempty"`
	InvalidatedUTC *time.Time `json:"invalidatedAtUtc,omitempty"`
	CreatedAtUTC   time.Time  `json:"createdAtUtc"`
}

type EmergencyContact struct {
	Name     string `json:"name"`
	Relation string `json:"relation"`
	Phone    string `json:"phone"`
}

type UploadedFileMeta struct {
	FileID      string `json:"fileId"`
	FileName    string `json:"fileName"`
	ContentType string `json:"contentType"`
	SizeBytes   int64  `json:"sizeBytes"`
}

type OnboardingSubmission struct {
	ID               string            `json:"id"`
	CompanyID        string            `json:"companyId"`
	InvitationID     string            `json:"invitationId"`
	ConsentAccepted  bool              `json:"consentAccepted"`
	ConsentAtUTC     *time.Time        `json:"consentAtUtc,omitempty"`
	FullNameEN       string            `json:"fullNameEn"`
	FullNameAR       string            `json:"fullNameAr,omitempty"`
	Nationality      string            `json:"nationality,omitempty"`
	DateOfBirth      string            `json:"dateOfBirth,omitempty"`
	Gender           string            `json:"gender,omitempty"`
	Address          string            `json:"address,omitempty"`
	Department       string            `json:"department,omitempty"`
	JobTitle         string            `json:"jobTitle,omitempty"`
	WorkSiteID       string            `json:"workSiteId,omitempty"`
	ManagerID        string            `json:"managerId,omitempty"`
	JoiningDate      string            `json:"joiningDate,omitempty"`
	EmergencyContact EmergencyContact  `json:"emergencyContact"`
	CustomFields     map[string]string `json:"customFields,omitempty"`
	PhotoFile        *UploadedFileMeta `json:"photoFile,omitempty"`
	IDDocumentFile   *UploadedFileMeta `json:"idDocumentFile,omitempty"`
	ReviewerComment  string            `json:"reviewerComment,omitempty"`
	ReviewedBy       string            `json:"reviewedBy,omitempty"`
	ReviewedAtUTC    *time.Time        `json:"reviewedAtUtc,omitempty"`
	SubmittedAtUTC   *time.Time        `json:"submittedAtUtc,omitempty"`
	UpdatedAtUTC     time.Time         `json:"updatedAtUtc"`
}

type ImportRowResult struct {
	RowNumber int    `json:"rowNumber"`
	Email     string `json:"email,omitempty"`
	Mobile    string `json:"mobile,omitempty"`
	Status    string `json:"status"` // imported | error
	Error     string `json:"error,omitempty"`
	ID        string `json:"id,omitempty"`
}

var (
	reEmail       = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
	reSaudiID     = regexp.MustCompile(`^1\d{9}$`)
	reIqamaID     = regexp.MustCompile(`^2\d{9}$`)
	rePassportID  = regexp.MustCompile(`^[A-Z0-9]{5,20}$`)
	reNonDigit    = regexp.MustCompile(`\D+`)
)

func NormalizeEmail(raw string) (string, error) {
	clean := strings.ToLower(strings.TrimSpace(raw))
	if !reEmail.MatchString(clean) {
		return "", fmt.Errorf("invalid email address")
	}
	return clean, nil
}

// NormalizeMobileE164 converts common Saudi / GCC / international phone formats into strict +<digits> E.164.
func NormalizeMobileE164(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	digits := reNonDigit.ReplaceAllString(trimmed, "")
	if strings.HasPrefix(trimmed, "00") && len(digits) > 2 {
		digits = digits[2:]
	} else if strings.HasPrefix(trimmed, "05") && len(digits) == 10 {
		digits = "966" + digits[1:]
	} else if strings.HasPrefix(trimmed, "5") && len(digits) == 9 {
		digits = "966" + digits
	}
	if len(digits) < 8 || len(digits) > 15 {
		return "", fmt.Errorf("invalid E.164 mobile number")
	}
	return "+" + digits, nil
}

func NormalizeAndValidateNationalID(idType NationalIDType, raw string) (string, error) {
	clean := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(raw), " ", ""))
	clean = strings.ReplaceAll(clean, "-", "")
	switch idType {
	case IDTypeSaudiNationalID:
		if !reSaudiID.MatchString(clean) {
			return "", fmt.Errorf("Saudi National ID must be 10 digits starting with 1")
		}
		return clean, nil
	case IDTypeIqama:
		if !reIqamaID.MatchString(clean) {
			return "", fmt.Errorf("Iqama number must be 10 digits starting with 2")
		}
		return clean, nil
	case IDTypePassport:
		if !rePassportID.MatchString(clean) {
			return "", fmt.Errorf("passport must be 5 to 20 alphanumeric characters")
		}
		return clean, nil
	default:
		return "", fmt.Errorf("nationalIdType must be SaudiNationalID, Iqama, or Passport")
	}
}

func ComputeCompositeKeyHash(keyMaterial []byte, companyID, emailNorm, mobileE164, idNorm string) string {
	mac := hmac.New(sha256.New, keyMaterial)
	mac.Write([]byte(companyID + "|" + emailNorm + "|" + mobileE164 + "|" + idNorm))
	return hex.EncodeToString(mac.Sum(nil))
}

func FormatEmployeeCode(pattern string, seq int, now time.Time) string {
	clean := strings.TrimSpace(pattern)
	if clean == "" {
		clean = "EMP-{SEQ4}"
	}
	out := strings.ReplaceAll(clean, "{YYYY}", fmt.Sprintf("%04d", now.UTC().Year()))
	out = strings.ReplaceAll(out, "{SEQ4}", fmt.Sprintf("%04d", seq))
	out = strings.ReplaceAll(out, "{SEQ3}", fmt.Sprintf("%03d", seq))
	out = strings.ReplaceAll(out, "{SEQ}", fmt.Sprintf("%d", seq))
	return out
}
