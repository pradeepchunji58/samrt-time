import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { Eye, FileText, Upload } from 'lucide-react';
import { MobileApiClient, MobileClientError } from '../client';
import { MOBILE_STRINGS } from '../strings';
import type { MobileThemeTokens } from '../tokens';
import type { MobileDocumentsDTO, MobileLang } from '../types';

interface Props {
  client: MobileApiClient;
  baseUrl: string;
  token: string;
  tokens: MobileThemeTokens;
  lang: MobileLang;
}

export function DocumentsScreen({ client, baseUrl, token, tokens, lang }: Props) {
  const s = MOBILE_STRINGS[lang];
  const [data, setData] = useState<MobileDocumentsDTO | null>(null);
  const [docKind, setDocKind] = useState('id_document');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ name: string; mimeType: string; url: string } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await client.documents();
      setData(res);
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Unable to load documents');
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);

  async function handleFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      await client.uploadDocument({
        kind: docKind,
        originalName: file.name,
        mimeType: file.type || 'application/pdf',
        dataBase64: btoa(bin),
      });
      await load();
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  }

  async function openPreview(docUrl: string, name: string, mimeType: string) {
    setError(null);
    try {
      const cleanBase = baseUrl.replace(/\/+$/, '');
      const res = await fetch(`${cleanBase}${docUrl}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'x-mobile-emulator': '1',
        },
      });
      if (!res.ok) throw new Error(`Preview failed (${res.status})`);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      setPreview({ name, mimeType: blob.type || mimeType, url: objUrl });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview unavailable');
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14 }}>
      <div
        style={{
          background: tokens.surface,
          border: `1px solid ${tokens.border}`,
          borderRadius: tokens.radiusCard,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <select
          value={docKind}
          onChange={(e) => setDocKind(e.target.value)}
          style={{
            minHeight: tokens.controlHeight,
            borderRadius: tokens.radiusButton,
            border: `1px solid ${tokens.border}`,
            background: tokens.bg,
            color: tokens.text,
            padding: '0 10px',
            fontSize: tokens.fontSizeBase,
          }}
        >
          <option value="id_document">National ID / Iqama / Passport</option>
          <option value="driving_license">Driving License</option>
          <option value="certificate">Certificate</option>
          <option value="contract">Contract</option>
        </select>
        <label
          style={{
            minHeight: tokens.controlHeight,
            borderRadius: tokens.radiusButton,
            background: tokens.primary,
            color: tokens.primaryText,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            fontWeight: 600,
            fontSize: 13,
            cursor: busy ? 'not-allowed' : 'pointer',
          }}
        >
          <Upload size={15} />
          <span>{s.uploadDocument}</span>
          <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden disabled={busy} onChange={(e) => void handleFileUpload(e)} />
        </label>
      </div>

      {error && (
        <div
          style={{
            fontSize: 12,
            color: tokens.danger,
            border: `1px solid ${tokens.danger}`,
            borderRadius: 10,
            padding: '8px 10px',
          }}
        >
          {error}
        </div>
      )}

      {data?.requiredDocuments.map((req) => (
        <div
          key={req.kind}
          style={{
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            borderRadius: 12,
            padding: '10px 12px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 12,
          }}
        >
          <span style={{ color: tokens.text, fontWeight: 600 }}>
            {lang === 'ar' ? req.labelAr : req.label}
          </span>
          <span style={{ color: req.uploaded ? tokens.success : tokens.warning, fontWeight: 600 }}>
            {req.uploaded ? (lang === 'ar' ? 'مرفوع' : 'Uploaded') : (lang === 'ar' ? 'مطلوب' : 'Missing')}
          </span>
        </div>
      ))}

      {(data?.documents ?? []).map((doc) => (
        <div
          key={doc.id}
          style={{
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            borderRadius: 12,
            padding: 12,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: tokens.text }}>
              <FileText size={14} color={tokens.primary} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{doc.originalName}</span>
            </div>
            <div style={{ fontSize: 11, color: tokens.textMuted }}>
              {doc.docType} · {Math.max(1, Math.round(doc.sizeBytes / 1024))} KB · {doc.reviewStatus}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void openPreview(doc.url, doc.originalName, doc.mimeType)}
            style={{
              minHeight: 34,
              padding: '0 10px',
              borderRadius: 8,
              border: `1px solid ${tokens.border}`,
              background: tokens.bg,
              color: tokens.text,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            <Eye size={13} />
            {lang === 'ar' ? 'معاينة' : 'View'}
          </button>
        </div>
      ))}

      {preview && (
        <div
          style={{
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            borderRadius: tokens.radiusCard,
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
            <strong style={{ color: tokens.text }}>{preview.name}</strong>
            <button
              type="button"
              onClick={() => setPreview(null)}
              style={{
                border: `1px solid ${tokens.border}`,
                background: tokens.bg,
                color: tokens.text,
                borderRadius: 6,
                padding: '2px 8px',
                cursor: 'pointer',
              }}
            >
              ×
            </button>
          </div>
          {preview.mimeType.startsWith('image/') ? (
            <img src={preview.url} alt={preview.name} style={{ width: '100%', maxHeight: 240, objectFit: 'contain' }} />
          ) : (
            <iframe title={preview.name} src={preview.url} style={{ width: '100%', height: 240, border: 'none' }} />
          )}
        </div>
      )}
    </div>
  );
}
