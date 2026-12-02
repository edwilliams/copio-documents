// @ts-nocheck
import { LitElement, html, css } from '../../lib/lit-core.min.js';
import { exportPacketAsPdf, sharePacketPdf } from '../../services/export-utils.js';
import { normalizeAnnotations } from '../../utils/annotations.js';

export class CopioPacketDialog extends LitElement {
  static properties = {
    docId: { type: String, state: true },
    packetTitle: { type: String, state: true },
    subtitle: { type: String, state: true },
    tags: { type: Array, state: true },
    pages: { type: Array, state: true },
    selectedIds: { type: Array, state: true },
    includeCover: { type: Boolean, state: true },
    includePageNumbers: { type: Boolean, state: true },
    includeAnnotations: { type: Boolean, state: true },
    isExporting: { type: Boolean, state: true },
  };

  static styles = css`
    :host {
      display: block;
    }
    sl-dialog::part(panel) {
      max-width: min(94vw, 560px);
      max-height: 90vh;
    }
    sl-dialog::part(body) {
      display: flex;
      flex-direction: column;
      gap: 0.85rem;
      padding: 0.9rem 1.1rem;
    }
    .field-label {
      display: block;
      font-size: 0.8rem;
      font-weight: 600;
      color: #334155;
      margin-bottom: 0.25rem;
    }
    .options-box {
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      padding: 0.65rem 0.75rem;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
    }
    .option-row {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.86rem;
      color: #1e293b;
      cursor: pointer;
    }
    .option-row input[type='checkbox'] {
      width: 16px;
      height: 16px;
      accent-color: #0284c7;
      cursor: pointer;
    }
    .pages-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 0.3rem;
    }
    .link-btn {
      appearance: none;
      border: none;
      background: none;
      color: #0284c7;
      font-size: 0.78rem;
      font-weight: 600;
      cursor: pointer;
      padding: 2px 4px;
    }
    .link-btn:hover {
      text-decoration: underline;
    }
    .pages-list {
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
      max-height: 220px;
      overflow-y: auto;
      padding: 0.4rem;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      background: #fff;
    }
    .page-item {
      display: flex;
      align-items: center;
      gap: 0.6rem;
      padding: 0.35rem 0.45rem;
      border-radius: 6px;
      cursor: pointer;
      transition: background 0.12s;
    }
    .page-item:hover {
      background: #f1f5f9;
    }
    .page-item input[type='checkbox'] {
      width: 16px;
      height: 16px;
      accent-color: #0284c7;
      cursor: pointer;
      flex-shrink: 0;
    }
    .page-thumb {
      width: 34px;
      height: 42px;
      object-fit: cover;
      border-radius: 4px;
      border: 1px solid #cbd5e1;
      flex-shrink: 0;
      background: #f8fafc;
    }
    .page-md-icon {
      width: 34px;
      height: 42px;
      border-radius: 4px;
      border: 1px solid #334155;
      background: #0f172a;
      color: #38bdf8;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      font-size: 1rem;
    }
    .page-meta {
      flex: 1;
      min-width: 0;
    }
    .page-name {
      font-size: 0.85rem;
      font-weight: 500;
      color: #0f172a;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .page-sub {
      font-size: 0.74rem;
      color: #64748b;
    }
    .tags-preview {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .tag-pill {
      background: #e0f2fe;
      color: #0369a1;
      border-radius: 999px;
      padding: 2px 8px;
      font-size: 0.74rem;
      font-weight: 500;
    }
    .footer-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 0.5rem;
      flex-wrap: wrap;
    }
  `;

  constructor() {
    super();
    this.docId = '';
    this.packetTitle = '';
    this.subtitle = '';
    this.tags = [];
    this.pages = [];
    this.selectedIds = [];
    this.includeCover = true;
    this.includePageNumbers = true;
    this.includeAnnotations = true;
    this.isExporting = false;
  }

