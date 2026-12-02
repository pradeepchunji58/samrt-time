package realtime

import (
	"sync"
)

type Event struct {
	Type      string `json:"type"`
	CompanyID string `json:"companyId"`
	Payload   any    `json:"payload"`
}

// RealtimePublisher pushes company-scoped live updates to connected dashboards (SSE now, Redis/PubSub later).
type RealtimePublisher interface {
	Subscribe(companyID string) (chan Event, func())
	Publish(ev Event)
}

type InMemoryRealtimePublisher struct {
	mu   sync.RWMutex
	subs map[string]map[chan Event]struct{}
}

func NewInMemoryRealtimePublisher() *InMemoryRealtimePublisher {
	return &InMemoryRealtimePublisher{
		subs: make(map[string]map[chan Event]struct{}),
	}
}

func (p *InMemoryRealtimePublisher) Subscribe(companyID string) (chan Event, func()) {
	ch := make(chan Event, 32)
	p.mu.Lock()
	if p.subs[companyID] == nil {
		p.subs[companyID] = make(map[chan Event]struct{})
	}
	p.subs[companyID][ch] = struct{}{}
	p.mu.Unlock()

	cancel := func() {
		p.mu.Lock()
		if set, ok := p.subs[companyID]; ok {
			delete(set, ch)
			if len(set) == 0 {
				delete(p.subs, companyID)
			}
		}
		close(ch)
		p.mu.Unlock()
	}
	return ch, cancel
}

func (p *InMemoryRealtimePublisher) Publish(ev Event) {
	p.mu.RLock()
	set := p.subs[ev.CompanyID]
	for ch := range set {
		select {
		case ch <- ev:
		default:
		}
	}
	p.mu.RUnlock()
}
