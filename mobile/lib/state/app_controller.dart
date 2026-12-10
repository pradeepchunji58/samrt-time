import 'package:flutter/foundation.dart';

import '../l10n/app_strings.dart';
import '../models/mobile_models.dart';
import '../services/mobile_api_client.dart';
import '../services/secure_session_store.dart';

enum AppRouteStage {
  booting,
  serverUrl,
  login,
  updateRequired,
  forcePasswordChange,
  appLock,
  home,
}

class AppController extends ChangeNotifier {
  final SecureSessionStore storage = SecureSessionStore();
  final MobileApiClient api = MobileApiClient();

  AppRouteStage stage = AppRouteStage.booting;
  String language = 'en';
  bool appLockEnabled = false;
  bool hasPinSet = false;

  String? serverBaseUrl;
  String? companyCode;
  ServerConfig? verifiedConfig;

  EmployeeIdentity? me;
  HomeDayRecord? homeData;
  ZonesResponse? zonesData;
  CalendarMonthData? calendarData;
  MobileProfilePayload? profileData;
  List<MobileNotificationItem> notifications = const [];
  int unreadCount = 0;

  String? sessionNotice;

  AppStrings get strings => AppStrings(language);
  bool get isRtl => language == 'ar';

  AppController() {
    api.onSessionRejected = _handleSessionRejected;
    api.onPasswordChangeRequired = _handlePasswordChangeRequired;
  }

  static bool isVersionBelowMinimum(String current, String minimum) {
    int part(List<String> list, int index) {
      if (index >= list.length) return 0;
      final clean = list[index].split('+').first.trim();
      return int.tryParse(clean) ?? 0;
    }

    final curParts = current.split('.');
    final minParts = minimum.split('.');
    for (int i = 0; i < 3; i++) {
      final c = part(curParts, i);
      final m = part(minParts, i);
      if (c < m) return true;
      if (c > m) return false;
    }
    return false;
  }

  String get effectiveServerUrl {
    if (serverBaseUrl != null && serverBaseUrl!.trim().isNotEmpty) {
      return serverBaseUrl!.trim();
    }
    return MobileApiClient.builtInApiBaseUrl.replaceAll(RegExp(r'/+$'), '');
  }

  Future<void> bootstrap() async {
    language = await storage.readLanguage();
    appLockEnabled = await storage.isAppLockEnabled();
    hasPinSet = await storage.hasPin();

    final savedServer = await storage.readServerConfig();
    serverBaseUrl = (savedServer.url != null && savedServer.url!.trim().isNotEmpty)
        ? savedServer.url!.trim()
        : MobileApiClient.builtInApiBaseUrl.replaceAll(RegExp(r'/+$'), '');
    companyCode = savedServer.companyCode;

    final token = await storage.readToken();
    api.configure(baseUrl: effectiveServerUrl, token: token);

    try {
      verifiedConfig = await api.fetchConfig(effectiveServerUrl, companyCode: companyCode);
      if (verifiedConfig != null &&
          isVersionBelowMinimum(
            MobileApiClient.appVersion,
            verifiedConfig!.minimumAppVersion,
          )) {
        stage = AppRouteStage.updateRequired;
        notifyListeners();
        return;
      }
    } catch (_) {
      // Proceed cleanly using built-in address; login handles connectivity errors gracefully.
    }

    if (token == null || token.isEmpty) {
      stage = AppRouteStage.login;
      notifyListeners();
      return;
    }

    // Validate persistent opaque session token directly against /me
    try {
      final identity = await api.fetchMe();
      me = identity;
      language = identity.languagePreference == 'ar' ? 'ar' : 'en';
      await storage.saveLanguage(language);

      if (identity.mustChangePassword) {
        stage = AppRouteStage.forcePasswordChange;
      } else if (appLockEnabled && hasPinSet) {
        stage = AppRouteStage.appLock;
      } else {
        await refreshDashboardAndUnread();
        stage = AppRouteStage.home;
      }
    } on ApiException catch (e) {
      if (e.statusCode == 401) {
        await storage.clearToken();
        api.setToken(null);
        sessionNotice = e.message;
        stage = AppRouteStage.login;
      } else if (e.code == 'PASSWORD_CHANGE_REQUIRED') {
        stage = AppRouteStage.forcePasswordChange;
      } else {
        // Transient server/network issue: preserve stored session and open Home so user stays signed in.
        stage = (appLockEnabled && hasPinSet) ? AppRouteStage.appLock : AppRouteStage.home;
      }
    } catch (_) {
      stage = (appLockEnabled && hasPinSet) ? AppRouteStage.appLock : AppRouteStage.home;
    }
    notifyListeners();
  }

