import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, ChevronLeft } from 'lucide-react';
import { Button } from './Button';
import { appPath, stripAppBasePath } from '../../config/runtime';
import type { Lang } from '../../i18n/translations';
import styles from './LayeredPage.module.css';

function readBrowserPathname(): string {
  if (typeof window === 'undefined') return '/';
  return stripAppBasePath(window.location.pathname || '/');
}

export interface LayeredSectionTab {
  id: string;
  label: string;
}

export interface LayeredSectionItem {
  id: string;
  title: string;
  summary: string;
  icon: React.ReactNode;
  status?: {
    label: string;
    tone?: 'success' | 'warning' | 'neutral';
  };
  tabs?: LayeredSectionTab[];
  hidden?: boolean;
}

export interface LayeredPageProps {
  lang: Lang;
  /** Parent breadcrumb label(s), e.g. ['Settings'] */
  parentBreadcrumbs?: Array<{ label: string; path?: string }>;
  /** Title of the top landing screen and breadcrumb node */
  pageTitle: string;
  pageSubtitle?: string;
  /** Base canonical route, e.g. '/settings/company-profile' */
  basePath: string;
  /** LocalStorage key to remember last section opened */
  storageKey: string;
  /** All section definitions shown on landing grid */
  sections: LayeredSectionItem[];
  /** Currently active section id (null = landing cards grid). Controlled or internal. */
  activeSectionId?: string | null;
  /** Initial section when URL opens directly at /:sectionId */
  initialSectionId?: string | null;
  onSectionChange?: (sectionId: string | null) => void;
  /** Active sub-tab inside currently open section */
  activeTabId?: string;
  onTabChange?: (tabId: string) => void;
  /** Render extra controls in the landing header */
  headerActions?: React.ReactNode;
  /** Render the selected section content */
  renderSection: (sectionId: string, activeTabId: string | undefined) => React.ReactNode;
  /** Dirty-state tracking & sticky save bar */
  isDirty?: boolean;
  isSaving?: boolean;
  showSaveBar?: boolean;
  saveDisabled?: boolean;
  saveLabel?: string;
  discardLabel?: string;
  onSave?: () => Promise<boolean | void> | boolean | void;
  onDiscard?: () => void;
  onNavigateRoute?: (path: string) => void;
}

type PendingNavigation =
  | { type: 'landing' }
  | { type: 'section'; sectionId: string }
  | { type: 'tab'; tabId: string }
  | { type: 'route'; path: string };

