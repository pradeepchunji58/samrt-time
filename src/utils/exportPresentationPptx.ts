import PptxGenJS from 'pptxgenjs';
import {
  computeGroupWeightedTotals,
  DECK_COLORS,
  DECK_META,
  PRESENTATION_SLIDES,
  PX_TO_PT,
  SLIDE_HEIGHT_IN,
  SLIDE_HEIGHT_PX,
  SLIDE_WIDTH_IN,
  SLIDE_WIDTH_PX,
  type BuildStatus,
  type SlideSpec,
} from '../presentation/deckData';

const FONT_BODY = 'Figtree';
const FONT_QUOTE = 'Newsreader';

const PptxConstructor: typeof PptxGenJS =
  (PptxGenJS as unknown as { default?: typeof PptxGenJS }).default ?? PptxGenJS;

function pxIn(px: number): number {
  return Number((px / 96).toFixed(4));
}

function pt(px: number): number {
  return Number((px * PX_TO_PT).toFixed(2));
}

function hex(color: string): string {
  return color.replace(/^#/, '').toUpperCase();
}

function statusColors(status: BuildStatus): { fill: string; text: string; border: string } {
  if (status === 'BUILT') {
    return { fill: hex(DECK_COLORS.tint), text: hex(DECK_COLORS.darkGreen), border: hex(DECK_COLORS.midGreen) };
  }
  if (status === 'IN PROGRESS') {
    return { fill: hex(DECK_COLORS.surface), text: hex(DECK_COLORS.green), border: hex(DECK_COLORS.green) };
  }
  return { fill: hex(DECK_COLORS.yellow), text: hex(DECK_COLORS.darkGreen), border: hex(DECK_COLORS.darkGreen) };
}

interface Point2D {
  x: number;
  y: number;
}

function clipPolygonEdge(
  poly: Point2D[],
  inside: (p: Point2D) => boolean,
  intersect: (a: Point2D, b: Point2D) => Point2D,
): Point2D[] {
  if (poly.length === 0) return [];
  const out: Point2D[] = [];
  let prev = poly[poly.length - 1];
  let prevIn = inside(prev);
  for (const curr of poly) {
    const currIn = inside(curr);
    if (currIn) {
      if (!prevIn) out.push(intersect(prev, curr));
      out.push(curr);
    } else if (prevIn) {
      out.push(intersect(prev, curr));
    }
    prev = curr;
    prevIn = currIn;
  }
  return out;
}

function clipCircleToBoxPoints(
  cx: number,
  cy: number,
  r: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  segments = 72,
): Array<{ x: number; y: number; moveTo?: boolean } | { close: true }> | null {
  let poly: Point2D[] = [];
  for (let i = 0; i < segments; i++) {
    const ang = (i / segments) * Math.PI * 2;
    poly.push({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) });
  }
  const minX = rx;
  const maxX = rx + rw;
  const minY = ry;
  const maxY = ry + rh;

  poly = clipPolygonEdge(
    poly,
    (p) => p.x >= minX,
    (a, b) => {
      const t = (minX - a.x) / (b.x - a.x || 1e-9);
      return { x: minX, y: a.y + t * (b.y - a.y) };
    },
  );
  poly = clipPolygonEdge(
    poly,
    (p) => p.x <= maxX,
    (a, b) => {
      const t = (maxX - a.x) / (b.x - a.x || 1e-9);
      return { x: maxX, y: a.y + t * (b.y - a.y) };
    },
  );
  poly = clipPolygonEdge(
    poly,
    (p) => p.y >= minY,
    (a, b) => {
      const t = (minY - a.y) / (b.y - a.y || 1e-9);
      return { x: a.x + t * (b.x - a.x), y: minY };
    },
  );
  poly = clipPolygonEdge(
    poly,
    (p) => p.y <= maxY,
    (a, b) => {
      const t = (maxY - a.y) / (b.y - a.y || 1e-9);
      return { x: a.x + t * (b.x - a.x), y: maxY };
    },
  );

  if (poly.length < 3) return null;
  const pts: Array<{ x: number; y: number; moveTo?: boolean } | { close: true }> = poly.map((p, idx) => ({
    x: pxIn(Math.max(0, Math.min(rw, p.x - rx))),
    y: pxIn(Math.max(0, Math.min(rh, p.y - ry))),
    ...(idx === 0 ? { moveTo: true } : {}),
  }));
  pts.push({ close: true });
  return pts;
}

function clipWaveArcStrokePoints(
  cx: number,
  cy: number,
  r: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  segments = 64,
): Array<{ x: number; y: number; moveTo?: boolean }> | null {
  // Circle centered at top-right (cx, cy) spans angles pi/2 (bottom) to pi (left) inside plot box
  const inBox = (p: Point2D) => p.x >= rx && p.x <= rx + rw && p.y >= ry && p.y <= ry + rh;
  const ptsInside: Point2D[] = [];
  for (let i = 0; i <= segments; i++) {
    const theta = (Math.PI / 2) + (i / segments) * (Math.PI / 2);
    const p = { x: cx + r * Math.cos(theta), y: cy + r * Math.sin(theta) };
    if (inBox(p)) {
      ptsInside.push(p);
    }
  }
  if (ptsInside.length < 2) return null;
  return ptsInside.map((p, idx) => ({
    x: pxIn(Math.max(0, Math.min(rw, p.x - rx))),
    y: pxIn(Math.max(0, Math.min(rh, p.y - ry))),
    ...(idx === 0 ? { moveTo: true } : {}),
  }));
}

function addHLine(slide: PptxGenJS.Slide, xPx: number, yPx: number, wPx: number, colorHex: string, widthPt = 0.75) {
  slide.addShape('line', {
    x: pxIn(xPx),
    y: pxIn(yPx),
    w: pxIn(wPx),
    h: 0,
    line: { color: hex(colorHex), width: widthPt },
  });
}

function addRect(
  slide: PptxGenJS.Slide,
  xPx: number,
  yPx: number,
  wPx: number,
  hPx: number,
  opts: { fill?: string; borderColor?: string; borderPt?: number },
) {
  slide.addShape('rect', {
    x: pxIn(xPx),
    y: pxIn(yPx),
    w: pxIn(wPx),
    h: pxIn(hPx),
    fill: opts.fill ? { color: hex(opts.fill) } : { type: 'none' },
    line: opts.borderColor
      ? { color: hex(opts.borderColor), width: opts.borderPt ?? 0.75 }
      : { type: 'none' },
  });
}

function addRunningHeader(slide: PptxGenJS.Slide, subtitle: string) {
  slide.addText(DECK_META.roleLine, {
    x: pxIn(48),
    y: pxIn(13),
    w: pxIn(800),
    h: pxIn(18),
    fontFace: FONT_BODY,
    fontSize: pt(9.5),
    bold: true,
    color: hex(DECK_COLORS.muted),
    margin: 0,
  });

  slide.addText(
    [
      { text: DECK_META.brandLine, options: { bold: true, color: hex(DECK_COLORS.darkGreen), fontSize: pt(12.5) } },
      { text: '  ·  ', options: { color: hex(DECK_COLORS.muted), fontSize: pt(12.5) } },
      { text: subtitle, options: { color: hex(DECK_COLORS.body), fontSize: pt(12.5) } },
    ],
    {
      x: pxIn(48),
      y: pxIn(31),
      w: pxIn(920),
      h: pxIn(24),
      fontFace: FONT_BODY,
      margin: 0,
    },
  );

  slide.addText(DECK_META.dateLabel, {
    x: pxIn(980),
    y: pxIn(32),
    w: pxIn(252),
    h: pxIn(22),
    fontFace: FONT_BODY,
    fontSize: pt(11),
    color: hex(DECK_COLORS.muted),
    align: 'right',
    margin: 0,
  });

  addHLine(slide, 48, 60, 1184, DECK_COLORS.rule, 0.75);
}

