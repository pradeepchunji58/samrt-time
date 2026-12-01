package domain

import "time"

type Greeting struct {
	ID           string    `json:"id"`
	CompanyID    string    `json:"companyId"`
	Message      string    `json:"message"`
	CreatedBy    string    `json:"createdBy"`
	CreatedAtUTC time.Time `json:"createdAtUtc"`
}
