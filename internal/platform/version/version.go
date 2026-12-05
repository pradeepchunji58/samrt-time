package version

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const BaselineSchemaVersion = "1.0.0"

type Semver struct {
	Major int
	Minor int
	Patch int
	Raw   string
}

func ParseSemver(v string) (Semver, error) {
	clean := strings.TrimPrefix(strings.TrimSpace(v), "v")
	parts := strings.Split(clean, ".")
	if len(parts) != 3 {
		return Semver{}, fmt.Errorf("invalid semver %q: expected MAJOR.MINOR.PATCH", v)
	}
	maj, err1 := strconv.Atoi(parts[0])
	min, err2 := strconv.Atoi(parts[1])
	pat, err3 := strconv.Atoi(parts[2])
	if err1 != nil || err2 != nil || err3 != nil || maj < 0 || min < 0 || pat < 0 {
		return Semver{}, fmt.Errorf("invalid semver %q: non-negative integers required", v)
	}
	return Semver{
		Major: maj,
		Minor: min,
		Patch: pat,
		Raw:   fmt.Sprintf("%d.%d.%d", maj, min, pat),
	}, nil
}

func CompareSemver(a, b string) (int, error) {
	pa, err := ParseSemver(a)
	if err != nil {
		return 0, err
	}
	pb, err := ParseSemver(b)
	if err != nil {
		return 0, err
	}
	if pa.Major != pb.Major {
		if pa.Major < pb.Major {
			return -1, nil
		}
		return 1, nil
	}
	if pa.Minor != pb.Minor {
		if pa.Minor < pb.Minor {
			return -1, nil
		}
		return 1, nil
	}
	if pa.Patch != pb.Patch {
		if pa.Patch < pb.Patch {
			return -1, nil
		}
		return 1, nil
	}
	return 0, nil
}

func ReadCodeVersion(rootDir string) (string, error) {
	if override := strings.TrimSpace(os.Getenv("APP_VERSION_OVERRIDE")); override != "" {
		sv, err := ParseSemver(override)
		if err != nil {
			return "", err
		}
		return sv.Raw, nil
	}
	path := filepath.Join(rootDir, "VERSION")
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	sv, err := ParseSemver(string(raw))
	if err != nil {
		return "", err
	}
	return sv.Raw, nil
}

type GateStatus string

const (
	GateReady       GateStatus = "ready"
	GateMaintenance GateStatus = "maintenance"
	GateRefuseStart GateStatus = "refuse_start"
)

type GateEvaluation struct {
	Status          GateStatus `json:"status"`
	CodeVersion     string     `json:"codeVersion"`
	DBSchemaVersion string     `json:"dbSchemaVersion"`
	Reason          string     `json:"reason,omitempty"`
	Message         string     `json:"message"`
}

func EvaluateStartupGate(codeVersion, dbSchemaVersion string, maintenanceMode bool) GateEvaluation {
	if dbSchemaVersion == "" {
		return GateEvaluation{
			Status:          GateMaintenance,
			CodeVersion:     codeVersion,
			DBSchemaVersion: "",
			Reason:          "SCHEMA_NOT_INITIALIZED",
			Message:         "Database schema baseline not recorded; serving maintenance mode until migrations run.",
		}
	}
	cmp, err := CompareSemver(dbSchemaVersion, codeVersion)
	if err != nil {
		return GateEvaluation{
			Status:          GateRefuseStart,
			CodeVersion:     codeVersion,
			DBSchemaVersion: dbSchemaVersion,
			Reason:          "INVALID_VERSION_FORMAT",
			Message:         err.Error(),
		}
	}
	if cmp > 0 {
		return GateEvaluation{
			Status:          GateRefuseStart,
			CodeVersion:     codeVersion,
			DBSchemaVersion: dbSchemaVersion,
			Reason:          "SCHEMA_NEWER_THAN_CODE",
			Message:         fmt.Sprintf("DB schema %s is newer than running code %s; refusing to start.", dbSchemaVersion, codeVersion),
		}
	}
	if cmp < 0 {
		return GateEvaluation{
			Status:          GateMaintenance,
			CodeVersion:     codeVersion,
			DBSchemaVersion: dbSchemaVersion,
			Reason:          "SCHEMA_OLDER_THAN_CODE",
			Message:         fmt.Sprintf("DB schema %s is older than code %s; serving maintenance mode until SuperAdmin migrates.", dbSchemaVersion, codeVersion),
		}
	}
	if maintenanceMode {
		return GateEvaluation{
			Status:          GateMaintenance,
			CodeVersion:     codeVersion,
			DBSchemaVersion: dbSchemaVersion,
			Reason:          "MAINTENANCE_MODE_ENABLED",
			Message:         "Maintenance mode active.",
		}
	}
	return GateEvaluation{
		Status:          GateReady,
		CodeVersion:     codeVersion,
		DBSchemaVersion: dbSchemaVersion,
		Message:         fmt.Sprintf("Schema %s matches code %s.", dbSchemaVersion, codeVersion),
	}
}
