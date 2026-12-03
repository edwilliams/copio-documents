import { renderPdfPagesToDataUrls } from '../utils/pdf-utils.js';
import { notify } from './notify.js';
import { loadPdfKit, loadJsZip, loadMarked } from '../utils/module-loader.js';
import {
  normalizeAnnotations,
  renderAnnotationsToCanvas,
  compositeAnnotatedImage,
  extractAnnotationText,
} from '../utils/annotations.js';

/**
 * Clean text from markdown formatting and emojis for PDF kit rendering.
 */
function cleanText(txt) {
  if (!txt) return '';
  return txt
    .replace(/✅/g, 'Yes')
    .replace(/❌/g, 'No')
    .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/`(.*?)`/g, '$1')
    .trim();
}

/**
 * Render raw markdown string into a PDFDocument instance (PDFKit).
 */
export function renderMarkdownToPdf(doc, rawContent) {
  if (!window.marked || !window.marked.lexer) return;
  const tokens = window.marked.lexer(rawContent || '');

  function ensureSpace(neededHeight = 30) {
    if (doc.y + neededHeight > doc.page.height - doc.page.margins.bottom) {
      doc.addPage({ size: 'A4', margin: 40 });
    }
  }

  doc.addPage({ size: 'A4', margin: 40 });

  for (const token of tokens) {
    if (token.type === 'heading') {
      ensureSpace(40);
      doc.moveDown(0.3);
      const size = token.depth === 1 ? 20 : token.depth === 2 ? 15 : 12;
      doc.font('Helvetica-Bold').fontSize(size).fillColor('#0f172a').text(cleanText(token.text));
      doc.moveDown(0.2);
    } else if (token.type === 'paragraph') {
      const imgToken = token.tokens && token.tokens.find((t) => t.type === 'image');
      if (imgToken && imgToken.href && imgToken.href.startsWith('data:')) {
        try {
          ensureSpace(180);
          doc.moveDown(0.4);
          doc.image(imgToken.href, { fit: [515, 300], align: 'center' });
          doc.moveDown(0.4);
        } catch (e) {
          console.error('Error rendering embedded image to PDF:', e);
        }
      } else {
        ensureSpace(20);
        doc.font('Helvetica').fontSize(10.5).fillColor('#334155').text(cleanText(token.text), { lineGap: 3 });
        doc.moveDown(0.4);
      }
    } else if (token.type === 'hr') {
      ensureSpace(15);
      doc.moveDown(0.2);
      doc.strokeColor('#e2e8f0').lineWidth(1).moveTo(40, doc.y).lineTo(555, doc.y).stroke();
      doc.moveDown(0.4);
    } else if (token.type === 'list') {
      for (let i = 0; i < token.items.length; i++) {
        const item = token.items[i];
        ensureSpace(18);
        let bullet = '• ';
        if (token.ordered) bullet = `${i + 1}. `;
        else if (item.task) bullet = item.checked ? '[x] ' : '[ ] ';
        doc.font('Helvetica').fontSize(10.5).fillColor('#334155').text(bullet + cleanText(item.text), { indent: 10, lineGap: 2 });
      }
      doc.moveDown(0.4);
    } else if (token.type === 'blockquote') {
      ensureSpace(35);
      const startY = doc.y;
      doc.font('Helvetica-Oblique').fontSize(10).fillColor('#475569').text(cleanText(token.text), 50, startY, { width: 495 });
      const endY = doc.y;
      doc.strokeColor('#0284c7').lineWidth(3).moveTo(42, startY).lineTo(42, endY).stroke();
      doc.x = 40;
      doc.moveDown(0.4);
    } else if (token.type === 'code') {
      ensureSpace(50);
      const codeText = token.text;
      const startY = doc.y;
      doc.font('Courier').fontSize(9).fillColor('#0f172a');
      const height = doc.heightOfString(codeText, { width: 495 }) + 16;
      doc.rect(40, startY, 515, height).fill('#f1f5f9');
      doc.fillColor('#0f172a').text(codeText, 50, startY + 8, { width: 495 });
      doc.x = 40;
      doc.y = startY + height + 10;
    } else if (token.type === 'table') {
      ensureSpace(50);
      const cols = token.header.length;
      const colWidth = 515 / cols;
      let startY = doc.y;

      doc.rect(40, startY, 515, 22).fill('#f1f5f9');
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a');
      token.header.forEach((h, idx) => {
        doc.text(cleanText(h.text), 45 + idx * colWidth, startY + 6, { width: colWidth - 10, align: 'left' });
      });
      doc.y = startY + 22;

      doc.font('Helvetica').fontSize(9).fillColor('#334155');
      token.rows.forEach((row, rIdx) => {
        ensureSpace(20);
        const rowY = doc.y;
        if (rIdx % 2 === 1) doc.rect(40, rowY, 515, 20).fill('#f8fafc');
        doc.fillColor('#334155');
        row.forEach((cell, idx) => {
          doc.text(cleanText(cell.text), 45 + idx * colWidth, rowY + 5, { width: colWidth - 10, align: 'left' });
        });
        doc.y = rowY + 20;
      });
      doc.moveDown(0.5);
    }
  }
}

