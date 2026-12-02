// @ts-nocheck
import { LitElement, html } from '../../lib/lit-core.min.js';
import { randomId } from '../../utils/utils.js';

export class CopioHandoffDialog extends LitElement {
  #emittedPageIds = new Set();

  static properties = {
    docId: { type: String },
    docName: { type: String },
    transport: { type: String },
    receivedCount: { type: Number, state: true },
  };

  createRenderRoot() {
    return this;
  }

  constructor() {
    super();
    this.docId = '';
    this.docName = '';
    this.transport = 'peer';
    this.receivedCount = 0;
  }

  #blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
      reader.readAsDataURL(blob);
    });
  }

  async #resolvePersistentSrc(src, fallbackBlob = null) {
    if (typeof src === 'string' && src.startsWith('data:')) {
      return src;
    }
    if (src instanceof Blob) {
      return this.#blobToDataUrl(src);
    }
    if (typeof src === 'string' && src.startsWith('blob:')) {
      try {
        const res = await fetch(src);
        const blob = await res.blob();
        return await this.#blobToDataUrl(blob);
      } catch (err) {
        if (fallbackBlob instanceof Blob) {
          return this.#blobToDataUrl(fallbackBlob);
        }
        console.warn('[CopioHandoffDialog] Failed to convert blob URL to data URL:', err);
        return src;
      }
    }
    if (!src && fallbackBlob instanceof Blob) {
      return this.#blobToDataUrl(fallbackBlob);
    }
    return src || '';
  }

  async #normalizePage(rawPage, fallbackIndex = 0) {
    const src = await this.#resolvePersistentSrc(rawPage?.src, rawPage?.blob);
    const originalSrc =
      rawPage?.originalSrc && rawPage.originalSrc !== rawPage.src
        ? await this.#resolvePersistentSrc(rawPage.originalSrc, rawPage.originalBlob || rawPage.blob)
        : src;
    return {
      id: rawPage?.id || randomId(),
      src,
      originalSrc: originalSrc || src,
      edits: rawPage?.edits || { crop: null, rotation: 0, filter: 'none' },
      exif: rawPage?.exif || null,
      type: 'image',
      name: rawPage?.label || rawPage?.name || `Phone Scan ${fallbackIndex + 1}`,
      content: null,
    };
  }

  #handlePageAdded = async (e) => {
    const rawPage = e.detail?.page;
    if (!rawPage) return;

    const normalized = await this.#normalizePage(rawPage, this.receivedCount);
    if (this.#emittedPageIds.has(normalized.id)) return;

    this.#emittedPageIds.add(normalized.id);
    this.receivedCount += 1;

    this.dispatchEvent(
      new CustomEvent('handoff:page-added', {
        bubbles: true,
        composed: false,
        detail: {
          docId: this.docId || null,
          page: normalized,
        },
      }),
    );
  };

  #handleScanComplete = async (e) => {
    const rawPages = e.detail?.pages || [];
    const newPages = [];

    for (const rawPage of rawPages) {
      const normalized = await this.#normalizePage(rawPage, this.receivedCount + newPages.length);
      if (!this.#emittedPageIds.has(normalized.id)) {
        this.#emittedPageIds.add(normalized.id);
        newPages.push(normalized);
      }
    }

    if (newPages.length > 0) {
      this.receivedCount += newPages.length;
    }

    this.dispatchEvent(
      new CustomEvent('handoff:complete', {
        bubbles: true,
        composed: false,
        detail: {
          docId: this.docId || null,
          pages: newPages,
          totalReceived: this.receivedCount,
        },
      }),
    );
  };

  #handleCloseClick = () => {
    const dialog = this.querySelector('sl-dialog');
    if (dialog && typeof dialog.hide === 'function') {
      dialog.hide();
    } else {
      this.#emitClose();
    }
  };

  #handleAfterHide = (e) => {
    if (e.target !== e.currentTarget) return;
    this.#emitClose();
  };

  #emitClose = () => {
    this.dispatchEvent(new CustomEvent('dialog:close', { bubbles: true, composed: false }));
  };

  render() {
    const targetLabel = this.docName
      ? `Adding pages to "${this.docName}"`
      : this.docId
        ? 'Adding pages to open document'
        : 'Scanned pages will be saved as a new document';

    return html`
      <sl-dialog
        label="Scan with Phone"
        class="dialog-handoff"
        style="--width: min(96%, 540px)"
        open
        @sl-after-hide=${this.#handleAfterHide}
      >
        <p class="handoff-target-hint" style="margin: 0 0 0.75rem; font-size: 0.9rem; color: #64748b;">
          ${targetLabel}
        </p>

        <copio-handoff
          class="dialog-copio-handoff"
          mode="batch"
          aspect="a4"
          theme="dark"
          transport=${this.transport || 'peer'}
          doc-id=${this.docId || ''}
          @copio:page-added=${this.#handlePageAdded}
          @copio:scan-complete=${this.#handleScanComplete}
        ></copio-handoff>

        <div
          slot="footer"
          style="display: flex; align-items: center; justify-content: space-between; width: 100%; gap: 0.75rem;"
        >
          <span class="handoff-received-status" style="font-size: 0.85rem; color: #64748b;">
            ${this.receivedCount > 0
              ? `${this.receivedCount} page${this.receivedCount !== 1 ? 's' : ''} added`
              : 'Scan QR code with your phone'}
          </span>
          <sl-button
            class="handoff-close-btn"
            variant=${this.receivedCount > 0 ? 'primary' : 'default'}
            @click=${this.#handleCloseClick}
          >
            ${this.receivedCount > 0 ? 'Done' : 'Close'}
          </sl-button>
        </div>
      </sl-dialog>
    `;
  }
}

if (!customElements.get('copio-handoff-dialog')) {
  customElements.define('copio-handoff-dialog', CopioHandoffDialog);
}
