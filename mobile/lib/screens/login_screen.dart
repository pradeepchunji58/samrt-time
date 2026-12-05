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
    _companyCodeCtrl.dispose();
    _employeeIdCtrl.dispose();
    _passwordCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final empId = _employeeIdCtrl.text.trim();
    final pwd = _passwordCtrl.text;
    if (empId.isEmpty || pwd.isEmpty) {
      setState(() => _error = 'Enter your Employee ID and password.');
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      await widget.controller.login(
        companyCodeOverride: _companyCodeCtrl.text.trim(),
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
        : (widget.controller.serverBaseUrl ?? s.get('appTitle'));

    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  TextButton.icon(
                    onPressed: widget.controller.resetServerConfiguration,
                    icon: const Icon(Icons.swap_horiz_rounded, size: 18),
                    label: Text(s.get('changeServerBtn')),
                  ),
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
              const SizedBox(height: 22),
              Text(
                companyTitle,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  color: AppColors.checkInBlue,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                s.get('loginTitle'),
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 25,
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