function addSlideTitle(slide: PptxGenJS.Slide, title: string, wPx = 1040) {
  slide.addText(title, {
    x: pxIn(48),
    y: pxIn(69),
    w: pxIn(wPx),
    h: pxIn(36),
    fontFace: FONT_BODY,
    fontSize: pt(23.5),
    bold: true,
    color: hex(DECK_COLORS.green),
    margin: 0,
  });
}

function addYellowTag(slide: PptxGenJS.Slide, text: string, topPx: number, leftPx = 48) {
  const estWidthPx = Math.min(1184, Math.max(190, Math.round(text.length * 7.1 + 24)));
  addRect(slide, leftPx, topPx, estWidthPx, 23, { fill: DECK_COLORS.yellow });
  slide.addText(text, {
    x: pxIn(leftPx),
    y: pxIn(topPx),
    w: pxIn(estWidthPx),
    h: pxIn(23),
    fontFace: FONT_BODY,
    fontSize: pt(10.2),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    align: 'center',
    valign: 'middle',
    margin: 0,
  });
}

function addStatusTag(slide: PptxGenJS.Slide, status: BuildStatus, rightXpx: number, topPx: number) {
  const wPx = status === 'IN PROGRESS' ? 92 : status === 'PLANNED' ? 74 : 58;
  const xPx = rightXpx - wPx;
  const c = statusColors(status);
  addRect(slide, xPx, topPx, wPx, 19, { fill: c.fill, borderColor: c.border, borderPt: 0.75 });
  slide.addText(status, {
    x: pxIn(xPx),
    y: pxIn(topPx),
    w: pxIn(wPx),
    h: pxIn(19),
    fontFace: FONT_BODY,
    fontSize: pt(9.5),
    bold: true,
    color: c.text,
    align: 'center',
    valign: 'middle',
    margin: 0,
  });
}

function addFigureBar(slide: PptxGenJS.Slide, num: number, title: string, topPx: number) {
  addRect(slide, 0, topPx, 1232, 30, { fill: DECK_COLORS.surface });
  addHLine(slide, 0, topPx + 30, 1232, DECK_COLORS.rule, 0.75);
  slide.addText(
    [
      { text: `Figure ${num}   `, options: { bold: true, color: hex(DECK_COLORS.darkGreen), fontSize: pt(12.2) } },
      { text: title, options: { color: hex(DECK_COLORS.body), fontSize: pt(12.2) } },
    ],
    {
      x: pxIn(48),
      y: pxIn(topPx),
      w: pxIn(1168),
      h: pxIn(30),
      fontFace: FONT_BODY,
      valign: 'middle',
      margin: 0,
    },
  );
}

function addSlideFooter(slide: PptxGenJS.Slide, slideNumber: number, sourceNote?: string) {
  if (sourceNote) {
    slide.addText(sourceNote, {
      x: pxIn(48),
      y: pxIn(648),
      w: pxIn(1184),
      h: pxIn(20),
      fontFace: FONT_BODY,
      fontSize: pt(10),
      color: hex(DECK_COLORS.muted),
      margin: 0,
    });
  }
  addHLine(slide, 48, 672, 1184, DECK_COLORS.rule, 0.75);
  slide.addText(DECK_META.copyright, {
    x: pxIn(48),
    y: pxIn(680),
    w: pxIn(1060),
    h: pxIn(20),
    fontFace: FONT_BODY,
    fontSize: pt(10),
    color: hex(DECK_COLORS.muted),
    margin: 0,
  });
  slide.addText(String(slideNumber), {
    x: pxIn(1160),
    y: pxIn(679),
    w: pxIn(72),
    h: pxIn(22),
    fontFace: FONT_BODY,
    fontSize: pt(11),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    align: 'right',
    margin: 0,
  });
}

function renderCoverSlide(slide: PptxGenJS.Slide, spec: Extract<SlideSpec, { layout: 'cover' }>) {
  // Concentric clipped arcs on right side matching SVG cx=1280, cy=300
  const rings = [
    { r: 540, color: DECK_COLORS.tint },
    { r: 415, color: DECK_COLORS.brightGreen },
    { r: 290, color: DECK_COLORS.midGreen },
    { r: 170, color: DECK_COLORS.green },
  ];
  for (const ring of rings) {
    const pts = clipCircleToBoxPoints(1280, 300, ring.r, 0, 0, SLIDE_WIDTH_PX, SLIDE_HEIGHT_PX);
    if (pts) {
      slide.addShape('custGeom' as PptxGenJS.SHAPE_NAME, {
        x: 0,
        y: 0,
        w: SLIDE_WIDTH_IN,
        h: SLIDE_HEIGHT_IN,
        points: pts,
        fill: { color: hex(ring.color) },
        line: { type: 'none' },
      });
    }
  }

  addRect(slide, 0, 0, 1280, 8, { fill: DECK_COLORS.darkGreen });
  addHLine(slide, 48, 672, 1184, DECK_COLORS.rule, 0.75);

  slide.addText(spec.kicker, {
    x: pxIn(48),
    y: pxIn(82),
    w: pxIn(720),
    h: pxIn(22),
    fontFace: FONT_BODY,
    fontSize: pt(11),
    bold: true,
    color: hex(DECK_COLORS.green),
    margin: 0,
  });

  slide.addText(spec.title, {
    x: pxIn(48),
    y: pxIn(124),
    w: pxIn(680),
    h: pxIn(160),
    fontFace: FONT_BODY,
    fontSize: pt(36),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    valign: 'top',
    margin: 0,
  });

  slide.addText(spec.subtitle, {
    x: pxIn(48),
    y: pxIn(294),
    w: pxIn(640),
    h: pxIn(82),
    fontFace: FONT_BODY,
    fontSize: pt(14.5),
    color: hex(DECK_COLORS.body),
    valign: 'top',
    margin: 0,
  });

  addYellowTag(slide, spec.takeawayTag, 392, 48);
  addHLine(slide, 48, 468, 640, DECK_COLORS.rule, 0.75);

  spec.metadata.forEach((m, idx) => {
    const rowY = 484 + idx * 30;
    slide.addText(m.label, {
      x: pxIn(48),
      y: pxIn(rowY),
      w: pxIn(150),
      h: pxIn(24),
      fontFace: FONT_BODY,
      fontSize: pt(12.5),
      bold: true,
      color: hex(DECK_COLORS.darkGreen),
      margin: 0,
    });
    slide.addText(m.value, {
      x: pxIn(200),
      y: pxIn(rowY),
      w: pxIn(510),
      h: pxIn(24),
      fontFace: FONT_BODY,
      fontSize: pt(12.5),
      color: hex(DECK_COLORS.body),
      margin: 0,
    });
  });

  addSlideFooter(slide, spec.number);
}

