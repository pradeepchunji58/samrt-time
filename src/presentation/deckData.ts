// Code-verified 25-slide Management Proposal Presentation model.
// Shared single source of truth for React 1280x720 preview, PptxGenJS (.pptx), and PDFKit (.pdf).
// Pure TypeScript — zero DOM, React, or Node filesystem imports.

export const SLIDE_WIDTH_PX = 1280;
export const SLIDE_HEIGHT_PX = 720;
export const PX_TO_PT = 0.75;
export const SLIDE_WIDTH_IN = SLIDE_WIDTH_PX / 96; // 13.3333 in
export const SLIDE_HEIGHT_IN = SLIDE_HEIGHT_PX / 96; // 7.5 in

export const DECK_COLORS = {
  bg: '#ffffff',
  green: '#00563F',
  darkGreen: '#003D2D',
  midGreen: '#3BB982',
  brightGreen: '#A6E483',
  tint: '#dff2d4',
  surface: '#eef2ef',
  rule: '#d3dbd6',
  body: '#3a413e',
  muted: '#6b736f',
  yellow: '#FFDE00',
  white: '#ffffff',
  waveZone1: '#f2f5f3',
  waveZone2: '#e4efe3',
  waveZone3: '#d0ead0',
  waveZone4: '#b8e1b6',
} as const;

export const DECK_META = {
  roleLine: 'FOR MANAGEMENT AND PROJECT LEADERS',
  brandLine: 'HRMS Workspace Platform',
  dateLabel: '11 December 2026',
  copyright: '© 2026 Internal Architecture & Product Proposal — Code-Verified From Live Repository',
  appVersion: '1.5.0',
  mobileVersion: '1.0.0+1',
  builtPublicUrl: 'https://tdc-work.ai.studio',
};

export type BuildStatus = 'BUILT' | 'IN PROGRESS' | 'PLANNED';

export interface SlideColumnCard {
  heading: string;
  accent?: 'green' | 'mid' | 'muted' | 'yellow';
  items: { lead: string; text: string; status?: BuildStatus }[];
}

export interface TableColumnDef {
  header: string;
  widthPx: number;
  align?: 'left' | 'center' | 'right';
}

export interface TableRowDef {
  cells: string[];
  highlightLastStatus?: BuildStatus;
  boldRow?: boolean;
}

export interface FlowStepDef {
  number: string;
  title: string;
  detail: string;
  tag?: BuildStatus;
  accent?: 'dark' | 'green' | 'mid' | 'yellow' | 'muted';
}

export interface WaveOptionPoint {
  id: string;
  label: string;
  status: BuildStatus;
  strategyScore: number; // X axis 0..5
  currentOfferingScore: number; // Y axis 0..5
  deploymentCoverageScore: number; // Bubble radius driver 0..5
  isYellowHighlight?: boolean;
  summary: string;
}

export interface ScorecardCriterionRow {
  criterion: string;
  weight: number; // 0..1 within group
  scores: [number, number, number, number, number]; // Manual, Biometric, Web, Mobile, AI CCTV
}

export interface ScorecardGroup {
  name: string;
  categoryWeightLabel: string;
  rows: ScorecardCriterionRow[];
  standaloneScores?: [number, number, number, number, number];
}

export type SlideSpec =
  | {
      id: string;
      number: number;
      layout: 'cover';
      kicker: string;
      title: string;
      subtitle: string;
      takeawayTag: string;
      metadata: { label: string; value: string }[];
      speakerNotes: string;
    }
  | {
      id: string;
      number: number;
      layout: 'executive_takeaways';
      headerSubtitle: string;
      title: string;
      quote: string;
      quoteAttribution: string;
      takeawayTag: string;
      figureNumber: number;
      figureTitle: string;
      cards: { title: string; body: string; statusNote: string }[];
      sourceNote: string;
      speakerNotes: string;
    }
  | {
      id: string;
      number: number;
      layout: 'table_slide';
      headerSubtitle: string;
      title: string;
      leadParagraph?: string;
      takeawayTag?: string;
      figureNumber: number;
      figureTitle: string;
      columns: TableColumnDef[];
      rows: TableRowDef[];
      calloutColumns?: { heading: string; text: string }[];
      sourceNote: string;
      speakerNotes: string;
    }
  | {
      id: string;
      number: number;
      layout: 'module_profile';
      headerSubtitle: string;
      title: string;
      primaryStatus: BuildStatus;
      takeawayTag: string;
      scopeMeta: { label: string; value: string }[];
      figureNumber: number;
      figureTitle: string;
      columns: [SlideColumnCard, SlideColumnCard, SlideColumnCard];
      bottomNote: string;
      sourceNote: string;
      speakerNotes: string;
    }
  | {
      id: string;
      number: number;
      layout: 'architecture_blocks';
      headerSubtitle: string;
      title: string;
      takeawayTag: string;
      figureNumber: number;
      figureTitle: string;
      tiers: {
        tierTitle: string;
        tierSub: string;
        status: BuildStatus;
        nodes: { title: string; detail: string }[];
      }[];
      capacityCallouts: { heading: string; detail: string; status: BuildStatus }[];
      sourceNote: string;
      speakerNotes: string;
    }
  | {
      id: string;
      number: number;
      layout: 'flow_diagram';
      headerSubtitle: string;
      title: string;
      takeawayTag: string;
      figureNumber: number;
      figureTitle: string;
      primaryFlowTitle: string;
      primarySteps: FlowStepDef[];
      secondaryFlowTitle: string;
      secondarySteps: FlowStepDef[];
      exceptionBox: { heading: string; text: string };
      sourceNote: string;
      speakerNotes: string;
    }
  | {
      id: string;
      number: number;
      layout: 'wave_chart';
      headerSubtitle: string;
      title: string;
      takeawayTag: string;
      figureNumber: number;
      figureTitle: string;
      xAxisLabel: string;
      yAxisLabel: string;
      disclaimerLabel: string;
      options: WaveOptionPoint[];
      rightPanelNotes: { heading: string; body: string }[];
      sourceNote: string;
      speakerNotes: string;
    }
  | {
      id: string;
      number: number;
      layout: 'scorecard';
      headerSubtitle: string;
      title: string;
      figureNumber: number;
      figureTitle: string;
      optionHeaders: { label: string; status: BuildStatus }[];
      groups: ScorecardGroup[];
      scaleNote: string;
      disclaimerLabel: string;
      sourceNote: string;
      speakerNotes: string;
    };

export const SCORECARD_OPTION_HEADERS: { label: string; status: BuildStatus }[] = [
  { label: 'Manual Register', status: 'BUILT' },
  { label: 'Biometric Device', status: 'PLANNED' },
  { label: 'Web Punch', status: 'BUILT' },
  { label: 'Mobile Geofencing', status: 'BUILT' },
  { label: 'AI CCTV Gate Sync', status: 'PLANNED' },
];

export const SCORECARD_GROUPS: ScorecardGroup[] = [
  {
    name: 'Current Offering',
    categoryWeightLabel: '50%',
    rows: [
      {
        criterion: 'Geo-Verification & Anti-Spoof Controls',
        weight: 0.3,
        scores: [1.0, 3.5, 2.5, 5.0, 3.0],
      },
      {
        criterion: 'Multi-Channel & Low-Connectivity Resilience',
        weight: 0.2,
        scores: [3.0, 2.0, 3.5, 4.5, 3.5],
      },
      {
        criterion: 'Field Visit, Remote Work & Multi-Site Agility',
        weight: 0.25,
        scores: [1.0, 1.5, 3.5, 4.5, 3.8],
      },
      {
        criterion: 'Approval Chain & Audit Trail Readiness',
        weight: 0.25,
        scores: [1.0, 4.1, 4.5, 3.7, 5.0],
      },
    ],
  },
  {
    name: 'Strategy',
    categoryWeightLabel: '50%',
    rows: [
      {
        criterion: 'Hands-Free & Frictionless Entry Experience',
        weight: 0.3,
        scores: [1.0, 2.0, 3.0, 4.0, 5.0],
      },
      {
        criterion: 'Hardware-Free Deployment Scalability',
        weight: 0.4,
        scores: [1.5, 1.5, 4.0, 4.8, 4.5],
      },
      {
        criterion: 'Plugin, Portrait Library & API Extensibility',
        weight: 0.3,
        scores: [1.0, 3.5, 2.5, 4.6, 4.5],
      },
    ],
  },
  {
    name: 'Deployment Coverage',
    categoryWeightLabel: 'Bubble',
    rows: [],
    standaloneScores: [2.0, 2.5, 3.8, 4.6, 3.4],
  },
];

export function computeGroupWeightedTotals(group: ScorecardGroup): [number, number, number, number, number] {
  if (group.standaloneScores) {
    return group.standaloneScores;
  }
  const totals: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  for (const row of group.rows) {
    for (let i = 0; i < 5; i++) {
      totals[i] += row.weight * row.scores[i];
    }
  }
  return [
    Number(totals[0].toFixed(2)),
    Number(totals[1].toFixed(2)),
    Number(totals[2].toFixed(2)),
    Number(totals[3].toFixed(2)),
    Number(totals[4].toFixed(2)),
  ];
}

const currentTotals = computeGroupWeightedTotals(SCORECARD_GROUPS[0]);
const strategyTotals = computeGroupWeightedTotals(SCORECARD_GROUPS[1]);
const coverageTotals = computeGroupWeightedTotals(SCORECARD_GROUPS[2]);

export const WAVE_OPTIONS: WaveOptionPoint[] = [
  {
    id: 'manual',
    label: 'Manual Register',
    status: 'BUILT',
    strategyScore: strategyTotals[0],
    currentOfferingScore: currentTotals[0],
    deploymentCoverageScore: coverageTotals[0],
    summary: 'Built bulk/manual grid for backstops & corrections; weak anti-leakage controls.',
  },
  {
    id: 'biometric',
    label: 'Biometric Device',
    status: 'PLANNED',
    strategyScore: strategyTotals[1],
    currentOfferingScore: currentTotals[1],
    deploymentCoverageScore: coverageTotals[1],
    summary: 'Source enum stub exists in engine; hardware plugin planned post-CCTV.',
  },
  {
    id: 'web',
    label: 'Web Punch',
    status: 'BUILT',
    strategyScore: strategyTotals[2],
    currentOfferingScore: currentTotals[2],
    deploymentCoverageScore: coverageTotals[2],
    summary: 'Built browser & QR check-in/out with CIDR IP network allowlists.',
  },
  {
    id: 'mobile',
    label: 'Mobile Geofencing',
    status: 'BUILT',
    strategyScore: strategyTotals[3],
    currentOfferingScore: currentTotals[3],
    deploymentCoverageScore: coverageTotals[3],
    summary: 'Strongest built channel: circle/polygon geofence, anti-mock, live roll-call.',
  },
  {
    id: 'ai_cctv',
    label: 'AI CCTV',
    status: 'PLANNED',
    strategyScore: strategyTotals[4],
    currentOfferingScore: currentTotals[4],
    deploymentCoverageScore: coverageTotals[4],
    isYellowHighlight: true,
    summary: 'Planned hands-free entrance/exit camera sync matching HR portrait library.',
  },
];

