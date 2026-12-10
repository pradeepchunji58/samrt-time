import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:smart_attendance_mobile/l10n/app_strings.dart';
import 'package:smart_attendance_mobile/main.dart';
import 'package:smart_attendance_mobile/models/mobile_models.dart';
import 'package:smart_attendance_mobile/services/mobile_api_client.dart';
import 'package:smart_attendance_mobile/state/app_controller.dart';

void main() {
  group('Server URL & QR parsing', () {
    test('extracts base URL and uppercase companyCode from admin QR URL', () {
      final parsed = parseServerUrlInput(
        'https://portal.example.com:8443/api/v1/mobile/config?companyCode=demo',
      );
      expect(parsed, isNotNull);
      expect(parsed!.baseUrl, 'https://portal.example.com:8443');
      expect(parsed.companyCode, 'DEMO');
    });

    test('normalizes bare host input with https scheme', () {
      final parsed = parseServerUrlInput('attendance.acme.sa');
      expect(parsed, isNotNull);
      expect(parsed!.baseUrl, 'https://attendance.acme.sa');
      expect(parsed.companyCode, isNull);
    });
  });

  group('Model JSON deserialization & localization', () {
    test('parses HomeDayRecord and PunchResponse cleanly', () {
      final home = HomeDayRecord.fromJson({
        'date': '2026-12-03',
        'timezone': 'Asia/Riyadh',
        'assignedShift': {
          'id': 's1',
          'name': 'Morning Shift',
          'type': 'fixed',
          'startLocal': '08:30',
          'endLocal': '17:00',
          'ramadanAdjusted': false,
        },
        'scheduledCheckIn': '08:30',
        'scheduledCheckOut': '17:00',
        'status': 'On time',
        'checkedIn': true,
        'workedMinutes': 120,
        'actualPunches': [
          {
            'id': 'p1',
            'type': 'check-in',
            'localTime': '08:28',
            'zoneName': 'Olaya Gate',
            'distanceMeters': 12,
            'insideZone': true,
          }
        ],
        'zoneStatus': 'inside',
      });

      expect(home.checkedIn, isTrue);
      expect(home.actualPunches.length, 1);
      expect(home.actualPunches.first.zoneName, 'Olaya Gate');
      expect(AppStrings('ar').statusLabel(home.status), 'في الوقت');
    });

    test('parses Go backend response variants for /me, /home, and /profile', () {
      final meGo = EmployeeIdentity.fromJson({
        'userId': 'u1',
        'employeeCode': 'EMP-001',
        'nameEn': 'Sara',
        'nameAr': 'سارة',
        'site': 'Riyadh Olaya HQ',
        'siteId': 'ws-1',
        'siteTimezone': 'Asia/Riyadh',
        'languagePreference': 'ar',
      });
      expect(meGo.employeeId, 'EMP-001');
      expect(meGo.site?.name, 'Riyadh Olaya HQ');

      final homeGo = HomeDayRecord.fromJson({
        'date': '2026-12-03',
        'status': 'On time',
        'actualPunches': [
          {'id': 'p1', 'type': 'check-in', 'timeLocal': '08:30', 'insideZone': true}
        ],
        'zoneStatus': {'hasAssignedSite': true, 'siteName': 'Riyadh Olaya HQ'},
      });
      expect(homeGo.checkedIn, isTrue);
      expect(homeGo.zoneStatus, 'inside');
      expect(homeGo.actualPunches.first.localTime, '08:30');

      final profGo = MobileProfilePayload.fromJson({
        'submissionStatus': 'submitted',
        'fields': {'fullName': 'Sara Al-Otaibi'},
        'requiredFields': [
          {'key': 'fullName', 'labelEn': 'Full Name', 'labelAr': 'الاسم', 'required': true}
        ],
        'requiredDocuments': [
          {'type': 'national_id', 'labelEn': 'ID', 'labelAr': 'الهوية', 'required': true}
        ],
        'documents': [
          {'id': 'f1', 'type': 'national_id', 'fileName': 'id.png', 'mimeType': 'image/png', 'sizeBytes': 123, 'url': '/api/v1/mobile/files/f1'}
        ],
      });
      expect(profGo.rawProfile['fullName'], 'Sara Al-Otaibi');
      expect(profGo.requiredFields.first.label, 'Full Name');
      expect(profGo.requiredDocuments.first.kind, 'national_id');
      expect(profGo.documents.first.kind, 'national_id');
    });
  });

  group('RTL & Screen rendering', () {
    test('isVersionBelowMinimum compares semantic versions accurately', () {
      expect(AppController.isVersionBelowMinimum('1.0.0', '1.0.0'), isFalse);
      expect(AppController.isVersionBelowMinimum('1.0.0', '1.2.0'), isTrue);
      expect(AppController.isVersionBelowMinimum('1.3.0', '1.2.9'), isFalse);
      expect(AppController.isVersionBelowMinimum('0.9.5', '1.0.0'), isTrue);
    });

    testWidgets('LoginScreen switches to Arabic RTL cleanly without Server URL gate', (tester) async {
      final ctrl = AppController();
      ctrl.stage = AppRouteStage.login;
      ctrl.language = 'ar';

      await tester.pumpWidget(SmartAttendanceMobileApp(controllerOverride: ctrl));
      await tester.pumpAndSettle();

      expect(find.text('تسجيل دخول الموظف'), findsOneWidget);
      final dir = Directionality.of(
        tester.element(find.text('تسجيل دخول الموظف')),
      );
      expect(dir, TextDirection.rtl);
    });

    testWidgets('UpdateRequiredScreen displays required version and download link', (tester) async {
      final ctrl = AppController();
      ctrl.stage = AppRouteStage.updateRequired;
      ctrl.language = 'en';
      ctrl.serverBaseUrl = 'https://attendance.company.com';
      ctrl.api.configure(baseUrl: 'https://attendance.company.com');
      ctrl.verifiedConfig = const ServerConfig(
        companyId: 'c1',
        companyCode: 'ACME',
        companySlug: 'acme',
        companyName: 'Acme Corp',
        companyNameAr: 'أكمي',
        appName: 'Smart Attendance',
        logoUrl: null,
        supportedLanguages: ['en', 'ar'],
        defaultLanguage: 'en',
        minimumAppVersion: '2.0.0',
      );

      await tester.pumpWidget(SmartAttendanceMobileApp(controllerOverride: ctrl));
      await tester.pumpAndSettle();

      expect(find.text('App Update Required'), findsOneWidget);
      expect(find.textContaining('https://attendance.company.com/api/v1/mobile/download'), findsOneWidget);
    });

    testWidgets('HomeScreen renders Today highlight and red Check Out button when checked in',
        (tester) async {
      final ctrl = AppController();
      ctrl.stage = AppRouteStage.home;
      ctrl.language = 'en';
      ctrl.me = const EmployeeIdentity(
        userId: 'u1',
        employeeId: 'EMP-001',
        employeeRecordId: 'e1',
        photoUrl: null,
        processedPhotoUrl: null,
        photoStatus: 'none',
        photoReviewComment: null,
        photoConsentLine: null,
        photoChinCropRatio: 0.70,
        nameEn: 'Faisal Al-Harbi',
        nameAr: 'فيصل الحربي',
        designation: 'Field Engineer',
        department: 'Engineering',
        site: null,
        languagePreference: 'en',
        role: 'Employee',
        mustChangePassword: false,
      );
      ctrl.homeData = HomeDayRecord.fromJson({
        'date': '2026-12-03',
        'status': 'On time',
        'checkedIn': true,
        'workedMinutes': 45,
        'zoneStatus': 'inside',
      });
      ctrl.unreadCount = 2;

      await tester.pumpWidget(SmartAttendanceMobileApp(controllerOverride: ctrl));
      await tester.pumpAndSettle();

      expect(find.text('Faisal Al-Harbi'), findsOneWidget);
      expect(find.text('Swipe to Check Out'), findsOneWidget);
      expect(find.text('2'), findsOneWidget);
    });
  });
}
