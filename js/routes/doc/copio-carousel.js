// @ts-nocheck
import { LitElement, html, css } from '../../lib/lit-core.min.js';
import { loadMarked } from '../../utils/module-loader.js';
import { buildAnnotationsSvgMarkup, normalizeAnnotations } from '../../utils/annotations.js';

export class CopioCarousel extends LitElement {
  disconnectedCallback() {
    super.disconnectedCallback();
    this.activeSlideIndex = 0;
  }

  updated(changedProperties) {
    super.updated(changedProperties);
    if (changedProperties.has('images') && Array.isArray(this.images)) {
      if (this.images.some((img) => img.type === 'markdown') && (!window.marked || !window.marked.parse)) {
        loadMarked().then(() => this.requestUpdate());
      }
    }
  }

  static properties = {
    docId: { type: String },
    docName: { type: String },
    images: { type: Array },
    activeSlideIndex: { type: Number, state: true },
    ocr: { type: Boolean },
    pdf: { type: Boolean },
  };

  get hasImages() {
    return (this.images || []).some((img) => img.type !== 'markdown' && !!img.src);
  }

  get hasMarkdown() {
    return (this.images || []).some((img) => img.type === 'markdown');
  }

  get pageCount() {
    return (this.images || []).length;
  }

  static styles = css`
    :host {
      display: block;
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      width: 100%;
      height: 100%;
      z-index: 10;
      overflow: hidden;
      background: #000;
      box-sizing: border-box;
    }
    sl-carousel {
      position: absolute;
      inset: 0;
      background: #f8fafc;
      z-index: 4;
      height: 100%;
      width: 100%;
    }
    sl-carousel-item {
      height: 100%;
    }
    .item {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px 12px 76px 12px;
      box-sizing: border-box;
      background: #f8fafc;
    }
    .page-frame {
      position: relative;
      display: inline-flex;
      max-width: 100%;
      max-height: 100%;
      line-height: 0;
    }
    .page-img {
      display: block;
      max-width: 100%;
      max-height: calc(100vh - 96px);
      width: auto;
      height: auto;
      object-fit: contain;
      box-shadow: 0 2px 12px rgba(15, 23, 42, 0.14);
      border-radius: 2px;
    }
    .annotation-overlay {
      position: absolute;
      inset: 0;
      pointer-events: none;
    }
    .annotation-overlay .copio-annotation-svg {
      width: 100%;
      height: 100%;
      display: block;
    }
    .viewer-dock {
      position: absolute;
      bottom: max(16px, env(safe-area-inset-bottom, 16px));
      left: 50%;
      transform: translateX(-50%);
      z-index: 10;
      display: flex;
      align-items: center;
      gap: 6px;
      max-width: calc(100% - 32px);
      padding: 4px 6px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.82);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 6px 20px rgba(15, 23, 42, 0.25);
      box-sizing: border-box;
    }
    .back,
    .export-btn {
      appearance: none;
      background: transparent;
      border: none;
      border-radius: 999px;
      color: #f8fafc;
      width: 36px;
      height: 36px;
      flex: 0 0 36px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 0.15s;
      font-size: 18px;
      padding: 0;
    }
    .back:hover,
    .export-btn:hover {
      background: rgba(255, 255, 255, 0.14);
    }
    .doc-heading {
      color: #f8fafc;
      font-size: 0.875rem;
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 180px;
      padding: 0 4px;
    }
    .page-counter {
      color: rgba(248, 250, 252, 0.72);
      font-size: 0.75rem;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      padding-right: 4px;
    }
    .annotate-count {
      background: #0284c7;
      color: #fff;
      font-size: 0.7rem;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 999px;
      line-height: 1.2;
      margin-left: 6px;
    }
    .markdown-container {
      width: 100%;
      height: 100%;
      box-sizing: border-box;
      padding: 24px 24px 84px 24px;
      overflow-y: auto;
      background: #151f2a;
      color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      line-height: 1.6;
    }
    .markdown-body {
      max-width: 800px;
      margin: 0 auto;
    }
    .markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4 {
      color: #f1f5f9;
      margin-top: 1.5em;
      margin-bottom: 0.5em;
      font-weight: 600;
      line-height: 1.25;
      border-bottom: 1px solid rgba(255,255,255,0.1);
      padding-bottom: 0.3em;
    }
    .markdown-body h1 { font-size: 2em; }
    .markdown-body h2 { font-size: 1.5em; }
    .markdown-body h3 { font-size: 1.25em; }
    .markdown-body p { margin-top: 0; margin-bottom: 1em; }
    .markdown-body ul, .markdown-body ol { padding-left: 2em; margin-bottom: 1em; }
    .markdown-body li { margin-bottom: 0.3em; }
    .markdown-body code {
      background: rgba(255,255,255,0.1);
      padding: 0.2em 0.4em;
      border-radius: 4px;
      font-family: monospace;
      font-size: 0.9em;
    }
    .markdown-body pre {
      background: #0f172a;
      padding: 1em;
      border-radius: 8px;
      overflow-x: auto;
      border: 1px solid rgba(255,255,255,0.1);
    }
    .markdown-body pre code { background: none; padding: 0; }
    .markdown-body blockquote {
      border-left: 4px solid #38bdf8;
      margin: 1em 0;
      padding-left: 1em;
      color: #cbd5e1;
      font-style: italic;
    }
    .markdown-body table {
      border-collapse: collapse;
      width: 100%;
      margin-bottom: 1em;
    }
    .markdown-body th, .markdown-body td {
      border: 1px solid rgba(255,255,255,0.15);
      padding: 8px 12px;
      text-align: left;
    }
    .markdown-body th {
      background: rgba(255,255,255,0.1);
    }
    .markdown-body img {
      max-width: 100%;
      height: auto;
      border-radius: 6px;
    }
  `;

