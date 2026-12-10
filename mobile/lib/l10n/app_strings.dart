/// Complete English & Arabic string lookup for the Employee Mobile App.
/// Ensures every label switches dynamically and drives RTL for `ar`.
class AppStrings {
  final String lang;

  const AppStrings(this.lang);

  bool get isAr => lang == 'ar';

  String get(String key) {
    final map = isAr ? _ar : _en;
    return map[key] ?? _en[key] ?? key;
  }

  String statusLabel(String status) {
    if (!isAr) return status;
    switch (status) {
      case 'On time':
        return 'في الوقت';
      case 'Late':
        return 'متأخر';
      case 'Early':
        return 'انصراف مبكر';
      case 'Absent':
        return 'غائب';
      case 'Leave':
        return 'إجازة';
      case 'Holiday':
        return 'عطلة رسمية';
      case 'Weekly off':
        return 'عطلة أسبوعية';
      default:
        return status;
    }
  }

  String zoneStatusLabelText(String zoneStatus) {
    if (!isAr) {
      switch (zoneStatus) {
        case 'inside':
          return 'Inside work zone';
        case 'outside':
          return 'Outside work zone';
        case 'flagged':
          return 'Flagged for review';
        default:
          return 'Ready to verify';
      }
    }
    switch (zoneStatus) {
      case 'inside':
        return 'داخل نطاق العمل';
      case 'outside':
        return 'خارج نطاق العمل';
      case 'flagged':
        return 'مرسل للمراجعة';
      default:
        return 'جاهز للتحقق';
    }
  }

