package events

import (
	"context"
	"strings"
	"sync"
	"time"
)

// DomainEvent is emitted by modules so other modules react without touching each other's collections.
type DomainEvent struct {
	ID            string
	Name          string
	CompanyID     string
	ActorUserID   string
	ActorRole     string
	TargetType    string
	TargetID      string
	Summary       string
	Before        map[string]any
	After         map[string]any
	Reason        string
	OccurredAtUTC time.Time
}

var blockedSnapshotKeys = map[string]struct{}{
	"password":      {},
	"passwordhash":  {},
	"token":         {},
	"accesstoken":   {},
	"refreshtoken":  {},
	"nationalid":    {},
	"mobile":        {},
	"latitude":      {},
	"longitude":     {},
	"location":      {},
	"secret":        {},
}

// RedactSnapshot clones a state map and strips sensitive keys before storing in audit logs.
func RedactSnapshot(in map[string]any) map[string]any {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		norm := strings.ToLower(strings.ReplaceAll(k, "_", ""))
		if _, blocked := blockedSnapshotKeys[norm]; blocked {
			out[k] = "[REDACTED]"
			continue
		}
		out[k] = v
	}
	return out
}

type Handler func(ctx context.Context, event DomainEvent) error

type Bus interface {
	Publish(ctx context.Context, event DomainEvent) error
	Subscribe(eventName string, handler Handler)
}

type InMemoryBus struct {
	mu       sync.RWMutex
	handlers map[string][]Handler
}

func NewInMemoryBus() *InMemoryBus {
	return &InMemoryBus{handlers: make(map[string][]Handler)}
}

func (b *InMemoryBus) Subscribe(eventName string, handler Handler) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.handlers[eventName] = append(b.handlers[eventName], handler)
}

func (b *InMemoryBus) Publish(ctx context.Context, event DomainEvent) error {
	event.Before = RedactSnapshot(event.Before)
	event.After = RedactSnapshot(event.After)

	b.mu.RLock()
	exact := append([]Handler(nil), b.handlers[event.Name]...)
	wildcard := append([]Handler(nil), b.handlers["*"]...)
	b.mu.RUnlock()

	for _, h := range exact {
		if err := h(ctx, event); err != nil {
			return err
		}
	}
	for _, h := range wildcard {
		if err := h(ctx, event); err != nil {
			return err
		}
	}
	return nil
}
