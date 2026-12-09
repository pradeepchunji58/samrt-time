import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../models/mobile_models.dart';
import '../state/app_controller.dart';
import '../theme/app_theme.dart';

class MyDocumentsScreen extends StatefulWidget {
  final AppController controller;

  const MyDocumentsScreen({super.key, required this.controller});

  @override
  State<MyDocumentsScreen> createState() => _MyDocumentsScreenState();
}

class _MyDocumentsScreenState extends State<MyDocumentsScreen> {
  MyDocumentsOverview? _overview;
  bool _loading = true;
  bool _uploading = false;
  String? _banner;
  bool _isError = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final res = await widget.controller.api.fetchMyDocuments();
      if (!mounted) return;
      setState(() {
        _overview = res;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _banner = e.toString();
        _isError = true;
        _loading = false;
      });
    }
  }

  Future<void> _uploadDoc(String kind) async {
    final picked = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: const ['jpg', 'jpeg', 'png', 'pdf'],
      withData: true,
    );
    if (picked == null || picked.files.isEmpty) return;
    final f = picked.files.first;
    final bytes = f.bytes ?? (f.path != null ? await File(f.path!).readAsBytes() : null);
    if (bytes == null) return;
    if (bytes.length > 2 * 1024 * 1024) {
      setState(() {
        _banner = 'File size must not exceed 2 MB.';
        _isError = true;
      });
      return;
    }

    final lower = f.name.toLowerCase();
    final mime = lower.endsWith('.pdf')
        ? 'application/pdf'
        : lower.endsWith('.png')
            ? 'image/png'
            : 'image/jpeg';

    setState(() {
      _uploading = true;
      _banner = null;
    });
    try {
      await widget.controller.api.uploadProfileDocument(
        kind: kind,
        fileName: f.name,
        mimeType: mime,
        bytes: bytes,
      );
      await _load();
      if (!mounted) return;
      setState(() {
        _banner = 'Uploaded ${f.name}';
        _isError = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _banner = e.toString();
        _isError = true;
      });
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Color _statusBg(String s) {
    if (s == 'approved') return AppColors.todayGreenSoft;
    if (s == 'rejected') return AppColors.checkOutRedSoft;
    return AppColors.warningAmberSoft;
  }

  Color _statusFg(String s) {
    if (s == 'approved') return AppColors.todayGreen;
    if (s == 'rejected') return AppColors.checkOutRed;
    return AppColors.warningAmber;
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final s = c.strings;
    final overview = _overview;

    return Scaffold(
      appBar: AppBar(title: Text(s.get('myDocumentsTitle'))),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(18, 12, 18, 28),
          children: [
            if (_banner != null) ...[
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: _isError ? AppColors.checkOutRedSoft : AppColors.todayGreenSoft,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Text(
                  _banner!,
                  style: TextStyle(
                    color: _isError ? AppColors.checkOutRed : AppColors.todayGreen,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              const SizedBox(height: 12),
            ],
            if (_loading && overview == null)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (overview != null) ...[
              if (overview.requiredDocuments.isNotEmpty) ...[
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          s.get('requiredDocuments'),
                          style: const TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700),
                        ),
                        const SizedBox(height: 10),
                        ...overview.requiredDocuments.map(
                          (req) => Padding(
                            padding: const EdgeInsets.only(bottom: 10),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        '${c.isRtl ? req.labelAr : req.label}${req.requiredDoc ? ' *' : ''}',
                                        style: const TextStyle(fontWeight: FontWeight.w600),
                                      ),
                                      Text(
                                        req.uploaded ? 'Uploaded' : (req.requiredDoc ? 'Missing' : 'Optional'),
                                        style: TextStyle(
                                          fontSize: 12,
                                          color: req.uploaded
                                              ? AppColors.todayGreen
                                              : req.requiredDoc
                                                  ? AppColors.checkOutRed
                                                  : AppColors.textMuted,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                OutlinedButton(
                                  onPressed: _uploading ? null : () => _uploadDoc(req.kind),
                                  child: Text(s.get('uploadIdDoc')),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 14),
              ],
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              s.get('myDocumentsTitle'),
                              style: const TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700),
                            ),
                          ),
                          TextButton.icon(
                            onPressed: _uploading ? null : () => _uploadDoc('other'),
                            icon: const Icon(Icons.upload_file_rounded, size: 18),
                            label: Text(s.get('uploadIdDoc')),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      if (overview.documents.isEmpty)
                        const Text(
                          'No documents uploaded yet.',
                          style: TextStyle(color: AppColors.textMuted),
                        )
                      else
                        ...overview.documents.map(
                          (doc) => Padding(
                            padding: const EdgeInsets.only(bottom: 10),
                            child: Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: AppColors.surfaceMuted,
                                borderRadius: BorderRadius.circular(12),
                                border: Border.all(color: AppColors.border),
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          doc.originalName,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: const TextStyle(fontWeight: FontWeight.w700),
                                        ),
                                        Text(
                                          '${doc.docType} • ${doc.uploadedAtUtc.length >= 10 ? doc.uploadedAtUtc.substring(0, 10) : doc.uploadedAtUtc}',
                                          style: const TextStyle(fontSize: 12, color: AppColors.textSecondary),
                                        ),
                                        if (doc.reviewComment != null && doc.reviewComment!.isNotEmpty)
                                          Text(
                                            doc.reviewComment!,
                                            style: const TextStyle(fontSize: 12, color: AppColors.checkOutRed),
                                          ),
                                      ],
                                    ),
                                  ),
                                  Container(
                                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                    decoration: BoxDecoration(
                                      color: _statusBg(doc.reviewStatus),
                                      borderRadius: BorderRadius.circular(8),
                                    ),
                                    child: Text(
                                      doc.reviewStatus.toUpperCase(),
                                      style: TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.w700,
                                        color: _statusFg(doc.reviewStatus),
                                      ),
                                    ),
                                  ),
                                ],
                              ),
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
