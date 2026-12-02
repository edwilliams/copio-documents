// @ts-nocheck
import { LitElement, html, css } from '../lib/lit-core.min.js';

/**
 * CopioTagInput — Pill-based tag input where created tags render as removable
 * pills inside the input box (clicking × removes a pill).
 */
export class CopioTagInput extends LitElement {
  static properties = {
    tags: { type: Array },
    placeholder: { type: String },
    draft: { type: String, state: true },
  };

  static styles = css`
    :host {
      display: block;
      width: 100%;
    }
    .tag-input-box {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      min-height: 32px;
      padding: 4px 8px;
      background: #ffffff;
      border: 1px solid var(--sl-input-border-color, #cbd5e1);
      border-radius: var(--sl-input-border-radius-small, 4px);
      box-sizing: border-box;
      cursor: text;
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }
    .tag-input-box:focus-within {
      border-color: var(--sl-color-primary-500, #0284c7);
      box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.2);
    }
    .tag-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: #e0f2fe;
      color: #0369a1;
      border-radius: 999px;
      padding: 2px 6px 2px 8px;
      font-size: 0.78rem;
      font-weight: 500;
      line-height: 1.3;
      max-width: 100%;
    }
    .tag-pill-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tag-pill-remove {
      appearance: none;
      border: none;
      background: transparent;
      color: #0369a1;
      cursor: pointer;
      padding: 0 2px;
      font-size: 0.9rem;
      line-height: 1;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .tag-pill-remove:hover {
      background: rgba(3, 105, 161, 0.15);
      color: #0c4a6e;
    }
    .tag-text-input {
      flex: 1 1 90px;
      min-width: 80px;
      border: none;
      outline: none;
      background: transparent;
      font: inherit;
      font-size: 0.85rem;
      color: #0f172a;
      padding: 2px 0;
    }
    .tag-text-input::placeholder {
      color: #94a3b8;
    }
  `;

  constructor() {
    super();
    this.tags = [];
    this.placeholder = 'Add tag and press Enter...';
    this.draft = '';
  }

  focus() {
    this.shadowRoot?.querySelector('.tag-text-input')?.focus();
  }

  /**
   * Flushes any typed text in the input into tag pills and returns the current tags array.
   * @returns {string[]}
   */
  commitDraft() {
    if (this.draft && this.draft.trim()) {
      this.#addRawTags(this.draft);
      this.draft = '';
    }
    return [...(this.tags || [])];
  }

  #addRawTags(raw) {
    const parts = String(raw || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (parts.length === 0) return false;

    const current = Array.isArray(this.tags) ? [...this.tags] : [];
    const seen = new Set(current.map((t) => t.toLowerCase()));
    let changed = false;

    for (const part of parts) {
      const key = part.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        current.push(part);
        changed = true;
      }
    }

    if (changed) {
      this.tags = current;
      this.#emitChange();
    }
    return changed;
  }

  #removeTag(e, tagToRemove) {
    e.preventDefault();
    e.stopPropagation();
    const target = String(tagToRemove || '').toLowerCase();
    this.tags = (this.tags || []).filter((t) => t.toLowerCase() !== target);
    this.#emitChange();
    this.focus();
  }

  #emitChange() {
    this.dispatchEvent(
      new CustomEvent('tags-change', {
        bubbles: true,
        composed: true,
        detail: { tags: [...(this.tags || [])] },
      }),
    );
  }

  #handleInput(e) {
    const val = e.target.value;
    if (val.includes(',')) {
      const segments = val.split(',');
      const trailing = segments.pop() ?? '';
      this.#addRawTags(segments.join(','));
      this.draft = trailing;
      e.target.value = trailing;
    } else {
      this.draft = val;
    }
  }

  #handleKeyDown(e) {
    if (e.key === 'Enter' || e.key === ',') {
      if (this.draft.trim()) {
        e.preventDefault();
        e.stopPropagation();
        this.commitDraft();
      } else if (e.key === ',') {
        e.preventDefault();
      }
    } else if (e.key === 'Backspace' && !this.draft && (this.tags || []).length > 0) {
      e.preventDefault();
      this.tags = this.tags.slice(0, -1);
      this.#emitChange();
    }
  }

  #handleBlur() {
    this.commitDraft();
  }

  #handleBoxClick(e) {
    if (!e.target.closest('.tag-pill-remove')) {
      this.focus();
    }
  }

  render() {
    const tagList = Array.isArray(this.tags) ? this.tags : [];
    return html`
      <div class="tag-input-box" @click=${this.#handleBoxClick}>
        ${tagList.map(
          (tag) => html`
            <span class="tag-pill" data-tag=${tag}>
              <span class="tag-pill-text">${tag}</span>
              <button
                type="button"
                class="tag-pill-remove"
                aria-label="Remove tag ${tag}"
                @click=${(e) => this.#removeTag(e, tag)}
              >
                ×
              </button>
            </span>
          `,
        )}
        <input
          type="text"
          class="tag-text-input"
          .value=${this.draft}
          placeholder=${tagList.length === 0 ? this.placeholder : ''}
          @input=${this.#handleInput}
          @keydown=${this.#handleKeyDown}
          @blur=${this.#handleBlur}
        />
      </div>
    `;
  }
}

if (!customElements.get('copio-tag-input')) {
  customElements.define('copio-tag-input', CopioTagInput);
}
