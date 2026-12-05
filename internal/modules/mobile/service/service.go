package service

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	attDomain "smart-attendance/internal/modules/attendance/domain"
	attSvc "smart-attendance/internal/modules/attendance/service"
	authDomain "smart-attendance/internal/modules/auth/domain"
	authSvc "smart-attendance/internal/modules/auth/service"
	compDomain "smart-attendance/internal/modules/companies/domain"
	compSvc "smart-attendance/internal/modules/companies/service"
	empDomain "smart-attendance/internal/modules/employees/domain"
	empSvc "smart-attendance/internal/modules/employees/service"
	gfDomain "smart-attendance/internal/modules/geofence/domain"
	gfSvc "smart-attendance/internal/modules/geofence/service"
	"smart-attendance/internal/modules/invitations/storage"
	"smart-attendance/internal/modules/mobile/domain"
	monSvc "smart-attendance/internal/modules/monitoring/service"
	photoDomain "smart-attendance/internal/modules/photos/domain"
	schSvc "smart-attendance/internal/modules/scheduling/service"
	wsDomain "smart-attendance/internal/modules/worksites/domain"
	wsSvc "smart-attendance/internal/modules/worksites/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/timezone"
)

var (
	ErrCompanyNotFound = errors.New("company not found")
	ErrWorkSiteMissing = errors.New("assigned work site not found")
	ErrForbiddenFile   = errors.New("forbidden to access this employee file")
	ErrProfileNotFound = errors.New("employee profile not found")
)

type Service struct {
	mu            sync.RWMutex
	companies     *compSvc.Service
	auth          *authSvc.Service
	employees     *empSvc.Service
	workSites     *wsSvc.Service
	scheduling    *schSvc.Service
	attendance    *attSvc.Service
	geofence      *gfSvc.Service
	monitoring    *monSvc.Service
	files         storage.FileStorage
	bus           events.Bus
	notifications map[string][]domain.Notification // key: companyId:userId
	profiles      map[string]*domain.MobileProfile // key: companyId:userId
	knownDevices  map[string]map[string]bool       // key: companyId:userId -> deviceId
	nowFn         func() time.Time
}

func NewService(
	companies *compSvc.Service,
	auth *authSvc.Service,
	employees *empSvc.Service,
	workSites *wsSvc.Service,
	scheduling *schSvc.Service,
	attendance *attSvc.Service,
	geofence *gfSvc.Service,
	monitoring *monSvc.Service,
	files storage.FileStorage,
	bus events.Bus,
) *Service {
	return &Service{
		companies:     companies,
		auth:          auth,
		employees:     employees,
		workSites:     workSites,
		scheduling:    scheduling,
		attendance:    attendance,
		geofence:      geofence,
		monitoring:    monitoring,
		files:         files,
		bus:           bus,
		notifications: make(map[string][]domain.Notification),
		profiles:      make(map[string]*domain.MobileProfile),
		knownDevices:  make(map[string]map[string]bool),
		nowFn:         func() time.Time { return time.Now().UTC() },
	}
}

func (s *Service) SetNowFunc(fn func() time.Time) {
	if fn != nil {
		s.nowFn = fn
	}
}

func keyFor(companyID, userID string) string {
	return companyID + ":" + userID
}

func (s *Service) ResolveCompany(ctx context.Context, explicitCode, hostHeader string) (compDomain.Company, error) {
	raw := strings.TrimSpace(explicitCode)
	if raw != "" {
		if c, err := s.companies.GetByCode(ctx, compDomain.NormalizeCompanyCode(raw)); err == nil {
			return c, nil
		}
		if c, err := s.companies.GetBySlug(ctx, strings.ToLower(raw)); err == nil {
			return c, nil
		}
		if c, err := s.companies.GetByID(ctx, raw); err == nil {
			return c, nil
		}
		return compDomain.Company{}, ErrCompanyNotFound
	}
	host := strings.ToLower(strings.Split(hostHeader, ":")[0])
	firstLabel := strings.Split(host, ".")[0]
	if firstLabel != "" && !slices.Contains([]string{"localhost", "127", "0", "api", "app", "www"}, firstLabel) {
		if c, err := s.companies.GetBySlug(ctx, firstLabel); err == nil {
			return c, nil
		}
		if c, err := s.companies.GetByCode(ctx, strings.ToUpper(firstLabel)); err == nil {
			return c, nil
		}
	}
	if c, err := s.companies.GetByCode(ctx, compDomain.DemoCompanyCode); err == nil {
		return c, nil
	}
	all, err := s.companies.List(ctx)
	if err == nil && len(all) > 0 {
		return all[0], nil
	}
	return compDomain.Company{}, ErrCompanyNotFound
}

func (s *Service) GetConfig(ctx context.Context, companyCode, hostHeader string) (domain.ConfigResponse, error) {
	c, err := s.ResolveCompany(ctx, companyCode, hostHeader)
	if err != nil {
		return domain.ConfigResponse{}, err
	}
	logo := c.LogoDataURL
	if logo == "" {
		logo = "/favicon.ico"
	}
	return domain.ConfigResponse{
		CompanyID:          c.ID,
		CompanyCode:        c.Code,
		CompanyName:        c.Name,
		CompanyNameAr:      c.Name,
		AppName:            c.AppName,
		WorkSiteLabel:      c.WorkSiteLabel,
		LogoURL:            logo,
		SupportedLanguages: []string{"en", "ar"},
		MinimumAppVersion:  domain.MinimumAppVersion,
		DefaultLanguage:    c.DefaultLanguage,
		AllowEmployeeID:    c.SignInPolicy.AllowEmployeeID,
		AllowEmail:         c.SignInPolicy.AllowEmail,
		PasswordOnlyNotice: "Company credentials only (no JWT, Google, or SSO).",
	}, nil
}

