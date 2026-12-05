import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Persists device session token & optional PIN hash in Keychain (iOS) / Keystore (Android),
/// keeping only non-sensitive server URL and language metadata in SharedPreferences.
class SecureSessionStore {
  static const _kTokenKey = 'sa_device_session_token';
  static const _kPinHashKey = 'sa_app_lock_pin_hash';
  static const _kDeviceIdKey = 'sa_mobile_device_id';

  static const _kServerUrl = 'sa_server_base_url';
  static const _kCompanyCode = 'sa_company_code';
  static const _kCompanyName = 'sa_company_name';
  static const _kCompanyLogoUrl = 'sa_company_logo_url';
  static const _kLanguage = 'sa_language_pref';
  static const _kAppLockEnabled = 'sa_app_lock_enabled';

  final FlutterSecureStorage _secure = const FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
    iOptions: IOSOptions(accessibility: KeychainAccessibility.first_unlock),
  );

  Future<String?> readToken() => _secure.read(key: _kTokenKey);

  Future<void> saveToken(String token) => _secure.write(key: _kTokenKey, value: token);

  Future<void> clearToken() => _secure.delete(key: _kTokenKey);

  Future<String> getOrCreateDeviceId() async {
    final existing = await _secure.read(key: _kDeviceIdKey);
    if (existing != null && existing.trim().isNotEmpty) {
      return existing;
    }
    final rnd = Random.secure();
    final bytes = List<int>.generate(12, (_) => rnd.nextInt(256));
    final generated = 'mob-${base64UrlEncode(bytes).replaceAll('=', '')}';
    await _secure.write(key: _kDeviceIdKey, value: generated);
    return generated;
  }

  Future<void> saveServerConfig({
    required String serverBaseUrl,
    String? companyCode,
    String? companyName,
    String? logoUrl,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kServerUrl, serverBaseUrl);
    if (companyCode != null && companyCode.isNotEmpty) {
      await prefs.setString(_kCompanyCode, companyCode);
    } else {
      await prefs.remove(_kCompanyCode);
    }
    if (companyName != null && companyName.isNotEmpty) {
      await prefs.setString(_kCompanyName, companyName);
    }
    if (logoUrl != null && logoUrl.isNotEmpty) {
      await prefs.setString(_kCompanyLogoUrl, logoUrl);
    } else {
      await prefs.remove(_kCompanyLogoUrl);
    }
  }

  Future<({String? url, String? companyCode, String? companyName, String? logoUrl})>
      readServerConfig() async {
    final prefs = await SharedPreferences.getInstance();
    return (
      url: prefs.getString(_kServerUrl),
      companyCode: prefs.getString(_kCompanyCode),
      companyName: prefs.getString(_kCompanyName),
      logoUrl: prefs.getString(_kCompanyLogoUrl),
    );
  }

  Future<void> clearServerConfig() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_kServerUrl);
    await prefs.remove(_kCompanyCode);
    await prefs.remove(_kCompanyName);
    await prefs.remove(_kCompanyLogoUrl);
  }

  Future<String> readLanguage() async {
    final prefs = await SharedPreferences.getInstance();
    final lang = prefs.getString(_kLanguage);
    return lang == 'ar' ? 'ar' : 'en';
  }

  Future<void> saveLanguage(String lang) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kLanguage, lang == 'ar' ? 'ar' : 'en');
  }

  Future<bool> isAppLockEnabled() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_kAppLockEnabled) ?? false;
  }

  Future<void> setAppLockEnabled(bool enabled) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_kAppLockEnabled, enabled);
    if (!enabled) {
      await _secure.delete(key: _kPinHashKey);
    }
  }

  Future<void> savePin(String pin) async {
    final digest = sha256.convert(utf8.encode('sa_pin_v1:$pin')).toString();
    await _secure.write(key: _kPinHashKey, value: digest);
  }

  Future<bool> hasPin() async {
    final stored = await _secure.read(key: _kPinHashKey);
    return stored != null && stored.isNotEmpty;
  }

  Future<bool> verifyPin(String pin) async {
    final stored = await _secure.read(key: _kPinHashKey);
    if (stored == null || stored.isEmpty) return false;
    final digest = sha256.convert(utf8.encode('sa_pin_v1:$pin')).toString();
    return digest == stored;
  }
}