  static const Map<String, String> _en = {
    'appTitle': 'Smart Attendance',
    'connectServerTitle': 'Connect to Company Server',
    'connectServerSubtitle':
        'Paste your company login URL or scan the QR code shown in the web admin page.',
    'serverUrlLabel': 'Server URL',
    'serverUrlHint': 'https://attendance.company.com',
    'verifyServerBtn': 'Verify Server URL',
    'scanQrBtn': 'Scan QR Code',
    'qrScannerTitle': 'Scan Admin Onboarding QR',
    'qrScannerHint': 'Point your camera at the QR code on Company Profile.',
    'verifiedCompany': 'Verified Company',
    'minVersionWarning': 'Update required: minimum app version is',
    'continueToLogin': 'Continue to Sign In',
    'languageLabel': 'Language',
    'english': 'English',
    'arabic': 'العربية',
    'loginTitle': 'Employee Sign In',
    'companyCodeLabel': 'Company Code',
    'employeeIdLabel': 'Employee ID, username, or email',
    'passwordLabel': 'Password',
    'signInBtn': 'Sign In',
    'changeServerBtn': 'Change Server',
    'updateRequiredTitle': 'App Update Required',
    'updateRequiredBody':
        'This version of Smart Attendance is no longer supported by your organization server. Download and install the latest package to continue.',
    'downloadUpdateUrlLabel': 'Download Link',
    'copyDownloadLinkBtn': 'Copy Download Link',
    'retryVersionBtn': 'Re-check Version',
    'devServerDialogTitle': 'Developer Server Override (Testing Only)',
    'devServerDialogHint': 'Built-in server URL is compiled into this app. Change only for testing.',
    'devServerResetBtn': 'Reset to Built-in URL',
    'forcePasswordTitle': 'Password Change Required',
    'forcePasswordSubtitle':
        'For your security, replace the temporary password before using the app.',
    'currentPasswordLabel': 'Current / Temporary Password',
    'newPasswordLabel': 'New Password',
    'confirmPasswordLabel': 'Confirm New Password',
    'passwordMismatch': 'New passwords do not match.',
    'updatePasswordBtn': 'Update Password & Continue',
    'navHome': 'Home',
    'navZones': 'Zones',
    'navCalendar': 'Calendar',
    'navProfile': 'Profile',
    'todayBadge': 'TODAY',
    'assignedShift': 'Assigned Shift',
    'scheduledWindow': 'Scheduled',
    'workedTime': 'Worked',
    'zoneStatus': 'Zone Status',
    'actualPunches': 'Actual Punches',
    'noPunchesToday': 'No punches recorded yet today.',
    'swipeCheckIn': 'Swipe to Check In',
    'swipeCheckOut': 'Swipe to Check Out',
    'locating': 'Acquiring GPS position...',
    'locationPermissionDenied': 'Location permission is required to punch.',
    'mockLocationDetected': 'Mock location signal detected by device.',
    'reasonDialogTitle': 'Reason Required',
    'reasonDialogSubtitle':
        'You are outside the assigned geofence. Enter a reason (at least 5 characters) to submit for review.',
    'reasonHint': 'e.g. Field substation maintenance visit',
    'cancel': 'Cancel',
    'submit': 'Submit',
    'notificationsTitle': 'Notifications',
    'markAllRead': 'Mark All Read',
    'noNotifications': 'No notifications yet.',
    'zonesTitle': 'Work Site & Geofence Zones',
    'precheckBtn': 'Check Current Location (Precheck)',
    'insideZone': 'Inside Zone',
    'outsideZone': 'Outside Zone',
    'distanceToEdge': 'Distance to zone edge',
    'entryRule': 'Entry Rule',
    'accuracyLimit': 'Accuracy Limit',
    'calendarTitle': 'Monthly Attendance',
    'present': 'Present',
    'absent': 'Absent',
    'late': 'Late',
    'leave': 'Leave',
    'holiday': 'Holiday',
    'firstIn': 'First In',
    'lastOut': 'Last Out',
    'minutes': 'min',
    'profileTitle': 'Profile & Settings',
    'submissionStatus': 'Submission Status',
    'hrComments': 'HR Comments',
    'requiredFields': 'Employee Details',
    'requiredDocuments': 'Required Documents',
    'uploadPhoto': 'Upload Photo',
    'uploadIdDoc': 'Upload ID Document',
    'saveDraft': 'Save Draft',
    'submitProfile': 'Submit to HR',
    'appLockSection': 'Security & App Lock',
    'enableAppLock': 'Require PIN / Biometric on launch',
    'setPinTitle': 'Set 4-Digit App PIN',
    'enterPin': 'Enter PIN',
    'unlockApp': 'Unlock App',
    'useBiometric': 'Unlock with Biometric',
    'logoutBtn': 'Log Out',
    'logoutConfirmTitle': 'Log Out of This Device?',
    'logoutConfirmBody':
        'Only this mobile device session will be revoked. Other signed-in devices stay active.',
    'turnOnLocationTitle': 'Turn on location',
    'turnOnLocationBody':
        'We need one high-accuracy location fix to verify this punch against your project geofence. No continuous background tracking runs.',
    'turnOnLocationConfirm': 'Turn on location',
    'openLocationSettings': 'Open Settings',
    'testLocationBtn': 'Test my location',
    'testingLocation': 'Testing location...',
    'fieldActivityTitle': 'Outside Zone — Field Activity',
    'fieldActivitySubtitle':
        'You are outside every project geofence zone. Select a reason category and add details for approval.',
    'fieldActivityCategoryLabel': 'Reason Category',
    'fieldActivityCommentHint': 'Describe your outside location activity (min 5 characters)',
    'fieldActivityAttachBtn': 'Attach supporting photo/doc (optional)',
    'photoPipelineTitle': 'Standard Profile Portrait (600 x 750)',
    'retakeCamera': 'Retake with Camera',
    'chooseGallery': 'Choose Photo (max 2 MB)',
    'previewBeforeAfter': 'Preview Before & After',
    'submitStandardPhoto': 'Submit Standard Photo',
    'reprocessSavedPhoto': 'Reprocess Existing Original',
    'photoNeedsReview': 'Photo needs review',
    'photoPendingHr': 'Pending HR approval',
    'photoConsentDefault':
        'This portrait is used only for employee identification on profiles, tiles, and reports — never for facial recognition.',
    'acceptConsentPrompt': 'I understand and consent to this standard portrait use',
    'faceGuideHint': 'Align your face inside the oval; shoulders visible below the chin line',
    'beforeLabel': 'Before',
    'afterLabel': 'After (600x750)',
    'zoomLabel': 'Zoom',
    'moveXLabel': 'Move Horizontal',
    'moveYLabel': 'Move Vertical',
    'rotateLabel': 'Rotate',
    'brightnessLabel': 'Brightness',
    'greetingMorning': 'Good morning',
    'greetingAfternoon': 'Good afternoon',
    'greetingEvening': 'Good evening',
    'gpsReady': 'GPS locked',
    'gpsSearching': 'Acquiring GPS fix...',
    'earlyCheckoutTitle': 'Early Check-Out Reason',
    'earlyCheckoutHint': 'Enter reason for checking out before shift end',
    'earlyCheckoutRequired': 'An early check-out reason is required.',
    'qrPunchTitle': 'Project QR Check-In / Out',
    'qrTokenHint': 'Enter or paste site QR token',
    'qrCheckIn': 'QR Check In',
    'qrCheckOut': 'QR Check Out',
    'appealLaterBtn': 'Appeal later',
    'appealDateLabel': 'Work Date (Past Days)',
    'appealCheckInLabel': 'Check-In Time (HH:MM)',
    'appealCheckOutLabel': 'Check-Out Time (HH:MM)',
    'appealReasonLabel': 'Reason Category',
    'appealNoteLabel': 'Additional Note (optional)',
    'appealAttachProof': 'Attach Proof (PDF/Image)',
    'appealSubmitBtn': 'Submit Appeal',
    'appealSubmittedSuccess': 'Attendance appeal submitted for approval.',
    'recentAppealsTitle': 'Recent Attendance Appeals',
    'noAppeals': 'No attendance appeals yet.',
    'navHistory': 'History',
    'navDocuments': 'Documents',
    'myDocumentsTitle': 'My Documents',
    'uploadDocumentBtn': 'Upload Document (max 2 MB)',
    'completenessLabel': 'Profile Completeness',
    'missingDocsLabel': 'Missing Mandatory Documents',
    'missingFieldsLabel': 'Missing Mandatory Fields',
  };

