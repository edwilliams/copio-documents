import { expect } from '@esm-bundle/chai';
import '../js/lib/shoelace.js';
import '../js/routes/doc/copio-carousel.js';
import '../js/routes/doc/copio-images.js';
import '../js/routes/doc/copio-annotate-dialog.js';
import '../js/routes/export/copio-packet-dialog.js';
import '../js/routes/home/copio-row.js';
import '../js/components/copio-app.js';

import {
  normalizeAnnotations,
  extractAnnotationText,
  findAnnotationAtPoint,
  compositeAnnotatedImage,
  buildAnnotationsSvgMarkup,
} from '../js/utils/annotations.js';
import { normalizeEdits, hasActiveEdits, applyEdits } from '../js/utils/utils.js';
import { exportDocumentAsPdf, exportPacketAsPdf, sharePacketPdf } from '../js/services/export-utils.js';
import { renderPdfPagesToDataUrls } from '../js/utils/pdf-utils.js';
import { DocRepository } from '../js/services/doc-repository.js';
import { MemoryStorageAdapter } from '../js/adapters/storage/memory-adapter.js';
import notify from '../js/services/notify.js';

function createSolidPng(width = 120, height = 160, color = '#ffffff') {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas.toDataURL('image/png');
}

async function samplePixel(dataUrl, normX, normY) {
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const px = Math.min(img.width - 1, Math.max(0, Math.round(normX * img.width)));
  const py = Math.min(img.height - 1, Math.max(0, Math.round(normY * img.height)));
  const [r, g, b, a] = ctx.getImageData(px, py, 1, 1).data;
  return { r, g, b, a };
}

