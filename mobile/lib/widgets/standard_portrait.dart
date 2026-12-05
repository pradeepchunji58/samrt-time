import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../models/mobile_models.dart';
import '../state/app_controller.dart';
import '../theme/app_theme.dart';

/// Standard 4:5 portrait frame with pure white (#FFFFFF) backdrop and
/// consistent fallback placeholder when photoStatus == 'needs_review'.
class StandardPortraitWidget extends StatelessWidget {
  final AppController controller;
  final String? photoPath;
  final String photoStatus;
  final String displayName;
  final double width;
  final VoidCallback? onTap;

  const StandardPortraitWidget({
    super.key,
    required this.controller,
    required this.photoPath,
    required this.photoStatus,
    required this.displayName,
    this.width = 48,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final double height = width * 1.25; // Exact 4:5 ratio (600x750)
    final bool needsReview = photoStatus == 'needs_review';
    final resolvedUrl = controller.api.resolveUrl(photoPath);
    final initial =
        displayName.trim().isNotEmpty ? displayName.trim()[0].toUpperCase() : 'E';

    Widget fallbackWidget() {
      return Container(
        color: AppColors.surfaceMuted,
        child: Center(
          child: needsReview
              ? const Icon(
                  Icons.person_outline_rounded,
                  color: AppColors.warningAmber,
                  size: 24,
                )
              : Text(
                  initial,
                  style: TextStyle(
                    fontSize: width * 0.36,
                    fontWeight: FontWeight.w700,
                    color: AppColors.checkInBlue,
                  ),
                ),
        ),
      );
    }

    final inner = Container(
      width: width,
      height: height,
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(
          color: needsReview ? AppColors.warningAmber : AppColors.border,
          width: 1,
        ),
      ),
      clipBehavior: Clip.antiAlias,
      child: (!needsReview && resolvedUrl.isNotEmpty)
          ? Image.network(
              resolvedUrl,
              headers: controller.api.authHeaders(),
              fit: BoxFit.cover,
              errorBuilder: (_, __, ___) => fallbackWidget(),
            )
          : fallbackWidget(),
    );

    if (onTap == null) return inner;
    return GestureDetector(onTap: onTap, child: inner);
  }
}

class FaceGuidePainter extends CustomPainter {
  final double chinCropRatio;

  const FaceGuidePainter({required this.chinCropRatio});

  @override
  void paint(Canvas canvas, Size size) {
    final guidePaint = Paint()
      ..color = AppColors.checkInBlue.withOpacity(0.75)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6;

    // Head oval centered horizontally, positioned near top of frame
    final headRect = Rect.fromCenter(
      center: Offset(size.width * 0.5, size.height * 0.36),
      width: size.width * 0.44,
      height: size.height * 0.42,
    );
    canvas.drawOval(headRect, guidePaint);

    // Shoulder / upper-chest guide line below chin
    final double chinY = headRect.bottom;
    final double targetChestY =
        (chinY + headRect.height * chinCropRatio * 0.48).clamp(chinY + 12, size.height - 6);
    final shoulderPaint = Paint()
      ..color = AppColors.todayGreen.withOpacity(0.85)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.4;
    canvas.drawLine(
      Offset(size.width * 0.14, targetChestY),
      Offset(size.width * 0.86, targetChestY),
      shoulderPaint,
    );
  }

  @override
  bool shouldRepaint(covariant FaceGuidePainter oldDelegate) =>
      oldDelegate.chinCropRatio != chinCropRatio;
}

Future<bool> showStandardPortraitDialog({
  required BuildContext context,
  required AppController controller,
  double chinCropRatio = 0.70,
  String? consentLine,
}) async {
  final updated = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => _StandardPortraitDialog(
      controller: controller,
      chinCropRatio: chinCropRatio,
      consentLine: consentLine,
    ),
  );
  return updated == true;
}

class _StandardPortraitDialog extends StatefulWidget {
  final AppController controller;
  final double chinCropRatio;
  final String? consentLine;

  const _StandardPortraitDialog({
    required this.controller,
    required this.chinCropRatio,
    this.consentLine,
  });

  @override
  State<_StandardPortraitDialog> createState() => _StandardPortraitDialogState();
}

class _StandardPortraitDialogState extends State<_StandardPortraitDialog> {
  static const int _maxBytes = 2 * 1024 * 1024;
  Uint8List? _selectedBytes;
  String _selectedName = 'portrait.jpg';
  String _selectedMime = 'image/jpeg';

  double _zoom = 1.0;
  double _offsetX = 0.0;
  double _offsetY = 0.0;
  double _rotationDeg = 0.0;
  double _brightness = 1.0;
  bool _consentAccepted = true;

  bool _busy = false;
  String? _error;
  String? _infoMessage;
  PhotoPipelineResult? _previewResult;

