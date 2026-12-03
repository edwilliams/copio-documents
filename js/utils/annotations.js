/**
 * Non-destructive offline page annotations (CPO-097).
 *
 * All coordinates are normalized [0..1] relative to the rendered page image
 * (after crop/rotation/filter) so annotations scale cleanly across thumbnails,
 * full-screen viewer, annotation editor, and A4 PDF export.
 */

function createAnnotationId() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  }
  return `ann-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export const INK_COLORS = ['#ef4444', '#2563eb', '#111827', '#16a34a', '#9333ea'];
export const HIGHLIGHT_COLORS = ['#facc15', '#4ade80', '#38bdf8', '#f472b6'];
export const TEXT_COLORS = ['#0f172a', '#b91c1c', '#1d4ed8', '#15803d'];

const DEFAULT_INK_COLOR = '#ef4444';
const DEFAULT_HIGHLIGHT_COLOR = '#facc15';
const DEFAULT_TEXT_COLOR = '#0f172a';
const DEFAULT_TEXT_BG = 'rgba(254, 249, 195, 0.94)';

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function roundCoord(value) {
  return Number(clamp01(value).toFixed(4));
}

function clampPositive(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Normalizes a single annotation record. Returns null if malformed.
 * @param {any} ann
 * @returns {any|null}
 */
export function normalizeAnnotation(ann) {
  if (!ann || typeof ann !== 'object') return null;
  const type = ann.type;
  const id = typeof ann.id === 'string' && ann.id.trim() ? ann.id.trim() : createAnnotationId();

  if (type === 'ink' || type === 'highlight') {
    if (!Array.isArray(ann.points) || ann.points.length === 0) return null;
    const points = ann.points
      .filter((p) => p && typeof p === 'object' && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
      .map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }));
    if (points.length === 0) return null;

    const isHighlight = type === 'highlight';
    return {
      id,
      type,
      color: typeof ann.color === 'string' && ann.color.trim()
        ? ann.color.trim()
        : isHighlight
          ? DEFAULT_HIGHLIGHT_COLOR
          : DEFAULT_INK_COLOR,
      width: clampPositive(ann.width, isHighlight ? 0.032 : 0.006, 0.001, 0.15),
      opacity: clampPositive(ann.opacity, isHighlight ? 0.36 : 1, 0.05, 1),
      points,
    };
  }

  if (type === 'text') {
    const text = typeof ann.text === 'string' ? ann.text.trim() : '';
    if (!text) return null;
    return {
      id,
      type: 'text',
      x: roundCoord(ann.x),
      y: roundCoord(ann.y),
      text,
      color: typeof ann.color === 'string' && ann.color.trim() ? ann.color.trim() : DEFAULT_TEXT_COLOR,
      background:
        typeof ann.background === 'string' && ann.background.trim()
          ? ann.background.trim()
          : DEFAULT_TEXT_BG,
      fontSize: clampPositive(ann.fontSize, 0.026, 0.012, 0.09),
    };
  }

  return null;
}

/**
 * Normalizes an annotations array.
 * @param {any} annotations
 * @returns {Array<any>}
 */
export function normalizeAnnotations(annotations) {
  if (!Array.isArray(annotations) || annotations.length === 0) return [];
  const out = [];
  for (const item of annotations) {
    const norm = normalizeAnnotation(item);
    if (norm) out.push(norm);
  }
  return out;
}

/**
 * Extracts plain text from all text callout annotations (useful for searchable PDF layer).
 * @param {Array<any>} annotations
 * @returns {string}
 */
export function extractAnnotationText(annotations) {
  const norm = normalizeAnnotations(annotations);
  return norm
    .filter((a) => a.type === 'text' && a.text)
    .map((a) => a.text)
    .join('\n');
}

/**
 * Draws a rounded rectangle path on a Canvas2D context.
 */
function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Renders an array of normalized annotations onto a Canvas2D context of size (width, height).
 * Highlights render beneath ink strokes, and text callouts render on top for legibility.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @param {Array<any>} annotations
 */
export function renderAnnotationsToCanvas(ctx, width, height, annotations) {
  if (!ctx || !width || !height) return;
  const list = normalizeAnnotations(annotations);
  if (list.length === 0) return;

  const baseDim = Math.min(width, height);
  const drawStroke = (ann) => {
    const pts = ann.points;
    if (!pts || pts.length === 0) return;

    ctx.save();
    ctx.globalAlpha = ann.opacity;
    ctx.strokeStyle = ann.color;
    ctx.fillStyle = ann.color;
    ctx.lineWidth = Math.max(1.5, ann.width * baseDim);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (pts.length === 1) {
      const cx = pts[0].x * width;
      const cy = pts[0].y * height;
      ctx.beginPath();
      ctx.arc(cx, cy, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    ctx.beginPath();
    ctx.moveTo(pts[0].x * width, pts[0].y * height);
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = ((pts[i].x + pts[i + 1].x) / 2) * width;
      const midY = ((pts[i].y + pts[i + 1].y) / 2) * height;
      ctx.quadraticCurveTo(pts[i].x * width, pts[i].y * height, midX, midY);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x * width, last.y * height);
    ctx.stroke();
    ctx.restore();
  };

  // 1. Highlights first
  for (const ann of list) {
    if (ann.type === 'highlight') drawStroke(ann);
  }

  // 2. Ink strokes
  for (const ann of list) {
    if (ann.type === 'ink') drawStroke(ann);
  }

  // 3. Text callouts on top
  for (const ann of list) {
    if (ann.type !== 'text') continue;
    ctx.save();
    const fontPx = Math.max(11, Math.round(ann.fontSize * height));
    const lineHeight = Math.round(fontPx * 1.28);
    const padX = Math.max(6, Math.round(fontPx * 0.45));
    const padY = Math.max(4, Math.round(fontPx * 0.28));
    ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
    ctx.textBaseline = 'top';

    const lines = ann.text.split(/\r?\n/);
    let maxTextWidth = 0;
    for (const line of lines) {
      const metrics = ctx.measureText(line);
      if (metrics.width > maxTextWidth) maxTextWidth = metrics.width;
    }

    const boxW = Math.min(width - 8, maxTextWidth + padX * 2);
    const boxH = lines.length * lineHeight + padY * 2;

    let boxX = ann.x * width;
    let boxY = ann.y * height;
    if (boxX + boxW > width - 4) boxX = Math.max(4, width - boxW - 4);
    if (boxY + boxH > height - 4) boxY = Math.max(4, height - boxH - 4);

    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, Math.max(4, Math.round(fontPx * 0.25)));
    ctx.fillStyle = ann.background || DEFAULT_TEXT_BG;
    ctx.fill();
    ctx.lineWidth = Math.max(1.25, Math.round(fontPx * 0.08));
    ctx.strokeStyle = ann.color || DEFAULT_TEXT_COLOR;
    ctx.stroke();

    ctx.fillStyle = ann.color || DEFAULT_TEXT_COLOR;
    lines.forEach((line, idx) => {
      ctx.fillText(line, boxX + padX, boxY + padY + idx * lineHeight, boxW - padX * 2);
    });
    ctx.restore();
  }
}

/**
 * Composites non-destructive annotations onto a page image data URL / URL,
 * returning a baked data URL for PDF or image export.
 *
 * @param {string} imageSrc
 * @param {Array<any>} annotations
 * @param {{ format?: 'image/jpeg'|'image/png', quality?: number }} [options]
 * @returns {Promise<string>}
 */
export async function compositeAnnotatedImage(imageSrc, annotations, options = {}) {
  const list = normalizeAnnotations(annotations);
  if (!imageSrc || list.length === 0) return imageSrc;

  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = imageSrc;
  });

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) return imageSrc;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return imageSrc;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  renderAnnotationsToCanvas(ctx, width, height, list);

  const isPng = options.format === 'image/png' || (!options.format && imageSrc.startsWith('data:image/png'));
  const format = isPng ? 'image/png' : 'image/jpeg';
  return canvas.toDataURL(format, isPng ? undefined : (options.quality ?? 0.9));
}

/**
 * Distance from point (px, py) to line segment (ax, ay)-(bx, by).
 */
function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Finds the topmost annotation near a normalized point (x, y) in [0..1].
 * Used by the eraser and text-callout click-to-edit interaction.
 *
 * @param {Array<any>} annotations
 * @param {number} x
 * @param {number} y
 * @param {number} [tolerance=0.03]
 * @returns {any|null}
 */
export function findAnnotationAtPoint(annotations, x, y, tolerance = 0.03) {
  const list = normalizeAnnotations(annotations);
  // Check top-most first (text callouts first, then reverse order)
  for (let i = list.length - 1; i >= 0; i--) {
    const ann = list[i];
    if (ann.type === 'text') {
      const lines = ann.text.split(/\r?\n/);
      const maxChars = Math.max(...lines.map((l) => l.length), 3);
      const estW = Math.min(0.85, Math.max(0.12, maxChars * ann.fontSize * 0.58 + 0.04));
      const estH = Math.max(0.045, lines.length * ann.fontSize * 1.45 + 0.02);
      const boxX = Math.min(ann.x, Math.max(0, 1 - estW));
      const boxY = Math.min(ann.y, Math.max(0, 1 - estH));
      if (x >= boxX - 0.015 && x <= boxX + estW + 0.015 && y >= boxY - 0.015 && y <= boxY + estH + 0.015) {
        return ann;
      }
    }
  }

  for (let i = list.length - 1; i >= 0; i--) {
    const ann = list[i];
    if (ann.type !== 'ink' && ann.type !== 'highlight') continue;
    const hitRadius = Math.max(tolerance, ann.width * 0.85);
    const pts = ann.points;
    if (pts.length === 1) {
      if (Math.hypot(x - pts[0].x, y - pts[0].y) <= hitRadius) return ann;
    } else {
      for (let j = 0; j < pts.length - 1; j++) {
        if (distToSegment(x, y, pts[j].x, pts[j].y, pts[j + 1].x, pts[j + 1].y) <= hitRadius) {
          return ann;
        }
      }
    }
  }

  return null;
}

/**
 * Escapes text for safe inclusion inside SVG markup.
 */
function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Builds a lightweight inline SVG overlay string (viewBox="0 0 1000 1000")
 * for rendering annotations cleanly on top of any image in the workspace.
 *
 * @param {Array<any>} annotations
 * @returns {string}
 */
export function buildAnnotationsSvgMarkup(annotations) {
  const list = normalizeAnnotations(annotations);
  if (list.length === 0) return '';

  const parts = [];

  const renderStrokeSvg = (ann) => {
    const strokeW = Math.max(2, Number((ann.width * 1000).toFixed(2)));
    if (ann.points.length === 1) {
      const cx = (ann.points[0].x * 1000).toFixed(1);
      const cy = (ann.points[0].y * 1000).toFixed(1);
      return `<circle cx="${cx}" cy="${cy}" r="${(strokeW / 2).toFixed(1)}" fill="${escapeXml(ann.color)}" fill-opacity="${ann.opacity}" />`;
    }
    const d = ann.points
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${(p.x * 1000).toFixed(1)} ${(p.y * 1000).toFixed(1)}`)
      .join(' ');
    return `<path d="${d}" fill="none" stroke="${escapeXml(ann.color)}" stroke-opacity="${ann.opacity}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round" />`;
  };

  for (const ann of list) {
    if (ann.type === 'highlight') parts.push(renderStrokeSvg(ann));
  }
  for (const ann of list) {
    if (ann.type === 'ink') parts.push(renderStrokeSvg(ann));
  }
  for (const ann of list) {
    if (ann.type !== 'text') continue;
    const fontPx = Math.max(18, Math.round(ann.fontSize * 1000));
    const lineHeight = Math.round(fontPx * 1.28);
    const padX = Math.round(fontPx * 0.45);
    const padY = Math.round(fontPx * 0.3);
    const lines = ann.text.split(/\r?\n/);
    const maxChars = Math.max(...lines.map((l) => l.length), 2);
    const boxW = Math.min(960, Math.round(maxChars * fontPx * 0.58 + padX * 2));
    const boxH = lines.length * lineHeight + padY * 2;
    const boxX = Math.min(Math.round(ann.x * 1000), Math.max(8, 992 - boxW));
    const boxY = Math.min(Math.round(ann.y * 1000), Math.max(8, 992 - boxH));

    const tspans = lines
      .map(
        (line, idx) =>
          `<tspan x="${boxX + padX}" y="${boxY + padY + fontPx * 0.88 + idx * lineHeight}">${escapeXml(line)}</tspan>`,
      )
      .join('');

    parts.push(
      `<g data-annotation-id="${escapeXml(ann.id)}">` +
        `<rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="${Math.round(fontPx * 0.25)}" fill="${escapeXml(ann.background || DEFAULT_TEXT_BG)}" stroke="${escapeXml(ann.color || DEFAULT_TEXT_COLOR)}" stroke-width="2.5" />` +
        `<text font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif" font-weight="600" font-size="${fontPx}" fill="${escapeXml(ann.color || DEFAULT_TEXT_COLOR)}">${tspans}</text>` +
      `</g>`,
    );
  }

  return `<svg class="copio-annotation-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">${parts.join('')}</svg>`;
}
