import { createDefaultAdapter } from '../adapters/storage/index.js';
import { randomId } from '../utils/utils.js';
import { createMergeableStore } from '../lib/tinybase.6.5.2.js';

/**
 * @typedef {Object} DocMetadata
 * @property {string} id - Document ID
 * @property {string} name - Document title
 * @property {number} pageCount - Number of pages in the document
 * @property {Array<any>} [pages] - Document pages
 * @property {string[]} [tags] - Collection tags
 */

/**
 * @typedef {Object} DocWithPages
 * @property {string} id - Document ID
 * @property {string} name - Document title
 * @property {Array<any>} pages - Document pages array
 * @property {string[]} tags - Collection tags array
 */

/**
 * DocRepository — Headless Document Repository (Hexagonal Core / CPO-014 / CPO-096).
 *
 * Encapsulates all document lifecycle, persistence, tagging, and multi-collection
 * page reuse logic behind a clean async API. Canonical page records live once in
 * the storage adapter's shared page pool and are referenced by ID from collections
 * so pages and Markdown notes can be reused across collections without duplicating
 * underlying blobs.
 */
export class DocRepository {
  #adapter = null;
  #softDeletedDocs = new Map();
  #softDeletedPages = new Map();

  /**
   * @param {import('../adapters/storage/storage-port.js').StoragePort} [adapter]
   */
  constructor(adapter = createDefaultAdapter()) {
    this.#adapter = adapter;
  }

  /**
   * Underlying StoragePort adapter.
   */
  get adapter() {
    return this.#adapter;
  }

  /**
   * Backward-compatibility accessor for the underlying TinyBase store (if available).
   */
  get store() {
    return this.#adapter?.store ?? null;
  }

  /**
   * Initializes the repository and underlying storage adapter.
   * @returns {Promise<{ kind: string, persistent: boolean }>}
   */
  async init() {
    return this.#adapter.init();
  }

  /**
   * Lists all documents with metadata synchronously if supported by adapter.
   * @returns {DocMetadata[]}
   */
  listDocsSync() {
    if (typeof this.#adapter.listDocsSync === 'function') {
      const rows = this.#adapter.listDocsSync();
      return rows.map((row) => {
        const pages = this.#normalizePages(row.pages);
        const tags = this.#normalizeTags(row.tags);
        return {
          id: row.id,
          name: row.name || '',
          pageCount: pages.length,
          pages,
          tags,
        };
      });
    }
    return [];
  }

  /**
   * Lists all documents with metadata (id, name, pageCount, pages, tags).
   * @returns {Promise<DocMetadata[]>}
   */
  async listDocs() {
    const rows = await this.#adapter.listDocs();
    return rows.map((row) => {
      const pages = this.#normalizePages(row.pages);
      const tags = this.#normalizeTags(row.tags);
      return {
        id: row.id,
        name: row.name || '',
        pageCount: pages.length,
        pages,
        tags,
      };
    });
  }

  /**
   * Retrieves a document with its parsed pages array synchronously if supported.
   * @param {string} id
   * @returns {DocWithPages|null}
   */
  getDocSync(id) {
    if (!id) return null;
    if (typeof this.#adapter.getDocSync === 'function') {
      const row = this.#adapter.getDocSync(id);
      if (!row) return null;
      return {
        id: row.id,
        name: row.name || '',
        pages: this.#normalizePages(row.pages),
        tags: this.#normalizeTags(row.tags),
      };
    }
    const docs = this.listDocsSync();
    const doc = docs.find((d) => d.id === id);
    if (!doc) return null;
    return {
      id: doc.id,
      name: doc.name,
      pages: doc.pages || [],
      tags: doc.tags || [],
    };
  }

  /**
   * Retrieves a document with its parsed pages array.
   * Returns null if not found.
   * @param {string} id
   * @returns {Promise<DocWithPages|null>}
   */
  async getDoc(id) {
    return this.getDocSync(id);
  }

