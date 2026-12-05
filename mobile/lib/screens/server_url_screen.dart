import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../models/mobile_models.dart';
import '../services/mobile_api_client.dart';
import '../state/app_controller.dart';
import '../theme/app_theme.dart';

class ServerUrlScreen extends StatefulWidget {
  final AppController controller;

  const ServerUrlScreen({super.key, required this.controller});

  @override
  State<ServerUrlScreen> createState() => _ServerUrlScreenState();
}

class _ServerUrlScreenState extends State<ServerUrlScreen> {
  final TextEditingController _urlCtrl = TextEditingController();
  bool _verifying = false;
  String? _error;
  ServerConfig? _verified;

  @override
  void initState() {
    super.initState();
    if (widget.controller.serverBaseUrl != null &&
        widget.controller.serverBaseUrl!.isNotEmpty) {
      _urlCtrl.text = widget.controller.serverBaseUrl!;
    }
  }

  @override
  void dispose() {
    _urlCtrl.dispose();
    super.dispose();
  }

  Future<void> _verify([String? overrideInput]) async {
    final input = (overrideInput ?? _urlCtrl.text).trim();
    if (input.isEmpty) {
      setState(() => _error = 'Enter your company server URL or scan the QR code.');
      return;
    }
    setState(() {
      _verifying = true;
      _error = null;
      _verified = null;
    });
    try {
      final cfg = await widget.controller.verifyAndSaveServerUrl(input);
      if (!mounted) return;
      setState(() {
        _verified = cfg;
        _urlCtrl.text = widget.controller.serverBaseUrl ?? input;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString());
    } finally {
      if (mounted) {
        setState(() => _verifying = false);
      }
    }
  }

  Future<void> _openQrScanner() async {
    final s = widget.controller.strings;
    final scanned = await Navigator.of(context).push<String>(
      MaterialPageRoute(
        builder: (ctx) => _QrScannerPage(
          title: s.get('qrScannerTitle'),
          hint: s.get('qrScannerHint'),
        ),
      ),
    );
    if (scanned != null && scanned.isNotEmpty) {
      _urlCtrl.text = scanned;
      await _verify(scanned);
    }
  }

  bool _isBelowMinimumVersion(String minVersion) {
    int parsePart(List<String> parts, int idx) =>
        idx < parts.length ? int.tryParse(parts[idx]) ?? 0 : 0;
    final cur = MobileApiClient.appVersion.split('.');
    final minP = minVersion.split('.');
    for (int i = 0; i < 3; i++) {
      final c = parsePart(cur, i);
      final m = parsePart(minP, i);
      if (c < m) return true;
      if (c > m) return false;
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.controller.strings;
    final currentLang = widget.controller.language;

    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Language selector on the first screen
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  SegmentedButton<String>(
                    segments: [
                      ButtonSegment(value: 'en', label: Text(s.get('english'))),
                      ButtonSegment(value: 'ar', label: Text(s.get('arabic'))),
                    ],
                    selected: {currentLang},
                    onSelectionChanged: (sel) {
                      if (sel.isNotEmpty) {
                        widget.controller.setLanguage(sel.first);
                      }
                    },
                  ),
                ],
              ),
              const SizedBox(height: 28),
              Center(
                child: Container(
                  width: 68,
                  height: 68,
                  decoration: BoxDecoration(
                    color: AppColors.checkInBlueSoft,
                    borderRadius: BorderRadius.circular(20),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: const Icon(
                    Icons.business_rounded,
                    size: 34,
                    color: AppColors.checkInBlue,
                  ),
                ),
              ),
              const SizedBox(height: 18),
              Text(
                s.get('connectServerTitle'),
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 24,
                  fontWeight: FontWeight.w700,
                  color: AppColors.textPrimary,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                s.get('connectServerSubtitle'),
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 15,
                  color: AppColors.textSecondary,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: 24),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(18),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      TextField(
                        controller: _urlCtrl,
                        keyboardType: TextInputType.url,
                        autocorrect: false,
                        decoration: InputDecoration(
                          labelText: s.get('serverUrlLabel'),
                          hintText: s.get('serverUrlHint'),
                          prefixIcon: const Icon(Icons.link_rounded),
                        ),
                      ),
                      const SizedBox(height: 14),
                      ElevatedButton(
                        onPressed: _verifying ? null : () => _verify(),
                        child: _verifying
                            ? const SizedBox(
                                width: 20,
                                height: 20,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : Text(s.get('verifyServerBtn')),
                      ),
                      const SizedBox(height: 10),
                      OutlinedButton.icon(
                        onPressed: _verifying ? null : _openQrScanner,
                        icon: const Icon(Icons.qr_code_scanner_rounded),
                        label: Text(s.get('scanQrBtn')),
                      ),
                    ],
                  ),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: 14),
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: AppColors.checkOutRedSoft,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: AppColors.checkOutRed.withOpacity(0.35)),
                  ),
                  child: Text(
                    _error!,
                    style: const TextStyle(
                      color: AppColors.checkOutRed,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ],
              if (_verified != null) ...[
                const SizedBox(height: 16),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(18),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Row(
                          children: [
                            _CompanyLogoBox(
                              logoUrl: widget.controller.api.resolveUrl(_verified!.logoUrl),
                              fallbackName: _verified!.companyName,
                            ),
                            const SizedBox(width: 14),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    s.get('verifiedCompany'),
                                    style: const TextStyle(
                                      color: AppColors.todayGreen,
                                      fontSize: 12,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    widget.controller.isRtl
                                        ? _verified!.companyNameAr
                                        : _verified!.companyName,
                                    style: const TextStyle(
                                      fontSize: 18,
                                      fontWeight: FontWeight.w700,
                                      color: AppColors.textPrimary,
                                    ),
                                  ),
                                  if (_verified!.companyCode != null)
                                    Text(
                                      _verified!.companyCode!,
                                      style: const TextStyle(
                                        fontSize: 13,
                                        color: AppColors.textSecondary,
                                      ),
                                    ),
                                ],
                              ),
                            ),
                          ],
                        ),
                        if (_isBelowMinimumVersion(_verified!.minimumAppVersion)) ...[
                          const SizedBox(height: 12),
                          Container(
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(
                              color: AppColors.warningAmberSoft,
                              borderRadius: BorderRadius.circular(10),
                            ),
                            child: Text(
                              '${s.get('minVersionWarning')} ${_verified!.minimumAppVersion}',
                              style: const TextStyle(
                                color: AppColors.warningAmber,
                                fontWeight: FontWeight.w600,
                                fontSize: 13,
                              ),
                            ),
                          ),
                        ],
                        const SizedBox(height: 16),
                        ElevatedButton(
                          onPressed: widget.controller.proceedToLogin,
                          child: Text(s.get('continueToLogin')),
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

class _CompanyLogoBox extends StatelessWidget {
  final String logoUrl;
  final String fallbackName;

  const _CompanyLogoBox({required this.logoUrl, required this.fallbackName});

  @override
  Widget build(BuildContext context) {
    final initial = fallbackName.trim().isNotEmpty ? fallbackName.trim()[0].toUpperCase() : 'C';
    return Container(
      width: 52,
      height: 52,
      decoration: BoxDecoration(
        color: AppColors.surfaceMuted,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppColors.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: logoUrl.isNotEmpty
          ? Image.network(
              logoUrl,
              fit: BoxFit.cover,
              errorBuilder: (_, __, ___) => Center(
                child: Text(
                  initial,
                  style: const TextStyle(
                    fontSize: 20,
                    fontWeight: FontWeight.w700,
                    color: AppColors.checkInBlue,
                  ),
                ),
              ),
            )
          : Center(
              child: Text(
                initial,
                style: const TextStyle(
                  fontSize: 20,
                  fontWeight: FontWeight.w700,
                  color: AppColors.checkInBlue,
                ),
              ),
            ),
    );
  }
}

class _QrScannerPage extends StatefulWidget {
  final String title;
  final String hint;

  const _QrScannerPage({required this.title, required this.hint});

  @override
  State<_QrScannerPage> createState() => _QrScannerPageState();
}

class _QrScannerPageState extends State<_QrScannerPage> {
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
