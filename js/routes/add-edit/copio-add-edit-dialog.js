// @ts-nocheck
import { LitElement, html } from '../../lib/lit-core.min.js';
import { randomId } from '../../utils/utils.js';
import { notify } from '../../services/notify.js';
import '../../components/copio-tag-input.js';

export class CopioAddEditDialog extends LitElement {
  #scannerInitialized = false;
  #scannerDraftPages = [];
  #pendingApplyPromise = null;

  createRenderRoot() {
    return this;
  }

  firstUpdated() {
    this.#initScanner();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.#clearValidation();
  }

  #initScanner = () => {
    if (this.#scannerInitialized) return;
    const scanner = this.querySelector('copio-scanner');
    if (!scanner) return;

    scanner.addEventListener('copio:scan-complete', (e) => {
      const detail = e.detail || {};
      const scannedPages = detail.pages || (detail.page ? [detail.page] : this.#scannerDraftPages);
      this.#applyScannedPages(scannedPages);
    });

    scanner.addEventListener('copio:pages-changed', (e) => {
      const pages = e.detail?.pages;
      if (Array.isArray(pages)) {
        this.#scannerDraftPages = pages;
      }
    });

    this.#scannerInitialized = true;
  };

  #blobToDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
      reader.readAsDataURL(blob);
    });

  #resolvePersistentSrc = async (src, fallbackBlob = null) => {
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
        console.warn('[CopioAddEditDialog] Failed to convert blob URL to data URL:', err);
        return src;
      }
    }
    if (!src && fallbackBlob instanceof Blob) {
      return this.#blobToDataUrl(fallbackBlob);
    }
    return src || '';
  };

  #needsAsyncConversion = (pages) =>
    (pages || []).some(
      (p) =>
        (typeof p?.src === 'string' && p.src.startsWith('blob:')) ||
        p?.src instanceof Blob ||
        (typeof p?.originalSrc === 'string' && p.originalSrc.startsWith('blob:')) ||
        p?.originalSrc instanceof Blob ||
        (!p?.src && p?.blob instanceof Blob),
    );

  #applyScannedPages = (scannedPages, { silent = false } = {}) => {
    const list = scannedPages || [];
    if (this.#needsAsyncConversion(list)) {
      const promise = (async () => {
        const resolved = await Promise.all(
          list.map(async (p) => {
            const src = await this.#resolvePersistentSrc(p.src, p.blob);
            const originalSrc =
              p.originalSrc && p.originalSrc !== p.src
                ? await this.#resolvePersistentSrc(p.originalSrc, p.originalBlob || p.blob)
                : src;
            return { ...p, src, originalSrc };
          }),
        );
        this.#commitScannedPages(resolved, { silent });
      })();
      this.#pendingApplyPromise = promise;
      promise.finally(() => {
        if (this.#pendingApplyPromise === promise) {
          this.#pendingApplyPromise = null;
        }
      });
      return promise;
    }
    this.#commitScannedPages(list, { silent });
    return Promise.resolve();
  };

  #commitScannedPages = (scannedPages, { silent = false } = {}) => {
    const copioImages = this.querySelector('copio-images');
    const scannerHost = this.querySelector('.modal-scanner-host');
    const toggleBtn = this.querySelector('.btn-toggle-scanner');
    const inputName = this.querySelector('.dialog-add-edit-input-name');

    const existing = copioImages?.images || [];
    const existingIds = new Set(existing.map((p) => p.id));
    const newItems = [];

    for (let idx = 0; idx < scannedPages.length; idx++) {
      const p = scannedPages[idx];
      if (!existingIds.has(p.id)) {
        newItems.push({
          id: p.id || randomId(),
          src: p.src,
          originalSrc: p.originalSrc || p.src,
          edits: p.edits || { crop: null, rotation: 0, filter: 'none' },
          exif: p.exif || null,
          type: p.type || 'image',
          name: p.label || p.name || `Page ${existing.length + newItems.length + 1}`,
          content: p.content ?? null,
        });
      }
    }

    if (copioImages) {
      copioImages.images = [...existing, ...newItems];
      copioImages.style.display = 'block';
    }

    // Hide scanner once scan is complete, and show copio-images
    if (scannerHost) {
      scannerHost.style.display = 'none';
    }
    if (toggleBtn) {
      toggleBtn.style.display = 'inline-flex';
    }

    if (inputName && !inputName.value.trim()) {
      const dateStr = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      inputName.value = `Scan ${dateStr}`;
      this.#clearValidation();
    }

    if (!silent) {
      notify.success(`✓ Scan complete (${(copioImages?.images || []).length} page${(copioImages?.images || []).length !== 1 ? 's' : ''})`);
    }
  };

  #handleScanWithPhoneClick = () => {
    const inputId = this.querySelector('.dialog-add-edit-input-id');
    const inputName = this.querySelector('.dialog-add-edit-input-name');
    this.dispatchEvent(
      new CustomEvent('dialog:scan-with-phone', {
        bubbles: true,
        composed: false,
        detail: {
          docId: inputId?.value || null,
          docName: inputName?.value?.trim() || '',
        },
      }),
    );
  };

  #handleReuseLibraryClick = () => {
    const copioImages = this.querySelector('copio-images');
    const existingIds = (copioImages?.images || []).map((p) => p?.id).filter(Boolean);
    this.dispatchEvent(
      new CustomEvent('dialog:open-library-picker', {
        bubbles: true,
        composed: false,
        detail: { excludePageIds: existingIds },
      }),
    );
  };

  async appendExternalPages(pages, { silent = false } = {}) {
    if (!Array.isArray(pages) || pages.length === 0) return;
    await this.#applyScannedPages(pages, { silent });
  }

  #showScanner = () => {
    const scannerHost = this.querySelector('.modal-scanner-host');
    const copioImages = this.querySelector('copio-images');
    const toggleBtn = this.querySelector('.btn-toggle-scanner');
    const scanner = this.querySelector('copio-scanner');

    if (scannerHost) scannerHost.style.display = 'block';
    if (copioImages) copioImages.style.display = 'none';
    if (toggleBtn) toggleBtn.style.display = 'none';
    if (scanner) {
      scanner.stage = 'viewfinder';
      if (typeof scanner.clear === 'function') {
        scanner.clear().catch(() => {});
      }
    }
    this.#scannerDraftPages = [];
  };

  #clearValidation = () => {
    const inputName = this.querySelector('.dialog-add-edit-input-name');
    const nameError = this.querySelector('.dialog-name-error');
    if (nameError) nameError.style.display = 'none';
    if (inputName) {
      inputName.classList.remove('input-invalid');
      inputName.style.removeProperty('--sl-input-border-color');
      inputName.style.removeProperty('--sl-input-border-color-focus');
      if (typeof inputName.setCustomValidity === 'function') {
        try {
          inputName.setCustomValidity('');
        } catch {}
      }
    }
  };

  #handleNameInput = (e) => {
    if (e.target?.value?.trim()) {
      this.#clearValidation();
    }
  };

  #handleHide = (event) => {
    if (event.target !== event.currentTarget) return;
    
    this.#clearValidation();
    const inputId = this.querySelector('.dialog-add-edit-input-id');
    const inputName = this.querySelector('.dialog-add-edit-input-name');
    const inputTags = this.querySelector('.dialog-add-edit-input-tags');
    const copioImages = this.querySelector('copio-images');
    const scannerHost = this.querySelector('.modal-scanner-host');
    const toggleBtn = this.querySelector('.btn-toggle-scanner');
    const scanner = this.querySelector('copio-scanner');

    if (inputId) inputId.value = '';
    if (inputName) inputName.value = '';
    if (inputTags) {
      inputTags.tags = [];
      inputTags.draft = '';
    }
    if (copioImages) {
      copioImages.images = [];
      copioImages.sharedCounts = {};
      copioImages.style.display = 'none';
    }
    if (scannerHost) scannerHost.style.display = 'block';
    if (toggleBtn) toggleBtn.style.display = 'none';

    this.#scannerDraftPages = [];
    if (scanner && typeof scanner.clear === 'function') {
      scanner.clear().catch(() => {});
    }
    
    this.dispatchEvent(new CustomEvent('dialog:close', { bubbles: true, composed: false }));
  };

  #handleKeydown = (e) => {
    if (e.key !== 'Enter') return;
    // Don't intercept Enter when a nested dialog/modal is open (note editor, cropper, etc.)
    if (this.querySelector('sl-dialog[open]')) return;
    if (e.target?.classList?.contains('dialog-add-edit-input-name')) {
      e.preventDefault();
      this.#handleSave();
      return;
    }
    // Don't intercept Enter from text inputs, textareas, or tag input
    const tag = e.target?.tagName;
    if (
      tag === 'TEXTAREA' ||
      tag === 'SL-TEXTAREA' ||
      tag === 'INPUT' ||
      tag === 'SL-INPUT' ||
      tag === 'COPIO-TAG-INPUT'
    ) {
      return;
    }
    if (e.target?.tagName === 'SL-BUTTON' || e.target?.tagName === 'BUTTON') return;
    e.preventDefault();
    this.#handleSave();
  };

  async open() {
    await this.updateComplete;
    this.#initScanner();
    this.#clearValidation();
    const dialog = this.querySelector('.dialog-add-edit');
    if (!dialog) return;

    // Show scanner beneath title, hide copio-images
    const scannerHost = this.querySelector('.modal-scanner-host');
    const copioImages = this.querySelector('copio-images');
    const toggleBtn = this.querySelector('.btn-toggle-scanner');
    const scanner = this.querySelector('copio-scanner');

    if (scannerHost) scannerHost.style.display = 'block';
    if (copioImages) {
      copioImages.images = [];
      copioImages.style.display = 'none';
    }
    if (toggleBtn) toggleBtn.style.display = 'none';

    this.#scannerDraftPages = [];
    if (scanner) {
      scanner.stage = 'viewfinder';
      if (typeof scanner.clear === 'function') {
        scanner.clear().catch(() => {});
      }
    }

    await dialog.show();
    this.querySelector('.dialog-add-edit-input-name')?.focus();
  }

  async openEdit(id, name, pages, tags = [], sharedCounts = {}) {
    await this.updateComplete;
    this.#initScanner();
    this.#clearValidation();
    const dialog = this.querySelector('.dialog-add-edit');
    if (!dialog) return;

    const inputId = this.querySelector('.dialog-add-edit-input-id');
    const inputName = this.querySelector('.dialog-add-edit-input-name');
    const inputTags = this.querySelector('.dialog-add-edit-input-tags');
    const copioImages = this.querySelector('copio-images');
    const scannerHost = this.querySelector('.modal-scanner-host');
    const toggleBtn = this.querySelector('.btn-toggle-scanner');
    const scanner = this.querySelector('copio-scanner');

    inputId.value = id;
    inputName.value = name;
    if (inputTags) {
      inputTags.tags = Array.isArray(tags) ? [...tags] : [];
      inputTags.draft = '';
    }

    // For editing an existing doc: show copio-images preview thumbnails, hide scanner by default
    if (scannerHost) scannerHost.style.display = 'none';
    if (toggleBtn) toggleBtn.style.display = 'inline-flex';
    if (scanner && typeof scanner.clear === 'function') {
      scanner.clear().catch(() => {});
    }
    this.#scannerDraftPages = [];

    await customElements.whenDefined('copio-images');
    if (copioImages) {
      copioImages.sharedCounts = sharedCounts || {};
      copioImages.images = pages.map(({ id, src, originalSrc, edits, exif, type, name, content }) => ({
        id,
        src,
        originalSrc: originalSrc || src,
        edits: edits || { crop: null, rotation: 0, filter: 'none' },
        exif,
        type,
        name,
        content,
      }));
      copioImages.style.display = 'block';
    }

    if (!dialog.open) {
      await dialog.show();
      inputName.focus();
    }
  }

  #handleSave = async () => {
    if (this.#pendingApplyPromise) {
      await this.#pendingApplyPromise;
    }

    const inputId = this.querySelector('.dialog-add-edit-input-id');
    const inputName = this.querySelector('.dialog-add-edit-input-name');
    const nameError = this.querySelector('.dialog-name-error');
    const copioImages = this.querySelector('copio-images');
    const scannerHost = this.querySelector('.modal-scanner-host');

    // If scanner was active and has draft pages not yet completed, apply them now
    if (this.#scannerDraftPages.length > 0 && scannerHost && scannerHost.style.display !== 'none') {
      await this.#applyScannedPages(this.#scannerDraftPages, { silent: true });
    }

    const name = inputName?.value?.trim();
    if (!name) {
      if (nameError) {
        nameError.style.display = 'block';
      }
      if (inputName) {
        inputName.classList.add('input-invalid');
        inputName.style.setProperty('--sl-input-border-color', '#ef4444');
        inputName.style.setProperty('--sl-input-border-color-focus', '#ef4444');
        if (typeof inputName.setCustomValidity === 'function') {
          inputName.setCustomValidity('Please enter a document name');
          inputName.reportValidity?.();
        }
        inputName.focus();
      }
      return;
    }

    let pages = copioImages?.images || [];
    // Fallback: If user didn't click "Complete Scan" but scanner has pages, use them
    if (pages.length === 0 && this.#scannerDraftPages.length > 0) {
      pages = this.#scannerDraftPages.map((p, idx) => ({
        id: p.id || randomId(),
        src: p.src,
        originalSrc: p.originalSrc || p.src,
        blob: p.blob,
        originalBlob: p.originalBlob,
        edits: p.edits || { crop: null, rotation: 0, filter: 'none' },
        exif: p.exif || null,
        type: 'image',
        name: p.label || `Page ${idx + 1}`,
        content: null,
      }));
    }

    if (this.#needsAsyncConversion(pages)) {
      pages = await Promise.all(
        pages.map(async (p) => {
          const src = await this.#resolvePersistentSrc(p.src, p.blob);
          const originalSrc =
            p.originalSrc && p.originalSrc !== p.src
              ? await this.#resolvePersistentSrc(p.originalSrc, p.originalBlob || p.blob)
              : src;
          return { ...p, src, originalSrc };
        }),
      );
    }

    const formattedPages = pages.map(({ id, src, originalSrc, edits, exif, type, name, content }) => ({
      id,
      src,
      originalSrc: originalSrc || src,
      edits: edits || { crop: null, rotation: 0, filter: 'none' },
      exif,
      type: type || 'image',
      name,
      content,
    }));

    const id = inputId?.value || randomId();
    const inputTags = this.querySelector('.dialog-add-edit-input-tags');
    const tags =
      typeof inputTags?.commitDraft === 'function'
        ? inputTags.commitDraft()
        : Array.isArray(inputTags?.tags)
          ? [...inputTags.tags]
          : [];

    this.dispatchEvent(new CustomEvent('dialog:save', {
      bubbles: true,
      composed: false,
      detail: { id, name, pages: formattedPages, tags }
    }));

    this.querySelector('.dialog-add-edit')?.hide();
  };

  render() {
    return html`
      <sl-dialog
        label="Add / Edit Document"
        class="dialog-add-edit"
        style="--width: min(96%, 720px)"
        @sl-after-hide=${this.#handleHide}
        @keydown=${this.#handleKeydown}
      >
        <div style="min-height: min(65cqh, 420px); min-height: 350px;">
          <sl-input
            disabled
            class="dialog-add-edit-input-id"
            placeholder="id"
            style="display: none"
          ></sl-input>
          <div
            class="dialog-name-row"
            style="display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap;"
          >
            <div class="dialog-name-field" style="flex: 1 1 240px; max-width: 340px;">
              <sl-input
                class="dialog-add-edit-input-name"
                placeholder="Enter name of document or image"
                @sl-input=${this.#handleNameInput}
              ></sl-input>
              <div
                class="dialog-name-error"
                style="color: #ef4444; font-size: 0.8rem; margin-top: 4px; display: none;"
              >
                Please enter a document name
              </div>
            </div>
            <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
              <sl-button
                size="small"
                variant="default"
                class="btn-reuse-library"
                @click=${this.#handleReuseLibraryClick}
              >
                <sl-icon slot="prefix" name="images"></sl-icon>
                Reuse from Library
              </sl-button>
              <sl-button
                size="small"
                variant="default"
                class="btn-scan-with-phone"
                @click=${this.#handleScanWithPhoneClick}
              >
                <sl-icon slot="prefix" name="phone"></sl-icon>
                Scan with Phone
              </sl-button>
            </div>
          </div>

          <div style="margin-top: 0.5rem; margin-bottom: 0.5rem;">
            <copio-tag-input
              class="dialog-add-edit-input-tags"
              placeholder="Add tags (press Enter or comma)..."
            ></copio-tag-input>
          </div>

          <!-- Scanner beneath title -->
          <div class="copio-scanner-host modal-scanner-host">
            <copio-scanner
              class="dialog-copio-scanner"
              mode="batch"
              aspect="a4"
              features="crop rotate filter ocr export"
              handoff="false"
            ></copio-scanner>
          </div>

          <!-- Preview thumbnails shown after Complete Scan or when editing existing doc -->
          <div style="margin-top: 1rem;">
            <sl-button
              size="small"
              variant="default"
              class="btn-toggle-scanner"
              style="display: none; margin-bottom: 0.75rem;"
              @click=${this.#showScanner}
            >
              <sl-icon slot="prefix" name="camera"></sl-icon>
              Scan More Pages
            </sl-button>

            <copio-images
              style="display: none;"
            ></copio-images>
          </div>

          <br />

          <sl-button
            class="dialog-add-edit-savebtn"
            style="width: 100%; margin-top: auto;"
            slot="footer"
            variant="primary"
            @click=${this.#handleSave}
            >Save</sl-button
          >
        </div>
      </sl-dialog>
    `;
  }
}

if (!customElements.get('copio-add-edit-dialog')) {
  customElements.define('copio-add-edit-dialog', CopioAddEditDialog);
}