  Future<ServerConfig?> previewCompanyByCode(String rawCode) async {
    final trimmed = rawCode.trim().toUpperCase();
    if (trimmed.isEmpty) return null;
    try {
      final cfg = await api.fetchConfig(effectiveServerUrl, companyCode: trimmed);
      verifiedConfig = cfg;
      companyCode = cfg.companyCode ?? trimmed;
      if (isVersionBelowMinimum(MobileApiClient.appVersion, cfg.minimumAppVersion)) {
        stage = AppRouteStage.updateRequired;
      }
      notifyListeners();
      return cfg;
    } catch (_) {
      return null;
    }
  }

  Future<ServerConfig> verifyAndSaveServerUrl(String rawUrlInput) async {
    final parsed = parseServerUrlInput(rawUrlInput);
    if (parsed == null) {
      throw const ApiException(
        statusCode: 400,
        message: 'Enter a valid http:// or https:// company server URL.',
      );
    }
    final config = await api.fetchConfig(parsed.baseUrl, companyCode: parsed.companyCode);
    serverBaseUrl = parsed.baseUrl;
    companyCode = parsed.companyCode ?? config.companyCode;
    verifiedConfig = config;
    api.configure(baseUrl: serverBaseUrl!);

    await storage.saveServerConfig(
      serverBaseUrl: serverBaseUrl!,
      companyCode: companyCode,
      companyName: config.companyName,
      logoUrl: config.logoUrl,
    );
    if (isVersionBelowMinimum(MobileApiClient.appVersion, config.minimumAppVersion)) {
      stage = AppRouteStage.updateRequired;
    }
    notifyListeners();
    return config;
  }

  void proceedToLogin() {
    stage = AppRouteStage.login;
    notifyListeners();
  }

  Future<void> resetServerConfiguration() async {
    await storage.clearToken();
    await storage.clearServerConfig();
    api.setToken(null);
    me = null;
    verifiedConfig = null;
    serverBaseUrl = MobileApiClient.builtInApiBaseUrl.replaceAll(RegExp(r'/+$'), '');
    companyCode = null;
    api.configure(baseUrl: serverBaseUrl!);
    stage = AppRouteStage.login;
    notifyListeners();
  }

  Future<void> login({
    String? companyCodeOverride,
    required String employeeId,
    required String password,
  }) async {
    sessionNotice = null;
    final deviceId = await storage.getOrCreateDeviceId();
    final effectiveCode =
        (companyCodeOverride != null && companyCodeOverride.trim().isNotEmpty)
            ? companyCodeOverride.trim()
            : companyCode;
    final res = await api.login(
      companyCode: effectiveCode,
      employeeId: employeeId,
      password: password,
      deviceId: deviceId,
      deviceLabel: 'Smart Attendance Mobile',
    );
    await storage.saveToken(res.token);
    api.setToken(res.token);

    if (effectiveCode != null && effectiveCode.isNotEmpty) {
      companyCode = effectiveCode;
    }

    me = await api.fetchMe();
    if (me != null) {
      language = me!.languagePreference == 'ar' ? 'ar' : 'en';
      await storage.saveLanguage(language);
    }

    if (res.mustChangePassword || (me?.mustChangePassword ?? false)) {
      stage = AppRouteStage.forcePasswordChange;
    } else {
      await refreshDashboardAndUnread();
      stage = AppRouteStage.home;
    }
    notifyListeners();
  }

  Future<void> completeForcedPasswordChange({
    required String currentPassword,
    required String newPassword,
  }) async {
    await api.changePassword(
      currentPassword: currentPassword,
      newPassword: newPassword,
    );
    me = await api.fetchMe();
    await refreshDashboardAndUnread();
    stage = AppRouteStage.home;
    notifyListeners();
  }

  void unlockFromAppLock() {
    stage = AppRouteStage.home;
    notifyListeners();
    refreshDashboardAndUnread();
  }

