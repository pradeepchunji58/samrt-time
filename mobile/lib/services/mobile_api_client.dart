import 'dart:convert';
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../models/mobile_models.dart';

class ApiException implements Exception {
  final int statusCode;
  final String message;
  final String? code;
  final Map<String, dynamic>? payload;

  const ApiException({
    required this.statusCode,
    required this.message,
    this.code,
    this.payload,
  });

  @override
  String toString() => message;
}

class ParsedServerTarget {
  final String baseUrl;
  final String? companyCode;

  const ParsedServerTarget({required this.baseUrl, this.companyCode});
}

/// Parses either a base server URL (e.g. https://host) or a scanned web-admin
/// QR URL (e.g. https://host/api/v1/mobile/config?companyCode=DEMO).
ParsedServerTarget? parseServerUrlInput(String rawInput) {
  final trimmed = rawInput.trim();
  if (trimmed.isEmpty) return null;
  final normalizedRaw = trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : 'https://$trimmed';
  final uri = Uri.tryParse(normalizedRaw);
  if (uri == null || !uri.hasAuthority || (uri.scheme != 'http' && uri.scheme != 'https')) {
    return null;
  }
  final portPart = uri.hasPort ? ':${uri.port}' : '';
  final base = '${uri.scheme}://${uri.host}$portPart';
  final code = uri.queryParameters['companyCode']?.trim();
  return ParsedServerTarget(
    baseUrl: base,
    companyCode: (code != null && code.isNotEmpty) ? code.toUpperCase() : null,
  );
}

