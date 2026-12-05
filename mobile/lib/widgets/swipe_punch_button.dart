import 'package:flutter/material.dart';

import '../theme/app_theme.dart';

/// High-contrast, large-touch-target swipe control for Check In (Blue) and Check Out (Red).
/// Respects LTR & RTL directionality and resets smoothly if released early.
class SwipePunchButton extends StatefulWidget {
  final String label;
  final Color color;
  final bool busy;
  final VoidCallback onSwiped;

  const SwipePunchButton({
    super.key,
    required this.label,
    required this.color,
    required this.onSwiped,
    this.busy = false,
  });

  @override
  State<SwipePunchButton> createState() => _SwipePunchButtonState();
}

class _SwipePunchButtonState extends State<SwipePunchButton> {
  double _progress = 0.0;
  bool _triggered = false;

  void _handleDragUpdate(DragUpdateDetails details, double maxTravel, bool isRtl) {
    if (widget.busy || _triggered || maxTravel <= 0) return;
    final delta = isRtl ? -details.delta.dx : details.delta.dx;
    setState(() {
      _progress = (_progress + delta / maxTravel).clamp(0.0, 1.0);
    });
    if (_progress >= 0.82) {
      _triggered = true;
      widget.onSwiped();
      Future.delayed(const Duration(milliseconds: 350), () {
        if (mounted) {
          setState(() {
            _progress = 0.0;
            _triggered = false;
          });
        }
      });
    }
  }

  void _handleDragEnd(DragEndDetails details) {
    if (_triggered) return;
    setState(() {
      _progress = 0.0;
    });
  }

  @override
  Widget build(BuildContext context) {
    final isRtl = Directionality.of(context) == TextDirection.rtl;
    const trackHeight = 64.0;
    const thumbSize = 54.0;
    const trackPadding = 5.0;

    return Semantics(
      button: true,
      label: widget.label,
      onTap: widget.busy ? null : widget.onSwiped,
      child: LayoutBuilder(
        builder: (context, constraints) {
          final width = constraints.maxWidth;
          final maxTravel = (width - thumbSize - trackPadding * 2).clamp(1.0, double.infinity);
          final thumbOffset = trackPadding + (_progress * maxTravel);

          return Container(
            height: trackHeight,
            decoration: BoxDecoration(
              color: widget.color,
              borderRadius: BorderRadius.circular(20),
              boxShadow: const [
                BoxShadow(
                  color: Color(0x140F172A),
                  blurRadius: 10,
                  offset: Offset(0, 4),
                ),
              ],
            ),
            child: Stack(
              alignment: Alignment.center,
              children: [
                // Track fill progress highlight
                Positioned.fill(
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(20),
                    child: Align(
                      alignment: isRtl ? Alignment.centerRight : Alignment.centerLeft,
                      child: FractionallySizedBox(
                        widthFactor: (0.15 + _progress * 0.85).clamp(0.0, 1.0),
                        child: Container(
                          color: Colors.white.withOpacity(0.10),
                        ),
                      ),
                    ),
                  ),
                ),
                // Centered readable label
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 68),
                  child: widget.busy
                      ? const SizedBox(
                          width: 24,
                          height: 24,
                          child: CircularProgressIndicator(
                            strokeWidth: 2.5,
                            color: Colors.white,
                          ),
                        )
                      : Text(
                          widget.label,
                          textAlign: TextAlign.center,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 16,
                            fontWeight: FontWeight.w700,
                            letterSpacing: 0.2,
                          ),
                        ),
                ),
                // Draggable thumb
                Positioned(
                  left: isRtl ? null : thumbOffset,
                  right: isRtl ? thumbOffset : null,
                  top: trackPadding,
                  bottom: trackPadding,
                  child: GestureDetector(
                    onHorizontalDragUpdate: (d) => _handleDragUpdate(d, maxTravel, isRtl),
                    onHorizontalDragEnd: _handleDragEnd,
                    child: Container(
                      width: thumbSize,
                      height: thumbSize,
                      decoration: BoxDecoration(
                        color: AppColors.background,
                        borderRadius: BorderRadius.circular(15),
                      ),
                      child: Icon(
                        isRtl ? Icons.chevron_left_rounded : Icons.chevron_right_rounded,
                        color: widget.color,
                        size: 32,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}