  Future<void> refreshDashboardAndUnread() async {
    final results = await Future.wait([
      api.fetchMe().catchError((_) => me!),
      api.fetchHome().catchError((_) => homeData),
      api.fetchZones().catchError((_) => zonesData),
      api.fetchNotifications().catchError((_) => (items: notifications, unreadCount: unreadCount)),
    ]);
    if (results[0] != null) me = results[0] as EmployeeIdentity;
    if (results[1] != null) homeData = results[1] as HomeDayRecord?;
    if (results[2] != null) zonesData = results[2] as ZonesResponse?;
    final notifRes = results[3] as ({List<MobileNotificationItem> items, int unreadCount});
    notifications = notifRes.items;
    unreadCount = notifRes.unreadCount;
    notifyListeners();
  }

  Future<void> loadHome() async {
    homeData = await api.fetchHome();
    notifyListeners();
  }

  Future<void> loadZones() async {
    zonesData = await api.fetchZones();
    notifyListeners();
  }

  Future<void> loadCalendar(String month) async {
    calendarData = await api.fetchCalendar(month);
    notifyListeners();
  }

  Future<List<AttendanceAppealItem>> fetchAppeals() async {
    return api.fetchAppeals();
  }

  Future<AttendanceAppealItem> submitAppeal({
    required String workDateLocal,
    required String requestedCheckInLocal,
    required String requestedCheckOutLocal,
    required String reasonCategory,
    String? reasonNote,
    String? attachmentName,
    String? attachmentMime,
    List<int>? attachmentBytes,
  }) async {
    final item = await api.submitAppeal(
      workDateLocal: workDateLocal,
      requestedCheckInLocal: requestedCheckInLocal,
      requestedCheckOutLocal: requestedCheckOutLocal,
      reasonCategory: reasonCategory,
      reasonNote: reasonNote,
      attachmentName: attachmentName,
      attachmentMime: attachmentMime,
      attachmentBytes: attachmentBytes,
    );
    await loadHome().catchError((_) => null);
    return item;
  }

  Future<void> loadNotifications() async {
    final res = await api.fetchNotifications();
    notifications = res.items;
    unreadCount = res.unreadCount;
    notifyListeners();
  }

  Future<void> markNotificationsRead({List<String>? ids, bool all = false}) async {
    unreadCount = await api.markNotificationsRead(ids: ids, all: all);
    final res = await api.fetchNotifications();
    notifications = res.items;
    unreadCount = res.unreadCount;
    notifyListeners();
  }

  Future<void> loadProfile() async {
    profileData = await api.fetchProfile();
    notifyListeners();
  }

  Future<void> saveProfile({
    required Map<String, dynamic> fields,
    required bool submit,
  }) async {
    profileData = await api.updateProfile(fields: fields, submit: submit);
    me = await api.fetchMe().catchError((_) => me!);
    notifyListeners();
  }

  Future<void> setLanguage(String nextLang) async {
    final normalized = nextLang == 'ar' ? 'ar' : 'en';
    language = normalized;
    await storage.saveLanguage(normalized);
    notifyListeners();
    if (api.hasToken) {
      try {
        await api.updateLanguage(normalized);
      } catch (_) {
        // Keep local preference even if offline; synced when connected.
      }
    }
  }

  Future<void> configureAppLock({required bool enabled, String? newPin}) async {
    if (enabled && newPin != null && newPin.isNotEmpty) {
      await storage.savePin(newPin);
      hasPinSet = true;
    }
    await storage.setAppLockEnabled(enabled);
    appLockEnabled = enabled;
    if (!enabled) {
      hasPinSet = false;
    }
    notifyListeners();
  }

  Future<void> logoutThisDevice() async {
    await api.logout();
    await storage.clearToken();
    api.setToken(null);
    me = null;
    homeData = null;
    zonesData = null;
    calendarData = null;
    profileData = null;
    notifications = const [];
    unreadCount = 0;
    stage = AppRouteStage.login;
    notifyListeners();
  }

  void _handleSessionRejected() {
    storage.clearToken();
    api.setToken(null);
    me = null;
    sessionNotice = 'Session revoked or expired. Please sign in again.';
    stage = AppRouteStage.login;
    notifyListeners();
  }

  void _handlePasswordChangeRequired() {
    stage = AppRouteStage.forcePasswordChange;
    notifyListeners();
  }
}