function renderExecutiveTakeaways(
  slide: PptxGenJS.Slide,
  spec: Extract<SlideSpec, { layout: 'executive_takeaways' }>,
) {
  addRunningHeader(slide, spec.headerSubtitle);
  addSlideTitle(slide, spec.title);

  addHLine(slide, 48, 114, 1184, DECK_COLORS.green, 1.5);
  slide.addText(spec.quote, {
    x: pxIn(48),
    y: pxIn(122),
    w: pxIn(1184),
    h: pxIn(58),
    fontFace: FONT_QUOTE,
    fontSize: pt(20.5),
    italic: true,
    color: hex(DECK_COLORS.darkGreen),
    valign: 'top',
    margin: 0,
  });
  slide.addText(spec.quoteAttribution, {
    x: pxIn(48),
    y: pxIn(182),
    w: pxIn(1184),
    h: pxIn(18),
    fontFace: FONT_BODY,
    fontSize: pt(10.8),
    bold: true,
    color: hex(DECK_COLORS.muted),
    margin: 0,
  });
  addHLine(slide, 48, 204, 1184, DECK_COLORS.rule, 0.75);

  addYellowTag(slide, spec.takeawayTag, 214, 48);
  addFigureBar(slide, spec.figureNumber, spec.figureTitle, 252);

  const cardW = 583;
  const cardH = 156;
  spec.cards.forEach((card, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 48 + col * (cardW + 18);
    const y = 296 + row * (cardH + 16);

    addRect(slide, x, y, cardW, cardH, { fill: DECK_COLORS.bg, borderColor: DECK_COLORS.rule, borderPt: 0.75 });
    addRect(slide, x, y, cardW, 3.5, { fill: DECK_COLORS.green });

    slide.addText(card.title, {
      x: pxIn(x + 15),
      y: pxIn(y + 12),
      w: pxIn(cardW - 30),
      h: pxIn(22),
      fontFace: FONT_BODY,
      fontSize: pt(14.5),
      bold: true,
      color: hex(DECK_COLORS.darkGreen),
      margin: 0,
    });
    slide.addText(card.body, {
      x: pxIn(x + 15),
      y: pxIn(y + 38),
      w: pxIn(cardW - 30),
      h: pxIn(78),
      fontFace: FONT_BODY,
      fontSize: pt(12.5),
      color: hex(DECK_COLORS.body),
      valign: 'top',
      margin: 0,
    });
    addHLine(slide, x + 15, y + 122, cardW - 30, DECK_COLORS.surface, 0.75);
    slide.addText(card.statusNote, {
      x: pxIn(x + 15),
      y: pxIn(y + 128),
      w: pxIn(cardW - 30),
      h: pxIn(20),
      fontFace: FONT_BODY,
      fontSize: pt(11.2),
      bold: true,
      color: hex(DECK_COLORS.green),
      margin: 0,
    });
  });

  addSlideFooter(slide, spec.number, spec.sourceNote);
}

function renderTableSlide(slide: PptxGenJS.Slide, spec: Extract<SlideSpec, { layout: 'table_slide' }>) {
  addRunningHeader(slide, spec.headerSubtitle);
  addSlideTitle(slide, spec.title);

  const hasLead = Boolean(spec.leadParagraph);
  const hasTag = Boolean(spec.takeawayTag);
  const figTop = hasTag && hasLead ? 174 : hasTag || hasLead ? 150 : 118;
  const tableTop = figTop + 38;
  const isDense = spec.rows.length >= 8;

  if (hasLead && spec.leadParagraph) {
    slide.addText(spec.leadParagraph, {
      x: pxIn(48),
      y: pxIn(109),
      w: pxIn(1184),
      h: pxIn(34),
      fontFace: FONT_BODY,
      fontSize: pt(12.6),
      color: hex(DECK_COLORS.body),
      valign: 'top',
      margin: 0,
    });
  }

  if (hasTag && spec.takeawayTag) {
    addYellowTag(slide, spec.takeawayTag, hasLead ? 144 : 114, 48);
  }

  addFigureBar(slide, spec.figureNumber, spec.figureTitle, figTop);

  const totalColW = spec.columns.reduce((sum, c) => sum + c.widthPx, 0) || 1184;
  const colW = spec.columns.map((c) => pxIn((c.widthPx / totalColW) * 1184));

  const headerRow: PptxGenJS.TableRow = spec.columns.map((col) => ({
    text: col.header,
    options: {
      fill: { color: hex(DECK_COLORS.darkGreen) },
      color: hex(DECK_COLORS.white),
      bold: true,
      fontFace: FONT_BODY,
      fontSize: pt(11.5),
      align: col.align ?? 'left',
      valign: 'middle',
      border: { type: 'solid', color: hex(DECK_COLORS.darkGreen), pt: 0.75 },
      margin: [4, 7, 4, 7],
    },
  }));

  const bodyFontPx = isDense ? 11.2 : 12.0;
  const vPad = isDense ? 3 : 5;

  const dataRows: PptxGenJS.TableRow[] = spec.rows.map((r, rIdx) => {
    const bg = rIdx % 2 === 1 ? hex(DECK_COLORS.surface) : hex(DECK_COLORS.white);
    const cells: PptxGenJS.TableCell[] = r.cells.map((cellText, cIdx) => ({
      text: cellText,
      options: {
        fill: { color: bg },
        color: cIdx === 0 ? hex(DECK_COLORS.darkGreen) : hex(DECK_COLORS.body),
        bold: cIdx === 0 || Boolean(r.boldRow),
        fontFace: FONT_BODY,
        fontSize: pt(bodyFontPx),
        align: spec.columns[cIdx]?.align ?? 'left',
        valign: 'middle',
        border: { type: 'solid', color: hex(DECK_COLORS.rule), pt: 0.5 },
        margin: [vPad, 7, vPad, 7],
      },
    }));

    if (r.highlightLastStatus) {
      const sc = statusColors(r.highlightLastStatus);
      cells.push({
        text: r.highlightLastStatus,
        options: {
          fill: { color: sc.fill },
          color: sc.text,
          bold: true,
          fontFace: FONT_BODY,
          fontSize: pt(9.8),
          align: 'center',
          valign: 'middle',
          border: { type: 'solid', color: sc.border, pt: 0.75 },
          margin: [vPad, 4, vPad, 4],
        },
      });
    }
    return cells;
  });

  const availTableH = spec.calloutColumns?.length ? 545 - tableTop : 636 - tableTop;
  const rowCount = 1 + dataRows.length;
  const rowHIn = pxIn(Math.min(isDense ? 44 : 58, Math.max(24, Math.floor(availTableH / rowCount))));

  slide.addTable([headerRow, ...dataRows], {
    x: pxIn(48),
    y: pxIn(tableTop),
    w: pxIn(1184),
    colW,
    rowH: rowHIn,
    autoPage: false,
  });

  if (spec.calloutColumns && spec.calloutColumns.length > 0) {
    const calloutTop = 562;
    const cw = 584;
    spec.calloutColumns.slice(0, 2).forEach((c, i) => {
      const cx = 48 + i * (cw + 16);
      addRect(slide, cx, calloutTop, cw, 74, { fill: DECK_COLORS.surface });
      addRect(slide, cx, calloutTop, 4, 74, { fill: DECK_COLORS.green });
      slide.addText(c.heading, {
        x: pxIn(cx + 14),
        y: pxIn(calloutTop + 8),
        w: pxIn(cw - 24),
        h: pxIn(19),
        fontFace: FONT_BODY,
        fontSize: pt(12),
        bold: true,
        color: hex(DECK_COLORS.darkGreen),
        margin: 0,
      });
      slide.addText(c.text, {
        x: pxIn(cx + 14),
        y: pxIn(calloutTop + 28),
        w: pxIn(cw - 24),
        h: pxIn(40),
        fontFace: FONT_BODY,
        fontSize: pt(11.3),
        color: hex(DECK_COLORS.body),
        valign: 'top',
        margin: 0,
      });
    });
  }

  addSlideFooter(slide, spec.number, spec.sourceNote);
}