/**
 * Render a markdown page object to image data URLs by rendering PDF and extracting pages as images.
 */
export async function renderMarkdownToPageDataUrls(page) {
  const [PDFDocument] = await Promise.all([
    loadPdfKit(),
    loadMarked(),
  ]);
  const doc = new PDFDocument({ autoFirstPage: false });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));

  const arrayBufferPromise = new Promise((resolve, reject) => {
    doc.on('end', async () => {
      try {
        const blob = new Blob(chunks, { type: 'application/pdf' });
        const ab = await blob.arrayBuffer();
        resolve(ab);
      } catch (err) {
        reject(err);
      }
    });
    doc.on('error', reject);
  });

  renderMarkdownToPdf(doc, page.content || '');
  doc.end();

  const arrayBuffer = await arrayBufferPromise;
  return renderPdfPagesToDataUrls(arrayBuffer);
}

/**
 * Renders a clean A4 cover sheet for Lesson / Field Packet PDF exports (CPO-097).
 */
function renderPacketCoverPage(doc, { title, subtitle, tags, pages }) {
  const A4_WIDTH = 595.28;
  const margin = 48;
  const contentWidth = A4_WIDTH - margin * 2;

  doc.addPage({ size: 'A4', margin });

  // Top accent bar
  doc.rect(0, 0, A4_WIDTH, 10).fill('#0284c7');

  // Brand eyebrow
  doc
    .font('Helvetica-Bold')
    .fontSize(9.5)
    .fillColor('#0284c7')
    .text('COPIO PACKET', margin, 44, { characterSpacing: 1.5 });

  // Packet Title
  doc
    .font('Helvetica-Bold')
    .fontSize(26)
    .fillColor('#0f172a')
    .text(cleanText(title || 'Document Packet'), margin, 68, { width: contentWidth });

  if (subtitle && subtitle.trim()) {
    doc.moveDown(0.4);
    doc
      .font('Helvetica')
      .fontSize(12.5)
      .fillColor('#475569')
      .text(cleanText(subtitle), { width: contentWidth, lineGap: 3 });
  }

  doc.moveDown(0.8);

  // Metadata summary
  const dateStr = new Date().toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const imageCount = pages.filter((p) => p.type !== 'markdown').length;
  const noteCount = pages.filter((p) => p.type === 'markdown').length;
  const summaryParts = [];
  if (imageCount > 0) summaryParts.push(`${imageCount} scanned ${imageCount === 1 ? 'sheet' : 'sheets'}`);
  if (noteCount > 0) summaryParts.push(`${noteCount} ${noteCount === 1 ? 'note' : 'notes'}`);

  doc
    .font('Helvetica')
    .fontSize(10.5)
    .fillColor('#64748b')
    .text(`${dateStr}${summaryParts.length ? `  •  ${summaryParts.join(' · ')}` : ''}`, {
      width: contentWidth,
    });

  if (Array.isArray(tags) && tags.length > 0) {
    doc.moveDown(0.4);
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor('#0369a1')
      .text(tags.map((t) => `#${cleanText(t)}`).join('   '), { width: contentWidth });
  }

  // Divider
  doc.moveDown(1);
  const divY = doc.y;
  doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(margin, divY).lineTo(A4_WIDTH - margin, divY).stroke();
  doc.y = divY + 18;

  // Table of Contents
  doc
    .font('Helvetica-Bold')
    .fontSize(12)
    .fillColor('#0f172a')
    .text('Contents', margin, doc.y);
  doc.moveDown(0.5);

  pages.forEach((p, idx) => {
    if (doc.y > 760) return;
    const isMd = p.type === 'markdown';
    const annCount = !isMd ? normalizeAnnotations(p.edits?.annotations).length : 0;
    const label = isMd
      ? cleanText(p.name || `Markdown Note ${idx + 1}`)
      : cleanText(p.name || `Scanned Sheet ${idx + 1}`);
    const meta = isMd
      ? 'Markdown Note'
      : annCount > 0
        ? `Scanned Sheet (${annCount} ${annCount === 1 ? 'annotation' : 'annotations'})`
        : 'Scanned Sheet';

    doc
      .font('Helvetica')
      .fontSize(10.5)
      .fillColor('#334155')
      .text(`${idx + 1}. ${label}`, margin, doc.y, { continued: true, width: contentWidth });
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#64748b')
      .text(`  —  ${meta}`);
    doc.moveDown(0.25);
  });
}

