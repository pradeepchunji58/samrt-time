import 'dart:async';

import 'package:flutter/material.dart';

import '../state/app_controller.dart';
import '../theme/app_theme.dart';

class LoginScreen extends StatefulWidget {
  final AppController controller;

  const LoginScreen({super.key, required this.controller});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  late final TextEditingController _companyCodeCtrl;
  final TextEditingController _employeeIdCtrl = TextEditingController();
  final TextEditingController _passwordCtrl = TextEditingController();

  Timer? _companyDebounce;
  bool _obscurePassword = true;
  bool _submitting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _companyCodeCtrl = TextEditingController(text: widget.controller.companyCode ?? '');
  }

  @override
  void dispose() {
    _companyDebounce?.cancel();
    _companyCodeCtrl.dispose();
    _employeeIdCtrl.dispose();
    _passwordCtrl.dispose();
    super.dispose();
  }

  void _onCompanyCodeChanged(String value) {
    _companyDebounce?.cancel();
    final trimmed = value.trim();
    if (trimmed.isEmpty) return;
    _companyDebounce = Timer(const Duration(milliseconds: 350), () {
      if (mounted) {
        widget.controller.previewCompanyByCode(trimmed);
      }
    });
  }

  Future<void> _submit() async {
    final code = _companyCodeCtrl.text.trim();
    final empId = _employeeIdCtrl.text.trim();
    final pwd = _passwordCtrl.text;
    if (empId.isEmpty || pwd.isEmpty) {
      setState(() => _error = 'Enter your Company code, Username (or Employee ID), and Password.');
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      if (code.isNotEmpty) {
        await widget.controller.previewCompanyByCode(code);
        if (widget.controller.stage == AppRouteStage.updateRequired) {
          return;
        }
      }
      await widget.controller.login(
        companyCodeOverride: code,
        employeeId: empId,
        password: pwd,
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString());
    } finally {
      if (mounted) {
        setState(() => _submitting = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.controller.strings;
    final cfg = widget.controller.verifiedConfig;
    final companyTitle = cfg != null
        ? (widget.controller.isRtl ? cfg.companyNameAr : cfg.companyName)
        : s.get('appTitle');
    final logoUrl = widget.controller.api.resolveUrl(cfg?.logoUrl);

    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  SegmentedButton<String>(
                    segments: [
                      ButtonSegment(value: 'en', label: Text(s.get('english'))),
                      ButtonSegment(value: 'ar', label: Text(s.get('arabic'))),
                    ],
                    selected: {widget.controller.language},
                    onSelectionChanged: (sel) {
                      if (sel.isNotEmpty) {
                        widget.controller.setLanguage(sel.first);
                      }
                    },
                  ),
                ],
              ),
              const SizedBox(height: 18),
              Center(
                child: _LoginCompanyLogo(
                  logoUrl: logoUrl,
                  companyName: companyTitle,
                ),
              ),
              const SizedBox(height: 12),
              Text(
                companyTitle,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.w700,
                  color: AppColors.checkInBlue,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                s.get('loginTitle'),
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 24,
                  fontWeight: FontWeight.w700,
                  color: AppColors.textPrimary,
                ),
              ),
              if (widget.controller.sessionNotice != null) ...[
                const SizedBox(height: 14),
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: AppColors.warningAmberSoft,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: AppColors.warningAmber.withOpacity(0.35)),
                  ),
                  child: Text(
                    widget.controller.sessionNotice!,
                    style: const TextStyle(
                      color: AppColors.warningAmber,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 20),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(18),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      TextField(
                        controller: _companyCodeCtrl,
                        textCapitalization: TextCapitalization.characters,
                        autocorrect: false,
                        textInputAction: TextInputAction.next,
                        onChanged: _onCompanyCodeChanged,
                        onEditingComplete: () {
                          final code = _companyCodeCtrl.text.trim();
                          if (code.isNotEmpty) {
                            widget.controller.previewCompanyByCode(code);
                          }
                          FocusScope.of(context).nextFocus();
                        },
                        decoration: InputDecoration(
                          labelText: s.get('companyCodeLabel'),
                          prefixIcon: const Icon(Icons.apartment_rounded),
                        ),
                      ),
                      const SizedBox(height: 14),
                      TextField(
                        controller: _employeeIdCtrl,
                        autocorrect: false,
                        textInputAction: TextInputAction.next,
                        decoration: InputDecoration(
                          labelText: s.get('employeeIdLabel'),
                          prefixIcon: const Icon(Icons.badge_outlined),
                        ),
                      ),
                      const SizedBox(height: 14),
                      TextField(
                        controller: _passwordCtrl,
                        obscureText: _obscurePassword,
                        onSubmitted: (_) => _submit(),
                        decoration: InputDecoration(
                          labelText: s.get('passwordLabel'),
                          prefixIcon: const Icon(Icons.lock_outline_rounded),
                          suffixIcon: IconButton(
                            onPressed: () =>
                                setState(() => _obscurePassword = !_obscurePassword),
                            icon: Icon(
                              _obscurePassword
                                  ? Icons.visibility_outlined
                                  : Icons.visibility_off_outlined,
                            ),
                          ),
                        ),
                      ),
                      if (_error != null) ...[
                        const SizedBox(height: 14),
                        Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: AppColors.checkOutRedSoft,
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: Text(
                            _error!,
                            style: const TextStyle(
                              color: AppColors.checkOutRed,
                              fontWeight: FontWeight.w600,
                              fontSize: 13.5,
                            ),
                          ),
                        ),
                      ],
                      const SizedBox(height: 18),
                      ElevatedButton(
                        onPressed: _submitting ? null : _submit,
                        child: _submitting
                            ? const SizedBox(
                                width: 20,
                                height: 20,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : Text(s.get('signInBtn')),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _LoginCompanyLogo extends StatelessWidget {
  final String logoUrl;
  final String companyName;

  const _LoginCompanyLogo({
    required this.logoUrl,
    required this.companyName,
  });

  @override
  Widget build(BuildContext context) {
    final initial = companyName.trim().isNotEmpty
        ? companyName.trim()[0].toUpperCase()
        : 'S';
    return Container(
      width: 64,
      height: 64,
      decoration: BoxDecoration(
        color: AppColors.checkInBlueSoft,
        borderRadius: BorderRadius.circular(18),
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
                    fontSize: 24,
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
                  fontSize: 24,
                  fontWeight: FontWeight.w700,
                  color: AppColors.checkInBlue,
                ),
              ),
            ),
    );
  }
}