describe('CPO-097 — Offline Page Annotations & Lesson/Field Packet Export', () => {
  afterEach(() => {
    document
      .querySelectorAll(
        'copio-carousel, copio-images, copio-annotate-dialog, copio-packet-dialog, copio-row, copio-app',
      )
      .forEach((el) => el.remove());
    notify.clear();
  });

  describe('Annotation Schema, Non-Destructive Edits & Compositing', () => {
    it('normalizes ink, highlight, and text annotations and drops malformed items', () => {
      const normalized = normalizeAnnotations([
        {
          id: 'ink-1',
          type: 'ink',
          color: '#ef4444',
          width: 0.008,
          points: [
            { x: -0.2, y: 0.5 },
            { x: 1.5, y: 0.5 },
          ],
        },
        {
          id: 'hl-1',
          type: 'highlight',
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.8, y: 0.2 },
          ],
        },
        {
          id: 'txt-1',
          type: 'text',
          x: 0.2,
          y: 0.3,
          text: '  Play barre on fret 3  ',
        },
        { type: 'text', x: 0.1, y: 0.1, text: '   ' }, // empty -> dropped
        { type: 'ink', points: [] }, // empty points -> dropped
        { type: 'unknown' }, // invalid type -> dropped
      ]);

      expect(normalized).to.have.lengthOf(3);
      expect(normalized[0].points[0]).to.deep.equal({ x: 0, y: 0.5 });
      expect(normalized[0].points[1]).to.deep.equal({ x: 1, y: 0.5 });
      expect(normalized[1].opacity).to.be.below(0.5);
      expect(normalized[2].text).to.equal('Play barre on fret 3');
      expect(extractAnnotationText(normalized)).to.equal('Play barre on fret 3');
    });

    it('stores annotations in normalizeEdits/hasActiveEdits without mutating originalSrc in applyEdits', async () => {
      const originalSrc = createSolidPng(80, 80, '#ffffff');
      const edits = normalizeEdits({
        annotations: [
          {
            id: 'a1',
            type: 'ink',
            color: '#ef4444',
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.9, y: 0.9 },
            ],
          },
        ],
      });

      expect(edits.annotations).to.have.lengthOf(1);
      expect(hasActiveEdits(edits)).to.be.true;

      // applyEdits keeps page.src clean (annotations are rendered non-destructively)
      const derived = await applyEdits(originalSrc, edits);
      expect(derived).to.equal(originalSrc);
    });

    it('finds annotations at normalized points for erasing or editing', () => {
      const list = normalizeAnnotations([
        {
          id: 'stroke-1',
          type: 'ink',
          color: '#2563eb',
          width: 0.01,
          points: [
            { x: 0.1, y: 0.5 },
            { x: 0.9, y: 0.5 },
          ],
        },
        {
          id: 'callout-1',
          type: 'text',
          x: 0.2,
          y: 0.2,
          text: 'Capo 2',
        },
      ]);

      expect(findAnnotationAtPoint(list, 0.24, 0.22)?.id).to.equal('callout-1');
      expect(findAnnotationAtPoint(list, 0.5, 0.505)?.id).to.equal('stroke-1');
      expect(findAnnotationAtPoint(list, 0.95, 0.95)).to.be.null;
    });

    it('bakes ink/highlight/text annotations onto image pixels via compositeAnnotatedImage', async () => {
      const blankWhite = createSolidPng(200, 200, '#ffffff');
      const annotations = [
        {
          id: 'red-line',
          type: 'ink',
          color: '#ef4444',
          width: 0.05,
          opacity: 1,
          points: [
            { x: 0.1, y: 0.5 },
            { x: 0.9, y: 0.5 },
          ],
        },
        {
          id: 'note-1',
          type: 'text',
          x: 0.1,
          y: 0.1,
          text: 'Slow tempo',
        },
      ];

      const baked = await compositeAnnotatedImage(blankWhite, annotations, { format: 'image/png' });
      expect(baked).to.not.equal(blankWhite);

      // Center of the red ink stroke should be strongly red (non-white)
      const centerPixel = await samplePixel(baked, 0.5, 0.5);
      expect(centerPixel.r).to.be.above(200);
      expect(centerPixel.g).to.be.below(100);
      expect(centerPixel.b).to.be.below(100);

      // Untouched corner remains white
      const cornerPixel = await samplePixel(baked, 0.95, 0.95);
      expect(cornerPixel.r).to.be.above(245);
      expect(cornerPixel.g).to.be.above(245);
      expect(cornerPixel.b).to.be.above(245);
    });

    it('builds safe SVG overlay markup for workspace rendering', () => {
      const svg = buildAnnotationsSvgMarkup([
        {
          id: 't1',
          type: 'text',
          x: 0.1,
          y: 0.2,
          text: 'A < B & C',
        },
      ]);
      expect(svg).to.include('<svg');
      expect(svg).to.include('A &lt; B &amp; C');
      expect(svg).to.not.include('< B');
    });
  });

  describe('Workspace UI: Carousel Overlay, Thumbnail Badges & Annotate Dialog', () => {
    it('renders SVG annotation overlay and Annotate badge in <copio-carousel>', async () => {
      const carousel = document.createElement('copio-carousel');
      const imgSrc = createSolidPng(100, 120, '#ffffff');
      carousel.docId = 'doc-1';
      carousel.docName = 'Lesson 1';
      carousel.images = [
        {
          id: 'p1',
          src: imgSrc,
          edits: {
            crop: null,
            rotation: 0,
            filter: 'none',
            annotations: [
              {
                id: 'a1',
                type: 'text',
                x: 0.2,
                y: 0.2,
                text: 'Watch rhythm',
              },
            ],
          },
        },
      ];
      document.body.appendChild(carousel);
      await carousel.updateComplete;

      const overlay = carousel.shadowRoot.querySelector('.annotation-overlay svg');
      expect(overlay).to.exist;
      expect(overlay.innerHTML).to.include('Watch rhythm');

      const badge = carousel.shadowRoot.querySelector('.annotate-count');
      expect(badge?.textContent?.trim()).to.equal('1');

      let annotateDetail = null;
      carousel.addEventListener('copio:annotate-page', (e) => {
        annotateDetail = e.detail;
      });
      carousel.shadowRoot.querySelector('.annotate-btn').click();
      expect(annotateDetail).to.exist;
      expect(annotateDetail.docId).to.equal('doc-1');
      expect(annotateDetail.page.id).to.equal('p1');
    });

    it('updates and resets annotations non-destructively in <copio-images>', async () => {
      const grid = document.createElement('copio-images');
      const imgSrc = createSolidPng(80, 80, '#f8fafc');
      grid.images = [{ id: 'p1', src: imgSrc, originalSrc: imgSrc }];
      document.body.appendChild(grid);

      expect(grid.shadowRoot.querySelector('.annotated-badge')).to.be.null;

      grid.setPageAnnotations('p1', [
        {
          id: 'hl-1',
          type: 'highlight',
          points: [
            { x: 0.1, y: 0.4 },
            { x: 0.8, y: 0.4 },
          ],
        },
      ]);

      expect(grid.shadowRoot.querySelector('.annotated-badge')?.textContent).to.include('1');
      expect(grid.shadowRoot.querySelector('.thumb-annotation-overlay svg')).to.exist;
      expect(grid.images[0].src).to.equal(imgSrc); // original src preserved!

      grid.resetImage(0);
      expect(grid.images[0].edits.annotations).to.have.lengthOf(0);
      expect(grid.shadowRoot.querySelector('.annotated-badge')).to.be.null;
    });

    it('allows editing, undoing, clearing, and saving annotations in <copio-annotate-dialog>', async () => {
      const dialog = document.createElement('copio-annotate-dialog');
      document.body.appendChild(dialog);

      const page = {
        id: 'p1',
        src: createSolidPng(160, 200, '#ffffff'),
        edits: {
          annotations: [
            { id: 'existing-1', type: 'text', x: 0.15, y: 0.15, text: 'Initial note' },
          ],
        },
      };

      await dialog.open({ docId: 'd1', page, pageIndex: 0, source: 'carousel' });
      expect(dialog.annotations).to.have.lengthOf(1);

      // Clear all then Undo
      dialog.shadowRoot.querySelector('.clear-btn').click();
      await dialog.updateComplete;
      expect(dialog.annotations).to.have.lengthOf(0);

      dialog.shadowRoot.querySelector('.undo-btn').click();
      await dialog.updateComplete;
      expect(dialog.annotations).to.have.lengthOf(1);
      expect(dialog.annotations[0].text).to.equal('Initial note');

      // Save emits annotate:save
      let savedDetail = null;
      dialog.addEventListener('annotate:save', (e) => {
        savedDetail = e.detail;
      });
      dialog.shadowRoot.querySelector('.save-annotate-btn').click();

      expect(savedDetail).to.exist;
      expect(savedDetail.docId).to.equal('d1');
      expect(savedDetail.pageId).to.equal('p1');
      expect(savedDetail.annotations).to.have.lengthOf(1);
      expect(savedDetail.annotations[0].text).to.equal('Initial note');
    });

    it('persists and removes page annotations through DocRepository without mutating page.src', async () => {
      const repo = new DocRepository(new MemoryStorageAdapter());
      await repo.init();
      const src = createSolidPng(100, 100, '#ffffff');
      const created = await repo.createDoc('Guitar Lesson', [
        { id: 'p1', src, originalSrc: src, edits: normalizeEdits({}) },
      ]);

      await repo.updatePage(created.id, 'p1', {
        edits: normalizeEdits({
          annotations: [
            { id: 'n1', type: 'text', x: 0.3, y: 0.4, text: 'Use thumb on E string' },
          ],
        }),
      });

      const afterAdd = await repo.getDoc(created.id);
      expect(afterAdd.pages[0].src).to.equal(src);
      expect(afterAdd.pages[0].edits.annotations).to.have.lengthOf(1);
      expect(afterAdd.pages[0].edits.annotations[0].text).to.equal('Use thumb on E string');

      // Remove annotation
      await repo.updatePage(created.id, 'p1', {
        edits: normalizeEdits({ annotations: [] }),
      });

      const afterRemove = await repo.getDoc(created.id);
      expect(afterRemove.pages[0].edits.annotations).to.have.lengthOf(0);
    });
  });

  describe('Lesson / Field Packet PDF Export & Sharing', () => {
    let originalCreateObjectURL;
    let originalRevokeObjectURL;
    let originalAnchorClick;
    let downloadedFilenames = [];

    beforeEach(() => {
      downloadedFilenames = [];
      originalCreateObjectURL = URL.createObjectURL;
      originalRevokeObjectURL = URL.revokeObjectURL;
      originalAnchorClick = HTMLAnchorElement.prototype.click;

      URL.createObjectURL = () => 'blob:mock-packet-url';
      URL.revokeObjectURL = () => {};
      HTMLAnchorElement.prototype.click = function () {
        downloadedFilenames.push(this.download);
      };
    });

    afterEach(() => {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
      HTMLAnchorElement.prototype.click = originalAnchorClick;
    });

    it('bakes annotations cleanly into exported PDF pages and renders cover + sheets + notes', async () => {
      const blankSheet = createSolidPng(200, 280, '#ffffff');
      const pages = [
        {
          id: 'sheet-1',
          name: 'Chord Chart',
          src: blankSheet,
          ocrText: 'G Major Em C D',
          edits: {
            crop: null,
            rotation: 0,
            filter: 'none',
            annotations: [
              {
                id: 'ink-1',
                type: 'ink',
                color: '#ef4444',
                width: 0.08,
                opacity: 1,
                points: [
                  { x: 0.15, y: 0.5 },
                  { x: 0.85, y: 0.5 },
                ],
              },
              {
                id: 'txt-1',
                type: 'text',
                x: 0.15,
                y: 0.15,
                text: 'Strum down-down-up',
              },
            ],
          },
        },
        {
          id: 'note-1',
          type: 'markdown',
          name: 'Practice Goals',
          content: '# Practice Goals\n- Metronome at 70 BPM\n- Clean chord transitions',
        },
      ];

      const pdfBlob = await exportPacketAsPdf('Alex Week 4 Packet', pages, {
        subtitle: 'Acoustic Guitar — Barre Chords',
        tags: ['guitar', 'alex'],
        includeCover: true,
        includePageNumbers: true,
        includeAnnotations: true,
        download: false,
        showProgress: false,
      });

      expect(pdfBlob).to.exist;
      expect(pdfBlob.type).to.equal('application/pdf');
      expect(pdfBlob.size).to.be.above(1000);

      // Render exported PDF back to images to verify 3 pages (Cover + Scanned Sheet + Markdown Note)
      const ab = await pdfBlob.arrayBuffer();
      const renderedPages = await renderPdfPagesToDataUrls(ab);
      expect(renderedPages).to.have.lengthOf(3);

      // Verify the red ink annotation baked into page 2 (index 1, the scanned sheet)
      const midPixel = await samplePixel(renderedPages[1], 0.5, 0.5);
      expect(midPixel.r).to.be.above(180);
      expect(midPixel.g).to.be.below(120);
      expect(midPixel.b).to.be.below(120);

      // And verify the original page object remained completely non-destructive!
      expect(pages[0].src).to.equal(blankSheet);
      expect(pages[0].edits.annotations).to.have.lengthOf(2);
    });

    it('respects includeAnnotations: false when exporting a clean unannotated PDF', async () => {
      const blankSheet = createSolidPng(200, 280, '#ffffff');
      const pages = [
        {
          id: 'sheet-1',
          src: blankSheet,
          edits: {
            annotations: [
              {
                id: 'ink-1',
                type: 'ink',
                color: '#ef4444',
                width: 0.1,
                opacity: 1,
                points: [
                  { x: 0.1, y: 0.5 },
                  { x: 0.9, y: 0.5 },
                ],
              },
            ],
          },
        },
      ];

      const pdfBlob = await exportDocumentAsPdf('Clean-Sheet', pages, {
        includeAnnotations: false,
        download: false,
        showProgress: false,
      });

      const renderedPages = await renderPdfPagesToDataUrls(await pdfBlob.arrayBuffer());
      expect(renderedPages).to.have.lengthOf(1);

      // Center remains white when annotations are excluded
      const midPixel = await samplePixel(renderedPages[0], 0.5, 0.5);
      expect(midPixel.r).to.be.above(240);
      expect(midPixel.g).to.be.above(240);
      expect(midPixel.b).to.be.above(240);
    });

    it('sharePacketPdf falls back to download when Web Share API is unavailable', async () => {
      const pages = [
        { id: 'n1', type: 'markdown', name: 'Field Note', content: '# Site Inspection\nAll clear.' },
      ];
      const origShare = navigator.share;
      try {
        Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
        const result = await sharePacketPdf('Field-Inspection', pages, {
          includeCover: false,
          showProgress: false,
        });
        expect(result.shared).to.be.false;
        expect(result.blob).to.exist;
        expect(downloadedFilenames).to.include('Field-Inspection.pdf');
      } finally {
        Object.defineProperty(navigator, 'share', { value: origShare, configurable: true });
      }
    });

    it('opens <copio-packet-dialog> with pages, tags, and annotation counts and downloads packet', async () => {
      const dialog = document.createElement('copio-packet-dialog');
      document.body.appendChild(dialog);

      await dialog.open({
        docId: 'd1',
        docName: 'Field Packet',
        tags: ['inspection'],
        pages: [
          {
            id: 'p1',
            src: createSolidPng(60, 80, '#ffffff'),
            edits: {
              annotations: [{ id: 'a1', type: 'text', x: 0.2, y: 0.2, text: 'Check valve' }],
            },
          },
          { id: 'p2', type: 'markdown', name: 'Summary', content: 'Looks good.' },
        ],
      });

      expect(dialog.packetTitle).to.equal('Field Packet');
      expect(dialog.selectedIds).to.have.lengthOf(2);
      expect(dialog.shadowRoot.textContent).to.include('#inspection');
      expect(dialog.shadowRoot.textContent).to.include('1 annotation');

      dialog.shadowRoot.querySelector('.download-packet-btn').click();
      // Wait for async export completion
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(downloadedFilenames).to.include('Field Packet.pdf');
    });
  });
});
