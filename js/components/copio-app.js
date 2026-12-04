// @ts-nocheck
import { LitElement, html } from '../lib/lit-core.min.js';
import { router } from '../core/router.js';
import { randomId, normalizeEdits } from '../utils/utils.js';
import { docRepository } from '../services/doc-repository.js';
import { exportDocumentAsPdf, exportDocumentAsImages, exportDocumentAsMarkdown } from '../services/export-utils.js';
import { SyncManager } from '../services/sync-service.js';
import { notify } from '../services/notify.js';
import { terminateOcrWorker } from '../services/ocr-service.js';

export class CopioApp extends LitElement {
  #syncManager = null;
  #unsubscribeRouter = null;
  #repoUnsubscribe = null;
  #handoffSessionDocId = null;
  #handoffSaveChain = Promise.resolve();
  #handleWindowHashChange = () => this.#syncMobileHandoffMode();

  static properties = {
    docsData: { type: Object, state: true },
    showCarousel: { type: Boolean, state: true },
    syncState: { type: Object, state: true },
    handoffTarget: { type: Object, state: true },
    mobileHandoffHash: { type: String, state: true },
    selectedTag: { type: String, state: true },
    addToCollectionPage: { type: Object, state: true },
  };

  createRenderRoot() {
    return this; // Use Light DOM (not Shadow DOM) for Shoelace compatibility
  }

