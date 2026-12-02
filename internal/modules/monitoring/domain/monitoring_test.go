package domain_test

import (
	"fmt"
	"testing"
	"time"

	"smart-attendance/internal/modules/monitoring/domain"
)

func TestMonitoringConsentAnd5000EmployeesAggregation(t *testing.T) {
	now := time.Now().UTC()

	// Off-shift heartbeat rejected
	if _, err := domain.BuildHeartbeatSample("c1", "s1", domain.LocationHeartbeatInput{
		EmployeeID: "e1", OnShift: false, ConsentAccepted: true, Latitude: 24.7, Longitude: 46.6, NowUTC: now,
	}); err == nil {
		t.Fatal("expected error rejecting off-shift location heartbeat")
	}
	// Missing consent rejected
	if _, err := domain.BuildHeartbeatSample("c1", "s2", domain.LocationHeartbeatInput{
		EmployeeID: "e1", OnShift: true, ConsentAccepted: false, Latitude: 24.7, Longitude: 46.6, NowUTC: now,
	}); err == nil {
		t.Fatal("expected error rejecting unconsented location heartbeat")
	}

	// 5,000-employee snapshot aggregation performance test
	items := make([]domain.EmployeePresence, 5000)
	buckets := []domain.PresenceBucket{
		domain.BucketOnSite, domain.BucketCheckedInRemote, domain.BucketOutsideZone,
		domain.BucketLate, domain.BucketAbsent, domain.BucketOnLeave,
		domain.BucketPendingCheckout, domain.BucketFlagged, domain.BucketOffDuty,
	}
	for i := range items {
		items[i] = domain.EmployeePresence{
			EmployeeID: fmt.Sprintf("emp-%04d", i),
			Bucket:     buckets[i%len(buckets)],
		}
	}
	start := time.Now()
	counts := domain.ComputeCounts(items)
	elapsed := time.Since(start)
	if counts.TotalEmployees != 5000 {
		t.Fatalf("expected 5000 employees, got %d", counts.TotalEmployees)
	}
	if elapsed > 100*time.Millisecond {
		t.Fatalf("expected O(N) 5000-employee aggregation under 100ms, took %v", elapsed)
	}
}

func BenchmarkMonitoring5000Employees(b *testing.B) {
	items := make([]domain.EmployeePresence, 5000)
	for i := range items {
		items[i] = domain.EmployeePresence{EmployeeID: fmt.Sprintf("emp-%d", i), Bucket: domain.BucketOnSite}
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = domain.ComputeCounts(items)
	}
}