function renderModuleProfile(slide: PptxGenJS.Slide, spec: Extract<SlideSpec, { layout: 'module_profile' }>) {
  addRunningHeader(slide, spec.headerSubtitle);
  addSlideTitle(slide, spec.title, 1080);
  addStatusTag(slide, spec.primaryStatus, 1232, 76);
  addYellowTag(slide, spec.takeawayTag, 112, 48);

  addHLine(slide, 48, 146, 1184, DECK_COLORS.rule, 0.75);
  const metaW = 385;
  spec.scopeMeta.slice(0, 3).forEach((m, idx) => {
    slide.addText(
      [
        { text: `${m.label}: `, options: { bold: true, color: hex(DECK_COLORS.darkGreen), fontSize: pt(11) } },
        { text: m.value, options: { color: hex(DECK_COLORS.body), fontSize: pt(11) } },
      ],
      {
        x: pxIn(48 + idx * (metaW + 14)),
        y: pxIn(150),
        w: pxIn(metaW),
        h: pxIn(30),
        fontFace: FONT_BODY,
        valign: 'middle',
        margin: 0,
      },
    );
  });
  addHLine(slide, 48, 182, 1184, DECK_COLORS.rule, 0.75);

  addFigureBar(slide, spec.figureNumber, spec.figureTitle, 188);

  const colW = 382.6;
  const colGap = 18;
  const colTop = 230;
  const colH = 354;

  spec.columns.forEach((col, cIdx) => {
    const cx = 48 + cIdx * (colW + colGap);
    const topColor =
      col.accent === 'green'
        ? DECK_COLORS.green
        : col.accent === 'mid'
          ? DECK_COLORS.midGreen
          : col.accent === 'yellow'
            ? DECK_COLORS.darkGreen
            : DECK_COLORS.muted;

    addRect(slide, cx, colTop, colW, colH, {
      fill: col.accent === 'yellow' ? '#FBFCFA' : DECK_COLORS.bg,
      borderColor: DECK_COLORS.rule,
      borderPt: 0.75,
    });
    addRect(slide, cx, colTop, colW, 4, { fill: topColor });

    slide.addText(col.heading, {
      x: pxIn(cx + 14),
      y: pxIn(colTop + 12),
      w: pxIn(colW - 28),
      h: pxIn(24),
      fontFace: FONT_BODY,
      fontSize: pt(14),
      bold: true,
      color: hex(DECK_COLORS.darkGreen),
      margin: 0,
    });
    addHLine(slide, cx + 14, colTop + 40, colW - 28, DECK_COLORS.rule, 0.75);

    col.items.forEach((item, iIdx) => {
      const itemY = colTop + 50 + iIdx * 98;
      slide.addText(item.lead, {
        x: pxIn(cx + 14),
        y: pxIn(itemY),
        w: pxIn(item.status ? colW - 110 : colW - 28),
        h: pxIn(20),
        fontFace: FONT_BODY,
        fontSize: pt(12.2),
        bold: true,
        color: hex(DECK_COLORS.green),
        margin: 0,
      });
      if (item.status) {
        addStatusTag(slide, item.status, cx + colW - 14, itemY);
      }
      slide.addText(item.text, {
        x: pxIn(cx + 14),
        y: pxIn(itemY + 23),
        w: pxIn(colW - 28),
        h: pxIn(68),
        fontFace: FONT_BODY,
        fontSize: pt(11.6),
        color: hex(DECK_COLORS.body),
        valign: 'top',
        margin: 0,
      });
    });
  });

  addRect(slide, 48, 594, 1184, 46, { fill: DECK_COLORS.surface });
  addRect(slide, 48, 594, 4, 46, { fill: DECK_COLORS.green });
  slide.addText(spec.bottomNote, {
    x: pxIn(62),
    y: pxIn(596),
    w: pxIn(1158),
    h: pxIn(42),
    fontFace: FONT_BODY,
    fontSize: pt(11.8),
    color: hex(DECK_COLORS.darkGreen),
    valign: 'middle',
    margin: 0,
  });

  addSlideFooter(slide, spec.number, spec.sourceNote);
}

