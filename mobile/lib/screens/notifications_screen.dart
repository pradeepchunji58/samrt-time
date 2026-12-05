import 'package:flutter/material.dart';

import '../state/app_controller.dart';
import '../theme/app_theme.dart';

class NotificationsScreen extends StatefulWidget {
  final AppController controller;

  const NotificationsScreen({super.key, required this.controller});

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  @override
  void initState() {
    super.initState();
    widget.controller.loadNotifications();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final s = widget.controller.strings;
        final isAr = widget.controller.isRtl;
        final items = widget.controller.notifications;

        return Scaffold(
          appBar: AppBar(
            title: Text(s.get('notificationsTitle')),
            actions: [
              if (widget.controller.unreadCount > 0)
                TextButton(
                  onPressed: () => widget.controller.markNotificationsRead(all: true),
                  child: Text(s.get('markAllRead')),
                ),
            ],
          ),
          body: items.isEmpty
              ? Center(
                  child: Text(
                    s.get('noNotifications'),
                    style: const TextStyle(color: AppColors.textSecondary, fontSize: 15),
                  ),
                )
              : ListView.separated(
                  padding: const EdgeInsets.all(16),
                  itemCount: items.length,
                  separatorBuilder: (_, __) => const SizedBox(height: 10),
                  itemBuilder: (context, idx) {
                    final item = items[idx];
                    return Card(
                      color: item.read ? AppColors.card : AppColors.checkInBlueSoft.withOpacity(0.45),
                      child: ListTile(
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 16,
                          vertical: 10,
                        ),
                        leading: Icon(
                          item.read
                              ? Icons.notifications_none_rounded
                              : Icons.notifications_active_rounded,
                          color: item.read ? AppColors.textMuted : AppColors.checkInBlue,
                        ),
                        title: Text(
                          isAr ? item.titleAr : item.title,
                          style: TextStyle(
                            fontWeight: item.read ? FontWeight.w600 : FontWeight.w700,
                            color: AppColors.textPrimary,
                          ),
                        ),
                        subtitle: Padding(
                          padding: const EdgeInsets.only(top: 4),
                          child: Text(
                            isAr ? item.bodyAr : item.body,
                            style: const TextStyle(color: AppColors.textSecondary),
                          ),
                        ),
                        trailing: !item.read
                            ? Container(
                                width: 10,
                                height: 10,
                                decoration: const BoxDecoration(
                                  color: AppColors.checkInBlue,
                                  shape: BoxShape.circle,
                                ),
                              )
                            : null,
                        onTap: item.read
                            ? null
                            : () => widget.controller.markNotificationsRead(ids: [item.id]),
                      ),
                    );
                  },
                ),
        );
      },
    );
  }
}
