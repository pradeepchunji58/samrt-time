package mongo

import (
	"context"
	"errors"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/auth/domain"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/uow"
)

type userDoc struct {
	ID                 string    `bson:"_id"`
	CompanyID          string    `bson:"companyId"`
	EmployeeCode       string    `bson:"employeeCode,omitempty"`
	Email              string    `bson:"email"`
	FullName           string    `bson:"fullName"`
	PasswordHash       string    `bson:"passwordHash"`
	MustChangePassword bool      `bson:"mustChangePassword"`
	Role               string    `bson:"role"`
	AssignedProjectIDs []string  `bson:"assignedProjectIds,omitempty"`
	ThemePreference    string    `bson:"themePreference,omitempty"`
	LanguagePreference string    `bson:"languagePreference,omitempty"`
	Active             bool      `bson:"active"`
	CreatedAtUTC       time.Time `bson:"createdAtUtc"`
}

type sessionDoc struct {
	ID                   string     `bson:"_id"`
	UserID               string     `bson:"userId"`
	CompanyID            string     `bson:"companyId"`
	Scope                string     `bson:"scope"`
	SessionKind          string     `bson:"sessionKind,omitempty"`
	InvitationID         string     `bson:"invitationId,omitempty"`
	TokenHash            string     `bson:"tokenHash"`
	DeviceLabel          string     `bson:"deviceLabel"`
	DeviceID             string     `bson:"deviceId,omitempty"`
	Platform             string     `bson:"platform,omitempty"`
	AppVersion           string     `bson:"appVersion,omitempty"`
	PushToken            string     `bson:"pushToken,omitempty"`
	IPAddress            string     `bson:"ipAddress"`
	CustomIdleNs         int64      `bson:"customIdleNs,omitempty"`
	IdleExpiresAtUTC     time.Time  `bson:"idleExpiresAtUtc"`
	AbsoluteExpiresAtUTC time.Time  `bson:"absoluteExpiresAtUtc"`
	LastSeenAtUTC        time.Time  `bson:"lastSeenAtUtc"`
	RevokedAtUTC         *time.Time `bson:"revokedAtUtc,omitempty"`
	CreatedAtUTC         time.Time  `bson:"createdAtUtc"`
}

type lockoutDoc struct {
	Key            string     `bson:"_id"`
	FailedAttempts int        `bson:"failedAttempts"`
	FirstFailedAt  time.Time  `bson:"firstFailedAt"`
	LockedUntilUTC *time.Time `bson:"lockedUntilUtc,omitempty"`
}

type AuthRepo struct {
	users    *mongo.Collection
	sessions *mongo.Collection
	lockouts *mongo.Collection
}

func NewAuthRepo(db *mongo.Database) *AuthRepo {
	return &AuthRepo{
		users:    db.Collection("users"),
		sessions: db.Collection("sessions"),
		lockouts: db.Collection("login_attempts"),
	}
}

func (r *AuthRepo) EnsureIndexes(ctx context.Context) error {
	if _, err := r.users.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "email", Value: 1}}, Options: options.Index().SetUnique(true)},
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "employeeCode", Value: 1}}},
	}); err != nil {
		return err
	}
	_, err := r.sessions.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "tokenHash", Value: 1}}, Options: options.Index().SetUnique(true)},
		{Keys: bson.D{{Key: "userId", Value: 1}, {Key: "createdAtUtc", Value: -1}}},
	})
	return err
}

func (r *AuthRepo) CountAll(ctx context.Context) (int64, error) {
	return r.users.CountDocuments(ctx, bson.M{})
}

func (r *AuthRepo) Create(ctx context.Context, u domain.User) error {
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	themePref := strings.TrimSpace(u.ThemePreference)
	if themePref == "" {
		themePref = "system"
	}
	langPref := strings.TrimSpace(u.LanguagePreference)
	if langPref != "ar" {
		langPref = "en"
	}
	doc := userDoc{
		ID:                 u.ID,
		CompanyID:          u.CompanyID,
		EmployeeCode:       strings.TrimSpace(u.EmployeeCode),
		Email:              strings.ToLower(strings.TrimSpace(u.Email)),
		FullName:           u.FullName,
		PasswordHash:       u.PasswordHash,
		MustChangePassword: u.MustChangePassword,
		Role:               string(u.Role),
		AssignedProjectIDs: append([]string(nil), u.AssignedProjectIDs...),
		ThemePreference:    themePref,
		LanguagePreference: langPref,
		Active:             u.Active,
		CreatedAtUTC:       u.CreatedAtUTC,
	}
	_, err := r.users.InsertOne(ctx, doc)
	if mongo.IsDuplicateKeyError(err) {
		return domain.ErrUserExists
	}
	return err
}

func (r *AuthRepo) FindByEmail(ctx context.Context, email string) (domain.User, error) {
	var doc userDoc
	err := r.users.FindOne(ctx, bson.M{"email": strings.ToLower(strings.TrimSpace(email))}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.User{}, domain.ErrInvalidCredentials
	}
	if err != nil {
		return domain.User{}, err
	}
	return toUser(doc), nil
}

