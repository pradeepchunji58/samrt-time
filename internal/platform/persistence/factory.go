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
	helloMem "smart-attendance/internal/modules/hello/adapters/memory"
	helloMongo "smart-attendance/internal/modules/hello/adapters/mongo"
	helloRepo "smart-attendance/internal/modules/hello/repository"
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
	RefreshTokens  authRepo.RefreshTokenRepository
	WorkSites      wsRepo.WorkSiteRepository
	Employees      empRepo.EmployeeRepository
	Attendance     attRepo.AttendanceRepository
	Audit          auRepo.AuditRepository
	Hello          helloRepo.HelloRepository
	WizardDrafts   setupRepo.DraftRepository

	CompanyIdx    func(context.Context) error
	AuthIdx       func(context.Context) error
	WorkSiteIdx   func(context.Context) error
	EmployeeIdx   func(context.Context) error
	AttendanceIdx func(context.Context) error
	AuditIdx      func(context.Context) error
	HelloIdx      func(context.Context) error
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
			RefreshTokens:  am,
			WorkSites:      wsMem.NewWorkSiteRepo(),
			Employees:      empMem.NewEmployeeRepo(),
			Attendance:     attMem.NewAttendanceRepo(),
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
		atm := attMongo.NewAttendanceRepo(db)
		aum := auMongo.NewAuditRepo(db)
		hm := helloMongo.NewHelloRepo(db)
		sm := setupMongo.NewDraftRepo(db)
		return &StoreSet{
			UnitOfWork:     uow.NewMongoUnitOfWork(client),
			MigrationStore: migStore,
			Companies:      cm,
			Users:          am,
			RefreshTokens:  am,
			WorkSites:      wm,
			Employees:      em,
			Attendance:     atm,
			Audit:          aum,
			Hello:          hm,
			WizardDrafts:   sm,
			CompanyIdx:     cm.EnsureIndexes,
			AuthIdx:        am.EnsureIndexes,
			WorkSiteIdx:    wm.EnsureIndexes,
			EmployeeIdx:    em.EnsureIndexes,
			AttendanceIdx:  atm.EnsureIndexes,
			AuditIdx:       aum.EnsureIndexes,
			HelloIdx:       hm.EnsureIndexes,
		}, nil
	default:
		return nil, fmt.Errorf("unknown DB_ADAPTER %q (supported: memory, mongo)", adapter)
	}
}
