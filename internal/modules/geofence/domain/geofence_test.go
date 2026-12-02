package domain_test

import (
	"slices"
	"testing"
	"time"

	"smart-attendance/internal/modules/geofence/domain"
)

func TestCircleAndPolygonGeofenceWithFraudFlags(t *testing.T) {
	now := time.Date(2026, 6, 1, 8, 30, 0, 0, time.UTC)

	circleZone := domain.GeofenceZone{
		ID:                  "z-circle",
		Name:                "Riyadh HQ",
		Shape:               domain.ShapeCircle,
		CenterLat:           24.7136,
		CenterLng:           46.6753,
		RadiusMeters:        200,
		OutsidePolicy:       domain.OutsideBlock,
		MaxAccuracyMeters:   100,
		RejectOnLowAccuracy: true,
	}

	inEval := domain.EvaluateGeofenceCheck(circleZone, domain.GeofenceCheckInput{
		Lat: 24.7140, Lng: 46.6755, AccuracyMeters: 15, DeviceID: "dev-1", KnownDeviceIDs: []string{"dev-1"}, ServerTimeUTC: now,
	})
	if !inEval.Inside || !inEval.Allowed || len(inEval.RiskFlags) != 0 {
		t.Fatalf("expected clean inside evaluation, got %+v", inEval)
	}

	outEval := domain.EvaluateGeofenceCheck(circleZone, domain.GeofenceCheckInput{
		Lat: 24.7250, Lng: 46.6753, AccuracyMeters: 180, DeviceID: "dev-new", KnownDeviceIDs: []string{"dev-1"},
		IsMockLocation: true, ServerTimeUTC: now,
		DeviceTimeUTC: func() *time.Time { ts := now.Add(20 * time.Minute); return &ts }(),
		PreviousCheck: &domain.PreviousLocationSample{Lat: 21.4858, Lng: 39.1925, TimestampUTC: now.Add(-15 * time.Minute)},
	})
	if outEval.Inside || outEval.Allowed {
		t.Fatalf("expected blocked outside evaluation, got %+v", outEval)
	}
	for _, flag := range []string{"low_accuracy", "mocked_location_signal", "clock_difference", "new_device", "impossible_travel_speed", "outside_zone"} {
		if !slices.Contains(outEval.RiskFlags, flag) {
			t.Fatalf("expected fraud flag %q in %+v", flag, outEval.RiskFlags)
		}
	}

	polyZone := domain.GeofenceZone{
		ID:            "z-poly",
		Name:          "Terminal Polygon",
		Shape:         domain.ShapePolygon,
		OutsidePolicy: domain.OutsideRequireReasonAndApproval,
		Polygon: []domain.GeoPoint{
			{Lat: 24.700, Lng: 46.670},
			{Lat: 24.700, Lng: 46.680},
			{Lat: 24.710, Lng: 46.680},
			{Lat: 24.710, Lng: 46.670},
		},
	}
	polyIn := domain.EvaluateGeofenceCheck(polyZone, domain.GeofenceCheckInput{Lat: 24.705, Lng: 46.675, AccuracyMeters: 10, ServerTimeUTC: now})
	if !polyIn.Inside || !polyIn.Allowed {
		t.Fatalf("expected point inside polygon, got %+v", polyIn)
	}
	polyOutNoReason := domain.EvaluateGeofenceCheck(polyZone, domain.GeofenceCheckInput{Lat: 24.720, Lng: 46.675, AccuracyMeters: 10, ServerTimeUTC: now})
	if polyOutNoReason.Allowed || !polyOutNoReason.RequiresApproval {
		t.Fatalf("expected outside polygon without reason to be blocked pending reason, got %+v", polyOutNoReason)
	}
	polyOutWithReason := domain.EvaluateGeofenceCheck(polyZone, domain.GeofenceCheckInput{Lat: 24.720, Lng: 46.675, AccuracyMeters: 10, ServerTimeUTC: now, OutsideReason: "Client dispatch"})
	if !polyOutWithReason.Allowed || !polyOutWithReason.RequiresApproval {
		t.Fatalf("expected outside polygon with reason to be allowed for approval, got %+v", polyOutWithReason)
	}
}
