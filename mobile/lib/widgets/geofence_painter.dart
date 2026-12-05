import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../models/mobile_models.dart';
import '../theme/app_theme.dart';

/// Lightweight vector diagram painting the employee's assigned work site,
/// circle & polygon geofence zones, GPS accuracy ring, and live position dot.
class GeofenceDiagram extends StatelessWidget {
  final WorkSiteDetail? workSite;
  final List<GeofenceZoneModel> zones;
  final double? userLat;
  final double? userLng;
  final double? accuracyMeters;
  final bool? isInside;

  const GeofenceDiagram({
    super.key,
    required this.workSite,
    required this.zones,
    this.userLat,
    this.userLng,
    this.accuracyMeters,
    this.isInside,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      height: 230,
      width: double.infinity,
      decoration: BoxDecoration(
        color: AppColors.surfaceMuted,
        borderRadius: BorderRadius.circular(AppTheme.cardRadius),
        border: Border.all(color: AppColors.border),
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(AppTheme.cardRadius),
        child: CustomPaint(
          painter: _GeofencePainter(
            workSite: workSite,
            zones: zones,
            userLat: userLat,
            userLng: userLng,
            accuracyMeters: accuracyMeters,
            isInside: isInside,
          ),
        ),
      ),
    );
  }
}

class _GeofencePainter extends CustomPainter {
  final WorkSiteDetail? workSite;
  final List<GeofenceZoneModel> zones;
  final double? userLat;
  final double? userLng;
  final double? accuracyMeters;
  final bool? isInside;

  _GeofencePainter({
    required this.workSite,
    required this.zones,
    this.userLat,
    this.userLng,
    this.accuracyMeters,
    this.isInside,
  });

  @override
  void paint(Canvas canvas, Size size) {
    // Draw subtle grid
    final gridPaint = Paint()
      ..color = AppColors.border.withOpacity(0.55)
      ..strokeWidth = 1;
    const step = 28.0;
    for (double x = step; x < size.width; x += step) {
      canvas.drawLine(Offset(x, 0), Offset(x, size.height), gridPaint);
    }
    for (double y = step; y < size.height; y += step) {
      canvas.drawLine(Offset(0, y), Offset(size.width, y), gridPaint);
    }

    // Collect bounds around all zones + site + user
    final refLat = workSite?.latitude ??
        (zones.isNotEmpty ? zones.first.centerLat : userLat ?? 24.7136);
    final refLng = workSite?.longitude ??
        (zones.isNotEmpty ? zones.first.centerLng : userLng ?? 46.6753);

    final pointsMeters = <Offset>[];
    Offset toLocalMeters(double lat, double lng) {
      const metersPerDegLat = 111320.0;
      final metersPerDegLng =
          111320.0 * math.cos(refLat * math.pi / 180.0).abs().clamp(0.1, 1.0);
      return Offset(
        (lng - refLng) * metersPerDegLng,
        -(lat - refLat) * metersPerDegLat,
      );
    }

    if (workSite != null) {
      pointsMeters.add(const Offset(0, 0));
    }
    for (final z in zones) {
      if (z.shape == 'polygon' && z.vertices.isNotEmpty) {
        for (final v in z.vertices) {
          pointsMeters.add(toLocalMeters(v.lat, v.lng));
        }
      } else {
        final c = toLocalMeters(z.centerLat, z.centerLng);
        pointsMeters.add(c + Offset(z.radiusMeters, z.radiusMeters));
        pointsMeters.add(c - Offset(z.radiusMeters, z.radiusMeters));
      }
    }
    if (userLat != null && userLng != null) {
      pointsMeters.add(toLocalMeters(userLat!, userLng!));
    }

    if (pointsMeters.isEmpty) return;

    double minX = pointsMeters.first.dx;
    double maxX = pointsMeters.first.dx;
    double minY = pointsMeters.first.dy;
    double maxY = pointsMeters.first.dy;
    for (final p in pointsMeters) {
      minX = math.min(minX, p.dx);
      maxX = math.max(maxX, p.dx);
      minY = math.min(minY, p.dy);
      maxY = math.max(maxY, p.dy);
    }

    final spanX = math.max(120.0, maxX - minX);
    final spanY = math.max(120.0, maxY - minY);
    final centerX = (minX + maxX) / 2;
    final centerY = (minY + maxY) / 2;
    final scale = math.min(
      (size.width * 0.76) / spanX,
      (size.height * 0.76) / spanY,
    );

    Offset toCanvas(double lat, double lng) {
      final m = toLocalMeters(lat, lng);
      return Offset(
        size.width / 2 + (m.dx - centerX) * scale,
        size.height / 2 + (m.dy - centerY) * scale,
      );
    }

    // Draw each geofence zone
    for (final z in zones) {
      final zoneFill = Paint()
        ..color = AppColors.checkInBlue.withOpacity(0.12)
        ..style = PaintingStyle.fill;
      final zoneStroke = Paint()
        ..color = AppColors.checkInBlue
        ..strokeWidth = 2
        ..style = PaintingStyle.stroke;

      if (z.shape == 'polygon' && z.vertices.length >= 3) {
        final path = Path();
        for (int i = 0; i < z.vertices.length; i++) {
          final pt = toCanvas(z.vertices[i].lat, z.vertices[i].lng);
          if (i == 0) {
            path.moveTo(pt.dx, pt.dy);
          } else {
            path.lineTo(pt.dx, pt.dy);
          }
        }
        path.close();
        canvas.drawPath(path, zoneFill);
        canvas.drawPath(path, zoneStroke);
      } else {
        final center = toCanvas(z.centerLat, z.centerLng);
        final rPx = (z.radiusMeters * scale).clamp(16.0, size.width * 0.45);
        canvas.drawCircle(center, rPx, zoneFill);
        canvas.drawCircle(center, rPx, zoneStroke);
      }
    }

    // Draw work site anchor pin
    if (workSite != null) {
      final pin = toCanvas(workSite!.latitude, workSite!.longitude);
      canvas.drawCircle(
        pin,
        6,
        Paint()..color = AppColors.textPrimary,
      );
      canvas.drawCircle(
        pin,
        2.5,
        Paint()..color = Colors.white,
      );
    }

    // Draw user live GPS dot + accuracy halo
    if (userLat != null && userLng != null) {
      final u = toCanvas(userLat!, userLng!);
      final dotColor = isInside == false ? AppColors.checkOutRed : AppColors.todayGreen;
      final accPx = ((accuracyMeters ?? 18.0) * scale).clamp(10.0, 48.0);
      canvas.drawCircle(
        u,
        accPx,
        Paint()..color = dotColor.withOpacity(0.18),
      );
      canvas.drawCircle(
        u,
        7,
        Paint()..color = Colors.white,
      );
      canvas.drawCircle(
        u,
        5,
        Paint()..color = dotColor,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _GeofencePainter oldDelegate) {
    return oldDelegate.workSite?.id != workSite?.id ||
        oldDelegate.zones.length != zones.length ||
        oldDelegate.userLat != userLat ||
        oldDelegate.userLng != userLng ||
        oldDelegate.isInside != isInside;
  }
}
