import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import PDFDocument from 'pdfkit';
import type { RouterDeps } from './modules-router.ts';
import {
  computeGroupWeightedTotals,
  DECK_COLORS,
  DECK_META,
  PRESENTATION_SLIDES,
  PX_TO_PT,
  type BuildStatus,
  type SlideSpec,
} from '../../src/presentation/deckData.ts';

const PAGE_W = 960; // 1280 * 0.75
const PAGE_H = 540; // 720 * 0.75

const FONT_NAMES = {
  regular: 'Figtree-Regular',
  medium: 'Figtree-Medium',
  semibold: 'Figtree-SemiBold',
  bold: 'Figtree-Bold',
  quoteRegular: 'Newsreader-Regular',
  quoteItalic: 'Newsreader-Italic',
} as const;

const PRESENTATION_VIEW_ROLES = new Set([
  'SuperAdmin',
  'CompanyAdmin',
  'HR',
  'ProjectAdmin',
  'ProjectManager',
  'Manager',
]);

function pt(px: number): number {
  return px * PX_TO_PT;
}

function registerDeckFonts(doc: PDFKit.PDFDocument) {
  const fontDir = path.resolve(process.cwd(), 'server/assets/fonts');
  const mapping: Record<string, string> = {
    [FONT_NAMES.regular]: path.join(fontDir, 'Figtree-Regular.ttf'),
    [FONT_NAMES.medium]: path.join(fontDir, 'Figtree-Medium.ttf'),
    [FONT_NAMES.semibold]: path.join(fontDir, 'Figtree-SemiBold.ttf'),
    [FONT_NAMES.bold]: path.join(fontDir, 'Figtree-Bold.ttf'),
    [FONT_NAMES.quoteRegular]: path.join(fontDir, 'Newsreader-Regular.ttf'),
    [FONT_NAMES.quoteItalic]: path.join(fontDir, 'Newsreader-Italic.ttf'),
  };
  for (const [name, filePath] of Object.entries(mapping)) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Required embedded presentation font missing: ${filePath}`);
    }
    doc.registerFont(name, filePath);
  }
}

function statusColors(status: BuildStatus): { bg: string; fg: string; border: string } {
  if (status === 'BUILT') {
    return { bg: DECK_COLORS.tint, fg: DECK_COLORS.darkGreen, border: DECK_COLORS.midGreen };
  }
  if (status === 'IN PROGRESS') {
    return { bg: DECK_COLORS.surface, fg: DECK_COLORS.green, border: DECK_COLORS.green };
  }
  return { bg: DECK_COLORS.yellow, fg: DECK_COLORS.darkGreen, border: DECK_COLORS.darkGreen };
}

function drawRunningHeader(doc: PDFKit.PDFDocument, subtitle: string) {
  doc
    .font(FONT_NAMES.semibold)
    .fontSize(pt(9.5))
    .fillColor(DECK_COLORS.muted)
    .text(DECK_META.roleLine, pt(48), pt(15), { width: pt(760), lineBreak: false });

  doc.font(FONT_NAMES.bold).fontSize(pt(12.5)).fillColor(DECK_COLORS.darkGreen);
  const brandW = doc.widthOfString(DECK_META.brandLine);
  doc.text(DECK_META.brandLine, pt(48), pt(33), { lineBreak: false });

  doc.font(FONT_NAMES.regular).fontSize(pt(12.5)).fillColor(DECK_COLORS.muted);
  doc.text('  ·  ', pt(48) + brandW, pt(33), { lineBreak: false });
  const sepW = doc.widthOfString('  ·  ');

  doc.font(FONT_NAMES.medium).fontSize(pt(12.5)).fillColor(DECK_COLORS.body);
  doc.text(subtitle, pt(48) + brandW + sepW, pt(33), { width: pt(640), lineBreak: false });

  doc
    .font(FONT_NAMES.medium)
    .fontSize(pt(11))
    .fillColor(DECK_COLORS.muted)
    .text(DECK_META.dateLabel, pt(960), pt(33), { width: pt(272), align: 'right', lineBreak: false });

  doc
    .moveTo(pt(48), pt(60))
    .lineTo(pt(1232), pt(60))
    .lineWidth(0.75)
    .strokeColor(DECK_COLORS.rule)
    .stroke();
}

function drawSlideTitle(doc: PDFKit.PDFDocument, title: string, maxWidthPx = 1040) {
  doc
    .font(FONT_NAMES.semibold)
    .fontSize(pt(24))
    .fillColor(DECK_COLORS.green)
    .text(title, pt(48), pt(70), { width: pt(maxWidthPx), lineBreak: false });
}

function drawYellowTag(doc: PDFKit.PDFDocument, text: string, topPx: number, leftPx = 48) {
  doc.font(FONT_NAMES.bold).fontSize(pt(10.5));
  const wPt = Math.min(pt(1184), doc.widthOfString(text) + pt(20));
  const hPt = pt(23);
  doc.rect(pt(leftPx), pt(topPx), wPt, hPt).fill(DECK_COLORS.yellow);
  doc
    .fillColor(DECK_COLORS.darkGreen)
    .text(text, pt(leftPx), pt(topPx + 4.5), { width: wPt, align: 'center', lineBreak: false });
}

function drawStatusTag(doc: PDFKit.PDFDocument, status: BuildStatus, rightXPx: number, topPx: number) {
  const c = statusColors(status);
  doc.font(FONT_NAMES.bold).fontSize(pt(9.8));
  const wPt = Math.max(pt(56), doc.widthOfString(status) + pt(14));
  const hPt = pt(19);
  const xPt = pt(rightXPx) - wPt;
  const yPt = pt(topPx);
  doc.rect(xPt, yPt, wPt, hPt).fillAndStroke(c.bg, c.border);
  doc
    .fillColor(c.fg)
    .text(status, xPt, yPt + pt(3.5), { width: wPt, align: 'center', lineBreak: false });
}

function drawFigureBar(doc: PDFKit.PDFDocument, num: number, title: string, topPx: number) {
  doc.rect(0, pt(topPx), pt(1232), pt(30)).fill(DECK_COLORS.surface);
  doc
    .moveTo(0, pt(topPx + 30))
    .lineTo(pt(1232), pt(topPx + 30))
    .lineWidth(0.75)
    .strokeColor(DECK_COLORS.rule)
    .stroke();

  const label = `Figure ${num}`;
  doc.font(FONT_NAMES.bold).fontSize(pt(12.5)).fillColor(DECK_COLORS.darkGreen);
  const labelW = doc.widthOfString(label);
  doc.text(label, pt(48), pt(topPx + 7.5), { lineBreak: false });

  doc
    .font(FONT_NAMES.medium)
    .fontSize(pt(12.5))
    .fillColor(DECK_COLORS.body)
    .text(title, pt(48) + labelW + pt(12), pt(topPx + 7.5), { width: pt(1060), lineBreak: false });
}

function drawSlideFooter(doc: PDFKit.PDFDocument, slideNumber: number, sourceNote?: string) {
  if (sourceNote) {
    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(10.2))
      .fillColor(DECK_COLORS.muted)
      .text(sourceNote, pt(48), pt(648), { width: pt(1184), ellipsis: true, lineBreak: false });
  }
  doc
    .moveTo(pt(48), pt(672))
    .lineTo(pt(1232), pt(672))
    .lineWidth(0.75)
    .strokeColor(DECK_COLORS.rule)
    .stroke();

  doc
    .font(FONT_NAMES.regular)
    .fontSize(pt(10))
    .fillColor(DECK_COLORS.muted)
    .text(DECK_META.copyright, pt(48), pt(682), { width: pt(1080), lineBreak: false });

  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(11))
    .fillColor(DECK_COLORS.darkGreen)
    .text(String(slideNumber), pt(1160), pt(681), { width: pt(72), align: 'right', lineBreak: false });
}

function drawCoverSlide(doc: PDFKit.PDFDocument, spec: Extract<SlideSpec, { layout: 'cover' }>) {
  doc.save();
  doc.rect(0, 0, PAGE_W, PAGE_H).clip();
  doc.circle(pt(1280), pt(300), pt(540)).fill(DECK_COLORS.tint);
  doc.circle(pt(1280), pt(300), pt(415)).fill(DECK_COLORS.brightGreen);
  doc.circle(pt(1280), pt(300), pt(290)).fill(DECK_COLORS.midGreen);
  doc.circle(pt(1280), pt(300), pt(170)).fill(DECK_COLORS.green);
  doc.restore();

  doc.rect(0, 0, PAGE_W, pt(8)).fill(DECK_COLORS.darkGreen);

  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(11))
    .fillColor(DECK_COLORS.green)
    .text(spec.kicker, pt(48), pt(84), { width: pt(720), lineBreak: false });

  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(38))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.title, pt(48), pt(128), { width: pt(680), lineGap: pt(2) });

  doc
    .font(FONT_NAMES.regular)
    .fontSize(pt(15))
    .fillColor(DECK_COLORS.body)
    .text(spec.subtitle, pt(48), pt(294), { width: pt(640), lineGap: pt(3) });

  drawYellowTag(doc, spec.takeawayTag, 392, 48);

  doc
    .moveTo(pt(48), pt(468))
    .lineTo(pt(688), pt(468))
    .lineWidth(0.75)
    .strokeColor(DECK_COLORS.rule)
    .stroke();

  spec.metadata.forEach((m, idx) => {
    const yPx = 486 + idx * 28;
    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(13))
      .fillColor(DECK_COLORS.darkGreen)
      .text(m.label, pt(48), pt(yPx), { width: pt(150), lineBreak: false });
    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(13))
      .fillColor(DECK_COLORS.body)
      .text(m.value, pt(198), pt(yPx), { width: pt(500), lineBreak: false });
  });

  drawSlideFooter(doc, spec.number);
}

function drawExecutiveTakeaways(
  doc: PDFKit.PDFDocument,
  spec: Extract<SlideSpec, { layout: 'executive_takeaways' }>,
) {
  drawRunningHeader(doc, spec.headerSubtitle);
  drawSlideTitle(doc, spec.title);

  doc
    .moveTo(pt(48), pt(114))
    .lineTo(pt(1232), pt(114))
    .lineWidth(1.5)
    .strokeColor(DECK_COLORS.green)
    .stroke();

  doc
    .font(FONT_NAMES.quoteItalic)
    .fontSize(pt(22))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.quote, pt(48), pt(124), { width: pt(1184), lineGap: pt(2) });

  doc
    .font(FONT_NAMES.semibold)
    .fontSize(pt(11))
    .fillColor(DECK_COLORS.muted)
    .text(spec.quoteAttribution, pt(48), pt(186), { width: pt(1184), lineBreak: false });

  doc
    .moveTo(pt(48), pt(205))
    .lineTo(pt(1232), pt(205))
    .lineWidth(0.75)
    .strokeColor(DECK_COLORS.rule)
    .stroke();

  drawYellowTag(doc, spec.takeawayTag, 214, 48);
  drawFigureBar(doc, spec.figureNumber, spec.figureTitle, 252);

  const cardW = 583;
  const cardH = 152;
  spec.cards.forEach((card, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 48 + col * (cardW + 18);
    const y = 296 + row * (cardH + 16);

    doc.rect(pt(x), pt(y), pt(cardW), pt(cardH)).fillAndStroke(DECK_COLORS.bg, DECK_COLORS.rule);
    doc.rect(pt(x), pt(y), pt(cardW), pt(3.5)).fill(DECK_COLORS.green);

    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(15))
      .fillColor(DECK_COLORS.darkGreen)
      .text(card.title, pt(x + 16), pt(y + 13), { width: pt(cardW - 32), lineBreak: false });

    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(12.8))
      .fillColor(DECK_COLORS.body)
      .text(card.body, pt(x + 16), pt(y + 39), { width: pt(cardW - 32), lineGap: pt(2) });

    doc
      .moveTo(pt(x + 16), pt(y + 118))
      .lineTo(pt(x + cardW - 16), pt(y + 118))
      .lineWidth(0.75)
      .strokeColor(DECK_COLORS.surface)
      .stroke();

    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(11.5))
      .fillColor(DECK_COLORS.green)
      .text(card.statusNote, pt(x + 16), pt(y + 126), { width: pt(cardW - 32), lineBreak: false });
  });

  drawSlideFooter(doc, spec.number, spec.sourceNote);
}

function drawTableSlide(doc: PDFKit.PDFDocument, spec: Extract<SlideSpec, { layout: 'table_slide' }>) {
  drawRunningHeader(doc, spec.headerSubtitle);
  drawSlideTitle(doc, spec.title);

  const hasLead = Boolean(spec.leadParagraph);
  const hasTag = Boolean(spec.takeawayTag);
  const figTop = hasTag && hasLead ? 174 : hasTag || hasLead ? 150 : 118;
  const tableTop = figTop + 38;
  const isDense = spec.rows.length >= 8;

  if (hasLead && spec.leadParagraph) {
    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(12.8))
      .fillColor(DECK_COLORS.body)
      .text(spec.leadParagraph, pt(48), pt(109), { width: pt(1184), lineGap: pt(1.5) });
  }
  if (hasTag && spec.takeawayTag) {
    drawYellowTag(doc, spec.takeawayTag, hasLead ? 142 : 114, 48);
  }

  drawFigureBar(doc, spec.figureNumber, spec.figureTitle, figTop);

  const totalColPx = spec.columns.reduce((acc, c) => acc + c.widthPx, 0) || 1184;
  const colWidthsPt = spec.columns.map((c) => pt((c.widthPx / totalColPx) * 1184));
  const tableX = pt(48);
  let cursorY = pt(tableTop);

  // Header row
  const headerH = pt(30);
  let cx = tableX;
  spec.columns.forEach((col, i) => {
    const w = colWidthsPt[i];
    doc.rect(cx, cursorY, w, headerH).fillAndStroke(DECK_COLORS.darkGreen, DECK_COLORS.darkGreen);
    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(11.6))
      .fillColor(DECK_COLORS.white)
      .text(col.header, cx + pt(8), cursorY + pt(8), {
        width: w - pt(16),
        align: col.align ?? 'left',
        lineBreak: false,
      });
    cx += w;
  });
  cursorY += headerH;

  // Measure and fit body rows within available vertical budget
  const bottomLimitPt = spec.calloutColumns?.length ? pt(548) : pt(640);
  const availH = bottomLimitPt - cursorY;
  const bodyFontPx = isDense ? 11.2 : 12.2;
  const padXPt = pt(9);
  const padYPt = isDense ? pt(4.5) : pt(7);

  const rowHeights = spec.rows.map((r) => {
    let maxTextH = pt(15);
    r.cells.forEach((cellText, cIdx) => {
      doc.font(cIdx === 0 || r.boldRow ? FONT_NAMES.bold : FONT_NAMES.regular).fontSize(pt(bodyFontPx));
      const h = doc.heightOfString(cellText, { width: colWidthsPt[cIdx] - padXPt * 2 });
      if (h > maxTextH) maxTextH = h;
    });
    return maxTextH + padYPt * 2;
  });

  const totalMeasuredH = rowHeights.reduce((a, b) => a + b, 0);
  const scale = totalMeasuredH > availH ? availH / totalMeasuredH : 1;

  spec.rows.forEach((r, rIdx) => {
    const rh = rowHeights[rIdx] * scale;
    const bg = rIdx % 2 === 1 ? DECK_COLORS.surface : DECK_COLORS.white;
    let x = tableX;

    r.cells.forEach((cellText, cIdx) => {
      const w = colWidthsPt[cIdx];
      doc.rect(x, cursorY, w, rh).lineWidth(0.5).fillAndStroke(bg, DECK_COLORS.rule);
      const fontSz = pt(bodyFontPx * (scale < 0.9 ? 0.93 : 1));
      doc
        .font(cIdx === 0 || r.boldRow ? FONT_NAMES.bold : FONT_NAMES.regular)
        .fontSize(fontSz)
        .fillColor(cIdx === 0 ? DECK_COLORS.darkGreen : DECK_COLORS.body);
      const textH = doc.heightOfString(cellText, { width: w - padXPt * 2 });
      const textY = cursorY + Math.max(pt(2.5), (rh - textH) / 2);
      doc.text(cellText, x + padXPt, textY, {
        width: w - padXPt * 2,
        align: spec.columns[cIdx]?.align ?? 'left',
      });
      x += w;
    });

    if (r.highlightLastStatus) {
      const cIdx = r.cells.length;
      const w = colWidthsPt[cIdx];
      doc.rect(x, cursorY, w, rh).lineWidth(0.5).fillAndStroke(bg, DECK_COLORS.rule);
      const sc = statusColors(r.highlightLastStatus);
      doc.font(FONT_NAMES.bold).fontSize(pt(9.5));
      const tagW = Math.min(w - pt(12), Math.max(pt(54), doc.widthOfString(r.highlightLastStatus) + pt(12)));
      const tagH = pt(18);
      const tagX = x + (w - tagW) / 2;
      const tagY = cursorY + (rh - tagH) / 2;
      doc.rect(tagX, tagY, tagW, tagH).lineWidth(0.75).fillAndStroke(sc.bg, sc.border);
      doc
        .fillColor(sc.fg)
        .text(r.highlightLastStatus, tagX, tagY + pt(3.2), { width: tagW, align: 'center', lineBreak: false });
    }

    cursorY += rh;
  });

  if (spec.calloutColumns && spec.calloutColumns.length > 0) {
    const cTopPx = 560;
    const cw = 584;
    spec.calloutColumns.slice(0, 2).forEach((c, i) => {
      const cxPx = 48 + i * (cw + 16);
      doc.rect(pt(cxPx), pt(cTopPx), pt(cw), pt(74)).fill(DECK_COLORS.surface);
      doc.rect(pt(cxPx), pt(cTopPx), pt(4), pt(74)).fill(DECK_COLORS.green);
      doc
        .font(FONT_NAMES.bold)
        .fontSize(pt(12.2))
        .fillColor(DECK_COLORS.darkGreen)
        .text(c.heading, pt(cxPx + 14), pt(cTopPx + 8), { width: pt(cw - 24), lineBreak: false });
      doc
        .font(FONT_NAMES.regular)
        .fontSize(pt(11.6))
        .fillColor(DECK_COLORS.body)
        .text(c.text, pt(cxPx + 14), pt(cTopPx + 27), { width: pt(cw - 24), lineGap: pt(1.5) });
    });
  }

  drawSlideFooter(doc, spec.number, spec.sourceNote);
}

function drawModuleProfile(doc: PDFKit.PDFDocument, spec: Extract<SlideSpec, { layout: 'module_profile' }>) {
  drawRunningHeader(doc, spec.headerSubtitle);
  drawSlideTitle(doc, spec.title, 1080);
  drawStatusTag(doc, spec.primaryStatus, 1232, 76);
  drawYellowTag(doc, spec.takeawayTag, 112, 48);

  doc.moveTo(pt(48), pt(146)).lineTo(pt(1232), pt(146)).lineWidth(0.75).strokeColor(DECK_COLORS.rule).stroke();
  const metaW = 385;
  spec.scopeMeta.slice(0, 3).forEach((m, idx) => {
    const mx = 48 + idx * (metaW + 14);
    const labelStr = `${m.label}: `;
    doc.font(FONT_NAMES.bold).fontSize(pt(11.2)).fillColor(DECK_COLORS.darkGreen);
    const lw = doc.widthOfString(labelStr);
    doc.text(labelStr, pt(mx), pt(153), { lineBreak: false });
    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(11.2))
      .fillColor(DECK_COLORS.body)
      .text(m.value, pt(mx) + lw, pt(153), { width: pt(metaW) - lw, lineGap: pt(1) });
  });
  doc.moveTo(pt(48), pt(184)).lineTo(pt(1232), pt(184)).lineWidth(0.75).strokeColor(DECK_COLORS.rule).stroke();

  drawFigureBar(doc, spec.figureNumber, spec.figureTitle, 188);

  const colW = 382.6;
  const colGap = 18;
  const colTop = 230;
  const colH = 356;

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

    doc
      .rect(pt(cx), pt(colTop), pt(colW), pt(colH))
      .lineWidth(0.75)
      .fillAndStroke(col.accent === 'yellow' ? '#fbfcfa' : DECK_COLORS.bg, DECK_COLORS.rule);
    doc.rect(pt(cx), pt(colTop), pt(colW), pt(4)).fill(topColor);

    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(14.2))
      .fillColor(DECK_COLORS.darkGreen)
      .text(col.heading, pt(cx + 14), pt(colTop + 14), { width: pt(colW - 28), lineBreak: false });

    doc
      .moveTo(pt(cx + 14), pt(colTop + 39))
      .lineTo(pt(cx + colW - 14), pt(colTop + 39))
      .lineWidth(0.75)
      .strokeColor(DECK_COLORS.rule)
      .stroke();

    col.items.forEach((item, iIdx) => {
      const iy = colTop + 49 + iIdx * 99;
      doc
        .font(FONT_NAMES.bold)
        .fontSize(pt(11.8))
        .fillColor(DECK_COLORS.green)
        .text(item.lead, pt(cx + 14), pt(iy), {
          width: pt(item.status ? colW - 114 : colW - 28),
          ellipsis: true,
          lineBreak: false,
        });
      if (item.status) {
        drawStatusTag(doc, item.status, cx + colW - 14, iy - 1);
      }
      doc
        .font(FONT_NAMES.regular)
        .fontSize(pt(11.8))
        .fillColor(DECK_COLORS.body)
        .text(item.text, pt(cx + 14), pt(iy + 21), { width: pt(colW - 28), lineGap: pt(1.5) });
    });
  });

  doc.rect(pt(48), pt(596), pt(1184), pt(44)).fill(DECK_COLORS.surface);
  doc.rect(pt(48), pt(596), pt(4), pt(44)).fill(DECK_COLORS.green);
  doc
    .font(FONT_NAMES.regular)
    .fontSize(pt(12))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.bottomNote, pt(62), pt(604), { width: pt(1156), lineGap: pt(1.5) });

  drawSlideFooter(doc, spec.number, spec.sourceNote);
}

function drawArchitectureBlocks(
  doc: PDFKit.PDFDocument,
  spec: Extract<SlideSpec, { layout: 'architecture_blocks' }>,
) {
  drawRunningHeader(doc, spec.headerSubtitle);
  drawSlideTitle(doc, spec.title);
  drawYellowTag(doc, spec.takeawayTag, 112, 48);
  drawFigureBar(doc, spec.figureNumber, spec.figureTitle, 148);

  const leftW = 760;
  const tierH = 132;
  const tierGap = 20;

  spec.tiers.forEach((tier, tIdx) => {
    const ty = 190 + tIdx * (tierH + tierGap);
    doc.rect(pt(48), pt(ty), pt(leftW), pt(tierH)).lineWidth(0.75).fillAndStroke(DECK_COLORS.surface, DECK_COLORS.rule);
    doc.rect(pt(48), pt(ty), pt(4), pt(tierH)).fill(DECK_COLORS.green);

    doc.font(FONT_NAMES.bold).fontSize(pt(13.2)).fillColor(DECK_COLORS.darkGreen);
    const tW = doc.widthOfString(tier.tierTitle);
    doc.text(tier.tierTitle, pt(62), pt(ty + 9), { lineBreak: false });
    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(11.3))
      .fillColor(DECK_COLORS.muted)
      .text(tier.tierSub, pt(62) + tW + pt(10), pt(ty + 11), { lineBreak: false });

    drawStatusTag(doc, tier.status, 48 + leftW - 12, ty + 8);

    const nodeW = 235;
    tier.nodes.forEach((n, nIdx) => {
      const nx = 62 + nIdx * (nodeW + 13);
      const ny = ty + 35;
      doc.rect(pt(nx), pt(ny), pt(nodeW), pt(85)).lineWidth(0.75).fillAndStroke(DECK_COLORS.white, DECK_COLORS.rule);
      doc
        .font(FONT_NAMES.bold)
        .fontSize(pt(12))
        .fillColor(DECK_COLORS.green)
        .text(n.title, pt(nx + 9), pt(ny + 8), { width: pt(nodeW - 18), lineBreak: false });
      doc
        .font(FONT_NAMES.regular)
        .fontSize(pt(11.2))
        .fillColor(DECK_COLORS.body)
        .text(n.detail, pt(nx + 9), pt(ny + 28), { width: pt(nodeW - 18), lineGap: pt(1.2) });
    });

    if (tIdx < spec.tiers.length - 1) {
      doc
        .font(FONT_NAMES.bold)
        .fontSize(pt(11))
        .fillColor(DECK_COLORS.green)
        .text('▼  ▲', pt(48), pt(ty + tierH + 3), { width: pt(leftW), align: 'center', lineBreak: false });
    }
  });

  const rightX = 830;
  const rightW = 402;
  const boxH = 140;
  spec.capacityCallouts.forEach((c, idx) => {
    const cy = 190 + idx * (boxH + 13);
    doc.rect(pt(rightX), pt(cy), pt(rightW), pt(boxH)).lineWidth(0.75).fillAndStroke(DECK_COLORS.white, DECK_COLORS.rule);
    doc.rect(pt(rightX), pt(cy), pt(rightW), pt(3.5)).fill(DECK_COLORS.darkGreen);
    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(12))
      .fillColor(DECK_COLORS.darkGreen)
      .text(c.heading, pt(rightX + 12), pt(cy + 11), {
        width: pt(rightW - 118),
        ellipsis: true,
        lineBreak: false,
      });
    drawStatusTag(doc, c.status, rightX + rightW - 12, cy + 10);
    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(11.7))
      .fillColor(DECK_COLORS.body)
      .text(c.detail, pt(rightX + 12), pt(cy + 37), { width: pt(rightW - 24), lineGap: pt(1.5) });
  });

  drawSlideFooter(doc, spec.number, spec.sourceNote);
}

function drawFlowDiagram(doc: PDFKit.PDFDocument, spec: Extract<SlideSpec, { layout: 'flow_diagram' }>) {
  drawRunningHeader(doc, spec.headerSubtitle);
  drawSlideTitle(doc, spec.title);
  drawYellowTag(doc, spec.takeawayTag, 112, 48);
  drawFigureBar(doc, spec.figureNumber, spec.figureTitle, 148);

  const stepTopColor = (accent?: string) => {
    if (accent === 'dark') return DECK_COLORS.darkGreen;
    if (accent === 'mid') return DECK_COLORS.midGreen;
    if (accent === 'muted') return DECK_COLORS.muted;
    return DECK_COLORS.green;
  };

  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(13))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.primaryFlowTitle, pt(48), pt(188), { width: pt(1184), lineBreak: false });

  const arrowW = 22;
  const pCount = spec.primarySteps.length;
  const pBoxW = (1184 - arrowW * (pCount - 1)) / pCount;

  spec.primarySteps.forEach((st, idx) => {
    const sx = 48 + idx * (pBoxW + arrowW);
    const sy = 212;
    const sh = 148;
    const ac = stepTopColor(st.accent);

    doc.rect(pt(sx), pt(sy), pt(pBoxW), pt(sh)).lineWidth(0.75).fillAndStroke(DECK_COLORS.white, DECK_COLORS.rule);
    doc.rect(pt(sx), pt(sy), pt(pBoxW), pt(4)).fill(ac);

    doc.rect(pt(sx + 10), pt(sy + 11), pt(28), pt(19)).fill(ac);
    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(10.5))
      .fillColor(DECK_COLORS.white)
      .text(st.number, pt(sx + 10), pt(sy + 14.5), { width: pt(28), align: 'center', lineBreak: false });

    if (st.tag) {
      drawStatusTag(doc, st.tag, sx + pBoxW - 10, sy + 11);
    }

    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(12.6))
      .fillColor(DECK_COLORS.darkGreen)
      .text(st.title, pt(sx + 10), pt(sy + 37), { width: pt(pBoxW - 20), lineBreak: false });
    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(11.5))
      .fillColor(DECK_COLORS.body)
      .text(st.detail, pt(sx + 10), pt(sy + 58), { width: pt(pBoxW - 20), lineGap: pt(1.5) });

    if (idx < pCount - 1) {
      doc
        .font(FONT_NAMES.bold)
        .fontSize(pt(15))
        .fillColor(DECK_COLORS.green)
        .text('→', pt(sx + pBoxW), pt(sy + 64), { width: pt(arrowW), align: 'center', lineBreak: false });
    }
  });

  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(13))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.secondaryFlowTitle, pt(48), pt(374), { width: pt(1184), lineBreak: false });

  const sCount = spec.secondarySteps.length;
  const sBoxW = (1184 - arrowW * (sCount - 1)) / sCount;

  spec.secondarySteps.forEach((st, idx) => {
    const sx = 48 + idx * (sBoxW + arrowW);
    const sy = 398;
    const sh = 122;
    const ac = stepTopColor(st.accent);

    doc.rect(pt(sx), pt(sy), pt(sBoxW), pt(sh)).lineWidth(0.75).fillAndStroke(DECK_COLORS.surface, DECK_COLORS.rule);
    doc.rect(pt(sx), pt(sy), pt(sBoxW), pt(4)).fill(ac);

    doc.rect(pt(sx + 12), pt(sy + 11), pt(28), pt(19)).fill(ac);
    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(10.5))
      .fillColor(DECK_COLORS.white)
      .text(st.number, pt(sx + 12), pt(sy + 14.5), { width: pt(28), align: 'center', lineBreak: false });

    if (st.tag) {
      drawStatusTag(doc, st.tag, sx + sBoxW - 12, sy + 11);
    }

    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(12.6))
      .fillColor(DECK_COLORS.darkGreen)
      .text(st.title, pt(sx + 12), pt(sy + 37), { width: pt(sBoxW - 24), lineBreak: false });
    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(11.6))
      .fillColor(DECK_COLORS.body)
      .text(st.detail, pt(sx + 12), pt(sy + 58), { width: pt(sBoxW - 24), lineGap: pt(1.5) });

    if (idx < sCount - 1) {
      doc
        .font(FONT_NAMES.bold)
        .fontSize(pt(15))
        .fillColor(DECK_COLORS.green)
        .text('→', pt(sx + sBoxW), pt(sy + 50), { width: pt(arrowW), align: 'center', lineBreak: false });
    }
  });

  doc.rect(pt(48), pt(534), pt(1184), pt(94)).lineWidth(0.75).fillAndStroke(DECK_COLORS.tint, DECK_COLORS.green);
  doc.rect(pt(48), pt(534), pt(5), pt(94)).fill(DECK_COLORS.darkGreen);
  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(12.8))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.exceptionBox.heading, pt(64), pt(544), { width: pt(1150), lineBreak: false });
  doc
    .font(FONT_NAMES.regular)
    .fontSize(pt(12))
    .fillColor(DECK_COLORS.body)
    .text(spec.exceptionBox.text, pt(64), pt(566), { width: pt(1150), lineGap: pt(1.5) });

  drawSlideFooter(doc, spec.number, spec.sourceNote);
}

function drawWaveChart(doc: PDFKit.PDFDocument, spec: Extract<SlideSpec, { layout: 'wave_chart' }>) {
  drawRunningHeader(doc, spec.headerSubtitle);
  drawSlideTitle(doc, spec.title);
  drawYellowTag(doc, spec.takeawayTag, 112, 48);
  drawFigureBar(doc, spec.figureNumber, spec.figureTitle, 148);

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

  // Clipped concentric curved bands centered at top-right (trX, trY)
  doc.save();
  doc.rect(pt(originX), pt(trY), pt(innerW), pt(innerH)).clip();

  doc.rect(pt(originX), pt(trY), pt(innerW), pt(innerH)).fill(DECK_COLORS.waveZone1);
  doc.circle(pt(trX), pt(trY), pt(540)).fill(DECK_COLORS.waveZone2);
  doc.circle(pt(trX), pt(trY), pt(395)).fill(DECK_COLORS.waveZone3);
  doc.circle(pt(trX), pt(trY), pt(240)).fill(DECK_COLORS.waveZone4);

  doc.lineWidth(2).strokeColor(DECK_COLORS.white);
  doc.circle(pt(trX), pt(trY), pt(540)).stroke();
  doc.circle(pt(trX), pt(trY), pt(395)).stroke();
  doc.circle(pt(trX), pt(trY), pt(240)).stroke();

  // Dashed grid lines
  doc.save();
  doc.lineWidth(0.6).strokeColor(DECK_COLORS.rule).dash(2.5, { space: 2.5 });
  for (const v of [1, 2, 3, 4]) {
    doc.moveTo(pt(toPxX(v)), pt(trY)).lineTo(pt(toPxX(v)), pt(originY)).stroke();
    doc.moveTo(pt(originX), pt(toPxY(v))).lineTo(pt(trX), pt(toPxY(v))).stroke();
  }
  doc.restore();

  // Band labels inside clip
  doc.font(FONT_NAMES.bold).fontSize(pt(10.8));
  doc.fillColor(DECK_COLORS.muted).text('CHALLENGERS', pt(originX + 14), pt(originY - 26), { lineBreak: false });
  doc.fillColor(DECK_COLORS.green).text('CONTENDERS', pt(originX + 185), pt(trY + 14), { lineBreak: false });
  doc
    .fillColor(DECK_COLORS.darkGreen)
    .text('STRONG PERFORMERS', pt(originX + 345), pt(trY + 14), { lineBreak: false });
  doc
    .fillColor(DECK_COLORS.darkGreen)
    .text('LEADERS', pt(trX - 78), pt(trY + 14), { lineBreak: false });

  doc.restore();

  // Plot outline
  doc.rect(pt(originX), pt(trY), pt(innerW), pt(innerH)).lineWidth(1.0).strokeColor(DECK_COLORS.darkGreen).stroke();

  // Axis ticks
  doc.font(FONT_NAMES.regular).fontSize(pt(10.5)).fillColor(DECK_COLORS.muted);
  for (const tick of [0, 1, 2, 3, 4, 5]) {
    doc.text(String(tick), pt(toPxX(tick) - 14), pt(originY + 6), {
      width: pt(28),
      align: 'center',
      lineBreak: false,
    });
    doc.text(String(tick), pt(originX - 30), pt(toPxY(tick) - 6), {
      width: pt(20),
      align: 'right',
      lineBreak: false,
    });
  }

  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(12))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.xAxisLabel, pt(originX), pt(originY + 26), { width: pt(innerW), align: 'center', lineBreak: false });

  // Rotated Y-axis label (-90 deg)
  doc.save();
  const yCenterPt = pt(trY + innerH / 2);
  doc.translate(pt(plotLeft + 10), yCenterPt).rotate(-90);
  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(12))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.yAxisLabel, pt(-innerH / 2), pt(-6), { width: pt(innerH), align: 'center', lineBreak: false });
  doc.restore();

  // Bubbles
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
    const stroke = opt.isYellowHighlight || opt.status === 'PLANNED' ? DECK_COLORS.darkGreen : DECK_COLORS.white;

    doc.lineWidth(1.5).circle(pt(cx), pt(cy), pt(r)).fillAndStroke(fill, stroke);

    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(9.5))
      .fillColor(opt.id === 'mobile' ? DECK_COLORS.white : DECK_COLORS.darkGreen)
      .text(opt.deploymentCoverageScore.toFixed(1), pt(cx - r), pt(cy - 5.5), {
        width: pt(r * 2),
        align: 'center',
        lineBreak: false,
      });

    const labelText = `${opt.label} (${opt.status})`;
    const labelW = 190;
    const align = opt.id === 'ai_cctv' || opt.id === 'mobile' ? 'right' : 'center';
    const labelX = align === 'right' ? Math.max(originX, cx - labelW + 2) : cx - labelW / 2;
    const labelY = opt.id === 'ai_cctv' ? cy + r + 5 : cy - r - 21;

    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(11))
      .fillColor(DECK_COLORS.darkGreen)
      .text(labelText, pt(labelX), pt(labelY), { width: pt(labelW), align, lineBreak: false });
  }

  // Right side cards
  const panelX = 822;
  const panelW = 410;
  doc.rect(pt(panelX), pt(192), pt(panelW), pt(34)).fill(DECK_COLORS.surface);
  doc.rect(pt(panelX), pt(192), pt(4), pt(34)).fill(DECK_COLORS.darkGreen);
  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(11.2))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.disclaimerLabel, pt(panelX + 12), pt(202), { width: pt(panelW - 22), lineBreak: false });

  doc.rect(pt(panelX), pt(236), pt(panelW), pt(92)).lineWidth(0.75).fillAndStroke(DECK_COLORS.white, DECK_COLORS.rule);
  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(12.2))
    .fillColor(DECK_COLORS.darkGreen)
    .text('Bubble Legend (Radius = Deployment Coverage)', pt(panelX + 12), pt(244), {
      width: pt(panelW - 24),
      lineBreak: false,
    });
  doc.font(FONT_NAMES.regular).fontSize(pt(11.2)).fillColor(DECK_COLORS.body);
  doc.text('● Dark / Medium Green = BUILT Production Channel', pt(panelX + 12), pt(266), { lineBreak: false });
  doc.text('● Yellow Highlight = AI CCTV Gate Sync (PLANNED)', pt(panelX + 12), pt(284), { lineBreak: false });
  doc.text('○ Light Grey = Biometric Terminal Connector (PLANNED)', pt(panelX + 12), pt(302), { lineBreak: false });

  spec.rightPanelNotes.forEach((n, idx) => {
    const ny = 338 + idx * 96;
    doc.rect(pt(panelX), pt(ny), pt(panelW), pt(87)).lineWidth(0.75).fillAndStroke(DECK_COLORS.white, DECK_COLORS.rule);
    doc.rect(pt(panelX), pt(ny), pt(panelW), pt(3)).fill(DECK_COLORS.green);
    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(12.2))
      .fillColor(DECK_COLORS.darkGreen)
      .text(n.heading, pt(panelX + 12), pt(ny + 8), { width: pt(panelW - 24), lineBreak: false });
    doc
      .font(FONT_NAMES.regular)
      .fontSize(pt(11.4))
      .fillColor(DECK_COLORS.body)
      .text(n.body, pt(panelX + 12), pt(ny + 28), { width: pt(panelW - 24), lineGap: pt(1.5) });
  });

  drawSlideFooter(doc, spec.number, spec.sourceNote);
}

function drawScorecard(doc: PDFKit.PDFDocument, spec: Extract<SlideSpec, { layout: 'scorecard' }>) {
  drawRunningHeader(doc, spec.headerSubtitle);
  drawSlideTitle(doc, spec.title);
  drawFigureBar(doc, spec.figureNumber, spec.figureTitle, 116);

  const colCriterionW = 426;
  const colWeightW = 98;
  const colOptW = 132;
  const startTableX = 48;

  doc
    .font(FONT_NAMES.bold)
    .fontSize(pt(12))
    .fillColor(DECK_COLORS.darkGreen)
    .text('Evaluation Criterion & Category', pt(startTableX), pt(232), { lineBreak: false });

  doc.text('Weighting', pt(startTableX + colCriterionW), pt(232), {
    width: pt(colWeightW),
    align: 'center',
    lineBreak: false,
  });

  // 45° rotated separate option text boxes
  spec.optionHeaders.forEach((opt, idx) => {
    const anchorX = pt(startTableX + colCriterionW + colWeightW + idx * colOptW + colOptW / 2 - 8);
    const anchorY = pt(240);
    doc.save();
    doc.translate(anchorX, anchorY).rotate(-45);
    doc
      .font(FONT_NAMES.bold)
      .fontSize(pt(11.2))
      .fillColor(opt.label.includes('AI CCTV') ? DECK_COLORS.green : DECK_COLORS.darkGreen)
      .text(`${opt.label} (${opt.status})`, 0, -pt(8), { lineBreak: false });
    doc.restore();
  });

  let cursorY = pt(254);
  const rowH = pt(30);
  const widthsPt = [
    pt(colCriterionW),
    pt(colWeightW),
    pt(colOptW),
    pt(colOptW),
    pt(colOptW),
    pt(colOptW),
    pt(colOptW),
  ];

  for (const grp of spec.groups) {
    const totals = computeGroupWeightedTotals(grp);
    const maxTotal = Math.max(...totals);

    // Group header row
    let cx = pt(startTableX);
    const groupCells = [
      { text: grp.name, align: 'left' as const, color: DECK_COLORS.darkGreen },
      { text: grp.categoryWeightLabel, align: 'center' as const, color: DECK_COLORS.darkGreen },
      ...totals.map((tot) => ({
        text: tot.toFixed(2),
        align: 'center' as const,
        color: tot === maxTotal ? DECK_COLORS.green : DECK_COLORS.darkGreen,
      })),
    ];

    groupCells.forEach((cell, i) => {
      const w = widthsPt[i];
      doc.rect(cx, cursorY, w, rowH).lineWidth(0.5).fillAndStroke(DECK_COLORS.tint, DECK_COLORS.rule);
      doc
        .font(FONT_NAMES.bold)
        .fontSize(pt(11.6))
        .fillColor(cell.color)
        .text(cell.text, cx + pt(8), cursorY + pt(8), {
          width: w - pt(16),
          align: cell.align,
          lineBreak: false,
        });
      cx += w;
    });
    cursorY += rowH;

    for (const row of grp.rows) {
      const maxVal = Math.max(...row.scores);
      let rx = pt(startTableX);

      // Criterion
      doc.rect(rx, cursorY, widthsPt[0], rowH).lineWidth(0.5).fillAndStroke(DECK_COLORS.surface, DECK_COLORS.rule);
      doc
        .font(FONT_NAMES.regular)
        .fontSize(pt(11.5))
        .fillColor(DECK_COLORS.body)
        .text(row.criterion, rx + pt(20), cursorY + pt(8), {
          width: widthsPt[0] - pt(26),
          lineBreak: false,
        });
      rx += widthsPt[0];

      // Weight
      doc.rect(rx, cursorY, widthsPt[1], rowH).lineWidth(0.5).fillAndStroke(DECK_COLORS.surface, DECK_COLORS.rule);
      doc
        .font(FONT_NAMES.regular)
        .fontSize(pt(11.5))
        .fillColor(DECK_COLORS.muted)
        .text(`${Math.round(row.weight * 100)}%`, rx + pt(6), cursorY + pt(8), {
          width: widthsPt[1] - pt(12),
          align: 'center',
          lineBreak: false,
        });
      rx += widthsPt[1];

      // Scores
      row.scores.forEach((sc, sIdx) => {
        const w = widthsPt[2 + sIdx];
        const isBest = sc === maxVal;
        doc.rect(rx, cursorY, w, rowH).lineWidth(0.5).fillAndStroke(DECK_COLORS.surface, DECK_COLORS.rule);
        doc
          .font(isBest ? FONT_NAMES.bold : FONT_NAMES.regular)
          .fontSize(pt(11.5))
          .fillColor(isBest ? DECK_COLORS.green : DECK_COLORS.body)
          .text(sc.toFixed(1), rx + pt(6), cursorY + pt(8), {
            width: w - pt(12),
            align: 'center',
            lineBreak: false,
          });
        rx += w;
      });

      cursorY += rowH;
    }
  }

  doc
    .font(FONT_NAMES.semibold)
    .fontSize(pt(11.4))
    .fillColor(DECK_COLORS.darkGreen)
    .text(spec.scaleNote, pt(48), pt(584), { width: pt(520), lineBreak: false });
  doc
    .font(FONT_NAMES.medium)
    .fontSize(pt(11.2))
    .fillColor(DECK_COLORS.muted)
    .text(spec.disclaimerLabel, pt(570), pt(584), { width: pt(662), align: 'right', lineBreak: false });

  drawSlideFooter(doc, spec.number, spec.sourceNote);
}

export function generatePresentationPdfBuffer(): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: [PAGE_W, PAGE_H],
      margin: 0,
      autoFirstPage: false,
      info: {
        Title: 'HRMS Workspace Platform — Management Proposal',
        Author: 'Architecture & Solution Review',
        Subject: 'Code-Verified Workforce, Attendance, Asset & AI CCTV Proposal',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    registerDeckFonts(doc);

    for (const spec of PRESENTATION_SLIDES) {
      doc.addPage({ size: [PAGE_W, PAGE_H], margin: 0 });
      doc.rect(0, 0, PAGE_W, PAGE_H).fill(DECK_COLORS.bg);

      if (spec.layout === 'cover') {
        drawCoverSlide(doc, spec);
      } else if (spec.layout === 'executive_takeaways') {
        drawExecutiveTakeaways(doc, spec);
      } else if (spec.layout === 'table_slide') {
        drawTableSlide(doc, spec);
      } else if (spec.layout === 'module_profile') {
        drawModuleProfile(doc, spec);
      } else if (spec.layout === 'architecture_blocks') {
        drawArchitectureBlocks(doc, spec);
      } else if (spec.layout === 'flow_diagram') {
        drawFlowDiagram(doc, spec);
      } else if (spec.layout === 'wave_chart') {
        drawWaveChart(doc, spec);
      } else if (spec.layout === 'scorecard') {
        drawScorecard(doc, spec);
      }
    }

    doc.end();
  });
}

export function createPresentationRouter(params: {
  authMiddleware: RouterDeps['authMiddleware'];
  asyncHandler: RouterDeps['asyncHandler'];
}): express.Router {
  const { authMiddleware, asyncHandler } = params;
  const router = express.Router();

  router.get(
    '/presentation/pdf',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const allowed =
        PRESENTATION_VIEW_ROLES.has(p.role) ||
        p.permissions.includes('*') ||
        p.permissions.includes('companies:read');

      if (!allowed) {
        res.status(403).json({
          error: 'Management presentation access is restricted to leadership and admin roles',
          code: 'FORBIDDEN',
        });
        return;
      }

      const buffer = await generatePresentationPdfBuffer();
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="HRMS-Management-Proposal-2026-12-11.pdf"',
      );
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    }),
  );

  return router;
}
