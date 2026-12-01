package id

import (
	"fmt"

	"github.com/google/uuid"
)

// NewV7 generates a time-ordered UUIDv7 string for entity primary keys.
func NewV7() (string, error) {
	u, err := uuid.NewV7()
	if err != nil {
		return "", fmt.Errorf("generate uuidv7: %w", err)
	}
	return u.String(), nil
}

// MustNewV7 generates a UUIDv7 string and panics only if CSPRNG fails.
func MustNewV7() string {
	v, err := NewV7()
	if err != nil {
		panic(err)
	}
	return v
}

// IsValid checks whether s is a valid UUIDv7 string.
func IsValid(s string) bool {
	u, err := uuid.Parse(s)
	if err != nil {
		return false
	}
	return u.Version() == 7
}
