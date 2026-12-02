// @ts-nocheck
import { LitElement, html, css } from '../../lib/lit-core.min.js';

/**
 * CopioLibraryPickerDialog — Browse and link existing pages or Markdown notes
 * from across the workspace into a collection without duplicating blobs (CPO-096).
 */
export class CopioLibraryPickerDialog extends LitElement {
  static properties = {
    items: { type: Array, state: true },
    excludeIds: { type: Object, state: true },
    selectedIds: { type: Object, state: true },
    query: { type: String, state: true },
    typeFilter: { type: String, state: true },
  };

  static styles = css`
    .toolbar {
      display: flex;
      gap: 0.5rem;
      margin-bottom: 0.75rem;
      flex-wrap: wrap;
      align-items: center;
    }
    .search-input {
      flex: 1 1 200px;
    }
    .filter-pills {
      display: flex;
      gap: 0.35rem;
    }
    .filter-pill {
      appearance: none;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      color: #334155;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 0.78rem;
      cursor: pointer;
      transition: background 0.15s, border-color 0.15s, color 0.15s;
    }
    .filter-pill.active {
      background: #0284c7;
      border-color: #0284c7;
      color: #fff;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
      gap: 0.75rem;
      max-height: 52vh;
      overflow-y: auto;
      padding: 2px;
    }
    .card {
      position: relative;
      border: 2px solid #e2e8f0;
      border-radius: 8px;
      overflow: hidden;
      background: #fff;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      transition: border-color 0.15s, box-shadow 0.15s, opacity 0.15s;
    }
    .card:hover:not(.disabled) {
      border-color: #38bdf8;
    }
    .card.selected {
      border-color: #0284c7;
      box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.25);
    }
    .card.disabled {
      opacity: 0.55;
      cursor: default;
    }
    .thumb {
      width: 100%;
      aspect-ratio: 4 / 3;
      object-fit: cover;
      background: #f1f5f9;
      display: block;
    }
    .md-thumb {
      width: 100%;
      aspect-ratio: 4 / 3;
      background: #0f172a;
      color: #e2e8f0;
      padding: 8px;
      box-sizing: border-box;
      font-family: monospace;
      font-size: 0.68rem;
      line-height: 1.3;
      overflow: hidden;
      word-break: break-word;
    }
    .meta {
      padding: 6px 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .title {
      font-size: 0.78rem;
      font-weight: 600;
      color: #0f172a;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sub {
      font-size: 0.7rem;
      color: #64748b;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .badge {
      position: absolute;
      top: 6px;
      right: 6px;
      background: rgba(15, 23, 42, 0.8);
      color: #fff;
      font-size: 0.68rem;
      font-weight: 600;
      padding: 2px 6px;
      border-radius: 999px;
    }
    .badge.selected-badge {
      background: #0284c7;
    }
    .empty {
      text-align: center;
      color: #64748b;
      padding: 2rem 1rem;
      font-size: 0.9rem;
    }
  `;

  constructor() {
    super();
    this.items = [];
    this.excludeIds = new Set();
    this.selectedIds = new Set();
    this.query = '';
    this.typeFilter = 'all';
  }

  /**
   * Opens the picker with available library items.
   * @param {{ items?: Array<any>, excludePageIds?: Iterable<string> }} options
   */
  async open({ items = [], excludePageIds = [] } = {}) {
    this.items = Array.isArray(items) ? items : [];
    this.excludeIds = new Set(excludePageIds || []);
    this.selectedIds = new Set();
    this.query = '';
    this.typeFilter = 'all';
    await this.updateComplete;
    const dialog = this.shadowRoot.querySelector('sl-dialog');
    if (dialog) {
      if (typeof dialog.show === 'function') {
        await dialog.show();
      } else {
        dialog.open = true;
      }
    }
  }

  async close() {
    const dialog = this.shadowRoot.querySelector('sl-dialog');
    if (dialog && dialog.open) {
      if (typeof dialog.hide === 'function') {
        await dialog.hide();
      } else {
        dialog.open = false;
      }
    }
  }

  #toggleSelect(id) {
    if (this.excludeIds.has(id)) return;
    const next = new Set(this.selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.selectedIds = next;
  }

  #handleConfirm() {
    const selectedPages = this.items
      .filter((item) => this.selectedIds.has(item.id))
      .map((item) => item.page);