func (s *Service) Login(ctx context.Context, companyCode, hostHeader, identifier, password, deviceID, deviceLabel, platform, appVersion, ipAddr string) (authSvc.SessionResult, compDomain.Company, error) {
	c, err := s.ResolveCompany(ctx, companyCode, hostHeader)
	if err != nil {
		return authSvc.SessionResult{}, compDomain.Company{}, authDomain.ErrInvalidCredentials
	}
	res, err := s.auth.LoginMobile(ctx, authSvc.MobileLoginInput{
		CompanyCode: c.Slug,
		Identifier:  identifier,
		Password:    password,
		DeviceID:    deviceID,
		DeviceLabel: deviceLabel,
		Platform:    platform,
		AppVersion:  appVersion,
		IPAddress:   ipAddr,
	})
	if err != nil {
		return authSvc.SessionResult{}, compDomain.Company{}, err
	}
	if strings.TrimSpace(deviceID) != "" {
		s.recordKnownDevice(c.ID, res.Principal.UserID, strings.TrimSpace(deviceID))
	}
	return res, c, nil
}

func (s *Service) recordKnownDevice(companyID, userID, deviceID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := keyFor(companyID, userID)
	m, ok := s.knownDevices[k]
	if !ok {
		m = make(map[string]bool)
		s.knownDevices[k] = m
	}
	m[deviceID] = true
}

func (s *Service) listKnownDevices(companyID, userID string) []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	m := s.knownDevices[keyFor(companyID, userID)]
	out := make([]string, 0, len(m))
	for id := range m {
		out = append(out, id)
	}
	return out
}

func (s *Service) resolveEmployeeAndSite(ctx context.Context, companyID, userID, overrideSiteID string) (empDomain.EmployeeDTO, wsDomain.WorkSite, bool) {
	tctx := tenant.WithCompanyID(ctx, companyID)
	emp, empErr := s.employees.FindByUserID(tctx, userID)
	siteID := strings.TrimSpace(overrideSiteID)
	if siteID == "" && empErr == nil {
		siteID = emp.WorkSiteID
	}
	if siteID != "" {
		if ws, err := s.workSites.GetByID(tctx, siteID); err == nil {
			return emp, ws, true
		}
	}
	if all, err := s.workSites.List(tctx); err == nil && len(all) > 0 {
		return emp, all[0], true
	}
	return emp, wsDomain.WorkSite{}, false
}

func (s *Service) GetMe(ctx context.Context, p security.Principal) (domain.MobileMeResponse, error) {
	tctx := tenant.WithCompanyID(ctx, p.CompanyID)
	emp, site, hasSite := s.resolveEmployeeAndSite(tctx, p.CompanyID, p.UserID, "")
	nameEn := p.FullName
	if emp.FullName != "" {
		nameEn = emp.FullName
	}
	nameAr := emp.FullNameAR
	if nameAr == "" {
		nameAr = nameEn
	}
	photoURL := emp.PhotoURL
	if photoURL == "" && emp.PhotoFileID != "" && emp.PhotoStatus != "needs_review" {
		photoURL = "/api/v1/employees/photos/" + emp.PhotoFileID
	}
	dept := emp.Department
	if dept == "" {
		dept = "Operations"
	}
	desig := emp.JobTitle
	if desig == "" {
		desig = string(p.Role)
	}
	empCode := emp.EmployeeCode
	if empCode == "" {
		empCode = emp.ID
	}
	tz := timezone.DefaultTimezone
	siteName := ""
	siteID := ""
	if hasSite {
		tz = site.Timezone
		siteName = site.Name
		siteID = site.ID
	}
	lang := p.LanguagePreference
	if lang != "ar" {
		lang = "en"
	}
	return domain.MobileMeResponse{
		UserID:             p.UserID,
		CompanyID:          p.CompanyID,
		EmployeeID:         empCode,
		EmployeeCode:       empCode,
		PhotoURL:           photoURL,
		PhotoStatus:        emp.PhotoStatus,
		PhotoConsentLine:   photoDomain.ConsentNoticeText,
		NameEn:             nameEn,
		NameAr:             nameAr,
		Designation:        desig,
		Department:         dept,
		Site:               siteName,
		SiteID:             siteID,
		SiteTimezone:       tz,
		Email:              p.Email,
		MobileMasked:       emp.MobileMasked,
		LanguagePreference: lang,
		MustChangePassword: p.MustChangePassword,
	}, nil
}

func mapEngineStatusToMobile(ds attDomain.DailyStatus, onLeave, holiday, weeklyOff bool, lateMins, earlyMins int, firstInPresent bool) string {
	if onLeave || ds == attDomain.DailyOnLeave {
		return "Leave"
	}
	if holiday || ds == attDomain.DailyHoliday {
		return "Holiday"
	}
	if weeklyOff || ds == attDomain.DailyWeeklyOff {
		return "Weekly off"
	}
	if ds == attDomain.DailyLate || lateMins > 0 {
		return "Late"
	}
	if ds == attDomain.DailyEarlyLeave || earlyMins > 0 {
		return "Early"
	}
	if firstInPresent || ds == attDomain.DailyPresent || ds == attDomain.DailyHalfDay || ds == attDomain.DailyMissingPunch {
		return "On time"
	}
	return "Absent"
}