export function parseSectionFromPath(currentPath: string, basePath: string): string | null {
  const cleanCurrent = (currentPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
  const cleanBase = (basePath || '/').replace(/\/+$/, '') || '/';
  if (cleanCurrent === cleanBase) return null;
  if (cleanCurrent.startsWith(`${cleanBase}/`)) {
    const rest = cleanCurrent.slice(cleanBase.length + 1);
    const first = decodeURIComponent(rest.split('/')[0] || '');
    return first || null;
  }
  return null;
}

export const LayeredPage: React.FC<LayeredPageProps> = ({
  lang,
  parentBreadcrumbs = [],
  pageTitle,
  pageSubtitle,
  basePath,
  storageKey,
  sections,
  activeSectionId: controlledSectionId,
  initialSectionId,
  onSectionChange,
  activeTabId: controlledTabId,
  onTabChange,
  headerActions,
  renderSection,
  isDirty = false,
  isSaving = false,
  showSaveBar = false,
  saveDisabled = false,
  saveLabel,
  discardLabel,
  onSave,
  onDiscard,
  onNavigateRoute,
}) => {
  const isAr = lang === 'ar';
  const visibleSections = useMemo(() => sections.filter((s) => !s.hidden), [sections]);
  const validSectionIds = useMemo(() => new Set(visibleSections.map((s) => s.id)), [visibleSections]);

  const [internalSectionId, setInternalSectionId] = useState<string | null>(() => {
    if (initialSectionId && validSectionIds.has(initialSectionId)) return initialSectionId;
    if (typeof window !== 'undefined') {
      const fromUrl = parseSectionFromPath(readBrowserPathname(), basePath);
      if (fromUrl && validSectionIds.has(fromUrl)) return fromUrl;
    }
    return null;
  });

  const activeSectionId =
    controlledSectionId !== undefined ? controlledSectionId : internalSectionId;

  const [lastOpenedSectionId, setLastOpenedSectionId] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved && validSectionIds.has(saved) ? saved : null;
    } catch {
      return null;
    }
  });

  const activeSection = useMemo(
    () => visibleSections.find((s) => s.id === activeSectionId) ?? null,
    [visibleSections, activeSectionId],
  );

  const [internalTabMap, setInternalTabMap] = useState<Record<string, string>>({});
  const resolvedTabId = useMemo(() => {
    if (!activeSection?.tabs || activeSection.tabs.length === 0) return undefined;
    if (controlledTabId && activeSection.tabs.some((t) => t.id === controlledTabId)) {
      return controlledTabId;
    }
    const remembered = internalTabMap[activeSection.id];
    if (remembered && activeSection.tabs.some((t) => t.id === remembered)) {
      return remembered;
    }
    return activeSection.tabs[0].id;
  }, [activeSection, controlledTabId, internalTabMap]);

  const [pendingNav, setPendingNav] = useState<PendingNavigation | null>(null);

  const commitSection = useCallback(
    (nextId: string | null, pushUrl = true) => {
      if (controlledSectionId === undefined) {
        setInternalSectionId(nextId);
      }
      onSectionChange?.(nextId);
      if (nextId) {
        setLastOpenedSectionId(nextId);
        try {
          localStorage.setItem(storageKey, nextId);
        } catch {
          // ignore storage failure
        }
      }
      if (pushUrl && typeof window !== 'undefined') {
        const cleanBase = basePath.replace(/\/+$/, '') || '/';
        const nextRoute = nextId ? `${cleanBase}/${encodeURIComponent(nextId)}` : cleanBase;
        const targetUrl = appPath(nextRoute);
        if (window.location.pathname !== targetUrl) {
          window.history.pushState(null, '', targetUrl);
        }
      }
    },
    [basePath, controlledSectionId, onSectionChange, storageKey],
  );

  // Remember initial deep link if mounted directly on a section
  useEffect(() => {
    if (activeSectionId) {
      setLastOpenedSectionId(activeSectionId);
      try {
        localStorage.setItem(storageKey, activeSectionId);
      } catch {
        // ignore
      }
    }
  }, [activeSectionId, storageKey]);

  // Sync external initialSectionId changes (e.g. sidebar navigation or App router updates)
  useEffect(() => {
    if (controlledSectionId !== undefined || initialSectionId === undefined) return;
    const next = initialSectionId && validSectionIds.has(initialSectionId) ? initialSectionId : null;
    setInternalSectionId(next);
    setPendingNav(null);
  }, [initialSectionId, controlledSectionId, validSectionIds]);

  // Sync browser Back / Forward button
  useEffect(() => {
    const onPop = () => {
      const fromUrl = parseSectionFromPath(readBrowserPathname(), basePath);
      const next = fromUrl && validSectionIds.has(fromUrl) ? fromUrl : null;
      if (controlledSectionId === undefined) {
        setInternalSectionId(next);
      }
      onSectionChange?.(next);
      setPendingNav(null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [basePath, controlledSectionId, onSectionChange, validSectionIds]);

  const applyPendingNav = useCallback(
    (nav: PendingNavigation) => {
      setPendingNav(null);
      if (nav.type === 'landing') {
        commitSection(null, true);
      } else if (nav.type === 'section') {
        commitSection(nav.sectionId, true);
      } else if (nav.type === 'tab' && activeSection) {
        setInternalTabMap((prev) => ({ ...prev, [activeSection.id]: nav.tabId }));
        onTabChange?.(nav.tabId);
      } else if (nav.type === 'route') {
        onNavigateRoute?.(nav.path);
      }
    },
    [activeSection, commitSection, onNavigateRoute, onTabChange],
  );

  const attemptNavigation = useCallback(
    (nav: PendingNavigation) => {
      if (isDirty) {
        setPendingNav(nav);
        return;
      }
      applyPendingNav(nav);
    },
    [applyPendingNav, isDirty],
  );

  const handleConfirmSaveAndLeave = async () => {
    if (!pendingNav) return;
    if (onSave) {
      const ok = await onSave();
      if (ok === false) return;
    }
    applyPendingNav(pendingNav);
  };

  const handleConfirmDiscardAndLeave = () => {
    if (!pendingNav) return;
    onDiscard?.();
    applyPendingNav(pendingNav);
  };

  const BackArrowIcon = isAr ? ArrowRight : ArrowLeft;
  const CrumbChevron = isAr ? ChevronLeft : ChevronRight;

  // 1. Landing grid view
  if (!activeSection) {
    const lastSectionObj = lastOpenedSectionId
      ? visibleSections.find((s) => s.id === lastOpenedSectionId) || null
      : null;

    return (
      <div className={styles.layeredRoot} data-testid="layered-landing">
        <div className={styles.landingHeader}>
          <div className={styles.landingTitleWrap}>
            {parentBreadcrumbs.length > 0 && (
              <nav className={styles.breadcrumbNav} aria-label={isAr ? 'التنقل' : 'Breadcrumb'}>
                {parentBreadcrumbs.map((b, idx) => (
                  <React.Fragment key={b.label}>
                    {b.path && onNavigateRoute ? (
                      <button
                        type="button"
                        className={styles.breadcrumbLink}
                        onClick={() => onNavigateRoute(b.path!)}
                      >
                        {b.label}
                      </button>
                    ) : (
                      <span>{b.label}</span>
                    )}
                    <span className={styles.breadcrumbSep} aria-hidden="true">
                      <CrumbChevron size={13} />
                    </span>
                    {idx === parentBreadcrumbs.length - 1 && (
                      <span className={styles.breadcrumbCurrent}>{pageTitle}</span>
                    )}
                  </React.Fragment>
                ))}
              </nav>
            )}
            <h2 className={styles.landingTitle}>{pageTitle}</h2>
            {pageSubtitle && <p className={styles.landingSubtitle}>{pageSubtitle}</p>}
          </div>
          <div className={styles.headerActions}>
            {lastSectionObj && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => attemptNavigation({ type: 'section', sectionId: lastSectionObj.id })}
              >
                {isAr ? `متابعة: ${lastSectionObj.title}` : `Continue: ${lastSectionObj.title}`}
              </Button>
            )}
            {headerActions}
          </div>
        </div>

        <div className={styles.cardsGrid}>
          {visibleSections.map((sec) => {
            const toneClass =
              sec.status?.tone === 'success'
                ? styles.toneSuccess
                : sec.status?.tone === 'warning'
                  ? styles.toneWarning
                  : styles.toneNeutral;
            const isLast = lastOpenedSectionId === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                className={styles.sectionCard}
                data-section-id={sec.id}
                onClick={() => attemptNavigation({ type: 'section', sectionId: sec.id })}
              >
                <div className={styles.sectionCardTop}>
                  <span className={styles.cardIconBox} aria-hidden="true">
                    {sec.icon}
                  </span>
                  {sec.status?.label && (
                    <span className={`${styles.cardStatusText} ${toneClass}`}>
                      {sec.status.label}
                    </span>
                  )}
                </div>
                <div className={styles.cardTitle}>{sec.title}</div>
                <div className={styles.cardSummary}>{sec.summary}</div>
                <div className={styles.cardMetaRow}>
                  <span>{isAr ? 'فتح القسم' : 'Open section'}</span>
                  {isLast && (
                    <span className={styles.lastOpenedHint}>
                      {isAr ? 'آخر قسم مفتوح' : 'Last opened'}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // 2. Section detail view
  return (
    <div className={styles.layeredRoot} data-testid={`layered-section-${activeSection.id}`}>
      <div className={styles.detailTopBar}>
        <nav className={styles.breadcrumbNav} aria-label={isAr ? 'التنقل' : 'Breadcrumb'}>
          {parentBreadcrumbs.map((b) => (
            <React.Fragment key={b.label}>
              {b.path && onNavigateRoute ? (
                <button
                  type="button"
                  className={styles.breadcrumbLink}
                  onClick={() => attemptNavigation({ type: 'route', path: b.path! })}
                >
                  {b.label}
                </button>
              ) : (
                <span>{b.label}</span>
              )}
              <span className={styles.breadcrumbSep} aria-hidden="true">
                <CrumbChevron size={13} />
              </span>
            </React.Fragment>
          ))}
          <button
            type="button"
            className={styles.breadcrumbLink}
            onClick={() => attemptNavigation({ type: 'landing' })}
          >
            {pageTitle}
          </button>
          <span className={styles.breadcrumbSep} aria-hidden="true">
            <CrumbChevron size={13} />
          </span>
          <span className={styles.breadcrumbCurrent}>{activeSection.title}</span>
        </nav>

        <Button
          variant="secondary"
          size="sm"
          onClick={() => attemptNavigation({ type: 'landing' })}
          data-testid="layered-back-btn"
        >
          <BackArrowIcon size={14} />
          <span>{isAr ? 'رجوع' : 'Back'}</span>
        </Button>
      </div>

      <div className={styles.detailHeadingRow}>
        <div>
          <h2 className={styles.detailTitle}>{activeSection.title}</h2>
          <p className={styles.detailSubtitle}>{activeSection.summary}</p>
        </div>
        {activeSection.status?.label && (
          <span
            className={`${styles.cardStatusText} ${
              activeSection.status.tone === 'success'
                ? styles.toneSuccess
                : activeSection.status.tone === 'warning'
                  ? styles.toneWarning
                  : styles.toneNeutral
            }`}
          >
            {activeSection.status.label}
          </span>
        )}
      </div>

      {activeSection.tabs && activeSection.tabs.length > 1 && (
        <div className={styles.tabsStrip} role="tablist" aria-label={activeSection.title}>
          {activeSection.tabs.map((tab) => {
            const active = resolvedTabId === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`${styles.tabBtn} ${active ? styles.tabBtnActive : ''}`}
                onClick={() => {
                  if (tab.id !== resolvedTabId) {
                    attemptNavigation({ type: 'tab', tabId: tab.id });
                  }
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      )}

      <div className={styles.detailBody}>
        {renderSection(activeSection.id, resolvedTabId)}
      </div>

      {(showSaveBar || isDirty || pendingNav) && (
        <div
          className={`${styles.stickySaveBar} ${isDirty || pendingNav ? styles.stickySaveBarDirty : ''}`}
          role="region"
          aria-live="polite"
        >
          {pendingNav ? (
            <>
              <span className={styles.savePromptCopy}>
                {isAr
                  ? 'لديك تغييرات غير محفوظة. هل تريد حفظها قبل مغادرة هذا القسم؟'
                  : 'You have unsaved changes in this section. Save before leaving?'}
              </span>
              <div className={styles.saveActionsRow}>
                <Button size="sm" variant="secondary" onClick={() => setPendingNav(null)} disabled={isSaving}>
                  {isAr ? 'متابعة التعديل' : 'Stay'}
                </Button>
                <Button size="sm" variant="secondary" onClick={handleConfirmDiscardAndLeave} disabled={isSaving}>
                  {isAr ? 'تجاهل ومغادرة' : 'Discard and leave'}
                </Button>
                {onSave && (
                  <Button size="sm" disabled={saveDisabled || isSaving} onClick={() => void handleConfirmSaveAndLeave()}>
                    {isSaving ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : isAr ? 'حفظ ومغادرة' : 'Save and leave'}
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              <span className={styles.saveStatusCopy}>
                {isDirty
                  ? isAr
                    ? 'يوجد تغييرات غير محفوظة'
                    : 'You have unsaved changes'
                  : isAr
                    ? 'جميع التغييرات محفوظة'
                    : 'All changes saved'}
              </span>
              <div className={styles.saveActionsRow}>
                {isDirty && onDiscard && (
                  <Button size="sm" variant="secondary" onClick={onDiscard} disabled={isSaving}>
                    {discardLabel || (isAr ? 'تجاهل' : 'Discard')}
                  </Button>
                )}
                {onSave && (
                  <Button
                    size="sm"
                    disabled={saveDisabled || isSaving || !isDirty}
                    onClick={() => void onSave()}
                  >
                    {isSaving ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : saveLabel || (isAr ? 'حفظ التغييرات' : 'Save changes')}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