function renderArchitectureBlocks(
  slide: PptxGenJS.Slide,
  spec: Extract<SlideSpec, { layout: 'architecture_blocks' }>,
) {
  addRunningHeader(slide, spec.headerSubtitle);
  addSlideTitle(slide, spec.title);
  addYellowTag(slide, spec.takeawayTag, 112, 48);
  addFigureBar(slide, spec.figureNumber, spec.figureTitle, 148);

  const leftW = 760;
  const tierH = 132;
  const tierGap = 20;

  spec.tiers.forEach((tier, tIdx) => {
    const ty = 190 + tIdx * (tierH + tierGap);
    addRect(slide, 48, ty, leftW, tierH, { fill: DECK_COLORS.surface, borderColor: DECK_COLORS.rule, borderPt: 0.75 });
    addRect(slide, 48, ty, 4, tierH, { fill: DECK_COLORS.green });

    slide.addText(
      [
        { text: tier.tierTitle, options: { bold: true, color: hex(DECK_COLORS.darkGreen), fontSize: pt(13.2) } },
        { text: `   ${tier.tierSub}`, options: { color: hex(DECK_COLORS.muted), fontSize: pt(11.2) } },
      ],
      {
        x: pxIn(62),
        y: pxIn(ty + 8),
        w: pxIn(560),
        h: pxIn(22),
        fontFace: FONT_BODY,
        margin: 0,
      },
    );
    addStatusTag(slide, tier.status, 48 + leftW - 12, ty + 8);

    const nodeW = 235;
    tier.nodes.forEach((n, nIdx) => {
      const nx = 62 + nIdx * (nodeW + 13);
      const ny = ty + 36;
      addRect(slide, nx, ny, nodeW, 84, { fill: DECK_COLORS.white, borderColor: DECK_COLORS.rule, borderPt: 0.75 });
      slide.addText(n.title, {
        x: pxIn(nx + 9),
        y: pxIn(ny + 7),
        w: pxIn(nodeW - 18),
        h: pxIn(20),
        fontFace: FONT_BODY,
        fontSize: pt(11.8),
        bold: true,
        color: hex(DECK_COLORS.green),
        margin: 0,
      });
      slide.addText(n.detail, {
        x: pxIn(nx + 9),
        y: pxIn(ny + 29),
        w: pxIn(nodeW - 18),
        h: pxIn(48),
        fontFace: FONT_BODY,
        fontSize: pt(11),
        color: hex(DECK_COLORS.body),
        valign: 'top',
        margin: 0,
      });
    });

    if (tIdx < spec.tiers.length - 1) {
      slide.addText('▼  ▲', {
        x: pxIn(48),
        y: pxIn(ty + tierH + 1),
        w: pxIn(leftW),
        h: pxIn(18),
        fontFace: FONT_BODY,
        fontSize: pt(10.5),
        bold: true,
        color: hex(DECK_COLORS.green),
        align: 'center',
        valign: 'middle',
        margin: 0,
      });
    }
  });

  const rightX = 830;
  const rightW = 402;
  const boxH = 140;
  spec.capacityCallouts.forEach((c, idx) => {
    const cy = 190 + idx * (boxH + 13);
    addRect(slide, rightX, cy, rightW, boxH, { fill: DECK_COLORS.white, borderColor: DECK_COLORS.rule, borderPt: 0.75 });
    addRect(slide, rightX, cy, rightW, 3.5, { fill: DECK_COLORS.darkGreen });
    slide.addText(c.heading, {
      x: pxIn(rightX + 12),
      y: pxIn(cy + 10),
      w: pxIn(rightW - 115),
      h: pxIn(24),
      fontFace: FONT_BODY,
      fontSize: pt(12.2),
      bold: true,
      color: hex(DECK_COLORS.darkGreen),
      margin: 0,
    });
    addStatusTag(slide, c.status, rightX + rightW - 12, cy + 10);
    slide.addText(c.detail, {
      x: pxIn(rightX + 12),
      y: pxIn(cy + 39),
      w: pxIn(rightW - 24),
      h: pxIn(92),
      fontFace: FONT_BODY,
      fontSize: pt(11.4),
      color: hex(DECK_COLORS.body),
      valign: 'top',
      margin: 0,
    });
  });

  addSlideFooter(slide, spec.number, spec.sourceNote);
}

function renderFlowDiagram(slide: PptxGenJS.Slide, spec: Extract<SlideSpec, { layout: 'flow_diagram' }>) {
  addRunningHeader(slide, spec.headerSubtitle);
  addSlideTitle(slide, spec.title);
  addYellowTag(slide, spec.takeawayTag, 112, 48);
  addFigureBar(slide, spec.figureNumber, spec.figureTitle, 148);

  const stepTopColor = (accent?: string) => {
    if (accent === 'dark') return DECK_COLORS.darkGreen;
    if (accent === 'mid') return DECK_COLORS.midGreen;
    if (accent === 'muted') return DECK_COLORS.muted;
    return DECK_COLORS.green;
  };

  // Primary flow
  slide.addText(spec.primaryFlowTitle, {
    x: pxIn(48),
    y: pxIn(188),
    w: pxIn(1184),
    h: pxIn(22),
    fontFace: FONT_BODY,
    fontSize: pt(12.8),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    margin: 0,
  });

  const pCount = spec.primarySteps.length;
  const arrowW = 22;
  const pBoxW = (1184 - arrowW * (pCount - 1)) / pCount;
  spec.primarySteps.forEach((st, idx) => {
    const sx = 48 + idx * (pBoxW + arrowW);
    const sy = 214;
    const sh = 146;
    const accentColor = stepTopColor(st.accent);

    addRect(slide, sx, sy, pBoxW, sh, { fill: DECK_COLORS.white, borderColor: DECK_COLORS.rule, borderPt: 0.75 });
    addRect(slide, sx, sy, pBoxW, 4, { fill: accentColor });

    addRect(slide, sx + 10, sy + 11, 28, 19, { fill: accentColor });
    slide.addText(st.number, {
      x: pxIn(sx + 10),
      y: pxIn(sy + 11),
      w: pxIn(28),
      h: pxIn(19),
      fontFace: FONT_BODY,
      fontSize: pt(10.5),
      bold: true,
      color: hex(DECK_COLORS.white),
      align: 'center',
      valign: 'middle',
      margin: 0,
    });
    if (st.tag) {
      addStatusTag(slide, st.tag, sx + pBoxW - 10, sy + 11);
    }

    slide.addText(st.title, {
      x: pxIn(sx + 10),
      y: pxIn(sy + 36),
      w: pxIn(pBoxW - 20),
      h: pxIn(22),
      fontFace: FONT_BODY,
      fontSize: pt(12.5),
      bold: true,
      color: hex(DECK_COLORS.darkGreen),
      margin: 0,
    });
    slide.addText(st.detail, {
      x: pxIn(sx + 10),
      y: pxIn(sy + 60),
      w: pxIn(pBoxW - 20),
      h: pxIn(78),
      fontFace: FONT_BODY,
      fontSize: pt(11.3),
      color: hex(DECK_COLORS.body),
      valign: 'top',
      margin: 0,
    });

    if (idx < pCount - 1) {
      slide.addText('→', {
        x: pxIn(sx + pBoxW),
        y: pxIn(sy + 58),
        w: pxIn(arrowW),
        h: pxIn(26),
        fontFace: FONT_BODY,
        fontSize: pt(14.5),
        bold: true,
        color: hex(DECK_COLORS.green),
        align: 'center',
        valign: 'middle',
        margin: 0,
      });
    }
  });

  // Secondary flow
  slide.addText(spec.secondaryFlowTitle, {
    x: pxIn(48),
    y: pxIn(374),
    w: pxIn(1184),
    h: pxIn(22),
    fontFace: FONT_BODY,
    fontSize: pt(12.8),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    margin: 0,
  });

  const sCount = spec.secondarySteps.length;
  const sBoxW = (1184 - arrowW * (sCount - 1)) / sCount;
  spec.secondarySteps.forEach((st, idx) => {
    const sx = 48 + idx * (sBoxW + arrowW);
    const sy = 400;
    const sh = 120;
    const accentColor = stepTopColor(st.accent);

    addRect(slide, sx, sy, sBoxW, sh, { fill: DECK_COLORS.surface, borderColor: DECK_COLORS.rule, borderPt: 0.75 });
    addRect(slide, sx, sy, sBoxW, 4, { fill: accentColor });

    addRect(slide, sx + 12, sy + 11, 28, 19, { fill: accentColor });
    slide.addText(st.number, {
      x: pxIn(sx + 12),
      y: pxIn(sy + 11),
      w: pxIn(28),
      h: pxIn(19),
      fontFace: FONT_BODY,
      fontSize: pt(10.5),
      bold: true,
      color: hex(DECK_COLORS.white),
      align: 'center',
      valign: 'middle',
      margin: 0,
    });
    if (st.tag) {
      addStatusTag(slide, st.tag, sx + sBoxW - 12, sy + 11);
    }

    slide.addText(st.title, {
      x: pxIn(sx + 12),
      y: pxIn(sy + 36),
      w: pxIn(sBoxW - 24),
      h: pxIn(21),
      fontFace: FONT_BODY,
      fontSize: pt(12.5),
      bold: true,
      color: hex(DECK_COLORS.darkGreen),
      margin: 0,
    });
    slide.addText(st.detail, {
      x: pxIn(sx + 12),
      y: pxIn(sy + 59),
      w: pxIn(sBoxW - 24),
      h: pxIn(54),
      fontFace: FONT_BODY,
      fontSize: pt(11.4),
      color: hex(DECK_COLORS.body),
      valign: 'top',
      margin: 0,
    });

    if (idx < sCount - 1) {
      slide.addText('→', {
        x: pxIn(sx + sBoxW),
        y: pxIn(sy + 46),
        w: pxIn(arrowW),
        h: pxIn(26),
        fontFace: FONT_BODY,
        fontSize: pt(14.5),
        bold: true,
        color: hex(DECK_COLORS.green),
        align: 'center',
        valign: 'middle',
        margin: 0,
      });
    }
  });

  // Exception / Guardrail Box
  addRect(slide, 48, 534, 1184, 96, { fill: DECK_COLORS.tint, borderColor: DECK_COLORS.green, borderPt: 0.75 });
  addRect(slide, 48, 534, 5, 96, { fill: DECK_COLORS.darkGreen });
  slide.addText(spec.exceptionBox.heading, {
    x: pxIn(64),
    y: pxIn(543),
    w: pxIn(1152),
    h: pxIn(22),
    fontFace: FONT_BODY,
    fontSize: pt(12.6),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    margin: 0,
  });
  slide.addText(spec.exceptionBox.text, {
    x: pxIn(64),
    y: pxIn(567),
    w: pxIn(1152),
    h: pxIn(54),
    fontFace: FONT_BODY,
    fontSize: pt(11.8),
    color: hex(DECK_COLORS.body),
    valign: 'top',
    margin: 0,
  });

  addSlideFooter(slide, spec.number, spec.sourceNote);
}