func (s *Service) BuildHome(ctx context.Context, p security.Principal) (domain.HomeResponse, error) {
	tctx := tenant.WithCompanyID(ctx, p.CompanyID)
	comp, err := s.companies.GetByID(tctx, p.CompanyID)
	if err != nil {
		return domain.HomeResponse{}, err
	}
	emp, site, hasSite := s.resolveEmployeeAndSite(tctx, p.CompanyID, p.UserID, "")
	tz := comp.DefaultTimezone
	if tz == "" {
		tz = timezone.DefaultTimezone
	}
	if hasSite && site.Timezone != "" {
		tz = site.Timezone
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.UTC
	}
	now := s.nowFn()
	dateStr := now.In(loc).Format("2006-01-02")

	var siteID, siteName string
	if hasSite {
		siteID = site.ID
		siteName = site.Name
	}
	sched, schedErr := s.scheduling.ResolveForEmployee(tctx, p.UserID, siteID, dateStr)
	startLocal := comp.DefaultShift.StartLocal
	endLocal := comp.DefaultShift.EndLocal
	if startLocal == "" {
		startLocal = "08:30"
	}
	if endLocal == "" {
		endLocal = "17:00"
	}
	graceLate := comp.DefaultShift.GraceMinutes
	if graceLate <= 0 {
		graceLate = 10
	}
	var graceEarly int
	var shiftKind string = "fixed"
	var onHoliday, onWeeklyOff bool
	if schedErr == nil {
		if sched.StartLocal != "" {
			startLocal = sched.StartLocal
		}
		if sched.EndLocal != "" {
			endLocal = sched.EndLocal
		}
		if sched.GraceLateMinutes > 0 {
			graceLate = sched.GraceLateMinutes
		}
		graceEarly = sched.GraceEarlyLeaveMinutes
		shiftKind = sched.Kind
		onHoliday = sched.IsHoliday
		onWeeklyOff = sched.IsWeeklyOff
	} else {
		if wk, werr := timezone.IsWeekend(now, tz, comp.WeekendDays); werr == nil && wk {
			onWeeklyOff = true
			shiftKind = "weekly_off"
		}
	}

	leaves, _ := s.attendance.ListLeaves(tctx, p.UserID)
	onLeave := false
	for _, l := range leaves {
		if dateStr >= l.StartDate && dateStr <= l.EndDate {
			onLeave = true
			break
		}
	}

	rawPunches, _ := s.attendance.ListRawPunches(tctx, p.UserID, dateStr)
	actual := make([]domain.HomePunchDTO, 0, len(rawPunches))
	var firstIn *time.Time
	checkedIn := false
	for _, rp := range rawPunches {
		pt := "check-in"
		if rp.Action == attDomain.ActionCheckOut {
			pt = "check-out"
			checkedIn = false
		} else {
			checkedIn = true
			if firstIn == nil {
				t := rp.ServerTimeUTC
				firstIn = &t
			}
		}
		localHHMM := rp.ServerTimeUTC.In(loc).Format("15:04")
		actual = append(actual, domain.HomePunchDTO{
			ID:             rp.ID,
			Type:           pt,
			TimeLocal:      localHHMM,
			LocalTime:      localHHMM,
			ZoneName:       siteName,
			ServerTimeUTC:  rp.ServerTimeUTC.UTC().Format(time.RFC3339),
			InsideZone:     rp.GeofenceInside,
			DistanceMeters: rp.DistanceMeters,
			RiskFlags:      rp.RiskFlags,
		})
	}

	workedMins := 0
	var lateMins, earlyMins int
	var dailyStatus attDomain.DailyStatus
	summaries, _ := s.attendance.ListDailySummaries(tctx, p.UserID, dateStr)
	for _, sum := range summaries {
		if sum.Date == dateStr {
			dailyStatus = sum.Status
			workedMins = sum.WorkedMinutes
			lateMins = sum.LateMinutes
			earlyMins = sum.EarlyLeaveMins
			break
		}
	}
	if firstIn != nil && lateMins == 0 {
		if isLate, lerr := timezone.IsLate(*firstIn, tz, startLocal, graceLate); lerr == nil && isLate {
			lateMins = 1
		}
	}
	status := mapEngineStatusToMobile(dailyStatus, onLeave, onHoliday, onWeeklyOff, lateMins, earlyMins, firstIn != nil)

	zones, _ := s.geofence.ListZones(tctx, siteID)
	rule := "allow_and_flag"
	accLimit := 150.0
	if len(zones) > 0 {
		rule = string(zones[0].OutsidePolicy)
		if zones[0].MaxAccuracyMeters > 0 {
			accLimit = zones[0].MaxAccuracyMeters
		}
	} else if hasSite && (site.VerificationMode == wsDomain.VerifyRemoteReason || site.VerificationMode == wsDomain.VerifySupervisorApproval) {
		rule = string(gfDomain.OutsideRequireReasonAndApproval)
	}
	zoneCount := len(zones)
	if zoneCount == 0 && hasSite {
		zoneCount = 1
	}

	return domain.HomeResponse{
		Date:     dateStr,
		Timezone: tz,
		AssignedShift: domain.HomeShiftSummary{
			Name:              emp.Department + " Shift",
			Type:              shiftKind,
			StartLocal:        startLocal,
			EndLocal:          endLocal,
			GraceLateMinutes:  graceLate,
			GraceEarlyMinutes: graceEarly,
		},
		ScheduledCheckIn:  startLocal,
		ScheduledCheckOut: endLocal,
		Status:            status,
		CheckedIn:         checkedIn,
		WorkedMinutes:     workedMins,
		ActualPunches:     actual,
		ZoneStatus: domain.HomeZoneStatus{
			HasAssignedSite: hasSite,
			SiteID:          siteID,
			SiteName:        siteName,
			ZoneCount:       zoneCount,
			EntryRule:       rule,
			AccuracyLimitM:  accLimit,
		},
	}, nil
}

