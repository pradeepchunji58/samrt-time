package domain

import (
	"errors"
	"math"
	"strings"
	"time"
)

var (
	ErrZoneNotFound   = errors.New("geofence zone not found")
	ErrInvalidZone    = errors.New("invalid geofence zone geometry")
	ErrOutsideBlocked = errors.New("punch rejected: location is outside the assigned geofence zone")
	ErrPoorAccuracy   = errors.New("punch rejected: GPS accuracy exceeds allowed threshold")
	ErrReasonRequired = errors.New("outside-zone punch requires a written reason")
)

type GeoPoint struct {
	Lat float64 `json:"lat" bson:"lat"`
	Lng float64 `json:"lng" bson:"lng"`
}

type ZoneShape string

const (
	ShapeCircle  ZoneShape = "circle"
	ShapePolygon ZoneShape = "polygon"
)

type OutsideZonePolicy string

const (
	OutsideBlock                    OutsideZonePolicy = "block"
	OutsideAllowAndFlag             OutsideZonePolicy = "allow_and_flag"
	OutsideRequireReasonAndApproval OutsideZonePolicy = "require_reason_and_approval"
)

// MapProvider abstracts map tile URLs & OSM attribution policy behind a clean domain interface.
type MapProvider interface {
	ID() string
	TileURLTemplate() string
	Attribution() string
	MaxZoom() int
}

type OpenStreetMapProvider struct{}

func (OpenStreetMapProvider) ID() string              { return "openstreetmap" }
func (OpenStreetMapProvider) TileURLTemplate() string { return "https://tile.openstreetmap.org/{z}/{x}/{y}.png" }
func (OpenStreetMapProvider) Attribution() string {
	return "© OpenStreetMap contributors (ODbL)"
}
func (OpenStreetMapProvider) MaxZoom() int { return 19 }

type GeofenceZone struct {
	ID                   string            `json:"id" bson:"_id"`
	CompanyID            string            `json:"companyId" bson:"companyId"`
	WorkSiteID           string            `json:"workSiteId" bson:"workSiteId"`
	Name                 string            `json:"name" bson:"name"`
	Shape                ZoneShape         `json:"shape" bson:"shape"`
	CenterLat            float64           `json:"centerLat" bson:"centerLat"`
	CenterLng            float64           `json:"centerLng" bson:"centerLng"`
	RadiusMeters         float64           `json:"radiusMeters" bson:"radiusMeters"`
	Polygon              []GeoPoint        `json:"polygon,omitempty" bson:"polygon,omitempty"`
	OutsidePolicy        OutsideZonePolicy `json:"outsidePolicy" bson:"outsidePolicy"`
	MaxAccuracyMeters    float64           `json:"maxAccuracyMeters" bson:"maxAccuracyMeters"`
	RejectOnLowAccuracy  bool              `json:"rejectOnLowAccuracy" bson:"rejectOnLowAccuracy"`
	IsTemporary          bool              `json:"isTemporary" bson:"isTemporary"`
	ExpiresAtUTC         *time.Time        `json:"expiresAtUtc,omitempty" bson:"expiresAtUtc,omitempty"`
	CreatedAtUTC         time.Time         `json:"createdAtUtc" bson:"createdAtUtc"`
}

type ZoneAssignment struct {
	ID           string    `json:"id" bson:"_id"`
	CompanyID    string    `json:"companyId" bson:"companyId"`
	ZoneID       string    `json:"zoneId" bson:"zoneId"`
	TargetType   string    `json:"targetType" bson:"targetType"` // employee | team | shift | site
	TargetID     string    `json:"targetId" bson:"targetId"`
	CreatedAtUTC time.Time `json:"createdAtUtc" bson:"createdAtUtc"`
}

type GeofenceCheckInput struct {
	Lat             float64
	Lng             float64
	AccuracyMeters  float64
	DeviceID        string
	KnownDeviceIDs  []string
	DeviceTimeUTC   *time.Time
	ServerTimeUTC   time.Time
	IsMockLocation  bool
	OutsideReason   string
	PreviousCheck   *PreviousLocationSample
}

type PreviousLocationSample struct {
	Lat           float64
	Lng           float64
	TimestampUTC  time.Time
}

type GeofenceEvaluation struct {
	Inside                      bool              `json:"inside"`
	DistanceMeters              float64           `json:"distanceMeters"`
	DistanceToNearestEdgeMeters float64           `json:"distanceToNearestEdgeMeters"`
	AccuracyMeters              float64           `json:"accuracyMeters"`
	MaxAccuracyMeters           float64           `json:"maxAccuracyMeters"`
	AccuracyOK                  bool              `json:"accuracyOk"`
	ZoneID                      string            `json:"zoneId"`
	ZoneName                    string            `json:"zoneName"`
	PolicyApplied               OutsideZonePolicy `json:"policyApplied"`
	Allowed                     bool              `json:"allowed"`
	RequiresApproval            bool              `json:"requiresApproval"`
	RejectionReason             string            `json:"rejectionReason,omitempty"`
	RiskFlags                   []string          `json:"riskFlags"`
}

const earthRadiusMeters = 6371000.0

// HaversineMeters calculates great-circle distance between two WGS-84 coordinates in Go domain code.
func HaversineMeters(lat1, lng1, lat2, lng2 float64) float64 {
	dLat := (lat2 - lat1) * math.Pi / 180.0
	dLng := (lng2 - lng1) * math.Pi / 180.0
	rLat1 := lat1 * math.Pi / 180.0
	rLat2 := lat2 * math.Pi / 180.0
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(rLat1)*math.Cos(rLat2)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return earthRadiusMeters * 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}

