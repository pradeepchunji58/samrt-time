class ServerConfig {
  final String companyId;
  final String? companyCode;
  final String companySlug;
  final String companyName;
  final String companyNameAr;
  final String appName;
  final String? logoUrl;
  final List<String> supportedLanguages;
  final String defaultLanguage;
  final String minimumAppVersion;
  final String downloadUrl;

  const ServerConfig({
    required this.companyId,
    required this.companyCode,
    required this.companySlug,
    required this.companyName,
    required this.companyNameAr,
    required this.appName,
    required this.logoUrl,
    required this.supportedLanguages,
    required this.defaultLanguage,
    required this.minimumAppVersion,
    this.downloadUrl = '/api/v1/mobile/download',
  });

  factory ServerConfig.fromJson(Map<String, dynamic> json) {
    return ServerConfig(
      companyId: (json['companyId'] ?? '').toString(),
      companyCode: json['companyCode']?.toString(),
      companySlug: (json['companySlug'] ?? '').toString(),
      companyName: (json['companyName'] ?? '').toString(),
      companyNameAr: (json['companyNameAr'] ?? json['companyName'] ?? '').toString(),
      appName: (json['appName'] ?? 'Smart Attendance').toString(),
      logoUrl: json['logoUrl']?.toString(),
      supportedLanguages: (json['supportedLanguages'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const ['en', 'ar'],
      defaultLanguage: (json['defaultLanguage'] ?? 'en').toString(),
      minimumAppVersion: (json['minimumAppVersion'] ?? '1.0.0').toString(),
      downloadUrl: (json['downloadUrl'] ?? '/api/v1/mobile/download').toString(),
    );
  }
}

class EmployeeSiteInfo {
  final String id;
  final String name;
  final String nameAr;
  final String timezone;

  const EmployeeSiteInfo({
    required this.id,
    required this.name,
    required this.nameAr,
    required this.timezone,
  });

  factory EmployeeSiteInfo.fromJson(Map<String, dynamic> json) {
    return EmployeeSiteInfo(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      nameAr: (json['nameAr'] ?? json['name'] ?? '').toString(),
      timezone: (json['timezone'] ?? 'Asia/Riyadh').toString(),
    );
  }
}

class EmployeeIdentity {
  final String userId;
  final String employeeId;
  final String? employeeRecordId;
  final String? photoUrl;
  final String? processedPhotoUrl;
  final String photoStatus;
  final String? photoReviewComment;
  final String? photoConsentLine;
  final double photoChinCropRatio;
  final String nameEn;
  final String nameAr;
  final String designation;
  final String department;
  final EmployeeSiteInfo? site;
  final String languagePreference;
  final String role;
  final bool mustChangePassword;

  const EmployeeIdentity({
    required this.userId,
    required this.employeeId,
    required this.employeeRecordId,
    required this.photoUrl,
    required this.processedPhotoUrl,
    required this.photoStatus,
    required this.photoReviewComment,
    required this.photoConsentLine,
    required this.photoChinCropRatio,
    required this.nameEn,
    required this.nameAr,
    required this.designation,
    required this.department,
    required this.site,
    required this.languagePreference,
    required this.role,
    required this.mustChangePassword,
  });

  String localizedName(String lang) =>
      lang == 'ar' && nameAr.trim().isNotEmpty ? nameAr : nameEn;

  factory EmployeeIdentity.fromJson(Map<String, dynamic> json) {
    final siteRaw = json['site'];
    EmployeeSiteInfo? parsedSite;
    if (siteRaw is Map<String, dynamic>) {
      parsedSite = EmployeeSiteInfo.fromJson(siteRaw);
    } else if (siteRaw is String && siteRaw.trim().isNotEmpty) {
      parsedSite = EmployeeSiteInfo(
        id: (json['siteId'] ?? '').toString(),
        name: siteRaw,
        nameAr: siteRaw,
        timezone: (json['siteTimezone'] ?? 'Asia/Riyadh').toString(),
      );
    }
    final rawProcessed = (json['processedPhotoUrl'] ?? json['photoUrl'])?.toString();
    return EmployeeIdentity(
      userId: (json['userId'] ?? '').toString(),
      employeeId: (json['employeeId'] ?? json['employeeCode'] ?? '').toString(),
      employeeRecordId: json['employeeRecordId']?.toString(),
      photoUrl: json['photoUrl']?.toString().isNotEmpty == true
          ? json['photoUrl'].toString()
          : null,
      processedPhotoUrl: (rawProcessed != null && rawProcessed.isNotEmpty)
          ? rawProcessed
          : null,
      photoStatus: (json['photoStatus'] ?? 'none').toString(),
      photoReviewComment: json['photoReviewComment']?.toString(),
      photoConsentLine: json['photoConsentLine']?.toString(),
      photoChinCropRatio:
          (json['photoChinCropRatio'] as num?)?.toDouble() ?? 0.70,
      nameEn: (json['nameEn'] ?? json['fullName'] ?? '').toString(),
      nameAr: (json['nameAr'] ?? json['nameEn'] ?? json['fullName'] ?? '').toString(),
      designation: (json['designation'] ?? '').toString(),
      department: (json['department'] ?? '').toString(),
      site: parsedSite,
      languagePreference: (json['languagePreference'] ?? 'en').toString(),
      role: (json['role'] ?? 'Employee').toString(),
      mustChangePassword: json['mustChangePassword'] == true,
    );
  }
}

class LoginResult {
  final String token;
  final String sessionId;
  final String deviceId;
  final String expiresAtUtc;
  final bool mustChangePassword;
  final String languagePreference;

  const LoginResult({
    required this.token,
    required this.sessionId,
    required this.deviceId,
    required this.expiresAtUtc,
    required this.mustChangePassword,
    required this.languagePreference,
  });

  factory LoginResult.fromJson(Map<String, dynamic> json) {
    final userMap = json['user'] as Map<String, dynamic>? ?? const {};
    return LoginResult(
      token: (json['token'] ?? '').toString(),
      sessionId: (json['sessionId'] ?? '').toString(),
      deviceId: (json['deviceId'] ?? '').toString(),
      expiresAtUtc: (json['expiresAtUtc'] ?? json['idleExpiresAtUtc'] ?? '').toString(),
      mustChangePassword: json['mustChangePassword'] == true,
      languagePreference: (userMap['languagePreference'] ?? 'en').toString(),
    );
  }
}

class AssignedShiftInfo {
  final String? id;
  final String name;
  final String type;
  final String startLocal;
  final String endLocal;
  final bool ramadanAdjusted;

  const AssignedShiftInfo({
    required this.id,
    required this.name,
    required this.type,
    required this.startLocal,
    required this.endLocal,
    required this.ramadanAdjusted,
  });

  factory AssignedShiftInfo.fromJson(Map<String, dynamic> json) {
    return AssignedShiftInfo(
      id: json['id']?.toString(),
      name: (json['name'] ?? 'Default Shift').toString(),
      type: (json['type'] ?? 'fixed').toString(),
      startLocal: (json['startLocal'] ?? '08:30').toString(),
      endLocal: (json['endLocal'] ?? '17:00').toString(),
      ramadanAdjusted: json['ramadanAdjusted'] == true,
    );
  }
}

class PunchRecordItem {
  final String id;
  final String type;
  final String serverTimeUtc;
  final String localTime;
  final String? zoneName;
  final num? distanceMeters;
  final bool insideZone;
  final List<String> riskFlags;
  final bool needsReview;

  const PunchRecordItem({
    required this.id,
    required this.type,
    required this.serverTimeUtc,
    required this.localTime,
    required this.zoneName,
    required this.distanceMeters,
    required this.insideZone,
    required this.riskFlags,
    required this.needsReview,
  });

  factory PunchRecordItem.fromJson(Map<String, dynamic> json) {
    final riskList = (json['riskFlags'] as List<dynamic>?)
            ?.map((e) => e.toString())
            .toList() ??
        const <String>[];
    return PunchRecordItem(
      id: (json['id'] ?? '').toString(),
      type: (json['type'] ?? '').toString(),
      serverTimeUtc: (json['serverTimeUtc'] ?? '').toString(),
      localTime: (json['localTime'] ?? json['timeLocal'] ?? '').toString(),
      zoneName: json['zoneName']?.toString(),
      distanceMeters: json['distanceMeters'] as num?,
      insideZone: json['insideZone'] != false,
      riskFlags: riskList,
      needsReview: json['needsReview'] == true ||
          json['insideZone'] == false ||
          riskList.isNotEmpty,
    );
  }
}

class AttendanceAppealItem {
  final String id;
  final String workDateLocal;
  final String requestedCheckInLocal;
  final String requestedCheckOutLocal;
  final String reasonCategory;
  final String? reasonNote;
  final String status;
  final String? decisionComment;

  const AttendanceAppealItem({
    required this.id,
    required this.workDateLocal,
    required this.requestedCheckInLocal,
    required this.requestedCheckOutLocal,
    required this.reasonCategory,
    this.reasonNote,
    required this.status,
    this.decisionComment,
  });

  factory AttendanceAppealItem.fromJson(Map<String, dynamic> json) {
    return AttendanceAppealItem(
      id: (json['id'] ?? '').toString(),
      workDateLocal: (json['workDateLocal'] ?? '').toString(),
      requestedCheckInLocal: (json['requestedCheckIn12h'] ?? json['requestedCheckInLocal'] ?? '').toString(),
      requestedCheckOutLocal: (json['requestedCheckOut12h'] ?? json['requestedCheckOutLocal'] ?? '').toString(),
      reasonCategory: (json['reasonCategory'] ?? '').toString(),
      reasonNote: json['reasonNote']?.toString(),
      status: (json['status'] ?? 'pending').toString(),
      decisionComment: json['decisionComment']?.toString(),
    );
  }
}

class HomeDayRecord {
  final String date;
  final String timezone;
  final String? serverNowUtc;
  final String? siteLocalTime12h;
  final String timezoneOffsetLabel;
  final String greetingPeriod;
  final AssignedShiftInfo assignedShift;
  final String scheduledCheckIn;
  final String scheduledCheckOut;
  final String? scheduledCheckIn12h;
  final String? scheduledCheckOut12h;
  final String status;
  final bool checkedIn;
  final String? firstInUtc;
  final String? lastOutUtc;
  final int workedMinutes;
  final int lateMinutes;
  final int earlyLeaveMinutes;
  final List<PunchRecordItem> actualPunches;
  final String zoneStatus;
  final List<String> allowedPunchSources;
  final String earlyCheckoutReasonMode;
  final bool earlyCheckoutRequiredNow;
  final int appealMaxDaysBack;
  final bool appealTwoStageApproval;
  final bool siteQrEnabled;
  final List<AttendanceAppealItem> recentAppeals;

  const HomeDayRecord({
    required this.date,
    required this.timezone,
    this.serverNowUtc,
    this.siteLocalTime12h,
    this.timezoneOffsetLabel = 'UTC+03:00',
    this.greetingPeriod = 'morning',
    required this.assignedShift,
    required this.scheduledCheckIn,
    required this.scheduledCheckOut,
    this.scheduledCheckIn12h,
    this.scheduledCheckOut12h,
    required this.status,
    required this.checkedIn,
    required this.firstInUtc,
    required this.lastOutUtc,
    required this.workedMinutes,
    required this.lateMinutes,
    required this.earlyLeaveMinutes,
    required this.actualPunches,
    required this.zoneStatus,
    this.allowedPunchSources = const ['web', 'mobile', 'qr'],
    this.earlyCheckoutReasonMode = 'early_only',
    this.earlyCheckoutRequiredNow = false,
    this.appealMaxDaysBack = 7,
    this.appealTwoStageApproval = true,
    this.siteQrEnabled = false,
    this.recentAppeals = const [],
  });

  factory HomeDayRecord.fromJson(Map<String, dynamic> json) {
    final punches = (json['actualPunches'] as List<dynamic>?)
            ?.map((e) => PunchRecordItem.fromJson(e as Map<String, dynamic>))
            .toList() ??
        const <PunchRecordItem>[];
    final bool derivedCheckedIn = json['checkedIn'] is bool
        ? json['checkedIn'] as bool
        : (punches.isNotEmpty && punches.last.type != 'check-out');
    final rawZoneStatus = json['zoneStatus'];
    String resolvedZoneStatus = 'unknown';
    if (rawZoneStatus is String && rawZoneStatus.isNotEmpty) {
      resolvedZoneStatus = rawZoneStatus;
    } else if (punches.isNotEmpty) {
      final last = punches.last;
      if (!last.insideZone) {
        resolvedZoneStatus = 'outside';
      } else if (last.riskFlags.isNotEmpty || last.needsReview) {
        resolvedZoneStatus = 'flagged';
      } else {
        resolvedZoneStatus = 'inside';
      }
    }
    return HomeDayRecord(
      date: (json['date'] ?? '').toString(),
      timezone: (json['timezone'] ?? 'Asia/Riyadh').toString(),
      serverNowUtc: json['serverNowUtc']?.toString(),
      siteLocalTime12h: json['siteLocalTime12h']?.toString(),
      timezoneOffsetLabel: (json['timezoneOffsetLabel'] ?? 'UTC+03:00').toString(),
      greetingPeriod: (json['greetingPeriod'] ?? 'morning').toString(),
      assignedShift: AssignedShiftInfo.fromJson(
        json['assignedShift'] as Map<String, dynamic>? ?? const {},
      ),
      scheduledCheckIn: (json['scheduledCheckIn'] ?? '08:30').toString(),
      scheduledCheckOut: (json['scheduledCheckOut'] ?? '17:00').toString(),
      scheduledCheckIn12h: json['scheduledCheckIn12h']?.toString(),
      scheduledCheckOut12h: json['scheduledCheckOut12h']?.toString(),
      status: (json['status'] ?? 'Absent').toString(),
      checkedIn: derivedCheckedIn,
      firstInUtc: json['firstInUtc']?.toString(),
      lastOutUtc: json['lastOutUtc']?.toString(),
      workedMinutes: (json['workedMinutes'] as num?)?.toInt() ?? 0,
      lateMinutes: (json['lateMinutes'] as num?)?.toInt() ?? 0,
      earlyLeaveMinutes: (json['earlyLeaveMinutes'] as num?)?.toInt() ?? 0,
      actualPunches: punches,
      zoneStatus: resolvedZoneStatus,
      allowedPunchSources: (json['allowedPunchSources'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const ['web', 'mobile', 'qr'],
      earlyCheckoutReasonMode: (json['earlyCheckoutReasonMode'] ?? 'early_only').toString(),
      earlyCheckoutRequiredNow: json['earlyCheckoutRequiredNow'] == true,
      appealMaxDaysBack: (json['appealMaxDaysBack'] as num?)?.toInt() ?? 7,
      appealTwoStageApproval: json['appealTwoStageApproval'] != false,
      siteQrEnabled: json['siteQrEnabled'] == true,
      recentAppeals: (json['recentAppeals'] as List<dynamic>?)
              ?.map((e) => AttendanceAppealItem.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
    );
  }
}

class CalendarTotals {
  final int present;
  final int absent;
  final int late;
  final int leave;
  final int holiday;

  const CalendarTotals({
    required this.present,
    required this.absent,
    required this.late,
    required this.leave,
    required this.holiday,
  });

  factory CalendarTotals.fromJson(Map<String, dynamic> json) {
    return CalendarTotals(
      present: (json['present'] as num?)?.toInt() ?? 0,
      absent: (json['absent'] as num?)?.toInt() ?? 0,
      late: (json['late'] as num?)?.toInt() ?? 0,
      leave: (json['leave'] as num?)?.toInt() ?? 0,
      holiday: (json['holiday'] as num?)?.toInt() ?? 0,
    );
  }
}

class CalendarDayEntry {
  final String date;
  final String status;
  final String? firstIn;
  final String? lastOut;
  final int workedMinutes;
  final bool isFuture;

  const CalendarDayEntry({
    required this.date,
    required this.status,
    required this.firstIn,
    required this.lastOut,
    required this.workedMinutes,
    required this.isFuture,
  });

  factory CalendarDayEntry.fromJson(Map<String, dynamic> json) {
    return CalendarDayEntry(
      date: (json['date'] ?? '').toString(),
      status: (json['status'] ?? 'Absent').toString(),
      firstIn: json['firstIn']?.toString(),
      lastOut: json['lastOut']?.toString(),
      workedMinutes: (json['workedMinutes'] as num?)?.toInt() ?? 0,
      isFuture: json['isFuture'] == true,
    );
  }
}

class CalendarMonthData {
  final String month;
  final String timezone;
  final List<CalendarDayEntry> days;
  final CalendarTotals totals;

  const CalendarMonthData({
    required this.month,
    required this.timezone,
    required this.days,
    required this.totals,
  });

  factory CalendarMonthData.fromJson(Map<String, dynamic> json) {
    return CalendarMonthData(
      month: (json['month'] ?? '').toString(),
      timezone: (json['timezone'] ?? 'Asia/Riyadh').toString(),
      days: (json['days'] as List<dynamic>?)
              ?.map((e) => CalendarDayEntry.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      totals: CalendarTotals.fromJson(
        json['totals'] as Map<String, dynamic>? ?? const {},
      ),
    );
  }
}

class GeoPoint {
  final double lat;
  final double lng;

  const GeoPoint({required this.lat, required this.lng});

  factory GeoPoint.fromJson(Map<String, dynamic> json) {
    return GeoPoint(
      lat: (json['lat'] as num?)?.toDouble() ?? 0.0,
      lng: (json['lng'] as num?)?.toDouble() ?? 0.0,
    );
  }
}

class GeofenceZoneModel {
  final String id;
  final String name;
  final String shape; // circle | polygon
  final double centerLat;
  final double centerLng;
  final double radiusMeters;
  final List<GeoPoint> vertices;
  final String entryRule; // block | allow_and_flag | require_reason_and_approval
  final double accuracyLimitMeters;

  const GeofenceZoneModel({
    required this.id,
    required this.name,
    required this.shape,
    required this.centerLat,
    required this.centerLng,
    required this.radiusMeters,
    required this.vertices,
    required this.entryRule,
    required this.accuracyLimitMeters,
  });

  factory GeofenceZoneModel.fromJson(Map<String, dynamic> json) {
    return GeofenceZoneModel(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      shape: (json['shape'] ?? 'circle').toString(),
      centerLat: (json['centerLat'] as num?)?.toDouble() ?? 0.0,
      centerLng: (json['centerLng'] as num?)?.toDouble() ?? 0.0,
      radiusMeters: (json['radiusMeters'] as num?)?.toDouble() ?? 150.0,
      vertices: (json['vertices'] as List<dynamic>?)
              ?.map((e) => GeoPoint.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      entryRule: (json['entryRule'] ?? 'allow_and_flag').toString(),
      accuracyLimitMeters:
          (json['accuracyLimitMeters'] as num?)?.toDouble() ?? 150.0,
    );
  }
}

class WorkSiteDetail {
  final String id;
  final String name;
  final String nameAr;
  final String siteType;
  final String timezone;
  final double latitude;
  final double longitude;
  final double radiusMeters;

  const WorkSiteDetail({
    required this.id,
    required this.name,
    required this.nameAr,
    required this.siteType,
    required this.timezone,
    required this.latitude,
    required this.longitude,
    required this.radiusMeters,
  });

  factory WorkSiteDetail.fromJson(Map<String, dynamic> json) {
    return WorkSiteDetail(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      nameAr: (json['nameAr'] ?? json['name'] ?? '').toString(),
      siteType: (json['siteType'] ?? 'office').toString(),
      timezone: (json['timezone'] ?? 'Asia/Riyadh').toString(),
      latitude: (json['latitude'] as num?)?.toDouble() ?? 0.0,
      longitude: (json['longitude'] as num?)?.toDouble() ?? 0.0,
      radiusMeters: (json['radiusMeters'] as num?)?.toDouble() ?? 200.0,
    );
  }
}

class ZonesResponse {
  final WorkSiteDetail? workSite;
  final List<GeofenceZoneModel> zones;

  const ZonesResponse({required this.workSite, required this.zones});

  factory ZonesResponse.fromJson(Map<String, dynamic> json) {
    return ZonesResponse(
      workSite: json['workSite'] is Map<String, dynamic>
          ? WorkSiteDetail.fromJson(json['workSite'] as Map<String, dynamic>)
          : null,
      zones: (json['zones'] as List<dynamic>?)
              ?.map((e) => GeofenceZoneModel.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
    );
  }
}

class PrecheckResult {
  final bool inside;
  final bool outside;
  final double distanceMeters;
  final double distanceToNearestEdgeMeters;
  final String nearestZoneName;
  final String entryRule;
  final bool accuracyOk;
  final bool allowed;
  final bool reasonRequired;
  final bool fieldActivityRequired;
  final bool fieldActivityRecommended;
  final List<String> fieldActivityCategories;
  final String message;

  const PrecheckResult({
    required this.inside,
    required this.outside,
    required this.distanceMeters,
    required this.distanceToNearestEdgeMeters,
    required this.nearestZoneName,
    required this.entryRule,
    required this.accuracyOk,
    required this.allowed,
    required this.reasonRequired,
    required this.fieldActivityRequired,
    required this.fieldActivityRecommended,
    required this.fieldActivityCategories,
    required this.message,
  });

  factory PrecheckResult.fromJson(Map<String, dynamic> json) {
    return PrecheckResult(
      inside: json['inside'] == true,
      outside: json['outside'] == true,
      distanceMeters: (json['distanceMeters'] as num?)?.toDouble() ?? 0.0,
      distanceToNearestEdgeMeters:
          (json['distanceToNearestEdgeMeters'] as num?)?.toDouble() ?? 0.0,
      nearestZoneName: (json['nearestZoneName'] ?? '').toString(),
      entryRule: (json['entryRule'] ?? 'allow_and_flag').toString(),
      accuracyOk: json['accuracyOk'] != false,
      allowed: json['allowed'] != false,
      reasonRequired: json['reasonRequired'] == true,
      fieldActivityRequired:
          json['fieldActivityRequired'] == true || json['reasonRequired'] == true,
      fieldActivityRecommended: json['fieldActivityRecommended'] == true || json['outside'] == true,
      fieldActivityCategories: (json['fieldActivityCategories'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const ['Field visit', 'Government office', 'Client site', 'Other'],
      message: (json['message'] ?? '').toString(),
    );
  }
}

class PunchResponse {
  final String status; // accepted | flagged | rejected | reason-required
  final String message;
  final String zoneName;
  final double distanceMeters;
  final List<String> riskFlags;
  final HomeDayRecord? dayRecord;
  final String? fieldActivityStatus;
  final String? fieldActivityCategory;

  const PunchResponse({
    required this.status,
    required this.message,
    required this.zoneName,
    required this.distanceMeters,
    required this.riskFlags,
    required this.dayRecord,
    this.fieldActivityStatus,
    this.fieldActivityCategory,
  });

  factory PunchResponse.fromJson(Map<String, dynamic> json) {
    final fa = json['fieldActivity'] is Map<String, dynamic>
        ? json['fieldActivity'] as Map<String, dynamic>
        : null;
    return PunchResponse(
      status: (json['status'] ?? '').toString(),
      message: (json['message'] ?? '').toString(),
      zoneName: (json['zoneName'] ?? '').toString(),
      distanceMeters:
          (json['distanceMeters'] as num? ?? json['distance'] as num?)
                  ?.toDouble() ??
              0.0,
      riskFlags: (json['riskFlags'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
      dayRecord: json['dayRecord'] is Map<String, dynamic>
          ? HomeDayRecord.fromJson(json['dayRecord'] as Map<String, dynamic>)
          : null,
      fieldActivityStatus: fa?['status']?.toString(),
      fieldActivityCategory: fa?['category']?.toString(),
    );
  }
}

class MobileNotificationItem {
  final String id;
  final String title;
  final String titleAr;
  final String body;
  final String bodyAr;
  final String category;
  final bool read;
  final String createdAtUtc;

  const MobileNotificationItem({
    required this.id,
    required this.title,
    required this.titleAr,
    required this.body,
    required this.bodyAr,
    required this.category,
    required this.read,
    required this.createdAtUtc,
  });

  factory MobileNotificationItem.fromJson(Map<String, dynamic> json) {
    return MobileNotificationItem(
      id: (json['id'] ?? '').toString(),
      title: (json['title'] ?? '').toString(),
      titleAr: (json['titleAr'] ?? json['title'] ?? '').toString(),
      body: (json['body'] ?? '').toString(),
      bodyAr: (json['bodyAr'] ?? json['body'] ?? '').toString(),
      category: (json['category'] ?? 'general').toString(),
      read: json['read'] == true,
      createdAtUtc: (json['createdAtUtc'] ?? '').toString(),
    );
  }
}

class RequiredFieldSpec {
  final String key;
  final String label;
  final String labelAr;
  final bool requiredField;
  final String type;

  const RequiredFieldSpec({
    required this.key,
    required this.label,
    required this.labelAr,
    required this.requiredField,
    required this.type,
  });

  factory RequiredFieldSpec.fromJson(Map<String, dynamic> json) {
    final labelEn = (json['label'] ?? json['labelEn'] ?? '').toString();
    return RequiredFieldSpec(
      key: (json['key'] ?? '').toString(),
      label: labelEn,
      labelAr: (json['labelAr'] ?? labelEn).toString(),
      requiredField: json['required'] == true,
      type: (json['type'] ?? 'text').toString(),
    );
  }
}

class RequiredDocumentSpec {
  final String kind;
  final String label;
  final String labelAr;
  final bool requiredDoc;
  final int maxSizeBytes;
  final List<String> allowedMimeTypes;

  const RequiredDocumentSpec({
    required this.kind,
    required this.label,
    required this.labelAr,
    required this.requiredDoc,
    required this.maxSizeBytes,
    required this.allowedMimeTypes,
  });

  factory RequiredDocumentSpec.fromJson(Map<String, dynamic> json) {
    final labelEn = (json['label'] ?? json['labelEn'] ?? '').toString();
    return RequiredDocumentSpec(
      kind: (json['kind'] ?? json['type'] ?? 'id_document').toString(),
      label: labelEn,
      labelAr: (json['labelAr'] ?? labelEn).toString(),
      requiredDoc: json['required'] == true,
      maxSizeBytes: (json['maxSizeBytes'] as num?)?.toInt() ?? 5242880,
      allowedMimeTypes: (json['allowedMimeTypes'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const ['image/jpeg', 'image/png', 'application/pdf'],
    );
  }
}

class UploadedDocItem {
  final String id;
  final String kind;
  final String fileName;
  final String mimeType;
  final int sizeBytes;
  final String url;

  const UploadedDocItem({
    required this.id,
    required this.kind,
    required this.fileName,
    required this.mimeType,
    required this.sizeBytes,
    required this.url,
  });

  factory UploadedDocItem.fromJson(Map<String, dynamic> json) {
    return UploadedDocItem(
      id: (json['id'] ?? '').toString(),
      kind: (json['kind'] ?? json['type'] ?? '').toString(),
      fileName: (json['fileName'] ?? '').toString(),
      mimeType: (json['mimeType'] ?? '').toString(),
      sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      url: (json['url'] ?? '').toString(),
    );
  }
}

class HrCommentEntry {
  final String id;
  final String authorName;
  final String decision;
  final String comment;
  final String createdAtUtc;

  const HrCommentEntry({
    required this.id,
    required this.authorName,
    required this.decision,
    required this.comment,
    required this.createdAtUtc,
  });

  factory HrCommentEntry.fromJson(Map<String, dynamic> json) {
    return HrCommentEntry(
      id: (json['id'] ?? '').toString(),
      authorName: (json['authorName'] ?? 'HR').toString(),
      decision: (json['decision'] ?? 'Comment').toString(),
      comment: (json['comment'] ?? '').toString(),
      createdAtUtc: (json['createdAtUtc'] ?? '').toString(),
    );
  }
}

class PhotoQualityCheck {
  final String key;
  final String label;
  final bool passed;
  final String message;

  const PhotoQualityCheck({
    required this.key,
    required this.label,
    required this.passed,
    required this.message,
  });

  factory PhotoQualityCheck.fromJson(Map<String, dynamic> json) {
    return PhotoQualityCheck(
      key: (json['key'] ?? '').toString(),
      label: (json['label'] ?? '').toString(),
      passed: json['passed'] == true,
      message: (json['message'] ?? '').toString(),
    );
  }
}

class PhotoPipelineResult {
  final bool previewOnly;
  final String status;
  final String photoStatus;
  final String? processedPhotoUrl;
  final String? beforePreviewDataUrl;
  final String? afterPreviewDataUrl;
  final List<PhotoQualityCheck> checks;
  final List<String> failures;
  final double chinCropRatio;
  final String? consentLine;
  final String? message;

  const PhotoPipelineResult({
    required this.previewOnly,
    required this.status,
    required this.photoStatus,
    required this.processedPhotoUrl,
    required this.beforePreviewDataUrl,
    required this.afterPreviewDataUrl,
    required this.checks,
    required this.failures,
    required this.chinCropRatio,
    required this.consentLine,
    required this.message,
  });

  factory PhotoPipelineResult.fromJson(Map<String, dynamic> json) {
    return PhotoPipelineResult(
      previewOnly: json['previewOnly'] == true,
      status: (json['status'] ?? '').toString(),
      photoStatus: (json['photoStatus'] ?? json['status'] ?? 'none').toString(),
      processedPhotoUrl: (json['processedPhotoUrl'] ?? json['photoUrl'])?.toString(),
      beforePreviewDataUrl: json['beforePreviewDataUrl']?.toString(),
      afterPreviewDataUrl: json['afterPreviewDataUrl']?.toString(),
      checks: (json['checks'] as List<dynamic>?)
              ?.map((e) => PhotoQualityCheck.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      failures: (json['failures'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
      chinCropRatio: (json['chinCropRatio'] as num?)?.toDouble() ?? 0.70,
      consentLine: json['consentLine']?.toString(),
      message: (json['message'] ?? json['error'])?.toString(),
    );
  }
}

class PhotoAdjustmentsInput {
  final double zoom;
  final double offsetX;
  final double offsetY;
  final double rotationDeg;
  final double brightness;

  const PhotoAdjustmentsInput({
    this.zoom = 1.0,
    this.offsetX = 0.0,
    this.offsetY = 0.0,
    this.rotationDeg = 0.0,
    this.brightness = 1.0,
  });

  Map<String, dynamic> toJson() => {
        'zoom': zoom,
        'offsetX': offsetX,
        'offsetY': offsetY,
        'rotationDeg': rotationDeg,
        'brightness': brightness,
      };
}

class MobileProfilePayload {
  final Map<String, dynamic> rawProfile;
  final List<RequiredFieldSpec> requiredFields;
  final List<RequiredDocumentSpec> requiredDocuments;
  final List<UploadedDocItem> documents;
  final String submissionStatus;
  final List<HrCommentEntry> hrComments;
  final String? latestHrComment;
  final String? photoUrl;
  final String photoStatus;
  final String? photoReviewComment;
  final double photoChinCropRatio;
  final String? photoConsentLine;
  final int completenessPercent;
  final List<String> missingFields;

  const MobileProfilePayload({
    required this.rawProfile,
    required this.requiredFields,
    required this.requiredDocuments,
    required this.documents,
    required this.submissionStatus,
    required this.hrComments,
    required this.latestHrComment,
    required this.photoUrl,
    this.photoStatus = 'none',
    this.photoReviewComment,
    this.photoChinCropRatio = 0.70,
    this.photoConsentLine,
    this.completenessPercent = 0,
    this.missingFields = const [],
  });

  factory MobileProfilePayload.fromJson(Map<String, dynamic> json) {
    final Map<String, dynamic> profileMap;
    if (json['profile'] is Map<String, dynamic>) {
      profileMap = json['profile'] as Map<String, dynamic>;
    } else if (json['fields'] is Map<String, dynamic>) {
      profileMap = <String, dynamic>{
        ...json['fields'] as Map<String, dynamic>,
        if (json['customFields'] is Map<String, dynamic>)
          'customFields': json['customFields'],
        if (json['documents'] != null) 'documents': json['documents'],
        if (json['photoUrl'] != null) 'photoUrl': json['photoUrl'],
      };
    } else {
      profileMap = const {};
    }

    final photoSettings = json['photoSettings'] is Map<String, dynamic>
        ? json['photoSettings'] as Map<String, dynamic>
        : const <String, dynamic>{};

    final rawDocs =
        (profileMap['documents'] as List<dynamic>?) ??
            (json['documents'] as List<dynamic>?);
    final rawComments =
        (json['hrComments'] as List<dynamic>?) ??
            (profileMap['hrComments'] as List<dynamic>?);
    final rawPhotoUrl = (profileMap['processedPhotoUrl'] ??
            profileMap['photoUrl'] ??
            json['photoUrl'])
        ?.toString();

    return MobileProfilePayload(
      rawProfile: profileMap,
      requiredFields: (json['requiredFields'] as List<dynamic>?)
              ?.map((e) => RequiredFieldSpec.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      requiredDocuments: (json['requiredDocuments'] as List<dynamic>?)
              ?.map((e) => RequiredDocumentSpec.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      documents: rawDocs
              ?.map((e) => UploadedDocItem.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      submissionStatus:
          (json['submissionStatus'] ?? profileMap['submissionStatus'] ?? 'Draft')
              .toString(),
      hrComments: rawComments
              ?.map((e) => HrCommentEntry.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      latestHrComment: json['latestHrComment']?.toString(),
      photoUrl: (rawPhotoUrl != null && rawPhotoUrl.isNotEmpty) ? rawPhotoUrl : null,
      photoStatus: (profileMap['photoStatus'] ?? json['photoStatus'] ?? 'none').toString(),
      photoReviewComment: (profileMap['photoReviewComment'] ?? json['photoReviewComment'])?.toString(),
      photoChinCropRatio:
          (photoSettings['chinCropRatio'] as num?)?.toDouble() ?? 0.70,
      photoConsentLine: photoSettings['consentLine']?.toString(),
      completenessPercent: (json['completenessPercent'] as num?)?.toInt() ?? 0,
      missingFields: (json['missingFields'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
    );
  }
}

class MyDocumentEntry {
  final String id;
  final String docType;
  final String originalName;
  final String mimeType;
  final int sizeBytes;
  final String uploadedAtUtc;
  final String reviewStatus;
  final String? reviewComment;
  final String url;

  const MyDocumentEntry({
    required this.id,
    required this.docType,
    required this.originalName,
    required this.mimeType,
    required this.sizeBytes,
    required this.uploadedAtUtc,
    required this.reviewStatus,
    this.reviewComment,
    required this.url,
  });

  factory MyDocumentEntry.fromJson(Map<String, dynamic> json) {
    return MyDocumentEntry(
      id: (json['id'] ?? '').toString(),
      docType: (json['docType'] ?? '').toString(),
      originalName: (json['originalName'] ?? '').toString(),
      mimeType: (json['mimeType'] ?? '').toString(),
      sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      uploadedAtUtc: (json['uploadedAtUtc'] ?? '').toString(),
      reviewStatus: (json['reviewStatus'] ?? 'pending').toString(),
      reviewComment: json['reviewComment']?.toString(),
      url: (json['url'] ?? '').toString(),
    );
  }
}

class MyRequiredDocumentItem {
  final String kind;
  final String label;
  final String labelAr;
  final bool requiredDoc;
  final bool uploaded;

  const MyRequiredDocumentItem({
    required this.kind,
    required this.label,
    required this.labelAr,
    required this.requiredDoc,
    required this.uploaded,
  });

  factory MyRequiredDocumentItem.fromJson(Map<String, dynamic> json) {
    return MyRequiredDocumentItem(
      kind: (json['kind'] ?? '').toString(),
      label: (json['label'] ?? '').toString(),
      labelAr: (json['labelAr'] ?? json['label'] ?? '').toString(),
      requiredDoc: json['required'] == true,
      uploaded: json['uploaded'] == true,
    );
  }
}

class MyDocumentsOverview {
  final List<MyDocumentEntry> documents;
  final List<MyRequiredDocumentItem> requiredDocuments;
  final List<String> missingMandatoryDocuments;

  const MyDocumentsOverview({
    required this.documents,
    required this.requiredDocuments,
    required this.missingMandatoryDocuments,
  });

  factory MyDocumentsOverview.fromJson(Map<String, dynamic> json) {
    return MyDocumentsOverview(
      documents: (json['documents'] as List<dynamic>?)
              ?.map((e) => MyDocumentEntry.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      requiredDocuments: (json['requiredDocuments'] as List<dynamic>?)
              ?.map((e) => MyRequiredDocumentItem.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      missingMandatoryDocuments: (json['missingMandatoryDocuments'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
    );
  }
}