class MobileApiClient {
  static const String appVersion = '1.0.0';
  static const String builtInApiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://tdc-work.ai.studio',
  );

  final http.Client _client;
  String _baseUrl = builtInApiBaseUrl;
  String? _token;
  VoidCallback? onSessionRejected;
  VoidCallback? onPasswordChangeRequired;

  MobileApiClient({http.Client? httpClient}) : _client = httpClient ?? http.Client();

  String get baseUrl => _baseUrl;
  bool get hasToken => _token != null && _token!.isNotEmpty;

  void configure({required String baseUrl, String? token}) {
    _baseUrl = baseUrl.replaceAll(RegExp(r'/+$'), '');
    _token = token;
  }

  void setToken(String? token) {
    _token = token;
  }

  String resolveUrl(String? path) {
    if (path == null || path.isEmpty) return '';
    if (path.startsWith('http://') || path.startsWith('https://')) {
      return path;
    }
    return '$_baseUrl${path.startsWith('/') ? path : '/$path'}';
  }

  Map<String, String> authHeaders() {
    if (_token == null || _token!.isEmpty) return const {};
    return {'Authorization': 'Bearer $_token'};
  }

  String _platformName() {
    if (kIsWeb) return 'web';
    if (Platform.isIOS) return 'ios';
    if (Platform.isAndroid) return 'android';
    return 'mobile';
  }

  Future<Map<String, dynamic>> _requestJson(
    String method,
    String path, {
    Map<String, dynamic>? body,
    bool authenticated = true,
    String? overrideBaseUrl,
  }) async {
    final root = (overrideBaseUrl ?? _baseUrl).replaceAll(RegExp(r'/+$'), '');
    if (root.isEmpty) {
      throw const ApiException(statusCode: 0, message: 'Server URL is not configured');
    }
    final uri = Uri.parse('$root/api/v1/mobile$path');
    final headers = <String, String>{
      'Accept': 'application/json',
      if (body != null) 'Content-Type': 'application/json',
      if (authenticated && _token != null && _token!.isNotEmpty)
        'Authorization': 'Bearer $_token',
    };

    late http.Response res;
    switch (method) {
      case 'GET':
        res = await _client.get(uri, headers: headers).timeout(const Duration(seconds: 20));
        break;
      case 'PUT':
        res = await _client
            .put(uri, headers: headers, body: body != null ? jsonEncode(body) : null)
            .timeout(const Duration(seconds: 20));
        break;
      case 'POST':
      default:
        res = await _client
            .post(uri, headers: headers, body: body != null ? jsonEncode(body) : null)
            .timeout(const Duration(seconds: 20));
        break;
    }

    if (res.statusCode == 204) {
      return const {};
    }

    Map<String, dynamic> decoded = const {};
    if (res.body.isNotEmpty) {
      try {
        final raw = jsonDecode(res.body);
        if (raw is Map<String, dynamic>) {
          decoded = raw;
        }
      } catch (_) {
        decoded = const {};
      }
    }

    if (res.statusCode == 401 && authenticated) {
      onSessionRejected?.call();
      throw ApiException(
        statusCode: 401,
        code: decoded['code']?.toString(),
        message: (decoded['error'] ?? 'Your session expired or was revoked.').toString(),
        payload: decoded,
      );
    }

    if (res.statusCode == 403 && decoded['code'] == 'PASSWORD_CHANGE_REQUIRED') {
      onPasswordChangeRequired?.call();
      throw ApiException(
        statusCode: 403,
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: (decoded['error'] ?? 'Password change required').toString(),
        payload: decoded,
      );
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw ApiException(
        statusCode: res.statusCode,
        code: decoded['code']?.toString(),
        message: (decoded['error'] ?? decoded['message'] ?? 'Request failed (${res.statusCode})').toString(),
        payload: decoded,
      );
    }

    return decoded;
  }

  Future<ServerConfig> fetchConfig(String baseUrl, {String? companyCode}) async {
    final qs = companyCode != null && companyCode.trim().isNotEmpty
        ? '?company=${Uri.encodeQueryComponent(companyCode.trim())}'
        : '';
    final json = await _requestJson(
      'GET',
      '/config$qs',
      authenticated: false,
      overrideBaseUrl: baseUrl,
    );
    return ServerConfig.fromJson(json);
  }

  Future<LoginResult> login({
    String? companyCode,
    required String employeeId,
    required String password,
    required String deviceId,
    required String deviceLabel,
  }) async {
    final json = await _requestJson(
      'POST',
      '/auth/login',
      authenticated: false,
      body: {
        if (companyCode != null && companyCode.trim().isNotEmpty)
          'companyCode': companyCode.trim(),
        'employeeId': employeeId.trim(),
        'password': password,
        'deviceId': deviceId,
        'deviceName': deviceLabel,
        'platform': _platformName(),
        'appVersion': appVersion,
      },
    );
    return LoginResult.fromJson(json);
  }

  Future<void> logout() async {
    try {
      await _requestJson('POST', '/auth/logout', body: const {});
    } catch (_) {
      // Clear local session regardless of network errors during logout.
    }
  }

  Future<void> changePassword({
    required String currentPassword,
    required String newPassword,
  }) async {
    await _requestJson(
      'POST',
      '/auth/change-password',
      body: {
        'currentPassword': currentPassword,
        'newPassword': newPassword,
      },
    );
  }

  Future<EmployeeIdentity> fetchMe() async {
    final json = await _requestJson('GET', '/me');
    return EmployeeIdentity.fromJson(json);
  }

  Future<void> updateLanguage(String language) async {
    await _requestJson('PUT', '/me/language', body: {'language': language});
  }

  Future<HomeDayRecord> fetchHome() async {
    final json = await _requestJson('GET', '/home');
    return HomeDayRecord.fromJson(json);
  }

  Future<CalendarMonthData> fetchCalendar(String month) async {
    final json = await _requestJson(
      'GET',
      '/calendar?month=${Uri.encodeQueryComponent(month)}',
    );
    return CalendarMonthData.fromJson(json);
  }

  Future<ZonesResponse> fetchZones() async {
    final json = await _requestJson('GET', '/zones');
    return ZonesResponse.fromJson(json);
  }

  Future<PrecheckResult> precheckPunch({
    required double latitude,
    required double longitude,
    required double accuracy,
  }) async {
    final json = await _requestJson(
      'POST',
      '/punch/precheck',
      body: {
        'latitude': latitude,
        'longitude': longitude,
        'accuracy': accuracy,
      },
    );
    return PrecheckResult.fromJson(json);
  }

  Future<PunchResponse> submitPunch({
    required String type, // 'check-in' or 'check-out'
    required double latitude,
    required double longitude,
    required double accuracy,
    required String deviceId,
    required bool mockedLocation,
    required String idempotencyKey,
    String? source,
    String? qrToken,
    String? earlyCheckoutReason,
    String? reason,
    String? fieldActivityCategory,
    String? fieldActivityComment,
    String? fieldActivityAttachmentName,
    String? fieldActivityAttachmentDataUrl,
  }) async {
    final json = await _requestJson(
      'POST',
      '/punch',
      body: {
        'type': type,
        'latitude': latitude,
        'longitude': longitude,
        'accuracy': accuracy,
        'deviceTime': DateTime.now().toUtc().toIso8601String(),
        'deviceId': deviceId,
        'mockedLocation': mockedLocation,
        'idempotencyKey': idempotencyKey,
        if (source != null && source.trim().isNotEmpty) 'source': source.trim(),
        if (qrToken != null && qrToken.trim().isNotEmpty) 'qrToken': qrToken.trim(),
        if (earlyCheckoutReason != null && earlyCheckoutReason.trim().isNotEmpty)
          'earlyCheckoutReason': earlyCheckoutReason.trim(),
        if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim(),
        if (fieldActivityCategory != null && fieldActivityCategory.trim().isNotEmpty)
          'fieldActivityCategory': fieldActivityCategory.trim(),
        if (fieldActivityComment != null && fieldActivityComment.trim().isNotEmpty)
          'fieldActivityComment': fieldActivityComment.trim(),
        if (fieldActivityAttachmentName != null &&
            fieldActivityAttachmentName.trim().isNotEmpty)
          'fieldActivityAttachmentName': fieldActivityAttachmentName.trim(),
        if (fieldActivityAttachmentDataUrl != null &&
            fieldActivityAttachmentDataUrl.trim().isNotEmpty)
          'fieldActivityAttachmentDataUrl': fieldActivityAttachmentDataUrl.trim(),
      },
    );
    return PunchResponse.fromJson(json);
  }

  Future<List<AttendanceAppealItem>> fetchAppeals() async {
    final json = await _requestJson('GET', '/appeals');
    return (json['items'] as List<dynamic>?)
            ?.map((e) => AttendanceAppealItem.fromJson(e as Map<String, dynamic>))
            .toList() ??
        const <AttendanceAppealItem>[];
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
    final json = await _requestJson(
      'POST',
      '/appeals',
      body: {
        'workDateLocal': workDateLocal,
        'requestedCheckInLocal': requestedCheckInLocal,
        'requestedCheckOutLocal': requestedCheckOutLocal,
        'reasonCategory': reasonCategory,
        if (reasonNote != null && reasonNote.trim().isNotEmpty) 'reasonNote': reasonNote.trim(),
        if (attachmentBytes != null && attachmentName != null)
          'proofFile': {
            'originalName': attachmentName,
            'mimeType': attachmentMime ?? 'application/octet-stream',
            'dataBase64': base64Encode(attachmentBytes),
          },
      },
    );
    return AttendanceAppealItem.fromJson(json['appeal'] as Map<String, dynamic>? ?? const {});
  }

  Future<({List<MobileNotificationItem> items, int unreadCount})> fetchNotifications() async {
    final json = await _requestJson('GET', '/notifications');
    final items = (json['items'] as List<dynamic>?)
            ?.map((e) => MobileNotificationItem.fromJson(e as Map<String, dynamic>))
            .toList() ??
        const <MobileNotificationItem>[];
    final unreadCount = (json['unreadCount'] as num?)?.toInt() ??
        items.where((n) => !n.read).length;
    return (items: items, unreadCount: unreadCount);
  }

  Future<int> markNotificationsRead({List<String>? ids, bool all = false}) async {
    final json = await _requestJson(
      'POST',
      '/notifications/read',
      body: {
        if (ids != null && ids.isNotEmpty) 'ids': ids,
        'all': all,
      },
    );
    return (json['unreadCount'] as num?)?.toInt() ?? 0;
  }

  Future<void> registerPushToken({
    required String pushToken,
    required String deviceId,
  }) async {
    await _requestJson(
      'POST',
      '/notifications/push-token',
      body: {
        'pushToken': pushToken,
        'deviceId': deviceId,
        'platform': _platformName(),
        'appVersion': appVersion,
      },
    );
  }

  Future<MobileProfilePayload> fetchProfile() async {
    final json = await _requestJson('GET', '/profile');
    return MobileProfilePayload.fromJson(json);
  }

  Future<MobileProfilePayload> updateProfile({
    required Map<String, dynamic> fields,
    required bool submit,
  }) async {
    final json = await _requestJson(
      'PUT',
      '/profile',
      body: {
        ...fields,
        'submit': submit,
      },
    );
    return MobileProfilePayload.fromJson(json);
  }

  Future<MyDocumentsOverview> fetchMyDocuments() async {
    final json = await _requestJson('GET', '/documents');
    return MyDocumentsOverview.fromJson(json);
  }

  Future<UploadedDocItem> uploadProfileDocument({
    required String kind,
    required String fileName,
    required String mimeType,
    required List<int> bytes,
  }) async {
    final json = await _requestJson(
      'POST',
      '/profile/documents',
      body: {
        'kind': kind,
        'originalName': fileName,
        'mimeType': mimeType,
        'dataBase64': base64Encode(bytes),
      },
    );
    return UploadedDocItem.fromJson(
      json['document'] as Map<String, dynamic>? ?? const {},
    );
  }

  Future<PhotoPipelineResult> submitStandardPhoto({
    required String fileName,
    required String mimeType,
    required List<int> bytes,
    required PhotoAdjustmentsInput adjustments,
    required bool previewOnly,
    required bool consentAccepted,
  }) async {
    final json = await _requestJson(
      'POST',
      '/profile/photo',
      body: {
        'originalName': fileName,
        'mimeType': mimeType,
        'dataBase64': base64Encode(bytes),
        'adjustments': adjustments.toJson(),
        'previewOnly': previewOnly,
        'consentAccepted': consentAccepted,
      },
    );
    return PhotoPipelineResult.fromJson(json);
  }

  Future<PhotoPipelineResult> reprocessStandardPhoto({
    required PhotoAdjustmentsInput adjustments,
    required bool previewOnly,
    required bool consentAccepted,
  }) async {
    final json = await _requestJson(
      'POST',
      '/profile/photo/reprocess',
      body: {
        'adjustments': adjustments.toJson(),
        'previewOnly': previewOnly,
        'consentAccepted': consentAccepted,
      },
    );
    return PhotoPipelineResult.fromJson(json);
  }

  Future<Map<String, dynamic>> sendLocationPing({
    required double latitude,
    required double longitude,
    double? accuracyMeters,
    String? capturedAtUtc,
  }) async {
    return _requestJson(
      'POST',
      '/location-pings',
      body: {
        'latitude': latitude,
        'longitude': longitude,
        if (accuracyMeters != null) 'accuracyMeters': accuracyMeters,
        'capturedAtUtc': capturedAtUtc ?? DateTime.now().toUtc().toIso8601String(),
      },
    );
  }
}
