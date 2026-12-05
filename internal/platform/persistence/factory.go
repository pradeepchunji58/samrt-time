package persistence

import (
	"context"
	"fmt"

	"go.mongodb.org/mongo-driver/mongo"

	attMem "smart-attendance/internal/modules/attendance/adapters/memory"
	attMongo "smart-attendance/internal/modules/attendance/adapters/mongo"
	attRepo "smart-attendance/internal/modules/attendance/repository"
	auMem "smart-attendance/internal/modules/audit/adapters/memory"
	auMongo "smart-attendance/internal/modules/audit/adapters/mongo"
	auRepo "smart-attendance/internal/modules/audit/repository"
	authMem "smart-attendance/internal/modules/auth/adapters/memory"
	authMongo "smart-attendance/internal/modules/auth/adapters/mongo"
	authRepo "smart-attendance/internal/modules/auth/repository"
	compMem "smart-attendance/internal/modules/companies/adapters/memory"
	compMongo "smart-attendance/internal/modules/companies/adapters/mongo"
	compRepo "smart-attendance/internal/modules/companies/repository"
	empMem "smart-attendance/internal/modules/employees/adapters/memory"
	empMongo "smart-attendance/internal/modules/employees/adapters/mongo"
	empRepo "smart-attendance/internal/modules/employees/repository"
	gfMem "smart-attendance/internal/modules/geofence/adapters/memory"
	gfMongo "smart-attendance/internal/modules/geofence/adapters/mongo"
	gfRepo "smart-attendance/internal/modules/geofence/repository"
	helloMem "smart-attendance/internal/modules/hello/adapters/memory"
	helloMongo "smart-attendance/internal/modules/hello/adapters/mongo"
	helloRepo "smart-attendance/internal/modules/hello/repository"
	invMem "smart-attendance/internal/modules/invitations/adapters/memory"
	invMongo "smart-attendance/internal/modules/invitations/adapters/mongo"
	invRepo "smart-attendance/internal/modules/invitations/repository"
	monMem "smart-attendance/internal/modules/monitoring/adapters/memory"
	monMongo "smart-attendance/internal/modules/monitoring/adapters/mongo"
	monRepo "smart-attendance/internal/modules/monitoring/repository"
	schMem "smart-attendance/internal/modules/scheduling/adapters/memory"
	schMongo "smart-attendance/internal/modules/scheduling/adapters/mongo"
	schRepo "smart-attendance/internal/modules/scheduling/repository"
	setupMem "smart-attendance/internal/modules/setup/adapters/memory"
	setupMongo "smart-attendance/internal/modules/setup/adapters/mongo"
	setupRepo "smart-attendance/internal/modules/setup/repository"
	wsMem "smart-attendance/internal/modules/worksites/adapters/memory"
	wsMongo "smart-attendance/internal/modules/worksites/adapters/mongo"
	wsRepo "smart-attendance/internal/modules/worksites/repository"
	"smart-attendance/internal/platform/migrations"
	"smart-attendance/internal/platform/uow"
)

type StoreSet struct {
	UnitOfWork     uow.UnitOfWork
	MigrationStore migrations.Store
	Companies      compRepo.CompanyRepository
	Users          authRepo.UserRepository
	Sessions       authRepo.SessionRepository
	Lockouts       authRepo.LockoutRepository
	WorkSites      wsRepo.WorkSiteRepository
	Employees      empRepo.EmployeeRepository
	Invitations    invRepo.InvitationRepository
	Scheduling     schRepo.SchedulingRepository
	Attendance     attRepo.AttendanceRepository
	Geofence       gfRepo.GeofenceRepository
	Monitoring     monRepo.MonitoringRepository
	Audit          auRepo.AuditRepository
	Hello          helloRepo.HelloRepository
	WizardDrafts   setupRepo.DraftRepository

	CompanyIdx     func(context.Context) error
	AuthIdx        func(context.Context) error
	WorkSiteIdx    func(context.Context) error
	EmployeeIdx    func(context.Context) error
	InvitationsIdx func(context.Context) error
	SchedulingIdx  func(context.Context) error
	AttendanceIdx  func(context.Context) error
	GeofenceIdx    func(context.Context) error
	MonitoringIdx  func(context.Context) error
	AuditIdx       func(context.Context) error
	HelloIdx       func(context.Context) error
}