func (s *Service) BuildCalendar(ctx context.Context, p security.Principal, month string) (domain.CalendarResponse, error) {
	tctx := tenant.WithCompanyID(ctx, p.CompanyID)
	comp, err := s.companies.GetByID(tctx, p.CompanyID)
	if err != nil {
		return domain.CalendarResponse{}, err
	}
	_, site, hasSite := s.resolveEmployeeAndSite(tctx, p.CompanyID, p.UserID, "")
	tz := comp.DefaultTimezone
	if tz == "" {
		tz = timezone.DefaultTimezone
	}
	if hasSite && site.Timezone != "" {
		tz = site.Timezone
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.UTC
	}
	if month == "" {
		month = s.nowFn().In(loc).Format("2006-01")
	}
	firstDay, err := time.ParseInLocation("2006-01-02", month+"-01", loc)
	if err != nil {
		return domain.CalendarResponse{}, errors.New("month must be YYYY-MM")
	}
	nextMonth := firstDay.AddDate(0, 1, 0)
	daysInMonth := int(nextMonth.Sub(firstDay).Hours() / 24)

	summaries, _ := s.attendance.ListDailySummaries(tctx, p.UserID, month)
	byDate := make(map[string]attDomain.DailySummary, len(summaries))
	for _, sm := range summaries {
		byDate[sm.Date] = sm
	}
	leaves, _ := s.attendance.ListLeaves(tctx, p.UserID)
	todayLocal := s.nowFn().In(loc).Format("2006-01-02")

	var days []domain.CalendarDay
	var totals domain.CalendarTotals
	for d := 0; d < daysInMonth; d++ {
		cur := firstDay.AddDate(0, 0, d)
		dateStr := cur.Format("2006-01-02")
		sm, hasSm := byDate[dateStr]
		onLeave := false
		for _, l := range leaves {
			if dateStr >= l.StartDate && dateStr <= l.EndDate {
				onLeave = true
				break
			}
		}
		var siteID string
		if hasSite {
			siteID = site.ID
		}
		sched, rerr := s.scheduling.ResolveForEmployee(tctx, p.UserID, siteID, dateStr)
		isHol := rerr == nil && sched.IsHoliday
		isOff := false
		if rerr == nil {
			isOff = sched.IsWeeklyOff
		} else if wk, werr := timezone.IsWeekend(cur, tz, comp.WeekendDays); werr == nil {
			isOff = wk
		}

		status := mapEngineStatusToMobile(sm.Status, onLeave, isHol, isOff, sm.LateMinutes, sm.EarlyLeaveMins, hasSm && sm.FirstInUTC != nil)
		if !hasSm && !onLeave && !isHol && !isOff && dateStr > todayLocal {
			status = "Upcoming"
		}
		firstIn := ""
		lastOut := ""
		if hasSm && sm.FirstInUTC != nil {
			firstIn = sm.FirstInUTC.In(loc).Format("15:04")
		}
		if hasSm && sm.LastOutUTC != nil {
			lastOut = sm.LastOutUTC.In(loc).Format("15:04")
		}
		switch status {
		case "On time", "Early":
			totals.Present++
		case "Late":
			totals.Present++
			totals.Late++
		case "Absent":
			if dateStr <= todayLocal {
				totals.Absent++
			}
		case "Leave":
			totals.Leave++
		case "Holiday":
			totals.Holiday++
		}
		days = append(days, domain.CalendarDay{
			Date:          dateStr,
			Status:        status,
			FirstIn:       firstIn,
			LastOut:       lastOut,
			WorkedMinutes: sm.WorkedMinutes,
		})
	}
	return domain.CalendarResponse{Month: month, Days: days, Totals: totals}, nil
}

func (s *Service) ZonesForToday(ctx context.Context, p security.Principal) ([]domain.ZoneDTO, wsDomain.WorkSite, bool, error) {
	tctx := tenant.WithCompanyID(ctx, p.CompanyID)
	_, site, hasSite := s.resolveEmployeeAndSite(tctx, p.CompanyID, p.UserID, "")
	if !hasSite {
		return nil, wsDomain.WorkSite{}, false, nil
	}
	zones, err := s.geofence.ListZones(tctx, site.ID)
	if err != nil {
		return nil, site, true, err
	}
	out := make([]domain.ZoneDTO, 0, len(zones)+1)
	for _, z := range zones {
		pts := make([]domain.GeoPoint, len(z.Polygon))
		for i, pt := range z.Polygon {
			pts[i] = domain.GeoPoint{Lat: pt.Lat, Lng: pt.Lng}
		}
		out = append(out, domain.ZoneDTO{
			ID:                  z.ID,
			Name:                z.Name,
			Shape:               string(z.Shape),
			CenterLat:           z.CenterLat,
			CenterLng:           z.CenterLng,
			RadiusMeters:        z.RadiusMeters,
			Vertices:            pts,
			EntryRule:           string(z.OutsidePolicy),
			AccuracyLimitMeters: z.MaxAccuracyMeters,
			RejectOnLowAccuracy: z.RejectOnLowAccuracy,
			Temporary:           z.IsTemporary,
		})
	}
	if len(out) == 0 {
		out = append(out, domain.ZoneDTO{
			ID:                  "site:" + site.ID,
			Name:                site.Name,
			Shape:               string(gfDomain.ShapeCircle),
			CenterLat:           site.Latitude,
			CenterLng:           site.Longitude,
			RadiusMeters:        float64(max(20, site.RadiusMeters)),
			EntryRule:           string(gfDomain.OutsideAllowAndFlag),
			AccuracyLimitMeters: 150,
		})
	}
	return out, site, true, nil
}

func (s *Service) Precheck(ctx context.Context, p security.Principal, lat, lng, accuracy float64, siteID string) (domain.PrecheckResponse, error) {
	tctx := tenant.WithCompanyID(ctx, p.CompanyID)
	_, site, hasSite := s.resolveEmployeeAndSite(tctx, p.CompanyID, p.UserID, siteID)
	if !hasSite {
		return domain.PrecheckResponse{}, ErrWorkSiteMissing
	}
	eval, err := s.evaluateWithSiteFallback(tctx, p.UserID, site, gfDomain.GeofenceCheckInput{
		Lat:            lat,
		Lng:            lng,
		AccuracyMeters: accuracy,
		ServerTimeUTC:  s.nowFn(),
		OutsideReason:  "precheck",
	})
	if err != nil {
		return domain.PrecheckResponse{}, err
	}
	allowed := eval.Allowed || (!eval.Inside && eval.PolicyApplied == gfDomain.OutsideRequireReasonAndApproval && eval.AccuracyOK)
	reasonReq := !eval.Inside && eval.PolicyApplied == gfDomain.OutsideRequireReasonAndApproval
	msg := fmt.Sprintf("Inside zone %q", eval.ZoneName)
	if !eval.Inside {
		if eval.PolicyApplied == gfDomain.OutsideBlock {
			msg = fmt.Sprintf("Outside %q (%.0fm past edge). Punching is blocked.", eval.ZoneName, eval.DistanceToNearestEdgeMeters)
		} else if reasonReq {
			msg = fmt.Sprintf("Outside %q (%.0fm past edge). Reason required.", eval.ZoneName, eval.DistanceToNearestEdgeMeters)
		} else {
			msg = fmt.Sprintf("Outside %q (%.0fm past edge). Punch allowed and flagged.", eval.ZoneName, eval.DistanceToNearestEdgeMeters)
		}
	}
	return domain.PrecheckResponse{
		Inside:                      eval.Inside,
		Outside:                     !eval.Inside,
		DistanceMeters:              eval.DistanceMeters,
		DistanceToNearestEdgeMeters: eval.DistanceToNearestEdgeMeters,
		NearestZoneID:               eval.ZoneID,
		NearestZoneName:             eval.ZoneName,
		EntryRule:                   string(eval.PolicyApplied),
		AccuracyLimitMeters:         eval.MaxAccuracyMeters,
		AccuracyOK:                  eval.AccuracyOK,
		Allowed:                     allowed,
		ReasonRequired:              reasonReq,
		RiskFlags:                   eval.RiskFlags,
		Message:                     msg,
	}, nil
}