  /**
   * Creates a new document with an optional title, initial pages, and tags.
   * @param {string} [name='Untitled Document']
   * @param {Array<any>} [pages=[]]
   * @param {{ tags?: string[] }} [options]
   * @returns {Promise<DocWithPages>}
   */
  async createDoc(name = 'Untitled Document', pages = [], options = {}) {
    const id = randomId();
    const normalizedPages = this.#normalizePages(pages);
    const normalizedTags = this.#normalizeTags(options?.tags);
    const doc = {
      id,
      name: name || 'Untitled Document',
      pages: normalizedPages,
      tags: normalizedTags,
    };

    await this.#adapter.saveDoc(id, doc);
    return this.getDocSync(id) || doc;
  }

  /**
   * Saves or updates an existing document.
   * @param {string} id
   * @param {{ name?: string, pages?: any[], tags?: string[] }} doc
   * @returns {Promise<void>}
   */
  async saveDoc(id, doc) {
    if (!id) throw new Error('Cannot save document without an ID');

    const prevDoc = this.getDocSync(id);
    const prevPageIds = new Set((prevDoc?.pages || []).map((p) => p?.id).filter(Boolean));

    const normalizedPages = this.#normalizePages(doc.pages);
    const nextPageIds = new Set(normalizedPages.map((p) => p?.id || p?.pageId).filter(Boolean));

    const payload = {
      id,
      name: doc.name || '',
      pages: normalizedPages,
    };
    if (doc.tags !== undefined) {
      payload.tags = this.#normalizeTags(doc.tags);
    } else if (prevDoc) {
      payload.tags = prevDoc.tags;
    }

    await this.#adapter.saveDoc(id, payload);

    // Garbage-collect any removed page records that are no longer referenced anywhere
    for (const removedPageId of prevPageIds) {
      if (!nextPageIds.has(removedPageId)) {
        await this.#gcSharedPageIfUnreferenced(removedPageId);
      }
    }
  }

  /**
   * Renames a document.
   * @param {string} id
   * @param {string} name
   * @returns {Promise<void>}
   */
  async renameDoc(id, name) {
    const doc = await this.getDoc(id);
    if (!doc) throw new Error(`Document "${id}" not found`);

    doc.name = name;
    await this.saveDoc(id, doc);
  }

  /**
   * Replaces all tags on a document.
   * @param {string} id
   * @param {string[]} tags
   * @returns {Promise<string[]>}
   */
  async setDocTags(id, tags) {
    const doc = await this.getDoc(id);
    if (!doc) throw new Error(`Document "${id}" not found`);

    const normalized = this.#normalizeTags(tags);
    await this.saveDoc(id, { ...doc, tags: normalized });
    return normalized;
  }

  /**
   * Adds a tag to a document.
   * @param {string} id
   * @param {string} tag
   * @returns {Promise<string[]>}
   */
  async addDocTag(id, tag) {
    const doc = await this.getDoc(id);
    if (!doc) throw new Error(`Document "${id}" not found`);

    const normalized = this.#normalizeTags([...(doc.tags || []), tag]);
    await this.saveDoc(id, { ...doc, tags: normalized });
    return normalized;
  }

  /**
   * Removes a tag from a document.
   * @param {string} id
   * @param {string} tag
   * @returns {Promise<string[]>}
   */
  async removeDocTag(id, tag) {
    const doc = await this.getDoc(id);
    if (!doc) throw new Error(`Document "${id}" not found`);

    const target = String(tag || '').trim().toLowerCase();
    const filtered = (doc.tags || []).filter((t) => t.toLowerCase() !== target);
    await this.saveDoc(id, { ...doc, tags: filtered });
    return filtered;
  }

