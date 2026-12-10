import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'screens/app_lock_screen.dart';
import 'screens/force_password_screen.dart';
import 'screens/login_screen.dart';
import 'screens/main_shell.dart';
import 'screens/server_url_screen.dart';
import 'screens/update_required_screen.dart';
import 'state/app_controller.dart';
import 'theme/app_theme.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const SmartAttendanceMobileApp());
}

class SmartAttendanceMobileApp extends StatefulWidget {
  final AppController? controllerOverride;

  const SmartAttendanceMobileApp({super.key, this.controllerOverride});

  @override
  State<SmartAttendanceMobileApp> createState() => _SmartAttendanceMobileAppState();
}

class _SmartAttendanceMobileAppState extends State<SmartAttendanceMobileApp> {
  late final AppController _controller;

  @override
  void initState() {
    super.initState();
    _controller = widget.controllerOverride ?? AppController();
    if (widget.controllerOverride == null) {
      _controller.bootstrap();
    }
  }

  @override
  void dispose() {
    if (widget.controllerOverride == null) {
      _controller.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _controller,
      builder: (context, _) {
        final isAr = _controller.language == 'ar';
        return MaterialApp(
          debugShowCheckedModeBanner: false,
          title: _controller.strings.get('appTitle'),
          theme: AppTheme.buildLightTheme(),
          themeMode: ThemeMode.light,
          locale: Locale(isAr ? 'ar' : 'en'),
          supportedLocales: const [Locale('en'), Locale('ar')],
          localizationsDelegates: const [
            GlobalMaterialLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
            GlobalCupertinoLocalizations.delegate,
          ],
          home: _buildStageScreen(),
        );
      },
    );
  }

  Widget _buildStageScreen() {
    switch (_controller.stage) {
      case AppRouteStage.booting:
        return const Scaffold(
          body: Center(child: CircularProgressIndicator()),
        );
      case AppRouteStage.serverUrl:
        return ServerUrlScreen(controller: _controller);
      case AppRouteStage.login:
        return LoginScreen(controller: _controller);
      case AppRouteStage.updateRequired:
        return UpdateRequiredScreen(controller: _controller);
      case AppRouteStage.forcePasswordChange:
        return ForcePasswordScreen(controller: _controller);
      case AppRouteStage.appLock:
        return AppLockScreen(controller: _controller);
      case AppRouteStage.home:
        return MainShell(controller: _controller);
    }
  }
}
