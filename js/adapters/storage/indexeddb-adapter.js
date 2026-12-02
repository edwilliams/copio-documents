import { StoragePort } from './storage-port.js';
import { store as defaultStore, persister as defaultPersister } from '../../core/store.js';
import { createMergeableStore } from '../../lib/tinybase.6.5.2.js';
import { createMergeableIndexedDbPersister } from './indexeddb-persister.js';
import { randomId } from '../../utils/utils.js';

/**
 * IndexedDbStorageAdapter — TinyBase IndexedDB implementation of StoragePort (CPO-033 / CPO-096).
 *
 * Wraps TinyBase and IndexedDbPersister behind the StoragePort contract, ensuring
 * existing database data ('copio-db') is preserved while decoupling canonical page
 * records into a shared 'pages' table so multiple collections can reference the
 * same underlying page/blob without duplication.
 */
export class IndexedDbStorageAdapter extends StoragePort {
  #store = null;
  #persister = null;
  #dbName = 'copio-db';
  #isCustom = false;
  #initPromise = null;

  /**
   * @param {Object} [options]
   * @param {any} [options.store] - Optional TinyBase store instance
   * @param {any} [options.persister] - Optional TinyBase persister instance
   * @param {string} [options.dbName] - Custom IndexedDB database name
   */
  constructor(options = {}) {
    super();

    if (options.dbName && options.dbName !== 'copio-db') {
      this.#dbName = options.dbName;
      this.#store = options.store || createMergeableStore();
      if (!this.#store.hasTable('docs')) this.#store.setTable('docs', {});
      if (!this.#store.hasTable('pages')) this.#store.setTable('pages', {});
      this.#persister = options.persister || createMergeableIndexedDbPersister(this.#store, this.#dbName);
      this.#isCustom = true;
    } else {
      this.#store = options.store || defaultStore;
      if (!this.#store.hasTable('docs')) this.#store.setTable('docs', {});
      if (!this.#store.hasTable('pages')) this.#store.setTable('pages', {});
      this.#persister = options.persister || defaultPersister;
      this.#dbName = 'copio-db';
    }
  }

  get store() {
    return this.#store;
  }

  get persister() {
    return this.#persister;
  }

  /**
   * @returns {Promise<{ kind: string, persistent: boolean }>}
   */
  async init() {
    if (this.#initPromise) {
      return this.#initPromise;
    }

    this.#initPromise = (async () => {
      if (this.#isCustom) {
        await this.#persister.load();
        this.#persister.startAutoLoad();
        this.#persister.startAutoSave();
      } else {
        // Load stored data from IndexedDB once per adapter instance
        await this.#persister.load();
      }

      return {
        kind: 'indexeddb',
        persistent: true,
      };
    })();

    return this.#initPromise;
  }

  /**
   * Returns list of all stored documents synchronously from the TinyBase cache.
   * @returns {Array<{ id: string, name: string, pages: any[], tags: string[] }>}
   */
  listDocsSync() {
    const table = this.#store.getTable('docs');
    return Object.entries(table || {}).map(([id, row]) => ({
      id,
      name: row.name || '',
      pages: this.#hydratePages(this.#parsePages(row.pages)),
      tags: this.#parseTags(row.tags),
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
   * Retrieves a document by its ID synchronously from the TinyBase cache.
   * @param {string} id
   * @returns {{ id: string, name: string, pages: any[], tags: string[] } | null}
   */
  getDocSync(id) {
    if (!this.#store.hasRow('docs', id)) {
      return null;
    }

    const row = this.#store.getRow('docs', id);
    return {
      id,
      name: row.name || '',
      pages: this.#hydratePages(this.#parsePages(row.pages)),
      tags: this.#parseTags(row.tags),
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
   * Saves or updates a document.
   * Canonical page records are stored once in the 'pages' table and referenced by ID
   * in the 'docs' row so shared pages never duplicate image/markdown payloads.
   * @param {string} id
   * @param {import('./storage-port.js').DocRow} doc
   * @returns {Promise<void>}
   */
  async saveDoc(id, doc) {
    if (!id) throw new Error('Cannot save document without an ID');

    const rawPages = Array.isArray(doc.pages)
      ? doc.pages
      : this.#parsePages(doc.pages);

    const existingRow = this.#store.hasRow('docs', id) ? this.#store.getRow('docs', id) : null;
    const tags =
      doc.tags !== undefined
        ? this.#parseTags(doc.tags)
        : this.#parseTags(existingRow?.tags);

    const refs = [];

    const write = () => {
      for (const entry of rawPages) {
        if (!entry || typeof entry !== 'object') continue;
        const pageId = entry.id || entry.pageId || randomId();

        if (this.#isReferenceOnly(entry)) {
          // Reference-only entry: keep existing canonical record if present, otherwise store minimal stub
          if (!this.#store.hasRow('pages', pageId)) {
            this.#store.setRow('pages', pageId, {
              data: JSON.stringify({ id: pageId }),
            });
          }
        } else {
          const cleanPage = { ...entry, id: pageId };
          delete cleanPage.$ref;
          delete cleanPage.pageId;
          this.#store.setRow('pages', pageId, {
            data: JSON.stringify(cleanPage),
          });
        }

        refs.push({ id: pageId, $ref: true });
      }

      this.#store.setRow('docs', id, {
        name: doc.name || '',
        pages: JSON.stringify(refs),
        tags: JSON.stringify(tags),
      });
    };

    if (typeof this.#store.transaction === 'function') {
      this.#store.transaction(write);
    } else {
      write();
    }
  }

  /**
   * Deletes a document.
   * @param {string} id
   * @returns {Promise<void>}
   */
  async deleteDoc(id) {
    this.#store.delRow('docs', id);
  }

  /**
   * Returns all canonical shared page records synchronously.
   * @returns {Array<any>}
   */
  listSharedPagesSync() {
    const table = this.#store.getTable('pages') || {};
    const result = [];
    for (const [pageId, row] of Object.entries(table)) {
      const parsed = this.#parsePageRow(pageId, row);
      if (parsed) result.push(parsed);
    }
    return result;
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
    if (!pageId || !this.#store.hasRow('pages', pageId)) return null;
    return this.#parsePageRow(pageId, this.#store.getRow('pages', pageId));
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
   * Saves or updates a canonical shared page record in the 'pages' table.
   * @param {string} pageId
   * @param {Record<string, any>} pageData
   * @returns {Promise<void>}
   */
  async saveSharedPage(pageId, pageData) {
    if (!pageId) throw new Error('Cannot save shared page without an ID');
    const cleanPage = { ...pageData, id: pageId };
    delete cleanPage.$ref;
    delete cleanPage.pageId;
    this.#store.setRow('pages', pageId, {
      data: JSON.stringify(cleanPage),
    });
  }

  /**
   * Deletes a canonical shared page record from the 'pages' table.
   * @param {string} pageId
   * @returns {Promise<void>}
   */
  async deleteSharedPage(pageId) {
    if (!pageId) return;
    if (this.#store.hasRow('pages', pageId)) {
      this.#store.delRow('pages', pageId);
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
    const doc = await this.getDoc(docId);
    if (!doc) throw new Error(`Document ${docId} not found`);

    const idx = doc.pages.findIndex((p) => p.id === pageId);
    if (idx >= 0) {
      if (typeof blobOrData === 'object' && blobOrData !== null && !(blobOrData instanceof Blob)) {
        doc.pages[idx] = { ...doc.pages[idx], ...blobOrData };
      } else {
        doc.pages[idx] = { ...doc.pages[idx], src: blobOrData };
      }
    } else {
      const pageObj =
        typeof blobOrData === 'object' && blobOrData !== null && !(blobOrData instanceof Blob)
          ? { id: pageId, ...blobOrData }
          : { id: pageId, src: blobOrData };
      doc.pages.push(pageObj);
    }

    await this.saveDoc(docId, doc);
  }

  /**
   * Retrieves page data.
   * @param {string} docId
   * @param {string} pageId
   * @returns {Promise<any>}
   */
  async getPage(docId, pageId) {
    const shared = this.getSharedPageSync(pageId);
    if (shared) return shared.src ?? shared;

    const doc = await this.getDoc(docId);
    if (!doc) return null;
    const page = doc.pages.find((p) => p.id === pageId);
    return page ? (page.src ?? page) : null;
  }

  /**
   * Removes a page from a document and deletes the shared record only if unreferenced.
   * @param {string} docId
   * @param {string} pageId
   * @returns {Promise<void>}
   */
  async deletePage(docId, pageId) {
    const doc = await this.getDoc(docId);
    if (doc) {
      const filtered = doc.pages.filter((p) => p.id !== pageId);
      if (filtered.length !== doc.pages.length) {
        doc.pages = filtered;
        await this.saveDoc(docId, doc);
      }
    }

    // Only delete from shared 'pages' table if no other document references pageId
    if (!this.#isPageReferenced(pageId)) {
      await this.deleteSharedPage(pageId);
    }
  }

  /**
   * Subscribes to document and shared page changes via TinyBase table listeners.
   * @param {() => void} cb
   * @returns {() => void} Unsubscribe function
   */
  subscribe(cb) {
    const docsListenerId = this.#store.addTableListener('docs', cb);
    const pagesListenerId = this.#store.addTableListener('pages', cb);
    return () => {
      this.#store.delListener(docsListenerId);
      this.#store.delListener(pagesListenerId);
    };
  }

  #isPageReferenced(pageId) {
    const table = this.#store.getTable('docs') || {};
    for (const row of Object.values(table)) {
      const entries = this.#parsePages(row.pages);
      if (entries.some((e) => (e?.id || e?.pageId) === pageId)) {
        return true;
      }
    }
    return false;
  }

  #isReferenceOnly(entry) {
    if (entry.$ref === true) return true;
    const keys = Object.keys(entry).filter((k) => k !== 'id' && k !== 'pageId' && k !== '$ref');
    return keys.length === 0 && this.#store.hasRow('pages', entry.id || entry.pageId);
  }

  #hydratePages(rawEntries) {
    const hydrated = [];
    for (const entry of rawEntries) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.$ref === true || (entry.pageId && entry.src === undefined && entry.content === undefined)) {
        const pageId = entry.id || entry.pageId;
        const shared = this.getSharedPageSync(pageId);
        if (shared) {
          hydrated.push(shared);
        } else if (pageId) {
          hydrated.push({ id: pageId });
        }
      } else {
        // Legacy inline page object
        hydrated.push({ ...entry });
      }
    }
    return hydrated;
  }

  #parsePageRow(pageId, row) {
    if (!row) return null;
    if (typeof row.data === 'string') {
      try {
        const parsed = JSON.parse(row.data);
        return { ...parsed, id: parsed.id || pageId };
      } catch {
        return { id: pageId };
      }
    }
    if (typeof row.data === 'object' && row.data !== null) {
      return { ...row.data, id: row.data.id || pageId };
    }
    return { ...row, id: row.id || pageId };
  }

  #parsePages(rawPages) {
    if (Array.isArray(rawPages)) return rawPages;
    if (typeof rawPages === 'string') {
      try {
        return JSON.parse(rawPages);
      } catch {
        return [];
      }
    }
    return [];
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
}
