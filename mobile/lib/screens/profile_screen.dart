import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../models/mobile_models.dart';
import '../state/app_controller.dart';
import '../theme/app_theme.dart';
import '../widgets/standard_portrait.dart';

class ProfileScreen extends StatefulWidget {
  final AppController controller;

  const ProfileScreen({super.key, required this.controller});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  final Map<String, TextEditingController> _fieldCtrls = {};
  bool _saving = false;
  bool _uploading = false;
  String? _bannerMessage;
  bool _bannerIsError = false;
  int _logoTapCount = 0;
  DateTime? _lastLogoTapAt;

  @override
  void initState() {
    super.initState();
    _loadAndSyncControllers();
  }

  @override
  void dispose() {
    for (final ctrl in _fieldCtrls.values) {
      ctrl.dispose();
    }
    super.dispose();
  }

  Future<void> _loadAndSyncControllers() async {
    await widget.controller.loadProfile();
    if (!mounted) return;
    _syncControllersFromPayload(widget.controller.profileData);
  }

  void _syncControllersFromPayload(MobileProfilePayload? payload) {
    if (payload == null) return;
    final customMap = payload.rawProfile['customFields'] is Map<String, dynamic>
        ? payload.rawProfile['customFields'] as Map<String, dynamic>
        : const <String, dynamic>{};

    for (final spec in payload.requiredFields) {
      String initialVal = '';
      if (spec.key.startsWith('customFields.')) {
        final subKey = spec.key.substring('customFields.'.length);
        initialVal = (customMap[subKey] ?? '').toString();
      } else {
        initialVal = (payload.rawProfile[spec.key] ?? '').toString();
      }
      final existing = _fieldCtrls[spec.key];
      if (existing != null) {
        existing.text = initialVal;
      } else {
        _fieldCtrls[spec.key] = TextEditingController(text: initialVal);
      }
    }
    setState(() {});
  }

  Future<void> _uploadPhoto() async {
    final profile = widget.controller.profileData;
    final me = widget.controller.me;
    final changed = await showStandardPortraitDialog(
      context: context,
      controller: widget.controller,
      chinCropRatio: profile?.photoChinCropRatio ?? me?.photoChinCropRatio ?? 0.70,
      consentLine: profile?.photoConsentLine ?? me?.photoConsentLine,
    );
    if (changed && mounted) {
      await _loadAndSyncControllers();
      setState(() {
        _bannerIsError = false;
        _bannerMessage = 'Profile portrait updated via standard pipeline.';
      });
    }
  }

  Future<void> _uploadRequiredDoc(RequiredDocumentSpec spec) async {
    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: const ['jpg', 'jpeg', 'png', 'pdf'],
      withData: true,
    );
    if (result == null || result.files.isEmpty) return;
    final file = result.files.first;
    final bytes = file.bytes ??
        (file.path != null ? await File(file.path!).readAsBytes() : null);
    if (bytes == null) return;

    final lower = file.name.toLowerCase();
    final mime = lower.endsWith('.pdf')
        ? 'application/pdf'
        : lower.endsWith('.png')
            ? 'image/png'
            : 'image/jpeg';