func (r *AuthRepo) FindByCompanyIdentifier(ctx context.Context, companyID, identifier string) (domain.User, error) {
	target := strings.TrimSpace(identifier)
	targetLower := strings.ToLower(target)
	orCond := bson.A{
		bson.M{"email": targetLower},
		bson.M{"employeeCode": target},
		bson.M{"employeeCode": strings.ToUpper(target)},
	}
	filter := bson.M{"$or": orCond}
	if companyID != "" {
		filter["companyId"] = companyID
	}
	var doc userDoc
	err := r.users.FindOne(ctx, filter).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.User{}, domain.ErrInvalidCredentials
	}
	if err != nil {
		return domain.User{}, err
	}
	return toUser(doc), nil
}

func (r *AuthRepo) FindByID(ctx context.Context, id string) (domain.User, error) {
	var doc userDoc
	err := r.users.FindOne(ctx, bson.M{"_id": id}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.User{}, domain.ErrInvalidCredentials
	}
	if err != nil {
		return domain.User{}, err
	}
	return toUser(doc), nil
}

func (r *AuthRepo) UpdatePassword(ctx context.Context, userID, passwordHash string, mustChange bool) error {
	res, err := r.users.UpdateOne(ctx, bson.M{"_id": userID}, bson.M{
		"$set": bson.M{"passwordHash": passwordHash, "mustChangePassword": mustChange},
	})
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrInvalidCredentials
	}
	return nil
}

func (r *AuthRepo) UpdateThemePreference(ctx context.Context, userID, theme string) error {
	res, err := r.users.UpdateOne(ctx, bson.M{"_id": userID}, bson.M{
		"$set": bson.M{"themePreference": theme},
	})
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrInvalidCredentials
	}
	return nil
}

func (r *AuthRepo) UpdateLanguagePreference(ctx context.Context, userID, language string) error {
	res, err := r.users.UpdateOne(ctx, bson.M{"_id": userID}, bson.M{
		"$set": bson.M{"languagePreference": language},
	})
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrInvalidCredentials
	}
	return nil
}

func (r *AuthRepo) Save(ctx context.Context, s domain.Session) error {
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err := r.sessions.InsertOne(ctx, sessionDoc{
		ID:                   s.ID,
		UserID:               s.UserID,
		CompanyID:            s.CompanyID,
		Scope:                string(s.Scope),
		SessionKind:          s.SessionKind,
		InvitationID:         s.InvitationID,
		TokenHash:            s.TokenHash,
		DeviceLabel:          s.DeviceLabel,
		DeviceID:             s.DeviceID,
		Platform:             s.Platform,
		AppVersion:           s.AppVersion,
		PushToken:            s.PushToken,
		IPAddress:            s.IPAddress,
		CustomIdleNs:         int64(s.CustomIdleTTL),
		IdleExpiresAtUTC:     s.IdleExpiresAtUTC,
		AbsoluteExpiresAtUTC: s.AbsoluteExpiresAtUTC,
		LastSeenAtUTC:        s.LastSeenAtUTC,
		RevokedAtUTC:         s.RevokedAtUTC,
		CreatedAtUTC:         s.CreatedAtUTC,
	})
	return err
}

func (r *AuthRepo) FindByHash(ctx context.Context, tokenHash string) (domain.Session, error) {
	var d sessionDoc
	err := r.sessions.FindOne(ctx, bson.M{"tokenHash": tokenHash}).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.Session{}, domain.ErrSessionInvalid
	}
	if err != nil {
		return domain.Session{}, err
	}
	return toSession(d), nil
}

func (r *AuthRepo) Touch(ctx context.Context, sessionID string, seenAt, newIdleExpiry time.Time) error {
	_, err := r.sessions.UpdateOne(ctx, bson.M{"_id": sessionID}, bson.M{
		"$set": bson.M{"lastSeenAtUtc": seenAt, "idleExpiresAtUtc": newIdleExpiry},
	})
	return err
}

func (r *AuthRepo) UpdateSessionMetadata(ctx context.Context, sessionID, deviceID, platform, appVersion, pushToken string) error {
	set := bson.M{}
	if strings.TrimSpace(deviceID) != "" {
		set["deviceId"] = strings.TrimSpace(deviceID)
	}
	if strings.TrimSpace(platform) != "" {
		set["platform"] = strings.TrimSpace(platform)
	}
	if strings.TrimSpace(appVersion) != "" {
		set["appVersion"] = strings.TrimSpace(appVersion)
	}
	if strings.TrimSpace(pushToken) != "" {
		set["pushToken"] = strings.TrimSpace(pushToken)
	}
	if len(set) == 0 {
		return nil
	}
	res, err := r.sessions.UpdateOne(ctx, bson.M{"_id": sessionID}, bson.M{"$set": set})
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrSessionInvalid
	}
	return nil
}

