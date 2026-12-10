import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../services/mobile_api_client.dart';
import '../state/app_controller.dart';
import '../theme/app_theme.dart';

class UpdateRequiredScreen extends StatelessWidget {
  final AppController controller;

  const UpdateRequiredScreen({super.key, required this.controller});

  @override
  Widget build(BuildContext context) {
    final s = controller.strings;
    final cfg = controller.verifiedConfig;
    final minVersion = cfg?.minimumAppVersion ?? '1.0.0';
    final downloadUrl = controller.api.resolveUrl(
      cfg?.downloadUrl ?? '/api/v1/mobile/download',
    );

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Card(
              child: Padding(
                padding: const EdgeInsets.all(22),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: Container(
                        width: 64,
                        height: 64,
                        decoration: BoxDecoration(
                          color: AppColors.warningAmberSoft,
                          borderRadius: BorderRadius.circular(18),
                          border: Border.all(
                            color: AppColors.warningAmber.withOpacity(0.4),
                          ),
                        ),
                        child: const Icon(
                          Icons.system_update_rounded,
                          size: 34,
                          color: AppColors.warningAmber,
                        ),
                      ),
                    ),
                    const SizedBox(height: 16),
                    Text(
                      s.get('updateRequiredTitle'),
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 21,
                        fontWeight: FontWeight.w700,
                        color: AppColors.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 10),
                    Text(
                      s.get('updateRequiredBody'),
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 14,
                        color: AppColors.textSecondary,
                        height: 1.45,
                      ),
                    ),
                    const SizedBox(height: 16),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppColors.surfaceMuted,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Current: v${MobileApiClient.appVersion}  •  Required: v$minVersion+',
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w700,
                              color: AppColors.textPrimary,
                            ),
                          ),
                          const SizedBox(height: 6),
                          Text(
                            '${s.get('downloadUpdateUrlLabel')}:',
                            style: const TextStyle(
                              fontSize: 12,
                              color: AppColors.textMuted,
                            ),
                          ),
                          const SizedBox(height: 2),
                          SelectableText(
                            downloadUrl,
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                              color: AppColors.checkInBlue,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 16),
                    ElevatedButton.icon(
                      onPressed: () async {
                        await Clipboard.setData(ClipboardData(text: downloadUrl));
                        if (!context.mounted) return;
                        ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(content: Text(downloadUrl)),
                        );
                      },
                      icon: const Icon(Icons.copy_rounded, size: 18),
                      label: Text(s.get('copyDownloadLinkBtn')),
                    ),
                    const SizedBox(height: 10),
                    OutlinedButton.icon(
                      onPressed: () => controller.bootstrap(),
                      icon: const Icon(Icons.refresh_rounded, size: 18),
                      label: Text(s.get('retryVersionBtn')),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