  /**
   * Returns all unique tags across all documents, sorted alphabetically.
   * @returns {string[]}
   */
  listAllTags() {
    const docs = this.listDocsSync();
    const seen = new Map();
    for (const doc of docs) {
      for (const tag of doc.tags || []) {
        const key = tag.toLowerCase();
        if (!seen.has(key)) seen.set(key, tag);
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  }

  /**
   * Returns all documents matching a specific tag (case-insensitive).
   * @param {string} tag
   * @returns {DocMetadata[]}
   */
  listDocsByTag(tag) {
    const target = String(tag || '').trim().toLowerCase();
    if (!target) return this.listDocsSync();
    return this.listDocsSync().filter((doc) =>
      (doc.tags || []).some((t) => t.toLowerCase() === target),
    );
  }

  /**
   * Deletes a document with soft-delete undo support (CPO-016).
   * Shared pages still referenced by other documents are preserved.
   * @param {string} id
   * @param {Object} [options]
   * @param {boolean} [options.soft=true] - Whether to allow undo for timeoutMs
   * @param {number} [options.timeoutMs=5000] - Duration in ms before purging permanently
   * @returns {Promise<{ id: string, name: string, undo: () => Promise<any> }|void>}
   */
  async deleteDoc(id, { soft = true, timeoutMs = 5000 } = {}) {
    if (!id) return;
    const doc = this.getDocSync(id);
    if (!doc) return;

    const pageIds = (doc.pages || []).map((p) => p?.id).filter(Boolean);

    this.#clearDocSoftDelete(id);
    await this.#adapter.deleteDoc(id);

    if (soft && timeoutMs > 0) {
      const timerId = setTimeout(async () => {
        this.#softDeletedDocs.delete(id);
        for (const pageId of pageIds) {
          await this.#gcSharedPageIfUnreferenced(pageId);
        }
      }, timeoutMs);

      this.#softDeletedDocs.set(id, {
        doc,
        timerId,
      });
    } else {
      for (const pageId of pageIds) {
        await this.#gcSharedPageIfUnreferenced(pageId);
      }
    }

    return {
      id,
      name: doc.name,
      undo: () => this.undoDeleteDoc(id),
    };
  }