/**
 * Draws a subtle footer with packet title and page number on the current PDF page.
 */
function drawPageFooter(doc, label, pageNum, totalPages) {
  const A4_WIDTH = 595.28;
  const A4_HEIGHT = 841.89;
  const prevBottom = doc.page.margins.bottom;
  doc.save();
  doc.page.margins.bottom = 0;
  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor('#64748b')
    .text(
      `${cleanText(label || 'Document')}  —  Page ${pageNum} of ${totalPages}`,
      36,
      A4_HEIGHT - 22,
      { width: A4_WIDTH - 72, align: 'center', lineBreak: false },
    );
  doc.page.margins.bottom = prevBottom;
  doc.restore();
}

/**
 * Export document pages as a PDF file download.
 * @param {string} docName
 * @param {Array<any>} pages
 * @param {Object} [options]
 * @param {Function} [options.onProgress] - Callback invoked per page: (done, total) => void
 * @param {boolean} [options.showProgress=true] - Whether to show progress toast in UI
 * @param {boolean} [options.download=true] - Whether to trigger browser download
 * @param {boolean} [options.includeAnnotations=true] - Whether to bake edits.annotations into exported pages
 * @param {Object} [options.packet] - Optional Lesson/Field Packet configuration
 * @returns {Promise<Blob|undefined>}
 */