  static const Map<String, String> _ar = {
    'appTitle': 'الحضور الذكي',
    'connectServerTitle': 'الربط بخادم الشركة',
    'connectServerSubtitle':
        'ألصق رابط خادم الشركة أو امسح رمز QR المعروض في صفحة إعدادات الإدارة.',
    'serverUrlLabel': 'رابط الخادم',
    'serverUrlHint': 'https://attendance.company.com',
    'verifyServerBtn': 'التحقق من الخادم',
    'scanQrBtn': 'مسح رمز QR',
    'qrScannerTitle': 'مسح رمز QR من الإدارة',
    'qrScannerHint': 'وجّه الكاميرا نحو رمز QR في صفحة ملف الشركة.',
    'verifiedCompany': 'تم التحقق من الشركة',
    'minVersionWarning': 'يلزم تحديث التطبيق: الحد الأدنى للإصدار',
    'continueToLogin': 'المتابعة لتسجيل الدخول',
    'languageLabel': 'اللغة',
    'english': 'English',
    'arabic': 'العربية',
    'loginTitle': 'تسجيل دخول الموظف',
    'companyCodeLabel': 'رمز الشركة',
    'employeeIdLabel': 'الرقم الوظيفي أو اسم المستخدم أو البريد',
    'passwordLabel': 'كلمة المرور',
    'signInBtn': 'تسجيل الدخول',
    'changeServerBtn': 'تغيير الخادم',
    'updateRequiredTitle': 'يلزم تحديث التطبيق',
    'updateRequiredBody':
        'هذا الإصدار من تطبيق الحضور الذكي لم يعد مدعوماً من خادم الشركة. يرجى تحميل أحدث نسخة وتثبيتها للمتابعة.',
    'downloadUpdateUrlLabel': 'رابط التحميل',
    'copyDownloadLinkBtn': 'نسخ رابط التحميل',
    'retryVersionBtn': 'إعادة التحقق',
    'devServerDialogTitle': 'تغيير رابط الخادم (للمطورين والاختبار فقط)',
    'devServerDialogHint': 'الرابط الافتراضي مدمج تلقائياً في التطبيق. غيّره للاختبار فقط.',
    'devServerResetBtn': 'استعادة الرابط المدمج',
    'forcePasswordTitle': 'تغيير كلمة المرور مطلوب',
    'forcePasswordSubtitle':
        'لأمانك، يرجى استبدال كلمة المرور المؤقتة قبل استخدام التطبيق.',
    'currentPasswordLabel': 'كلمة المرور الحالية / المؤقتة',
    'newPasswordLabel': 'كلمة المرور الجديدة',
    'confirmPasswordLabel': 'تأكيد كلمة المرور الجديدة',
    'passwordMismatch': 'كلمتا المرور غير متطابقتين.',
    'updatePasswordBtn': 'تحديث كلمة المرور والمتابعة',
    'navHome': 'الرئيسية',
    'navZones': 'النطاقات',
    'navCalendar': 'التقويم',
    'navProfile': 'الملف الشخصي',
    'todayBadge': 'اليوم',
    'assignedShift': 'الوردية المعينة',
    'scheduledWindow': 'المجدول',
    'workedTime': 'ساعات العمل',
    'zoneStatus': 'حالة النطاق',
    'actualPunches': 'الحركات الفعلية',
    'noPunchesToday': 'لا توجد حركات مسجلة اليوم.',
    'swipeCheckIn': 'اسحب لتسجيل الحضور',
    'swipeCheckOut': 'اسحب لتسجيل الانصراف',
    'locating': 'جارٍ تحديد الموقع الجغرافي...',
    'locationPermissionDenied': 'صلاحية الموقع مطلوبة لتسجيل الحضور.',
    'mockLocationDetected': 'تم رصد إشارة موقع وهمي على الجهاز.',
    'reasonDialogTitle': 'السبب مطلوب',
    'reasonDialogSubtitle':
        'أنت خارج النطاق الجغرافي المحدد. أدخل السبب (٥ أحرف على الأقل) لإرساله للمراجعة.',
    'reasonHint': 'مثال: زيارة صيانة ميدانية في المحطة',
    'cancel': 'إلغاء',
    'submit': 'إرسال',
    'notificationsTitle': 'الإشعارات',
    'markAllRead': 'تحديد الكل كمقروء',
    'noNotifications': 'لا توجد إشعارات حتى الآن.',
    'zonesTitle': 'موقع العمل والنطاقات الجغرافية',
    'precheckBtn': 'فحص الموقع الحالي (معاينة)',
    'insideZone': 'داخل النطاق',
    'outsideZone': 'خارج النطاق',
    'distanceToEdge': 'المسافة إلى حدود النطاق',
    'entryRule': 'قاعدة الدخول',
    'accuracyLimit': 'حد الدقة',
    'calendarTitle': 'الحضور الشهري',
    'present': 'حضور',
    'absent': 'غياب',
    'late': 'تأخير',
    'leave': 'إجازة',
    'holiday': 'عطلة',
    'firstIn': 'أول دخول',
    'lastOut': 'آخر خروج',
    'minutes': 'دقيقة',
    'profileTitle': 'الملف الشخصي والإعدادات',
    'submissionStatus': 'حالة الطلب',
    'hrComments': 'ملاحظات الموارد البشرية',
    'requiredFields': 'بيانات الموظف',
    'requiredDocuments': 'المستندات المطلوبة',
    'uploadPhoto': 'رفع الصورة الشخصية',
    'uploadIdDoc': 'رفع وثيقة الهوية',
    'saveDraft': 'حفظ كمسودة',
    'submitProfile': 'إرسال للموارد البشرية',
    'appLockSection': 'الأمان وقفل التطبيق',
    'enableAppLock': 'طلب رمز PIN أو البصمة عند الفتح',
    'setPinTitle': 'تعيين رمز PIN من ٤ أرقام',
    'enterPin': 'أدخل رمز PIN',
    'unlockApp': 'فتح التطبيق',
    'useBiometric': 'الفتح بالبصمة',
    'logoutBtn': 'تسجيل الخروج',
    'logoutConfirmTitle': 'تسجيل الخروج من هذا الجهاز؟',
    'logoutConfirmBody':
        'سيتم إنهاء جلسة هذا الجهاز فقط وتبقى جلساتك الأخرى نشطة.',
    'turnOnLocationTitle': 'تفعيل الموقع الجغرافي',
    'turnOnLocationBody':
        'نحتاج إلى قراءة واحدة عالية الدقة للتحقق من موقعك أمام نطاق المشروع. لا يتم تتبع موقعك في الخلفية.',
    'turnOnLocationConfirm': 'تفعيل الموقع',
    'openLocationSettings': 'فتح الإعدادات',
    'testLocationBtn': 'اختبار موقعي الحالي',
    'testingLocation': 'جارٍ فحص الموقع...',
    'fieldActivityTitle': 'خارج النطاق — نشاط ميداني',
    'fieldActivitySubtitle':
        'أنت خارج جميع نطاقات المشروع. اختر سبب التواجد وأضف التفاصيل لاعتمادها.',
    'fieldActivityCategoryLabel': 'فئة السبب',
    'fieldActivityCommentHint': 'اشرح سبب التواجد خارج الموقع (٥ أحرف على الأقل)',
    'fieldActivityAttachBtn': 'إرفاق صورة أو مستند (اختياري)',
    'photoPipelineTitle': 'الصورة الشخصية القياسية (600 × 750)',
    'retakeCamera': 'التقاط بالكاميرا',
    'chooseGallery': 'اختيار صورة (بحد أقصى ٢ ميجابايت)',
    'previewBeforeAfter': 'معاينة قبل وبعد',
    'submitStandardPhoto': 'اعتماد وإرسال الصورة',
    'reprocessSavedPhoto': 'إعادة معالجة الصورة الأصلية',
    'photoNeedsReview': 'الصورة بحاجة للمراجعة',
    'photoPendingHr': 'بانتظار اعتماد الموارد البشرية',
    'photoConsentDefault':
        'تُستخدم هذه الصورة للتعريف بالموظف في البطاقات والتقارير فقط، ولا تُستخدم للتعرّف على الوجه.',
    'acceptConsentPrompt': 'أوافق على استخدام الصورة القياسية للتعريف فقط',
    'faceGuideHint': 'ضع وجهك داخل الإطار البيضاوي مع ظهور الكتفين أسفل خط الذقن',
    'beforeLabel': 'قبل',
    'afterLabel': 'بعد (600×750)',
    'zoomLabel': 'تكبير',
    'moveXLabel': 'تحريك أفقي',
    'moveYLabel': 'تحريك عمودي',
    'rotateLabel': 'تدوير',
    'brightnessLabel': 'السطوع',
    'greetingMorning': 'صباح الخير',
    'greetingAfternoon': 'مساء الخير',
    'greetingEvening': 'طاب مساؤك',
    'gpsReady': 'تم تحديد الموقع GPS',
    'gpsSearching': 'جارٍ تحديد إشارة GPS...',
    'earlyCheckoutTitle': 'سبب الانصراف المبكر',
    'earlyCheckoutHint': 'أدخل سبب المغادرة قبل نهاية الدوام',
    'earlyCheckoutRequired': 'يرجى إدخال سبب الانصراف المبكر.',
    'qrPunchTitle': 'تسجيل الحضور عبر رمز QR للموقع',
    'qrTokenHint': 'أدخل أو الصق رمز QR للموقع',
    'qrCheckIn': 'دخول عبر QR',
    'qrCheckOut': 'خروج عبر QR',
    'appealLaterBtn': 'تقديم استئناف لاحقاً',
    'appealDateLabel': 'تاريخ العمل (الأيام السابقة)',
    'appealCheckInLabel': 'وقت الدخول (HH:MM)',
    'appealCheckOutLabel': 'وقت الخروج (HH:MM)',
    'appealReasonLabel': 'فئة السبب',
    'appealNoteLabel': 'ملاحظات إضافية (اختياري)',
    'appealAttachProof': 'إرفاق إثبات (PDF/صورة)',
    'appealSubmitBtn': 'إرسال الاستئناف',
    'appealSubmittedSuccess': 'تم إرسال استئناف الحضور للمراجعة.',
    'recentAppealsTitle': 'استئنافات الحضور الأخيرة',
    'noAppeals': 'لا توجد استئنافات حضور حتى الآن.',
    'navHistory': 'السجل',
    'navDocuments': 'المستندات',
    'myDocumentsTitle': 'مستنداتي',
    'uploadDocumentBtn': 'رفع مستند (حد ٢ ميجابايت)',
    'completenessLabel': 'اكتمال الملف',
    'missingDocsLabel': 'المستندات الإلزامية المفقودة',
    'missingFieldsLabel': 'الحقول الإلزامية المفقودة',
  };
}