function renderWaveChart(slide: PptxGenJS.Slide, spec: Extract<SlideSpec, { layout: 'wave_chart' }>) {
  addRunningHeader(slide, spec.headerSubtitle);
  addSlideTitle(slide, spec.title);
  addYellowTag(slide, spec.takeawayTag, 112, 48);
  addFigureBar(slide, spec.figureNumber, spec.figureTitle, 148);

  // Absolute slide plot coordinates matching SlideRenderer.tsx (left=48, top=186)
  const plotLeft = 48;
  const plotTop = 186;
  const padL = 62;
  const padR = 24;
  const padT = 22;
  const padB = 46;
  const plotW = 750;
  const plotH = 446;
  const innerW = plotW - padL - padR; // 664
  const innerH = plotH - padT - padB; // 378
  const originX = plotLeft + padL; // 110
  const originY = plotTop + padT + innerH; // 586
  const trX = originX + innerW; // 774
  const trY = plotTop + padT; // 208

  const toPxX = (score: number) => originX + (score / 5) * innerW;
  const toPxY = (score: number) => originY - (score / 5) * innerH;

  // Base zone 1 background
  addRect(slide, originX, trY, innerW, innerH, { fill: DECK_COLORS.waveZone1 });

  // Curved concentric bands centered at top-right (trX, trY) clipped cleanly to [originX..trX, trY..originY]
  const bands = [
    { r: 540, color: DECK_COLORS.waveZone2 },
    { r: 395, color: DECK_COLORS.waveZone3 },
    { r: 240, color: DECK_COLORS.waveZone4 },
  ];
  for (const band of bands) {
    const polyPts = clipCircleToBoxPoints(trX, trY, band.r, originX, trY, innerW, innerH);
    if (polyPts) {
      slide.addShape('custGeom' as PptxGenJS.SHAPE_NAME, {
        x: pxIn(originX),
        y: pxIn(trY),
        w: pxIn(innerW),
        h: pxIn(innerH),
        points: polyPts,
        fill: { color: hex(band.color) },
        line: { type: 'none' },
      });
    }
    const arcPts = clipWaveArcStrokePoints(trX, trY, band.r, originX, trY, innerW, innerH);
    if (arcPts) {
      slide.addShape('custGeom' as PptxGenJS.SHAPE_NAME, {
        x: pxIn(originX),
        y: pxIn(trY),
        w: pxIn(innerW),
        h: pxIn(innerH),
        points: arcPts,
        fill: { type: 'none' },
        line: { color: 'FFFFFF', width: 1.8 },
      });
    }
  }

  // Subtle dashed grid ticks
  for (const v of [1, 2, 3, 4]) {
    slide.addShape('line', {
      x: pxIn(toPxX(v)),
      y: pxIn(trY),
      w: 0,
      h: pxIn(innerH),
      line: { color: hex(DECK_COLORS.rule), width: 0.5, dashType: 'dash' },
    });
    slide.addShape('line', {
      x: pxIn(originX),
      y: pxIn(toPxY(v)),
      w: pxIn(innerW),
      h: 0,
      line: { color: hex(DECK_COLORS.rule), width: 0.5, dashType: 'dash' },
    });
  }

  // Band labels
  slide.addText('CHALLENGERS', {
    x: pxIn(originX + 14),
    y: pxIn(originY - 28),
    w: pxIn(130),
    h: pxIn(18),
    fontFace: FONT_BODY,
    fontSize: pt(10.5),
    bold: true,
    color: hex(DECK_COLORS.muted),
    margin: 0,
  });
  slide.addText('CONTENDERS', {
    x: pxIn(originX + 185),
    y: pxIn(trY + 12),
    w: pxIn(130),
    h: pxIn(18),
    fontFace: FONT_BODY,
    fontSize: pt(10.5),
    bold: true,
    color: hex(DECK_COLORS.green),
    margin: 0,
  });
  slide.addText('STRONG PERFORMERS', {
    x: pxIn(originX + 340),
    y: pxIn(trY + 12),
    w: pxIn(170),
    h: pxIn(18),
    fontFace: FONT_BODY,
    fontSize: pt(10.5),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    margin: 0,
  });
  slide.addText('LEADERS', {
    x: pxIn(trX - 90),
    y: pxIn(trY + 12),
    w: pxIn(80),
    h: pxIn(18),
    fontFace: FONT_BODY,
    fontSize: pt(10.5),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    align: 'right',
    margin: 0,
  });

  // Axis frame outline
  addRect(slide, originX, trY, innerW, innerH, { borderColor: DECK_COLORS.darkGreen, borderPt: 1.0 });

  // Axis ticks & labels
  for (const tick of [0, 1, 2, 3, 4, 5]) {
    slide.addText(String(tick), {
      x: pxIn(toPxX(tick) - 16),
      y: pxIn(originY + 4),
      w: pxIn(32),
      h: pxIn(18),
      fontFace: FONT_BODY,
      fontSize: pt(10.5),
      color: hex(DECK_COLORS.muted),
      align: 'center',
      margin: 0,
    });
    slide.addText(String(tick), {
      x: pxIn(originX - 32),
      y: pxIn(toPxY(tick) - 9),
      w: pxIn(24),
      h: pxIn(18),
      fontFace: FONT_BODY,
      fontSize: pt(10.5),
      color: hex(DECK_COLORS.muted),
      align: 'right',
      margin: 0,
    });
  }

  slide.addText(spec.xAxisLabel, {
    x: pxIn(originX),
    y: pxIn(originY + 24),
    w: pxIn(innerW),
    h: pxIn(20),
    fontFace: FONT_BODY,
    fontSize: pt(11.8),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    align: 'center',
    margin: 0,
  });

  // Rotated Y-axis label (-90 deg = 270)
  slide.addText(spec.yAxisLabel, {
    x: pxIn(plotLeft - 155),
    y: pxIn(trY + innerH / 2 - 12),
    w: pxIn(340),
    h: pxIn(24),
    fontFace: FONT_BODY,
    fontSize: pt(11.8),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    align: 'center',
    rotate: 270,
    margin: 0,
  });

  // Data bubbles
  for (const opt of spec.options) {
    const cx = toPxX(opt.strategyScore);
    const cy = toPxY(opt.currentOfferingScore);
    const r = 10 + opt.deploymentCoverageScore * 4.2;
    const fill = opt.isYellowHighlight
      ? DECK_COLORS.yellow
      : opt.status === 'BUILT'
        ? opt.id === 'mobile'
          ? DECK_COLORS.green
          : DECK_COLORS.midGreen
        : DECK_COLORS.surface;
    const border = opt.isYellowHighlight || opt.status === 'PLANNED' ? DECK_COLORS.darkGreen : DECK_COLORS.white;

    slide.addShape('ellipse', {
      x: pxIn(cx - r),
      y: pxIn(cy - r),
      w: pxIn(r * 2),
      h: pxIn(r * 2),
      fill: { color: hex(fill) },
      line: { color: hex(border), width: 1.5 },
    });

    slide.addText(opt.deploymentCoverageScore.toFixed(1), {
      x: pxIn(cx - r),
      y: pxIn(cy - 10),
      w: pxIn(r * 2),
      h: pxIn(20),
      fontFace: FONT_BODY,
      fontSize: pt(9.5),
      bold: true,
      color: hex(opt.id === 'mobile' ? DECK_COLORS.white : DECK_COLORS.darkGreen),
      align: 'center',
      valign: 'middle',
      margin: 0,
    });

    const labelText = `${opt.label} (${opt.status})`;
    const labelW = 190;
    const labelAlign = opt.id === 'ai_cctv' || opt.id === 'mobile' ? 'right' : 'center';
    const labelX = labelAlign === 'right' ? cx - labelW + 2 : cx - labelW / 2;
    const labelY = opt.id === 'ai_cctv' ? cy + r + 4 : cy - r - 22;

    slide.addText(labelText, {
      x: pxIn(Math.max(originX, labelX)),
      y: pxIn(labelY),
      w: pxIn(labelW),
      h: pxIn(18),
      fontFace: FONT_BODY,
      fontSize: pt(11),
      bold: true,
      color: hex(DECK_COLORS.darkGreen),
      align: labelAlign,
      margin: 0,
    });
  }

  // Right side panel
  const panelX = 822;
  const panelW = 410;
  addRect(slide, panelX, 192, panelW, 34, { fill: DECK_COLORS.surface });
  addRect(slide, panelX, 192, 4, 34, { fill: DECK_COLORS.darkGreen });
  slide.addText(spec.disclaimerLabel, {
    x: pxIn(panelX + 12),
    y: pxIn(192),
    w: pxIn(panelW - 20),
    h: pxIn(34),
    fontFace: FONT_BODY,
    fontSize: pt(11),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    valign: 'middle',
    margin: 0,
  });

  addRect(slide, panelX, 236, panelW, 92, { fill: DECK_COLORS.white, borderColor: DECK_COLORS.rule, borderPt: 0.75 });
  slide.addText(
    [
      { text: 'Bubble Legend (Radius = Deployment Coverage)\n', options: { bold: true, color: hex(DECK_COLORS.darkGreen), fontSize: pt(12) } },
      { text: '● Dark / Medium Green = BUILT Production Channel\n', options: { color: hex(DECK_COLORS.body), fontSize: pt(11) } },
      { text: '● Yellow Highlight = AI CCTV Gate Sync (PLANNED)\n', options: { color: hex(DECK_COLORS.body), fontSize: pt(11) } },
      { text: '○ Light Grey = Biometric Terminal Connector (PLANNED)', options: { color: hex(DECK_COLORS.body), fontSize: pt(11) } },
    ],
    {
      x: pxIn(panelX + 12),
      y: pxIn(243),
      w: pxIn(panelW - 24),
      h: pxIn(80),
      fontFace: FONT_BODY,
      valign: 'top',
      margin: 0,
    },
  );

  spec.rightPanelNotes.forEach((n, idx) => {
    const ny = 338 + idx * 96;
    addRect(slide, panelX, ny, panelW, 87, { fill: DECK_COLORS.white, borderColor: DECK_COLORS.rule, borderPt: 0.75 });
    addRect(slide, panelX, ny, panelW, 3, { fill: DECK_COLORS.green });
    slide.addText(n.heading, {
      x: pxIn(panelX + 12),
      y: pxIn(ny + 8),
      w: pxIn(panelW - 24),
      h: pxIn(20),
      fontFace: FONT_BODY,
      fontSize: pt(12),
      bold: true,
      color: hex(DECK_COLORS.darkGreen),
      margin: 0,
    });
    slide.addText(n.body, {
      x: pxIn(panelX + 12),
      y: pxIn(ny + 29),
      w: pxIn(panelW - 24),
      h: pxIn(52),
      fontFace: FONT_BODY,
      fontSize: pt(11.3),
      color: hex(DECK_COLORS.body),
      valign: 'top',
      margin: 0,
    });
  });

  addSlideFooter(slide, spec.number, spec.sourceNote);
}