    if (selectedPages.length > 0) {
      this.dispatchEvent(
        new CustomEvent('library:select-pages', {
          bubbles: true,
          composed: true,
          detail: { pages: selectedPages },
        }),
      );
    }
    this.close();
  }

  get #filteredItems() {
    const q = (this.query || '').trim().toLowerCase();
    return this.items.filter((item) => {
      const page = item.page || {};
      const isMarkdown = page.type === 'markdown';
      if (this.typeFilter === 'image' && isMarkdown) return false;
      if (this.typeFilter === 'markdown' && !isMarkdown) return false;

      if (!q) return true;
      const nameMatch = (page.name || '').toLowerCase().includes(q);
      const contentMatch = isMarkdown && (page.content || '').toLowerCase().includes(q);
      const colMatch = (item.collections || []).some((c) =>
        (c.name || '').toLowerCase().includes(q),
      );
      return nameMatch || contentMatch || colMatch;
    });
  }

  render() {
    const filtered = this.#filteredItems;
    const selectedCount = this.selectedIds.size;

    return html`
      <sl-dialog label="Reuse Pages from Library" style="--width: min(96%, 680px)">
        <div class="toolbar">
          <sl-input
            class="search-input"
            size="small"
            placeholder="Search by page title, note text, or collection..."
            clearable
            .value=${this.query}
            @sl-input=${(e) => (this.query = e.target.value)}
          ></sl-input>
          <div class="filter-pills">
            <button
              class="filter-pill ${this.typeFilter === 'all' ? 'active' : ''}"
              @click=${() => (this.typeFilter = 'all')}
            >
              All
            </button>
            <button
              class="filter-pill ${this.typeFilter === 'image' ? 'active' : ''}"
              @click=${() => (this.typeFilter = 'image')}
            >
              Scans
            </button>
            <button
              class="filter-pill ${this.typeFilter === 'markdown' ? 'active' : ''}"
              @click=${() => (this.typeFilter = 'markdown')}
            >
              Notes
            </button>
          </div>
        </div>

        ${filtered.length === 0
          ? html`
              <div class="empty">
                No matching pages in your library yet. Capture a scan or create a note first to reuse it across collections.
              </div>
            `
          : html`
              <div class="grid">
                ${filtered.map((item) => {
                  const page = item.page || {};
                  const isExcluded = this.excludeIds.has(item.id);
                  const isSelected = this.selectedIds.has(item.id);
                  const isMarkdown = page.type === 'markdown';
                  const colNames = (item.collections || []).map((c) => c.name).join(', ');

                  return html`
                    <div
                      class="card ${isSelected ? 'selected' : ''} ${isExcluded ? 'disabled' : ''}"
                      data-page-id=${item.id}
                      @click=${() => this.#toggleSelect(item.id)}
                    >
                      ${isMarkdown
                        ? html`<div class="md-thumb">${(page.content || '').slice(0, 120)}</div>`
                        : html`<img class="thumb" src=${page.src || ''} alt=${page.name || 'Page'} />`}
                      ${isExcluded
                        ? html`<span class="badge">Added</span>`
                        : isSelected
                          ? html`<span class="badge selected-badge">Selected</span>`
                          : item.refCount > 1
                            ? html`<span class="badge">Shared · ${item.refCount}</span>`
                            : ''}
                      <div class="meta">
                        <div class="title">${page.name || (isMarkdown ? 'Markdown Note' : 'Scanned Page')}</div>
                        <div class="sub" title=${colNames}>
                          ${colNames || 'Library page'}
                        </div>
                      </div>
                    </div>
                  `;
                })}
              </div>
            `}

        <sl-button slot="footer" variant="default" @click=${() => this.close()}>Cancel</sl-button>
        <sl-button
          slot="footer"
          variant="primary"
          class="confirm-library-btn"
          ?disabled=${selectedCount === 0}
          @click=${this.#handleConfirm}
        >
          Link ${selectedCount > 0 ? `${selectedCount} Page${selectedCount !== 1 ? 's' : ''}` : 'Selected'}
        </sl-button>
      </sl-dialog>
    `;
  }
}

if (!customElements.get('copio-library-picker-dialog')) {
  customElements.define('copio-library-picker-dialog', CopioLibraryPickerDialog);
}