type PunchInput struct {
	Type                  string
	Latitude              *float64
	Longitude             *float64
	Accuracy              float64
	DeviceTimeUTC         *time.Time
	DeviceID              string
	MockedLocation        bool
	IdempotencyKey        string
	Reason                string
	FieldActivityCategory string
	FieldActivityComment  string
	AttachmentID          string
	AttachmentName        string
	WorkSiteID            string
}

func (s *Service) AuthoritativePunch(ctx context.Context, p security.Principal, in PunchInput) (domain.MobilePunchResponse, int, error) {
	tctx := tenant.WithCompanyID(ctx, p.CompanyID)
	emp, site, hasSite := s.resolveEmployeeAndSite(tctx, p.CompanyID, p.UserID, in.WorkSiteID)
	if !hasSite {
		return domain.MobilePunchResponse{}, 404, ErrWorkSiteMissing
	}
	action := attDomain.ActionCheckIn
	if in.Type == "check-out" || in.Type == "check_out" {
		action = attDomain.ActionCheckOut
	}
	now := s.nowFn()
	loc, _ := time.LoadLocation(site.Timezone)
	if loc == nil {
		loc = time.UTC
	}
	workDate := now.In(loc).Format("2006-01-02")
	if locked, _ := s.attendance.IsMonthLocked(tctx, p.CompanyID, workDate[:7]); locked {
		return domain.MobilePunchResponse{Status: "rejected", Code: "MONTH_LOCKED", Message: "Payroll month is locked"}, 409, nil
	}

	var lat, lng float64
	if in.Latitude != nil && in.Longitude != nil {
		lat = *in.Latitude
		lng = *in.Longitude
	}
	var prev *gfDomain.PreviousLocationSample
	if todayRaw, err := s.attendance.ListRawPunches(tctx, p.UserID, workDate); err == nil && len(todayRaw) > 0 {
		last := todayRaw[len(todayRaw)-1]
		if last.Latitude != nil && last.Longitude != nil {
			prev = &gfDomain.PreviousLocationSample{Lat: *last.Latitude, Lng: *last.Longitude, TimestampUTC: last.ServerTimeUTC}
		}
	}
	reasonText := strings.TrimSpace(in.FieldActivityComment)
	if reasonText == "" {
		reasonText = strings.TrimSpace(in.Reason)
	}
	eval, err := s.evaluateWithSiteFallback(tctx, p.UserID, site, gfDomain.GeofenceCheckInput{
		Lat:            lat,
		Lng:            lng,
		AccuracyMeters: in.Accuracy,
		DeviceID:       in.DeviceID,
		KnownDeviceIDs: s.listKnownDevices(p.CompanyID, p.UserID),
		DeviceTimeUTC:  in.DeviceTimeUTC,
		ServerTimeUTC:  now,
		IsMockLocation: in.MockedLocation,
		OutsideReason:  reasonText,
		PreviousCheck:  prev,
	})
	if err != nil {
		return domain.MobilePunchResponse{}, 400, err
	}

	if !eval.Allowed {
		if !eval.Inside && eval.PolicyApplied == gfDomain.OutsideRequireReasonAndApproval && (reasonText == "" || strings.TrimSpace(in.FieldActivityCategory) == "") && eval.AccuracyOK {
			home, _ := s.BuildHome(tctx, p)
			return domain.MobilePunchResponse{
				Status:                      "reason-required",
				Code:                        "REASON_REQUIRED",
				Message:                     "Outside every geofence zone: select a field activity category and enter a comment.",
				ZoneName:                    eval.ZoneName,
				Distance:                    eval.DistanceMeters,
				DistanceMeters:              eval.DistanceMeters,
				DistanceToNearestEdgeMeters: eval.DistanceToNearestEdgeMeters,
				RiskFlags:                   eval.RiskFlags,
				FieldActivityRequired:       true,
				DayRecord:                   homeToDayRecord(home),
			}, 422, nil
		}
		_ = s.bus.Publish(tctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          "attendance.mobile_punch_rejected",
			CompanyID:     p.CompanyID,
			ActorUserID:   p.UserID,
			ActorRole:     string(p.Role),
			TargetType:    "mobile_punch",
			TargetID:      eval.ZoneID,
			Summary:       "Rejected mobile punch: " + eval.RejectionReason,
			After:         map[string]any{"action": string(action), "zoneName": eval.ZoneName, "distanceMeters": eval.DistanceMeters, "riskFlags": eval.RiskFlags},
			Reason:        eval.RejectionReason,
			OccurredAtUTC: now,
		})
		s.AddNotification(p.CompanyID, p.UserID, "Punch rejected", "تم رفض البصمة", eval.RejectionReason, eval.RejectionReason, "punch")
		home, _ := s.BuildHome(tctx, p)
		return domain.MobilePunchResponse{
			Status:                      "rejected",
			Code:                        "GEOFENCE_BLOCKED",
			Message:                     eval.RejectionReason,
			ZoneName:                    eval.ZoneName,
			Distance:                    eval.DistanceMeters,
			DistanceMeters:              eval.DistanceMeters,
			DistanceToNearestEdgeMeters: eval.DistanceToNearestEdgeMeters,
			RiskFlags:                   eval.RiskFlags,
			DayRecord:                   homeToDayRecord(home),
		}, 403, nil
	}

	if strings.TrimSpace(in.DeviceID) != "" {
		s.recordKnownDevice(p.CompanyID, p.UserID, strings.TrimSpace(in.DeviceID))
	}
	needsReview := !eval.Inside || len(eval.RiskFlags) > 0
	empName := emp.FullName
	if empName == "" {
		empName = p.FullName
	}
	saved, dedup, _, rerr := s.attendance.RecordMobilePunch(tctx, attSvc.MobilePunchInput{
		EmployeeID:     p.UserID,
		EmployeeName:   empName,
		WorkSiteID:     site.ID,
		WorkSiteName:   site.Name,
		SiteTimezone:   site.Timezone,
		Action:         action,
		Latitude:       in.Latitude,
		Longitude:      in.Longitude,
		AccuracyMeters: in.Accuracy,
		DeviceID:       in.DeviceID,
		DeviceTimeUTC:  in.DeviceTimeUTC,
		Reason:         in.Reason,
		IdempotencyKey: in.IdempotencyKey,
		Inside:         eval.Inside,
		DistanceMeters: eval.DistanceMeters,
		RiskFlags:      eval.RiskFlags,
		NeedsReview:    needsReview,
	})
	if rerr != nil {
		return domain.MobilePunchResponse{}, 400, rerr
	}
	var fieldActivityID string
	if !eval.Inside && strings.TrimSpace(in.FieldActivityCategory) != "" {
		if fa, faErr := s.attendance.SubmitFieldActivity(tctx, attSvc.SubmitFieldActivityInput{
			EmployeeID:     p.UserID,
			EmployeeName:   empName,
			WorkSiteID:     site.ID,
			WorkSiteName:   site.Name,
			WorkDate:       workDate,
			PunchID:        saved.ID,
			Source:         attDomain.SourceMobile,
			Category:       attDomain.FieldActivityCategory(strings.TrimSpace(in.FieldActivityCategory)),
			Comment:        reasonText,
			AttachmentID:   in.AttachmentID,
			AttachmentName: in.AttachmentName,
			Latitude:       in.Latitude,
			Longitude:      in.Longitude,
			DistanceMeters: eval.DistanceMeters,
		}); faErr == nil {
			fieldActivityID = fa.ID
		}
	}
	if s.monitoring != nil {
		_, _ = s.monitoring.RebuildFromEvents(tctx)
	}
	respStatus := "accepted"
	msg := fmt.Sprintf("Verified %s inside %q", in.Type, eval.ZoneName)
	if needsReview {
		respStatus = "flagged"
		msg = fmt.Sprintf("Recorded %s and flagged for supervisor review", in.Type)
	}
	home, _ := s.BuildHome(tctx, p)
	return domain.MobilePunchResponse{
		Status:                      respStatus,
		Message:                     msg,
		ZoneName:                    eval.ZoneName,
		Distance:                    eval.DistanceMeters,
		DistanceMeters:              eval.DistanceMeters,
		DistanceToNearestEdgeMeters: eval.DistanceToNearestEdgeMeters,
		RiskFlags:                   eval.RiskFlags,
		PunchID:                     saved.ID,
		FieldActivityID:             fieldActivityID,
		Deduplicated:                dedup,
		DayRecord:                   homeToDayRecord(home),
	}, 201, nil
}