  constructor() {
    super();
    this.docId = '';
    this.docName = '';
    this.images = [];
    this.activeSlideIndex = 0;
    this.ocr = true;
    this.pdf = true;
  }

  handleBackClick() {
    this.dispatchEvent(new CustomEvent('dialog:close', { bubbles: true, composed: false }));
  }

  handleScanWithPhoneClick() {
    this.dispatchEvent(
      new CustomEvent('doc:scan-with-phone', {
        bubbles: true,
        composed: false,
        detail: {
          docId: this.docId,
          docName: this.docName,
        },
      }),
    );
  }

  handleOcrClick() {
    const activePage = this.images[this.activeSlideIndex];
    if (!activePage || activePage.type === 'markdown' || !activePage.src) return;

    this.dispatchEvent(
      new CustomEvent('copio:ocr-page', {
        bubbles: true,
        composed: true,
        detail: {
          page: activePage,
          pageIndex: this.activeSlideIndex,
        },
      }),
    );
  }

  handleAnnotateClick() {
    const activePage = this.images[this.activeSlideIndex];
    if (!activePage || activePage.type === 'markdown' || !activePage.src) return;

    this.dispatchEvent(
      new CustomEvent('copio:annotate-page', {
        bubbles: true,
        composed: true,
        detail: {
          docId: this.docId,
          page: activePage,
          pageIndex: this.activeSlideIndex,
          source: 'carousel',
        },
      }),
    );
  }

  handleExportSelect(e) {
    if (e.detail?.item?.disabled) return;
    const value = e.detail?.item?.value;
    const detail = {
      docId: this.docId,
      docName: this.docName,
      pages: this.images,
    };

    if (value === 'packet') {
      this.dispatchEvent(new CustomEvent('doc:export-packet', { bubbles: true, composed: false, detail }));
    } else if (value === 'pdf') {
      this.dispatchEvent(new CustomEvent('doc:download-pdf', { bubbles: true, composed: false, detail }));
    } else if (value === 'images') {
      this.dispatchEvent(new CustomEvent('doc:download-images', { bubbles: true, composed: false, detail }));
    } else if (value === 'markdown') {
      this.dispatchEvent(new CustomEvent('doc:download-markdown', { bubbles: true, composed: false, detail }));
    }
  }

  handleSlideChange(e) {
    this.activeSlideIndex = e.detail?.index || 0;
  }

