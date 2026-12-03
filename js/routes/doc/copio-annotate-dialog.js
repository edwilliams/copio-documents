// @ts-nocheck
import { LitElement, html, css } from '../../lib/lit-core.min.js';
import {
  INK_COLORS,
  HIGHLIGHT_COLORS,
  TEXT_COLORS,
  normalizeAnnotations,
  renderAnnotationsToCanvas,
  findAnnotationAtPoint,
} from '../../utils/annotations.js';
import { randomId } from '../../utils/utils.js';

const STROKE_SIZES = {
  ink: [
    { id: 'thin', label: 'Thin', width: 0.0035 },
    { id: 'medium', label: 'Med', width: 0.0065 },
    { id: 'thick', label: 'Thick', width: 0.012 },
  ],
  highlight: [
    { id: 'thin', label: 'Thin', width: 0.02 },
    { id: 'medium', label: 'Med', width: 0.034 },
    { id: 'thick', label: 'Thick', width: 0.052 },
  ],
};

export class CopioAnnotateDialog extends LitElement {
  #resizeObserver = null;
  #activeStroke = null;
  #isPointerDown = false;
  #undoStack = [];
  #context = null;

  static properties = {
    pageSrc: { type: String, state: true },
    pageLabel: { type: String, state: true },
    tool: { type: String, state: true },
    color: { type: String, state: true },
    sizeId: { type: String, state: true },
    annotations: { type: Array, state: true },
    pendingText: { type: Object, state: true },
    canUndo: { type: Boolean, state: true },
  };

  static styles = css`
    :host {
      display: block;
    }
    sl-dialog::part(panel) {
      max-width: min(96vw, 760px);
      max-height: 92vh;
    }
    sl-dialog::part(body) {
      padding: 0.75rem 1rem;
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
      overflow: hidden;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.4rem 0.65rem;
      padding: 0.5rem 0.65rem;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
    }
    .tool-group {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
    }
    .tool-btn {
      appearance: none;
      border: 1px solid #cbd5e1;
      background: #fff;
      color: #334155;
      border-radius: 6px;
      padding: 5px 10px;
      font-size: 0.8rem;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      transition: background 0.12s, border-color 0.12s, color 0.12s;
    }
    .tool-btn:hover {
      background: #f1f5f9;
    }
    .tool-btn.active {
      background: #0284c7;
      border-color: #0284c7;
      color: #fff;
    }
    .swatch {
      width: 22px;
      height: 22px;
      border-radius: 999px;
      border: 2px solid #cbd5e1;
      cursor: pointer;
      padding: 0;
      transition: transform 0.12s, border-color 0.12s;
    }
    .swatch.active {
      border-color: #0f172a;
      transform: scale(1.15);
      box-shadow: 0 0 0 2px #fff inset;
    }
    .divider {
      width: 1px;
      height: 20px;
      background: #cbd5e1;
    }
    .text-editor-bar {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.45rem 0.65rem;
      background: #fefce8;
      border: 1px solid #fde047;
      border-radius: 8px;
    }
    .text-editor-bar sl-input {
      flex: 1;
    }
    .stage-wrap {
      position: relative;
      flex: 1 1 auto;
      min-height: 260px;
      max-height: 58vh;
      background: #0f172a;
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      padding: 8px;
      box-sizing: border-box;
    }
    .canvas-frame {
      position: relative;
      display: inline-flex;
      max-width: 100%;
      max-height: 100%;
      line-height: 0;
    }
    .page-img {
      display: block;
      max-width: 100%;
      max-height: calc(58vh - 16px);
      width: auto;
      height: auto;
      user-select: none;
      -webkit-user-drag: none;
      pointer-events: none;
      border-radius: 4px;
    }
    .annotation-canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      touch-action: none;
      cursor: crosshair;
    }
    .annotation-canvas.tool-text {
      cursor: text;
    }
    .annotation-canvas.tool-erase {
      cursor: pointer;
    }
    .hint {
      font-size: 0.78rem;
      color: #64748b;
    }
    .footer-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      gap: 0.75rem;
    }
    .footer-actions {
      display: inline-flex;
      gap: 0.5rem;
    }
  `;

  constructor() {
    super();
    this.pageSrc = '';
    this.pageLabel = 'Annotate Page';
    this.tool = 'ink';
    this.color = INK_COLORS[0];
    this.sizeId = 'medium';
    this.annotations = [];
    this.pendingText = null;
    this.canUndo = false;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.#disconnectObserver();
  }