func homeToDayRecord(h domain.HomeResponse) *domain.HomeDayRecord {
	return &domain.HomeDayRecord{
		Date:              h.Date,
		Status:            h.Status,
		ScheduledCheckIn:  h.ScheduledCheckIn,
		ScheduledCheckOut: h.ScheduledCheckOut,
		WorkedMinutes:     h.WorkedMinutes,
		ActualPunches:     h.ActualPunches,
	}
}

func (s *Service) evaluateWithSiteFallback(ctx context.Context, userID string, site wsDomain.WorkSite, in gfDomain.GeofenceCheckInput) (gfDomain.GeofenceEvaluation, error) {
	eval, err := s.geofence.EvaluateCheck(ctx, "", userID, site.ID, in)
	if err == nil {
		return eval, nil
	}
	if errors.Is(err, gfDomain.ErrZoneNotFound) {
		pol := gfDomain.OutsideAllowAndFlag
		if site.VerificationMode == wsDomain.VerifyRemoteReason || site.VerificationMode == wsDomain.VerifySupervisorApproval {
			pol = gfDomain.OutsideRequireReasonAndApproval
		}
		fallback := gfDomain.GeofenceZone{
			ID:                "site:" + site.ID,
			CompanyID:         site.CompanyID,
			WorkSiteID:        site.ID,
			Name:              site.Name,
			Shape:             gfDomain.ShapeCircle,
			CenterLat:         site.Latitude,
			CenterLng:         site.Longitude,
			RadiusMeters:      float64(max(20, site.RadiusMeters)),
			OutsidePolicy:     pol,
			MaxAccuracyMeters: 150,
		}
		return gfDomain.EvaluateGeofenceCheck(fallback, in), nil
	}
	return gfDomain.GeofenceEvaluation{}, err
}

func (s *Service) AddNotification(companyID, userID, title, titleAr, body, bodyAr, category string) domain.Notification {
	n := domain.Notification{
		ID:           id.MustNewV7(),
		CompanyID:    companyID,
		UserID:       userID,
		Title:        title,
		TitleAr:      titleAr,
		Body:         body,
		BodyAr:       bodyAr,
		Category:     category,
		CreatedAtUTC: s.nowFn(),
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	k := keyFor(companyID, userID)
	s.notifications[k] = append([]domain.Notification{n}, s.notifications[k]...)
	return n
}

func (s *Service) ListNotifications(companyID, userID string) ([]domain.Notification, int) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	list := slices.Clone(s.notifications[keyFor(companyID, userID)])
	unread := 0
	for _, n := range list {
		if !n.Read {
			unread++
		}
	}
	return list, unread
}

func (s *Service) MarkNotificationsRead(companyID, userID string, ids []string, markAll bool) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := keyFor(companyID, userID)
	items := s.notifications[k]
	now := s.nowFn()
	updated := 0
	for i := range items {
		if !items[i].Read && (markAll || slices.Contains(ids, items[i].ID)) {
			items[i].Read = true
			items[i].ReadAtUTC = &now
			updated++
		}
	}
	s.notifications[k] = items
	return updated
}