  constructor() {
    super();

    // Initialize reactive state
    this.docsData = {};
    this.showCarousel = false;
    this.syncState = null;
    this.handoffTarget = null;
    this.mobileHandoffHash = '';
    this.selectedTag = '';
    this.addToCollectionPage = null;
    this.hideLoaderTimer = null;

    // Document repository
    this.docRepo = docRepository;

    // Bridge repository reactivity to Lit
    this.#repoUnsubscribe = this.docRepo.subscribe(() => {
      this.#refreshDocs();
      const currentPath = router.getHashPath();
      if (currentPath.startsWith('/doc/')) {
        router.handleRoute();
      }
    });

    // Initialize PeerJS sync service
    this.#syncManager = new SyncManager(this.docRepo, (state) => {
      this.syncState = state;
    });
  }

  get store() {
    return this.docRepo.store;
  }

  get persister() {
    return this.docRepo.adapter?.persister;
  }

  #refreshDocs() {
    if (typeof this.docRepo.listDocsSync === 'function') {
      const docs = this.docRepo.listDocsSync();
      this.docsData = Object.fromEntries(docs.map((d) => [d.id, d]));
    } else {
      this.docRepo.listDocs().then((docs) => {
        this.docsData = Object.fromEntries(docs.map((d) => [d.id, d]));
      });
    }
  }

  // Runs after first render - replaces connectedCallback
  async firstUpdated() {
    this.hideLoader();

    // Scope notifications to this container if hosted in a constrained container
    if (this.closest('.copio-scanner-host') || (this.parentElement && this.parentElement !== document.body)) {
      notify.setContainer(this);
    }

    this.#unsubscribeRouter = router.onRouteChange((route) => {
      this.#handleRouteChange(route);
    });

    // Load persisted data via repository
    try {
      await this.docRepo.init();
      await this.#refreshDocs();
    } catch (err) {
      console.error('[CopioApp] Failed to initialize document repository:', err);
    }

    window.addEventListener('hashchange', this.#handleWindowHashChange);
    this.#syncMobileHandoffMode();

    const peerId = new URLSearchParams(window.location.search).get('peer');
    if (peerId) {
      history.replaceState({}, '', window.location.pathname);
      router.navigate(`/sync/${peerId}`);
    } else if (!this.mobileHandoffHash) {
      router.handleRoute();
    }
  }

  // Cleanup
  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.hideLoaderTimer);
    window.removeEventListener('hashchange', this.#handleWindowHashChange);
    this.#unsubscribeRouter?.();
    if (this.#repoUnsubscribe) {
      this.#repoUnsubscribe();
      this.#repoUnsubscribe = null;
    }
    this.#syncManager?.close();
    terminateOcrWorker();
  }

  #syncMobileHandoffMode() {
    const hash = window.location.hash || '';
    if (/(?:copio-)?handoff=/.test(hash)) {
      this.mobileHandoffHash = hash;
    } else if (this.mobileHandoffHash) {
      this.mobileHandoffHash = '';
    }
  }

  closeMobileHandoff = () => {
    this.mobileHandoffHash = '';
    router.navigate('/');
  };

  hideLoader() {
    this.hideLoaderTimer = setTimeout(() => {
      const loader = this.querySelector('copio-loader');
      if (loader) {
        loader.style.display = 'none';
      }
      this.hideLoaderTimer = null;
    }, 800);
  }

  async #handleRouteChange({ name, params }) {
    if (name !== 'doc-view') {
      this.showCarousel = false;
    }

    switch (name) {
      case 'home':
        break;
      case 'scan':
        await this.#openAddDialog({ openScanner: true });
        break;
      case 'add':
        await this.#openAddDialog();
        break;
      case 'doc-view':
        this.#loadCarouselDoc(params.id);
        break;
      case 'doc-edit':
        await this.#loadEditDoc(params.id);
        break;
      case 'sync-host':
        await this.#startSyncHost();
        break;
      case 'sync-join':
        await this.#startSyncJoiner(params.peer);
        break;
    }
  }

  async #openAddDialog(options = {}) {
    const dialog = this.querySelector('copio-add-edit-dialog');
    if (dialog) await dialog.open(options);
  }

  handleAddNew() {
    this.#requestPersistentStorage();
    router.navigate('/add');
  }

  handleScan() {
    this.#requestPersistentStorage();
    router.navigate('/add');
  }

  async #requestPersistentStorage() {
    if (navigator.storage && navigator.storage.persist) {
      try {
        const isPersisted = await navigator.storage.persist();
        console.log(`[Storage] Persist granted: ${isPersisted}`);
      } catch (err) {
        console.warn(`[Storage] Persist request failed:`, err);
      }
    }
  }

  async handleAddEditSave(e) {
    const { id, name, pages, tags } = e.detail;
    try {
      await this.docRepo.saveDoc(id, { name, pages, tags });
      this.#refreshDocs();
      notify.success(`Saved "${name || 'document'}"`);
    } catch (err) {
      console.error('Failed to save document:', err);
      notify.error('Failed to save document');
    }
    router.navigate('/');
  }

  handleAddEditHide() {
    if (router.getHashPath() !== '/') {
      router.navigate('/');
    }
  }

  async #loadEditDoc(id) {
    const doc = this.docRepo.getDocSync(id) || await this.docRepo.getDoc(id);
    if (!doc) return;
    const sharedCounts = {};
    for (const p of doc.pages || []) {
      if (p?.id) {
        sharedCounts[p.id] = this.docRepo.getPageRefCount(p.id);
      }
    }
    const dialog = this.querySelector('copio-add-edit-dialog');
    if (dialog) await dialog.openEdit(id, doc.name, doc.pages, doc.tags || [], sharedCounts);
  }

  async #startSyncHost() {
    await this.updateComplete;
    this.#syncManager.startHost();
  }

  async #startSyncJoiner(peer) {
    await this.updateComplete;
    this.#syncManager.startJoiner(peer);
  }

  handleRowEdit(e) {
    const id = e.detail?.id;
    if (id) router.navigate(`/doc/${id}/edit`);
  }

  #loadCarouselDoc(id) {
    const doc = this.docRepo.getDocSync(id);
    if (!doc) return;

    const carousel = this.querySelector('copio-carousel');
    if (carousel) {
      carousel.docId = id;
      carousel.docName = doc.name || 'document';
      carousel.images = doc.pages || [];
      this.showCarousel = true;
    }
  }

  handleRowView(e) {
    const id = e.detail?.id;
    if (id) router.navigate(`/doc/${id}`);
  }

  async handleRowRename(e) {
    const { id, name } = e.detail || {};
    if (!id || !name) return;
    try {
      await this.docRepo.renameDoc(id, name);
      notify.success(`Renamed document to "${name}"`);
    } catch (err) {
      console.error('Failed to rename document:', err);
      notify.error('Failed to rename document');
    }
  }

  async handleRowTagsChange(e) {
    const { id, tags } = e.detail || {};
    if (!id) return;
    try {
      await this.docRepo.setDocTags(id, tags || []);
      this.#refreshDocs();
      notify.success('Updated tags');
    } catch (err) {
      console.error('Failed to update tags:', err);
      notify.error('Failed to update tags');
    }
  }

  handleFilterTag = (e) => {
    const tag = e.detail?.tag || '';
    this.selectedTag = this.selectedTag.toLowerCase() === tag.toLowerCase() ? '' : tag;
  };

  handleOpenLibraryPicker = (e) => {
    const dialog = this.querySelector('copio-add-edit-dialog');
    const copioImages = dialog?.querySelector('copio-images');
    const excludePageIds =
      e.detail?.excludePageIds ||
      (copioImages?.images || []).map((p) => p?.id).filter(Boolean);
    const picker = this.querySelector('copio-library-picker-dialog');
    if (picker) {
      picker.open({
        items: this.docRepo.listLibraryPages(),
        excludePageIds,
      });
    }
  };

  handleLibrarySelectPages = async (e) => {
    const pages = e.detail?.pages || [];
    if (pages.length === 0) return;
    const dialog = this.querySelector('copio-add-edit-dialog');
    if (dialog && typeof dialog.appendExternalPages === 'function') {
      await dialog.appendExternalPages(pages, { silent: true });
      const copioImages = dialog.querySelector('copio-images');
      if (copioImages) {
        const nextCounts = { ...copioImages.sharedCounts };
        for (const p of pages) {
          if (p?.id) {
            nextCounts[p.id] = Math.max(2, this.docRepo.getPageRefCount(p.id) + 1);
          }
        }
        copioImages.sharedCounts = nextCounts;
      }
      notify.success(`Linked ${pages.length} page${pages.length !== 1 ? 's' : ''} from library`);
    }
  };

  handleAddToCollectionRequest = async (e) => {
    const page = e.detail?.page;
    if (!page?.id) return;
    // Ensure page is persisted in shared pool before linking into another collection
    if (typeof this.docRepo.adapter?.saveSharedPage === 'function') {
      await this.docRepo.adapter.saveSharedPage(page.id, page);
    }
    this.addToCollectionPage = page;
    await this.updateComplete;
    const dialog = this.querySelector('.add-to-collection-dialog');
    if (dialog && typeof dialog.show === 'function') {
      await dialog.show();
    }
  };

  handleLinkPageToCollection = async (targetDocId) => {
    const page = this.addToCollectionPage;
    if (!page?.id || !targetDocId) return;
    try {
      const { added } = await this.docRepo.addExistingPageToDoc(targetDocId, page.id);
      const targetDoc = this.docRepo.getDocSync(targetDocId);
      const targetName = targetDoc?.name || 'collection';
      this.#refreshDocs();

      // Update shared badge count in open editor if present
      const copioImages = this.querySelector('copio-add-edit-dialog copio-images');
      if (copioImages) {
        copioImages.sharedCounts = {
          ...copioImages.sharedCounts,
          [page.id]: this.docRepo.getPageRefCount(page.id),
        };
      }

      if (added) {
        notify.success(`Linked page to "${targetName}"`);
      } else {
        notify.info(`Page is already in "${targetName}"`);
      }
    } catch (err) {
      console.error('Failed to link page to collection:', err);
      notify.error('Failed to link page to collection');
    }
    const dialog = this.querySelector('.add-to-collection-dialog');
    if (dialog && typeof dialog.hide === 'function') {
      dialog.hide();
    }
    this.addToCollectionPage = null;
  };

  async handleRowDelete(e) {
    const id = e.detail?.id;
    if (!id) return;
    const doc = this.docRepo.getDocSync(id);
    const docName = doc?.name || 'document';
    await this.docRepo.deleteDoc(id);
    notify.undo(
      `Deleted "${docName}"`,
      async () => {
        await this.docRepo.undoDeleteDoc(id);
        notify.success(`Restored "${docName}"`);
      },
      { duration: 5000 },
    );
    if (router.getHashPath().startsWith(`/doc/${id}`)) {
      router.navigate('/');
    }
  }

  async handleRowDownload(e) {
    const id = e.detail?.id;
    if (!id) return;
    const doc = await this.docRepo.getDoc(id);
    if (!doc) return;
    await exportDocumentAsPdf(doc.name, doc.pages);
  }

  async handleRowDownloadImages(e) {
    const id = e.detail?.id;
    if (!id) return;
    const doc = await this.docRepo.getDoc(id);
    if (!doc) return;
    await exportDocumentAsImages(doc.name, doc.pages);
  }

  async handleRowDownloadMarkdown(e) {
    const id = e.detail?.id;
    if (!id) return;
    const doc = await this.docRepo.getDoc(id);
    if (!doc) return;
    exportDocumentAsMarkdown(doc.name, doc.pages);
  }

  async handleCarouselDownloadPdf(e) {
    const { docName, pages } = e.detail || {};
    await exportDocumentAsPdf(docName, pages);
  }

  async handleCarouselDownloadImages(e) {
    const { docName, pages } = e.detail || {};
    await exportDocumentAsImages(docName, pages);
  }

  async handleCarouselDownloadMarkdown(e) {
    const { docName, pages } = e.detail || {};
    exportDocumentAsMarkdown(docName, pages);
  }

  async handleExportPacketRequest(e) {
    const detail = e.detail || {};
    const docId = detail.docId || detail.id;
    let doc = null;
    if (docId) {
      doc = this.docRepo.getDocSync(docId) || (await this.docRepo.getDoc(docId));
    }
    const pages = doc?.pages || detail.pages || [];
    const docName = doc?.name || detail.docName || 'Document Packet';
    const tags = doc?.tags || [];
    const packetDialog = this.querySelector('copio-packet-dialog');
    if (packetDialog && typeof packetDialog.open === 'function') {
      await packetDialog.open({ docId: docId || '', docName, pages, tags });
    }
  }

  async handleAnnotatePage(e) {
    const { docId: eventDocId, page, pageIndex = 0, source = 'carousel' } = e.detail || {};
    if (!page || page.type === 'markdown' || !page.src) return;

    let docId = eventDocId || '';
    if (!docId) {
      const currentPath = router.getHashPath();
      const match = currentPath.match(/^\/doc\/([^/]+)/);
      if (match) docId = match[1];
    }

    const annotateDialog = this.querySelector('copio-annotate-dialog');
    if (annotateDialog && typeof annotateDialog.open === 'function') {
      await annotateDialog.open({ docId, page, pageIndex, source });
    }
  }

  async handleAnnotateSave(e) {
    const { docId, pageId, source, annotations } = e.detail || {};
    if (!pageId) return;

    if (source === 'draft') {
      const copioImages = this.querySelector('copio-add-edit-dialog copio-images');
      if (copioImages && typeof copioImages.setPageAnnotations === 'function') {
        copioImages.setPageAnnotations(pageId, annotations);
        notify.success('Updated page annotations');
      }
      return;
    }

    if (!docId) return;
    try {
      const doc = this.docRepo.getDocSync(docId) || (await this.docRepo.getDoc(docId));
      const existingPage = doc?.pages?.find((p) => p?.id === pageId);
      if (!existingPage) return;

      const nextEdits = {
        ...normalizeEdits(existingPage.edits),
        annotations: annotations || [],
      };
      await this.docRepo.updatePage(docId, pageId, { edits: nextEdits });
      this.#refreshDocs();

      const refreshedDoc = this.docRepo.getDocSync(docId) || (await this.docRepo.getDoc(docId));
      if (refreshedDoc && this.showCarousel) {
        const carousel = this.querySelector('copio-carousel');
        if (carousel && carousel.docId === docId) {
          carousel.images = [...(refreshedDoc.pages || [])];
        }
      }
      notify.success('Saved page annotations');
    } catch (err) {
      console.error('Failed to save page annotations:', err);
      notify.error('Failed to save page annotations');
    }
  }

  // Document OCR Handlers
  async handleRowExtractOcr(e) {
    const id = e.detail?.id;
    if (!id) return;
    const doc = await this.docRepo.getDoc(id);
    if (!doc) return;

    const ocrDialog = this.querySelector('copio-doc-ocr-dialog');
    if (ocrDialog) {
      ocrDialog.open(id, doc.name, doc.pages);
    }
  }

  /**
   * Handle copio:ocr-page — fired by copio-images (page grid) or copio-carousel.
   * Determines the current document from the active route and opens the shared
   * OCR dialog in single-page mode via openPage().
   */
  async handleOcrPage(e) {
    const { page, pageIndex } = e.detail || {};
    if (!page) return;

    // Find the active doc from the current route
    const currentPath = router.getHashPath();
    let docId = null;

    // Carousel view route: /doc/:id
    const viewMatch = currentPath.match(/^\/doc\/([^/]+)$/);
    // Edit route: /doc/:id/edit
    const editMatch = currentPath.match(/^\/doc\/([^/]+)\/edit$/);

    if (viewMatch) docId = viewMatch[1];
    else if (editMatch) docId = editMatch[1];

    if (!docId) return;

    const doc = await this.docRepo.getDoc(docId);
    if (!doc) return;

    const ocrDialog = this.querySelector('copio-doc-ocr-dialog');
    if (ocrDialog) {
      ocrDialog.openPage(docId, doc.name, page, pageIndex);
    }
  }

  async handleOcrSaveNote(e) {
    const { docId, content, pageIndex } = e.detail || {};
    if (!docId || !content) return;

    const doc = await this.docRepo.getDoc(docId);
    if (!doc) return;

    const noteName =
      pageIndex !== null && pageIndex !== undefined
        ? `OCR — Page ${pageIndex + 1}`
        : 'OCR Full Transcript';

    const newNote = {
      id: randomId(),
      type: 'markdown',
      name: noteName,
      content,
    };

    const pages = [...(doc.pages || [])];
    if (pageIndex !== null && pageIndex !== undefined) {
      // Insert right after the source image page
      pages.splice(pageIndex + 1, 0, newNote);
    } else {
      // Full-document mode: append at the end
      pages.push(newNote);
    }

    await this.docRepo.saveDoc(docId, {
      ...doc,
      pages,
    });
  }

  handleCarouselClose() {
    router.navigate('/');
  }

  startSyncAsHost = () => {
    router.navigate('/sync');
  };

  startSyncAsJoiner = (remotePeerId) => {
    router.navigate(`/sync/${remotePeerId}`);
  };

  closeSyncDialog = () => {
    this.#syncManager.close();
    if (router.getHashPath().startsWith('/sync')) {
      router.navigate('/');
    }
  };

  openHandoffDialog({ docId = null, docName = '', mode = 'doc', transport = 'peer' } = {}) {
    this.#requestPersistentStorage();
    this.#handoffSessionDocId = docId || null;
    this.handoffTarget = {
      docId: docId || null,
      docName: docName || '',
      mode,
      transport,
    };
  }

  handleHeaderScanWithPhone = () => {
    const currentPath = router.getHashPath();
    const docMatch = currentPath.match(/^\/doc\/([^/]+)/);
    if (docMatch) {
      const id = docMatch[1];
      const doc = this.docRepo.getDocSync(id);
      if (doc) {
        this.openHandoffDialog({ docId: id, docName: doc.name || 'document', mode: 'doc' });
        return;
      }
    }
    this.openHandoffDialog({ docId: null, docName: '', mode: 'doc' });
  };

  handleCarouselScanWithPhone = (e) => {
    const { docId, docName } = e.detail || {};
    this.openHandoffDialog({ docId: docId || null, docName: docName || '', mode: 'doc' });
  };

  handleDialogScanWithPhone = (e) => {
    const { docId, docName } = e.detail || {};
    this.openHandoffDialog({ docId: docId || null, docName: docName || '', mode: 'draft' });
  };

  handleHandoffPageAdded = (e) => {
    const page = e.detail?.page;
    if (!page) return;
    this.#enqueueHandoffPages([page]);
  };

  handleHandoffComplete = (e) => {
    const pages = e.detail?.pages || [];
    if (pages.length > 0) {
      this.#enqueueHandoffPages(pages);
    }
  };

  #enqueueHandoffPages(newPages) {
    const targetSnapshot = this.handoffTarget;
    this.#handoffSaveChain = this.#handoffSaveChain
      .then(() => this.#applyHandoffPages(newPages, targetSnapshot))
      .catch((err) => {
        console.error('[CopioApp] Failed to save handoff pages:', err);
        notify.error('Failed to add scanned page from phone');
      });
    return this.#handoffSaveChain;
  }

  async #applyHandoffPages(newPages, targetSnapshot) {
    if (!Array.isArray(newPages) || newPages.length === 0) return;

    if (targetSnapshot?.mode === 'draft') {
      const dialog = this.querySelector('copio-add-edit-dialog');
      if (dialog && typeof dialog.appendExternalPages === 'function') {
        await dialog.appendExternalPages(newPages, { silent: true });
        notify.success(
          `Added ${newPages.length} page${newPages.length !== 1 ? 's' : ''} from phone`,
        );
      }
      return;
    }

    const docId = targetSnapshot?.docId || this.#handoffSessionDocId;
    if (docId) {
      const existingDoc = this.docRepo.getDocSync(docId) || (await this.docRepo.getDoc(docId));
      if (existingDoc) {
        const existingPages = existingDoc.pages || [];
        const existingIds = new Set(existingPages.map((p) => p.id));
        const uniqueNew = newPages.filter((p) => !existingIds.has(p.id));
        if (uniqueNew.length === 0) return;

        const updatedPages = [...existingPages, ...uniqueNew];
        await this.docRepo.saveDoc(docId, {
          ...existingDoc,
          pages: updatedPages,
        });
        this.#refreshDocs();
        if (this.showCarousel) {
          const carousel = this.querySelector('copio-carousel');
          if (carousel && carousel.docId === docId) {
            carousel.images = updatedPages;
          }
        }
        notify.success(
          `Added ${uniqueNew.length} page${uniqueNew.length !== 1 ? 's' : ''} to "${existingDoc.name || 'document'}"`,
        );
        return;
      }
    }

    // Create a new document when started from home without an open doc
    const newDocId = randomId();
    const dateStr = new Date().toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const docName = `Phone Scan ${dateStr}`;
    this.#handoffSessionDocId = newDocId;
    await this.docRepo.saveDoc(newDocId, { name: docName, pages: newPages });
    this.#refreshDocs();
    if (this.handoffTarget && !this.handoffTarget.docId) {
      this.handoffTarget = { ...this.handoffTarget, docId: newDocId, docName };
    }
    notify.success(
      `Saved ${newPages.length} page${newPages.length !== 1 ? 's' : ''} to "${docName}"`,
    );
  }

  closeHandoffDialog = () => {
    this.handoffTarget = null;
    this.#handoffSessionDocId = null;
  };

  handleClearCache = async () => {
    if ('serviceWorker' in navigator) {
      try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((r) => r.unregister()));
      } catch (err) {
        console.warn('Error unregistering service workers:', err);
      }
    }

    if ('caches' in window) {
      try {
        const cacheNames = await caches.keys();
        await Promise.all(cacheNames.map((name) => caches.delete(name)));
      } catch (err) {
        console.warn('Error deleting caches:', err);
      }
    }

    window.location.reload();
  };

  


  renderRows() {
    if (!this.docsData || Object.keys(this.docsData).length === 0) {
      return html`
        <style>
          .empty-state {
            flex: 1 1 auto;
            display: flex;
            flex-direction: column;
            justify-content: center;
            align-items: center;
            width: 100%;
            height: 100%;
            min-height: 100%;
            padding: 1.5rem;
            text-align: center;
            color: white;
            background: #151f2a;
            box-sizing: border-box;
          }
          .empty-state-card {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 1rem;
            max-width: 360px;
            width: 100%;
            padding: 2.5rem 1.5rem;
            border-radius: 16px;
            background: rgba(255, 255, 255, 0.04);
            border: 2px dashed rgba(255, 255, 255, 0.2);
            cursor: pointer;
            transition: transform 0.2s ease, border-color 0.2s ease, background-color 0.2s ease;
            box-sizing: border-box;
          }
          .empty-state-card:hover {
            transform: translateY(-2px);
            border-color: rgba(255, 255, 255, 0.45);
            background: rgba(255, 255, 255, 0.07);
          }
          .empty-state-icon {
            font-size: 4.5rem;
            color: var(--sl-color-primary-400, #38bdf8);
          }
          .empty-state-title {
            font-size: 1.25rem;
            font-weight: 600;
            margin: 0;
          }
          .empty-state-text {
            font-size: 0.95rem;
            color: #9ca3af;
            margin: 0;
            line-height: 1.4;
          }
        </style>
        <div class="empty-state">
          <div class="empty-state-card" @click=${this.handleAddNew}>
            <sl-icon class="empty-state-icon" name="plus-circle"></sl-icon>
            <h2 class="empty-state-title">No documents yet</h2>
            <p class="empty-state-text">
              Tap here or the button below to add your first image or document.
            </p>
            <sl-button variant="primary" size="medium" @click=${(e) => { e.stopPropagation(); this.handleAddNew(); }}>
              <sl-icon slot="prefix" name="plus-circle"></sl-icon>
              Add Document
            </sl-button>
          </div>
        </div>
      `;
    }

    const allEntries = Object.entries(this.docsData);
    const allTags = this.docRepo.listAllTags();
    const activeTag = this.selectedTag && allTags.some((t) => t.toLowerCase() === this.selectedTag.toLowerCase())
      ? this.selectedTag
      : '';
    const filteredEntries = activeTag
      ? allEntries.filter(([, doc]) =>
          (doc.tags || []).some((t) => t.toLowerCase() === activeTag.toLowerCase()),
        )
      : allEntries;

    return html`
      ${allTags.length > 0
        ? html`
            <div
              class="tag-filter-bar"
              style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; max-width: 768px; margin: 0 auto; padding: 8px 12px; border-bottom: 1px solid #e2e8f0;"
            >
              <button
                class="tag-filter-pill ${!activeTag ? 'active' : ''}"
                style="appearance: none; border: 1px solid ${!activeTag ? '#0284c7' : '#cbd5e1'}; background: ${!activeTag ? '#0284c7' : '#f8fafc'}; color: ${!activeTag ? '#fff' : '#334155'}; border-radius: 999px; padding: 3px 10px; font-size: 0.78rem; cursor: pointer;"
                @click=${() => (this.selectedTag = '')}
              >
                All (${allEntries.length})
              </button>
              ${allTags.map((tag) => {
                const isActive = activeTag.toLowerCase() === tag.toLowerCase();
                return html`
                  <button
                    class="tag-filter-pill ${isActive ? 'active' : ''}"
                    data-tag=${tag}
                    style="appearance: none; border: 1px solid ${isActive ? '#0284c7' : '#cbd5e1'}; background: ${isActive ? '#0284c7' : '#f8fafc'}; color: ${isActive ? '#fff' : '#334155'}; border-radius: 999px; padding: 3px 10px; font-size: 0.78rem; cursor: pointer;"
                    @click=${() => (this.selectedTag = isActive ? '' : tag)}
                  >
                    #${tag}
                  </button>
                `;
              })}
            </div>
          `
        : ''}
      ${filteredEntries.map(
        ([id, doc]) => html`
          <copio-row
            id=${id}
            name=${doc.name}
            .pages=${doc.pages || []}
            .tags=${doc.tags || []}
            @doc:edit=${this.handleRowEdit}
            @doc:rename=${this.handleRowRename}
            @doc:tags-change=${this.handleRowTagsChange}
            @doc:filter-tag=${this.handleFilterTag}
            @doc:view=${this.handleRowView}
            @doc:extract-ocr=${this.handleRowExtractOcr}
            @doc:delete=${this.handleRowDelete}
            @doc:export-packet=${this.handleExportPacketRequest}
            @doc:download=${this.handleRowDownload}
            @doc:download-images=${this.handleRowDownloadImages}
            @doc:download-markdown=${this.handleRowDownloadMarkdown}
          ></copio-row>
        `,
      )}
    `;
  }

  render() {
    if (this.mobileHandoffHash) {
      return html`
        <div
          class="mobile-handoff-overlay"
          style="position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column; background: #0b0f17; color: #f8fafc;"
        >
          <div
            style="display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; background: #151f2a; border-bottom: 1px solid rgba(255,255,255,0.1);"
          >
            <span style="font-weight: 600; font-size: 0.95rem;">Scan to Desktop</span>
            <sl-button size="small" variant="default" @click=${this.closeMobileHandoff}>
              Close
            </sl-button>
          </div>
          <div style="flex: 1 1 auto; min-height: 0; display: flex;">
            <copio-scanner
              class="mobile-handoff-scanner"
              mode="batch"
              aspect="a4"
              handoff=${this.mobileHandoffHash}
              style="width: 100%; height: 100%; display: block;"
            ></copio-scanner>
          </div>
        </div>
      `;
    }

    return html`
      <copio-loader
        style="display: ${this.hideLoaderTimer === null ? 'none' : 'block'}"
      ></copio-loader>

      <article
        class="copio-items"
        style="display: ${this.showCarousel ? 'none' : 'flex'}"
      >
        <copio-header
          @header:scan-with-phone=${this.handleHeaderScanWithPhone}
          @header:link-device=${this.startSyncAsHost}
          @header:clear-cache=${this.handleClearCache}
        ></copio-header>

        <div id="copio-rows">${this.renderRows()}</div>

        <copio-add-edit-dialog
          @dialog:save=${this.handleAddEditSave}
          @dialog:close=${this.handleAddEditHide}
          @dialog:scan-with-phone=${this.handleDialogScanWithPhone}
          @dialog:open-library-picker=${this.handleOpenLibraryPicker}
          @copio:open-library-picker=${this.handleOpenLibraryPicker}
          @copio:add-to-collection=${this.handleAddToCollectionRequest}
          @copio:annotate-page=${this.handleAnnotatePage}
          @copio:ocr-page=${this.handleOcrPage}
        ></copio-add-edit-dialog>

        <div class="copio-fab-wrap">
          <sl-icon-button
            class="dialog-add-edit-btn"
            name="plus-circle"
            label="Add New"
            style="font-size: 2.5rem"
            @click=${this.handleAddNew}
          ></sl-icon-button>
        </div>
      </article>

      <copio-carousel
        style="display: ${this.showCarousel ? 'block' : 'none'}"
        @dialog:close=${this.handleCarouselClose}
        @doc:scan-with-phone=${this.handleCarouselScanWithPhone}
        @copio:annotate-page=${this.handleAnnotatePage}
        @copio:ocr-page=${this.handleOcrPage}
        @doc:export-packet=${this.handleExportPacketRequest}
        @doc:download-pdf=${this.handleCarouselDownloadPdf}
        @doc:download-images=${this.handleCarouselDownloadImages}
        @doc:download-markdown=${this.handleCarouselDownloadMarkdown}
      ></copio-carousel>

      ${this.syncState ? html`<copio-sync-dialog
        .syncState=${this.syncState}
        @dialog:close=${this.closeSyncDialog}
      ></copio-sync-dialog>` : ''}
      ${this.handoffTarget ? html`<copio-handoff-dialog
        .docId=${this.handoffTarget.docId || ''}
        .docName=${this.handoffTarget.docName || ''}
        .transport=${this.handoffTarget.transport || 'peer'}
        @handoff:page-added=${this.handleHandoffPageAdded}
        @handoff:complete=${this.handleHandoffComplete}
        @dialog:close=${this.closeHandoffDialog}
      ></copio-handoff-dialog>` : ''}
      <copio-doc-ocr-dialog
        @note:save=${this.handleOcrSaveNote}
      ></copio-doc-ocr-dialog>

      <copio-annotate-dialog
        @annotate:save=${this.handleAnnotateSave}
      ></copio-annotate-dialog>

      <copio-packet-dialog></copio-packet-dialog>

      <copio-library-picker-dialog
        @library:select-pages=${this.handleLibrarySelectPages}
      ></copio-library-picker-dialog>

      <sl-dialog
        label="Add Page to Collection"
        class="add-to-collection-dialog"
        style="--width: min(92%, 440px)"
        @sl-after-hide=${() => (this.addToCollectionPage = null)}
      >
        <div style="display: flex; flex-direction: column; gap: 0.5rem;">
          ${Object.entries(this.docsData || {}).length === 0
            ? html`<div style="color: #64748b; font-size: 0.9rem;">No collections available yet.</div>`
            : Object.entries(this.docsData).map(([docId, doc]) => {
                const alreadyIn = (doc.pages || []).some(
                  (p) => p?.id && p.id === this.addToCollectionPage?.id,
                );
                return html`
                  <sl-button
                    variant=${alreadyIn ? 'default' : 'primary'}
                    outline=${!alreadyIn}
                    ?disabled=${alreadyIn}
                    style="width: 100%;"
                    @click=${() => this.handleLinkPageToCollection(docId)}
                  >
                    ${doc.name || 'Untitled Document'} ${alreadyIn ? '(Already included)' : ''}
                  </sl-button>
                `;
              })}
        </div>
        <sl-button
          slot="footer"
          variant="default"
          @click=${() => this.querySelector('.add-to-collection-dialog')?.hide()}
        >
          Close
        </sl-button>
      </sl-dialog>
    `;
  }
}

if (!customElements.get('copio-app')) {
  customElements.define('copio-app', CopioApp);
}
