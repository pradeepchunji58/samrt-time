import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Download, QrCode, RefreshCw, Trash2 } from 'lucide-react';
import { api, fileToBase64 } from '../../api/client';
import { resolveServerUrl } from '../../config/runtime';
import { QrCodeMatrix } from '../../components/QrCodeMatrix';
import { QrLabelPrintModal } from '../../components/assets/QrLabelPrintModal';
import {
  assetBadgeStyle,
  assetQrUrl,
  formatDateShort,
  formatMoney,
  statusColorToken,
  warrantyLabel,
} from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Table, type Column } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import type { Lang } from '../../i18n/translations';
import type {
  AssetDetailResponseDTO,
  AssetDocumentType,
  AssetServiceDTO,
  AssetSparePartDTO,
  Company,
  Principal,
} from '../../types/api';

interface Props {
  assetId: string;
  lang: Lang;
  user: Principal;
  company?: Company;
  onNavigate: (path: string) => void;
}

export function AssetDetailPage({ assetId, lang, user, company, onNavigate }: Props) {
  const isAr = lang === 'ar';
  const [detail, setDetail] = useState<AssetDetailResponseDTO | null>(null);
  const [tab, setTab] = useState<'overview' | 'custody' | 'status' | 'repairs' | 'documents' | 'activity'>('overview');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [qrPrintOpen, setQrPrintOpen] = useState(false);

  // Add Repair / Service Modal
  const [svcOpen, setSvcOpen] = useState(false);
  const [svcDate, setSvcDate] = useState(new Date().toISOString().slice(0, 10));
  const [svcType, setSvcType] = useState<AssetServiceDTO['serviceType']>('repair');
  const [svcVendor, setSvcVendor] = useState('');
  const [svcInvoice, setSvcInvoice] = useState('');
  const [svcSummary, setSvcSummary] = useState('');
  const [svcNotes, setSvcNotes] = useState('');
  const [svcLaborCost, setSvcLaborCost] = useState('0');
  const [svcParts, setSvcParts] = useState<AssetSparePartDTO[]>([]);
  const [svcFile, setSvcFile] = useState<File | null>(null);

  // Upload Document Modal
  const [docOpen, setDocOpen] = useState(false);
  const [docType, setDocType] = useState<AssetDocumentType>('invoice');
  const [docTitle, setDocTitle] = useState('');
  const [docFile, setDocFile] = useState<File | null>(null);

  // Dispose Modal
  const [disposeOpen, setDisposeOpen] = useState(false);
  const [disposeReason, setDisposeReason] = useState('');

  // Confirm Delete Modal (service or document)
  const [confirmDelete, setConfirmDelete] = useState<{ kind: 'service' | 'document'; id: string; label: string } | null>(null);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAssetDetail(assetId);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load asset details');
    } finally {
      setLoading(false);
    }
  }, [assetId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail, company?.id]);

  async function handleRegenerateQr() {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      await api.regenerateAssetQr(detail.asset.id);
      setNotice(isAr ? 'تم إعادة توليد رمز QR وتحديث الرمز القديم.' : 'QR token regenerated; old token retired.');
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to regenerate QR');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleQr() {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      await api.toggleAssetQr(detail.asset.id, !detail.asset.qrDisabled);
      setNotice(
        detail.asset.qrDisabled
          ? isAr
            ? 'تم تفعيل رمز QR.'
            : 'QR landing enabled.'
          : isAr
            ? 'تم تعطيل رمز QR مؤقتاً.'
            : 'QR landing disabled.',
      );
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle QR');
    } finally {
      setBusy(false);
    }
  }

  async function handleAddService(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      let attachment: { attachmentDataBase64?: string; attachmentOriginalName?: string; attachmentMimeType?: string } = {};
      if (svcFile) {
        if (svcFile.size > 2 * 1024 * 1024) {
          throw new Error('Receipt file exceeds 2 MB limit.');
        }
        attachment = {
          attachmentDataBase64: await fileToBase64(svcFile),
          attachmentOriginalName: svcFile.name,
          attachmentMimeType: svcFile.type || 'application/octet-stream',
        };
      }
      await api.addAssetService(detail.asset.id, {
        serviceDate: svcDate,
        serviceType: svcType,
        vendor: svcVendor.trim() || undefined,
        invoiceNumber: svcInvoice.trim() || undefined,
        summary: svcSummary.trim(),
        notes: svcNotes.trim() || undefined,
        laborCost: Number(svcLaborCost) || 0,
        spareParts: svcParts.filter((p) => p.name.trim()),
        ...attachment,
      });
      setSvcOpen(false);
      setSvcSummary('');
      setSvcNotes('');
      setSvcLaborCost('0');
      setSvcParts([]);
      setSvcFile(null);
      setNotice(isAr ? 'تمت إضافة سجل الصيانة وتحديث التكلفة الإضافية.' : 'Service entry recorded.');
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add service record');
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadDoc(e: FormEvent) {
    e.preventDefault();
    if (!detail || !docFile) return;
    setBusy(true);
    setError(null);
    try {
      if (docFile.size > 2 * 1024 * 1024) {
        throw new Error('Document exceeds 2 MB maximum upload size.');
      }
      const dataBase64 = await fileToBase64(docFile);
      await api.uploadAssetDocument(detail.asset.id, {
        docType,
        title: docTitle.trim() || docFile.name,
        originalName: docFile.name,
        mimeType: docFile.type || 'application/octet-stream',
        dataBase64,
      });
      setDocOpen(false);
      setDocTitle('');
      setDocFile(null);
      setNotice(isAr ? 'تم رفع الوثيقة إلى خزينة الشركة.' : 'Document uploaded via Document Vault.');
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Document upload failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleDispose(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      await api.disposeAsset(detail.asset.id, disposeReason.trim());
      setDisposeOpen(false);
      setDisposeReason('');
      setNotice(isAr ? 'تم استبعاد الأصل.' : 'Asset marked Disposed.');
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dispose failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmedDelete() {
    if (!detail || !confirmDelete) return;
    setBusy(true);
    setError(null);
    try {
      if (confirmDelete.kind === 'service') {
        await api.deleteAssetService(detail.asset.id, confirmDelete.id);
      } else {
        await api.deleteAssetDocument(confirmDelete.id);
      }
      setConfirmDelete(null);
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  }

  if (loading && !detail) {
    return <Card title={isAr ? 'تفاصيل الأصل' : 'Asset Detail'}>{isAr ? 'جارٍ التحميل...' : 'Loading...'}</Card>;
  }

  if (!detail) {
    return (
      <Card title={isAr ? 'الأصل غير موجود' : 'Asset Not Found'}>
        {error && <div className={styles.errorBox}>{error}</div>}
        <Button variant="secondary" onClick={() => onNavigate('/assets/list')}>
          <ArrowLeft size={14} /> {isAr ? 'العودة إلى سجل الأصول' : 'Back to Register'}
        </Button>
      </Card>
    );
  }

  const { asset, activeCustody, custodies, statusHistory, services, documents, activities, permissions } = detail;
  const qrUrl = assetQrUrl(asset.qrToken);

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Button size="sm" variant="secondary" onClick={() => onNavigate('/assets/list')}>
            <ArrowLeft size={14} /> {isAr ? 'السجل' : 'Register'}
          </Button>
          <div>
            <div className={styles.pageTitle}>{asset.tag} — {asset.description}</div>
            <div className={styles.pageSubtitle}>
              {asset.categoryName} · {asset.assetClass} · {[asset.brand, asset.model].filter(Boolean).join(' ') || '—'}
            </div>
          </div>
        </div>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" onClick={() => void loadDetail()}>
            <RefreshCw size={14} /> {isAr ? 'تحديث' : 'Refresh'}
          </Button>
          {permissions.canTransfer && (
            <Button size="sm" variant="secondary" onClick={() => onNavigate('/assets/handover')}>
              {isAr ? 'التسليم والعهدة' : 'Deploy / Handover'}
            </Button>
          )}
          {permissions.canManage && asset.status !== 'Disposed' && (
            <Button size="sm" variant="danger" onClick={() => setDisposeOpen(true)}>
              {isAr ? 'استبعاد' : 'Dispose'}
            </Button>
          )}
        </div>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      <div className={styles.detailLayout}>
        {/* Main Tabbed Content */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <Tabs
            value={tab}
            onChange={(v) => setTab(v as typeof tab)}
            options={[
              { value: 'overview', label: isAr ? 'نظرة عامة والمواصفات' : 'Overview & Spec' },
              { value: 'custody', label: `${isAr ? 'المستلمون والعهدة' : 'Custodian'} (${custodies.length})` },
              { value: 'status', label: `${isAr ? 'سجل الحالة' : 'Status History'} (${statusHistory.length})` },
              { value: 'repairs', label: `${isAr ? 'الصيانة وقطع الغيار' : 'Repair & Service'} (${services.length})` },
              ...(permissions.canViewDocuments
                ? [{ value: 'documents', label: `${isAr ? 'الوثائق' : 'Documents'} (${documents.length})` }]
                : []),
              { value: 'activity', label: `${isAr ? 'النشاط' : 'Activity'} (${activities.length})` },
            ]}
          />

          {tab === 'overview' && (
            <Card title={isAr ? 'التفاصيل الفنية والمالية' : 'Specifications & Acquisition Details'}>
              <div className={styles.grid2}>
                <div>
                  <div className={styles.mutedText}>Serial Number</div>
                  <div style={{ fontWeight: 600 }}>{asset.serialNumber || '—'}</div>
                </div>
                <div>
                  <div className={styles.mutedText}>OEM Serial Number</div>
                  <div style={{ fontWeight: 600 }}>{asset.oemSerialNumber || '—'}</div>
                </div>
                <div>
                  <div className={styles.mutedText}>Processor / RAM / Storage / OS</div>
                  <div style={{ fontWeight: 600 }}>
                    {[asset.specifications?.processor, asset.specifications?.ram, asset.specifications?.storage, asset.specifications?.os]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </div>
                </div>
                <div>
                  <div className={styles.mutedText}>Vendor / Invoice / Oracle Ref</div>
                  <div style={{ fontWeight: 600 }}>
                    {asset.vendor || '—'} · Inv: {asset.invoiceNumber || 'Missing'} · Oracle: {asset.oracleRef || 'Missing'}
                  </div>
                </div>
                <div>
                  <div className={styles.mutedText}>Purchase Date</div>
                  <div style={{ fontWeight: 600 }}>{formatDateShort(asset.purchaseDate)}</div>
                </div>
                <div>
                  <div className={styles.mutedText}>Warranty Period</div>
                  <div style={{ fontWeight: 600 }}>
                    {formatDateShort(asset.warrantyStart)} → {formatDateShort(asset.warrantyExpiry)}
                  </div>
                </div>
                {permissions.canViewValue && (
                  <>
                    <div>
                      <div className={styles.mutedText}>Purchase + Additional Cost</div>
                      <div style={{ fontWeight: 700 }}>
                        {formatMoney(asset.purchaseValue)} + {formatMoney(asset.additionalCost)} = {formatMoney(asset.totalCostValue)}
                      </div>
                    </div>
                    <div>
                      <div className={styles.mutedText}>Current Book Value (Depreciated)</div>
                      <div style={{ fontWeight: 700 }}>{formatMoney(asset.currentBookValue)}</div>
                    </div>
                  </>
                )}
              </div>

              {Object.keys(asset.specifications?.custom || {}).length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                    {isAr ? 'مواصفات إضافية' : 'Custom Category Specifications'}
                  </div>
                  <div className={styles.grid3}>
                    {Object.entries(asset.specifications.custom).map(([k, v]) => (
                      <div key={k}>
                        <div className={styles.mutedText}>{k}</div>
                        <div style={{ fontWeight: 600 }}>{v || '—'}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {asset.notes && (
                <div style={{ marginTop: 16 }}>
                  <div className={styles.mutedText}>Notes</div>
                  <div style={{ fontSize: 13 }}>{asset.notes}</div>
                </div>
              )}
            </Card>
          )}

          {tab === 'custody' && (
            <Card title={isAr ? 'سجل العهدة والمستلمين' : 'Custody & Department Timeline'}>
              {!permissions.canViewCustodian ? (
                <div className={styles.mutedText}>{isAr ? 'ليست لديك صلاحية عرض بيانات المستلم.' : 'Custodian information hidden by role permissions.'}</div>
              ) : (
                <Table
                  tableId="asset-detail-custody"
                  userId={user.userId}
                  columns={[
                    {
                      key: 'handoverNumber',
                      header: 'Handover #',
                      filterType: 'text',
                      sortValue: (c) => c.handoverNumber,
                      render: (c) => <strong>{c.handoverNumber}</strong>,
                    },
                    {
                      key: 'status',
                      header: 'Status',
                      filterType: 'select',
                      filterValue: (c) => c.status,
                      sortValue: (c) => c.status,
                      render: (c) => (
                        <span className={styles.statusBadge} style={assetBadgeStyle(c.status === 'active' ? 'emerald' : 'slate')}>
                          {c.status}
                        </span>
                      ),
                    },
                    {
                      key: 'primaryEmployeeName',
                      header: 'Primary Custodian (TDC)',
                      filterType: 'text',
                      sortValue: (c) => c.primaryEmployeeName,
                      render: (c) => (
                        <div>
                          <div>{c.primaryEmployeeName}</div>
                          <div className={styles.mutedText}>{c.primaryEmployeeCode || '—'} · {c.primaryEmployeeDepartment || ''}</div>
                        </div>
                      ),
                    },
                    {
                      key: 'secondaryEmployeeName',
                      header: 'Secondary',
                      filterType: 'text',
                      sortValue: (c) => c.secondaryEmployeeName || '',
                      render: (c) =>
                        c.secondaryEmployeeName ? (
                          <div>
                            <div>{c.secondaryEmployeeName} ({c.secondaryEmployeeType})</div>
                            {c.secondaryContractorName && <div className={styles.mutedText}>{c.secondaryContractorName}</div>}
                          </div>
                        ) : (
                          '—'
                        ),
                    },
                    {
                      key: 'projectName',
                      header: 'Project / Location',
                      filterType: 'select',
                      filterValue: (c) => c.projectName,
                      sortValue: (c) => `${c.projectName} ${c.locationName || ''}`,
                      render: (c) => `${c.projectName}${c.locationName ? ` · ${c.locationName}` : ''}`,
                    },
                    {
                      key: 'deployDate',
                      header: 'Deploy → Return',
                      filterType: 'date',
                      sortType: 'date',
                      sortValue: (c) => c.deployDate,
                      render: (c) => `${formatDateShort(c.deployDate)} → ${formatDateShort(c.returnedAtUtc)}`,
                    },
                  ]}
                  rows={custodies}
                  rowKey={(c) => c.id}
                  emptyText={isAr ? 'لم يسبق صرف هذا الأصل لعهدة.' : 'No custody records yet.'}
                />
              )}
            </Card>
          )}

          {tab === 'status' && (
            <Card title={isAr ? 'سجل تغييرات الحالة' : 'Status & Condition History'}>
              <Table
                tableId="asset-detail-status"
                userId={user.userId}
                columns={[
                  {
                    key: 'changedAtUtc',
                    header: 'Date',
                    filterType: 'date',
                    sortType: 'date',
                    sortValue: (sh) => sh.changedAtUtc,
                    render: (sh) => sh.changedAtUtc.slice(0, 16).replace('T', ' '),
                  },
                  {
                    key: 'toStatus',
                    header: 'Transition',
                    filterType: 'select',
                    filterValue: (sh) => sh.toStatus,
                    sortValue: (sh) => `${sh.fromStatus} -> ${sh.toStatus}`,
                    render: (sh) => (
                      <span>
                        {sh.fromStatus} → <strong>{sh.toStatus}</strong>
                      </span>
                    ),
                  },
                  {
                    key: 'reason',
                    header: 'Reason',
                    filterType: 'text',
                    sortValue: (sh) => sh.reason || '',
                    render: (sh) => sh.reason || '—',
                  },
                  {
                    key: 'changedByName',
                    header: 'By',
                    filterType: 'text',
                    sortValue: (sh) => sh.changedByName,
                    render: (sh) => sh.changedByName,
                  },
                ]}
                rows={statusHistory}
                rowKey={(sh) => sh.id}
                emptyText={isAr ? 'لا توجد تغييرات مسجلة.' : 'No status history yet.'}
              />
            </Card>
          )}

          {tab === 'repairs' && (
            <Card
              title={isAr ? 'سجلات الصيانة وقطع الغيار' : 'Repair & Service History'}
              action={
                permissions.canManage && (
                  <Button size="sm" onClick={() => setSvcOpen(true)}>
                    + {isAr ? 'إضافة سجل صيانة' : 'Add Repair / Service'}
                  </Button>
                )
              }
            >
              <Table
                tableId="asset-detail-repairs"
                userId={user.userId}
                columns={(() => {
                  const cols: Column<AssetServiceDTO>[] = [
                    {
                      key: 'serviceDate',
                      header: 'Date',
                      filterType: 'date',
                      sortType: 'date',
                      sortValue: (s) => s.serviceDate,
                      render: (s) => formatDateShort(s.serviceDate),
                    },
                    {
                      key: 'summary',
                      header: 'Type & Summary',
                      filterType: 'text',
                      sortValue: (s) => `${s.serviceType} ${s.summary}`,
                      render: (s) => (
                        <div>
                          <div style={{ fontWeight: 600 }}>{s.serviceType}: {s.summary}</div>
                          {s.notes && <div className={styles.mutedText}>{s.notes}</div>}
                        </div>
                      ),
                    },
                    {
                      key: 'vendor',
                      header: 'Vendor / Invoice',
                      filterType: 'text',
                      sortValue: (s) => `${s.vendor || ''} ${s.invoiceNumber || ''}`,
                      render: (s) => [s.vendor, s.invoiceNumber].filter(Boolean).join(' · ') || '—',
                    },
                    {
                      key: 'spareParts',
                      header: 'Spare Parts',
                      filterType: 'text',
                      sortValue: (s) => s.spareParts.map((p) => p.name).join(', '),
                      render: (s) =>
                        s.spareParts.length === 0
                          ? '—'
                          : s.spareParts.map((p) => `${p.name} (×${p.qty})`).join(', '),
                    },
                  ];
                  if (permissions.canViewValue) {
                    cols.push({
                      key: 'totalCost',
                      header: 'Total Cost',
                      numeric: true,
                      sortType: 'number',
                      sortValue: (s) => s.totalCost,
                      render: (s) => formatMoney(s.totalCost),
                    });
                  }
                  if (permissions.canManage) {
                    cols.push({
                      key: 'actions',
                      header: 'Action',
                      sortable: false,
                      filterType: 'none',
                      render: (s) => (
                        <div className={styles.iconActionGroup}>
                          <button
                            type="button"
                            className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
                            title={isAr ? 'حذف سجل الصيانة' : 'Delete Service Record'}
                            aria-label={isAr ? `حذف ${s.summary}` : `Delete ${s.summary}`}
                            onClick={() => setConfirmDelete({ kind: 'service', id: s.id, label: s.summary })}
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        </div>
                      ),
                    });
                  }
                  return cols;
                })()}
                rows={services}
                rowKey={(s) => s.id}
                emptyText={isAr ? 'لا توجد سجلات صيانة.' : 'No repair or service records.'}
              />
            </Card>
          )}

          {tab === 'documents' && permissions.canViewDocuments && (
            <Card
              title={isAr ? 'وثائق الأصل (خزينة الشركة)' : 'Asset Documents (Document Vault)'}
              action={
                permissions.canManage && (
                  <Button size="sm" onClick={() => setDocOpen(true)}>
                    + {isAr ? 'رفع وثيقة' : 'Upload Document'}
                  </Button>
                )
              }
            >
              <Table
                tableId="asset-detail-documents"
                userId={user.userId}
                columns={[
                  {
                    key: 'docType',
                    header: 'Type',
                    filterType: 'select',
                    filterValue: (d) => d.docType,
                    sortValue: (d) => d.docType,
                    render: (d) => d.docType,
                  },
                  {
                    key: 'title',
                    header: 'Title / File',
                    filterType: 'text',
                    sortValue: (d) => `${d.title} ${d.originalName}`,
                    render: (d) => (
                      <div>
                        <div style={{ fontWeight: 600 }}>{d.title}</div>
                        <div className={styles.mutedText}>{d.originalName}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'provider',
                    header: 'Provider',
                    filterType: 'select',
                    filterValue: (d) => d.provider,
                    sortValue: (d) => d.provider,
                    render: (d) => d.provider,
                  },
                  {
                    key: 'uploadedAtUtc',
                    header: 'Size & Date',
                    filterType: 'date',
                    sortType: 'date',
                    sortValue: (d) => d.uploadedAtUtc,
                    render: (d) => `${Math.round(d.sizeBytes / 1024)} KB · ${formatDateShort(d.uploadedAtUtc)}`,
                  },
                  {
                    key: 'actions',
                    header: 'Actions',
                    sortable: false,
                    filterType: 'none',
                    render: (d) => (
                      <div className={styles.iconActionGroup}>
                        <a
                          href={resolveServerUrl(d.downloadUrl || `/api/v1/assets/documents/${encodeURIComponent(d.id)}/download`)}
                          download={d.originalName}
                          className={styles.iconActionBtn}
                          title={isAr ? 'تنزيل' : 'Download'}
                          aria-label={isAr ? `تنزيل ${d.originalName}` : `Download ${d.originalName}`}
                        >
                          <Download size={15} aria-hidden="true" />
                        </a>
                        {permissions.canManage && (
                          <button
                            type="button"
                            className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
                            title={isAr ? 'حذف' : 'Delete'}
                            aria-label={isAr ? `حذف ${d.originalName}` : `Delete ${d.originalName}`}
                            onClick={() => setConfirmDelete({ kind: 'document', id: d.id, label: d.originalName })}
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    ),
                  },
                ]}
                rows={documents}
                rowKey={(d) => d.id}
                emptyText={isAr ? 'لا توجد وثائق مرفوعة.' : 'No documents uploaded for this asset.'}
              />
            </Card>
          )}

          {tab === 'activity' && (
            <Card title={isAr ? 'سجل نشاط الأصل' : 'Asset Activity History'}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {activities.map((act) => (
                  <div
                    key={act.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      borderBottom: '1px solid var(--color-border)',
                      paddingBottom: 8,
                      fontSize: 13,
                    }}
                  >
                    <div>
                      <strong>{act.action}</strong> — {act.summary}
                      <div className={styles.mutedText}>{act.actorName} ({act.actorRole})</div>
                    </div>
                    <span className={styles.mutedText}>{act.createdAtUtc.slice(0, 16).replace('T', ' ')}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>

        {/* Sticky Right Summary Panel */}
        <aside className={styles.sidePanel}>
          <Card title={isAr ? 'ملخص الحالة والعهدة' : 'Status & Active Custody'}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className={styles.actionsRow}>
                <span className={styles.statusBadge} style={assetBadgeStyle(statusColorToken(asset.status))}>
                  {asset.status}
                </span>
                <span className={styles.statusBadge} style={assetBadgeStyle(asset.warrantyColorToken)}>
                  {warrantyLabel(asset.warrantyStatus, asset.daysToWarrantyExpiry, lang)}
                </span>
                {asset.missingBill && (
                  <span className={styles.statusBadge} style={assetBadgeStyle('red')}>Missing Bill</span>
                )}
                {asset.missingOracle && (
                  <span className={styles.statusBadge} style={assetBadgeStyle('amber')}>Missing Oracle</span>
                )}
              </div>

              <div>
                <div className={styles.mutedText}>{isAr ? 'المشروع والموقع' : 'Project & Location'}</div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>
                  {asset.projectName || '—'} {asset.locationName ? `· ${asset.locationName}` : ''}
                </div>
              </div>

              {permissions.canViewCustodian && activeCustody && (
                <div style={{ padding: 10, borderRadius: 8, backgroundColor: 'var(--color-surface-subtle)', border: '1px solid var(--color-border)' }}>
                  <div className={styles.mutedText}>{isAr ? 'المستلم الأساسي (TDC)' : 'Primary Custodian (TDC)'}</div>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{activeCustody.primaryEmployeeName}</div>
                  <div className={styles.mutedText}>
                    {activeCustody.primaryEmployeeCode || ''} · {activeCustody.handoverNumber}
                  </div>
                  {activeCustody.secondaryEmployeeName && (
                    <div style={{ marginTop: 8 }}>
                      <div className={styles.mutedText}>{isAr ? 'المستلم الفرعي' : 'Secondary Custodian'}</div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {activeCustody.secondaryEmployeeName} ({activeCustody.secondaryEmployeeType})
                      </div>
                      {activeCustody.secondaryContractorName && (
                        <div className={styles.mutedText}>{activeCustody.secondaryContractorName}</div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </Card>

          <Card title={isAr ? 'رمز الاستجابة السريعة QR' : 'Asset QR Code'}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <QrCodeMatrix value={qrUrl} size={136} label={`QR ${asset.tag}`} />
              <div className={styles.mutedText} style={{ textAlign: 'center' }}>
                {asset.qrDisabled
                  ? isAr
                    ? 'معطّل حالياً'
                    : 'QR Disabled for external scans'
                  : `${isAr ? 'عدد مرات المسح:' : 'Total scans:'} ${asset.qrScanCount}`}
              </div>
              <div className={styles.actionsRow}>
                <Button size="sm" variant="secondary" onClick={() => setQrPrintOpen(true)}>
                  <QrCode size={14} /> {isAr ? 'طباعة' : 'Print'}
                </Button>
                {permissions.canManageQr && (
                  <>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleRegenerateQr()}>
                      {isAr ? 'توليد جديد' : 'Regenerate'}
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleToggleQr()}>
                      {asset.qrDisabled ? (isAr ? 'تفعيل' : 'Enable') : isAr ? 'تعطيل' : 'Disable'}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </Card>
        </aside>
      </div>

      {/* Add Service Modal */}
      <Modal open={svcOpen} onClose={() => setSvcOpen(false)} size="lg" title={isAr ? 'إضافة سجل صيانة' : 'Add Repair / Service Entry'}>
        <form onSubmit={handleAddService} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div className={styles.grid2}>
            <TextField id="svc-date" type="date" label="Service Date" value={svcDate} onChange={(e) => setSvcDate(e.target.value)} required />
            <SelectField
              id="svc-type"
              label="Service Type"
              value={svcType}
              onChange={(e) => setSvcType(e.target.value as AssetServiceDTO['serviceType'])}
            >
              <option value="repair">Repair</option>
              <option value="maintenance">Maintenance</option>
              <option value="upgrade">Upgrade</option>
              <option value="inspection">Inspection</option>
            </SelectField>
            <TextField id="svc-vendor" label="Vendor / Workshop" value={svcVendor} onChange={(e) => setSvcVendor(e.target.value)} />
            <TextField id="svc-inv" label="Service Invoice #" value={svcInvoice} onChange={(e) => setSvcInvoice(e.target.value)} />
          </div>
          <TextField id="svc-summary" label="Summary" value={svcSummary} onChange={(e) => setSvcSummary(e.target.value)} required />
          <TextField id="svc-labor" type="number" step="0.01" label="Labor Cost" value={svcLaborCost} onChange={(e) => setSvcLaborCost(e.target.value)} />

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <strong style={{ fontSize: 13 }}>Spare Parts</strong>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setSvcParts((p) => [...p, { name: '', partNumber: '', qty: 1, unitCost: 0 }])}
              >
                + Add Part
              </Button>
            </div>
            {svcParts.map((part, idx) => (
              <div key={idx} className={styles.grid3} style={{ marginBottom: 6 }}>
                <TextField
                  id={`sp-n-${idx}`}
                  label="Part Name"
                  value={part.name}
                  onChange={(e) => setSvcParts((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
                />
                <TextField
                  id={`sp-q-${idx}`}
                  type="number"
                  label="Qty"
                  value={String(part.qty)}
                  onChange={(e) => setSvcParts((prev) => prev.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) || 1 } : x)))}
                />
                <TextField
                  id={`sp-c-${idx}`}
                  type="number"
                  step="0.01"
                  label="Unit Cost"
                  value={String(part.unitCost ?? 0)}
                  onChange={(e) => setSvcParts((prev) => prev.map((x, i) => (i === idx ? { ...x, unitCost: Number(e.target.value) || 0 } : x)))}
                />
              </div>
            ))}
          </div>

          <TextAreaField id="svc-notes" label="Notes" value={svcNotes} onChange={(e) => setSvcNotes(e.target.value)} />
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Receipt Attachment (max 2 MB)</label>
            <input type="file" onChange={(e) => setSvcFile(e.target.files?.[0] || null)} />
          </div>
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setSvcOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>Save Service Record</Button>
          </div>
        </form>
      </Modal>

      {/* Upload Document Modal */}
      <Modal open={docOpen} onClose={() => setDocOpen(false)} title={isAr ? 'رفع وثيقة أصل' : 'Upload Asset Document'}>
        <form onSubmit={handleUploadDoc} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <SelectField id="doc-type" label="Document Type" value={docType} onChange={(e) => setDocType(e.target.value as AssetDocumentType)}>
            <option value="invoice">Invoice / Bill</option>
            <option value="warranty">Warranty Certificate</option>
            <option value="handover_signed">Signed Handover Copy</option>
            <option value="repair_receipt">Repair Receipt</option>
            <option value="photo">Asset Photo</option>
            <option value="other">Other</option>
          </SelectField>
          <TextField id="doc-title" label="Title" value={docTitle} onChange={(e) => setDocTitle(e.target.value)} />
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>File (max 2 MB)</label>
            <input type="file" required onChange={(e) => setDocFile(e.target.files?.[0] || null)} />
          </div>
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setDocOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !docFile}>Upload</Button>
          </div>
        </form>
      </Modal>

      {/* Dispose Modal */}
      <Modal open={disposeOpen} onClose={() => setDisposeOpen(false)} title={`Dispose ${asset.tag}`}>
        <form onSubmit={handleDispose} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <TextAreaField
            id="det-dispose-reason"
            label="Disposal Reason (required)"
            value={disposeReason}
            onChange={(e) => setDisposeReason(e.target.value)}
            required
          />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setDisposeOpen(false)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={busy}>Confirm Dispose</Button>
          </div>
        </form>
      </Modal>

      {/* Confirm Delete Service / Document Modal */}
      <Modal
        open={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        title={isAr ? 'تأكيد الحذف' : 'Confirm Delete'}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            {confirmDelete
              ? isAr
                ? `هل أنت متأكد من حذف "${confirmDelete.label}"؟`
                : `Are you sure you want to delete "${confirmDelete.label}"?`
              : ''}
          </p>
          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setConfirmDelete(null)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void handleConfirmedDelete()}>
              {busy ? (isAr ? 'جارٍ الحذف...' : 'Deleting...') : isAr ? 'حذف' : 'Delete'}
            </Button>
          </div>
        </div>
      </Modal>

      <QrLabelPrintModal
        open={qrPrintOpen}
        onClose={() => setQrPrintOpen(false)}
        items={[{ id: asset.id, tag: asset.tag, brand: asset.brand, model: asset.model, description: asset.description, qrToken: asset.qrToken }]}
        companyName={company?.name}
        lang={lang}
      />
    </div>
  );
}
