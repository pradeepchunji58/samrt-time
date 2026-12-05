import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';

import '../models/mobile_models.dart';
import '../state/app_controller.dart';
import '../theme/app_theme.dart';
import '../widgets/geofence_painter.dart';

class ZonesScreen extends StatefulWidget {
  final AppController controller;

  const ZonesScreen({super.key, required this.controller});

  @override
  State<ZonesScreen> createState() => _ZonesScreenState();
}

class _ZonesScreenState extends State<ZonesScreen> {
  bool _checking = false;
  double? _lastLat;
  double? _lastLng;
  double? _lastAccuracy;
  PrecheckResult? _precheck;
  String? _error;

  @override
  void initState() {
    super.initState();
    if (widget.controller.zonesData == null) {
      widget.controller.loadZones();
    }
  }

  Future<void> _runPrecheck() async {
    final s = widget.controller.strings;
    final agreed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.get('turnOnLocationTitle')),
        content: Text(s.get('turnOnLocationBody')),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(s.get('cancel')),
          ),
          ElevatedButton.icon(
            onPressed: () => Navigator.of(ctx).pop(true),
            icon: const Icon(Icons.my_location_rounded, size: 18),
            label: Text(s.get('turnOnLocationConfirm')),
          ),
        ],
      ),
    );
    if (agreed != true) return;

    setState(() {
      _checking = true;
      _error = null;
    });
    try {
      final enabled = await Geolocator.isLocationServiceEnabled();
      if (!enabled) {
        setState(() => _error = s.get('locationPermissionDenied'));
        return;
      }
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        perm = await Geolocator.requestPermission();
      }
      if (perm == LocationPermission.denied ||
          perm == LocationPermission.deniedForever) {
        setState(() => _error = s.get('locationPermissionDenied'));
        return;
      }
      final pos = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.best,
          timeLimit: Duration(seconds: 15),
        ),
      );
      final res = await widget.controller.api.precheckPunch(
        latitude: pos.latitude,
        longitude: pos.longitude,
        accuracy: pos.accuracy,
      );
      if (!mounted) return;
      setState(() {
        _lastLat = pos.latitude;
        _lastLng = pos.longitude;
        _lastAccuracy = pos.accuracy;
        _precheck = res;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _checking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final s = c.strings;
    final data = c.zonesData;
    final site = data?.workSite;
    final zones = data?.zones ?? const <GeofenceZoneModel>[];

    return Scaffold(
      appBar: AppBar(title: Text(s.get('zonesTitle'))),
      body: RefreshIndicator(
        onRefresh: c.loadZones,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(18, 10, 18, 28),
          children: [
            if (site != null) ...[
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Row(
                    children: [
                      const Icon(Icons.location_city_rounded, color: AppColors.checkInBlue),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              c.isRtl ? site.nameAr : site.name,
                              style: const TextStyle(
                                fontSize: 16.5,
                                fontWeight: FontWeight.w700,
                                color: AppColors.textPrimary,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              '${site.siteType} • ${site.timezone}',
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
                ),
              ),
              const SizedBox(height: 14),
            ],

            GeofenceDiagram(
              workSite: site,
              zones: zones,
              userLat: _lastLat,
              userLng: _lastLng,
              accuracyMeters: _lastAccuracy,
              isInside: _precheck?.inside,
            ),
            const SizedBox(height: 14),

            ElevatedButton.icon(
              onPressed: _checking ? null : _runPrecheck,
              icon: const Icon(Icons.my_location_rounded),
              label: Text(_checking ? s.get('locating') : s.get('precheckBtn')),
            ),

            if (_error != null) ...[
              const SizedBox(height: 12),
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
                  ),
                ),
              ),
            ],

            if (_precheck != null) ...[
              const SizedBox(height: 14),
              Card(
                color: _precheck!.inside
                    ? AppColors.todayGreenSoft
                    : (_precheck!.allowed
                        ? AppColors.warningAmberSoft
                        : AppColors.checkOutRedSoft),
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _precheck!.inside ? s.get('insideZone') : s.get('outsideZone'),
                        style: TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 16,
                          color: _precheck!.inside
                              ? AppColors.todayGreen
                              : (_precheck!.allowed
                                  ? AppColors.warningAmber
                                  : AppColors.checkOutRed),
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        _precheck!.message,
                        style: const TextStyle(color: AppColors.textPrimary),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        '${s.get('distanceToEdge')}: ${_precheck!.distanceToNearestEdgeMeters.round()}m',
                        style: const TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: AppColors.textSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],

            const SizedBox(height: 16),
            ...zones.map(
              (z) => Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                z.name,
                                style: const TextStyle(
                                  fontSize: 15.5,
                                  fontWeight: FontWeight.w700,
                                  color: AppColors.textPrimary,
                                ),
                              ),
                            ),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 4,
                              ),
                              decoration: BoxDecoration(
                                color: AppColors.surfaceMuted,
                                borderRadius: BorderRadius.circular(10),
                                border: Border.all(color: AppColors.border),
                              ),
                              child: Text(
                                z.shape,
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w600,
                                  color: AppColors.textSecondary,
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        Text(
                          '${s.get('entryRule')}: ${z.entryRule}',
                          style: const TextStyle(
                            fontSize: 13,
                            color: AppColors.textSecondary,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '${s.get('accuracyLimit')}: ${z.accuracyLimitMeters.round()}m',
                          style: const TextStyle(
                            fontSize: 13,
                            color: AppColors.textSecondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
