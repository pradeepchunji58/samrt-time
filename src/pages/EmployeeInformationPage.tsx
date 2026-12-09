import { useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Printer,
  Download,
  CheckCircle,
  XCircle,
  FileText,
  User,
} from 'lucide-react';
import { Button } from '../components/ui/Button';
import { EmployeeAvatar } from '../components/EmployeeAvatar';
import { SharedDocumentViewer } from '../components/SharedDocumentViewer';
import type { EmployeeDTO, Principal } from '../types/api';

interface EmployeeInformationPageProps {
  employee: EmployeeDTO;
  user: Principal;
  lang?: 'en' | 'ar';
  onClose: () => void;
  onApprove?: (employeeId: string, comment?: string) => void;
  onReject?: (employeeId: string, comment?: string) => void;
  onUpdateEmployee?: (employeeId: string, patch: Partial<EmployeeDTO>) => Promise<void>;
}

export function EmployeeInformationPage({
  employee,
  user,
  lang = 'en',
  onClose,
  onApprove,
  onReject,
  onUpdateEmployee,
}: EmployeeInformationPageProps) {
  const [selectedDoc, setSelectedDoc] = useState<{ name: string; url: string; mimeType: string } | null>(null);
  const [isInfoFullscreen, setIsInfoFullscreen] = useState(false);
  const [reviewComment, setReviewComment] = useState('');
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState({
    fullName: employee.fullName,
    jobTitle: employee.jobTitle || '',
    department: employee.department || '',
    mobile: employee.mobile || '',
  });

  const isAr = lang === 'ar';
  const isHrOrAdmin = user.role === 'SuperAdmin' || user.role === 'ProjectAdmin' || user.role === 'Manager';

  const empAny = employee as any;
  const docTiles = [
    { key: 'iqama', name: 'Iqama / National ID', status: empAny.iqamaNumber || employee.nationalId ? 'Uploaded' : 'Missing', expiry: empAny.iqamaExpiry || 'N/A', size: '1.2 MB', url: employee.processedPhotoUrl },
    { key: 'passport', name: 'Passport', status: empAny.passportNumber ? 'Uploaded' : 'Missing', expiry: empAny.passportExpiry || 'N/A', size: '2.4 MB', url: employee.processedPhotoUrl },
    { key: 'contract', name: 'Employment Contract', status: 'Uploaded', expiry: '2027-12-31', size: '850 KB', url: employee.processedPhotoUrl },
    { key: 'driving', name: 'Driving Licence', status: 'Uploaded', expiry: '2026-06-15', size: '540 KB', url: employee.processedPhotoUrl },
    { key: 'certificate', name: 'Professional Certificates', status: 'Uploaded', expiry: 'N/A', size: '3.1 MB', url: employee.processedPhotoUrl },
  ];

  function toggleInfoFullscreen() {
    setIsInfoFullscreen(!isInfoFullscreen);
  }

  function handleExplicitDownload() {
    if (!selectedDoc?.url) return;
    const a = document.createElement('a');
    a.href = selectedDoc.url;
    a.download = selectedDoc.name || 'document.pdf';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  async function handleSaveEdit() {
    if (onUpdateEmployee) {
      await onUpdateEmployee(employee.id, editForm);
    }
    setEditing(false);
  }

  return (
    <div
      style={{
        position: isInfoFullscreen ? 'fixed' : 'absolute',
        inset: isInfoFullscreen ? 0 : undefined,
        zIndex: isInfoFullscreen ? 9998 : 99,
        backgroundColor: 'var(--color-canvas)',
        display: 'flex',
        flexDirection: 'column',
        height: isInfoFullscreen ? '100vh' : '90vh',
        width: isInfoFullscreen ? '100vw' : '90vw',
        maxWidth: isInfoFullscreen ? 'none' : 1200,
        maxHeight: isInfoFullscreen ? 'none' : 850,
        margin: isInfoFullscreen ? 0 : 'auto',
        top: isInfoFullscreen ? 0 : '5vh',
        left: isInfoFullscreen ? 0 : '5vw',
        borderRadius: isInfoFullscreen ? 0 : 'var(--radius-lg)',
        boxShadow: 'var(--color-shadow-panel)',
        overflow: 'hidden',
        border: '1px solid var(--color-border)',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '16px 24px',
          backgroundColor: 'var(--color-surface)',
          borderBottom: '1px solid var(--color-border)',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <EmployeeAvatar
            name={employee.fullName}
            photoUrl={employee.processedPhotoUrl}
            photoStatus={employee.photoStatus}
            size="lg"
          />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--color-text)', margin: 0 }}>
                {employee.fullName}
              </h2>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: 9999,
                  backgroundColor: employee.active ? 'var(--color-success-soft)' : 'var(--color-surface-subtle)',
                  color: employee.active ? 'var(--color-success)' : 'var(--color-text-muted)',
                }}
              >
                {employee.active ? (isAr ? 'نشط' : 'Active') : (isAr ? 'غير نشط' : 'Inactive')}
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', display: 'flex', gap: 12, marginTop: 4 }}>
              <span>ID: {employee.employeeCode}</span>
              <span>Project: {employee.assignedProjectIds?.[0] || 'General'}</span>
              <span>Role: {employee.role}</span>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button variant="secondary" size="sm" onClick={() => window.print()} style={{ display: 'flex', gap: 4 }}>
            <Printer size={14} />
            <span>{isAr ? 'طباعة' : 'Print'}</span>
          </Button>

          <Button variant="secondary" size="sm" onClick={toggleInfoFullscreen} style={{ display: 'flex', gap: 4 }}>
            {isInfoFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            <span>{isInfoFullscreen ? (isAr ? 'تصغير' : 'Exit Fullscreen') : (isAr ? 'ملء الشاشة' : 'Fullscreen')}</span>
          </Button>

          <Button variant="secondary" size="sm" onClick={onClose}>
            {isAr ? 'إغلاق' : 'Close'}
          </Button>
        </div>
      </div>

      {/* Main split view: Left details + Right preview */}
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden', flexWrap: 'wrap' }}>
        {/* Left Side: Details & Document Tiles */}
        <div
          style={{
            flex: '1 1 420px',
            overflowY: 'auto',
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
            borderRight: '1px solid var(--color-border)',
            backgroundColor: 'var(--color-canvas)',
          }}
        >
          {/* Details Card */}
          <div style={{ padding: 20, backgroundColor: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--color-text)', display: 'flex', gap: 6, alignItems: 'center' }}>
                <User size={16} />
                <span>{isAr ? 'البيانات الشخصية والوظيفة' : 'Personal & Job Details'}</span>
              </span>
              {isHrOrAdmin && !editing && (
                <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                  {isAr ? 'تعديل' : 'Edit'}
                </Button>
              )}
            </div>

            {editing ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>Full Name</label>
                  <input
                    type="text"
                    value={editForm.fullName}
                    onChange={(e) => setEditForm({ ...editForm, fullName: e.target.value })}
                    style={{ width: '100%', padding: 6, borderRadius: 4, border: '1px solid var(--color-border)' }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>Job Title</label>
                  <input
                    type="text"
                    value={editForm.jobTitle}
                    onChange={(e) => setEditForm({ ...editForm, jobTitle: e.target.value })}
                    style={{ width: '100%', padding: 6, borderRadius: 4, border: '1px solid var(--color-border)' }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>Department</label>
                  <input
                    type="text"
                    value={editForm.department}
                    onChange={(e) => setEditForm({ ...editForm, department: e.target.value })}
                    style={{ width: '100%', padding: 6, borderRadius: 4, border: '1px solid var(--color-border)' }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>Mobile</label>
                  <input
                    type="text"
                    value={editForm.mobile}
                    onChange={(e) => setEditForm({ ...editForm, mobile: e.target.value })}
                    style={{ width: '100%', padding: 6, borderRadius: 4, border: '1px solid var(--color-border)' }}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <Button variant="primary" size="sm" onClick={handleSaveEdit}>Save</Button>
                  <Button variant="secondary" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, fontSize: 13 }}>
                <div>
                  <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: 11 }}>Email</span>
                  <span style={{ fontWeight: 500 }}>{employee.email || 'N/A'}</span>
                </div>
                <div>
                  <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: 11 }}>Mobile</span>
                  <span style={{ fontWeight: 500 }}>{employee.mobile || 'N/A'}</span>
                </div>
                <div>
                  <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: 11 }}>Job Title</span>
                  <span style={{ fontWeight: 500 }}>{employee.jobTitle || 'N/A'}</span>
                </div>
                <div>
                  <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: 11 }}>Department</span>
                  <span style={{ fontWeight: 500 }}>{employee.department || 'N/A'}</span>
                </div>
                <div>
                  <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: 11 }}>Nationality</span>
                  <span style={{ fontWeight: 500 }}>{empAny.nationality || 'N/A'}</span>
                </div>
                <div>
                  <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: 11 }}>Iqama / ID</span>
                  <span style={{ fontWeight: 500 }}>{employee.nationalId || empAny.iqamaNumber || 'N/A'}</span>
                </div>
              </div>
            )}
          </div>

          {/* Document Tiles Section */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h3 style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-text)', margin: 0 }}>
              {isAr ? 'مستندات الموظف' : 'Employee Documents'}
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
              {docTiles.map((doc) => {
                const isSelected = selectedDoc?.name === doc.name;
                return (
                  <div
                    key={doc.key}
                    onClick={() => setSelectedDoc({ name: doc.name, url: doc.url || employee.processedPhotoUrl || '', mimeType: 'application/pdf' })}
                    style={{
                      padding: 12,
                      borderRadius: 'var(--radius-md)',
                      border: isSelected ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
                      backgroundColor: isSelected ? 'var(--color-primary-soft)' : 'var(--color-surface)',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      transition: 'border-color 0.15s ease',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <FileText size={16} style={{ color: 'var(--color-primary)' }} />
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 600,
                          padding: '1px 6px',
                          borderRadius: 4,
                          backgroundColor: doc.status === 'Uploaded' ? 'var(--color-success-soft)' : 'var(--color-warning-soft)',
                          color: doc.status === 'Uploaded' ? 'var(--color-success)' : 'var(--color-warning)',
                        }}
                      >
                        {doc.status}
                      </span>
                    </div>
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text)' }}>{doc.name}</span>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--color-text-muted)' }}>
                      <span>Exp: {doc.expiry}</span>
                      <span>{doc.size}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Review actions if pending */}
          {isHrOrAdmin && (employee.photoStatus === 'pending_hr' || employee.photoStatus === 'needs_review') && (
            <div style={{ padding: 16, backgroundColor: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{isAr ? 'مراجعة صورة الموظف' : 'Photo Review Action'}</span>
              <input
                type="text"
                placeholder={isAr ? 'سبب الرفض أو الملاحظات...' : 'Review comment (optional)...'}
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                style={{ width: '100%', padding: 8, borderRadius: 4, border: '1px solid var(--color-border)', fontSize: 13 }}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => onApprove && onApprove(employee.id, reviewComment)}
                  style={{ display: 'flex', gap: 4, backgroundColor: 'var(--color-success)', color: '#fff' }}
                >
                  <CheckCircle size={14} />
                  <span>{isAr ? 'موافقة' : 'Approve'}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onReject && onReject(employee.id, reviewComment)}
                  style={{ display: 'flex', gap: 4, color: 'var(--color-danger)' }}
                >
                  <XCircle size={14} />
                  <span>{isAr ? 'رفض' : 'Reject'}</span>
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Right Side: Preview Pane */}
        <div
          style={{
            flex: '1 1 420px',
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: 'var(--color-canvas)',
            position: 'relative',
          }}
        >
          {selectedDoc ? (
            <div style={{ display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 16px', background: 'var(--color-surface)', borderBottom: '1px solid var(--color-border)' }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>Preview: {selectedDoc.name}</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Button variant="secondary" size="sm" onClick={handleExplicitDownload} style={{ display: 'flex', gap: 4 }}>
                    <Download size={13} />
                    <span>Download</span>
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setSelectedDoc(null)}>
                    Clear
                  </Button>
                </div>
              </div>
              <div style={{ flex: 1, position: 'relative', minHeight: 450 }}>
                <SharedDocumentViewer
                  url={selectedDoc.url}
                  fileName={selectedDoc.name}
                  mimeType={selectedDoc.mimeType}
                  isOpen={true}
                  onClose={() => setSelectedDoc(null)}
                  onDownload={handleExplicitDownload}
                  lang={lang}
                />
              </div>
            </div>
          ) : (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                height: '100%',
                padding: 32,
                color: 'var(--color-text-muted)',
                textAlign: 'center',
                gap: 12,
              }}
            >
              <FileText size={48} strokeWidth={1.5} style={{ opacity: 0.4 }} />
              <h4 style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-text)', margin: 0 }}>
                {isAr ? 'ملخص الموظف ومعاينة المستندات' : 'Employee Summary & Document Preview'}
              </h4>
              <p style={{ fontSize: 13, maxWidth: 320, margin: 0 }}>
                {isAr
                  ? 'انقر على أي بطاقة مستند على اليسار لعرضه مباشرة هنا دون تحميل تلقائي.'
                  : 'Click any document tile on the left to preview it here instantly without automatic downloading.'}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
