package events

const (
	EventBootstrapped         = "auth.bootstrapped"
	EventUserLoggedIn         = "auth.user_logged_in"
	EventLoginFailed          = "auth.login_failed"
	EventUserLoggedOut        = "auth.user_logged_out"
	EventLoginLocked          = "auth.login_locked"
	EventSessionRevoked       = "auth.session_revoked"
	EventPasswordChanged      = "auth.password_changed"
	EventPasswordResetByHR    = "auth.password_reset_by_hr"
	EventPreferencesUpdated   = "auth.preferences_updated"
)