  Future<void> _pickImage(ImageSource source) async {
    setState(() {
      _error = null;
      _infoMessage = null;
    });
    final picker = ImagePicker();
    final picked = await picker.pickImage(
      source: source,
      maxWidth: 1600,
      imageQuality: 90,
      preferredCameraDevice: CameraDevice.front,
    );
    if (picked == null) return;
    final bytes = await picked.readAsBytes();
    if (bytes.length > _maxBytes) {
      if (!mounted) return;
      setState(() {
        _error = 'Selected photo exceeds the 2 MB maximum file size.';
      });
      return;
    }
    final lower = picked.name.toLowerCase();
    final mime = lower.endsWith('.png')
        ? 'image/png'
        : lower.endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';

    if (!mounted) return;
    setState(() {
      _selectedBytes = bytes;
      _selectedName = picked.name;
      _selectedMime = mime;
      _previewResult = null;
    });
  }

  PhotoAdjustmentsInput _currentAdjustments() => PhotoAdjustmentsInput(
        zoom: _zoom,
        offsetX: _offsetX,
        offsetY: _offsetY,
        rotationDeg: _rotationDeg,
        brightness: _brightness,
      );

  Future<void> _runPipeline({required bool previewOnly, bool reuseOriginal = false}) async {
    final s = widget.controller.strings;
    if (!_consentAccepted) {
      setState(() => _error = s.get('acceptConsentPrompt'));
      return;
    }
    if (!reuseOriginal && _selectedBytes == null) {
      setState(() => _error = 'Please capture or select a portrait photo first.');
      return;
    }

    setState(() {
      _busy = true;
      _error = null;
      _infoMessage = null;
    });
    try {
      final result = reuseOriginal
          ? await widget.controller.api.reprocessStandardPhoto(
              adjustments: _currentAdjustments(),
              previewOnly: previewOnly,
              consentAccepted: true,
            )
          : await widget.controller.api.submitStandardPhoto(
              fileName: _selectedName,
              mimeType: _selectedMime,
              bytes: _selectedBytes!,
              adjustments: _currentAdjustments(),
              previewOnly: previewOnly,
              consentAccepted: true,
            );
      if (!mounted) return;
      setState(() {
        _previewResult = result;
        _infoMessage = result.message;
      });
      if (!previewOnly && result.status != 'rejected') {
        await widget.controller.refreshDashboardAndUnread();
        await widget.controller.loadProfile();
        if (!mounted) return;
        Navigator.of(context).pop(true);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Uint8List? _decodeDataUrl(String? dataUrl) {
    if (dataUrl == null || !dataUrl.contains(',')) return null;
    try {
      return base64Decode(dataUrl.split(',').last);
    } catch (_) {
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.controller.strings;
    final beforeBytes = _decodeDataUrl(_previewResult?.beforePreviewDataUrl) ?? _selectedBytes;
    final afterBytes = _decodeDataUrl(_previewResult?.afterPreviewDataUrl);
    final effectiveConsent =
        (widget.consentLine != null && widget.consentLine!.trim().isNotEmpty)
            ? widget.consentLine!
            : s.get('photoConsentDefault');

    return AlertDialog(
      title: Text(s.get('photoPipelineTitle')),
      content: SizedBox(
        width: 360,
        child: SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              // Capture / Gallery Buttons
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: _busy ? null : () => _pickImage(ImageSource.camera),
                      icon: const Icon(Icons.camera_alt_outlined, size: 18),
                      label: Text(s.get('retakeCamera'), maxLines: 1, overflow: TextOverflow.ellipsis),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: _busy ? null : () => _pickImage(ImageSource.gallery),
                      icon: const Icon(Icons.photo_library_outlined, size: 18),
                      label: Text(s.get('chooseGallery'), maxLines: 1, overflow: TextOverflow.ellipsis),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),

              // Live interactive framing frame with Face-Guide Overlay (4:5)
              Center(
                child: Column(
                  children: [
                    Container(
                      width: 160,
                      height: 200,
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.borderStrong),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          if (_selectedBytes != null)
                            Transform.translate(
                              offset: Offset(_offsetX * 120, _offsetY * 150),
                              child: Transform.rotate(
                                angle: _rotationDeg * math.pi / 180,
                                child: Transform.scale(
                                  scale: _zoom,
                                  child: ColorFiltered(
                                    colorFilter: ColorFilter.matrix([
                                      _brightness, 0, 0, 0, 0,
                                      0, _brightness, 0, 0, 0,
                                      0, 0, _brightness, 0, 0,
                                      0, 0, 0, 1, 0,
                                    ]),
                                    child: Image.memory(_selectedBytes!, fit: BoxFit.cover),
                                  ),
                                ),
                              ),
                            )
                          else
                            const Center(
                              child: Icon(
                                Icons.person_pin_outlined,
                                size: 54,
                                color: AppColors.textMuted,
                              ),
                            ),
                          CustomPaint(
                            painter: FaceGuidePainter(chinCropRatio: widget.chinCropRatio),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      s.get('faceGuideHint'),
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 11.5, color: AppColors.textSecondary),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 10),

              // Adjustment Sliders (Zoom, Move X, Move Y, Rotate, Brightness)
              _SliderRow(
                label: '${s.get('zoomLabel')}: ${_zoom.toStringAsFixed(2)}x',
                value: _zoom,
                min: 0.75,
                max: 2.0,
                onChanged: (v) => setState(() => _zoom = v),
              ),
              _SliderRow(
                label: '${s.get('moveXLabel')}: ${(_offsetX * 100).round()}%',
                value: _offsetX,
                min: -0.25,
                max: 0.25,
                onChanged: (v) => setState(() => _offsetX = v),
              ),
              _SliderRow(
                label: '${s.get('moveYLabel')}: ${(_offsetY * 100).round()}%',
                value: _offsetY,
                min: -0.25,
                max: 0.25,
                onChanged: (v) => setState(() => _offsetY = v),
              ),
              _SliderRow(
                label: '${s.get('rotateLabel')}: ${_rotationDeg.round()}°',
                value: _rotationDeg,
                min: -20,
                max: 20,
                onChanged: (v) => setState(() => _rotationDeg = v),
              ),
              _SliderRow(
                label: '${s.get('brightnessLabel')}: ${_brightness.toStringAsFixed(2)}x',
                value: _brightness,
                min: 0.65,
                max: 1.45,
                onChanged: (v) => setState(() => _brightness = v),
              ),

              if (_previewResult != null) ...[
                const SizedBox(height: 8),
                Row(
                  children: [
                    if (beforeBytes != null)
                      Expanded(
                        child: Column(
                          children: [
                            Text(s.get('beforeLabel'),
                                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                            const SizedBox(height: 4),
                            AspectRatio(
                              aspectRatio: 0.8,
                              child: Container(
                                decoration: BoxDecoration(
                                  borderRadius: BorderRadius.circular(8),
                                  border: Border.all(color: AppColors.border),
                                ),
                                clipBehavior: Clip.antiAlias,
                                child: Image.memory(beforeBytes, fit: BoxFit.cover),
                              ),
                            ),
                          ],
                        ),
                      ),
                    if (beforeBytes != null && afterBytes != null) const SizedBox(width: 8),
                    if (afterBytes != null)
                      Expanded(
                        child: Column(
                          children: [
                            Text(s.get('afterLabel'),
                                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                            const SizedBox(height: 4),
                            AspectRatio(
                              aspectRatio: 0.8,
                              child: Container(
                                decoration: BoxDecoration(
                                  color: Colors.white,
                                  borderRadius: BorderRadius.circular(8),
                                  border: Border.all(color: AppColors.todayGreen),
                                ),
                                clipBehavior: Clip.antiAlias,
                                child: Image.memory(afterBytes, fit: BoxFit.cover),
                              ),
                            ),
                          ],
                        ),
                      ),
                  ],
                ),
                if (_previewResult!.checks.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  ..._previewResult!.checks.map(
                    (chk) => Padding(
                      padding: const EdgeInsets.only(bottom: 3),
                      child: Row(
                        children: [
                          Icon(
                            chk.passed ? Icons.check_circle_outline : Icons.error_outline,
                            size: 16,
                            color: chk.passed ? AppColors.todayGreen : AppColors.checkOutRed,
                          ),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              chk.message,
                              style: TextStyle(
                                fontSize: 12,
                                color: chk.passed
                                    ? AppColors.textSecondary
                                    : AppColors.checkOutRed,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              ],

              const SizedBox(height: 8),
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: AppColors.surfaceMuted,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: AppColors.border),
                ),
                child: Text(
                  effectiveConsent,
                  style: const TextStyle(fontSize: 12, color: AppColors.textSecondary),
                ),
              ),
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                value: _consentAccepted,
                onChanged: (v) => setState(() => _consentAccepted = v == true),
                title: Text(
                  s.get('acceptConsentPrompt'),
                  style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600),
                ),
              ),

              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(
                    _error!,
                    style: const TextStyle(
                      color: AppColors.checkOutRed,
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              if (_infoMessage != null)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(
                    _infoMessage!,
                    style: const TextStyle(
                      color: AppColors.todayGreen,
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: _busy ? null : () => Navigator.of(context).pop(false),
          child: Text(s.get('cancel')),
        ),
        if (_selectedBytes == null)
          TextButton(
            onPressed:
                _busy ? null : () => _runPipeline(previewOnly: false, reuseOriginal: true),
            child: Text(s.get('reprocessSavedPhoto')),
          ),
        OutlinedButton(
          onPressed:
              (_busy || _selectedBytes == null) ? null : () => _runPipeline(previewOnly: true),
          child: Text(s.get('previewBeforeAfter')),
        ),
        ElevatedButton(
          onPressed:
              (_busy || _selectedBytes == null) ? null : () => _runPipeline(previewOnly: false),
          child: Text(s.get('submitStandardPhoto')),
        ),
      ],
    );
  }
}

class _SliderRow extends StatelessWidget {
  final String label;
  final double value;
  final double min;
  final double max;
  final ValueChanged<double> onChanged;

  const _SliderRow({
    required this.label,
    required this.value,
    required this.min,
    required this.max,
    required this.onChanged,
  });

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: const TextStyle(fontSize: 12, color: AppColors.textSecondary)),
        Slider(
          value: value.clamp(min, max),
          min: min,
          max: max,
          onChanged: onChanged,
        ),
      ],
    );
  }
}
