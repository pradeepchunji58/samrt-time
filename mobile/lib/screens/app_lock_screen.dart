import 'package:flutter/material.dart';
import 'package:local_auth/local_auth.dart';

import '../state/app_controller.dart';
import '../theme/app_theme.dart';

class AppLockScreen extends StatefulWidget {
  final AppController controller;

  const AppLockScreen({super.key, required this.controller});

  @override
  State<AppLockScreen> createState() => _AppLockScreenState();
}

class _AppLockScreenState extends State<AppLockScreen> {
  final LocalAuthentication _localAuth = LocalAuthentication();
  final TextEditingController _pinCtrl = TextEditingController();
  String? _error;
  bool _biometricAvailable = false;

  @override
  void initState() {
    super.initState();
    _checkBiometric();
  }

  @override
  void dispose() {
    _pinCtrl.dispose();
    super.dispose();
  }

  Future<void> _checkBiometric() async {
    try {
      final supported = await _localAuth.canCheckBiometrics ||
          await _localAuth.isDeviceSupported();
      if (mounted) {
        setState(() => _biometricAvailable = supported);
      }
      if (supported) {
        await _unlockBiometric();
      }
    } catch (_) {
      // PIN unlock stays available even if biometrics are unavailable.
    }
  }

  Future<void> _unlockBiometric() async {
    try {
      final ok = await _localAuth.authenticate(
        localizedReason: widget.controller.strings.get('unlockApp'),
        options: const AuthenticationOptions(biometricOnly: true, stickyAuth: true),
      );
      if (ok && mounted) {
        widget.controller.unlockFromAppLock();
      }
    } catch (_) {
      // User canceled or biometric unavailable; allow PIN entry.
    }
  }

  Future<void> _verifyPin() async {
    final ok = await widget.controller.storage.verifyPin(_pinCtrl.text.trim());
    if (!mounted) return;
    if (ok) {
      widget.controller.unlockFromAppLock();
    } else {
      setState(() => _error = 'Incorrect PIN');
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.controller.strings;
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Icon(
                Icons.lock_person_outlined,
                size: 52,
                color: AppColors.checkInBlue,
              ),
              const SizedBox(height: 14),
              Text(
                s.get('unlockApp'),
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 22,
                  fontWeight: FontWeight.w700,
                  color: AppColors.textPrimary,
                ),
              ),
              const SizedBox(height: 20),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(18),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      TextField(
                        controller: _pinCtrl,
                        keyboardType: TextInputType.number,
                        obscureText: true,
                        maxLength: 6,
                        onSubmitted: (_) => _verifyPin(),
                        decoration: InputDecoration(
                          labelText: s.get('enterPin'),
                          counterText: '',
                        ),
                      ),
                      if (_error != null) ...[
                        const SizedBox(height: 10),
                        Text(
                          _error!,
                          style: const TextStyle(
                            color: AppColors.checkOutRed,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                      const SizedBox(height: 14),
                      ElevatedButton(
                        onPressed: _verifyPin,
                        child: Text(s.get('unlockApp')),
                      ),
                      if (_biometricAvailable) ...[
                        const SizedBox(height: 10),
                        OutlinedButton.icon(
                          onPressed: _unlockBiometric,
                          icon: const Icon(Icons.fingerprint_rounded),
                          label: Text(s.get('useBiometric')),
                        ),
                      ],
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
