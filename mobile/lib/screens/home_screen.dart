import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../models/mobile_models.dart';
import '../services/mobile_api_client.dart';
import '../state/app_controller.dart';
import '../theme/app_theme.dart';
import '../widgets/standard_portrait.dart';
import '../widgets/swipe_punch_button.dart';
import 'notifications_screen.dart';

class HomeScreen extends StatefulWidget {
  final AppController controller;

  const HomeScreen({super.key, required this.controller});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _FieldActivityDraft {
  final String category;
  final String comment;
  final String? attachmentName;
  final String? attachmentDataUrl;

  const _FieldActivityDraft({
    required this.category,
    required this.comment,
    this.attachmentName,
    this.attachmentDataUrl,
  });
}

class _HomeScreenState extends State<HomeScreen> with SingleTickerProviderStateMixin {
  bool _punching = false;
  String? _statusBannerText;
  Color _statusBannerBg = AppColors.todayGreenSoft;
  Color _statusBannerFg = AppColors.todayGreen;

  // Automatic GPS stream state (no manual "Test my location" button)
  StreamSubscription<Position>? _gpsSubscription;
  Position? _currentPosition;
  String? _gpsError;
  bool _gpsPermissionDenied = false;

  // Blinking indicator dot + live site-local ticking clock + 5-min shift location pings (E5)
  late final AnimationController _blinkCtrl;
  Timer? _clockTimer;
  Timer? _locationPingTimer;
  Duration _serverOffset = Duration.zero;
  DateTime _nowUtc = DateTime.now().toUtc();

