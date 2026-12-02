import { expect } from '@esm-bundle/chai';
import { createMergeableStore } from '../js/lib/tinybase.6.5.2.js';
import { IndexedDbStorageAdapter } from '../js/adapters/storage/indexeddb-adapter.js';
import { MemoryStorageAdapter } from '../js/adapters/storage/memory-adapter.js';
import { DocRepository } from '../js/services/doc-repository.js';
import { exportDocumentAsPdf } from '../js/services/export-utils.js';
import '../js/routes/library/copio-library-picker-dialog.js';
import '../js/routes/doc/copio-images.js';
import '../js/routes/home/copio-row.js';
import '../js/components/copio-tag-input.js';
import '../js/components/copio-app.js';

function createSamplePngDataUrl() {
  const canvas = document.createElement('canvas');
  canvas.width = 40;
  canvas.height = 40;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0284c7';
  ctx.fillRect(0, 0, 40, 40);
  return canvas.toDataURL('image/png');
}

describe('CPO-096: Multi-collection page reuse & tagging', () => {
  describe('Shared page pool & single-blob storage (IndexedDbStorageAdapter)', () => {
    it('adds a captured image and Markdown note to 3 collections while storing only 1 underlying record each', async () => {
      const dbName = `test-cpo096-reuse-${Date.now()}`;
      const store = createMergeableStore('device-a');
      const adapter = new IndexedDbStorageAdapter({ store, dbName });
      const repo = new DocRepository(adapter);
      await repo.init();

      const imageSrc = createSamplePngDataUrl();
      const sharedImg = {
        id: 'chord-chart-1',
        type: 'image',
        name: 'G Major Chords',
        src: imageSrc,
        originalSrc: imageSrc,
        ocrText: 'G Major Chord Chart',
        edits: { crop: null, rotation: 0, filter: 'none' },
      };
      const sharedNote = {
        id: 'practice-note-1',
        type: 'markdown',
        name: 'Warmup Routine',
        content: '# Warmup\n\nPlay chromatic scales for 5 minutes.',
      };

      await repo.createDoc('Student Alice', [sharedImg, sharedNote], {
        tags: ['guitar', 'beginner'],
      });
      const col2 = await repo.createDoc('Student Bob', [], { tags: ['guitar', 'intermediate'] });
      const col3 = await repo.createDoc('Student Cara', [], { tags: ['guitar'] });

      const res2a = await repo.addExistingPageToDoc(col2.id, sharedImg.id);
      const res2b = await repo.addExistingPageToDoc(col2.id, sharedNote.id);
      const res3a = await repo.addExistingPageToDoc(col3.id, sharedImg.id);
      const res3b = await repo.addExistingPageToDoc(col3.id, sharedNote.id);

      expect(res2a.added).to.be.true;
      expect(res2b.added).to.be.true;
      expect(res3a.added).to.be.true;
      expect(res3b.added).to.be.true;

      // Duplicate add to same collection is a no-op
      const dup = await repo.addExistingPageToDoc(col3.id, sharedImg.id);
      expect(dup.added).to.be.false;

      // Underlying 'pages' table stores ONLY 1 record for the image and 1 for the note
      const pagesTable = store.getTable('pages');
      expect(Object.keys(pagesTable).sort()).to.deep.equal(['chord-chart-1', 'practice-note-1']);

      // 'docs' table stores lightweight references only — no duplicated image base64
      const docsJson = JSON.stringify(store.getTable('docs'));
      expect(docsJson).to.not.include(imageSrc);
      expect(docsJson).to.not.include('chromatic scales');

      // Reference counts and collection lookup
      expect(repo.getPageRefCount('chord-chart-1')).to.equal(3);
      expect(repo.getPageCollections('chord-chart-1').map((c) => c.name).sort()).to.deep.equal([
        'Student Alice',
        'Student Bob',
        'Student Cara',
      ]);

      // Persist to IndexedDB and reload into a brand-new store
      await adapter.persister.save();
      adapter.persister.destroy();

      const reloadedStore = createMergeableStore('device-a-reloaded');
      const reloadedAdapter = new IndexedDbStorageAdapter({ store: reloadedStore, dbName });
      const reloadedRepo = new DocRepository(reloadedAdapter);
      await reloadedRepo.init();

      expect(Object.keys(reloadedStore.getTable('pages')).sort()).to.deep.equal([
        'chord-chart-1',
        'practice-note-1',
      ]);
      const fetchedCol3 = await reloadedRepo.getDoc(col3.id);
      expect(fetchedCol3.pages).to.have.lengthOf(2);
      expect(fetchedCol3.pages[0].src).to.equal(imageSrc);
      expect(fetchedCol3.pages[1].content).to.include('chromatic scales');
      expect(fetchedCol3.tags).to.deep.equal(['guitar']);

      reloadedAdapter.persister.destroy();
    });
  });

  describe('Global edits, forking, and reference-counted deletion', () => {
    let repo;
    let adapter;

    beforeEach(async () => {
      adapter = new MemoryStorageAdapter();
      repo = new DocRepository(adapter);
      await repo.init();
    });

    it('applies non-forked edits globally and isolates forked edits to a single collection', async () => {
      const note = { id: 'shared-note', type: 'markdown', name: 'Scales', content: 'v1' };
      const colA = await repo.createDoc('Lesson A', [note]);
      const colB = await repo.createDoc('Lesson B', []);
      const colC = await repo.createDoc('Lesson C', []);
      await repo.addExistingPageToDoc(colB.id, note.id);
      await repo.addExistingPageToDoc(colC.id, note.id);

      // Global edit applies to all 3 collections
      await repo.updatePage(colA.id, note.id, { content: 'v2-global' });
      expect((await repo.getDoc(colA.id)).pages[0].content).to.equal('v2-global');
      expect((await repo.getDoc(colB.id)).pages[0].content).to.equal('v2-global');
      expect((await repo.getDoc(colC.id)).pages[0].content).to.equal('v2-global');

      // Forked edit applies ONLY to Lesson B
      const forked = await repo.updatePage(
        colB.id,
        note.id,
        { content: 'v3-bob-only' },
        { fork: true },
      );
      expect(forked.id).to.not.equal(note.id);
      expect((await repo.getDoc(colB.id)).pages[0].id).to.equal(forked.id);
      expect((await repo.getDoc(colB.id)).pages[0].content).to.equal('v3-bob-only');

      // Lesson A and Lesson C still share the original page
      expect((await repo.getDoc(colA.id)).pages[0].content).to.equal('v2-global');
      expect((await repo.getDoc(colC.id)).pages[0].content).to.equal('v2-global');
      expect(repo.getPageRefCount(note.id)).to.equal(2);
      expect(repo.getPageRefCount(forked.id)).to.equal(1);
    });

    it('preserves shared pages when one collection removes them and GCs when last reference is removed', async () => {
      const page = { id: 'p-shared', type: 'image', src: 'data:image/png;base64,abc' };
      const colA = await repo.createDoc('Col A', [page]);
      const colB = await repo.createDoc('Col B', []);
      await repo.addExistingPageToDoc(colB.id, page.id);

      // Delete from Col A -> Col B still has it and pool still holds it
      await repo.deletePage(colA.id, page.id, { soft: false });
      expect((await repo.getDoc(colA.id)).pages).to.have.lengthOf(0);
      expect((await repo.getDoc(colB.id)).pages).to.have.lengthOf(1);
      expect(adapter.getSharedPageSync(page.id)).to.exist;

      // Delete Col B -> last reference gone, pool GC removes the orphan record
      await repo.deleteDoc(colB.id, { soft: false });
      expect(adapter.getSharedPageSync(page.id)).to.be.null;
    });
  });

  describe('Searchable PDF export with shared pages', () => {
    it('exports a collection containing shared scanned image + OCR text + Markdown note to PDF', async () => {
      const adapter = new MemoryStorageAdapter();
      const repo = new DocRepository(adapter);
      await repo.init();

      const imgSrc = createSamplePngDataUrl();
      const col1 = await repo.createDoc('Master Library', [
        {
          id: 'shared-scan',
          type: 'image',
          name: 'Chord Sheet',
          src: imgSrc,
          originalSrc: imgSrc,
          ocrText: 'C Major G Major Am F',
        },
        {
          id: 'shared-md',
          type: 'markdown',
          name: 'Homework',
          content: '# Practice\n\nPractice transitions slowly.',
        },
      ]);
      const col2 = await repo.createDoc('Student Packet', []);
      await repo.addExistingPageToDoc(col2.id, 'shared-scan');
      await repo.addExistingPageToDoc(col2.id, 'shared-md');

      const packet = await repo.getDoc(col2.id);
      const pdfBlob = await exportDocumentAsPdf(packet.name, packet.pages, {
        download: false,
        showProgress: false,
      });

      expect(pdfBlob).to.be.instanceOf(Blob);
      expect(pdfBlob.type).to.equal('application/pdf');
      expect(pdfBlob.size).to.be.greaterThan(500);

      const header = await pdfBlob.slice(0, 5).text();
      expect(header).to.equal('%PDF-');
      expect(col1.id).to.not.equal(col2.id);
    });
  });

  describe('P2P workspace sync preserves shared page references without duplicating blobs', () => {
    it('transfers 3 collections sharing 1 large page with only 1 copy of the blob in the CRDT payload', async () => {
      const storeA = createMergeableStore('peer-a');
      const storeB = createMergeableStore('peer-b');
      const repoA = new DocRepository(
        new IndexedDbStorageAdapter({ store: storeA, dbName: `sync-a-${Date.now()}` }),
      );
      const repoB = new DocRepository(
        new IndexedDbStorageAdapter({ store: storeB, dbName: `sync-b-${Date.now()}` }),
      );

      const uniqueBlobMarker = 'UNIQUE_SHARED_BLOB_PAYLOAD_' + 'Z'.repeat(2048);
      const sharedImg = {
        id: 'shared-blob-1',
        type: 'image',
        name: 'Reference Sheet',
        src: `data:image/jpeg;base64,${uniqueBlobMarker}`,
      };

      await repoA.createDoc('Class 1', [sharedImg], { tags: ['music', 'term1'] });
      const c2 = await repoA.createDoc('Class 2', [], { tags: ['music'] });
      const c3 = await repoA.createDoc('Class 3', [], { tags: ['music'] });
      await repoA.addExistingPageToDoc(c2.id, sharedImg.id);
      await repoA.addExistingPageToDoc(c3.id, sharedImg.id);

      const payload = await repoA.getSyncPayload();
      expect(payload.type).to.equal('mergeable');

      // Verify blob marker appears ONLY ONCE in the serialized wire payload
      const wireJson = JSON.stringify(payload);
      const occurrences = wireJson.split(uniqueBlobMarker).length - 1;
      expect(occurrences).to.equal(1);

      // Import into Device B
      const result = await repoB.importSyncPayload(payload);
      expect(result.added).to.equal(3);

      // Device B has all 3 collections, tags, and only 1 page record in 'pages' table
      expect(Object.keys(storeB.getTable('pages'))).to.deep.equal(['shared-blob-1']);
      expect(repoB.getPageRefCount('shared-blob-1')).to.equal(3);
      const bClass2 = await repoB.getDoc(c2.id);
      expect(bClass2.pages[0].src).to.equal(sharedImg.src);
      expect(bClass2.tags).to.deep.equal(['music']);

      repoA.adapter.persister.destroy();
      repoB.adapter.persister.destroy();
    });
  });

  describe('Tagging API & UI Components', () => {
    let fixture;

    beforeEach(() => {
      fixture = document.createElement('div');
      document.body.appendChild(fixture);
    });

    afterEach(() => {
      fixture.remove();
    });

    it('manages tags and filters collections by tag', async () => {
      const repo = new DocRepository(new MemoryStorageAdapter());
      const d1 = await repo.createDoc('Alice Lesson', [], { tags: ['guitar', 'beginner'] });
      const d2 = await repo.createDoc('Bob Lesson', [], { tags: ['piano'] });

      await repo.addDocTag(d2.id, 'Beginner');
      expect(repo.listAllTags()).to.deep.equal(['beginner', 'guitar', 'piano']);
      expect(repo.listDocsByTag('beginner').map((d) => d.id).sort()).to.deep.equal(
        [d1.id, d2.id].sort(),
      );

      await repo.removeDocTag(d1.id, 'beginner');
      expect((await repo.getDoc(d1.id)).tags).to.deep.equal(['guitar']);
    });

    it('renders shared badge without Make Copy menu item in <copio-images>', async () => {
      const imagesEl = document.createElement('copio-images');
      fixture.appendChild(imagesEl);

      imagesEl.sharedCounts = { 'p-1': 3 };
      imagesEl.images = [
        { id: 'p-1', type: 'markdown', name: 'Shared Note', content: 'Hello' },
      ];

      const badge = imagesEl.shadowRoot.querySelector('.shared-badge');
      expect(badge).to.exist;
      expect(badge.textContent).to.include('Shared · 3');
      expect(imagesEl.shadowRoot.querySelector('sl-menu-item[value="fork"]')).to.be.null;
    });

    it('creates removable tag pills inside <copio-tag-input> and removes them on × click', async () => {
      const tagInput = document.createElement('copio-tag-input');
      tagInput.tags = ['guitar'];
      fixture.appendChild(tagInput);
      await tagInput.updateComplete;

      let pills = tagInput.shadowRoot.querySelectorAll('.tag-pill');
      expect(pills).to.have.lengthOf(1);
      expect(pills[0].dataset.tag).to.equal('guitar');

      const input = tagInput.shadowRoot.querySelector('.tag-text-input');
      input.value = 'chords';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await tagInput.updateComplete;

      expect(tagInput.tags).to.deep.equal(['guitar', 'chords']);
      pills = tagInput.shadowRoot.querySelectorAll('.tag-pill');
      expect(pills).to.have.lengthOf(2);

      // Remove 'guitar' pill by clicking its × button
      const removeBtn = pills[0].querySelector('.tag-pill-remove');
      removeBtn.click();
      await tagInput.updateComplete;

      expect(tagInput.tags).to.deep.equal(['chords']);
      expect(tagInput.shadowRoot.querySelectorAll('.tag-pill')).to.have.lengthOf(1);
    });

    it('selects and emits library pages from <copio-library-picker-dialog>', async () => {
      const picker = document.createElement('copio-library-picker-dialog');
      fixture.appendChild(picker);

      const page1 = { id: 'lib-1', type: 'markdown', name: 'Chord Progression', content: 'G C D' };
      const page2 = { id: 'lib-2', type: 'markdown', name: 'Already Added', content: 'Am' };

      await picker.open({
        items: [
          { id: 'lib-1', page: page1, refCount: 2, collections: [{ id: 'd1', name: 'Alice' }] },
          { id: 'lib-2', page: page2, refCount: 1, collections: [{ id: 'd2', name: 'Bob' }] },
        ],
        excludePageIds: ['lib-2'],
      });

      let selectedDetail = null;
      picker.addEventListener('library:select-pages', (e) => {
        selectedDetail = e.detail;
      });

      const card1 = picker.shadowRoot.querySelector('[data-page-id="lib-1"]');
      card1.click();
      await picker.updateComplete;

      const confirmBtn = picker.shadowRoot.querySelector('.confirm-library-btn');
      confirmBtn.click();

      expect(selectedDetail).to.exist;
      expect(selectedDetail.pages).to.have.lengthOf(1);
      expect(selectedDetail.pages[0].id).to.equal('lib-1');
    });

    it('displays tags on <copio-row> and dispatches filter and tag-change events', async () => {
      const row = document.createElement('copio-row');
      row.setAttribute('id', 'doc-tags-1');
      row.name = 'Guitar Packet';
      row.pages = [];
      row.tags = ['guitar', 'scales'];
      fixture.appendChild(row);
      await row.updateComplete;

      const tagEls = row.shadowRoot.querySelectorAll('.doc-tag');
      expect(tagEls).to.have.lengthOf(2);

      let filterDetail = null;
      row.addEventListener('doc:filter-tag', (e) => {
        filterDetail = e.detail;
      });
      tagEls[0].click();
      expect(filterDetail).to.deep.equal({ tag: 'guitar' });

      let tagsChangeDetail = null;
      row.addEventListener('doc:tags-change', (e) => {
        tagsChangeDetail = e.detail;
      });
      row.startEditTags();
      await row.updateComplete;
      const tagInput = row.shadowRoot.querySelector('.tags-input');
      expect(tagInput).to.exist;
      await tagInput.updateComplete;

      // Remove 'scales' via pill × and add 'alice'
      const scalesPill = tagInput.shadowRoot.querySelector('.tag-pill[data-tag="scales"]');
      scalesPill.querySelector('.tag-pill-remove').click();
      await tagInput.updateComplete;

      const textInput = tagInput.shadowRoot.querySelector('.tag-text-input');
      textInput.value = 'chords, alice';
      textInput.dispatchEvent(new Event('input', { bubbles: true }));
      await tagInput.updateComplete;

      row.commitEditTags();
      expect(tagsChangeDetail).to.deep.equal({
        id: 'doc-tags-1',
        tags: ['guitar', 'chords', 'alice'],
      });
    });
  });
});