  renderItem(img) {
    if (img.type === 'markdown') {
      const rawContent = img.content || '';
      const htmlContent = window.marked && window.marked.parse ? window.marked.parse(rawContent) : rawContent;
      return html`
        <sl-carousel-item data-id="${img.id}">
          <div class="markdown-container">
            <div class="markdown-body" .innerHTML=${htmlContent}></div>
          </div>
        </sl-carousel-item>
      `;
    }
    const annotations = normalizeAnnotations(img.edits?.annotations);
    const svgMarkup = annotations.length > 0 ? buildAnnotationsSvgMarkup(annotations) : '';
    return html`
      <sl-carousel-item data-id="${img.id}">
        <div class="item">
          <div class="page-frame">
            <img class="page-img" src=${img.src} alt=${img.name || 'Document page'} />
            ${svgMarkup
              ? html`<div class="annotation-overlay" .innerHTML=${svgMarkup}></div>`
              : ''}
          </div>
        </div>
      </sl-carousel-item>
    `;
  }

  render() {
    const activePage = this.images[this.activeSlideIndex];
    const isImagePage = !!(activePage && activePage.type !== 'markdown' && activePage.src);
    const canOcr = this.ocr !== false && isImagePage;
    const activeAnnotationCount = isImagePage
      ? normalizeAnnotations(activePage.edits?.annotations).length
      : 0;

    return html`
      <sl-carousel
        class="sl-carousel"
        orientation="vertical"
        @sl-slide-change=${this.handleSlideChange}
      >
        ${this.images.map((img) => this.renderItem(img))}
      </sl-carousel>

      <div class="viewer-dock">
        <button class="back" @click=${this.handleBackClick} aria-label="Back">
          <sl-icon name="arrow-left"></sl-icon>
        </button>

        <span class="doc-heading">${this.docName || 'Document'}</span>

        ${this.pageCount > 1
          ? html`<span class="page-counter">${this.activeSlideIndex + 1}/${this.pageCount}</span>`
          : ''}

        <sl-dropdown placement="top-end" hoist>
          <button slot="trigger" class="export-btn" aria-label="Document actions">
            <sl-icon name="three-dots-vertical"></sl-icon>
          </button>
          <sl-menu @sl-select=${this.handleExportSelect}>
            ${isImagePage
              ? html`
                  <sl-menu-item class="annotate-btn" value="annotate" @click=${this.handleAnnotateClick}>
                    <sl-icon slot="prefix" name="pencil"></sl-icon>
                    Annotate
                    ${activeAnnotationCount > 0
                      ? html`<span slot="suffix" class="annotate-count">${activeAnnotationCount}</span>`
                      : ''}
                  </sl-menu-item>
                `
              : ''}
            ${canOcr
              ? html`
                  <sl-menu-item class="ocr-btn" value="ocr" @click=${this.handleOcrClick}>
                    <sl-icon slot="prefix" name="card-text"></sl-icon>
                    Extract Text
                  </sl-menu-item>
                `
              : ''}
            <sl-menu-item class="handoff-btn" value="handoff" @click=${this.handleScanWithPhoneClick}>
              <sl-icon slot="prefix" name="phone"></sl-icon>
              Scan with Phone
            </sl-menu-item>
            <sl-divider></sl-divider>
            ${this.pdf !== false
              ? html`
                  <sl-menu-item value="packet" ?disabled=${this.pageCount === 0}>
                    <sl-icon slot="prefix" name="box-arrow-up"></sl-icon>
                    Share / Export Packet...
                  </sl-menu-item>
                  <sl-menu-item value="pdf" ?disabled=${this.pageCount === 0}>
                    <sl-icon slot="prefix" name="file-earmark-pdf"></sl-icon>
                    Download as PDF
                  </sl-menu-item>
                `
              : ''}
            <sl-menu-item value="images" ?disabled=${this.pageCount === 0}>
              <sl-icon slot="prefix" name="images"></sl-icon>
              Download as Images (ZIP)
            </sl-menu-item>
            <sl-menu-item value="markdown" ?disabled=${!this.hasMarkdown}>
              <sl-icon slot="prefix" name="markdown"></sl-icon>
              Download as Markdown
            </sl-menu-item>
          </sl-menu>
        </sl-dropdown>
      </div>
    `;
  }
}

if (!customElements.get('copio-carousel')) {
  customElements.define('copio-carousel', CopioCarousel);
}