    await _uploadBytes(
      kind: spec.kind,
      fileName: file.name,
      mimeType: mime,
      bytes: bytes,
      maxSizeBytes: spec.maxSizeBytes,
      allowedMimes: spec.allowedMimeTypes,
    );
  }

  Future<void> _uploadBytes({
    required String kind,
    required String fileName,
    required String mimeType,
    required List<int> bytes,
    required int maxSizeBytes,
    required List<String> allowedMimes,
  }) async {
    if (!allowedMimes.contains(mimeType)) {
      setState(() {
        _bannerIsError = true;
        _bannerMessage = 'Unsupported file type ($mimeType). Allowed: ${allowedMimes.join(', ')}';
      });
      return;
    }
    if (bytes.length > maxSizeBytes) {
      final mb = (maxSizeBytes / (1024 * 1024)).toStringAsFixed(1);
      setState(() {
        _bannerIsError = true;
        _bannerMessage = 'File exceeds maximum allowed size ($mb MB).';
      });
      return;
    }

    setState(() {
      _uploading = true;
      _bannerMessage = null;
    });
    try {
      await widget.controller.api.uploadProfileDocument(
        kind: kind,
        fileName: fileName,
        mimeType: mimeType,
        bytes: bytes,
      );
      await _loadAndSyncControllers();
      await widget.controller.refreshDashboardAndUnread();
      if (!mounted) return;
      setState(() {
        _bannerIsError = false;
        _bannerMessage = 'Uploaded $fileName';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _bannerIsError = true;
        _bannerMessage = e.toString();
      });
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _saveProfile({required bool submit}) async {
    final fields = <String, dynamic>{};
    final customFields = <String, dynamic>{};

    for (final entry in _fieldCtrls.entries) {
      final val = entry.value.text.trim();
      if (entry.key.startsWith('customFields.')) {
        customFields[entry.key.substring('customFields.'.length)] = val;
      } else {
        fields[entry.key] = val;
      }
    }
    if (customFields.isNotEmpty) {
      fields['customFields'] = customFields;
    }

    setState(() {
      _saving = true;
      _bannerMessage = null;
    });
    try {
      await widget.controller.saveProfile(fields: fields, submit: submit);
      _syncControllersFromPayload(widget.controller.profileData);
      if (!mounted) return;
      setState(() {
        _bannerIsError = false;
        _bannerMessage =
            submit ? 'Submitted profile to HR for review.' : 'Saved profile draft.';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _bannerIsError = true;
        _bannerMessage = e.toString();
      });
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _toggleAppLock(bool nextValue) async {
    final s = widget.controller.strings;
    if (!nextValue) {
      await widget.controller.configureAppLock(enabled: false);
      return;
    }
    final pinCtrl = TextEditingController();
    final pin = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.get('setPinTitle')),
        content: TextField(
          controller: pinCtrl,
          keyboardType: TextInputType.number,
          obscureText: true,
          maxLength: 6,
          decoration: InputDecoration(labelText: s.get('enterPin')),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(null),
            child: Text(s.get('cancel')),
          ),
          ElevatedButton(
            onPressed: () {
              final clean = pinCtrl.text.trim();
              if (clean.length >= 4) {
                Navigator.of(ctx).pop(clean);
              }
            },
            child: Text(s.get('submit')),
          ),
        ],
      ),
    );
    pinCtrl.dispose();
    if (pin != null && pin.length >= 4) {
      await widget.controller.configureAppLock(enabled: true, newPin: pin);
    }
  }

  Future<void> _confirmLogout() async {
    final s = widget.controller.strings;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.get('logoutConfirmTitle')),
        content: Text(s.get('logoutConfirmBody')),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(s.get('cancel')),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.checkOutRed,
              foregroundColor: Colors.white,
            ),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(s.get('logoutBtn')),
          ),
        ],
      ),
    );
    if (confirmed == true) {
      await widget.controller.logoutThisDevice();
    }
  }

  void _handleBrandLogoTap() {
    final now = DateTime.now();
    if (_lastLogoTapAt == null || now.difference(_lastLogoTapAt!) > const Duration(seconds: 3)) {
      _logoTapCount = 1;
    } else {
      _logoTapCount += 1;
    }
    _lastLogoTapAt = now;
    if (_logoTapCount >= 5) {
      _logoTapCount = 0;
      _openDeveloperServerDialog();
    }
  }

  Future<void> _openDeveloperServerDialog() async {
    final c = widget.controller;
    final s = c.strings;
    final urlCtrl = TextEditingController(text: c.effectiveServerUrl);
    String? dialogError;
    bool busy = false;

    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: Text(s.get('devServerDialogTitle')),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                s.get('devServerDialogHint'),
                style: const TextStyle(fontSize: 12.5, color: AppColors.textSecondary),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: urlCtrl,
                keyboardType: TextInputType.url,
                autocorrect: false,
                decoration: InputDecoration(
                  labelText: s.get('serverUrlLabel'),
                  hintText: s.get('serverUrlHint'),
                ),
              ),
              if (dialogError != null) ...[
                const SizedBox(height: 8),
                Text(
                  dialogError!,
                  style: const TextStyle(fontSize: 12.5, color: AppColors.checkOutRed),
                ),
              ],
            ],
          ),
          actions: [
            TextButton(
              onPressed: busy
                  ? null
                  : () async {
                      await c.resetServerConfiguration();
                      if (ctx.mounted) Navigator.of(ctx).pop();
                    },
              child: Text(s.get('devServerResetBtn')),
            ),
            TextButton(
              onPressed: busy ? null : () => Navigator.of(ctx).pop(),
              child: Text(s.get('cancel')),
            ),
            ElevatedButton(
              onPressed: busy
                  ? null
                  : () async {
                      setDialogState(() {
                        busy = true;
                        dialogError = null;
                      });
                      try {
                        await c.verifyAndSaveServerUrl(urlCtrl.text.trim());
                        if (ctx.mounted) Navigator.of(ctx).pop();
                        if (mounted) {
                          setState(() {
                            _bannerIsError = false;
                            _bannerMessage = 'Developer server URL updated: ${c.effectiveServerUrl}';
                          });
                        }
                      } catch (e) {
                        setDialogState(() {
                          busy = false;
                          dialogError = e.toString();
                        });
                      }
                    },
              child: Text(s.get('submit')),
            ),
          ],
        ),
      ),
    );
    urlCtrl.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final s = c.strings;
    final profile = c.profileData;
    final me = c.me;
    final photoPath = profile?.photoUrl ?? me?.processedPhotoUrl ?? me?.photoUrl;
    final photoStatus = profile?.photoStatus ?? me?.photoStatus ?? 'none';
    final displayName = me?.localizedName(c.language) ?? 'Employee';
    final consentText =
        profile?.photoConsentLine ?? me?.photoConsentLine ?? s.get('photoConsentDefault');

    final cfg = c.verifiedConfig;
    final companyLogoUrl = c.api.resolveUrl(cfg?.logoUrl);
    final companyName = cfg != null
        ? (c.isRtl ? cfg.companyNameAr : cfg.companyName)
        : s.get('appTitle');

    return Scaffold(
      appBar: AppBar(title: Text(s.get('profileTitle'))),
      body: RefreshIndicator(
        onRefresh: _loadAndSyncControllers,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(18, 10, 18, 32),
          children: [
            // Company Brand Header (tap logo 5 times to unlock developer server override)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Row(
                children: [
                  GestureDetector(
                    onTap: _handleBrandLogoTap,
                    child: Container(
                      width: 36,
                      height: 36,
                      decoration: BoxDecoration(
                        color: AppColors.checkInBlueSoft,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: AppColors.border),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: companyLogoUrl.isNotEmpty
                          ? Image.network(
                              companyLogoUrl,
                              fit: BoxFit.cover,
                              errorBuilder: (_, __, ___) => const Icon(
                                Icons.apartment_rounded,
                                size: 20,
                                color: AppColors.checkInBlue,
                              ),
                            )
                          : const Icon(
                              Icons.apartment_rounded,
                              size: 20,
                              color: AppColors.checkInBlue,
                            ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      companyName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w700,
                        color: AppColors.textSecondary,
                      ),
                    ),
                  ),
                ],
              ),
            ),

            // Identity & Standard 4:5 Portrait Card
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        StandardPortraitWidget(
                          controller: c,
                          photoPath: photoPath,
                          photoStatus: photoStatus,
                          displayName: displayName,
                          width: 64,
                          onTap: _uploading ? null : _uploadPhoto,
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                displayName,
                                style: const TextStyle(
                                  fontSize: 17,
                                  fontWeight: FontWeight.w700,
                                  color: AppColors.textPrimary,
                                ),
                              ),
                              Text(
                                '${me?.employeeId ?? ''} • ${me?.department ?? ''}',
                                style: const TextStyle(
                                  fontSize: 13,
                                  color: AppColors.textSecondary,
                                ),
                              ),
                              if (photoStatus == 'needs_review')
                                Padding(
                                  padding: const EdgeInsets.only(top: 4),
                                  child: Text(
                                    s.get('photoNeedsReview'),
                                    style: const TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w700,
                                      color: AppColors.warningAmber,
                                    ),
                                  ),
                                )
                              else if (photoStatus == 'pending_hr')
                                Padding(
                                  padding: const EdgeInsets.only(top: 4),
                                  child: Text(
                                    s.get('photoPendingHr'),
                                    style: const TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w700,
                                      color: AppColors.checkInBlue,
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ),
                        OutlinedButton(
                          onPressed: _uploading ? null : _uploadPhoto,
                          style: OutlinedButton.styleFrom(
                            minimumSize: const Size(0, 40),
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                          ),
                          child: Text(s.get('uploadPhoto')),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Text(
                      consentText,
                      style: const TextStyle(fontSize: 11.5, color: AppColors.textMuted),
                    ),
                  ],
                ),
              ),
            ),

            if (_bannerMessage != null) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: _bannerIsError
                      ? AppColors.checkOutRedSoft
                      : AppColors.todayGreenSoft,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Text(
                  _bannerMessage!,
                  style: TextStyle(
                    color: _bannerIsError ? AppColors.checkOutRed : AppColors.todayGreen,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
            ],

            if (profile != null) ...[
              const SizedBox(height: 14),
              // HR Submission Status & Comments
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Text(
                            s.get('submissionStatus'),
                            style: const TextStyle(
                              fontSize: 14.5,
                              fontWeight: FontWeight.w700,
                              color: AppColors.textPrimary,
                            ),
                          ),
                          const Spacer(),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 4,
                            ),
                            decoration: BoxDecoration(
                              color: AppColors.checkInBlueSoft,
                              borderRadius: BorderRadius.circular(10),
                            ),
                            child: Text(
                              '${profile.submissionStatus} (${profile.completenessPercent}%)',
                              style: const TextStyle(
                                color: AppColors.checkInBlue,
                                fontWeight: FontWeight.w700,
                                fontSize: 12.5,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      LinearProgressIndicator(
                        value: profile.completenessPercent / 100.0,
                        minHeight: 7,
                        backgroundColor: AppColors.surfaceMuted,
                        color: profile.completenessPercent == 100
                            ? AppColors.todayGreen
                            : AppColors.checkInBlue,
                      ),
                      if (profile.missingFields.isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Text(
                          'Missing: ${profile.missingFields.join(', ')}',
                          style: const TextStyle(fontSize: 12, color: AppColors.checkOutRed),
                        ),
                      ],
                      if (profile.hrComments.isNotEmpty) ...[
                        const SizedBox(height: 12),
                        Text(
                          s.get('hrComments'),
                          style: const TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w700,
                            color: AppColors.textSecondary,
                          ),
                        ),
                        const SizedBox(height: 6),
                        ...profile.hrComments.take(3).map(
                              (hc) => Padding(
                                padding: const EdgeInsets.only(bottom: 6),
                                child: Text(
                                  '• ${hc.authorName} (${hc.decision}): ${hc.comment}',
                                  style: const TextStyle(
                                    fontSize: 13,
                                    color: AppColors.textPrimary,
                                  ),
                                ),
                              ),
                            ),
                      ],
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 14),

              // Dynamic configurable fields
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        s.get('requiredFields'),
                        style: const TextStyle(
                          fontSize: 15.5,
                          fontWeight: FontWeight.w700,
                          color: AppColors.textPrimary,
                        ),
                      ),
                      const SizedBox(height: 14),
                      ...profile.requiredFields.map((spec) {
                        final ctrl = _fieldCtrls[spec.key];
                        if (ctrl == null) return const SizedBox.shrink();
                        final label = c.isRtl ? spec.labelAr : spec.label;
                        return Padding(
                          padding: const EdgeInsets.only(bottom: 12),
                          child: TextField(
                            controller: ctrl,
                            keyboardType: spec.type == 'phone'
                                ? TextInputType.phone
                                : TextInputType.text,
                            decoration: InputDecoration(
                              labelText: spec.requiredField ? '$label *' : label,
                            ),
                          ),
                        );
                      }),
                      const SizedBox(height: 6),
                      Row(
                        children: [
                          Expanded(
                            child: OutlinedButton(
                              onPressed: _saving ? null : () => _saveProfile(submit: false),
                              child: Text(s.get('saveDraft')),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: ElevatedButton(
                              onPressed: _saving ? null : () => _saveProfile(submit: true),
                              child: Text(s.get('submitProfile')),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 14),

              // Configurable required documents
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        s.get('requiredDocuments'),
                        style: const TextStyle(
                          fontSize: 15.5,
                          fontWeight: FontWeight.w700,
                          color: AppColors.textPrimary,
                        ),
                      ),
                      const SizedBox(height: 10),
                      ...profile.requiredDocuments.map((docSpec) {
                        final existing = profile.documents
                            .cast<UploadedDocItem?>()
                            .firstWhere((d) => d?.kind == docSpec.kind, orElse: () => null);
                        final docLabel = c.isRtl ? docSpec.labelAr : docSpec.label;
                        return Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: Container(
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: AppColors.surfaceMuted,
                              borderRadius: BorderRadius.circular(14),
                              border: Border.all(color: AppColors.border),
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        docSpec.requiredDoc ? '$docLabel *' : docLabel,
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w700,
                                          color: AppColors.textPrimary,
                                        ),
                                      ),
                                      const SizedBox(height: 2),
                                      Text(
                                        existing != null
                                            ? existing.fileName
                                            : docSpec.allowedMimeTypes.join(', '),
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(
                                          fontSize: 12,
                                          color: AppColors.textSecondary,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                const SizedBox(width: 8),
                                OutlinedButton(
                                  onPressed: _uploading
                                      ? null
                                      : () => docSpec.kind == 'photo'
                                          ? _uploadPhoto()
                                          : _uploadRequiredDoc(docSpec),
                                  style: OutlinedButton.styleFrom(
                                    minimumSize: const Size(0, 40),
                                    padding: const EdgeInsets.symmetric(horizontal: 12),
                                  ),
                                  child: Text(
                                    docSpec.kind == 'photo'
                                        ? s.get('uploadPhoto')
                                        : s.get('uploadIdDoc'),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        );
                      }),
                    ],
                  ),
                ),
              ),
            ],

            const SizedBox(height: 14),

            // Language & App Lock Settings
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      s.get('languageLabel'),
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                        color: AppColors.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 10),
                    SegmentedButton<String>(
                      segments: [
                        ButtonSegment(value: 'en', label: Text(s.get('english'))),
                        ButtonSegment(value: 'ar', label: Text(s.get('arabic'))),
                      ],
                      selected: {c.language},
                      onSelectionChanged: (sel) {
                        if (sel.isNotEmpty) {
                          c.setLanguage(sel.first);
                        }
                      },
                    ),
                    const SizedBox(height: 16),
                    const Divider(),
                    const SizedBox(height: 8),
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(
                        s.get('enableAppLock'),
                        style: const TextStyle(
                          fontWeight: FontWeight.w600,
                          color: AppColors.textPrimary,
                        ),
                      ),
                      value: c.appLockEnabled,
                      onChanged: _toggleAppLock,
                    ),
                  ],
                ),
              ),
            ),

            const SizedBox(height: 18),

            // Red Logout Button
            ElevatedButton.icon(
              onPressed: _confirmLogout,
              style: ElevatedButton.styleFrom(
                backgroundColor: AppColors.checkOutRed,
                foregroundColor: Colors.white,
              ),
              icon: const Icon(Icons.logout_rounded),
              label: Text(s.get('logoutBtn')),
            ),
          ],
        ),
      ),
    );
  }
}