  /**
   * Opens the Share / Export Packet dialog for a document/collection.
   * @param {{ docId?: string, docName?: string, pages?: Array<any>, tags?: string[] }} opts
   */
  async open({ docId = '', docName = 'Document Packet', pages = [], tags = [] } = {}) {
    this.docId = docId || '';
    this.packetTitle = docName || 'Document Packet';
    this.subtitle = '';
    this.tags = Array.isArray(tags) ? [...tags] : [];
    this.pages = Array.isArray(pages) ? [...pages] : [];
    this.selectedIds = this.pages.map((p, i) => p?.id || `page-${i}`);
    this.includeCover = true;
    this.includePageNumbers = true;
    this.includeAnnotations = true;
    this.isExporting = false;

    await this.updateComplete;
    const dialog = this.shadowRoot?.querySelector('.packet-dialog');
    if (dialog && typeof dialog.show === 'function') {
      await dialog.show();
    }
  }

  close() {
    const dialog = this.shadowRoot?.querySelector('.packet-dialog');
    if (dialog && typeof dialog.hide === 'function') {
      dialog.hide();
    }
  }

  #getSelectedPages() {
    const selectedSet = new Set(this.selectedIds);
    return this.pages.filter((p, i) => selectedSet.has(p?.id || `page-${i}`));
  }

  #togglePage(pageKey) {
    if (this.selectedIds.includes(pageKey)) {
      this.selectedIds = this.selectedIds.filter((id) => id !== pageKey);
    } else {
      this.selectedIds = [...this.selectedIds, pageKey];
    }
  }

  #toggleAll = () => {
    if (this.selectedIds.length === this.pages.length) {
      this.selectedIds = [];
    } else {
      this.selectedIds = this.pages.map((p, i) => p?.id || `page-${i}`);
    }
  };

  #buildPacketOptions() {
    return {
      title: (this.packetTitle || 'Document Packet').trim() || 'Document Packet',
      subtitle: (this.subtitle || '').trim(),
      tags: this.tags,
      includeCover: this.includeCover,
      includePageNumbers: this.includePageNumbers,
      includeAnnotations: this.includeAnnotations,
    };
  }

  #handleDownload = async () => {
    const selectedPages = this.#getSelectedPages();
    if (selectedPages.length === 0 || this.isExporting) return;
    this.isExporting = true;
    try {
      const opts = this.#buildPacketOptions();
      await exportPacketAsPdf(opts.title, selectedPages, opts);
      this.close();
    } finally {
      this.isExporting = false;
    }
  };

  #handleShare = async () => {
    const selectedPages = this.#getSelectedPages();
    if (selectedPages.length === 0 || this.isExporting) return;
    this.isExporting = true;
    try {
      const opts = this.#buildPacketOptions();
      await sharePacketPdf(opts.title, selectedPages, opts);
      this.close();
    } finally {
      this.isExporting = false;
    }
  };

  render() {
    const selectedPages = this.#getSelectedPages();
    const totalAnnotations = selectedPages.reduce(
      (sum, p) => sum + (p.type === 'markdown' ? 0 : normalizeAnnotations(p.edits?.annotations).length),
      0,
    );
    const allSelected = this.pages.length > 0 && this.selectedIds.length === this.pages.length;

    return html`
      <sl-dialog class="packet-dialog" label="Share / Export Packet">
        <div>
          <label class="field-label">Packet Title</label>
          <sl-input
            class="packet-title-input"
            size="small"
            placeholder="e.g. Week 4 Guitar Lesson Packet"
            .value=${this.packetTitle}
            @sl-input=${(e) => (this.packetTitle = e.target.value)}
          ></sl-input>
        </div>

        <div>
          <label class="field-label">Subtitle / Notes (optional)</label>
          <sl-input
            class="packet-subtitle-input"
            size="small"
            placeholder="e.g. Practice notes, chord sheets, and field observations"
            .value=${this.subtitle}
            @sl-input=${(e) => (this.subtitle = e.target.value)}
          ></sl-input>
        </div>

        ${this.tags.length > 0
          ? html`
              <div class="tags-preview">
                ${this.tags.map((t) => html`<span class="tag-pill">#${t}</span>`)}
              </div>
            `
          : ''}

        <div class="options-box">
          <label class="option-row">
            <input
              type="checkbox"
              class="opt-cover"
              .checked=${this.includeCover}
              @change=${(e) => (this.includeCover = e.target.checked)}
            />
            <span>Include cover sheet &amp; table of contents</span>
          </label>
          <label class="option-row">
            <input
              type="checkbox"
              class="opt-page-numbers"
              .checked=${this.includePageNumbers}
              @change=${(e) => (this.includePageNumbers = e.target.checked)}
            />
            <span>Include page numbers in footer</span>
          </label>
          <label class="option-row">
            <input
              type="checkbox"
              class="opt-annotations"
              .checked=${this.includeAnnotations}
              @change=${(e) => (this.includeAnnotations = e.target.checked)}
            />
            <span>
              Include page annotations${totalAnnotations > 0 ? ` (${totalAnnotations})` : ''}
            </span>
          </label>
        </div>

        <div>
          <div class="pages-header">
            <span class="field-label" style="margin-bottom: 0;">
              Pages (${selectedPages.length} of ${this.pages.length})
            </span>
            <button type="button" class="link-btn" @click=${this.#toggleAll}>
              ${allSelected ? 'Deselect All' : 'Select All'}
            </button>
          </div>
          <div class="pages-list">
            ${this.pages.map((p, idx) => {
              const key = p?.id || `page-${idx}`;
              const isChecked = this.selectedIds.includes(key);
              const isMd = p.type === 'markdown';
              const annCount = isMd ? 0 : normalizeAnnotations(p.edits?.annotations).length;
              const name = isMd
                ? p.name || `Markdown Note ${idx + 1}`
                : p.name || `Scanned Sheet ${idx + 1}`;
              return html`
                <label class="page-item">
                  <input
                    type="checkbox"
                    .checked=${isChecked}
                    @change=${() => this.#togglePage(key)}
                  />
                  ${isMd
                    ? html`<div class="page-md-icon"><sl-icon name="file-earmark-text"></sl-icon></div>`
                    : html`<img class="page-thumb" src=${p.src} alt=${name} />`}
                  <div class="page-meta">
                    <div class="page-name">${name}</div>
                    <div class="page-sub">
                      ${isMd
                        ? 'Markdown Note'
                        : annCount > 0
                          ? `Scanned Sheet · ${annCount} ${annCount === 1 ? 'annotation' : 'annotations'}`
                          : 'Scanned Sheet'}
                    </div>
                  </div>
                </label>
              `;
            })}
          </div>
        </div>

        <div slot="footer" class="footer-actions">
          <sl-button variant="default" @click=${this.close} ?disabled=${this.isExporting}>
            Cancel
          </sl-button>
          <sl-button
            variant="default"
            class="share-packet-btn"
            ?disabled=${selectedPages.length === 0 || this.isExporting}
            ?loading=${this.isExporting}
            @click=${this.#handleShare}
          >
            <sl-icon slot="prefix" name="box-arrow-up"></sl-icon>
            Share Packet
          </sl-button>
          <sl-button
            variant="primary"
            class="download-packet-btn"
            ?disabled=${selectedPages.length === 0 || this.isExporting}
            ?loading=${this.isExporting}
            @click=${this.#handleDownload}
          >
            <sl-icon slot="prefix" name="file-earmark-pdf"></sl-icon>
            Download Packet PDF
          </sl-button>
        </div>
      </sl-dialog>
    `;
  }
}

if (!customElements.get('copio-packet-dialog')) {
  customElements.define('copio-packet-dialog', CopioPacketDialog);
}