function renderScorecard(slide: PptxGenJS.Slide, spec: Extract<SlideSpec, { layout: 'scorecard' }>) {
  addRunningHeader(slide, spec.headerSubtitle);
  addSlideTitle(slide, spec.title);
  addFigureBar(slide, spec.figureNumber, spec.figureTitle, 116);

  const colCriterionW = 426;
  const colWeightW = 98;
  const colOptW = 132;
  const startTableX = 48;

  slide.addText('Evaluation Criterion & Category', {
    x: pxIn(startTableX),
    y: pxIn(228),
    w: pxIn(colCriterionW),
    h: pxIn(20),
    fontFace: FONT_BODY,
    fontSize: pt(11.8),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    margin: 0,
  });
  slide.addText('Weighting', {
    x: pxIn(startTableX + colCriterionW),
    y: pxIn(228),
    w: pxIn(colWeightW),
    h: pxIn(20),
    fontFace: FONT_BODY,
    fontSize: pt(11.8),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    align: 'center',
    margin: 0,
  });

  // Separate 45° rotated option text boxes (rotate: 315 in PPTX = -45deg)
  spec.optionHeaders.forEach((opt, idx) => {
    const colCenterX = startTableX + colCriterionW + colWeightW + idx * colOptW + colOptW / 2;
    const boxW = 158;
    const boxH = 22;
    slide.addText(`${opt.label} (${opt.status})`, {
      x: pxIn(colCenterX - boxW / 2 + 24),
      y: pxIn(194),
      w: pxIn(boxW),
      h: pxIn(boxH),
      fontFace: FONT_BODY,
      fontSize: pt(10.6),
      bold: true,
      color: hex(opt.label.includes('AI CCTV') ? DECK_COLORS.green : DECK_COLORS.darkGreen),
      rotate: 315,
      margin: 0,
    });
  });

  const rows: PptxGenJS.TableRow[] = [];
  for (const grp of spec.groups) {
    const totals = computeGroupWeightedTotals(grp);
    const maxTotal = Math.max(...totals);
    rows.push([
      {
        text: grp.name,
        options: {
          fill: { color: hex(DECK_COLORS.tint) },
          color: hex(DECK_COLORS.darkGreen),
          bold: true,
          fontFace: FONT_BODY,
          fontSize: pt(11.5),
          align: 'left',
          valign: 'middle',
          border: { type: 'solid', color: hex(DECK_COLORS.rule), pt: 0.5 },
          margin: [4, 8, 4, 8],
        },
      },
      {
        text: grp.categoryWeightLabel,
        options: {
          fill: { color: hex(DECK_COLORS.tint) },
          color: hex(DECK_COLORS.darkGreen),
          bold: true,
          fontFace: FONT_BODY,
          fontSize: pt(11.5),
          align: 'center',
          valign: 'middle',
          border: { type: 'solid', color: hex(DECK_COLORS.rule), pt: 0.5 },
          margin: [4, 6, 4, 6],
        },
      },
      ...totals.map((tot) => ({
        text: tot.toFixed(2),
        options: {
          fill: { color: hex(DECK_COLORS.tint) },
          color: hex(tot === maxTotal ? DECK_COLORS.green : DECK_COLORS.darkGreen),
          bold: true,
          fontFace: FONT_BODY,
          fontSize: pt(11.5),
          align: 'center' as const,
          valign: 'middle' as const,
          border: { type: 'solid' as const, color: hex(DECK_COLORS.rule), pt: 0.5 },
          margin: [4, 6, 4, 6] as [number, number, number, number],
        },
      })),
    ]);

    for (const r of grp.rows) {
      const maxVal = Math.max(...r.scores);
      rows.push([
        {
          text: `  ${r.criterion}`,
          options: {
            fill: { color: hex(DECK_COLORS.surface) },
            color: hex(DECK_COLORS.body),
            fontFace: FONT_BODY,
            fontSize: pt(11.2),
            align: 'left',
            valign: 'middle',
            border: { type: 'solid', color: hex(DECK_COLORS.rule), pt: 0.5 },
            margin: [4, 8, 4, 14],
          },
        },
        {
          text: `${Math.round(r.weight * 100)}%`,
          options: {
            fill: { color: hex(DECK_COLORS.surface) },
            color: hex(DECK_COLORS.muted),
            fontFace: FONT_BODY,
            fontSize: pt(11.2),
            align: 'center',
            valign: 'middle',
            border: { type: 'solid', color: hex(DECK_COLORS.rule), pt: 0.5 },
            margin: [4, 6, 4, 6],
          },
        },
        ...r.scores.map((sc) => {
          const isBest = sc === maxVal;
          return {
            text: sc.toFixed(1),
            options: {
              fill: { color: hex(DECK_COLORS.surface) },
              color: hex(isBest ? DECK_COLORS.green : DECK_COLORS.body),
              bold: isBest,
              fontFace: FONT_BODY,
              fontSize: pt(11.2),
              align: 'center' as const,
              valign: 'middle' as const,
              border: { type: 'solid' as const, color: hex(DECK_COLORS.rule), pt: 0.5 },
              margin: [4, 6, 4, 6] as [number, number, number, number],
            },
          };
        }),
      ]);
    }
  }

  slide.addTable(rows, {
    x: pxIn(startTableX),
    y: pxIn(254),
    w: pxIn(1184),
    colW: [
      pxIn(colCriterionW),
      pxIn(colWeightW),
      pxIn(colOptW),
      pxIn(colOptW),
      pxIn(colOptW),
      pxIn(colOptW),
      pxIn(colOptW),
    ],
    rowH: pxIn(31),
    autoPage: false,
  });

  slide.addText(spec.scaleNote, {
    x: pxIn(48),
    y: pxIn(584),
    w: pxIn(540),
    h: pxIn(22),
    fontFace: FONT_BODY,
    fontSize: pt(11.2),
    bold: true,
    color: hex(DECK_COLORS.darkGreen),
    margin: 0,
  });
  slide.addText(spec.disclaimerLabel, {
    x: pxIn(590),
    y: pxIn(584),
    w: pxIn(642),
    h: pxIn(22),
    fontFace: FONT_BODY,
    fontSize: pt(11),
    color: hex(DECK_COLORS.muted),
    align: 'right',
    margin: 0,
  });

  addSlideFooter(slide, spec.number, spec.sourceNote);
}

