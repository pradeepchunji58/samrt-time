package domain

import (
	"errors"
	"time"

	"smart-attendance/internal/platform/security"
)

var (
	ErrEmployeeNotFound = errors.New("employee not found")
	ErrInvalidEmployee  = errors.New("invalid employee parameters or missing consent")
	ErrDuplicatePII     = errors.New("employee with this national ID or email already exists in company")
)

type Employee struct {
	ID                   string
	CompanyID            string
	UserID               string
	EmployeeCode         string
	FullName             string
	FullNameAR           string
	Email                string
	Role                 security.Role
	Department           string
	WorkSiteID           string
	ManagerID            string
	JoiningDate          string
	ShiftID              string
	GeofenceZoneID       string
	NationalIDEncrypted  string
	NationalIDHash       string
	NationalIDMasked     string
	MobileEncrypted      string
	MobileHash           string
	MobileMasked         string
	ConsentRecordedAtUTC time.Time
	ConsentVersion       string
	RetentionUntilUTC    time.Time
	Active               bool
	CreatedAtUTC         time.Time
}

type EmployeeDTO struct {
	ID                   string        `json:"id"`
	CompanyID            string        `json:"companyId"`
	UserID               string        `json:"userId"`
	EmployeeCode         string        `json:"employeeCode,omitempty"`
	FullName             string        `json:"fullName"`
	FullNameAR           string        `json:"fullNameAr,omitempty"`
	Email                string        `json:"email"`
	Role                 security.Role `json:"role"`
	Department           string        `json:"department"`
	WorkSiteID           string        `json:"workSiteId"`
	ManagerID            string        `json:"managerId,omitempty"`
	JoiningDate          string        `json:"joiningDate,omitempty"`
	ShiftID              string        `json:"shiftId,omitempty"`
	GeofenceZoneID       string        `json:"geofenceZoneId,omitempty"`
	NationalIDMasked     string        `json:"nationalIdMasked"`
	MobileMasked         string        `json:"mobileMasked"`
	ConsentRecordedAtUTC time.Time     `json:"consentRecordedAtUtc"`
	ConsentVersion       string        `json:"consentVersion"`
	RetentionUntilUTC    time.Time     `json:"retentionUntilUtc"`
	Active               bool          `json:"active"`
}

func (e Employee) ToDTO() EmployeeDTO {
	return EmployeeDTO{
		ID:                   e.ID,
		CompanyID:            e.CompanyID,
		UserID:               e.UserID,
		EmployeeCode:         e.EmployeeCode,
		FullName:             e.FullName,
		FullNameAR:           e.FullNameAR,
		Email:                e.Email,
		Role:                 e.Role,
		Department:           e.Department,
		WorkSiteID:           e.WorkSiteID,
		ManagerID:            e.ManagerID,
		JoiningDate:          e.JoiningDate,
		ShiftID:              e.ShiftID,
		GeofenceZoneID:       e.GeofenceZoneID,
		NationalIDMasked:     e.NationalIDMasked,
		MobileMasked:         e.MobileMasked,
		ConsentRecordedAtUTC: e.ConsentRecordedAtUTC,
		ConsentVersion:       e.ConsentVersion,
		RetentionUntilUTC:    e.RetentionUntilUTC,
		Active:               e.Active,
	}
}