// NewStoreSet switches persistence adapters via a single config value ("memory" or "mongo").
func NewStoreSet(ctx context.Context, adapter string, client *mongo.Client, db *mongo.Database) (*StoreSet, error) {
	switch adapter {
	case "", "memory":
		am := authMem.NewAuthRepo()
		return &StoreSet{
			UnitOfWork:     uow.NoopUnitOfWork{},
			MigrationStore: migrations.NewMemoryStore(),
			Companies:      compMem.NewCompanyRepo(),
			Users:          am,
			Sessions:       am,
			Lockouts:       am,
			WorkSites:      wsMem.NewWorkSiteRepo(),
			Employees:      empMem.NewEmployeeRepo(),
			Invitations:    invMem.NewInvitationRepo(),
			Scheduling:     schMem.NewSchedulingRepo(),
			Attendance:     attMem.NewAttendanceRepo(),
			Geofence:       gfMem.NewGeofenceRepo(),
			Monitoring:     monMem.NewMonitoringRepo(),
			Audit:          auMem.NewAuditRepo(),
			Hello:          helloMem.NewHelloRepo(),
			WizardDrafts:   setupMem.NewDraftRepo(),
		}, nil
	case "mongo":
		if db == nil {
			return nil, fmt.Errorf("DB_ADAPTER=mongo requires a connected MongoDB database")
		}
		migStore := migrations.NewMongoStore(db)
		if err := migStore.EnsureIndexes(ctx); err != nil {
			return nil, err
		}
		cm := compMongo.NewCompanyRepo(db)
		am := authMongo.NewAuthRepo(db)
		wm := wsMongo.NewWorkSiteRepo(db)
		em := empMongo.NewEmployeeRepo(db)
		im := invMongo.NewInvitationRepo(db)
		shm := schMongo.NewSchedulingRepo(db)
		atm := attMongo.NewAttendanceRepo(db)
		gm := gfMongo.NewGeofenceRepo(db)
		mm := monMongo.NewMonitoringRepo(db)
		aum := auMongo.NewAuditRepo(db)
		hm := helloMongo.NewHelloRepo(db)
		sm := setupMongo.NewDraftRepo(db)
		return &StoreSet{
			UnitOfWork:     uow.NewMongoUnitOfWork(client),
			MigrationStore: migStore,
			Companies:      cm,
			Users:          am,
			Sessions:       am,
			Lockouts:       am,
			WorkSites:      wm,
			Employees:      em,
			Invitations:    im,
			Scheduling:     shm,
			Attendance:     atm,
			Geofence:       gm,
			Monitoring:     mm,
			Audit:          aum,
			Hello:          hm,
			WizardDrafts:   sm,
			CompanyIdx:     cm.EnsureIndexes,
			AuthIdx:        am.EnsureIndexes,
			WorkSiteIdx:    wm.EnsureIndexes,
			EmployeeIdx:    em.EnsureIndexes,
			InvitationsIdx: im.EnsureIndexes,
			SchedulingIdx:  shm.EnsureIndexes,
			AttendanceIdx:  atm.EnsureIndexes,
			GeofenceIdx:    gm.EnsureIndexes,
			MonitoringIdx:  mm.EnsureIndexes,
			AuditIdx:       aum.EnsureIndexes,
			HelloIdx:       hm.EnsureIndexes,
		}, nil
	default:
		return nil, fmt.Errorf("unknown DB_ADAPTER %q (supported: memory, mongo)", adapter)
	}
}

// TenantPersistenceResolver routes persistence operations to a shared or company-dedicated StoreSet.
type TenantPersistenceResolver struct {
	shared     *StoreSet
	dedicated  map[string]*StoreSet
}

func NewTenantPersistenceResolver(shared *StoreSet) *TenantPersistenceResolver {
	return &TenantPersistenceResolver{
		shared:    shared,
		dedicated: make(map[string]*StoreSet),
	}
}

func (r *TenantPersistenceResolver) RegisterDedicated(companyID string, store *StoreSet) {
	if companyID != "" && store != nil {
		r.dedicated[companyID] = store
	}
}

func (r *TenantPersistenceResolver) ResolveForCompany(companyID string) *StoreSet {
	if s, ok := r.dedicated[companyID]; ok && s != nil {
		return s
	}
	return r.shared
}
