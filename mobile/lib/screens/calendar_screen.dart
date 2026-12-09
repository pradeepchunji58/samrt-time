import 'package:flutter/material.dart';

import '../models/mobile_models.dart';
import '../state/app_controller.dart';
import '../theme/app_theme.dart';

class CalendarScreen extends StatefulWidget {
  final AppController controller;

  const CalendarScreen({super.key, required this.controller});

  @override
  State<CalendarScreen> createState() => _CalendarScreenState();
}

class _CalendarScreenState extends State<CalendarScreen> {
  late DateTime _monthCursor;
  CalendarDayEntry? _selectedDay;

  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    _monthCursor = DateTime(now.year, now.month, 1);
    _fetchMonth();
  }

  String get _monthStr =>
      '${_monthCursor.year}-${_monthCursor.month.toString().padLeft(2, '0')}';

  Future<void> _fetchMonth() async {
    await widget.controller.loadCalendar(_monthStr);
    if (!mounted) return;
    final days = widget.controller.calendarData?.days ?? const <CalendarDayEntry>[];
    final todayStr = _todayIso();
    setState(() {
      _selectedDay = days.cast<CalendarDayEntry?>().firstWhere(
            (d) => d?.date == todayStr,
            orElse: () => days.isNotEmpty ? days.first : null,
          );
    });
  }

  String _todayIso() {
    final homeDate = widget.controller.homeData?.date;
    if (homeDate != null && homeDate.length == 10) return homeDate;
    final n = DateTime.now();
    return '${n.year}-${n.month.toString().padLeft(2, '0')}-${n.day.toString().padLeft(2, '0')}';
  }

  void _stepMonth(int delta) {
    setState(() {
      _monthCursor = DateTime(_monthCursor.year, _monthCursor.month + delta, 1);
      _selectedDay = null;
    });
    _fetchMonth();
  }

  Color _dotColor(String status) {
    switch (status) {
      case 'On time':
        return AppColors.todayGreen;
      case 'Late':
      case 'Early':
        return AppColors.warningAmber;
      case 'Absent':
        return AppColors.checkOutRed;
      case 'Leave':
      case 'Holiday':
        return AppColors.checkInBlue;
      default:
        return AppColors.textMuted;
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final s = c.strings;
    final data = c.calendarData;
    final totals = data?.totals;
    final todayStr = _todayIso();

    final firstWeekdayOffset = DateTime(_monthCursor.year, _monthCursor.month, 1).weekday % 7;
    final days = data?.days ?? const <CalendarDayEntry>[];

    return Scaffold(
      appBar: AppBar(title: Text(s.get('calendarTitle'))),
      body: RefreshIndicator(
        onRefresh: _fetchMonth,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(18, 10, 18, 28),
          children: [
            // Month navigation header
            Card(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    IconButton(
                      onPressed: () => _stepMonth(-1),
                      icon: const Icon(Icons.chevron_left_rounded),
                    ),
                    Text(
                      _monthStr,
                      style: const TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w700,
                        color: AppColors.textPrimary,
                      ),
                    ),
                    IconButton(
                      onPressed: () => _stepMonth(1),
                      icon: const Icon(Icons.chevron_right_rounded),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),

            // Totals cards
            if (totals != null)
              Row(
                children: [
                  _TotalCard(label: s.get('present'), count: totals.present, color: AppColors.todayGreen),
                  const SizedBox(width: 8),
                  _TotalCard(label: s.get('late'), count: totals.late, color: AppColors.warningAmber),
                  const SizedBox(width: 8),
                  _TotalCard(label: s.get('absent'), count: totals.absent, color: AppColors.checkOutRed),
                  const SizedBox(width: 8),
                  _TotalCard(label: s.get('leave'), count: totals.leave, color: AppColors.checkInBlue),
                  const SizedBox(width: 8),
                  _TotalCard(label: s.get('holiday'), count: totals.holiday, color: AppColors.textSecondary),
                ],
              ),
            const SizedBox(height: 14),

            // Month calendar grid (Today highlighted in green)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  children: [
                    GridView.builder(
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                        crossAxisCount: 7,
                        mainAxisSpacing: 6,
                        crossAxisSpacing: 6,
                        childAspectRatio: 0.92,
                      ),
                      itemCount: firstWeekdayOffset + days.length,
                      itemBuilder: (context, idx) {
                        if (idx < firstWeekdayOffset) {
                          return const SizedBox.shrink();
                        }
                        final entry = days[idx - firstWeekdayOffset];
                        final dayNum = entry.date.split('-').last;
                        final isToday = entry.date == todayStr;
                        final isSelected = _selectedDay?.date == entry.date;

                        return InkWell(
                          borderRadius: BorderRadius.circular(12),
                          onTap: () => setState(() => _selectedDay = entry),
                          child: Container(
                            decoration: BoxDecoration(
                              color: isToday
                                  ? AppColors.todayGreenSoft
                                  : (isSelected
                                      ? AppColors.checkInBlueSoft
                                      : AppColors.background),
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(
                                color: isToday
                                    ? AppColors.todayGreen
                                    : (isSelected ? AppColors.checkInBlue : AppColors.border),
                                width: isToday || isSelected ? 1.8 : 1,
                              ),
                            ),
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                Text(
                                  dayNum.startsWith('0') ? dayNum.substring(1) : dayNum,
                                  style: TextStyle(
                                    fontWeight: isToday ? FontWeight.w800 : FontWeight.w600,
                                    fontSize: 13.5,
                                    color: isToday
                                        ? AppColors.todayGreen
                                        : AppColors.textPrimary,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Container(
                                  width: 7,
                                  height: 7,
                                  decoration: BoxDecoration(
                                    color: entry.isFuture
                                        ? Colors.transparent
                                        : _dotColor(entry.status),
                                    shape: BoxShape.circle,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
                  ],
                ),
              ),
            ),

            if (_selectedDay != null) ...[
              const SizedBox(height: 14),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Text(
                            _selectedDay!.date,
                            style: const TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w700,
                              color: AppColors.textPrimary,
                            ),
                          ),
                          const Spacer(),
                          Text(
                            s.statusLabel(_selectedDay!.status),
                            style: TextStyle(
                              fontWeight: FontWeight.w700,
                              color: _dotColor(_selectedDay!.status),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              '${s.get('firstIn')}: ${_selectedDay!.firstIn ?? '--:--'}',
                              style: const TextStyle(color: AppColors.textSecondary),
                            ),
                          ),
                          Expanded(
                            child: Text(
                              '${s.get('lastOut')}: ${_selectedDay!.lastOut ?? '--:--'}',
                              style: const TextStyle(color: AppColors.textSecondary),
                            ),
                          ),
                          Text(
                            '${_selectedDay!.workedMinutes} ${s.get('minutes')}',
                            style: const TextStyle(
                              fontWeight: FontWeight.w700,
                              color: AppColors.textPrimary,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ],
            if ((c.homeData?.recentAppeals ?? const <AttendanceAppealItem>[]).isNotEmpty) ...[
              const SizedBox(height: 14),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        s.get('recentAppeals'),
                        style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 8),
                      ...c.homeData!.recentAppeals.map(
                        (a) => Padding(
                          padding: const EdgeInsets.only(bottom: 6),
                          child: Row(
                            children: [
                              Expanded(
                                child: Text(
                                  '${a.workDateLocal} • ${a.requestedCheckInLocal}-${a.requestedCheckOutLocal} (${a.reasonCategory})',
                                  style: const TextStyle(fontSize: 13),
                                ),
                              ),
                              Text(
                                a.status.toUpperCase(),
                                style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _TotalCard extends StatelessWidget {
  final String label;
  final int count;
  final Color color;

  const _TotalCard({required this.label, required this.count, required this.color});

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 4),
        decoration: BoxDecoration(
          color: AppColors.card,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: AppColors.border),
        ),
        child: Column(
          children: [
            Text(
              '$count',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w800,
                color: color,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                fontSize: 11,
                color: AppColors.textSecondary,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