// PointInPolygon runs the ray-casting Jordan curve test in Go domain code (no database geo queries).
func PointInPolygon(pt GeoPoint, poly []GeoPoint) bool {
	if len(poly) < 3 {
		return false
	}
	inside := false
	j := len(poly) - 1
	for i := 0; i < len(poly); i++ {
		yi, xi := poly[i].Lat, poly[i].Lng
		yj, xj := poly[j].Lat, poly[j].Lng
		intersect := ((yi > pt.Lat) != (yj > pt.Lat)) &&
			(pt.Lng < (xj-xi)*(pt.Lat-yi)/((yj-yi)+1e-12)+xi)
		if intersect {
			inside = !inside
		}
		j = i
	}
	return inside
}

func DistanceToPolygonMeters(pt GeoPoint, poly []GeoPoint) float64 {
	if len(poly) == 0 {
		return 0
	}
	if PointInPolygon(pt, poly) {
		return 0
	}
	best := math.MaxFloat64
	for _, vertex := range poly {
		d := HaversineMeters(pt.Lat, pt.Lng, vertex.Lat, vertex.Lng)
		if d < best {
			best = d
		}
	}
	for i := 0; i < len(poly); i++ {
		a := poly[i]
		b := poly[(i+1)%len(poly)]
		mid := GeoPoint{Lat: (a.Lat + b.Lat) / 2, Lng: (a.Lng + b.Lng) / 2}
		d := HaversineMeters(pt.Lat, pt.Lng, mid.Lat, mid.Lng)
		if d < best {
			best = d
		}
	}
	return best
}

func (z GeofenceZone) Validate(now time.Time) error {
	if strings.TrimSpace(z.Name) == "" {
		return ErrInvalidZone
	}
	if z.IsTemporary && z.ExpiresAtUTC != nil && z.ExpiresAtUTC.Before(now) {
		return ErrInvalidZone
	}
	if z.Shape == ShapePolygon {
		if len(z.Polygon) < 3 {
			return ErrInvalidZone
		}
		return nil
	}
	if z.RadiusMeters <= 0 {
		return ErrInvalidZone
	}
	return nil
}

func EvaluateGeofenceCheck(zone GeofenceZone, in GeofenceCheckInput) GeofenceEvaluation {
	flags := make([]string, 0)
	maxAcc := zone.MaxAccuracyMeters
	if maxAcc <= 0 {
		maxAcc = 150
	}
	if in.AccuracyMeters > maxAcc {
		flags = append(flags, "low_accuracy")
	}
	if in.IsMockLocation {
		flags = append(flags, "mocked_location_signal")
	}
	if in.DeviceTimeUTC != nil {
		skew := math.Abs(in.ServerTimeUTC.Sub(*in.DeviceTimeUTC).Minutes())
		if skew > 5 {
			flags = append(flags, "clock_difference")
		}
	}
	if strings.TrimSpace(in.DeviceID) != "" && len(in.KnownDeviceIDs) > 0 {
		known := false
		for _, id := range in.KnownDeviceIDs {
			if id == in.DeviceID {
				known = true
				break
			}
		}
		if !known {
			flags = append(flags, "new_device")
		}
	}
	if in.PreviousCheck != nil {
		dtHours := in.ServerTimeUTC.Sub(in.PreviousCheck.TimestampUTC).Hours()
		if dtHours > 0 {
			distKm := HaversineMeters(in.PreviousCheck.Lat, in.PreviousCheck.Lng, in.Lat, in.Lng) / 1000.0
			speedKmh := distKm / dtHours
			if distKm > 2.0 && speedKmh > 300.0 {
				flags = append(flags, "impossible_travel_speed")
			}
		}
	}

	var inside bool
	var dist float64
	var edgeDist float64
	if zone.Shape == ShapePolygon {
		inside = PointInPolygon(GeoPoint{Lat: in.Lat, Lng: in.Lng}, zone.Polygon)
		dist = DistanceToPolygonMeters(GeoPoint{Lat: in.Lat, Lng: in.Lng}, zone.Polygon)
		edgeDist = dist
	} else {
		dist = HaversineMeters(zone.CenterLat, zone.CenterLng, in.Lat, in.Lng)
		inside = dist <= zone.RadiusMeters
		if !inside {
			edgeDist = dist - zone.RadiusMeters
		}
	}
	if !inside {
		flags = append(flags, "outside_zone")
	}

	eval := GeofenceEvaluation{
		Inside:                      inside,
		DistanceMeters:              math.Round(dist*100) / 100,
		DistanceToNearestEdgeMeters: math.Round(edgeDist*100) / 100,
		AccuracyMeters:              in.AccuracyMeters,
		MaxAccuracyMeters:           maxAcc,
		AccuracyOK:                  in.AccuracyMeters <= maxAcc,
		ZoneID:                      zone.ID,
		ZoneName:                    zone.Name,
		PolicyApplied:               zone.OutsidePolicy,
		Allowed:                     true,
		RiskFlags:                   flags,
	}

	if zone.RejectOnLowAccuracy && in.AccuracyMeters > maxAcc {
		eval.Allowed = false
		eval.RejectionReason = ErrPoorAccuracy.Error()
		return eval
	}

	if !inside {
		switch zone.OutsidePolicy {
		case OutsideBlock:
			eval.Allowed = false
			eval.RejectionReason = ErrOutsideBlocked.Error()
		case OutsideRequireReasonAndApproval:
			eval.RequiresApproval = true
			if strings.TrimSpace(in.OutsideReason) == "" {
				eval.Allowed = false
				eval.RejectionReason = ErrReasonRequired.Error()
			}
		case OutsideAllowAndFlag:
			eval.Allowed = true
		default:
			eval.RequiresApproval = true
		}
	}

	return eval
}