  #disconnectObserver() {
    if (this.#resizeObserver) {
      this.#resizeObserver.disconnect();
      this.#resizeObserver = null;
    }
  }

  /**
   * Opens the annotation editor for a page.
   * @param {{ docId?: string, page: any, pageIndex?: number, source?: string }} opts
   */
  async open({ docId = '', page, pageIndex = 0, source = 'carousel' } = {}) {
    if (!page || page.type === 'markdown' || !page.src) return;
    this.#context = { docId, pageId: page.id, pageIndex, source };
    this.pageSrc = page.src;
    this.pageLabel = page.name ? `Annotate — ${page.name}` : `Annotate Page ${pageIndex + 1}`;
    this.annotations = normalizeAnnotations(page.edits?.annotations);
    this.#undoStack = [];
    this.canUndo = false;
    this.tool = 'ink';
    this.color = INK_COLORS[0];
    this.sizeId = 'medium';
    this.pendingText = null;
    this.#activeStroke = null;
    this.#isPointerDown = false;

    await this.updateComplete;
    const dialog = this.shadowRoot?.querySelector('.annotate-dialog');
    if (dialog && typeof dialog.show === 'function') {
      await dialog.show();
    }
    this.#setupCanvasObserver();
    this.#syncCanvasSizeAndRedraw();
  }

  close() {
    const dialog = this.shadowRoot?.querySelector('.annotate-dialog');
    if (dialog && typeof dialog.hide === 'function') {
      dialog.hide();
    }
    this.#disconnectObserver();
    this.pendingText = null;
    this.#activeStroke = null;
    this.#isPointerDown = false;
  }

  #setupCanvasObserver() {
    this.#disconnectObserver();
    const img = this.shadowRoot?.querySelector('.page-img');
    if (!img || typeof ResizeObserver === 'undefined') return;
    this.#resizeObserver = new ResizeObserver(() => {
      this.#syncCanvasSizeAndRedraw();
    });
    this.#resizeObserver.observe(img);
  }

  #syncCanvasSizeAndRedraw() {
    const img = this.shadowRoot?.querySelector('.page-img');
    const canvas = this.shadowRoot?.querySelector('.annotation-canvas');
    if (!img || !canvas) return;

    const rect = img.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(rect.width || img.naturalWidth || 300));
    const cssH = Math.max(1, Math.round(rect.height || img.naturalHeight || 400));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const list = this.#activeStroke ? [...this.annotations, this.#activeStroke] : this.annotations;
    renderAnnotationsToCanvas(ctx, cssW, cssH, list);
  }

  #pushUndoSnapshot() {
    this.#undoStack.push(JSON.parse(JSON.stringify(this.annotations)));
    if (this.#undoStack.length > 50) this.#undoStack.shift();
    this.canUndo = this.#undoStack.length > 0;
  }

  #getColorsForTool(tool) {
    if (tool === 'highlight') return HIGHLIGHT_COLORS;
    if (tool === 'text') return TEXT_COLORS;
    return INK_COLORS;
  }

  #selectTool(nextTool) {
    this.tool = nextTool;
    this.pendingText = null;
    const palette = this.#getColorsForTool(nextTool);
    if (!palette.includes(this.color)) {
      this.color = palette[0];
    }
  }

  #getActiveStrokeWidth() {
    const sizes = STROKE_SIZES[this.tool] || STROKE_SIZES.ink;
    const found = sizes.find((s) => s.id === this.sizeId) || sizes[1];
    return found.width;
  }

  #getNormalizedPoint(e) {
    const canvas = this.shadowRoot?.querySelector('.annotation-canvas');
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / w));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / h));
    return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) };
  }

  #handlePointerDown = (e) => {
    const pt = this.#getNormalizedPoint(e);

    if (this.tool === 'erase') {
      const hit = findAnnotationAtPoint(this.annotations, pt.x, pt.y);
      if (hit) {
        this.#pushUndoSnapshot();
        this.annotations = this.annotations.filter((a) => a.id !== hit.id);
        this.#syncCanvasSizeAndRedraw();
      }
      this.#isPointerDown = true;
      return;
    }

    if (this.tool === 'text') {
      // If clicking an existing text callout, edit it; otherwise create a new one
      const hit = findAnnotationAtPoint(this.annotations, pt.x, pt.y);
      if (hit && hit.type === 'text') {
        this.pendingText = {
          id: hit.id,
          x: hit.x,
          y: hit.y,
          text: hit.text,
          color: hit.color,
          isExisting: true,
        };
      } else {
        this.pendingText = {
          id: randomId(),
          x: pt.x,
          y: pt.y,
          text: '',
          color: this.color,
          isExisting: false,
        };
      }
      this.updateComplete.then(() => {
        this.shadowRoot?.querySelector('.callout-text-input')?.focus();
      });
      return;
    }

    // Ink or Highlight stroke
    this.#isPointerDown = true;
    try {
      e.target.setPointerCapture?.(e.pointerId);
    } catch {}
    this.#activeStroke = {
      id: randomId(),
      type: this.tool === 'highlight' ? 'highlight' : 'ink',
      color: this.color,
      width: this.#getActiveStrokeWidth(),
      opacity: this.tool === 'highlight' ? 0.36 : 1,
      points: [pt],
    };
    this.#syncCanvasSizeAndRedraw();
  };

  #handlePointerMove = (e) => {
    if (!this.#isPointerDown) return;
    const pt = this.#getNormalizedPoint(e);

    if (this.tool === 'erase') {
      const hit = findAnnotationAtPoint(this.annotations, pt.x, pt.y);
      if (hit) {
        this.#pushUndoSnapshot();
        this.annotations = this.annotations.filter((a) => a.id !== hit.id);
        this.#syncCanvasSizeAndRedraw();
      }
      return;
    }

    if (!this.#activeStroke) return;
    const pts = this.#activeStroke.points;
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.003) {
      pts.push(pt);
      this.#syncCanvasSizeAndRedraw();
    }
  };

  #handlePointerUp = () => {
    if (!this.#isPointerDown) return;
    this.#isPointerDown = false;
    if (this.#activeStroke) {
      this.#pushUndoSnapshot();
      this.annotations = normalizeAnnotations([...this.annotations, this.#activeStroke]);
      this.#activeStroke = null;
      this.#syncCanvasSizeAndRedraw();
    }
  };

  #commitPendingText = () => {
    if (!this.pendingText) return;
    const text = (this.pendingText.text || '').trim();
    if (!text) {
      if (this.pendingText.isExisting) {
        this.#deletePendingText();
      } else {
        this.pendingText = null;
      }
      return;
    }

    this.#pushUndoSnapshot();
    const record = {
      id: this.pendingText.id,
      type: 'text',
      x: this.pendingText.x,
      y: this.pendingText.y,
      text,
      color: this.pendingText.color || this.color,
      background: 'rgba(254, 249, 195, 0.94)',
      fontSize: 0.026,
    };

    if (this.pendingText.isExisting) {
      this.annotations = normalizeAnnotations(
        this.annotations.map((a) => (a.id === record.id ? record : a)),
      );
    } else {
      this.annotations = normalizeAnnotations([...this.annotations, record]);
    }

    this.pendingText = null;
    this.#syncCanvasSizeAndRedraw();
  };

  #deletePendingText = () => {
    if (!this.pendingText) return;
    if (this.pendingText.isExisting) {
      this.#pushUndoSnapshot();
      this.annotations = this.annotations.filter((a) => a.id !== this.pendingText.id);
      this.#syncCanvasSizeAndRedraw();
    }
    this.pendingText = null;
  };

  #handleUndo = () => {
    if (this.#undoStack.length === 0) return;
    this.annotations = this.#undoStack.pop();
    this.canUndo = this.#undoStack.length > 0;
    this.#syncCanvasSizeAndRedraw();
  };

  #handleClearAll = () => {
    if (this.annotations.length === 0) return;
    this.#pushUndoSnapshot();
    this.annotations = [];
    this.pendingText = null;
    this.#syncCanvasSizeAndRedraw();
  };

  #handleSave = () => {
    if (this.pendingText && (this.pendingText.text || '').trim()) {
      this.#commitPendingText();
    }
    const clean = normalizeAnnotations(this.annotations);
    this.dispatchEvent(
      new CustomEvent('annotate:save', {
        bubbles: true,
        composed: true,
        detail: {
          ...this.#context,
          annotations: clean,
        },
      }),
    );
    this.close();
  };

  updated(changed) {
    super.updated(changed);
    if (changed.has('annotations') || changed.has('pageSrc')) {
      this.#syncCanvasSizeAndRedraw();
    }
  }

  render() {
    const palette = this.#getColorsForTool(this.tool);
    const showSize = this.tool === 'ink' || this.tool === 'highlight';
    const sizes = STROKE_SIZES[this.tool] || STROKE_SIZES.ink;
    const count = this.annotations.length;

    const hintText =
      this.tool === 'ink'
        ? 'Draw freehand ink notes directly on the page.'
        : this.tool === 'highlight'
          ? 'Drag to highlight sections on the page.'
          : this.tool === 'text'
            ? 'Click anywhere on the page to place a text callout, or click an existing callout to edit it.'
            : 'Click or drag over any annotation to erase it.';

    return html`
      <sl-dialog
        class="annotate-dialog"
        label=${this.pageLabel}
        @sl-after-hide=${() => this.#disconnectObserver()}
      >
        <div class="toolbar" role="toolbar" aria-label="Annotation tools">
          <div class="tool-group">
            <button
              class="tool-btn ${this.tool === 'ink' ? 'active' : ''}"
              data-tool="ink"
              @click=${() => this.#selectTool('ink')}
            >
              <sl-icon name="pencil"></sl-icon> Ink
            </button>
            <button
              class="tool-btn ${this.tool === 'highlight' ? 'active' : ''}"
              data-tool="highlight"
              @click=${() => this.#selectTool('highlight')}
            >
              Highlight
            </button>
            <button
              class="tool-btn ${this.tool === 'text' ? 'active' : ''}"
              data-tool="text"
              @click=${() => this.#selectTool('text')}
            >
              Text
            </button>
            <button
              class="tool-btn ${this.tool === 'erase' ? 'active' : ''}"
              data-tool="erase"
              @click=${() => this.#selectTool('erase')}
            >
              <sl-icon name="trash"></sl-icon> Erase
            </button>
          </div>

          ${this.tool !== 'erase'
            ? html`
                <span class="divider"></span>
                <div class="tool-group" aria-label="Colors">
                  ${palette.map(
                    (c) => html`
                      <button
                        class="swatch ${this.color === c ? 'active' : ''}"
                        style="background: ${c};"
                        aria-label="Color ${c}"
                        @click=${() => {
                          this.color = c;
                          if (this.pendingText) {
                            this.pendingText = { ...this.pendingText, color: c };
                          }
                        }}
                      ></button>
                    `,
                  )}
                </div>
              `
            : ''}

          ${showSize
            ? html`
                <span class="divider"></span>
                <div class="tool-group" aria-label="Stroke size">
                  ${sizes.map(
                    (s) => html`
                      <button
                        class="tool-btn ${this.sizeId === s.id ? 'active' : ''}"
                        @click=${() => (this.sizeId = s.id)}
                      >
                        ${s.label}
                      </button>
                    `,
                  )}
                </div>
              `
            : ''}

          <span class="divider"></span>
          <div class="tool-group">
            <button
              class="tool-btn undo-btn"
              ?disabled=${!this.canUndo}
              @click=${this.#handleUndo}
              title="Undo"
            >
              <sl-icon name="arrow-counterclockwise"></sl-icon> Undo
            </button>
            <button
              class="tool-btn clear-btn"
              ?disabled=${count === 0}
              @click=${this.#handleClearAll}
              title="Clear all annotations"
            >
              Clear
            </button>
          </div>
        </div>

        ${this.pendingText
          ? html`
              <div class="text-editor-bar">
                <sl-input
                  class="callout-text-input"
                  size="small"
                  placeholder="Enter callout note..."
                  .value=${this.pendingText.text}
                  @sl-input=${(e) => (this.pendingText = { ...this.pendingText, text: e.target.value })}
                  @keydown=${(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      this.#commitPendingText();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      this.pendingText = null;
                    }
                  }}
                ></sl-input>
                <sl-button size="small" variant="primary" class="commit-text-btn" @click=${this.#commitPendingText}>
                  ${this.pendingText.isExisting ? 'Update' : 'Add'}
                </sl-button>
                ${this.pendingText.isExisting
                  ? html`
                      <sl-button size="small" variant="danger" outline @click=${this.#deletePendingText}>
                        Delete
                      </sl-button>
                    `
                  : ''}
                <sl-button size="small" variant="default" @click=${() => (this.pendingText = null)}>
                  Cancel
                </sl-button>
              </div>
            `
          : html`<div class="hint">${hintText}</div>`}

        <div class="stage-wrap">
          <div class="canvas-frame">
            <img
              class="page-img"
              src=${this.pageSrc}
              alt="Page to annotate"
              @load=${() => this.#syncCanvasSizeAndRedraw()}
            />
            <canvas
              class="annotation-canvas tool-${this.tool}"
              @pointerdown=${this.#handlePointerDown}
              @pointermove=${this.#handlePointerMove}
              @pointerup=${this.#handlePointerUp}
              @pointercancel=${this.#handlePointerUp}
            ></canvas>
          </div>
        </div>

        <div slot="footer" class="footer-row">
          <span class="hint">${count} ${count === 1 ? 'annotation' : 'annotations'}</span>
          <div class="footer-actions">
            <sl-button variant="default" class="cancel-annotate-btn" @click=${this.close}>Cancel</sl-button>
            <sl-button variant="primary" class="save-annotate-btn" @click=${this.#handleSave}>
              Save Annotations
            </sl-button>
          </div>
        </div>
      </sl-dialog>
    `;
  }
}

if (!customElements.get('copio-annotate-dialog')) {
  customElements.define('copio-annotate-dialog', CopioAnnotateDialog);
}