  // QR token input controller
  final TextEditingController _qrCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _blinkCtrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 850),
    )..repeat(reverse: true);

    _syncServerClockOffset();
    _clockTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() {
        _nowUtc = DateTime.now().toUtc().add(_serverOffset);
      });
    });

    _locationPingTimer = Timer.periodic(const Duration(minutes: 5), (_) {
      _sendShiftLocationPing();
    });

    _startAutomaticGpsStream();
  }

  void _syncServerClockOffset() {
    final raw = widget.controller.homeData?.serverNowUtc;
    if (raw != null && raw.isNotEmpty) {
      final parsed = DateTime.tryParse(raw);
      if (parsed != null) {
        _serverOffset = parsed.toUtc().difference(DateTime.now().toUtc());
        _nowUtc = DateTime.now().toUtc().add(_serverOffset);
      }
    }
  }

  @override
  void didUpdateWidget(covariant HomeScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncServerClockOffset();
  }

  @override
  void dispose() {
    _gpsSubscription?.cancel();
    _clockTimer?.cancel();
    _locationPingTimer?.cancel();
    _blinkCtrl.dispose();
    _qrCtrl.dispose();
    super.dispose();
  }

  Future<void> _sendShiftLocationPing() async {
    if (!mounted) return;
    final day = widget.controller.homeData;
    if (day == null || !day.checkedIn) return;
    final pos = _currentPosition;
    if (pos == null || pos.isMocked) return;
    try {
      await widget.controller.api.sendLocationPing(
        latitude: pos.latitude,
        longitude: pos.longitude,
        accuracyMeters: pos.accuracy,
      );
    } catch (_) {
      // Transient failures or PDPL tracking-disabled notices fail silently on foreground timer.
    }
  }

  Future<void> _startAutomaticGpsStream() async {
    try {
      final enabled = await Geolocator.isLocationServiceEnabled();
      if (!enabled) {
        if (mounted) {
          setState(() {
            _gpsError = widget.controller.strings.get('locationPermissionDenied');
            _gpsPermissionDenied = true;
          });
        }
        return;
      }
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        perm = await Geolocator.requestPermission();
      }
      if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
        if (mounted) {
          setState(() {
            _gpsError = widget.controller.strings.get('locationPermissionDenied');
            _gpsPermissionDenied = true;
          });
        }
        return;
      }
      if (mounted) {
        setState(() {
          _gpsPermissionDenied = false;
          _gpsError = null;
        });
      }

      try {
        final lastKnown = await Geolocator.getLastKnownPosition();
        if (lastKnown != null && mounted && _currentPosition == null) {
          setState(() => _currentPosition = lastKnown);
        }
      } catch (_) {}

      await _gpsSubscription?.cancel();
      _gpsSubscription = Geolocator.getPositionStream(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.best,
          distanceFilter: 5,
        ),
      ).listen(
        (pos) {
          if (!mounted) return;
          setState(() {
            _currentPosition = pos;
            _gpsError = null;
            _gpsPermissionDenied = false;
          });
        },
        onError: (err) {
          if (!mounted) return;
          setState(() {
            _gpsError = err.toString();
          });
        },
      );
    } catch (err) {
      if (mounted) {
        setState(() => _gpsError = err.toString());
      }
    }
  }

  Duration _parseTzOffset(String label) {
    final m = RegExp(r'UTC\s*([+-])(\d{1,2})(?::?(\d{2}))?').firstMatch(label);
    if (m == null) return const Duration(hours: 3);
    final sign = m.group(1) == '-' ? -1 : 1;
    final h = int.tryParse(m.group(2) ?? '3') ?? 3;
    final min = int.tryParse(m.group(3) ?? '0') ?? 0;
    return Duration(minutes: sign * (h * 60 + min));
  }

  DateTime _siteLocalNow(HomeDayRecord? day) {
    final offset = _parseTzOffset(day?.timezoneOffsetLabel ?? 'UTC+03:00');
    return _nowUtc.add(offset);
  }

  String _format12hClock(DateTime dt) {
    final h24 = dt.hour;
    final ampm = h24 >= 12 ? 'PM' : 'AM';
    final h12 = h24 % 12 == 0 ? 12 : h24 % 12;
    return '${h12.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}:${dt.second.toString().padLeft(2, '0')} $ampm';
  }

  String _greetingText(AppController c, HomeDayRecord? day) {
    final s = c.strings;
    final h = _siteLocalNow(day).hour;
    if (h < 12) return s.get('greetingMorning');
    if (h < 18) return s.get('greetingAfternoon');
    return s.get('greetingEvening');
  }

  void _showVerdict({required String text, required Color bg, required Color fg}) {
    if (!mounted) return;
    setState(() {
      _statusBannerText = text;
      _statusBannerBg = bg;
      _statusBannerFg = fg;
    });
  }

  Future<String?> _promptEarlyCheckoutReason({required bool requiredField}) async {
    final s = widget.controller.strings;
    final ctrl = TextEditingController();
    final res = await showDialog<String>(
      context: context,
      barrierDismissible: !requiredField,
      builder: (ctx) => AlertDialog(
        title: Text(s.get('earlyCheckoutTitle')),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              requiredField ? s.get('earlyCheckoutRequiredHint') : s.get('earlyCheckoutTitle'),
              style: const TextStyle(fontSize: 13, color: AppColors.textSecondary),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: ctrl,
              maxLines: 3,
              decoration: InputDecoration(hintText: s.get('earlyCheckoutHint')),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(null),
            child: Text(s.get('cancel')),
          ),
          ElevatedButton(
            onPressed: () {
              final text = ctrl.text.trim();
              if (requiredField && text.isEmpty) return;
              Navigator.of(ctx).pop(text);
            },
            child: Text(s.get('submit')),
          ),
        ],
      ),
    );
    ctrl.dispose();
    return res;
  }

  Future<_FieldActivityDraft?> _promptFieldActivity({
    List<String> categories = const ['Field visit', 'Government office', 'Client site', 'Other'],
  }) async {
    final s = widget.controller.strings;
    final commentCtrl = TextEditingController();
    String selectedCategory = categories.isNotEmpty ? categories.first : 'Field visit';
    String? attachName;
    String? attachDataUrl;

    final result = await showDialog<_FieldActivityDraft>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: Text(s.get('fieldActivityTitle')),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  s.get('fieldActivitySubtitle'),
                  style: const TextStyle(fontSize: 13, color: AppColors.textSecondary),
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  value: selectedCategory,
                  decoration: InputDecoration(labelText: s.get('fieldActivityCategoryLabel')),
                  items: categories
                      .map((c) => DropdownMenuItem(value: c, child: Text(c)))
                      .toList(),
                  onChanged: (val) {
                    if (val != null) setDialogState(() => selectedCategory = val);
                  },
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: commentCtrl,
                  maxLines: 3,
                  decoration: InputDecoration(
                    hintText: s.get('fieldActivityCommentHint'),
                  ),
                ),
                const SizedBox(height: 10),
                OutlinedButton.icon(
                  onPressed: () async {
                    final picked = await FilePicker.platform.pickFiles(
                      type: FileType.custom,
                      allowedExtensions: const ['jpg', 'jpeg', 'png', 'pdf'],
                      withData: true,
                    );
                    if (picked != null && picked.files.isNotEmpty) {
                      final f = picked.files.first;
                      final bytes = f.bytes ??
                          (f.path != null ? await File(f.path!).readAsBytes() : null);
                      if (bytes != null) {
                        final lower = f.name.toLowerCase();
                        final mime = lower.endsWith('.pdf')
                            ? 'application/pdf'
                            : lower.endsWith('.png')
                                ? 'image/png'
                                : 'image/jpeg';
                        setDialogState(() {
                          attachName = f.name;
                          attachDataUrl = 'data:$mime;base64,${base64Encode(bytes)}';
                        });
                      }
                    }
                  },
                  icon: const Icon(Icons.attach_file_rounded, size: 18),
                  label: Text(
                    attachName ?? s.get('fieldActivityAttachBtn'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(null),
              child: Text(s.get('cancel')),
            ),
            ElevatedButton(
              onPressed: () {
                final text = commentCtrl.text.trim();
                if (text.length >= 5) {
                  Navigator.of(ctx).pop(
                    _FieldActivityDraft(
                      category: selectedCategory,
                      comment: text,
                      attachmentName: attachName,
                      attachmentDataUrl: attachDataUrl,
                    ),
                  );
                }
              },
              child: Text(s.get('submit')),
            ),
          ],
        ),
      ),
    );
    commentCtrl.dispose();
    return result;
  }

  Future<void> _performPunch(
    String punchType, {
    String source = 'mobile',
    String? qrToken,
  }) async {
    if (_punching) return;
    final day = widget.controller.homeData;
    final s = widget.controller.strings;

    double lat = _currentPosition?.latitude ?? 0;
    double lng = _currentPosition?.longitude ?? 0;
    double acc = _currentPosition?.accuracy ?? 50;
    bool mocked = _currentPosition?.isMocked ?? false;

    if (source != 'qr' && _currentPosition == null) {
      await _startAutomaticGpsStream();
      if (_currentPosition == null) {
        _showVerdict(
          text: _gpsError ?? s.get('gpsSearching'),
          bg: AppColors.checkOutRedSoft,
          fg: AppColors.checkOutRed,
        );
        return;
      }
      lat = _currentPosition!.latitude;
      lng = _currentPosition!.longitude;
      acc = _currentPosition!.accuracy;
      mocked = _currentPosition!.isMocked;
    }

    String? earlyReason;
    if (punchType == 'check-out' && (day?.earlyCheckoutRequiredNow ?? false)) {
      earlyReason = await _promptEarlyCheckoutReason(requiredField: true);
      if (earlyReason == null || earlyReason.trim().isEmpty) return;
    }

    setState(() => _punching = true);
    try {
      final deviceId = await widget.controller.storage.getOrCreateDeviceId();
      final rnd = Random.secure().nextInt(999999);
      final idempotencyKey =
          '${punchType}_${source}_${DateTime.now().toUtc().millisecondsSinceEpoch}_$rnd';

      _FieldActivityDraft? fieldActivity;
      if (source != 'qr') {
        try {
          final pre = await widget.controller.api.precheckPunch(
            latitude: lat,
            longitude: lng,
            accuracy: acc,
          );
          if (pre.outside && (pre.fieldActivityRequired || pre.reasonRequired)) {
            fieldActivity = await _promptFieldActivity(
              categories: pre.fieldActivityCategories,
            );
            if (fieldActivity == null) return;
          }
        } catch (_) {
          // Proceed to authoritative punch even if precheck fails.
        }
      }

      PunchResponse res;
      try {
        res = await widget.controller.api.submitPunch(
          type: punchType,
          latitude: lat,
          longitude: lng,
          accuracy: acc,
          deviceId: deviceId,
          mockedLocation: mocked,
          idempotencyKey: idempotencyKey,
          source: source,
          qrToken: qrToken,
          earlyCheckoutReason: earlyReason,
          reason: fieldActivity?.comment,
          fieldActivityCategory: fieldActivity?.category,
          fieldActivityComment: fieldActivity?.comment,
          fieldActivityAttachmentName: fieldActivity?.attachmentName,
          fieldActivityAttachmentDataUrl: fieldActivity?.attachmentDataUrl,
        );
      } on ApiException catch (e) {
        if (e.code == 'REASON_REQUIRED') {
          final rawCats = e.payload?['allowedCategories'] as List<dynamic>?;
          final cats = rawCats?.map((x) => x.toString()).toList() ??
              const ['Field visit', 'Government office', 'Client site', 'Other'];
          final entered = await _promptFieldActivity(categories: cats);
          if (entered == null) return;
          res = await widget.controller.api.submitPunch(
            type: punchType,
            latitude: lat,
            longitude: lng,
            accuracy: acc,
            deviceId: deviceId,
            mockedLocation: mocked,
            idempotencyKey: '${idempotencyKey}_r',
            source: source,
            qrToken: qrToken,
            earlyCheckoutReason: earlyReason,
            reason: entered.comment,
            fieldActivityCategory: entered.category,
            fieldActivityComment: entered.comment,
            fieldActivityAttachmentName: entered.attachmentName,
            fieldActivityAttachmentDataUrl: entered.attachmentDataUrl,
          );
        } else if (e.code == 'EARLY_CHECKOUT_REASON_REQUIRED') {
          final enteredEarly = await _promptEarlyCheckoutReason(requiredField: true);
          if (enteredEarly == null || enteredEarly.trim().isEmpty) return;
          res = await widget.controller.api.submitPunch(
            type: punchType,
            latitude: lat,
            longitude: lng,
            accuracy: acc,
            deviceId: deviceId,
            mockedLocation: mocked,
            idempotencyKey: '${idempotencyKey}_e',
            source: source,
            qrToken: qrToken,
            earlyCheckoutReason: enteredEarly,
            reason: fieldActivity?.comment,
            fieldActivityCategory: fieldActivity?.category,
            fieldActivityComment: fieldActivity?.comment,
            fieldActivityAttachmentName: fieldActivity?.attachmentName,
            fieldActivityAttachmentDataUrl: fieldActivity?.attachmentDataUrl,
          );
        } else {
          _showVerdict(
            text: e.message,
            bg: AppColors.checkOutRedSoft,
            fg: AppColors.checkOutRed,
          );
          await widget.controller.loadHome();
          return;
        }
      }

      if (source == 'qr') {
        _qrCtrl.clear();
      }
      await widget.controller.loadHome();
      await widget.controller.loadNotifications();
      if (punchType == 'check-in' && res.status != 'rejected') {
        unawaited(_sendShiftLocationPing());
      }

      final fieldSuffix = res.fieldActivityCategory != null
          ? ' • ${res.fieldActivityCategory} (${res.fieldActivityStatus ?? 'pending'})'
          : '';
      if (res.status == 'rejected') {
        _showVerdict(
          text: '${res.message} (${res.zoneName}, ${res.distanceMeters.round()}m)$fieldSuffix',
          bg: AppColors.checkOutRedSoft,
          fg: AppColors.checkOutRed,
        );
      } else if (res.status == 'flagged') {
        _showVerdict(
          text: '${res.message} (${res.zoneName}, ${res.distanceMeters.round()}m)$fieldSuffix',
          bg: AppColors.warningAmberSoft,
          fg: AppColors.warningAmber,
        );
      } else {
        _showVerdict(
          text: '${res.message} (${res.zoneName}, ${res.distanceMeters.round()}m)$fieldSuffix',
          bg: AppColors.todayGreenSoft,
          fg: AppColors.todayGreen,
        );
      }
    } catch (e) {
      _showVerdict(
        text: e.toString(),
        bg: AppColors.checkOutRedSoft,
        fg: AppColors.checkOutRed,
      );
    } finally {
      if (mounted) {
        setState(() => _punching = false);
      }
    }
  }

  Future<void> _scanProjectQr() async {
    final s = widget.controller.strings;
    final scanned = await Navigator.of(context).push<String>(
      MaterialPageRoute(
        builder: (_) => _ProjectQrScannerPage(
          title: s.get('qrPunchTitle'),
          hint: s.get('qrScannerHint'),
        ),
      ),
    );
    if (scanned != null && scanned.isNotEmpty && mounted) {
      setState(() {
        _qrCtrl.text = scanned;
      });
    }
  }

  Future<void> _openAppealModal() async {
    final s = widget.controller.strings;
    final day = widget.controller.homeData;
    final maxDays = day?.appealMaxDaysBack ?? 7;
    final siteLocal = _siteLocalNow(day);
    final yesterday = siteLocal.subtract(const Duration(days: 1));
    final earliest = siteLocal.subtract(Duration(days: maxDays > 0 ? maxDays : 7));

    DateTime selectedDate = yesterday;
    TimeOfDay checkInTime = const TimeOfDay(hour: 8, minute: 30);
    TimeOfDay checkOutTime = const TimeOfDay(hour: 17, minute: 0);
    String reasonCategory = 'Forgot to punch';
    final noteCtrl = TextEditingController();
    String? fileName;
    String? fileMime;
    List<int>? fileBytes;
    bool submitting = false;
    String? modalError;

    String fmtIso(DateTime d) =>
        '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
    String fmtHHMM(TimeOfDay t) =>
        '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) => Padding(
          padding: EdgeInsets.fromLTRB(
            18,
            18,
            18,
            MediaQuery.of(ctx).viewInsets.bottom + 18,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  s.get('appealTitle'),
                  style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 12),
                if (modalError != null) ...[
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: AppColors.checkOutRedSoft,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      modalError!,
                      style: const TextStyle(color: AppColors.checkOutRed, fontSize: 13),
                    ),
                  ),
                  const SizedBox(height: 10),
                ],
                OutlinedButton.icon(
                  onPressed: () async {
                    final picked = await showDatePicker(
                      context: ctx,
                      initialDate: selectedDate,
                      firstDate: DateTime(earliest.year, earliest.month, earliest.day),
                      lastDate: DateTime(yesterday.year, yesterday.month, yesterday.day),
                    );
                    if (picked != null) {
                      setModalState(() => selectedDate = picked);
                    }
                  },
                  icon: const Icon(Icons.calendar_today_rounded, size: 18),
                  label: Text('${s.get('appealDate')}: ${fmtIso(selectedDate)}'),
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed: () async {
                          final picked = await showTimePicker(
                            context: ctx,
                            initialTime: checkInTime,
                          );
                          if (picked != null) {
                            setModalState(() => checkInTime = picked);
                          }
                        },
                        child: Text('${s.get('appealCheckIn')}: ${checkInTime.format(ctx)}'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton(
                        onPressed: () async {
                          final picked = await showTimePicker(
                            context: ctx,
                            initialTime: checkOutTime,
                          );
                          if (picked != null) {
                            setModalState(() => checkOutTime = picked);
                          }
                        },
                        child: Text('${s.get('appealCheckOut')}: ${checkOutTime.format(ctx)}'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  value: reasonCategory,
                  decoration: InputDecoration(labelText: s.get('appealReason')),
                  items: const [
                    'Forgot to punch',
                    'System / GPS issue',
                    'Field visit',
                    'Approved mission',
                    'Other',
                  ].map((r) => DropdownMenuItem(value: r, child: Text(r))).toList(),
                  onChanged: (v) {
                    if (v != null) setModalState(() => reasonCategory = v);
                  },
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: noteCtrl,
                  maxLines: 2,
                  decoration: InputDecoration(labelText: s.get('appealNote')),
                ),
                const SizedBox(height: 10),
                OutlinedButton.icon(
                  onPressed: () async {
                    final picked = await FilePicker.platform.pickFiles(
                      type: FileType.custom,
                      allowedExtensions: const ['jpg', 'jpeg', 'png', 'pdf'],
                      withData: true,
                    );
                    if (picked != null && picked.files.isNotEmpty) {
                      final f = picked.files.first;
                      final bytes = f.bytes ??
                          (f.path != null ? await File(f.path!).readAsBytes() : null);
                      if (bytes != null) {
                        final lower = f.name.toLowerCase();
                        setModalState(() {
                          fileName = f.name;
                          fileMime = lower.endsWith('.pdf')
                              ? 'application/pdf'
                              : lower.endsWith('.png')
                                  ? 'image/png'
                                  : 'image/jpeg';
                          fileBytes = bytes;
                        });
                      }
                    }
                  },
                  icon: const Icon(Icons.attach_file_rounded, size: 18),
                  label: Text(fileName ?? s.get('fieldActivityAttachBtn')),
                ),
                const SizedBox(height: 14),
                ElevatedButton(
                  onPressed: submitting
                      ? null
                      : () async {
                          setModalState(() {
                            submitting = true;
                            modalError = null;
                          });
                          try {
                            await widget.controller.submitAppeal(
                              workDateLocal: fmtIso(selectedDate),
                              requestedCheckInLocal: fmtHHMM(checkInTime),
                              requestedCheckOutLocal: fmtHHMM(checkOutTime),
                              reasonCategory: reasonCategory,
                              reasonNote: noteCtrl.text.trim(),
                              attachmentName: fileName,
                              attachmentMime: fileMime,
                              attachmentBytes: fileBytes,
                            );
                            if (ctx.mounted) Navigator.of(ctx).pop();
                            _showVerdict(
                              text: s.get('appealSubmitted'),
                              bg: AppColors.todayGreenSoft,
                              fg: AppColors.todayGreen,
                            );
                          } catch (e) {
                            setModalState(() {
                              modalError = e.toString();
                              submitting = false;
                            });
                          }
                        },
                  child: Text(submitting ? '...' : s.get('appealSubmit')),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    noteCtrl.dispose();
  }

  String _formatWorked(int minutes) {
    final h = minutes ~/ 60;
    final m = minutes % 60;
    return '${h}h ${m.toString().padLeft(2, '0')}m';
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final s = c.strings;
    final me = c.me;
    final day = c.homeData;
    final checkedIn = day?.checkedIn ?? false;

    final photoPath = me?.processedPhotoUrl ?? me?.photoUrl;
    final displayName = me?.localizedName(c.language) ?? 'Employee';
    final siteLocal = _siteLocalNow(day);
    final gpsReady = _currentPosition != null && !_gpsPermissionDenied;
    final qrEnabled = (day?.allowedPunchSources.contains('qr') ?? false) || (day?.siteQrEnabled ?? false);

    return Scaffold(
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: c.refreshDashboardAndUnread,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(18, 14, 18, 28),
            children: [
              // 1. Header: 4:5 portrait, greeting + name + designation, notification bell
              Row(
                children: [
                  StandardPortraitWidget(
                    controller: c,
                    photoPath: photoPath,
                    photoStatus: me?.photoStatus ?? 'none',
                    displayName: displayName,
                    width: 48,
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '${_greetingText(c, day)}, $displayName',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w700,
                            color: AppColors.textPrimary,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          me?.designation ?? me?.department ?? '',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 13.5,
                            color: AppColors.textSecondary,
                          ),
                        ),
                        if (me?.photoStatus == 'needs_review')
                          Text(
                            s.get('photoNeedsReview'),
                            style: const TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w700,
                              color: AppColors.warningAmber,
                            ),
                          ),
                      ],
                    ),
                  ),
                  Stack(
                    clipBehavior: Clip.none,
                    children: [
                      IconButton.outlined(
                        onPressed: () {
                          Navigator.of(context).push(
                            MaterialPageRoute(
                              builder: (_) => NotificationsScreen(controller: c),
                            ),
                          );
                        },
                        style: IconButton.styleFrom(
                          side: const BorderSide(color: AppColors.border),
                          backgroundColor: AppColors.card,
                          minimumSize: const Size(48, 48),
                        ),
                        icon: const Icon(Icons.notifications_none_rounded),
                      ),
                      if (c.unreadCount > 0)
                        Positioned(
                          top: -2,
                          right: -2,
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                            decoration: const BoxDecoration(
                              color: AppColors.checkOutRed,
                              shape: BoxShape.circle,
                            ),
                            child: Text(
                              c.unreadCount > 9 ? '9+' : '${c.unreadCount}',
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ],
              ),
              const SizedBox(height: 14),

              // 2. Live 12h Clock & Blinking Automatic GPS Indicator Bar
              Card(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              _format12hClock(siteLocal),
                              style: const TextStyle(
                                fontSize: 22,
                                fontWeight: FontWeight.w700,
                                color: AppColors.textPrimary,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              '${day?.date ?? ''} • ${day?.timezoneOffsetLabel ?? 'UTC+03:00'}',
                              style: const TextStyle(fontSize: 12.5, color: AppColors.textSecondary),
                            ),
                          ],
                        ),
                      ),
                      InkWell(
                        onTap: _gpsPermissionDenied ? () => Geolocator.openLocationSettings() : null,
                        borderRadius: BorderRadius.circular(12),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                          decoration: BoxDecoration(
                            color: gpsReady ? AppColors.todayGreenSoft : AppColors.checkOutRedSoft,
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(
                              color: (gpsReady ? AppColors.todayGreen : AppColors.checkOutRed)
                                  .withOpacity(0.35),
                            ),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              FadeTransition(
                                opacity: Tween<double>(begin: 0.3, end: 1.0).animate(_blinkCtrl),
                                child: Container(
                                  width: 10,
                                  height: 10,
                                  decoration: BoxDecoration(
                                    color: gpsReady ? AppColors.todayGreen : AppColors.checkOutRed,
                                    shape: BoxShape.circle,
                                  ),
                                ),
                              ),
                              const SizedBox(width: 7),
                              Text(
                                gpsReady
                                    ? '${s.get('gpsReady')} (±${_currentPosition!.accuracy.round()}m)'
                                    : s.get('gpsSearching'),
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                  color: gpsReady ? AppColors.todayGreen : AppColors.checkOutRed,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),

              const SizedBox(height: 14),

              // 3. Today Summary Card
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(18),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                            decoration: BoxDecoration(
                              color: AppColors.todayGreenSoft,
                              borderRadius: BorderRadius.circular(10),
                              border: Border.all(
                                color: AppColors.todayGreen.withOpacity(0.35),
                              ),
                            ),
                            child: Text(
                              '${s.get('todayBadge')} • ${day?.date ?? ''}',
                              style: const TextStyle(
                                color: AppColors.todayGreen,
                                fontWeight: FontWeight.w700,
                                fontSize: 13,
                              ),
                            ),
                          ),
                          const Spacer(),
                          _StatusBadge(
                            label: s.statusLabel(day?.status ?? 'Absent'),
                            status: day?.status ?? 'Absent',
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),
                      Row(
                        children: [
                          Expanded(
                            child: _MetricTile(
                              label: s.get('assignedShift'),
                              value: day?.assignedShift.name ?? 'Default Shift',
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: _MetricTile(
                              label: s.get('scheduledWindow'),
                              value:
                                  '${day?.scheduledCheckIn12h ?? day?.scheduledCheckIn ?? '--:--'} - ${day?.scheduledCheckOut12h ?? day?.scheduledCheckOut ?? '--:--'}',
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 12),
                      Row(
                        children: [
                          Expanded(
                            child: _MetricTile(
                              label: s.get('workedTime'),
                              value: _formatWorked(day?.workedMinutes ?? 0),
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: _MetricTile(
                              label: s.get('zoneStatus'),
                              value: s.zoneStatusLabelText(day?.zoneStatus ?? 'unknown'),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),
                      const Divider(),
                      const SizedBox(height: 12),
                      Text(
                        s.get('actualPunches'),
                        style: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w700,
                          color: AppColors.textPrimary,
                        ),
                      ),
                      const SizedBox(height: 8),
                      if (day == null || day.actualPunches.isEmpty)
                        Text(
                          s.get('noPunchesToday'),
                          style: const TextStyle(color: AppColors.textMuted, fontSize: 14),
                        )
                      else
                        ...day.actualPunches.map(
                          (p) => Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: Row(
                              children: [
                                Icon(
                                  p.type == 'check-out'
                                      ? Icons.logout_rounded
                                      : Icons.login_rounded,
                                  size: 18,
                                  color: p.type == 'check-out'
                                      ? AppColors.checkOutOrange
                                      : AppColors.todayGreen,
                                ),
                                const SizedBox(width: 8),
                                Text(
                                  p.localTime,
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w700,
                                    fontSize: 15,
                                    color: AppColors.textPrimary,
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    p.zoneName ?? '',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      color: AppColors.textSecondary,
                                      fontSize: 13.5,
                                    ),
                                  ),
                                ),
                                if (p.distanceMeters != null)
                                  Text(
                                    '${p.distanceMeters!.round()}m',
                                    style: const TextStyle(
                                      color: AppColors.textMuted,
                                      fontSize: 12.5,
                                    ),
                                  ),
                              ],
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),

              if (_statusBannerText != null) ...[
                const SizedBox(height: 14),
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: _statusBannerBg,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: _statusBannerFg.withOpacity(0.35)),
                  ),
                  child: Text(
                    _statusBannerText!,
                    style: TextStyle(
                      color: _statusBannerFg,
                      fontWeight: FontWeight.w600,
                      fontSize: 14,
                    ),
                  ),
                ),
              ],

              const SizedBox(height: 16),

              // 4. Swipe action: Green for Check In, Orange for Check Out
              SwipePunchButton(
                label: checkedIn ? s.get('swipeCheckOut') : s.get('swipeCheckIn'),
                color: checkedIn ? AppColors.checkOutOrange : AppColors.todayGreen,
                busy: _punching,
                onSwiped: () =>
                    _performPunch(checkedIn ? 'check-out' : 'check-in', source: 'mobile'),
              ),

              if (qrEnabled) ...[
                const SizedBox(height: 16),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Row(
                          children: [
                            const Icon(Icons.qr_code_2_rounded, size: 20),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                s.get('qrPunchTitle'),
                                style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                              ),
                            ),
                            TextButton.icon(
                              onPressed: _punching ? null : _scanProjectQr,
                              icon: const Icon(Icons.qr_code_scanner_rounded, size: 18),
                              label: Text(s.get('scanQrBtn')),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _qrCtrl,
                          decoration: InputDecoration(
                            hintText: s.get('qrTokenHint'),
                            isDense: true,
                          ),
                        ),
                        const SizedBox(height: 10),
                        Row(
                          children: [
                            Expanded(
                              child: ElevatedButton(
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: AppColors.todayGreen,
                                  foregroundColor: Colors.white,
                                ),
                                onPressed: _punching
                                    ? null
                                    : () {
                                        final tok = _qrCtrl.text.trim();
                                        if (tok.isNotEmpty) {
                                          _performPunch('check-in', source: 'qr', qrToken: tok);
                                        }
                                      },
                                child: Text(s.get('qrPunchIn')),
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: ElevatedButton(
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: AppColors.checkOutOrange,
                                  foregroundColor: Colors.white,
                                ),
                                onPressed: _punching
                                    ? null
                                    : () {
                                        final tok = _qrCtrl.text.trim();
                                        if (tok.isNotEmpty) {
                                          _performPunch('check-out', source: 'qr', qrToken: tok);
                                        }
                                      },
                                child: Text(s.get('qrPunchOut')),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              ],

              const SizedBox(height: 14),

              // 5. Appeal Later card + Recent Appeals list
              OutlinedButton.icon(
                onPressed: _openAppealModal,
                icon: const Icon(Icons.assignment_late_outlined, size: 18),
                label: Text(s.get('appealLaterBtn')),
              ),

              if (day != null && day.recentAppeals.isNotEmpty) ...[
                const SizedBox(height: 14),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          s.get('recentAppeals'),
                          style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                        ),
                        const SizedBox(height: 8),
                        ...day.recentAppeals.map(
                          (a) => Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    '${a.workDateLocal} • ${a.requestedCheckInLocal}-${a.requestedCheckOutLocal}',
                                    style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
                                  ),
                                ),
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                  decoration: BoxDecoration(
                                    color: a.status == 'approved'
                                        ? AppColors.todayGreenSoft
                                        : a.status == 'rejected'
                                            ? AppColors.checkOutRedSoft
                                            : AppColors.warningAmberSoft,
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                  child: Text(
                                    a.status.toUpperCase(),
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w700,
                                      color: a.status == 'approved'
                                          ? AppColors.todayGreen
                                          : a.status == 'rejected'
                                              ? AppColors.checkOutRed
                                              : AppColors.warningAmber,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _ProjectQrScannerPage extends StatefulWidget {
  final String title;
  final String hint;

  const _ProjectQrScannerPage({required this.title, required this.hint});

  @override
  State<_ProjectQrScannerPage> createState() => _ProjectQrScannerPageState();
}

class _ProjectQrScannerPageState extends State<_ProjectQrScannerPage> {
  bool _handled = false;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      body: Stack(
        children: [
          MobileScanner(
            onDetect: (capture) {
              if (_handled) return;
              for (final barcode in capture.barcodes) {
                final raw = barcode.rawValue?.trim();
                if (raw != null && raw.isNotEmpty) {
                  _handled = true;
                  Navigator.of(context).pop(raw);
                  return;
                }
              }
            },
          ),
          Align(
            alignment: Alignment.bottomCenter,
            child: Container(
              margin: const EdgeInsets.all(20),
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: Colors.white.withOpacity(0.95),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: AppColors.border),
              ),
              child: Text(
                widget.hint,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: AppColors.textPrimary,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _MetricTile extends StatelessWidget {
  final String label;
  final String value;

  const _MetricTile({required this.label, required this.value});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surfaceMuted,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: const TextStyle(fontSize: 12, color: AppColors.textMuted),
          ),
          const SizedBox(height: 4),
          Text(
            value,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 14.5,
              fontWeight: FontWeight.w700,
              color: AppColors.textPrimary,
            ),
          ),
        ],
      ),
    );
  }
}

class _StatusBadge extends StatelessWidget {
  final String label;
  final String status;

  const _StatusBadge({required this.label, required this.status});

  @override
  Widget build(BuildContext context) {
    Color bg = AppColors.surfaceMuted;
    Color fg = AppColors.textSecondary;
    if (status == 'On time') {
      bg = AppColors.todayGreenSoft;
      fg = AppColors.todayGreen;
    } else if (status == 'Late' || status == 'Early') {
      bg = AppColors.warningAmberSoft;
      fg = AppColors.warningAmber;
    } else if (status == 'Absent') {
      bg = AppColors.checkOutRedSoft;
      fg = AppColors.checkOutRed;
    } else if (status == 'Leave' || status == 'Holiday') {
      bg = AppColors.checkInBlueSoft;
      fg = AppColors.checkInBlue;
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(
        label,
        style: TextStyle(color: fg, fontSize: 12.5, fontWeight: FontWeight.w700),
      ),
    );
  }
}