  #clearDocSoftDelete(id) {
    if (this.#softDeletedDocs.has(id)) {
      const entry = this.#softDeletedDocs.get(id);
      clearTimeout(entry.timerId);
      this.#softDeletedDocs.delete(id);
    }
  }

  /**
   * Restores a soft-deleted document back into the active store.
   * @param {string} id
   * @returns {Promise<DocWithPages|null>}
   */
  async undoDeleteDoc(id) {
    const entry = this.#softDeletedDocs.get(id);
    if (!entry) return null;

    clearTimeout(entry.timerId);
    this.#softDeletedDocs.delete(id);

    await this.#adapter.saveDoc(id, entry.doc);
    return entry.doc;
  }

  /**
   * Checks whether a document is currently in soft-delete state.
   * @param {string} id
   * @returns {boolean}
   */
  isSoftDeletedDoc(id) {
    return this.#softDeletedDocs.has(id);
  }

  /**
   * Appends pages to an existing document.
   * @param {string} id
   * @param {Array<any>|any} pages
   * @returns {Promise<void>}
   */
  async addPages(id, pages) {
    const doc = await this.getDoc(id);
    if (!doc) throw new Error(`Document "${id}" not found`);

    const toAdd = Array.isArray(pages) ? pages : [pages];
    doc.pages.push(...toAdd);
    await this.saveDoc(id, doc);
  }

  /**
   * Returns all collections currently referencing a given pageId.
   * @param {string} pageId
   * @returns {Array<{ id: string, name: string }>}
   */
  getPageCollections(pageId) {
    if (!pageId) return [];
    const docs = this.listDocsSync();
    const collections = [];
    for (const doc of docs) {
      if ((doc.pages || []).some((p) => p?.id === pageId)) {
        collections.push({ id: doc.id, name: doc.name || 'Untitled Document' });
      }
    }
    return collections;
  }

  /**
   * Returns the number of collections currently referencing a given pageId.
   * @param {string} pageId
   * @returns {number}
   */
  getPageRefCount(pageId) {
    return this.getPageCollections(pageId).length;
  }

  /**
   * Lists all unique pages in the workspace library along with reference metadata.
   * @returns {Array<{ id: string, page: any, refCount: number, collections: Array<{ id: string, name: string }> }>}
   */
  listLibraryPages() {
    const docs = this.listDocsSync();
    const collectionsByPage = new Map();
    const pageById = new Map();

    // Seed from adapter's canonical shared page pool if available
    if (typeof this.#adapter.listSharedPagesSync === 'function') {
      for (const page of this.#adapter.listSharedPagesSync()) {
        if (page?.id) {
          pageById.set(page.id, page);
        }
      }
    }

    // Collect collection membership (and any legacy inline pages not yet in pool)
    for (const doc of docs) {
      for (const page of doc.pages || []) {
        if (!page?.id) continue;
        if (!pageById.has(page.id)) {
          pageById.set(page.id, page);
        }
        if (!collectionsByPage.has(page.id)) {
          collectionsByPage.set(page.id, []);
        }
        const list = collectionsByPage.get(page.id);
        if (!list.some((c) => c.id === doc.id)) {
          list.push({ id: doc.id, name: doc.name || 'Untitled Document' });
        }
      }
    }

    const result = [];
    for (const [id, page] of pageById.entries()) {
      const collections = collectionsByPage.get(id) || [];
      result.push({
        id,
        page,
        refCount: collections.length,
        collections,
      });
    }
    return result;
  }

  /**
   * Links an existing page (image or Markdown note) into another collection
   * without duplicating the underlying page record or blob.
   * @param {string} targetDocId
   * @param {string} pageId
   * @returns {Promise<{ added: boolean, page: any }>}
   */
  async addExistingPageToDoc(targetDocId, pageId) {
    const targetDoc = await this.getDoc(targetDocId);
    if (!targetDoc) throw new Error(`Document "${targetDocId}" not found`);

    let sharedPage =
      typeof this.#adapter.getSharedPageSync === 'function'
        ? this.#adapter.getSharedPageSync(pageId)
        : null;

    if (!sharedPage) {
      // Fallback: find in any existing document (e.g. legacy inline doc) and promote to shared pool
      for (const doc of this.listDocsSync()) {
        const found = (doc.pages || []).find((p) => p?.id === pageId);
        if (found) {
          sharedPage = found;
          if (typeof this.#adapter.saveSharedPage === 'function') {
            await this.#adapter.saveSharedPage(pageId, found);
          }
          break;
        }
      }
    }

    if (!sharedPage) {
      throw new Error(`Page "${pageId}" not found`);
    }

    if (targetDoc.pages.some((p) => p?.id === pageId)) {
      return { added: false, page: sharedPage };
    }

    const nextPages = [
      ...targetDoc.pages.map((p) => ({ id: p.id, $ref: true })),
      { id: pageId, $ref: true },
    ];
    await this.#adapter.saveDoc(targetDocId, {
      id: targetDocId,
      name: targetDoc.name,
      pages: nextPages,
      tags: targetDoc.tags,
    });

    return { added: true, page: sharedPage };
  }

  /**
   * Forks a shared page within a specific collection ("Make a copy for this collection").
   * Creates a new independent page record with a fresh ID and updates only `docId` to
   * reference it, leaving all other collections pointing to the original page.
   * @param {string} docId
   * @param {string} pageId
   * @returns {Promise<any>} The newly forked page record
   */
  async forkPageInDoc(docId, pageId) {
    const doc = await this.getDoc(docId);
    if (!doc) throw new Error(`Document "${docId}" not found`);

    const pageIndex = doc.pages.findIndex((p) => p?.id === pageId);
    if (pageIndex === -1) {
      throw new Error(`Page "${pageId}" not found in document "${docId}"`);
    }

    const original = doc.pages[pageIndex];
    const cloned = JSON.parse(JSON.stringify(original));
    const forkedPage = {
      ...cloned,
      id: randomId(),
    };

    if (typeof this.#adapter.saveSharedPage === 'function') {
      await this.#adapter.saveSharedPage(forkedPage.id, forkedPage);
    }

    const nextPages = doc.pages.map((p, idx) =>
      idx === pageIndex ? forkedPage : { id: p.id, $ref: true },
    );

    await this.#adapter.saveDoc(docId, {
      id: docId,
      name: doc.name,
      pages: nextPages,
      tags: doc.tags,
    });

    return forkedPage;
  }

  /**
   * Updates an individual page within a document.
   * By default (`fork: false`), edits apply globally to the canonical shared page record.
   * Pass `{ fork: true }` to fork the page first so edits apply only to `id`.
   * @param {string} id
   * @param {string} pageId
   * @param {Record<string, any>} updates
   * @param {{ fork?: boolean }} [options]
   * @returns {Promise<any>}
   */
  async updatePage(id, pageId, updates, { fork = false } = {}) {
    const doc = await this.getDoc(id);
    if (!doc) throw new Error(`Document "${id}" not found`);

    const pageIndex = doc.pages.findIndex((p) => p.id === pageId);
    if (pageIndex === -1) {
      throw new Error(`Page "${pageId}" not found in document "${id}"`);
    }

    if (fork) {
      const forked = await this.forkPageInDoc(id, pageId);
      const updatedFork = {
        ...forked,
        ...updates,
        id: forked.id,
      };
      if (typeof this.#adapter.saveSharedPage === 'function') {
        await this.#adapter.saveSharedPage(forked.id, updatedFork);
      } else {
        const refreshed = await this.getDoc(id);
        const idx = refreshed.pages.findIndex((p) => p.id === forked.id);
        if (idx >= 0) {
          refreshed.pages[idx] = updatedFork;
          await this.saveDoc(id, refreshed);
        }
      }
      return updatedFork;
    }

    const updatedPage = {
      ...doc.pages[pageIndex],
      ...updates,
      id: pageId,
    };

    if (typeof this.#adapter.saveSharedPage === 'function') {
      await this.#adapter.saveSharedPage(pageId, updatedPage);
    } else {
      doc.pages[pageIndex] = updatedPage;
      await this.saveDoc(id, doc);
    }

    return updatedPage;
  }

  /**
   * Reorders pages in a document according to an array of page IDs.
   * Any pages omitted from pageIds will be appended at the end.
   * @param {string} id
   * @param {string[]} pageIds
   * @returns {Promise<void>}
   */
  async reorderPages(id, pageIds) {
    const doc = await this.getDoc(id);
    if (!doc) throw new Error(`Document "${id}" not found`);

    const pageMap = new Map(doc.pages.map((p) => [p.id, p]));
    const reordered = [];

    for (const pid of pageIds) {
      if (pageMap.has(pid)) {
        reordered.push(pageMap.get(pid));
        pageMap.delete(pid);
      }
    }

    // Retain any remaining pages
    for (const remaining of pageMap.values()) {
      reordered.push(remaining);
    }

    doc.pages = reordered;
    await this.saveDoc(id, doc);
  }

  /**
   * Removes a page from a document with soft-delete undo support (CPO-016).
   * The underlying shared page record is only deleted when no other collection references it.
   * @param {string} id
   * @param {string} pageId
   * @param {Object} [options]
   * @param {boolean} [options.soft=true] - Whether to allow undo for timeoutMs
   * @param {number} [options.timeoutMs=5000] - Duration in ms before purging permanently
   * @returns {Promise<{ docId: string, pageId: string, undo: () => Promise<any> }|void>}
   */
  async deletePage(id, pageId, { soft = true, timeoutMs = 5000 } = {}) {
    const doc = await this.getDoc(id);
    if (!doc) throw new Error(`Document "${id}" not found`);

    const pageIndex = doc.pages.findIndex((p) => p.id === pageId);
    if (pageIndex === -1) return;

    const [deletedPage] = doc.pages.splice(pageIndex, 1);

    // Register soft-delete before saveDoc so GC inside saveDoc knows not to purge yet
    const key = `${id}:${pageId}`;
    this.#clearPageSoftDelete(key);

    if (soft && timeoutMs > 0) {
      const timerId = setTimeout(async () => {
        this.#softDeletedPages.delete(key);
        await this.#gcSharedPageIfUnreferenced(pageId, id);
      }, timeoutMs);

      this.#softDeletedPages.set(key, {
        docId: id,
        pageId,
        page: deletedPage,
        index: pageIndex,
        timerId,
      });

      await this.saveDoc(id, doc);

      return {
        docId: id,
        pageId,
        undo: () => this.undoDeletePage(id, pageId),
      };
    }

    await this.saveDoc(id, doc);
    await this.#gcSharedPageIfUnreferenced(pageId, id);
  }

  #clearPageSoftDelete(key) {
    if (this.#softDeletedPages.has(key)) {
      const entry = this.#softDeletedPages.get(key);
      clearTimeout(entry.timerId);
      this.#softDeletedPages.delete(key);
    }
  }

  /**
   * Restores a soft-deleted page back into its parent document at its original index.
   * @param {string} id
   * @param {string} pageId
   * @returns {Promise<any|null>}
   */
  async undoDeletePage(id, pageId) {
    const key = `${id}:${pageId}`;
    const entry = this.#softDeletedPages.get(key);
    if (!entry) return null;

    clearTimeout(entry.timerId);
    this.#softDeletedPages.delete(key);

    const doc = await this.getDoc(id);
    if (!doc) return null;

    const insertIdx = Math.min(entry.index, doc.pages.length);
    doc.pages.splice(insertIdx, 0, entry.page);
    await this.saveDoc(id, doc);
    return entry.page;
  }

  /**
   * Checks whether a page is currently in soft-delete state.
   * @param {string} id
   * @param {string} pageId
   * @returns {boolean}
   */
  isSoftDeletedPage(id, pageId) {
    return this.#softDeletedPages.has(`${id}:${pageId}`);
  }

  /**
   * Subscribes to document and shared page updates in storage.
   * @param {() => void} cb
   * @returns {() => void} Unsubscribe function
   */
  subscribe(cb) {
    return this.#adapter.subscribe(cb);
  }

  /**
   * Returns all documents as a dictionary indexed by id.
   * @returns {Promise<Record<string, DocWithPages>>}
   */
  async getAllDocs() {
    const docs = await this.listDocs();
    const result = {};
    for (const doc of docs) {
      result[doc.id] = doc;
    }
    return result;
  }

  /**
   * Retrieves synchronization payload for wire transmission.
   * If underlying store is a MergeableStore, returns CRDT payload containing both
   * 'docs' (lightweight page references + tags) and 'pages' (single canonical page
   * records) with tombstones — avoiding duplicate blob transfer.
   * Otherwise falls back to legacy table export.
   * @returns {Promise<{ type: string, content?: any, docs?: any, pages?: any }>}
   */
  async getSyncPayload() {
    const store = this.store;
    if (store && typeof store.isMergeable === 'function' && store.isMergeable()) {
      return {
        type: 'mergeable',
        content: store.getMergeableContent(),
      };
    }

    const pagesMap = {};
    if (typeof this.#adapter.listSharedPagesSync === 'function') {
      for (const page of this.#adapter.listSharedPagesSync()) {
        if (page?.id) pagesMap[page.id] = page;
      }
    }

    const docs = await this.listDocs();
    const docsMap = {};
    for (const doc of docs) {
      docsMap[doc.id] = {
        name: doc.name,
        pages: JSON.stringify(
          doc.pages.map((p) => (p?.id && pagesMap[p.id] ? { id: p.id, $ref: true } : p)),
        ),
        tags: JSON.stringify(doc.tags || []),
      };
    }

    return {
      type: 'legacy',
      docs: docsMap,
      pages: pagesMap,
    };
  }

  /**
   * Merges synchronization payload received over wire.
   * Supports both CRDT mergeable payloads and legacy document dictionaries.
   * @param {any} payload
   * @returns {Promise<{ added: number, removed: number }>} Counts of added and removed documents
   */
  async importSyncPayload(payload) {
    const store = this.store;
    if (
      payload?.type === 'mergeable' &&
      payload?.content &&
      store &&
      typeof store.isMergeable === 'function' &&
      store.isMergeable()
    ) {
      const prevDocIds = new Set((await this.listDocs()).map((d) => d.id));
      const incoming = createMergeableStore().setMergeableContent(payload.content);
      store.merge(incoming);
      const afterDocs = await this.listDocs();
      const afterDocIds = new Set(afterDocs.map((d) => d.id));
      const added = afterDocs.filter((d) => !prevDocIds.has(d.id)).length;
      const removed = Array.from(prevDocIds).filter((id) => !afterDocIds.has(id)).length;
      return { added, removed };
    }

    if (payload?.pages && typeof this.#adapter.saveSharedPage === 'function') {
      for (const [pageId, pageData] of Object.entries(payload.pages)) {
        if (pageData && typeof pageData === 'object') {
          await this.#adapter.saveSharedPage(pageId, pageData);
        }
      }
    }

    const docs = payload?.type === 'legacy' ? payload.docs : payload;
    const added = await this.importDocs(docs);
    return { added, removed: 0 };
  }

  /**
   * Exports all documents formatted for wire transmission (e.g. P2P sync).
   * @returns {Promise<Record<string, { name: string, pages: string, tags: string }>>}
   */
  async exportAll() {
    const docs = await this.listDocs();
    const result = {};
    for (const doc of docs) {
      result[doc.id] = {
        name: doc.name,
        pages: JSON.stringify(doc.pages),
        tags: JSON.stringify(doc.tags || []),
      };
    }
    return result;
  }

  /**
   * Imports multiple documents from wire/raw format (e.g. from P2P sync).
   * @param {Record<string, any>} docsMap
   * @returns {Promise<number>} Count of newly added documents
   */
  async importDocs(docsMap) {
    let added = 0;
    for (const [id, row] of Object.entries(docsMap || {})) {
      const existing = await this.getDoc(id);
      if (!existing) added++;

      const pages = this.#normalizePages(row.pages);
      const tags = this.#normalizeTags(row.tags);
      await this.saveDoc(id, {
        name: row.name || '',
        pages,
        tags,
      });
    }
    return added;
  }

  #isPageSoftDeleted(pageId) {
    for (const entry of this.#softDeletedPages.values()) {
      if (entry.pageId === pageId) return true;
    }
    for (const entry of this.#softDeletedDocs.values()) {
      if ((entry.doc?.pages || []).some((p) => p?.id === pageId)) return true;
    }
    return false;
  }

  async #gcSharedPageIfUnreferenced(pageId, docId = '') {
    if (!pageId) return;
    if (this.#isPageSoftDeleted(pageId)) return;
    if (this.getPageRefCount(pageId) > 0) return;

    if (typeof this.#adapter.deleteSharedPage === 'function') {
      try {
        await this.#adapter.deleteSharedPage(pageId);
      } catch (err) {
        console.warn(`[DocRepository] Adapter deleteSharedPage error:`, err);
      }
    } else if (docId && typeof this.#adapter.deletePage === 'function') {
      try {
        await this.#adapter.deletePage(docId, pageId);
      } catch (err) {
        console.warn(`[DocRepository] Adapter deletePage error:`, err);
      }
    }
  }

  #normalizePages(rawPages) {
    if (Array.isArray(rawPages)) return [...rawPages];
    if (typeof rawPages === 'string') {
      try {
        return JSON.parse(rawPages);
      } catch {
        return [];
      }
    }
    return [];
  }

  #normalizeTags(rawTags) {
    let arr = [];
    if (Array.isArray(rawTags)) {
      arr = rawTags;
    } else if (typeof rawTags === 'string' && rawTags.trim()) {
      try {
        const parsed = JSON.parse(rawTags);
        arr = Array.isArray(parsed) ? parsed : rawTags.split(',');
      } catch {
        arr = rawTags.split(',');
      }
    }
    const seen = new Set();
    const normalized = [];
    for (const item of arr) {
      const tag = String(item ?? '').trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        normalized.push(tag);
      }
    }
    return normalized;
  }
}

/**
 * Singleton repository instance using default storage.
 */
export const docRepository = new DocRepository();
