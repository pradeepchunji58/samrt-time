import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';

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

class _HomeScreenState extends State<HomeScreen> {
  bool _punching = false;
  bool _testingLocation = false;
  String? _statusBannerText;
  Color _statusBannerBg = AppColors.todayGreenSoft;
  Color _statusBannerFg = AppColors.todayGreen;

  Future<bool> _confirmTurnOnLocation() async {
    final s = widget.controller.strings;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.get('turnOnLocationTitle')),
        content: Text(s.get('turnOnLocationBody')),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(s.get('cancel')),
          ),
          ElevatedButton.icon(
            onPressed: () => Navigator.of(ctx).pop(true),
            icon: const Icon(Icons.my_location_rounded, size: 18),
            label: Text(s.get('turnOnLocationConfirm')),
          ),
        ],
      ),
    );
    return ok == true;
  }

  Future<Position?> _acquireSingleHighAccuracyFix() async {
    final s = widget.controller.strings;
    final agreed = await _confirmTurnOnLocation();
    if (!agreed) return null;

    final enabled = await Geolocator.isLocationServiceEnabled();
    if (!enabled) {
      if (mounted) {
        await showDialog<void>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(s.get('turnOnLocationTitle')),
            content: Text(s.get('locationPermissionDenied')),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(ctx).pop(),
                child: Text(s.get('cancel')),
              ),
              ElevatedButton(
                onPressed: () {
                  Navigator.of(ctx).pop();
                  Geolocator.openLocationSettings();
                },
                child: Text(s.get('openLocationSettings')),
              ),
            ],
          ),
        );
      }
      _showVerdict(
        text: s.get('locationPermissionDenied'),
        bg: AppColors.checkOutRedSoft,
        fg: AppColors.checkOutRed,
      );
      return null;
    }

    var perm = await Geolocator.checkPermission();
    if (perm == LocationPermission.denied) {
      perm = await Geolocator.requestPermission();
    }
    if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
      _showVerdict(
        text: s.get('locationPermissionDenied'),
        bg: AppColors.checkOutRedSoft,
        fg: AppColors.checkOutRed,
      );
      return null;
    }

    // Capture exactly one high-accuracy location fix for this action; never run continuous tracking.
    return Geolocator.getCurrentPosition(
      locationSettings: const LocationSettings(
        accuracy: LocationAccuracy.best,
        timeLimit: Duration(seconds: 15),
      ),
    );
  }

  void _showVerdict({required String text, required Color bg, required Color fg}) {
    if (!mounted) return;
    setState(() {
      _statusBannerText = text;
      _statusBannerBg = bg;
      _statusBannerFg = fg;
    });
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

  Future<void> _testMyLocation() async {
    if (_testingLocation || _punching) return;
    setState(() => _testingLocation = true);
    try {
      final pos = await _acquireSingleHighAccuracyFix();
      if (pos == null) return;
      final res = await widget.controller.api.precheckPunch(
        latitude: pos.latitude,
        longitude: pos.longitude,
        accuracy: pos.accuracy,
      );
      if (!mounted) return;
      final s = widget.controller.strings;
      final zoneLabel = res.inside ? s.get('insideZone') : s.get('outsideZone');
      _showVerdict(
        text:
            '$zoneLabel • ${res.nearestZoneName} (${res.distanceToNearestEdgeMeters.round()}m • ±${pos.accuracy.round()}m)\n${res.message}',
        bg: res.inside
            ? AppColors.todayGreenSoft
            : (res.allowed ? AppColors.warningAmberSoft : AppColors.checkOutRedSoft),
        fg: res.inside
            ? AppColors.todayGreen
            : (res.allowed ? AppColors.warningAmber : AppColors.checkOutRed),
      );
    } catch (e) {
      _showVerdict(
        text: e.toString(),
        bg: AppColors.checkOutRedSoft,
        fg: AppColors.checkOutRed,
      );
    } finally {
      if (mounted) setState(() => _testingLocation = false);
    }
  }

  Future<void> _performSwipePunch(String punchType) async {
    if (_punching || _testingLocation) return;
    setState(() => _punching = true);
    try {
      // Both check-in and check-out capture a single high-accuracy location fix after confirmation.
      final pos = await _acquireSingleHighAccuracyFix();
      if (pos == null) return;

      final deviceId = await widget.controller.storage.getOrCreateDeviceId();
      final rnd = Random.secure().nextInt(999999);
      final idempotencyKey =
          '${punchType}_${DateTime.now().toUtc().millisecondsSinceEpoch}_$rnd';

      _FieldActivityDraft? fieldActivity;
      try {
        final pre = await widget.controller.api.precheckPunch(
          latitude: pos.latitude,
          longitude: pos.longitude,
          accuracy: pos.accuracy,
        );
        if (pre.outside && (pre.fieldActivityRequired || pre.reasonRequired)) {
          fieldActivity = await _promptFieldActivity(
            categories: pre.fieldActivityCategories,
          );
          if (fieldActivity == null) return;
        }
      } catch (_) {
        // Proceed straight to authoritative POST /punch even if precheck fails.
      }

      PunchResponse res;
      try {
        res = await widget.controller.api.submitPunch(
          type: punchType,
          latitude: pos.latitude,
          longitude: pos.longitude,
          accuracy: pos.accuracy,
          deviceId: deviceId,
          mockedLocation: pos.isMocked,
          idempotencyKey: idempotencyKey,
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
            latitude: pos.latitude,
            longitude: pos.longitude,
            accuracy: pos.accuracy,
            deviceId: deviceId,
            mockedLocation: pos.isMocked,
            idempotencyKey: '${idempotencyKey}_r',
            reason: entered.comment,
            fieldActivityCategory: entered.category,
            fieldActivityComment: entered.comment,
            fieldActivityAttachmentName: entered.attachmentName,
            fieldActivityAttachmentDataUrl: entered.attachmentDataUrl,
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

      await widget.controller.loadHome();
      await widget.controller.loadNotifications();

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

    return Scaffold(
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: c.refreshDashboardAndUnread,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(18, 14, 18, 28),
            children: [
              // 1. Header: 4:5 standard profile portrait, name + designation, notification bell + badge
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
                          displayName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 18,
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
              const SizedBox(height: 18),

              // 2. Today Summary Card with green Today highlight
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
                                  '${day?.scheduledCheckIn ?? '--:--'} - ${day?.scheduledCheckOut ?? '--:--'}',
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
                                      ? AppColors.checkOutRed
                                      : AppColors.checkInBlue,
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

              const SizedBox(height: 18),

              // 3. Swipe action: Blue for Check In, Red for Check Out
              SwipePunchButton(
                label: checkedIn ? s.get('swipeCheckOut') : s.get('swipeCheckIn'),
                color: checkedIn ? AppColors.checkOutRed : AppColors.checkInBlue,
                busy: _punching,
                onSwiped: () =>
                    _performSwipePunch(checkedIn ? 'check-out' : 'check-in'),
              ),

              const SizedBox(height: 10),

              // 4. Test my location (shows zone availability and distance without saving)
              OutlinedButton.icon(
                onPressed: (_punching || _testingLocation) ? null : _testMyLocation,
                icon: const Icon(Icons.my_location_rounded, size: 18),
                label: Text(
                  _testingLocation ? s.get('testingLocation') : s.get('testLocationBtn'),
                ),
              ),
            ],
          ),
        ),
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
