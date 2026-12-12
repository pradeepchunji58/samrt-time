import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import {
  computeGroupWeightedTotals,
  PRESENTATION_SLIDES,
  SCORECARD_GROUPS,
  SLIDE_HEIGHT_IN,
  SLIDE_WIDTH_IN,
  WAVE_OPTIONS,
} from '../../src/presentation/deckData.ts';
import { buildManagementPresentationPptxNodeBuffer } from '../../src/utils/exportPresentationPptx.ts';
import { generatePresentationPdfBuffer } from '../routes/presentation-router.ts';

test('Management presentation deck structure, truthfulness & wave/scorecard parity', () => {
  assert.ok(PRESENTATION_SLIDES.length >= 20, 'Deck must have at least 20 slides');
  assert.equal(PRESENTATION_SLIDES.length, 25);

  PRESENTATION_SLIDES.forEach((s, idx) => {
    assert.equal(s.number, idx + 1, `Slide number mismatch at index ${idx}`);
    assert.ok(s.speakerNotes && s.speakerNotes.length > 20, `Slide ${s.number} missing speaker notes`);
  });

  const serialized = JSON.stringify(PRESENTATION_SLIDES);
  assert.equal(/forrester/i.test(serialized), false, 'Deck must not contain Forrester brand');
  assert.equal(/postgres:\/\/|mongodb:\/\/|sk-[a-zA-Z0-9]{20,}/i.test(serialized), false, 'No connection strings or API secrets allowed');

  const cur = computeGroupWeightedTotals(SCORECARD_GROUPS[0]);
  const strat = computeGroupWeightedTotals(SCORECARD_GROUPS[1]);
  const cov = computeGroupWeightedTotals(SCORECARD_GROUPS[2]);

  assert.equal(WAVE_OPTIONS.length, 5);
  WAVE_OPTIONS.forEach((opt, idx) => {
    assert.equal(opt.currentOfferingScore, cur[idx], `Offering mismatch for ${opt.id}`);
    assert.equal(opt.strategyScore, strat[idx], `Strategy mismatch for ${opt.id}`);
    assert.equal(opt.deploymentCoverageScore, cov[idx], `Coverage mismatch for ${opt.id}`);
  });
});

test('PDF exporter renders 25 16:9 landscape pages with embedded Figtree and Newsreader fonts', async () => {
  const buf = await generatePresentationPdfBuffer();
  assert.ok(buf.length > 50_000, 'Expected substantial PDF output');
  assert.equal(buf.subarray(0, 5).toString('utf8'), '%PDF-');

  const pdfLatin = buf.toString('latin1');
  const pageCountMatches = pdfLatin.match(/\/Type \/Page\b/g) || [];
  assert.equal(pageCountMatches.length, 25, `Expected 25 PDF pages, got ${pageCountMatches.length}`);

  // 16:9 canvas in points = 960 x 540
  assert.ok(pdfLatin.includes('/MediaBox [0 0 960 540]'), 'PDF pages must use 960 x 540 pt 16:9 MediaBox');

  // Embedded TrueType font descriptors & FontFile2 streams
  assert.ok(pdfLatin.includes('Figtree-Regular'), 'Missing embedded Figtree-Regular font');
  assert.ok(pdfLatin.includes('Figtree-Bold'), 'Missing embedded Figtree-Bold font');
  assert.ok(pdfLatin.includes('Newsreader-Italic'), 'Missing embedded Newsreader-Italic font');
  assert.ok(pdfLatin.includes('/FontFile2'), 'Fonts must be embedded via /FontFile2');
});

test('PPTX exporter creates 25 editable native slides, 25 speaker notes, tables, rotated headers & valid bounds', async () => {
  const buf = await buildManagementPresentationPptxNodeBuffer();
  assert.ok(buf.length > 50_000, 'Expected substantial PPTX output');

  // Inspect OOXML zip structure using JSZip bundled inside exceljs
  const JSZipModule = await import('jszip');
  const JSZip = (JSZipModule.default ?? JSZipModule) as typeof import('jszip');
  void ExcelJS;
  const zip = await JSZip.loadAsync(buf);

  const slideFiles = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
  const notesFiles = Object.keys(zip.files).filter((f) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(f));
  assert.equal(slideFiles.length, 25, `Expected 25 PPTX slides, got ${slideFiles.length}`);
  assert.equal(notesFiles.length, 25, `Expected 25 PPTX notesSlides, got ${notesFiles.length}`);

  const maxX = Math.round(SLIDE_WIDTH_IN * 914400) + 1000;
  const maxY = Math.round(SLIDE_HEIGHT_IN * 914400) + 1000;

  let tableCount = 0;
  for (const sPath of slideFiles) {
    const xml = await zip.files[sPath].async('string');
    if (xml.includes('<a:tbl>')) tableCount += 1;

    // Validate shape coordinates remain inside 16:9 canvas bounds (ignore rotated elements whose xfrm swaps bounds visually)
    const xfrmRegex = /<a:xfrm([^>]*)><a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g;
    let m: RegExpExecArray | null;
    while ((m = xfrmRegex.exec(xml)) !== null) {
      const attrs = m[1];
      if (attrs.includes('rot=')) continue;
      const x = Number(m[2]);
      const y = Number(m[3]);
      const cx = Number(m[4]);
      const cy = Number(m[5]);
      assert.ok(x >= 0 && y >= 0, `${sPath} negative position (${x}, ${y})`);
      assert.ok(x + cx <= maxX, `${sPath} width overflow ${x + cx} > ${maxX}`);
      assert.ok(y + cy <= maxY, `${sPath} height overflow ${y + cy} > ${maxY}`);
    }
  }

  assert.ok(tableCount >= 7, `Expected native PowerPoint tables on >= 7 slides, got ${tableCount}`);

  // Confirm Slide 18 Scorecard contains rotated header text & Slide 17 Wave contains custGeom
  const slide17Xml = await zip.files['ppt/slides/slide17.xml'].async('string');
  assert.ok(slide17Xml.includes('<a:custGeom>'), 'Slide 17 Wave must include clipped curved zone custom geometry');
  const slide18Xml = await zip.files['ppt/slides/slide18.xml'].async('string');
  assert.ok(slide18Xml.includes('rot="'), 'Slide 18 Scorecard must include rotated 45-deg option headers');
});