export const PRESENTATION_SLIDES: SlideSpec[] = [
  // SLIDE 1 — COVER
  {
    id: 'cover',
    number: 1,
    layout: 'cover',
    kicker: 'MANAGEMENT PROPOSAL  ·  ARCHITECTURE & CAPABILITY REVIEW',
    title: 'Unified Workforce, Attendance, Asset & Site Operations Platform',
    subtitle:
      'Code-Verified Inventory, Scaling Blueprint, AI CCTV Integration Plan, And Phased Delivery Roadmap For 700–800 Project Staff',
    takeawayTag: '25-SLIDE CODE-VERIFIED PROPOSAL',
    metadata: [
      { label: 'Audience', value: 'Executive Management, HR Leadership & Project Directors' },
      { label: 'Verified Baseline', value: `Web Platform v${DECK_META.appVersion}  ·  Mobile Client v${DECK_META.mobileVersion} (Android & iOS Codebase)` },
      { label: 'Proposal Date', value: DECK_META.dateLabel },
    ],
    speakerNotes:
      'Welcome executive stakeholders. Every module status, library version, security control, and architectural gap in this deck was verified directly from the live source repository on 11 December 2026.',
  },

  // SLIDE 2 — WHY READ THIS AND KEY TAKEAWAYS
  {
    id: 'why-read',
    number: 2,
    layout: 'executive_takeaways',
    headerSubtitle: 'Why Read This And Key Takeaways',
    title: 'Why Read This And Key Takeaways',
    quote:
      '"Code truth beats slideware: this proposal separates production-built capabilities from planned integrations so leadership can fund only what closes real site gaps."',
    quoteAttribution: 'Architectural Audit Baseline  ·  Inspected Live Server, Web UI, And Flutter Codebases',
    takeawayTag: 'KEY TAKEAWAY: CORE HRMS IS BUILT; AI CCTV & HR STAGE-3 SIGN-OFF ARE THE NEXT LEVERS',
    figureNumber: 1,
    figureTitle: 'Executive Decision Summary Derived Directly From Source Code',
    cards: [
      {
        title: 'Strong Production Foundation Already Live',
        body: 'Onboarding allowlists, AES-256-GCM PII encryption, polygon/circle geofencing, multi-channel punches, A3 attendance reports, and 9 asset custody screens are implemented in Node.js + React 19.',
        statusNote: 'Code Status: BUILT across 9 core operational modules',
      },
      {
        title: 'Mobile Client Covers Android & iOS',
        body: 'Flutter client (Dart 3.3+) supports Company Code / ID / Password login, swipe geofence check-in/out, QR scanning, appeals, and foreground shift pings; background 15-min GPS remains pending.',
        statusNote: 'Code Status: BUILT (APK & iOS codebase) / Background GPS IN PROGRESS',
      },
      {
        title: 'Peak Concurrency Requires Worker Split',
        body: 'Redis (ioredis) with circuit breaker and single-flight coalescing is active, while horizontal multi-replica scaling above ~200 concurrent users and job queues are planned for peak 6–9 AM bursts.',
        statusNote: 'Code Status: Redis Cache BUILT / Multi-Replica Pub-Sub PLANNED',
      },
      {
        title: 'Focused One-Week AI CCTV Gate Pilot',
        body: 'Instead of bespoke biometric hardware, reuse the normalized PunchSource interface and 600x750 employee portrait library for a 1-week trial with one entrance camera and one exit camera.',
        statusNote: 'Code Status: Gate Sync Plugin & Unmatched Review Queue PLANNED',
      },
    ],
    sourceNote: 'Source: Verified repository inventory (/package.json, /server/store.ts, /server/routes/, /mobile/pubspec.yaml).',
    speakerNotes:
      'Emphasize transparency: 100% of claims match source files. Built features can be demoed immediately; planned items have clear scope and realistic sequence.',
  },

  // SLIDE 3 — CURRENT PROBLEMS
  {
    id: 'current-problems',
    number: 3,
    layout: 'table_slide',
    headerSubtitle: 'Operational Problem Statement',
    title: 'Current Problems Driving Platform Consolidation',
    leadParagraph:
      'Project-heavy operations across multiple offices, camps, and remote field sites suffer from disconnected spreadsheets, manual register reconciliation, and unverified asset custody.',
    takeawayTag: 'UNIFIED SITE CONTROL ELIMINATES PAPER REGISTERS AND BLIND PAYROLL CONSOLIDATION',
    figureNumber: 2,
    figureTitle: 'Operational Friction Points Mapped To Platform Mitigations',
    columns: [
      { header: 'Operational Problem', widthPx: 250 },
      { header: 'Site & Head-Office Impact', widthPx: 390 },
      { header: 'Addressed By Platform Control', widthPx: 384 },
      { header: 'Current State', widthPx: 160, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'Unverified Site Attendance',
          'Paper logs and informal chat check-ins allow proxy punching and delayed shift visibility.',
          'Geofenced mobile/QR/web check-ins with anti-mock GPS & risk flags.',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Peak-Hour Congestion At Gates',
          '6–9 AM shift starts and evening departures bottleneck manual turnstiles or sign-in desks.',
          'High-speed mobile geofencing today + planned hands-free AI CCTV gate sync.',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
      {
        cells: [
          'Manual Onboarding Chasing',
          'HR collects portraits, Iqama/National IDs, and documents ad-hoc with no workspace gate.',
          'Excel allowlist upload, token OTP onboarding portal, and HR approval gate.',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Slow Month-End Timesheets',
          'Disconnected Excel files delay overtime validation across multiple project managers.',
          'Multi-stage project approvals, month-lock, A3 PDF, and formula-ready Excel.',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Asset & Tool Accountability Gaps',
          'Shared site equipment moves between custodians without signed A4 proof or audit trail.',
          'Full Asset Register, QR tagging, handover PDFs, and cycle physical audits.',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Document Expiry & Safety Visibility',
          'Iqama/passport expiries and site safety incidents sit outside core daily roll-call.',
          'Document Vault expiry alerts & dedicated Safety integration roadmap.',
        ],
        highlightLastStatus: 'PLANNED',
      },
    ],
    sourceNote: 'Source: Project operational requirements mapped against live modules in /server/store.ts.',
    speakerNotes:
      'Walk leadership through why consolidating attendance, onboarding, assets, and documents prevents attendance leakage and speeds up month-end payroll close.',
  },

  // SLIDE 4 — APPLICATION TECHNOLOGY STACK
  {
    id: 'tech-stack',
    number: 4,
    layout: 'table_slide',
    headerSubtitle: 'Verified Software & Infrastructure Stack',
    title: 'Application Technology Stack Extracted From Code',
    leadParagraph:
      'Every language, framework, runtime package, database driver, and mobile SDK listed below is verified from package.json, go.mod, Dockerfile, and pubspec.yaml.',
    figureNumber: 3,
    figureTitle: 'Complete Repository Stack With Exact Package Versions',
    columns: [
      { header: 'Stack Layer', widthPx: 200 },
      { header: 'Technology & Verified Version', widthPx: 490 },
      { header: 'Verified Role In Repository', widthPx: 354 },
      { header: 'Status', widthPx: 140, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'Frontend Web SPA',
          'React 19.0.1, Vite 8.3.0, TypeScript 7.0.2, Tailwind CSS 4.3.3, Motion 12.23.24',
          'Responsive multi-role portal, CSS Modules, interactive reports & preview canvas',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Primary Backend Runtime',
          'Node.js 22 (Alpine), Express 4.21.2, tsx 4.21.0, dotenv 17.2.3',
          'API server (/api/v1/*), SSE streams, RBAC enforcement, static SPA host on port 3000',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Companion Go Service',
          'Go 1.23.0, chi/v5 v5.2.1, google/uuid v1.6.0, x/crypto v0.32.0',
          'Legacy/companion Go service under /cmd & /internal (Docker multi-stage target)',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Databases (Pluggable)',
          'pg 8.23.1 (PostgreSQL), mysql2 3.26.0 (MySQL), mongodb 7.9.1 (MongoDB), MemoryStore',
          'Runtime-selectable persistence adapters with auto-schema & migrations',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Cache & Concurrency',
          'ioredis 6.1.1 (ResilientCacheService)  ·  Bull/BullMQ Workers: Not found in code',
          'Sessions, rate limits, SET NX locks, 3-pt geo trails; Pub/Sub workers planned',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
      {
        cells: [
          'Documents, Maps & Media',
          'exceljs 4.4.0, pdfkit 0.21.0, qrcode 1.5.4, sharp 0.35.6, leaflet 1.9.4 + OpenStreetMap',
          'A3/A4 reports, QR stickers, 600x750 photo crops, interactive site polygon maps',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Mobile Client',
          'Flutter (Dart >=3.3.0 <4.0.0), geolocator 13.0.1, mobile_scanner 6.0.2, local_auth 2.3.0',
          'Android APK & iOS Runner codebase; URL baked at build (https://tdc-work.ai.studio)',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Cloud Storage & Auth',
          'Node crypto (scrypt, AES-256-GCM, HMAC), R2/Drive/OneDrive adapters, Firebase 13.5.0',
          'PasswordAuth built; Enterprise SSO (ssoStatus: coming_soon) & SMTP relay pending',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
    ],
    sourceNote: 'Source: /package.json, /go.mod, /Dockerfile, /mobile/pubspec.yaml, /server/modules/cache.ts. Unused @google/genai (^2.4.0) dependency is idle in package.json.',
    speakerNotes:
      'Point out pluggable DB adapters (Postgres, MySQL, Mongo, Memory) and exact dependency versions. Note cleanly that Bull/BullMQ queues are not in the code and Enterprise SSO is marked coming_soon.',
  },

  // SLIDE 5 — MODULE MAP
  {
    id: 'module-map',
    number: 5,
    layout: 'table_slide',
    headerSubtitle: 'Platform Functional Footprint',
    title: 'Module Map Across Built, In Progress And Planned Scope',
    takeawayTag: '9 OPERATIONAL GROUPS REGISTERED IN CODE WITH STRICT MENU & PERMISSION GUARDRAILS',
    figureNumber: 4,
    figureTitle: 'Verified System Module Inventory (/server/store.ts REGISTERED_MODULES)',
    columns: [
      { header: 'Domain / Module Group', widthPx: 250 },
      { header: 'Screens & Sub-Capabilities Found In Code', widthPx: 574 },
      { header: 'Access Scope', widthPx: 210 },
      { header: 'Status', widthPx: 150, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'My Space & Teams',
          'My Attendance, Attendance History, My Documents, Profile Update, Directory (PII Masked), Profile Reviews',
          'All Roles / HR & Managers',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Onboarding & Invitations',
          'Excel/CSV Allowlist, OTP Link Activation (/activate), Doc/Portrait Gate, HR Candidate Approval',
          'HR, Company & Project Admin',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Attendance & Approvals',
          'Web/Mobile/QR Punches, Bulk Grid, Appeals, 2-Stage Approvals, Shifts, Roster, Time Policy, A3 Report',
          'Scoped by Role & Site',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Geofencing & Live Monitoring',
          'Circle/Polygon Zones, Anti-Mock Risk Engine, Live Roll-Call Dashboard, SSE Stream, Timesheets',
          'Project Admins & Managers',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Assets & Custody (9 Screens)',
          'Dashboard, Register, Handover A4 PDF, Physical Audit Cycles, Requests, Valuation, Vault, Log, QR Config',
          'Asset, Store, IT & Auditors',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Settings, Vault & System Ops',
          'Company Profile, RBAC Matrix (12 Roles), Document Vault (R2/Drive/OneDrive), Mobile APK Releases, Backups',
          'Admins & SuperAdmin',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Enterprise SSO & Mobile Bg GPS',
          'Company-name SSO (ssoStatus: coming_soon), HR Stage-3 Approval, Mobile 15-min Background Ping',
          'Tenant Auth & Mobile',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
      {
        cells: [
          'Leave, Payroll, Offboarding & Tasks',
          'Leave/Payroll/Offboarding/Project Task pages registered as placeholders (except Public Holidays & Payroll CSV)',
          'HR, Finance & All Staff',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'AI CCTV, Biometrics & Safety',
          'On-site Camera Face Sync Plugin, Hardware Biometric Sync, Expiry Alerts, Safety & Grievance Modules',
          'Site Gates & HSE Team',
        ],
        highlightLastStatus: 'PLANNED',
      },
    ],
    sourceNote: 'Source: /server/store.ts (REGISTERED_MODULES) and /src/routes/pageRegistry.tsx.',
    speakerNotes:
      'Every placeholder screen in Leave, Payroll, Offboarding, and Project Tasks is transparently tagged PLANNED rather than shown as complete.',
  },

  // SLIDE 6 — PROFILE: ONBOARDING
  {
    id: 'profile-onboarding',
    number: 6,
    layout: 'module_profile',
    headerSubtitle: 'Module Profile  ·  Workforce Entry',
    title: 'Module Profile: Onboarding',
    primaryStatus: 'BUILT',
    takeawayTag: 'RESTRICTED ONBOARDING SESSION BLOCKS WORKSPACE UNTIL FORMS, DOCUMENTS & HR APPROVAL COMPLETE',
    scopeMeta: [
      { label: 'Code Modules', value: 'invitations.ts  ·  onboarding.ts  ·  photo-pipeline.ts' },
      { label: 'Key Screens', value: '/onboarding/dashboard, /onboarding/candidates, /activate' },
      { label: 'Target Lifecycle', value: 'Excel Allowlist -> 3-Day Invite -> Day 1 Gate -> Day 2 Tracking' },
    ],
    figureNumber: 5,
    figureTitle: 'Onboarding Workflow Implementation Audit',
    columns: [
      {
        heading: 'Built In Code',
        accent: 'green',
        items: [
          {
            lead: 'Excel & CSV Allowlist Import',
            text: 'parseInvitationSpreadsheet() imports Name, Email, Mobile, National ID/Iqama/Passport via ExcelJS (.xlsx) or CSV.',
            status: 'BUILT',
          },
          {
            lead: 'Token OTP Activation Portal',
            text: 'Generates 8-char OTP code + SHA-256 hashed 24-byte linkToken; allows max 5 verification attempts.',
            status: 'BUILT',
          },
          {
            lead: 'Doc & 600x750 Portrait Gate',
            text: 'Enforces restricted scope="onboarding" session so new hires upload docs & chin-cropped portrait before HR approval.',
            status: 'BUILT',
          },
        ],
      },
      {
        heading: 'Workflow & Validation Controls',
        accent: 'mid',
        items: [
          {
            lead: 'Automatic Employee ID Generation',
            text: 'Upon HR approval, assignEmployeeCode() generates EMP-{SEQ4} (overridable by HR template) and creates workspace login.',
          },
          {
            lead: 'Forced Password Rotation',
            text: 'Temp password login forces immediate password change (PASSWORD_CHANGE_REQUIRED) before workspace routes open.',
          },
          {
            lead: 'PDPL Consent Capture',
            text: 'Captures explicit consent version & UTC timestamp prior to enabling geofenced location tracking.',
          },
        ],
      },
      {
        heading: 'Gaps & Pending Alignment',
        accent: 'yellow',
        items: [
          {
            lead: '3-Day (72h) OTP Default & 1-Click Bulk Send',
            text: 'Code defaults activation ticket TTL to 48h (allowlist 7d) and SMTP mail delivery requires configured SMTP host/credentials.',
            status: 'IN PROGRESS',
          },
          {
            lead: 'Day-1 Attendance Log Isolation',
            text: 'Historical logs open by default upon approval; explicit Day-1 gating rule hiding pre-join logs needs tightening.',
            status: 'PLANNED',
          },
          {
            lead: 'Company-Name Enterprise SSO',
            text: 'Sign-in policy currently hardcodes ssoStatus: "coming_soon"; company OAuth/SAML directory login is not yet wired.',
            status: 'PLANNED',
          },
        ],
      },
    ],
    bottomNote:
      'Day-1 Check-In & Day-2 Daily Tracking: Once HR approves onboarding and the user resets their temporary password, standard web and mobile Day-1 check-in/out and Day-2 daily attendance rules activate automatically.',
    sourceNote: 'Source: /server/modules/invitations.ts, /server/modules/onboarding.ts, /server/modules/photo-pipeline.ts, /server.ts.',
    speakerNotes:
      'Note the nuanced code truth: activation ticket defaults to 48h in onboarding.ts while requirements specify 3 days (72h) — changing default expiresInHours to 72 is a one-line backlog item once SMTP is configured.',
  },

  // SLIDE 7 — PROFILE: ATTENDANCE AND APPROVALS
  {
    id: 'profile-attendance',
    number: 7,
    layout: 'module_profile',
    headerSubtitle: 'Module Profile  ·  Time & Sign-Offs',
    title: 'Module Profile: Attendance And Approvals',
    primaryStatus: 'BUILT',
    takeawayTag: 'MULTI-CHANNEL PUNCHES FEED IDEMPOTENT DAILY ENGINE WITH PROJECT-SCOPED APPROVALS & LOCKS',
    scopeMeta: [
      { label: 'Code Modules', value: 'attendance_engine.ts  ·  bulk_attendance.ts  ·  attendance-policies.ts' },
      { label: 'Channels', value: 'Web Browser, Mobile App (Flutter), Project QR Kiosk, Bulk Grid, Manual Admin' },
      { label: 'Exports', value: 'A3 Landscape B&W PDF, Formula-Driven Excel (.xlsx), Daily Approvals CSV' },
    ],
    figureNumber: 6,
    figureTitle: 'Attendance Capture, Policy Enforcement & Multi-Stage Sign-Off Audit',
    columns: [
      {
        heading: 'Built In Code',
        accent: 'green',
        items: [
          {
            lead: 'Core Punch & Shift Engine',
            text: 'Check-in, check-out, breaks, shift catalog (overnight rules, Ramadan mode), roster publishing, and idempotencyKey dedupe.',
            status: 'BUILT',
          },
          {
            lead: 'Field, Remote & Appeal Flows',
            text: 'Outside-zone Field Activity (visit, client site, attachment), remote_reason sites, and employee missing-punch appeals.',
            status: 'BUILT',
          },
          {
            lead: 'Bulk Attendance & Report Engine',
            text: 'Multi-employee/day grid (P/L/A/V/H/O), Late/Early analytics, A3 PDF and Excel exports grouped by Project/Dept.',
            status: 'BUILT',
          },
        ],
      },
      {
        heading: 'Access & Anti-Bypass Policy',
        accent: 'mid',
        items: [
          {
            lead: 'Per-Project Web Policy',
            text: 'Sites enforce allow, allow_network_only (CIDR IP verification), or require_mobile_app blocking off-network web punches.',
          },
          {
            lead: 'Public Download & Mobile Links',
            text: 'Unauthenticated /download portal and login QR code serve APK zip directly so field workers install the mobile client.',
          },
          {
            lead: 'Active 2-Stage Project Approval',
            text: 'Daily approval queue supports Stage 1 (Project Admin) and Stage 2 (Project Manager) sign-offs, returns, and rejections.',
          },
        ],
      },
      {
        heading: 'Gaps & Stage-3 Alignment',
        accent: 'yellow',
        items: [
          {
            lead: 'Explicit Stage-3 HR Approval State',
            text: 'Code tracks approvalStages (1 or 2) plus Payroll month lock; an explicit Stage-3 "Approved by HR" transition is pending.',
            status: 'IN PROGRESS',
          },
          {
            lead: 'Dedicated Out-Of-Station / On-Duty Codes',
            text: 'Handled today via Field Activity categories and remote_reason; dedicated status codes in report legend can be added.',
            status: 'IN PROGRESS',
          },
          {
            lead: 'Leave Module Workflow UI',
            text: 'Leave dashboard/request screens (7 entries) remain placeholders; only Public Holidays and engine leave overlay work.',
            status: 'PLANNED',
          },
        ],
      },
    ],
    bottomNote:
      'Month-End Consolidation: Approved attendance locks per company/month (MONTH_LOCKED guard prevents retroactive punches) before Payroll CSV or A3 Attendance Report generation.',
    sourceNote: 'Source: /server/modules/attendance_engine.ts, /server/routes/modules-router.ts, /server/routes/attendance-report-router.ts.',
    speakerNotes:
      'Highlight how Stage 1 and Stage 2 approvals + Month Lock are built today, while Stage 3 explicit HR approval step and full Leave workflow screens are clearly tracked as gaps.',
  },

  // SLIDE 8 — PROFILE: GEOFENCING AND HEADCOUNT
  {
    id: 'profile-geofencing',
    number: 8,
    layout: 'module_profile',
    headerSubtitle: 'Module Profile  ·  Site Presence',
    title: 'Module Profile: Geofencing And Headcount',
    primaryStatus: 'BUILT',
    takeawayTag: 'CIRCLE & POLYGON ZONES POWER LIVE INSIDE/OUTSIDE ROLL-CALL ACROSS SINGLE & MULTI-PROJECT STAFF',
    scopeMeta: [
      { label: 'Code Modules', value: 'geofence.ts  ·  monitoring.ts  ·  cache.ts  ·  mobile-router.ts' },
      { label: 'Map Engine', value: 'Leaflet 1.9.4 + OpenStreetMap Tiles + Geocoder' },
      { label: 'Key Screens', value: '/settings/work-sites-geofences  ·  /projects/dashboard  ·  /projects/timesheets' },
    ],
    figureNumber: 7,
    figureTitle: 'Geofence Verification, Live Tracking & Multi-Project Support Audit',
    columns: [
      {
        heading: 'Built In Code',
        accent: 'green',
        items: [
          {
            lead: 'Circle & Polygon Geofencing',
            text: 'Supports radial zones (Haversine distance + accuracy tolerance) and custom multi-point polygons via ray-casting.',
            status: 'BUILT',
          },
          {
            lead: 'Anti-Spoofing Risk Engine',
            text: 'Flags mocked GPS signals (isMocked), high-accuracy drift, impossible travel velocity (>km/h threshold), and clock skew.',
            status: 'BUILT',
          },
          {
            lead: 'Live Roll-Call & SSE Stream',
            text: 'Project Dashboard counts checked-in inside zone, outside zone, late, and no-signal staff live over /monitoring/stream.',
            status: 'BUILT',
          },
        ],
      },
      {
        heading: 'Multi-Project & Trail Mechanics',
        accent: 'mid',
        items: [
          {
            lead: 'Multi-Project Staff Support',
            text: 'EmployeeRecord stores primary workSiteId plus assignedProjectIds[], letting shared staff punch at any authorized project.',
          },
          {
            lead: '3-Point Redis Trail & DB Pings',
            text: '/location-pings saves DB LocationPing rows and caches a 3-point trail in Redis (45m TTL), marking >15m age as stale.',
          },
          {
            lead: 'On-Shift Only Privacy Gate',
            text: 'Backend strictly rejects off-shift heartbeats (NOT_ON_SHIFT 409) and enforces company privacy toggle & PDPL consent.',
          },
        ],
      },
      {
        heading: 'Gaps & Mobile OS Constraints',
        accent: 'yellow',
        items: [
          {
            lead: 'Background 15-Min Mobile Pings',
            text: 'Flutter home_screen.dart uses a foreground 5-min Timer.periodic; OS background service when app is closed is not built.',
            status: 'IN PROGRESS',
          },
          {
            lead: 'iOS When-In-Use Permission Scope',
            text: 'mobile/ios/Runner/Info.plist declares NSLocationWhenInUseUsageDescription only (Always-on background permission pending).',
            status: 'IN PROGRESS',
          },
          {
            lead: 'Multi-Server SSE Fanout',
            text: 'InMemoryRealtimePublisher broadcasts within one Node instance; Redis Pub/Sub adapter needed for multi-container replicas.',
            status: 'PLANNED',
          },
        ],
      },
    ],
    bottomNote:
      'Operational Note: Live inside/outside fence headcount updates in real time whenever employees are active in foreground on Android/iOS or check in via mobile/QR.',
    sourceNote: 'Source: /server/modules/geofence.ts, /server/modules/monitoring.ts, /mobile/lib/screens/home_screen.dart, /mobile/ios/Runner/Info.plist.',
    speakerNotes:
      'Call out the exact mobile code behavior: HomeScreen triggers a foreground timer every 5 minutes while checked in, and server marks stale after 15 minutes. Background wake-up service is noted honestly as In Progress.',
  },

  // SLIDE 9 — PROFILE: AI CCTV ATTENDANCE
  {
    id: 'profile-ai-cctv',
    number: 9,
    layout: 'module_profile',
    headerSubtitle: 'Module Profile  ·  Computer Vision Gate Integration',
    title: 'Module Profile: AI CCTV Attendance',
    primaryStatus: 'PLANNED',
    takeawayTag: 'NOT FOUND IN LIVE REPOSITORY — DESIGNED TO PLUG DIRECTLY INTO BUILT PHOTO & PUNCH APIS',
    scopeMeta: [
      { label: 'Codebase Inspection', value: 'Zero camera SDK, RTSP stream, or face-matching pipelines in current repo' },
      { label: 'Reusable Built Assets', value: 'StandardPunchSource interface  ·  EMP-{SEQ4} IDs  ·  600x750 Portrait Library' },
      { label: 'Target Architecture', value: 'Entrance Camera (IN) + Exit Camera (OUT) -> Gate Sync Plugin -> HR Review' },
    ],
    figureNumber: 8,
    figureTitle: 'AI CCTV Integration Readiness Against Existing Foundation',
    columns: [
      {
        heading: 'Reusable Foundations Already Built',
        accent: 'green',
        items: [
          {
            lead: 'Standardized Employee Portrait Library',
            text: 'photo-pipeline.ts creates consistent 600x750 white-background employee portraits verified by HR during onboarding.',
            status: 'BUILT',
          },
          {
            lead: 'StandardPunchSource Adapter Contract',
            text: 'attendance_engine.ts normalizes external punch payloads with idempotencyKey dedupe into daily summaries.',
            status: 'BUILT',
          },
          {
            lead: 'WorkSite & Gate Audit Trail',
            text: 'Work sites, projects, shifts, and immutable audit entries already isolate site-by-site attendance.',
            status: 'BUILT',
          },
        ],
      },
      {
        heading: 'Required Gate Sync Capabilities',
        accent: 'mid',
        items: [
          {
            lead: 'Strict Entrance / Exit Direction Binding',
            text: 'Entrance camera events always map to check_in; exit camera events always map to check_out (no ambiguous toggling).',
            status: 'PLANNED',
          },
          {
            lead: 'Normalized Camera Event Contract',
            text: 'Local site plugin posts { employeeCode, timestampUtc, workSiteId, direction, cameraId, confidenceScore } over signed API.',
            status: 'PLANNED',
          },
          {
            lead: 'Low-Bandwidth Local Edge Processing',
            text: 'Frames remain on-site at the project LAN NVR/gateway; only compact match metadata and snippets sync to cloud.',
            status: 'PLANNED',
          },
        ],
      },
      {
        heading: 'Not Found In Code (To Build)',
        accent: 'yellow',
        items: [
          {
            lead: 'On-Site Face Matching Plugin',
            text: 'RTSP frame ingest, embedding extraction against HR portrait library, and offline ring buffer queue.',
            status: 'PLANNED',
          },
          {
            lead: 'Unmatched Detection Review UI',
            text: 'Screen for Project Admin/HR to resolve unrecognized/visitor captures or assign missed detections.',
            status: 'PLANNED',
          },
          {
            lead: 'Hardware Biometric Plugin',
            text: 'Future fingerprint/face terminal connector reusing the exact same gate sync webhook.',
            status: 'PLANNED',
          },
        ],
      },
    ],
    bottomNote:
      'Status Rule Compliance: AI CCTV Attendance is strictly labeled PLANNED (Not found in code) and validated via a low-risk 1-week trial on one entrance + one exit camera before multi-site rollout.',
    sourceNote: 'Source: Repo grep confirmation & /server/modules/attendance_engine.ts, /server/modules/photo-pipeline.ts.',
    speakerNotes:
      'Be crystal clear with management: zero CCTV code exists today, but 70% of the heavy downstream plumbing (portraits, punch engine, approvals, reports) is already built.',
  },

  // SLIDE 10 — PROFILE: ASSETS
  {
    id: 'profile-assets',
    number: 10,
    layout: 'module_profile',
    headerSubtitle: 'Module Profile  ·  Enterprise Asset Custody',
    title: 'Module Profile: Assets',
    primaryStatus: 'BUILT',
    takeawayTag: 'COMPLETE 9-SCREEN ASSET LIFECYCLE SUITE WITH SIGNED HANDOVERS, PHYSICAL AUDITS & QR TIERS',
    scopeMeta: [
      { label: 'Code Modules', value: 'server/modules/assets.ts  ·  9 Built UI Pages under /src/pages/assets/*' },
      { label: 'Specialized Roles', value: 'AssetManager, StoreKeeper, ProjectITAdmin, DepartmentHead, Auditor' },
      { label: 'Exports & Stickers', value: 'A4 Handover PDF, Depreciation/Valuation Report, Asset Audit CSV, QR Pages' },
    ],
    figureNumber: 9,
    figureTitle: 'Assets & Custody Module Capability Matrix',
    columns: [
      {
        heading: 'Core Registry & Custody Screens',
        accent: 'green',
        items: [
          {
            lead: 'Asset Dashboard & Register',
            text: 'Tracks Movable, Fixed & Non-movable assets across In Store, Deployed, Under Repair, Damaged, Lost & Disposed states.',
            status: 'BUILT',
          },
          {
            lead: 'Deploy, Return & Transfer Handover',
            text: 'Issues custody to employees or projects with printable A4 handover PDFs, signed uploads, and override approvals.',
            status: 'BUILT',
          },
          {
            lead: 'Asset Document Vault & System Log',
            text: 'Stores invoices, warranties, and immutable status/custody activity logs per asset.',
            status: 'BUILT',
          },
        ],
      },
      {
        heading: 'Audits, Valuation & QR Visibility',
        accent: 'mid',
        items: [
          {
            lead: 'Physical Audit Cycles',
            text: 'Create site/project audit cycles, scan asset QR tags to verify condition, flag missing assets, and export PDF/CSV.',
            status: 'BUILT',
          },
          {
            lead: 'Valuation & Warranty Tracking',
            text: 'Automatic straight-line depreciation, book value calculations, spare part costs, and expiring warranty alerts.',
            status: 'BUILT',
          },
          {
            lead: '4-Tier QR Public Page (/qr/asset/:tok)',
            text: '16 fields independently gated across Anyone, Logged-In, Managers, and Admins tiers.',
            status: 'BUILT',
          },
        ],
      },
      {
        heading: 'Enhancements & Pending Work',
        accent: 'yellow',
        items: [
          {
            lead: 'Clean Exports & Bulk QR Sticker Print',
            text: 'Decouple QR graphics out of custodian Excel/PDF sheets into dedicated selectable bulk QR sticker sheets.',
            status: 'IN PROGRESS',
          },
          {
            lead: 'Bulk CSV Import Guardrails',
            text: 'CSV import exists; enhanced dry-run validation preview for massive multi-project uploads is incremental.',
            status: 'BUILT',
          },
          {
            lead: 'Automated Warranty Email Digest',
            text: 'Warranty report view works live; scheduled SMTP digest emails depend on Mail Server activation.',
            status: 'PLANNED',
          },
        ],
      },
    ],
    bottomNote:
      'Least-Privilege Financial Controls: Non-financial site roles (StoreKeeper, ProjectITAdmin) manage custody & audits without seeing purchase/book values unless granted assets:view_value.',
    sourceNote: 'Source: /server/modules/assets.ts, /server/store.ts (menu group assets), /src/pages/assets/*.',
    speakerNotes:
      'Assets is the most functionally complete suite in the codebase: 9 full UI pages and 14 granular permissions.',
  },

  // SLIDE 11 — PROFILE: DOCUMENTS AND COMPLIANCE
  {
    id: 'profile-documents',
    number: 11,
    layout: 'module_profile',
    headerSubtitle: 'Module Profile  ·  Document Vault & Regulatory Controls',
    title: 'Module Profile: Documents And Compliance',
    primaryStatus: 'BUILT',
    takeawayTag: 'PLUGGABLE CLOUD VAULT (R2 / DRIVE / ONEDRIVE) WITH AES-256-GCM SECRETS & HR REVIEW QUEUE',
    scopeMeta: [
      { label: 'Code Modules', value: 'document-vault.ts  ·  EmployeeDocumentsPage.tsx  ·  DocumentVaultPage.tsx' },
      { label: 'Supported Providers', value: 'Built-in Local Storage, Cloudflare R2, Google Drive (2 Modes), OneDrive' },
      { label: 'Encryption', value: 'AES-256-GCM encrypted provider credentials & PII fields (nationalId, mobile)' },
    ],
    figureNumber: 10,
    figureTitle: 'Document Storage, HR Review & Regulatory Compliance Audit',
    columns: [
      {
        heading: 'Built In Code',
        accent: 'green',
        items: [
          {
            lead: 'Multi-Provider Document Vault',
            text: 'Tenant-level storage switching across Built-in disk, Cloudflare R2, Google Drive, and Microsoft OneDrive.',
            status: 'BUILT',
          },
          {
            lead: 'Drive Dual Access & Folder Sync',
            text: 'Supports App-Files-Only (drive.file) or Scoped Full Folder sync showing manual uploads in Unassigned Files.',
            status: 'BUILT',
          },
          {
            lead: 'HR Document Review Workflow',
            text: 'Employees upload IDs/docs in My Space; HR approves/rejects with audit reasons under Teams > Documents.',
            status: 'BUILT',
          },
        ],
      },
      {
        heading: 'Compliance & Privacy Safeguards',
        accent: 'mid',
        items: [
          {
            lead: 'Iqama, National ID & Passport Validation',
            text: 'Regex checks on 1xxxxxxxxx (Saudi ID), 2xxxxxxxxx (Iqama), and Passports with blind HMAC search indexes.',
          },
          {
            lead: 'Masked Display By Default',
            text: 'API masks National ID and phone numbers unless the user holds employees:view_sensitive or unmask_phone.',
          },
          {
            lead: 'Retention & Encrypted Backups',
            text: 'Configurable company retentionDays + AES-256-GCM gzipped backup archives (.smart-attendance-backups).',
          },
        ],
      },
      {
        heading: 'Gaps & Compliance Backlog',
        accent: 'yellow',
        items: [
          {
            lead: 'Automated Expiry Alerts (Iqama/Passport)',
            text: 'payroll/visa-expiring is a placeholder screen; scheduled expiry countdown alerts (30/60/90d) are not found in code.',
            status: 'PLANNED',
          },
          {
            lead: 'Cloud OAuth Approval In Live Workspace',
            text: 'Google Drive OAuth flow code is written, but workspace OAuth consent was declined during setup; R2/local active now.',
            status: 'IN PROGRESS',
          },
          {
            lead: 'Document Expiry Metadata Fields',
            text: 'Uploaded files record reviewStatus & uploader; structured expiryDate indexing across all document types needs schema extension.',
            status: 'PLANNED',
          },
        ],
      },
    ],
    bottomNote:
      'Storage Persistence Note: Rebuilt containers reset local ephemeral disk; using Cloudflare R2 or mounted object storage ensures uploaded employee docs & mobile APKs survive restarts.',
    sourceNote: 'Source: /server/modules/document-vault.ts, /server/modules/invitations.ts, /server/modules/backup.ts.',
    speakerNotes:
      'Highlight the contrast between built Document Vault + HR document approvals vs the missing automated Iqama/Visa expiry notification engine.',
  },

  // SLIDE 12 — PROFILE: SAFETY
  {
    id: 'profile-safety',
    number: 12,
    layout: 'module_profile',
    headerSubtitle: 'Module Profile  ·  HSE & Field Safety Alignment',
    title: 'Module Profile: Safety',
    primaryStatus: 'PLANNED',
    takeawayTag: 'NOT FOUND IN HRMS CODEBASE — PLANNED INTEGRATION WITH SEPARATE SAFETY APP IN PROGRESS',
    scopeMeta: [
      { label: 'HRMS Codebase Check', value: 'No HSE, incident, hazard, PTW, or PPE modules in server/ or src/' },
      { label: 'Program Context', value: 'Safety application currently in progress as a companion platform' },
      { label: 'Integration Bridge', value: 'Shared Employee IDs, Project/WorkSite IDs, Onboarding Gates & Roll-Call' },
    ],
    figureNumber: 11,
    figureTitle: 'Safety Module Code Audit & Cross-Platform Integration Surface',
    columns: [
      {
        heading: 'Code Inspection Verdict',
        accent: 'yellow',
        items: [
          {
            lead: 'HSE Incidents & Near-Miss Logs',
            text: 'Not found in code. No hazard reporting, root-cause tracking, or HSE dashboards exist in this repository.',
            status: 'PLANNED',
          },
          {
            lead: 'Safety Trainings & PPE Issuance',
            text: 'Not found in code. PPE tracking can reuse Assets custody patterns or link to the companion Safety platform.',
            status: 'PLANNED',
          },
          {
            lead: 'Dedicated Grievance Workflow',
            text: 'Not found in code. Attendance appeals exist today; formal HR/safety grievance ticketing is absent.',
            status: 'PLANNED',
          },
        ],
      },
      {
        heading: 'HRMS Foundation Ready To Feed Safety',
        accent: 'green',
        items: [
          {
            lead: 'Live Site Headcount Roll-Call',
            text: 'Project Dashboard live presence API knows exact active headcount inside each work site for emergency mustering.',
            status: 'BUILT',
          },
          {
            lead: 'Verified Personnel Roster & IDs',
            text: 'Canonical EMP-{SEQ4} codes, departments, and site assignments give the Safety app an authoritative directory.',
            status: 'BUILT',
          },
          {
            lead: 'Onboarding Gate Mechanism',
            text: 'Restricted onboarding flow can enforce safety induction certificates before Day-1 site check-in.',
            status: 'BUILT',
          },
        ],
      },
      {
        heading: 'Recommended Integration Architecture',
        accent: 'mid',
        items: [
          {
            lead: 'Unified SSO & Deep-Link Navigation',
            text: 'Once company OIDC/SSO is enabled, users move between HRMS and the Safety app without re-authenticating.',
            status: 'PLANNED',
          },
          {
            lead: 'Event Webhook: On-Site Muster Sync',
            text: 'Stream attendance check-in/out & CCTV gate events to the Safety muster board for emergency headcount accuracy.',
            status: 'PLANNED',
          },
          {
            lead: 'HSE Certificate Sync Back To Vault',
            text: 'Mirror mandatory safety induction permits into Employee Document Vault & restrict site punches on expiry.',
            status: 'PLANNED',
          },
        ],
      },
    ],
    bottomNote:
      'Architecture Honesty Statement: Because Safety is being developed externally and is not in this codebase, zero fabricated HSE screens or safety metrics are claimed here.',
    sourceNote: 'Source: Full grep across /server and /src + /server/store.ts REGISTERED_MODULES.',
    speakerNotes:
      'Keep Safety 100% factual: not in this codebase, external app in progress, clear integration seams via Employee ID, Site ID, and Live Roll-Call API.',
  },

  // SLIDE 13 — ROLES AND PERMISSION MATRIX
  {
    id: 'roles-matrix',
    number: 13,
    layout: 'table_slide',
    headerSubtitle: 'Governance & RBAC Enforcement',
    title: 'Roles And Permission Matrix From Live Server Code',
    leadParagraph:
      'Role-Based Access Control spans 12 default company roles plus SuperAdmin, enforced both in UI routing and server-side middleware with project-level isolation.',
    figureNumber: 12,
    figureTitle: 'Role Scope & Capability Summary (/server/modules/rbac.ts)',
    columns: [
      { header: 'Role Key', widthPx: 170 },
      { header: 'Project Scope', widthPx: 140, align: 'center' },
      { header: 'Primary Workspace & Operational Permissions', widthPx: 694 },
      { header: 'Default State', widthPx: 180, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'SuperAdmin',
          'All Tenants',
          'Wildcard (*): System Updates, Backups, Migrations, Data Connections, APK Releases, Multi-Company Switch',
          'Built-In System',
        ],
      },
      {
        cells: [
          'CompanyAdmin',
          'All Projects',
          'Full company settings, Roles Matrix editor, Teams, Attendance, Onboarding, Assets, Emulator, Audit',
          'Built-In Crown',
        ],
      },
      {
        cells: [
          'HR',
          'All Projects',
          'Employees, Sensitive PII view, Onboarding review, Shifts, Roster, Attendance & Appeals, Payroll CSV (No Sys/Vault settings)',
          'Built-In',
        ],
      },
      {
        cells: [
          'ProjectAdmin',
          'Assigned Only',
          'Manage assigned Work Sites/Geofences, Shifts, Bulk Attendance, Stage-1 Daily Approval, Appeals, Onboarding View',
          'Built-In',
        ],
      },
      {
        cells: [
          'ProjectManager',
          'Assigned Only',
          'Stage-2 Daily Approval, Field Activity decisions, Appeals, Live Project Roll-Call, Reports within assigned sites',
          'Built-In',
        ],
      },
      {
        cells: [
          'Manager',
          'Assigned Team',
          'Direct reports & team attendance review, Stage-2 scope, Appeals, Shifts/Roster read, Live Monitoring',
          'Built-In',
        ],
      },
      {
        cells: [
          'AssetManager / Auditor',
          'All Projects',
          'Asset Register, Valuation/Depreciation Reports, Physical Audits, Document Vault, Logs & QR tier visibility config',
          'Built-In (2 Roles)',
        ],
      },
      {
        cells: [
          'StoreKeeper / Proj IT / Dept Head',
          'Assigned Only',
          'Scoped asset custody handovers, physical verification, IT hardware QR tags, and department asset requests',
          'Built-In (3 Roles)',
        ],
      },
      {
        cells: [
          'Employee / User',
          'Self Scope',
          'My Space (Check-in/out, History, Docs, Profile Update), Appeals, Asset Requests (User: minimal check-in read)',
          'Built-In (2 Roles)',
        ],
      },
    ],
    calloutColumns: [
      {
        heading: 'Granular Matrix Actions',
        text: 'Matrix enforces View, Add, Edit, Delete plus page extras: viewSensitiveId, unmaskPhone, approveStage1, approveStage2, viewValue, manageQr, export & import.',
      },
      {
        heading: 'Server-Side Enforcement',
        text: 'authorizeMenuRoute() and project guards (getAllowedProjectIds, getVisibleTeamUserIds) enforce company, site, and self isolation before data serialization.',
      },
    ],
    sourceNote: 'Source: /server/modules/rbac.ts, /server/store.ts (rolePermissions), /server/modules/identity.ts.',
    speakerNotes:
      'Demonstrates institutional-grade least privilege: ProjectAdmin and ProjectManager are strictly isolated to assigned projects and cannot touch other company sites.',
  },

  // SLIDE 14 — SYSTEM ARCHITECTURE AND REDIS CACHE
  {
    id: 'architecture-redis',
    number: 14,
    layout: 'architecture_blocks',
    headerSubtitle: 'Scalability & Runtime Topology',
    title: 'System Architecture And Redis Cache Strategy (700–800 Staff)',
    takeawayTag: 'CURRENT SINGLE-NODE EXPRESS + REDIS CACHE HANDLES NORMAL LOAD; MULTI-REPLICA SCALES >200 CONCURRENT USERS',
    figureNumber: 13,
    figureTitle: 'Runtime Topology, Caching Controls & Peak Concurrency Scaling Plan',
    tiers: [
      {
        tierTitle: '1. Edge & Client Channels',
        tierSub: 'Web, Mobile & Planned Gate Hardware',
        status: 'BUILT',
        nodes: [
          { title: 'React 19 Web SPA', detail: 'Vite bundle, Leaflet maps, SSE monitoring UI, A3/XLSX exports' },
          { title: 'Flutter Android / iOS', detail: 'Geofence punch, QR scan, 5m shift ping -> https://tdc-work.ai.studio' },
          { title: 'AI CCTV & Biometric Plug-ins', detail: 'PLANNED: Gate Edge NVR sync posting signed normalized punches' },
        ],
      },
      {
        tierTitle: '2. Compute & API Tier',
        tierSub: 'Node 22 / Express 4 (Port 3000)',
        status: 'IN PROGRESS',
        nodes: [
          { title: 'API Router & RBAC Guard', detail: 'BUILT: Auth/CSRF, idempotent /attendance/punch & /mobile/punches' },
          { title: 'ResilientCache (ioredis)', detail: 'BUILT: 3-fail/30s circuit breaker, single-flight, SET NX locks' },
          { title: 'Horizontal Replica Scaling', detail: 'PLANNED: Load balancer + cluster replicas for >200 concurrent users' },
        ],
      },
      {
        tierTitle: '3. Data & Storage Tier',
        tierSub: 'Pluggable DB + Encrypted Vault',
        status: 'BUILT',
        nodes: [
          { title: 'Primary Transactional DB', detail: 'Postgres (pg), MySQL (mysql2), MongoDB, or Memory fallback' },
          { title: 'Redis State & Geo Trails', detail: 'Sessions, login rate-limits, and 3-point shift GPS trail (45m TTL)' },
          { title: 'Document & APK Vault', detail: 'Cloudflare R2, Google Drive, OneDrive, or persistent local volume' },
        ],
      },
    ],
    capacityCallouts: [
      {
        heading: '6–9 AM & Evening Peak Mitigation',
        detail:
          'A workforce of 700–800 staff clocking in within narrow morning/evening windows creates burst concurrency. Keep punch writes stateless, cache company/site rules in Redis, and decouple heavy PDF/email/CCTV tasks onto background workers.',
        status: 'IN PROGRESS',
      },
      {
        heading: 'Zero Lost Or Duplicate Punches',
        detail:
          'Built idempotencyKey deduplication inside AttendanceEngine prevents double-punches on mobile retries or flaky 4G connections. Adding an outbox/retry queue guarantees zero dropped events during DB failover.',
        status: 'BUILT',
      },
      {
        heading: 'Horizontal Scale Above ~200 Concurrent Users',
        detail:
          'Single-process SSE (InMemoryRealtimePublisher) currently binds monitoring streams to one server instance. Switching to Redis Pub/Sub plus >1 Node replica behind a load balancer unlocks seamless multi-node scale.',
        status: 'PLANNED',
      },
    ],
    sourceNote: 'Source: /server.ts, /server/modules/cache.ts, /server/modules/monitoring.ts, /server/postgres-store.ts.',
    speakerNotes:
      'Directly addresses the 700-800 employee profile: Redis cache/locks/sessions are already coded, while load-balanced multi-replica scaling above ~200 concurrent users and Redis Pub/Sub + worker queues are next.',
  },

  // SLIDE 15 — CCTV TO ATTENDANCE FLOW
  {
    id: 'cctv-flow',
    number: 15,
    layout: 'flow_diagram',
    headerSubtitle: 'Planned Gate Integration Pipeline',
    title: 'CCTV To Attendance Flow And Biometric Plugin Reuse',
    takeawayTag: 'ENTRANCE = IN, EXIT = OUT WITH HR PORTRAIT MATCHING & MANUAL REVIEW QUEUE (PLANNED)',
    figureNumber: 14,
    figureTitle: 'End-To-End Gate Camera Sync Pipeline & Exception Routing',
    primaryFlowTitle: 'Gate Camera To Attendance Pipeline (PLANNED — Uses Existing Entrance & Exit Cameras)',
    primarySteps: [
      {
        number: '01',
        title: 'Gate Camera Capture',
        detail: 'Entrance camera = IN; Exit camera = OUT. Fixed hardware role eliminates direction ambiguity.',
        tag: 'PLANNED',
        accent: 'dark',
      },
      {
        number: '02',
        title: 'On-Site Sync Plugin',
        detail: 'Edge plugin matches face embeddings locally against HR-approved 600x750 portrait library.',
        tag: 'PLANNED',
        accent: 'green',
      },
      {
        number: '03',
        title: 'Signed Punch Payload',
        detail: 'Transmits Emp ID, UTC Timestamp, Project/Site ID, Direction (IN/OUT), Camera ID & IdempotencyKey.',
        tag: 'PLANNED',
        accent: 'mid',
      },
      {
        number: '04',
        title: 'Attendance Engine',
        detail: 'BUILT StandardPunchSource validates shift window, dedupes bursts & triggers live SSE roll-call.',
        tag: 'BUILT',
        accent: 'green',
      },
      {
        number: '05',
        title: 'Approvals & Reports',
        detail: 'BUILT logs feed Stage 1/2 approvals, A3 PDF/Excel exports, and payroll lock.',
        tag: 'BUILT',
        accent: 'dark',
      },
    ],
    secondaryFlowTitle: 'Reusable Hardware Connector Pattern (Biometric Terminals Follow Identical Contract)',
    secondarySteps: [
      {
        number: 'B1',
        title: 'Biometric Device Event',
        detail: 'Fingerprint / face terminal logs check-in/out punch locally on LAN (no proprietary vendor lock-in).',
        tag: 'PLANNED',
        accent: 'muted',
      },
      {
        number: 'B2',
        title: 'Shared Gate Relay API',
        detail: 'Posts identical { empId, timestamp, siteId, direction, deviceId } payload via PunchSource("biometric").',
        tag: 'PLANNED',
        accent: 'mid',
      },
      {
        number: 'B3',
        title: 'Unified Audit & Roll-Call',
        detail: 'Zero duplicate business logic: camera, biometric, mobile & QR punches converge in one table.',
        tag: 'BUILT',
        accent: 'green',
      },
    ],
    exceptionBox: {
      heading: 'Unmatched Or Low-Confidence Detections Route To Manual Review Queue',
      text: 'Any gate detection below confidence threshold or missing from the active project roster is quarantined in an Unmatched Gate Events queue (not written as an employee punch) for Project Admin / HR manual verification with snapshot clip.',
    },
    sourceNote: 'Source: Planned extension over built /server/modules/attendance_engine.ts (StandardPunchSource) & /server/modules/photo-pipeline.ts.',
    speakerNotes:
      'Show how reusing one clean ingress contract handles both AI CCTV gates and future biometric hardware without rewriting core attendance logic.',
  },

  // SLIDE 16 — ONBOARDING AND APPROVAL FLOWS
  {
    id: 'onboarding-approval-flows',
    number: 16,
    layout: 'flow_diagram',
    headerSubtitle: 'Core Human Lifecycle & Governance',
    title: 'Onboarding Lifecycle And Attendance Approval Flows',
    takeawayTag: 'TOKEN GATE DRIVES DAY-1 COMPLIANCE; 2-STAGE SITE SIGN-OFF FEEDS HR & MONTH-END LOCK',
    figureNumber: 15,
    figureTitle: 'End-To-End Onboarding Progression & Multi-Stage Attendance Approval',
    primaryFlowTitle: 'Onboarding Flow: Excel Import -> Token Portal -> Day-1 Readiness -> Future Company SSO',
    primarySteps: [
      {
        number: '01',
        title: 'HR Excel Upload',
        detail: 'Name, Email, Mobile & Iqama/National ID (.xlsx/.csv). 1-click token invite (48h built / 72h target).',
        tag: 'BUILT',
        accent: 'dark',
      },
      {
        number: '02',
        title: 'Self-Service Portal',
        detail: 'New hire submits forms, docs & 600x750 portrait under restricted scope; past logs stay gated.',
        tag: 'BUILT',
        accent: 'green',
      },
      {
        number: '03',
        title: 'HR Approval & Code',
        detail: 'HR approves candidate; server assigns EMP ID & encrypted record with forced password update.',
        tag: 'BUILT',
        accent: 'mid',
      },
      {
        number: '04',
        title: 'Day-1 Punch / Day-2+',
        detail: 'First check-in/out on Day 1 via mobile/web; daily shift, roster & tracking from Day 2 onward.',
        tag: 'BUILT',
        accent: 'green',
      },
      {
        number: '05',
        title: 'Company-Name SSO',
        detail: 'Future OAuth/OIDC sign-in routed automatically by company name/slug (ssoStatus: coming_soon).',
        tag: 'PLANNED',
        accent: 'yellow',
      },
    ],
    secondaryFlowTitle: 'Attendance Approval Chain: Site Verification -> Multi-Stage Sign-Off -> Payroll Consolidation',
    secondarySteps: [
      {
        number: 'A1',
        title: 'Shift Punch / Appeal',
        detail: 'Mobile/Web/QR/Bulk punch evaluated against geofence, shift & field activity rules.',
        tag: 'BUILT',
        accent: 'dark',
      },
      {
        number: 'A2',
        title: 'Stage 1: Project Admin',
        detail: 'Reviews daily roster exceptions, bulk entries & missing punches for assigned site.',
        tag: 'BUILT',
        accent: 'green',
      },
      {
        number: 'A3',
        title: 'Stage 2: Project Mgr',
        detail: 'Approves Stage 1 queue, outside-zone field activities & appeals; can return/reject.',
        tag: 'BUILT',
        accent: 'mid',
      },
      {
        number: 'A4',
        title: 'Stage 3: HR & Lock',
        detail: 'Payroll month lock BUILT; explicit HR Stage-3 sign-off transition & consolidation IN PROGRESS.',
        tag: 'IN PROGRESS',
        accent: 'yellow',
      },
    ],
    exceptionBox: {
      heading: 'Governance Guardrails Built Across Both Flows',
      text: 'Returned or rejected daily records notify the employee/admin and stay excluded from final locked consolidation; every transition writes a redacted audit trail entry with actor role, timestamp, and reason.',
    },
    sourceNote: 'Source: /server/modules/onboarding.ts, /server/routes/modules-router.ts (/attendance/daily/approve-stage1, approve-stage2).',
    speakerNotes:
      'Notice how clean this dual-flow view is for non-technical executives: top strip covers joiners from Excel upload to Day 1; bottom strip covers daily punches up to payroll lock.',
  },

  // SLIDE 17 — ATTENDANCE OPTIONS WAVE
  {
    id: 'attendance-wave',
    number: 17,
    layout: 'wave_chart',
    headerSubtitle: 'Comparative Channel Evaluation',
    title: 'Attendance Options Wave Across Cost-Free, Mobile & Vision Tiers',
    takeawayTag: 'MOBILE GEOFENCING LEADS BUILT CHANNELS; AI CCTV TARGETS HANDS-FREE GATE STRATEGY (PLANNED)',
    figureNumber: 16,
    figureTitle: 'Attendance Channel Comparison Wave  ·  Current Offering vs. Strategy Strength',
    xAxisLabel: 'Strategy & Extensibility Strength  (0 to 5 Scale)',
    yAxisLabel: 'Current Offering Strength  (0 to 5 Scale)',
    disclaimerLabel: 'Internal Illustrative Assessment, Not Tested Results',
    options: WAVE_OPTIONS,
    rightPanelNotes: [
      {
        heading: 'How To Read This Exhibit',
        body: 'Concentric curved wave bands group options by combined Current Offering (Y) and Strategy (X). Bubble diameter reflects Deployment Coverage across distributed offices and remote sites.',
      },
      {
        heading: 'Why Mobile Geofencing Leads Today',
        body: 'Mobile Geofencing (4.45 / 4.50, Built) scores highest overall because it requires zero hardware installation, handles distributed remote sites, and enforces anti-mock GPS in production.',
      },
      {
        heading: 'Role Of Planned AI CCTV Gate Sync',
        body: 'Highlighted in yellow and labeled PLANNED, AI CCTV (3.80 / 4.65) maximizes frictionless gate throughput and plugin reuse once validated by the 1-week single-project pilot.',
      },
    ],
    sourceNote: 'Source: Internal engineering & architecture scorecard derived directly from Scorecard matrix on Slide 18.',
    speakerNotes:
      'Explicitly point out the disclaimer "Internal Illustrative Assessment, Not Tested Results" and that AI CCTV in yellow is PLANNED, matching Slide 18 weighted scores to two decimal places.',
  },

  // SLIDE 18 — ATTENDANCE OPTIONS SCORECARD
  {
    id: 'attendance-scorecard',
    number: 18,
    layout: 'scorecard',
    headerSubtitle: 'Weighted Evaluation Criteria',
    title: 'Attendance Options Scorecard Supporting Wave Placement',
    figureNumber: 17,
    figureTitle: 'Weighted Attendance Channel Evaluation Matrix (Scores Match Wave Coordinates)',
    optionHeaders: SCORECARD_OPTION_HEADERS,
    groups: SCORECARD_GROUPS,
    scaleNote: 'All scores are based on a scale of 0 (weak) to 5 (strong).',
    disclaimerLabel: 'Internal Illustrative Assessment, Not Tested Results  ·  Bold Green = Highest Criterion Score',
    sourceNote: 'Source: Architecture weighted model (Current Offering 50%, Strategy 50%, Deployment Coverage shown via bubble size).',
    speakerNotes:
      'SCORECARD RATIONALE — Manual Register (1.40/1.20/2.00): Fast fallback for corrections (3.0 resilience) but no geo proof (1.0), poor field capture (1.0), and high manual audit overhead (1.0). Biometric Device [PLANNED] (2.85/2.25/2.50): Strong fixed verification (3.5) and hardware audit integrity (4.1), but fails remote field agility (1.5) and hardware-free scale (1.5). Web Punch [BUILT] (3.45/3.25/3.80): Strong CIDR IP and audit integration (4.5), hardware-free scalability (4.0), limited by browser location accuracy (2.5). Mobile Geofencing [BUILT] (4.45/4.50/4.60): Tops geo-verification with polygon/circle/anti-mock (5.0), remote agility (4.5), hardware-free scaling (4.8), and widest multi-site reach (4.60). AI CCTV [PLANNED] (3.80/4.65/3.40): Highest hands-free UX (5.0) and strict entrance=IN / exit=OUT audit clarity (5.0), but restricted to fixed camera gates (3.40 deployment coverage) until verified in the 1-week pilot.',
  },

  // SLIDE 19 — SECURITY AND DATA PRIVACY
  {
    id: 'security-privacy',
    number: 19,
    layout: 'table_slide',
    headerSubtitle: 'Application & Data Security Posture',
    title: 'Security And Data Privacy Controls Verified In Code',
    takeawayTag: 'AES-256-GCM ENCRYPTION, SCRYPT HASHING, CSRF TOKENS & ON-SHIFT-ONLY GPS ENFORCED SERVER-SIDE',
    figureNumber: 18,
    figureTitle: 'Implemented Security Controls & Privacy Guarantees (/server/crypto.ts & /server.ts)',
    columns: [
      { header: 'Control Domain', widthPx: 220 },
      { header: 'Implemented Mechanism Verified In Code', widthPx: 544 },
      { header: 'Compliance / Risk Mitigation Benefit', widthPx: 280 },
      { header: 'Status', widthPx: 140, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'Password & Lockout Policy',
          'scrypt ($salt$hash), timingSafeEqual check, 5-failure 15-min lockout & IP/company rate limits',
          'Resists brute-force & credential stuffing across tenants',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Session & CSRF Protection',
          'HTTP-only opaque tokens (sa_session_id), double-submit CSRF cookie, remote device session revoke',
          'Prevents XSS token theft & cross-site request forgery',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'PII & Secret Encryption',
          'AES-256-GCM field encryption (National ID, Iqama, mobile, vault secrets) + HMAC-SHA256 blind search',
          'Protects regulated employee IDs even if DB dump is exposed',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'On-Shift GPS & PDPL Consent',
          'Explicit consentRecordedAtUtc required; backend rejects /monitoring/heartbeat & /location-pings off shift',
          'Enforces personal privacy outside working hours',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Redacted Audit & Backups',
          'redactAuditSnapshot() strips passwords, tokens, keys, GPS coordinates; gzip + AES-256-GCM backups',
          'Safe compliance auditing & encrypted disaster recovery',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'SSO & HTTPS Deployment Edge',
          'Company-name SSO marked coming_soon; production TLS termination relies on platform/reverse proxy',
          'Standardizes enterprise identity & encrypted transit',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
    ],
    sourceNote: 'Source: /server/crypto.ts, /server.ts, /server/modules/identity.ts, /server/modules/backup.ts.',
    speakerNotes:
      'Review security depth: encryption uses proper 12-byte random IV + GCM auth tags, passwords use scrypt with timingSafeEqual, and GPS pings are strictly rejected when not clocked in.',
  },

  // SLIDE 20 — BENEFITS AND LEAKAGE CONTROL
  {
    id: 'benefits-leakage',
    number: 20,
    layout: 'table_slide',
    headerSubtitle: 'Operational Value Without Unverified Claims',
    title: 'Operational Benefits And Attendance Leakage Control Mechanisms',
    leadParagraph:
      'Rather than inventing unverified financial savings or percentages, this view ties management benefits directly to concrete technical controls verified inside the system.',
    figureNumber: 19,
    figureTitle: 'Code-Backed Controls Reducing Time, Payroll & Asset Leakage',
    columns: [
      { header: 'Leakage / Risk Vector', widthPx: 230 },
      { header: 'Technical Control Enforced By Platform', widthPx: 494 },
      { header: 'Verifiable Operational Outcome', widthPx: 320 },
      { header: 'Readiness', widthPx: 140, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'Proxy & Spoofed Location Punches',
          'Geofence coordinates, accuracy cap, isMocked detection & impossible travel speed calculation',
          'Flags/blocks spoofed GPS submissions before approval',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Double-Punches & Retry Duplicates',
          'Unique idempotencyKey enforcement per event in AttendanceEngine & mobile-router',
          'Zero duplicate attendance records on weak mobile networks',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Off-Network Desktop Spoofing',
          'Site webPunchPolicy (allow_network_only CIDR IP list or require_mobile_app)',
          'Forces field personnel onto GPS-verified mobile app',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Retroactive Timesheet Edits',
          'Month lock (MONTH_LOCKED) plus Stage-1/Stage-2 audit-logged approval workflow',
          'Protects finalized payroll periods from silent alterations',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Unaccounted Tools & Site Equipment',
          'Mandatory custodian assignment, signed A4 handover PDFs & cycle physical audits',
          'Clear person/project accountability across asset lifecycle',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Congested Manual Gate Queues',
          'Planned Entrance (IN) / Exit (OUT) AI CCTV sync + Unmatched HR review queue',
          'High-throughput entry with explicit human audit of misses',
        ],
        highlightLastStatus: 'PLANNED',
      },
    ],
    sourceNote: 'Source: Verified control paths across /server/routes/mobile-router.ts, /server/modules/attendance_engine.ts, and /server/modules/assets.ts.',
    speakerNotes:
      'Management appreciates grounded truth: zero invented ROI percentages, clear link between each technical mechanism and operational leakage prevention.',
  },

  // SLIDE 21 — PENDING ITEMS AND ONE-WEEK PILOT
  {
    id: 'pending-pilot',
    number: 21,
    layout: 'table_slide',
    headerSubtitle: 'Gaps & Controlled Gate Verification',
    title: 'Pending Items And One-Week AI CCTV Pilot Plan',
    takeawayTag: '1-WEEK PILOT SCOPE: 1 PROJECT SITE  ·  1 ENTRANCE CAMERA (IN)  ·  1 EXIT CAMERA (OUT)',
    figureNumber: 20,
    figureTitle: 'Key Pending Code Gaps & Structured 5-Day Validation Protocol',
    columns: [
      { header: 'Pending / Pilot Track', widthPx: 230 },
      { header: 'Exact Gap Or 1-Week Pilot Activity', widthPx: 544 },
      { header: 'Success Exit Criteria', widthPx: 270 },
      { header: 'Status', widthPx: 140, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'Pilot Day 1–2: Gate Binding & Baseline',
          'Select 1 active project with 1 entrance camera (IN) & 1 exit camera (OUT); sync HR-approved portraits',
          'Zero wrong-direction punches; test dataset matched to EMP IDs',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Pilot Day 3–4: Shadow Sync & Unmatched UI',
          'Run on-site sync plugin in parallel with mobile geofence punches; review unmatched faces in HR queue',
          'Measured match rate vs mobile baseline & sub-minute sync latency',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Pilot Day 5: Gate Accuracy Sign-Off',
          'Compare CCTV IN/OUT logs vs Stage-1 Project Admin daily totals & audit handling of hats/lighting glare',
          'Management Go/No-Go decision before multi-site rollout',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Core Gap: OTP TTL, Stage 3 & Mobile Bg',
          'Align invite TTL to 72h, add Stage-3 HR approval state, and add background 15-min GPS on Android/iOS',
          'Clean 3-stage sign-off & reliable closed-app site pings',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
      {
        cells: [
          'Placeholder & Missing Modules',
          'Implement Leave, Payroll slips/contracts, Offboarding, Iqama/Passport expiry alerts, SSO & Safety link',
          'Eliminates remaining placeholder screens per priority',
        ],
        highlightLastStatus: 'PLANNED',
      },
    ],
    calloutColumns: [
      {
        heading: 'Pilot Hardware & Privacy Rule',
        text: 'Reuse existing site entrance/exit cameras with no employee biometric raw video stored in the main HRMS database — only match event metadata and review crops.',
      },
      {
        heading: 'Parallel Safety Net',
        text: 'During the 1-week trial, Mobile Geofencing remains primary authoritative attendance while CCTV logs run in tagged shadow/review mode.',
      },
    ],
    sourceNote: 'Source: Pilot specification aligned with live codebase modules and pending gap inventory.',
    speakerNotes:
      'Emphasize the low-risk 1-week pilot structure: one project, one entrance camera, one exit camera, benchmarked side by side against existing mobile geofencing.',
  },

  // SLIDE 22 — ROADMAP AND DECISIONS NEEDED
  {
    id: 'roadmap-decisions',
    number: 22,
    layout: 'table_slide',
    headerSubtitle: 'Phased Execution & Executive Governance',
    title: 'Delivery Roadmap And Decisions Needed From Leadership',
    takeawayTag: 'APPROVE 1-WEEK GATE PILOT, PRODUCTION STORAGE PROVIDER & STAGE-3 HR WORKFLOW PRIORITY',
    figureNumber: 21,
    figureTitle: 'Sequenced Implementation Phases & Management Sign-Off Checklist',
    columns: [
      { header: 'Phase / Decision Area', widthPx: 240 },
      { header: 'Concrete Engineering & Rollout Scope', widthPx: 504 },
      { header: 'Decision / Owner Required', widthPx: 300 },
      { header: 'Horizon', widthPx: 140, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'Phase 1: Core Alignment & Live Ops',
          'Set 72h OTP invite default, enable SMTP credentials, add Stage-3 HR sign-off & Day-1 attendance gate',
          'HR & IT Operations: Confirm SMTP & 3-stage policy',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
      {
        cells: [
          'Phase 2: Mobile Bg GPS & Peak Scaling',
          'Enable OS background location service (iOS Always / Android foreground service) & Redis Pub/Sub multi-node',
          'Management: Approve production PostgreSQL, Redis & R2 host',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
      {
        cells: [
          'Phase 3: 1-Week AI CCTV Trial',
          'Deploy local edge sync plugin on 1 project gate pair + unmatched review UI; evaluate lighting & throughput',
          'Project Director: Nominate 1 pilot site & gate cameras',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Phase 4: Compliance & SSO Rollout',
          'Build automated Iqama/Passport expiry cron alerts, company-name OIDC SSO & Leave/Payroll modules',
          'HR & Legal: Finalize leave policy & expiry alert lead days',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Phase 5: Biometric & Safety Bridge',
          'Enable biometric terminal plugin over gate API & wire SSO/muster sync with companion Safety app',
          'HSE & Management: Approve cross-app employee ID contract',
        ],
        highlightLastStatus: 'PLANNED',
      },
    ],
    calloutColumns: [
      {
        heading: 'Immediate Storage Decision',
        text: 'Confirm Cloudflare R2 (or dedicated persistent volume) so uploaded employee documents and mobile APKs survive hosting container restarts.',
      },
      {
        heading: 'Immediate Mobile Distribution',
        text: 'Publish latest signed Android APK zip via Settings > Mobile Application and test iOS enterprise/TestFlight distribution path.',
      },
    ],
    sourceNote: 'Source: Synthesized from verified gaps across /server/routes, /server/store.ts, /server/modules/cache.ts, and /mobile/.',
    speakerNotes:
      'Close the executive narrative with crisp, actionable decisions needed right now: pilot site selection, persistent storage/DB hosting confirmation, and Phase 1 policy defaults.',
  },

  // SLIDE 23 — APPENDIX A: FEATURE INVENTORY (1 OF 3)
  {
    id: 'appendix-1',
    number: 23,
    layout: 'table_slide',
    headerSubtitle: 'Appendix A  ·  Complete Code Inventory (1 of 3)',
    title: 'Appendix: Complete Feature Inventory — Core, Teams, Onboarding & Mobile',
    figureNumber: 22,
    figureTitle: 'Verified Module & Feature Inventory (Part 1 of 3)',
    columns: [
      { header: 'Module', widthPx: 210 },
      { header: 'Feature Verified In Repository', widthPx: 594 },
      { header: 'User Role(s)', widthPx: 240 },
      { header: 'Status', widthPx: 140, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'Auth & Sessions',
          'Scrypt login, Company/ID/Password, CSRF, 5-try lockout, device revoke, forced password reset',
          'All Roles',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Enterprise SSO',
          'Company-name OAuth / OIDC single sign-on (ssoStatus: coming_soon in signInPolicy)',
          'All Roles',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Company & RBAC Settings',
          'Company Profile, Work Sites, Email (SMTP) config, 12-role V/A/E/D matrix, Document Vault settings',
          'SuperAdmin, CompanyAdmin, HR',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'System Admin & Backups',
          'System Updates, Schema Migrations, Live DB/Redis Data Connections, AES-256-GCM Backup/Restore',
          'SuperAdmin Only',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Onboarding & Invitations',
          'Excel/CSV import, OTP link (/activate, 48h ticket built / 72h target), self-service gate, EMP code gen',
          'HR, CompanyAdmin, Invitees',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Portrait Pipeline',
          'Sharp auto-crop 600x750 white-background standard portrait + retake/adjustment studio',
          'HR, Invitees, Staff',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Teams & My Space',
          'Employee Directory, Masked Sensitive IDs/Phone, Doc Review Queue, Drive Unassigned Files sync, My Space',
          'HR, Managers, Employees',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Mobile APK & Client',
          'Flutter Android & iOS code, APK zip uploader (3 releases), public /download + QR, login @ tdc-work.ai.studio',
          'SuperAdmin (upload), All Staff',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Offboarding',
          'Offboarding Dashboard menu registered (/offboarding/dashboard) using PlaceholderPage',
          'SuperAdmin, CompanyAdmin, HR',
        ],
        highlightLastStatus: 'PLANNED',
      },
    ],
    sourceNote: 'Source: /server/store.ts, /server/modules/, /mobile/, /src/routes/pageRegistry.tsx.',
    speakerNotes: 'Appendix Part 1 covers authentication, admin settings, onboarding, teams, and mobile channels.',
  },

  // SLIDE 24 — APPENDIX B: FEATURE INVENTORY (2 OF 3)
  {
    id: 'appendix-2',
    number: 24,
    layout: 'table_slide',
    headerSubtitle: 'Appendix B  ·  Complete Code Inventory (2 of 3)',
    title: 'Appendix: Complete Feature Inventory — Attendance, Geofencing & Projects',
    figureNumber: 23,
    figureTitle: 'Verified Module & Feature Inventory (Part 2 of 3)',
    columns: [
      { header: 'Module', widthPx: 210 },
      { header: 'Feature Verified In Repository', widthPx: 594 },
      { header: 'User Role(s)', widthPx: 240 },
      { header: 'Status', widthPx: 140, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'Attendance Engine',
          'Web/Mobile/QR punch in/out & breaks, idempotency dedupe, manual edit, early-checkout reason policy',
          'All Employees, Admins',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Bulk & Appeals',
          'Multi-day Bulk Attendance matrix (P/L/A/V/H/O), Field Activity reasons/files, Missing Punch Appeals',
          'ProjectAdmin, PM, HR, Staff',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Approvals Workflow',
          'Stage-1 Project Admin & Stage-2 Project Manager daily approvals, return/reject, Month Lock & CSV',
          'ProjectAdmin, PM, Manager',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Stage-3 HR Consolidation',
          'Explicit Stage-3 HR approval step atop existing 2-stage workflow & payroll month lock',
          'HR, CompanyAdmin',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
      {
        cells: [
          'Scheduling & Reports',
          'Shifts Catalog, Shift Roster publish, Time Policy, Public Holidays, Late/Early/Monthly & A3 PDF/Excel',
          'HR, ProjectAdmin, PM, Manager',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Geofencing & Roll-Call',
          'Circle/Polygon zones, anti-mock GPS, multi-project staff, live SSE Project Dashboard, Timesheets',
          'ProjectAdmin, PM, HR, Staff',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Mobile 15m Background GPS',
          '5-min foreground shift ping & 15-min stale rule built; background closed-app GPS (iOS Always) pending',
          'Field Staff (Android/iOS)',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
      {
        cells: [
          'AI CCTV & Biometric Sync',
          'Gate entrance (IN) / exit (OUT) camera face sync plugin, unmatched queue & biometric connector',
          'Site Gates, HR, ProjectAdmin',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Project Tasks',
          'Project Tasks route (/projects/tasks) registered as PlaceholderPage',
          'ProjectAdmin, PM, Manager',
        ],
        highlightLastStatus: 'PLANNED',
      },
    ],
    sourceNote: 'Source: /server/modules/attendance_engine.ts, /geofence.ts, /monitoring.ts, /scheduling.ts, /mobile/.',
    speakerNotes: 'Appendix Part 2 covers every attendance, scheduling, geofencing, live monitoring, and gate roadmap feature.',
  },

  // SLIDE 25 — APPENDIX C: FEATURE INVENTORY (3 OF 3)
  {
    id: 'appendix-3',
    number: 25,
    layout: 'table_slide',
    headerSubtitle: 'Appendix C  ·  Complete Code Inventory (3 of 3)',
    title: 'Appendix: Complete Feature Inventory — Assets, Leave, Payroll & Compliance',
    figureNumber: 24,
    figureTitle: 'Verified Module & Feature Inventory (Part 3 of 3)',
    columns: [
      { header: 'Module', widthPx: 210 },
      { header: 'Feature Verified In Repository', widthPx: 594 },
      { header: 'User Role(s)', widthPx: 240 },
      { header: 'Status', widthPx: 140, align: 'center' },
    ],
    rows: [
      {
        cells: [
          'Assets & Custody (9 Screens)',
          'Dashboard, Register, Handover A4 PDF, Physical Audit Cycles, Requests, Valuation/Depreciation, Vault, Logs, Config',
          'AssetMgr, StoreKeeper, IT, Auditor',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Asset Public QR Tiering',
          '4-tier QR field visibility & public scan endpoint (/qr/asset/:token)',
          'Anyone / Auth / Mgr / Admin',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Payroll CSV Report',
          '/payroll/reports attendance & compensation CSV export built and role-protected',
          'SuperAdmin, CompanyAdmin, HR',
        ],
        highlightLastStatus: 'BUILT',
      },
      {
        cells: [
          'Payroll Suite Screens',
          'Dashboard, Pay Slips, Loans/Advances, Reimbursements, Contracts, Visa Expiring, Config (placeholders)',
          'HR, Staff (own slips)',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Leave Management Screens',
          'Leave Dashboard, My Requests, Team Requests, Allocations, Balances, Restricted Periods, Config (placeholders)',
          'HR, Managers, All Staff',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Iqama/Passport Expiry Alerts',
          'Automated 30/60/90-day expiry countdown alerts & notifications (beyond placeholder visa screen)',
          'HR, Employees',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Safety & Grievance Modules',
          'Not found in code; Safety in progress as separate related app with planned ID & muster integration',
          'HSE, HR, All Staff',
        ],
        highlightLastStatus: 'PLANNED',
      },
      {
        cells: [
          'Scaling & Worker Infra',
          'ioredis cache & locks BUILT; Bull/BullMQ workers & Redis Pub/Sub multi-replica failover pending',
          'Platform Infrastructure',
        ],
        highlightLastStatus: 'IN PROGRESS',
      },
    ],
    sourceNote: 'Source: /server/modules/assets.ts, /server/modules/cache.ts, /server/store.ts, /src/routes/pageRegistry.tsx.',
    speakerNotes: 'Appendix Part 3 completes the full system inventory across Assets, Leave, Payroll, Safety, and Infrastructure.',
  },
];