func (s *Service) GetProfile(ctx context.Context, p security.Principal) (domain.MobileProfile, error) {
	tctx := tenant.WithCompanyID(ctx, p.CompanyID)
	comp, err := s.companies.GetByID(tctx, p.CompanyID)
	if err != nil {
		return domain.MobileProfile{}, err
	}
	emp, _, _ := s.resolveEmployeeAndSite(tctx, p.CompanyID, p.UserID, "")
	k := keyFor(p.CompanyID, p.UserID)
	s.mu.Lock()
	defer s.mu.Unlock()
	prof, ok := s.profiles[k]
	if !ok {
		prof = &domain.MobileProfile{
			CompanyID:        p.CompanyID,
			UserID:           p.UserID,
			SubmissionStatus: "approved",
			PhotoFileID:      emp.PhotoFileID,
			Fields: map[string]string{
				"fullName":   emp.FullName,
				"fullNameAr": emp.FullNameAR,
				"email":      p.Email,
				"mobile":     emp.MobileMasked,
				"jobTitle":   emp.JobTitle,
				"department": emp.Department,
			},
			CustomFields: map[string]string{},
			UpdatedAtUTC: s.nowFn(),
		}
		if prof.PhotoFileID != "" {
			prof.PhotoURL = "/api/v1/mobile/files/" + prof.PhotoFileID
		}
		s.profiles[k] = prof
	}
	copyProf := *prof
	copyProf.RequiredFields, copyProf.RequiredDocs = buildProfileSpecs(comp)
	return copyProf, nil
}

func (s *Service) UpdateProfile(ctx context.Context, p security.Principal, fields map[string]string, custom map[string]string, submit bool) (domain.MobileProfile, error) {
	tctx := tenant.WithCompanyID(ctx, p.CompanyID)
	comp, err := s.companies.GetByID(tctx, p.CompanyID)
	if err != nil {
		return domain.MobileProfile{}, err
	}
	prof, err := s.GetProfile(tctx, p)
	if err != nil {
		return domain.MobileProfile{}, err
	}
	s.mu.Lock()
	cur := s.profiles[keyFor(p.CompanyID, p.UserID)]
	for k, v := range fields {
		cur.Fields[k] = strings.TrimSpace(v)
	}
	for k, v := range custom {
		cur.CustomFields[k] = strings.TrimSpace(v)
	}
	now := s.nowFn()
	cur.UpdatedAtUTC = now
	if submit {
		cur.SubmissionStatus = "submitted"
		cur.SubmittedAtUTC = &now
	} else if cur.SubmissionStatus == "approved" {
		cur.SubmissionStatus = "draft"
	}
	*(&prof) = *cur
	s.mu.Unlock()
	prof.RequiredFields, prof.RequiredDocs = buildProfileSpecs(comp)
	return prof, nil
}

func (s *Service) UploadDocument(ctx context.Context, p security.Principal, docType, fileName, mimeType string, content []byte) (domain.ProfileDocument, error) {
	tctx := tenant.WithCompanyID(ctx, p.CompanyID)
	if !storage.IsAllowedContentType(mimeType) {
		return domain.ProfileDocument{}, storage.ErrUnsupportedFileType
	}
	if int64(len(content)) == 0 || int64(len(content)) > domain.MaxDocumentBytes {
		return domain.ProfileDocument{}, storage.ErrFileTooLarge
	}
	obj, err := s.files.SavePrivate(tctx, p.CompanyID, p.UserID, fileName, mimeType, content)
	if err != nil {
		return domain.ProfileDocument{}, err
	}
	doc := domain.ProfileDocument{
		ID:            obj.FileID,
		Type:          strings.TrimSpace(docType),
		FileName:      fileName,
		MimeType:      obj.ContentType,
		SizeBytes:     obj.SizeBytes,
		UploadedAtUTC: s.nowFn(),
		URL:           "/api/v1/mobile/files/" + obj.FileID,
	}
	_, _ = s.GetProfile(tctx, p)
	s.mu.Lock()
	if cur, ok := s.profiles[keyFor(p.CompanyID, p.UserID)]; ok {
		if doc.Type == "photo" {
			cur.PhotoFileID = doc.ID
			cur.PhotoURL = doc.URL
		} else {
			cur.Documents = append(cur.Documents, doc)
		}
		cur.UpdatedAtUTC = s.nowFn()
	}
	s.mu.Unlock()
	return doc, nil
}

func sanitizeOwnerSeg(v string) string {
	var b strings.Builder
	for _, r := range v {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "unknown"
	}
	return b.String()
}

func (s *Service) OpenPrivateFile(ctx context.Context, p security.Principal, fileID string) (storage.StoredObject, []byte, error) {
	rc, meta, err := s.files.OpenPrivate(ctx, p.CompanyID, fileID)
	if err != nil {
		return storage.StoredObject{}, nil, err
	}
	defer rc.Close()

	isHROrAdmin := p.Role == security.RoleSuperAdmin || p.Role == security.RoleCompanyAdmin || p.Role == security.RoleHR
	ownerDir := filepath.Base(filepath.Dir(meta.StoragePath))
	if !isHROrAdmin && ownerDir != sanitizeOwnerSeg(p.UserID) {
		return storage.StoredObject{}, nil, ErrForbiddenFile
	}

	buf := make([]byte, 0, meta.SizeBytes)
	tmp := make([]byte, 32*1024)
	for {
		n, rerr := rc.Read(tmp)
		if n > 0 {
			buf = append(buf, tmp[:n]...)
		}
		if rerr != nil {
			break
		}
	}
	return meta, buf, nil
}

