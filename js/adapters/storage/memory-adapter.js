import { StoragePort } from './storage-port.js';
import { randomId } from '../../utils/utils.js';

/**
 * MemoryStorageAdapter — In-memory implementation of StoragePort (CPO-033 / CPO-096).
 *
 * Stores canonical page records once in `#sharedPages` keyed by `pageId` and
 * stores lightweight `{ id, $ref: true }` references in `#docs`, mirroring
 * IndexedDbStorageAdapter for headless testing and ephemeral sessions.
 */
export class MemoryStorageAdapter extends StoragePort {
  /** @type {Map<string, { id: string, name: string, pageRefs: Array<{ id: string, $ref: true }>, tags: string[] }>} */
  #docs = new Map();

  /** @type {Map<string, any>} key: pageId -> canonical page record */
  #sharedPages = new Map();

  /** @type {Map<string, any>} legacy key: `${docId}/${pageId}` */
  #pages = new Map();

  /** @type {Set<() => void>} */
  #subscribers = new Set();

  constructor() {
    super();
  }

  /**
   * @returns {Promise<{ kind: string, persistent: boolean }>}
   */
  async init() {
    return {
      kind: 'memory',
      persistent: false,
    };
  }

  /**
   * Returns list of all stored documents synchronously.
   * @returns {Array<{ id: string, name: string, pages: any[], tags: string[] }>}
   */
  listDocsSync() {
    return Array.from(this.#docs.values()).map((doc) => ({
      id: doc.id,
      name: doc.name,
      pages: this.#hydratePages(doc.pageRefs),
      tags: [...doc.tags],
    }));
  }

  /**
   * Returns list of all stored documents.
   * @returns {Promise<Array<{ id: string, name: string, pages: any[], tags: string[] }>>}
   */
  async listDocs() {
    return this.listDocsSync();
  }

  /**
   * Retrieves a document by its ID synchronously.
   * @param {string} id
   * @returns {{ id: string, name: string, pages: any[], tags: string[] } | null}
   */
  getDocSync(id) {
    const doc = this.#docs.get(id);
    if (!doc) return null;
    return {
      id: doc.id,
      name: doc.name,
      pages: this.#hydratePages(doc.pageRefs),
      tags: [...doc.tags],
    };
  }

  /**
   * Retrieves a document by its ID.
   * @param {string} id
   * @returns {Promise<{ id: string, name: string, pages: any[], tags: string[] } | null>}
   */
  async getDoc(id) {
    return this.getDocSync(id);
  }

  /**
   * Saves or updates a document, storing canonical pages once in `#sharedPages`.
   * @param {string} id
   * @param {import('./storage-port.js').DocRow} doc
   * @returns {Promise<void>}
   */
  async saveDoc(id, doc) {
    if (!id) throw new Error('Cannot save document without an ID');

    let rawPages = [];
    if (Array.isArray(doc.pages)) {
      rawPages = doc.pages;
    } else if (typeof doc.pages === 'string') {
      try {
        rawPages = JSON.parse(doc.pages);
      } catch {
        rawPages = [];
      }
    }

    const existing = this.#docs.get(id);
    const tags =
      doc.tags !== undefined
        ? this.#parseTags(doc.tags)
        : existing
          ? [...existing.tags]
          : [];

    const pageRefs = [];
    for (const entry of rawPages) {
      if (!entry || typeof entry !== 'object') continue;
      const pageId = entry.id || entry.pageId || randomId();

      if (this.#isReferenceOnly(entry)) {
        if (!this.#sharedPages.has(pageId)) {
          this.#sharedPages.set(pageId, { id: pageId });
        }
      } else {
        const cleanPage = { ...entry, id: pageId };
        delete cleanPage.$ref;
        delete cleanPage.pageId;
        this.#sharedPages.set(pageId, cleanPage);
      }

      pageRefs.push({ id: pageId, $ref: true });
    }

    this.#docs.set(id, {
      id,
      name: doc.name || '',
      pageRefs,
      tags,
    });

    this.#notify();
  }

  /**
   * Deletes a document.
   * @param {string} id
   * @returns {Promise<void>}
   */
  async deleteDoc(id) {
    this.#docs.delete(id);

    // Delete legacy per-doc page cache entries
    const prefix = `${id}/`;
    for (const key of this.#pages.keys()) {
      if (key.startsWith(prefix)) {
        this.#pages.delete(key);
      }
    }

    this.#notify();
  }

  /**
   * Returns all canonical shared page records synchronously.
   * @returns {Array<any>}
   */
  listSharedPagesSync() {
    return Array.from(this.#sharedPages.values()).map((p) => ({ ...p }));
  }

  /**
   * Returns all canonical shared page records.
   * @returns {Promise<Array<any>>}
   */
  async listSharedPages() {
    return this.listSharedPagesSync();
  }

  /**
   * Retrieves a canonical shared page record by pageId synchronously.
   * @param {string} pageId
   * @returns {any|null}
   */
  getSharedPageSync(pageId) {
    const page = this.#sharedPages.get(pageId);
    return page ? { ...page } : null;
  }

  /**
   * Retrieves a canonical shared page record by pageId.
   * @param {string} pageId
   * @returns {Promise<any|null>}
   */
  async getSharedPage(pageId) {
    return this.getSharedPageSync(pageId);
  }

  /**
   * Saves or updates a canonical shared page record.
   * @param {string} pageId
   * @param {Record<string, any>} pageData
   * @returns {Promise<void>}
   */
  async saveSharedPage(pageId, pageData) {
    if (!pageId) throw new Error('Cannot save shared page without an ID');
    const cleanPage = { ...pageData, id: pageId };
    delete cleanPage.$ref;
    delete cleanPage.pageId;
    this.#sharedPages.set(pageId, cleanPage);
    this.#notify();
  }

  /**
   * Deletes a canonical shared page record.
   * @param {string} pageId
   * @returns {Promise<void>}
   */
  async deleteSharedPage(pageId) {
    if (!pageId) return;
    if (this.#sharedPages.delete(pageId)) {
      this.#notify();
    }
  }

  /**
   * Saves page data for a document.
   * @param {string} docId
   * @param {string} pageId
   * @param {any} blobOrData
   * @returns {Promise<void>}
   */
  async savePage(docId, pageId, blobOrData) {
    this.#pages.set(`${docId}/${pageId}`, blobOrData);

    const existingPage = this.#sharedPages.get(pageId);
    let updatedPage;
    if (typeof blobOrData === 'object' && blobOrData !== null && !(blobOrData instanceof Blob)) {
      updatedPage = { ...existingPage, id: pageId, ...blobOrData };
    } else {
      updatedPage = { ...existingPage, id: pageId, src: blobOrData };
    }
    this.#sharedPages.set(pageId, updatedPage);

    const doc = this.#docs.get(docId);
    if (doc && !doc.pageRefs.some((r) => r.id === pageId)) {
      doc.pageRefs.push({ id: pageId, $ref: true });
    }

    this.#notify();
  }

  /**
   * Retrieves page data.
   * @param {string} docId
   * @param {string} pageId
   * @returns {Promise<any>}
   */
  async getPage(docId, pageId) {
    if (this.#pages.has(`${docId}/${pageId}`)) {
      return this.#pages.get(`${docId}/${pageId}`);
    }

    const shared = this.#sharedPages.get(pageId);
    if (shared) {
      return shared.src ?? shared;
    }

    return null;
  }

  /**
   * Removes a page from a document and deletes the shared record only if unreferenced.
   * @param {string} docId
   * @param {string} pageId
   * @returns {Promise<void>}
   */
  async deletePage(docId, pageId) {
    this.#pages.delete(`${docId}/${pageId}`);

    const doc = this.#docs.get(docId);
    if (doc) {
      doc.pageRefs = doc.pageRefs.filter((r) => r.id !== pageId);
    }

    if (!this.#isPageReferenced(pageId)) {
      this.#sharedPages.delete(pageId);
    }

    this.#notify();
  }

  /**
   * Subscribes to document and shared page changes.
   * @param {() => void} cb
   * @returns {() => void} Unsubscribe function
   */
  subscribe(cb) {
    this.#subscribers.add(cb);
    return () => {
      this.#subscribers.delete(cb);
    };
  }

  /**
   * Clears all in-memory data (useful for test isolation).
   */
  clear() {
    this.#docs.clear();
    this.#sharedPages.clear();
    this.#pages.clear();
    this.#notify();
  }

  #isPageReferenced(pageId) {
    for (const doc of this.#docs.values()) {
      if (doc.pageRefs.some((r) => r.id === pageId)) {
        return true;
      }
    }
    return false;
  }

  #isReferenceOnly(entry) {
    if (entry.$ref === true) return true;
    const keys = Object.keys(entry).filter((k) => k !== 'id' && k !== 'pageId' && k !== '$ref');
    return keys.length === 0 && this.#sharedPages.has(entry.id || entry.pageId);
  }

  #hydratePages(pageRefs) {
    return (pageRefs || []).map((ref) => {
      const pageId = ref.id || ref.pageId;
      const shared = this.#sharedPages.get(pageId);
      return shared ? { ...shared } : { id: pageId };
    });
  }

  #parseTags(rawTags) {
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

  #notify() {
    for (const subscriber of this.#subscribers) {
      try {
        subscriber();
      } catch (err) {
        console.error('Error in MemoryStorageAdapter subscriber:', err);
      }
    }
  }
}
