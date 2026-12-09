import type { MobileLang, MobileRouteName } from './types';

export const MOBILE_STRINGS = {
  en: {
    appTitle: 'Smart Attendance',
    signIn: 'Sign in',
    companyCode: 'Company Code',
    employeeId: 'Employee ID or Email',
    password: 'Password',
    signingIn: 'Signing in...',
    home: 'Home',
    attendance: 'My Attendance',
    punch: 'Check-In / Out',
    history: 'History',
    documents: 'Documents',
    profile: 'Profile',
    appeals: 'Appeals',
    notifications: 'Alerts',
    checkedIn: 'Checked in',
    notCheckedIn: 'Not checked in',
    checkIn: 'Check In',
    checkOut: 'Check Out',
    shift: 'Assigned Shift',
    workedToday: 'Worked Today',
    minutesUnit: 'min',
    lateBy: 'Late',
    insideZone: 'Inside geofence',
    outsideZone: 'Outside geofence',
    locationDenied: 'Location permission denied in emulator settings.',
    offlineBanner: 'Offline mode enabled — network requests are paused.',
    emulatorTag: 'Emulator (test)',
    recheckGps: 'Check Zone',
    fieldCategory: 'Field Activity Category',
    reasonRequired: 'Note / Field Activity Reason',
    earlyReason: 'Early Checkout Reason',
    submitPunch: 'Confirm Punch',
    uploadDocument: 'Upload Document',
    saveDraft: 'Save Draft',
    submitProfile: 'Submit for HR Review',
    newAppeal: 'Submit Attendance Appeal',
    workDate: 'Past Work Date',
    claimedIn: 'Claimed Check-In (HH:MM)',
    claimedOut: 'Claimed Check-Out (HH:MM)',
    appealReason: 'Reason Category',
    appealNote: 'Details',
    markAllRead: 'Mark all read',
    signOut: 'Sign out',
    back: 'Back',
    noRecords: 'No records found.',
    completeness: 'Completeness',
    hrFeedback: 'HR Feedback',
  },
  ar: {
    appTitle: 'الحضور الذكي',
    signIn: 'تسجيل الدخول',
    companyCode: 'رمز الشركة',
    employeeId: 'الرقم الوظيفي أو البريد',
    password: 'كلمة المرور',
    signingIn: 'جارٍ تسجيل الدخول...',
    home: 'الرئيسية',
    attendance: 'حضوري',
    punch: 'تسجيل حضور / انصراف',
    history: 'سجل الحضور',
    documents: 'مستنداتي',
    profile: 'تحديث الملف',
    appeals: 'الاستئنافات',
    notifications: 'التنبيهات',
    checkedIn: 'تم تسجيل الحضور',
    notCheckedIn: 'لم يسجل الحضور بعد',
    checkIn: 'تسجيل حضور',
    checkOut: 'تسجيل انصراف',
    shift: 'الوردية المعتمدة',
    workedToday: 'ساعات العمل اليوم',
    minutesUnit: 'دقيقة',
    lateBy: 'تأخير',
    insideZone: 'داخل النطاق الجغرافي',
    outsideZone: 'خارج النطاق الجغرافي',
    locationDenied: 'إذن الموقع مرفوض في إعدادات المحاكي.',
    offlineBanner: 'وضع عدم الاتصال مفعّل — تم إيقاف طلبات الشبكة.',
    emulatorTag: 'محاكي (اختبار)',
    recheckGps: 'فحص النطاق',
    fieldCategory: 'تصنيف العمل الميداني',
    reasonRequired: 'سبب الحضور / الملاحظة',
    earlyReason: 'سبب الانصراف المبكر',
    submitPunch: 'تأكيد البصمة',
    uploadDocument: 'رفع مستند',
    saveDraft: 'حفظ كمسودة',
    submitProfile: 'إرسال لمراجعة الموارد البشرية',
    newAppeal: 'تقديم استئناف حضور',
    workDate: 'تاريخ العمل السابق',
    claimedIn: 'وقت الحضور الفعلي (HH:MM)',
    claimedOut: 'وقت الانصراف الفعلي (HH:MM)',
    appealReason: 'تصنيف السبب',
    appealNote: 'التفاصيل',
    markAllRead: 'تحديد الكل كمقروء',
    signOut: 'تسجيل الخروج',
    back: 'رجوع',
    noRecords: 'لا توجد سجلات.',
    completeness: 'نسبة الاكتمال',
    hrFeedback: 'ملاحظات الموارد البشرية',
  },
} as const;

export function getRouteTitle(route: MobileRouteName, lang: MobileLang): string {
  const s = MOBILE_STRINGS[lang];
  switch (route) {
    case 'login':
      return s.signIn;
    case 'home':
      return s.home;
    case 'attendance':
      return s.attendance;
    case 'punch':
      return s.punch;
    case 'history':
      return s.history;
    case 'documents':
      return s.documents;
    case 'profile':
      return s.profile;
    case 'appeals':
      return s.appeals;
    case 'notifications':
      return s.notifications;
  }
}