func (r *AuthRepo) ListByUser(ctx context.Context, userID string) ([]domain.Session, error) {
	cur, err := r.sessions.Find(ctx, bson.M{"userId": userID}, options.Find().SetSort(bson.D{{Key: "createdAtUtc", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.Session
	for cur.Next(ctx) {
		var d sessionDoc
		if err := cur.Decode(&d); err != nil {
			return nil, err
		}
		out = append(out, toSession(d))
	}
	return out, cur.Err()
}

func (r *AuthRepo) RevokeByID(ctx context.Context, id string) error {
	now := time.Now().UTC()
	_, err := r.sessions.UpdateOne(ctx, bson.M{"_id": id, "revokedAtUtc": nil}, bson.M{"$set": bson.M{"revokedAtUtc": now}})
	return err
}

func (r *AuthRepo) RevokeAllForUser(ctx context.Context, userID string) error {
	now := time.Now().UTC()
	_, err := r.sessions.UpdateMany(ctx, bson.M{"userId": userID, "revokedAtUtc": nil}, bson.M{"$set": bson.M{"revokedAtUtc": now}})
	return err
}

func (r *AuthRepo) RevokeOtherForUser(ctx context.Context, userID, keepSessionID string) (int, error) {
	now := time.Now().UTC()
	res, err := r.sessions.UpdateMany(ctx, bson.M{"userId": userID, "_id": bson.M{"$ne": keepSessionID}, "revokedAtUtc": nil}, bson.M{"$set": bson.M{"revokedAtUtc": now}})
	if err != nil {
		return 0, err
	}
	return int(res.ModifiedCount), nil
}

func (r *AuthRepo) GetLockout(ctx context.Context, key string) (domain.LoginAttemptState, bool, error) {
	var d lockoutDoc
	err := r.lockouts.FindOne(ctx, bson.M{"_id": key}).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.LoginAttemptState{}, false, nil
	}
	if err != nil {
		return domain.LoginAttemptState{}, false, err
	}
	return domain.LoginAttemptState{
		Key:            d.Key,
		FailedAttempts: d.FailedAttempts,
		FirstFailedAt:  d.FirstFailedAt,
		LockedUntilUTC: d.LockedUntilUTC,
	}, true, nil
}

func (r *AuthRepo) SaveLockout(ctx context.Context, state domain.LoginAttemptState) error {
	_, err := r.lockouts.ReplaceOne(ctx, bson.M{"_id": state.Key}, lockoutDoc{
		Key:            state.Key,
		FailedAttempts: state.FailedAttempts,
		FirstFailedAt:  state.FirstFailedAt,
		LockedUntilUTC: state.LockedUntilUTC,
	}, options.Replace().SetUpsert(true))
	return err
}

func (r *AuthRepo) DeleteLockout(ctx context.Context, key string) error {
	_, err := r.lockouts.DeleteOne(ctx, bson.M{"_id": key})
	return err
}

func toUser(d userDoc) domain.User {
	theme := d.ThemePreference
	if theme == "" {
		theme = "system"
	}
	lang := d.LanguagePreference
	if lang != "ar" {
		lang = "en"
	}
	return domain.User{
		ID:                 d.ID,
		CompanyID:          d.CompanyID,
		EmployeeCode:       d.EmployeeCode,
		Email:              d.Email,
		FullName:           d.FullName,
		PasswordHash:       d.PasswordHash,
		MustChangePassword: d.MustChangePassword,
		Role:               security.Role(d.Role),
		AssignedProjectIDs: append([]string(nil), d.AssignedProjectIDs...),
		ThemePreference:    theme,
		LanguagePreference: lang,
		Active:             d.Active,
		CreatedAtUTC:       d.CreatedAtUTC,
	}
}

func toSession(d sessionDoc) domain.Session {
	scope := security.SessionScope(d.Scope)
	if scope == "" {
		scope = security.ScopeWorkspace
	}
	return domain.Session{
		ID:                   d.ID,
		UserID:               d.UserID,
		CompanyID:            d.CompanyID,
		Scope:                scope,
		SessionKind:          d.SessionKind,
		InvitationID:         d.InvitationID,
		TokenHash:            d.TokenHash,
		DeviceLabel:          d.DeviceLabel,
		DeviceID:             d.DeviceID,
		Platform:             d.Platform,
		AppVersion:           d.AppVersion,
		PushToken:            d.PushToken,
		IPAddress:            d.IPAddress,
		CustomIdleTTL:        time.Duration(d.CustomIdleNs),
		IdleExpiresAtUTC:     d.IdleExpiresAtUTC,
		AbsoluteExpiresAtUTC: d.AbsoluteExpiresAtUTC,
		LastSeenAtUTC:        d.LastSeenAtUTC,
		RevokedAtUTC:         d.RevokedAtUTC,
		CreatedAtUTC:         d.CreatedAtUTC,
	}
}