export function buildManagementPresentationPptx(): PptxGenJS {
  const pres = new PptxConstructor();
  pres.defineLayout({ name: 'WIDE_16_9', width: SLIDE_WIDTH_IN, height: SLIDE_HEIGHT_IN });
  pres.layout = 'WIDE_16_9';
  pres.author = 'HRMS Workspace Architecture Review';
  pres.company = DECK_META.brandLine;
  pres.subject = 'Code-Verified Workforce, Attendance, Asset & AI CCTV Proposal';
  pres.title = 'HRMS Workspace Platform — Management Proposal';

  for (const spec of PRESENTATION_SLIDES) {
    const slide = pres.addSlide();
    slide.background = { color: hex(DECK_COLORS.bg) };

    if (spec.layout === 'cover') {
      renderCoverSlide(slide, spec);
    } else if (spec.layout === 'executive_takeaways') {
      renderExecutiveTakeaways(slide, spec);
    } else if (spec.layout === 'table_slide') {
      renderTableSlide(slide, spec);
    } else if (spec.layout === 'module_profile') {
      renderModuleProfile(slide, spec);
    } else if (spec.layout === 'architecture_blocks') {
      renderArchitectureBlocks(slide, spec);
    } else if (spec.layout === 'flow_diagram') {
      renderFlowDiagram(slide, spec);
    } else if (spec.layout === 'wave_chart') {
      renderWaveChart(slide, spec);
    } else if (spec.layout === 'scorecard') {
      renderScorecard(slide, spec);
    }

    if (spec.speakerNotes) {
      slide.addNotes(spec.speakerNotes);
    }
  }

  return pres;
}

export async function buildManagementPresentationPptxNodeBuffer(): Promise<Buffer> {
  const pres = buildManagementPresentationPptx();
  const out = await pres.write({ outputType: 'nodebuffer' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer);
}

export async function buildManagementPresentationPptxBlob(): Promise<Blob> {
  const pres = buildManagementPresentationPptx();
  const raw = await pres.write({ outputType: 'blob', compression: true });
  return new Blob([raw as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
}

export async function exportManagementPresentationPptx(
  fileName = 'HRMS-Management-Proposal-2026-12-11.pptx',
): Promise<void> {
  const blob = await buildManagementPresentationPptxBlob();
  const safeName = fileName.toLowerCase().endsWith('.pptx') ? fileName : `${fileName}.pptx`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = safeName;
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 10_000);
}