func (s *Service) ListProfileReviews(ctx context.Context, companyID string) ([]domain.ProfileReviewItem, error) {
	tctx := tenant.WithCompanyID(ctx, companyID)
	emps, _ := s.employees.List(tctx, "")
	empByUser := make(map[string]empDomain.EmployeeDTO, len(emps))
	for _, e := range emps {
		empByUser[e.UserID] = e
	}

	s.mu.RLock()
	defer s.mu.RUnlock()
	var items []domain.ProfileReviewItem
	for _, prof := range s.profiles {
		if prof.CompanyID != companyID {
			continue
		}
		emp := empByUser[prof.UserID]
		docs := make([]domain.ProfileDocument, len(prof.Documents))
		for i, d := range prof.Documents {
			docs[i] = d
			docs[i].URL = "/api/v1/employees/profile-reviews/files/" + d.ID
		}
		photoURL := ""
		if prof.PhotoFileID != "" {
			photoURL = "/api/v1/employees/profile-reviews/files/" + prof.PhotoFileID
		}
		latestComment := ""
		if len(prof.HRComments) > 0 {
			latestComment = prof.HRComments[0].Comment
		}
		fullNameEn := prof.Fields["fullNameEn"]
		if fullNameEn == "" {
			fullNameEn = prof.Fields["fullName"]
		}
		if fullNameEn == "" {
			fullNameEn = emp.FullName
		}
		fullNameAr := prof.Fields["fullNameAr"]
		if fullNameAr == "" {
			fullNameAr = emp.FullNameAR
		}
		desig := prof.Fields["designation"]
		if desig == "" {
			desig = prof.Fields["jobTitle"]
		}
		if desig == "" {
			desig = emp.JobTitle
		}
		dept := prof.Fields["department"]
		if dept == "" {
			dept = emp.Department
		}
		items = append(items, domain.ProfileReviewItem{
			CompanyID:        prof.CompanyID,
			UserID:           prof.UserID,
			EmployeeID:       emp.ID,
			EmployeeCode:     emp.EmployeeCode,
			FullNameEn:       fullNameEn,
			FullNameAr:       fullNameAr,
			Designation:      desig,
			Department:       dept,
			SubmissionStatus: prof.SubmissionStatus,
			LatestHRComment:  latestComment,
			PhotoURL:         photoURL,
			Documents:        docs,
			HRComments:       slices.Clone(prof.HRComments),
			Fields:           prof.Fields,
			CustomFields:     prof.CustomFields,
			UpdatedAtUTC:     prof.UpdatedAtUTC,
			SubmittedAtUTC:   prof.SubmittedAtUTC,
		})
	}
	return items, nil
}

func (s *Service) ReviewProfile(ctx context.Context, actor security.Principal, targetUserID, decision, comment string) (domain.MobileProfile, error) {
	tctx := tenant.WithCompanyID(ctx, actor.CompanyID)
	norm := strings.ToLower(strings.TrimSpace(decision))
	var nextStatus string
	switch norm {
	case "approve", "approved":
		nextStatus = "Approved"
	case "request_changes", "changes_requested":
		nextStatus = "ChangesRequested"
	case "reject", "rejected":
		nextStatus = "Rejected"
	default:
		return domain.MobileProfile{}, errors.New("decision must be approve, request_changes, or reject")
	}

	k := keyFor(actor.CompanyID, targetUserID)
	s.mu.Lock()
	cur, ok := s.profiles[k]
	if !ok {
		s.mu.Unlock()
		return domain.MobileProfile{}, ErrProfileNotFound
	}
	now := s.nowFn()
	cleanComment := strings.TrimSpace(comment)
	if cleanComment == "" {
		cleanComment = "Marked as " + nextStatus
	}
	cur.SubmissionStatus = nextStatus
	cur.ReviewedAtUTC = &now
	cur.UpdatedAtUTC = now
	cur.HRComments = append([]domain.HRComment{{
		ID:           id.MustNewV7(),
		AuthorName:   actor.FullName,
		AuthorRole:   string(actor.Role),
		Comment:      cleanComment,
		Decision:     nextStatus,
		CreatedAtUTC: now,
	}}, cur.HRComments...)
	out := *cur
	s.mu.Unlock()

	if nextStatus == "Approved" {
		fullName := out.Fields["fullNameEn"]
		if fullName == "" {
			fullName = out.Fields["fullName"]
		}
		desig := out.Fields["designation"]
		if desig == "" {
			desig = out.Fields["jobTitle"]
		}
		_, _ = s.employees.UpdateProfile(tctx, targetUserID, empSvc.UpdateProfileInput{
			FullName:    fullName,
			FullNameAR:  out.Fields["fullNameAr"],
			Mobile:      out.Fields["mobile"],
			Department:  out.Fields["department"],
			JobTitle:    desig,
			PhotoFileID: out.PhotoFileID,
		})
	}

	s.AddNotification(
		actor.CompanyID,
		targetUserID,
		"Profile review updated: "+nextStatus,
		"تم تحديث مراجعة الملف الشخصي: "+nextStatus,
		cleanComment,
		cleanComment,
		"profile",
	)
	_ = s.bus.Publish(tctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          "mobile.profile_" + norm,
		CompanyID:     actor.CompanyID,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "mobile_profile",
		TargetID:      targetUserID,
		Summary:       "HR reviewed employee mobile profile: " + nextStatus,
		Reason:        cleanComment,
		OccurredAtUTC: now,
	})
	return out, nil
}

func buildProfileSpecs(comp compDomain.Company) ([]domain.ProfileFieldSpec, []domain.RequiredDocSpec) {
	sec := comp.OnboardingConfig.Sections
	fields := []domain.ProfileFieldSpec{
		{Key: "fullName", LabelEn: "Full Name (English)", LabelAr: "الاسم الكامل (إنجليزي)", Required: sec.NamesEnAr, Editable: true},
		{Key: "fullNameAr", LabelEn: "Full Name (Arabic)", LabelAr: "الاسم الكامل (عربي)", Required: sec.NamesEnAr, Editable: true},
		{Key: "mobile", LabelEn: "Mobile Number", LabelAr: "رقم الجوال", Required: sec.PersonalDetails, Editable: true},
		{Key: "emergencyContactName", LabelEn: "Emergency Contact", LabelAr: "جهة اتصال للطوارئ", Required: sec.EmergencyContact, Editable: true},
		{Key: "jobTitle", LabelEn: "Designation", LabelAr: "المسمى الوظيفي", Required: sec.JobDetails, Editable: true},
	}
	docs := []domain.RequiredDocSpec{
		{
			Type:             "national_id",
			LabelEn:          "National ID / Iqama",
			LabelAr:          "الهوية الوطنية / الإقامة",
			Required:         sec.IDDocument,
			MaxSizeBytes:     domain.MaxDocumentBytes,
			AllowedMimeTypes: []string{"image/jpeg", "image/png", "image/webp", "application/pdf"},
		},
	}
	return fields, docs
}