export async function exportDocumentAsPdf(docName, pages, options = {}) {
  const {
    onProgress,
    showProgress = true,
    download = true,
    includeAnnotations = true,
    packet = null,
  } = options;
  const effectiveTitle = (packet?.title || docName || 'document').trim() || 'document';
  const bakeAnnotations =
    packet && typeof packet.includeAnnotations === 'boolean'
      ? packet.includeAnnotations
      : includeAnnotations !== false;
  if (!pages || pages.length === 0) {
    notify.warning('No images to export');
    return;
  }

  let progress = null;
  const total = pages.length;

  try {
    if (showProgress && total > 1) {
      progress = await notify.progress({
        message: `Exporting "${effectiveTitle}.pdf"...`,
        total,
        done: 0,
      });
    }

    let downloadToast = null;
    const isFirstPdfLoad = typeof window !== 'undefined' && !window.PDFDocument;
    if (isFirstPdfLoad) {
      if (typeof onProgress === 'function') {
        onProgress(0, total, 'Downloading PDF engine...');
      }
      try {
        downloadToast = await notify.progress({
          message: 'Downloading PDF engine...',
          total: 100,
          done: 0,
        });
      } catch {}
    }

    const hasMarkdown = pages.some((p) => p.type === 'markdown');
    let PDFDocument;
    try {
      const [loadedPdfDoc] = await Promise.all([
        loadPdfKit(),
        hasMarkdown ? loadMarked() : Promise.resolve(),
      ]);
      PDFDocument = loadedPdfDoc;
    } finally {
      downloadToast?.close();
    }

    const A4_WIDTH = 595.28;
    const A4_HEIGHT = 841.89;

    const doc = new PDFDocument({ autoFirstPage: false });
    const chunks = [];

    doc.on('data', (chunk) => chunks.push(chunk));

    const exportPromise = new Promise((resolve, reject) => {
      doc.on('end', () => {
        try {
          const blob = new Blob(chunks, { type: 'application/pdf' });
          if (download !== false) {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${effectiveTitle}.pdf`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
            notify.success(`Exported "${effectiveTitle}.pdf"`);
          }
          progress?.close();
          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(
              new CustomEvent('copio:export-complete', {
                bubbles: true,
                composed: true,
                detail: {
                  type: packet ? 'packet-pdf' : 'pdf',
                  format: 'pdf',
                  blob,
                  docName: effectiveTitle,
                },
              }),
            );
          }
          resolve(blob);
        } catch (err) {
          reject(err);
        }
      });
      doc.on('error', reject);
    });

    let pagesAdded = 0;

    if (packet?.includeCover) {
      renderPacketCoverPage(doc, {
        title: effectiveTitle,
        subtitle: packet.subtitle || '',
        tags: packet.tags || [],
        pages,
      });
    }

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const done = i + 1;

      if (page.type === 'markdown') {
        renderMarkdownToPdf(doc, page.content);
        if (packet?.includePageNumbers) {
          drawPageFooter(doc, effectiveTitle, done, total);
        }
        pagesAdded++;
      } else {
        const img = new Image();
        await new Promise((resolve) => {
          img.onload = resolve;
          img.onerror = (err) => {
            console.warn('Page image failed to load for PDF:', err);
            resolve(undefined);
          };
          img.src = page.src;
        });

        if (img.width && img.height) {
          const pageAnnotations = bakeAnnotations
            ? normalizeAnnotations(page.edits?.annotations)
            : [];
          let imageSrc = page.src;
          const isPdfKitNative =
            typeof imageSrc === 'string' &&
            /^data:image\/(jpeg|jpg|png);base64,/i.test(imageSrc);

          if (!isPdfKitNative || pageAnnotations.length > 0) {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth || img.width;
            canvas.height = img.naturalHeight || img.height;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              if (pageAnnotations.length > 0) {
                renderAnnotationsToCanvas(ctx, canvas.width, canvas.height, pageAnnotations);
              }
              imageSrc = canvas.toDataURL('image/jpeg', 0.92);
            }
          }

          doc.addPage({ size: 'A4' });
          pagesAdded++;

          const bottomReserve = packet?.includePageNumbers ? 32 : 0;
          const usableHeight = A4_HEIGHT - bottomReserve;
          const scaleX = A4_WIDTH / img.width;
          const scaleY = usableHeight / img.height;
          const scale = Math.min(scaleX, scaleY);

          const scaledWidth = img.width * scale;
          const scaledHeight = img.height * scale;

          const x = (A4_WIDTH - scaledWidth) / 2;
          const y = (usableHeight - scaledHeight) / 2;

          doc.image(imageSrc, x, y, {
            width: scaledWidth,
            height: scaledHeight,
          });

          // Embed invisible searchable OCR + text callout layer when available on the page
          const ocrText =
            typeof page.ocrText === 'string'
              ? page.ocrText.trim()
              : typeof page.ocr?.text === 'string'
                ? page.ocr.text.trim()
                : '';
          const calloutText = pageAnnotations.length > 0 ? extractAnnotationText(pageAnnotations) : '';
          const searchableText = [ocrText, calloutText].filter(Boolean).join('\n').trim();
          if (searchableText) {
            try {
              doc.save();
              if (typeof doc.fillOpacity === 'function') {
                doc.fillOpacity(0);
              }
              doc
                .font('Helvetica')
                .fontSize(8)
                .text(cleanText(searchableText), x, y, {
                  width: Math.max(10, scaledWidth),
                  height: Math.max(10, scaledHeight),
                });
              doc.restore();
            } catch (ocrLayerErr) {
              console.warn('Failed to embed OCR text layer in PDF:', ocrLayerErr);
            }
          }

          if (packet?.includePageNumbers) {
            drawPageFooter(doc, effectiveTitle, done, total);
          }
        }
      }

      if (typeof onProgress === 'function') {
        onProgress(done, total);
      }

      if (progress) {
        progress.update({
          done,
          total,
          message: `Exporting PDF: page ${done} of ${total}...`,
        });
      }

      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('copio:export-progress', {
            detail: { type: 'pdf', done, total, docName: docName || 'document' },
          }),
        );
      }

      // Yield to browser to keep UI responsive and allow progress re-renders
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    if (pagesAdded === 0) {
      progress?.close();
      notify.error('Failed to generate PDF: no valid pages could be loaded');
      return;
    }

    doc.end();
    return await exportPromise;
  } catch (error) {
    progress?.close();
    console.error('Error generating PDF:', error);
    notify.error('Failed to generate PDF');
  }
}

/**
 * Export document pages as individual images or a ZIP file.
 * @param {string} docName
 * @param {Array<any>} pages
 * @param {Object} [options]
 * @param {Function} [options.onProgress] - Callback invoked per page: (done, total) => void
 * @param {boolean} [options.showProgress=true] - Whether to show progress toast in UI
 * @param {boolean} [options.download=true] - Whether to trigger browser download
 * @returns {Promise<Blob|undefined>}
 */
export async function exportDocumentAsImages(docName, pages, options = {}) {
  const { onProgress, showProgress = true, download = true, includeAnnotations = true } = options;
  if (!pages || pages.length === 0) {
    notify.warning('No images to export');
    return;
  }

  let progress = null;

  try {
    const rawName = (docName || 'document').trim();
    const sanitize = (str) => str.replace(/[/\\?%*:|"<>]/g, '_');
    const safeName = sanitize(rawName) || 'document';

    if (pages.length === 1 && pages[0].type !== 'markdown') {
      const page = pages[0];
      const pageAnnotations = includeAnnotations !== false
        ? normalizeAnnotations(page.edits?.annotations)
        : [];
      const effectiveSrc = pageAnnotations.length > 0
        ? await compositeAnnotatedImage(page.src, pageAnnotations)
        : page.src;

      let ext = 'jpg';
      if (effectiveSrc.startsWith('data:')) {
        const match = effectiveSrc.match(/^data:(image\/[a-zA-Z+]+);base64,/);
        if (match && match[1].includes('png')) ext = 'png';
      }

      let downloadUrl = effectiveSrc;
      let shouldRevoke = false;
      let exportBlob = null;

      if (!effectiveSrc.startsWith('data:') && !effectiveSrc.startsWith('blob:')) {
        const response = await fetch(effectiveSrc);
        exportBlob = await response.blob();
        downloadUrl = URL.createObjectURL(exportBlob);
        shouldRevoke = true;
      } else if (effectiveSrc.startsWith('data:')) {
        try {
          const response = await fetch(effectiveSrc);
          exportBlob = await response.blob();
        } catch {
          // Fallback if fetch of data URI is restricted
          exportBlob = new Blob([effectiveSrc], { type: `image/${ext}` });
        }
      }

      if (typeof onProgress === 'function') {
        onProgress(1, 1);
      }

      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('copio:export-progress', {
            detail: { type: 'image', done: 1, total: 1, docName: safeName },
          }),
        );
      }

      if (download !== false) {
        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = `${safeName}.${ext}`;
        a.click();
        notify.success(`Exported "${safeName}.${ext}"`);
      }
      if (shouldRevoke) setTimeout(() => URL.revokeObjectURL(downloadUrl), 10000);

      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('copio:export-complete', {
            bubbles: true,
            composed: true,
            detail: { type: 'image', format: ext, blob: exportBlob, docName: safeName },
          }),
        );
      }
      return exportBlob;
    }

    const total = pages.length;
    if (showProgress && total > 1) {
      progress = await notify.progress({
        message: `Exporting "${safeName}.zip"...`,
        total,
        done: 0,
      });
    }

    const hasMarkdown = pages.some((p) => p.type === 'markdown');
    const [JSZip] = await Promise.all([
      loadJsZip(),
      hasMarkdown ? Promise.all([loadPdfKit(), loadMarked()]) : Promise.resolve(),
    ]);
    const zip = new JSZip();
    let exportIdx = 0;

    for (let index = 0; index < pages.length; index++) {
      const page = pages[index];
      let pageDataUrls = [];

      if (page.type === 'markdown') {
        pageDataUrls = await renderMarkdownToPageDataUrls(page);
      } else {
        const pageAnnotations = includeAnnotations !== false
          ? normalizeAnnotations(page.edits?.annotations)
          : [];
        const src = pageAnnotations.length > 0
          ? await compositeAnnotatedImage(page.src, pageAnnotations)
          : page.src;
        pageDataUrls = [src];
      }

      const padLen = Math.max(2, String(pages.length * pageDataUrls.length).length);

      for (let subIdx = 0; subIdx < pageDataUrls.length; subIdx++) {
        const dataUrl = pageDataUrls[subIdx];
        let ext = 'jpg';
        let base64Data = '';

        if (dataUrl && dataUrl.startsWith('data:')) {
          const match = dataUrl.match(/^data:(image\/[a-zA-Z+]+);base64,(.*)$/);
          if (match) {
            if (match[1].includes('png')) ext = 'png';
            base64Data = match[2];
          } else {
            base64Data = dataUrl.replace(/^data:[^;]+;base64,/, '');
          }
        } else {
          const response = await fetch(dataUrl);
          const blob = await response.blob();
          const arrayBuf = await blob.arrayBuffer();
          const pageNum = String(exportIdx + 1).padStart(padLen, '0');
          const fileName = `${safeName}-${pageNum}.${ext}`;
          zip.file(fileName, arrayBuf);
          exportIdx++;
          continue;
        }

        const pageNum = String(exportIdx + 1).padStart(padLen, '0');
        const fileName = `${safeName}-${pageNum}.${ext}`;
        zip.file(fileName, base64Data, { base64: true });
        exportIdx++;
      }

      const done = index + 1;
      if (typeof onProgress === 'function') {
        onProgress(done, total);
      }

      if (progress) {
        progress.update({
          done,
          total,
          message: `Exporting ZIP: page ${done} of ${total}...`,
        });
      }

      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('copio:export-progress', {
            detail: { type: 'zip', done, total, docName: safeName },
          }),
        );
      }

      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    if (progress) {
      progress.update({ message: 'Compressing archive...' });
    }

    const blob = await zip.generateAsync({ type: 'blob' }, (metadata) => {
      if (progress && metadata.percent) {
        progress.update({
          value: Math.round(metadata.percent),
          message: `Compressing ZIP: ${Math.round(metadata.percent)}%...`,
        });
      }
    });

    if (download !== false) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      notify.success(`Exported "${safeName}.zip"`);
    }
    progress?.close();
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('copio:export-complete', {
          bubbles: true,
          composed: true,
          detail: { type: 'zip', format: 'zip', blob, docName: safeName },
        }),
      );
    }
    return blob;
  } catch (error) {
    progress?.close();
    console.error('Error downloading images:', error);
    notify.error('Failed to download images');
  }
}

/**
 * Export markdown pages of a document as a .md file download.
 */
export function exportDocumentAsMarkdown(docName, pages) {
  if (!pages) return;
  const mdPages = pages.filter((p) => p.type === 'markdown');

  if (mdPages.length === 0) {
    notify.warning('No markdown text in this document');
    return;
  }

  const safeName = (docName || 'document').trim().replace(/[/\\?%*:|"<>]/g, '_');

  let content = '';
  if (mdPages.length === 1) {
    content = mdPages[0].content || '';
  } else {
    content = mdPages.map((p, i) => `# Page ${i + 1}: ${p.name || ''}\n\n${p.content || ''}`).join('\n\n---\n\n');
  }

  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  notify.success(`Exported "${safeName}.md"`);
}

/**
 * Generates a Lesson / Field Packet Searchable PDF combining scanned handwritten sheets,
 * non-destructive page annotations, and Markdown notes (CPO-097).
 *
 * @param {string} docName
 * @param {Array<any>} pages
 * @param {Object} [packetOptions]
 * @param {string} [packetOptions.title]
 * @param {string} [packetOptions.subtitle]
 * @param {string[]} [packetOptions.tags]
 * @param {boolean} [packetOptions.includeCover=true]
 * @param {boolean} [packetOptions.includePageNumbers=true]
 * @param {boolean} [packetOptions.includeAnnotations=true]
 * @param {boolean} [packetOptions.download=true]
 * @param {boolean} [packetOptions.showProgress=true]
 * @param {Function} [packetOptions.onProgress]
 * @returns {Promise<Blob|undefined>}
 */
export async function exportPacketAsPdf(docName, pages, packetOptions = {}) {
  const {
    title = docName || 'Document Packet',
    subtitle = '',
    tags = [],
    includeCover = true,
    includePageNumbers = true,
    includeAnnotations = true,
    download = true,
    showProgress = true,
    onProgress,
  } = packetOptions;

  return exportDocumentAsPdf(title, pages, {
    download,
    showProgress,
    onProgress,
    includeAnnotations,
    packet: {
      title,
      subtitle,
      tags,
      includeCover,
      includePageNumbers,
      includeAnnotations,
    },
  });
}

/**
 * Shares a generated Lesson / Field Packet PDF via the Web Share API when supported,
 * falling back cleanly to a direct PDF download.
 *
 * @param {string} docName
 * @param {Array<any>} pages
 * @param {Object} [packetOptions]
 * @returns {Promise<{ shared: boolean, blob: Blob|undefined }>}
 */
export async function sharePacketPdf(docName, pages, packetOptions = {}) {
  const title = (packetOptions.title || docName || 'Document Packet').trim() || 'Document Packet';
  const safeName = title.replace(/[/\\?%*:|"<>]/g, '_') || 'packet';
  const blob = await exportPacketAsPdf(title, pages, {
    ...packetOptions,
    title,
    download: false,
  });

  if (!blob) return { shared: false, blob: undefined };

  try {
    if (typeof File !== 'undefined' && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      const file = new File([blob], `${safeName}.pdf`, { type: 'application/pdf' });
      const shareData = {
        title,
        text: packetOptions.subtitle || `Packet exported from Copio (${pages.length} pages)`,
        files: [file],
      };
      if (typeof navigator.canShare !== 'function' || navigator.canShare(shareData)) {
        await navigator.share(shareData);
        notify.success(`Shared "${safeName}.pdf"`);
        return { shared: true, blob };
      }
    }
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { shared: false, blob };
    }
    console.warn('Web Share unavailable or failed, falling back to download:', err);
  }

  // Fallback to direct download
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  notify.success(`Exported "${safeName}.pdf"`);
  return { shared: false, blob };
}
