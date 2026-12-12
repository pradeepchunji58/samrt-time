import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Upload, FileText } from 'lucide-react';
import { api, fileToBase64 } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { StatusText } from '../../components/ui/StatusText';
import { Table, type Column } from '../../components/ui/Table';
import type { Lang } from '../../i18n/translations';
import type { MyDocumentEntryDTO, MyDocumentsOverviewDTO } from '../../types/api';
import styles from '../Pages.module.css';

interface Props {
  lang: Lang;
}

const DOC_TYPE_OPTIONS = [
  { value: 'id_document', labelEn: 'National ID / Iqama / Passport', labelAr: 'الهوية الوطنية / الإقامة / الجواز' },
  { value: 'contract', labelEn: 'Employment Contract', labelAr: 'عقد العمل' },
  { value: 'certificate', labelEn: 'Certificate / Qualification', labelAr: 'الشهادة / المؤهل' },
  { value: 'medical', labelEn: 'Medical Report / Fitness', labelAr: 'تقرير طبي' },
  { value: 'other', labelEn: 'Other Personal Document', labelAr: 'مستند آخر' },
];

export function MyDocumentsPage({ lang }: Props) {
  const [overview, setOverview] = useState<MyDocumentsOverviewDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [docType, setDocType] = useState('id_document');
  const [selectedFile, setSelectedFile] = useState<{
    originalName: string;
    mimeType: string;
    dataBase64: string;
  } | null>(null);
  const [uploading, setUploading] = useState(false);

  // Protected document preview state
  const [previewDoc, setPreviewDoc] = useState<MyDocumentEntryDTO | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.myDocuments();
      setOverview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load your documents');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    if (!previewDoc) {
      setPreviewBlobUrl(null);
      return;
    }
    let cancelled = false;
    let objUrl: string | null = null;
    api
      .fetchProtectedBlob(previewDoc.url)
      .then((blob) => {
        if (cancelled) return;
        objUrl = URL.createObjectURL(blob);
        setPreviewBlobUrl(objUrl);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load document');
      });
    return () => {
      cancelled = true;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [previewDoc]);

  async function handleFileSelect(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) {
      setError('File size must be 2 MB or less.');
      return;
    }
    const base64 = await fileToBase64(f);
    setSelectedFile({
      originalName: f.name,
      mimeType: f.type || 'application/pdf',
      dataBase64: base64,
    });
  }

  async function handleUpload(e: FormEvent) {
    e.preventDefault();
    if (!selectedFile) {
      setError('Select a PDF or image file first.');
      return;
    }
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      await api.uploadMyDocument({
        docType,
        originalName: selectedFile.originalName,
        mimeType: selectedFile.mimeType,
        dataBase64: selectedFile.dataBase64,
      });
      setSelectedFile(null);
      setNotice(lang === 'ar' ? 'تم رفع المستند بنجاح.' : 'Document uploaded securely to your vault.');
      await loadDocuments();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  const columns: Column<MyDocumentEntryDTO>[] = [
    { key: 'type', header: lang === 'ar' ? 'النوع' : 'Document Type', filterType: 'select', render: (d) => d.docType },
    { key: 'name', header: lang === 'ar' ? 'اسم الملف' : 'File Name', filterType: 'text', render: (d) => d.originalName },
    {
      key: 'size',
      header: lang === 'ar' ? 'الحجم' : 'Size',
      numeric: true,
      sortType: 'number',
      sortValue: (d) => d.sizeBytes,
      filterType: 'text',
      filterValue: (d) => `${Math.max(1, Math.round(d.sizeBytes / 1024))} KB`,
      render: (d) => <span className={styles.monoCell}>{Math.max(1, Math.round(d.sizeBytes / 1024))} KB</span>,
    },
    {
      key: 'date',
      header: lang === 'ar' ? 'تاريخ الرفع' : 'Uploaded',
      sortType: 'date',
      sortValue: (d) => d.uploadedAtUtc,
      filterType: 'date',
      filterValue: (d) => d.uploadedAtUtc,
      render: (d) => <span className={styles.monoCell}>{d.uploadedAtUtc.slice(0, 10)}</span>,
    },
    {
      key: 'status',
      header: lang === 'ar' ? 'حالة المراجعة' : 'Review Status',
      filterType: 'select',
      filterValue: (d) => d.reviewStatus.toUpperCase(),
      render: (d) => (
        <StatusText
          tone={d.reviewStatus === 'approved' ? 'success' : d.reviewStatus === 'rejected' ? 'danger' : 'warning'}
          label={d.reviewStatus.toUpperCase()}
        />
      ),
    },
    {
      key: 'comment',
      header: lang === 'ar' ? 'ملاحظات HR' : 'HR Comment',
      render: (d) => d.reviewComment || '—',
    },
    {
      key: 'actions',
      header: lang === 'ar' ? 'عرض' : 'Preview',
      sortable: false,
      filterType: 'none',
      render: (d) => (
        <Button type="button" size="sm" variant="secondary" onClick={() => setPreviewDoc(d)}>
          <FileText size={14} />
          <span>{lang === 'ar' ? 'عرض' : 'View'}</span>
        </Button>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      {overview && overview.requiredDocuments.length > 0 && (
        <Card title={lang === 'ar' ? 'المستندات المطلوبة' : 'Required Documents Checklist'}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
            {overview.requiredDocuments.map((reqDoc) => (
              <div
                key={reqDoc.kind}
                style={{
                  padding: 'var(--space-3)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-border)',
                  backgroundColor: 'var(--color-surface-subtle)',
                  minWidth: 210,
                  flex: '1 1 210px',
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 13 }}>
                  {lang === 'ar' ? reqDoc.labelAr : reqDoc.label}
                  {reqDoc.required ? ' *' : ''}
                </div>
                <div style={{ marginTop: 4 }}>
                  <StatusText
                    tone={reqDoc.uploaded ? 'success' : reqDoc.required ? 'danger' : 'neutral'}
                    label={reqDoc.uploaded ? 'Uploaded' : reqDoc.required ? 'Missing (Required)' : 'Optional'}
                  />
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card title={lang === 'ar' ? 'رفع مستند جديد' : 'Upload Personal Document (max 2 MB)'}>
        <form onSubmit={handleUpload} style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'flex-end' }}>
          <div style={{ minWidth: 220, flex: '1 1 220px' }}>
            <SelectField
              id="my-doc-type"
              label={lang === 'ar' ? 'نوع المستند' : 'Document Type'}
              value={docType}
              onChange={(e) => setDocType(e.target.value)}
            >
              {DOC_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {lang === 'ar' ? opt.labelAr : opt.labelEn}
                </option>
              ))}
            </SelectField>
          </div>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 14px',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-border-strong)',
              backgroundColor: 'var(--color-surface-subtle)',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
              minHeight: 38,
            }}
          >
            <input
              type="file"
              accept="image/*,application/pdf"
              style={{ display: 'none' }}
              onChange={(e) => void handleFileSelect(e)}
            />
            <Upload size={15} />
            <span>
              {selectedFile
                ? selectedFile.originalName
                : lang === 'ar'
                  ? 'اختر ملف (PDF / صورة)'
                  : 'Choose PDF / Image'}
            </span>
          </label>
          <Button type="submit" disabled={uploading || !selectedFile}>
            {uploading ? 'Uploading...' : lang === 'ar' ? 'رفع إلى الأرشيف' : 'Upload Document'}
          </Button>
        </form>
      </Card>

      <Card title={lang === 'ar' ? 'مستنداتي المرفوعة' : 'My Uploaded Documents'}>
        {loading && !overview ? (
          <div style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>Loading documents...</div>
        ) : (
          <Table
            tableId="my-documents"
            columns={columns}
            rows={overview?.documents || []}
            rowKey={(d) => d.id}
            emptyText={lang === 'ar' ? 'لم ترفع أي مستندات شخصية بعد.' : 'No personal documents uploaded yet.'}
          />
        )}
      </Card>

      <Modal
        open={Boolean(previewDoc)}
        onClose={() => setPreviewDoc(null)}
        size="lg"
        title={previewDoc?.originalName || 'Document Preview'}
        subtitle={previewDoc ? `${previewDoc.docType} · ${previewDoc.reviewStatus.toUpperCase()}` : undefined}
      >
        {!previewBlobUrl ? (
          <div style={{ padding: 'var(--space-5)', textAlign: 'center', color: 'var(--color-text-secondary)' }}>
            Loading secure preview...
          </div>
        ) : previewDoc?.mimeType.startsWith('image/') ? (
          <img
            src={previewBlobUrl}
            alt={previewDoc.originalName}
            style={{ width: '100%', maxHeight: '70vh', objectFit: 'contain' }}
          />
        ) : (
          <iframe
            title={previewDoc?.originalName || 'Document'}
            src={previewBlobUrl}
            style={{ width: '100%', height: '66vh', border: '1px solid var(--color-border)' }}
          />
        )}
      </Modal>
    </div>
  );
}
