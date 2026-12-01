package domain

import "time"

type AuditEntry struct {
	ID            string         `json:"id"`
	CompanyID     string         `json:"companyId"`
	ActorUserID   string         `json:"actorUserId"`
	ActorRole     string         `json:"actorRole"`
	Action        string         `json:"action"`
	TargetType    string         `json:"targetType"`
	TargetID      string         `json:"targetId"`
	Summary       string         `json:"summary"`
	Before        map[string]any `json:"before,omitempty"`
	After         map[string]any `json:"after,omitempty"`
	Reason        string         `json:"reason,omitempty"`
	OccurredAtUTC time.Time      `json:"occurredAtUtc"`
}
