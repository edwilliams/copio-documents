import { expect } from '@esm-bundle/chai';
import { setAssetBase } from '../vendor/copio-sdk/cdn.js';
import '../js/components/copio-header.js';
import '../js/routes/doc/copio-carousel.js';
import '../js/routes/doc/copio-images.js';
import '../js/routes/add-edit/copio-add-edit-dialog.js';
import '../js/routes/handoff/copio-handoff-dialog.js';
import '../js/components/copio-app.js';
import { docRepository } from '../js/services/doc-repository.js';
import { router } from '../js/core/router.js';

setAssetBase(new URL('../vendor/copio-sdk/', import.meta.url).href);

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

describe('CPO-095 — Scan with Phone (<copio-handoff>) Integration', () => {
  afterEach(() => {
    window.history.replaceState({}, '', window.location.pathname);
    document.querySelectorAll('copio-header, copio-carousel, copio-handoff-dialog, copio-app').forEach((el) => el.remove());
  });

  it('exposes "Scan with Phone" alongside "Link another device" in <copio-header>', async () => {
    const header = document.createElement('copio-header');
    document.body.appendChild(header);
    await header.updateComplete;

    const scanItem = header.shadowRoot.querySelector('sl-menu-item[value="scan-with-phone"]');
    const linkItem = header.shadowRoot.querySelector('sl-menu-item[value="link-device"]');
    expect(scanItem).to.exist;
    expect(linkItem).to.exist;

    let fired = false;
    header.addEventListener('header:scan-with-phone', () => {
      fired = true;
    });

    const menu = header.shadowRoot.querySelector('sl-menu');
    menu.dispatchEvent(new CustomEvent('sl-select', { detail: { item: scanItem } }));
    expect(fired).to.be.true;
  });

  it('exposes "Scan with Phone" in <copio-carousel> and dispatches doc:scan-with-phone with doc info', async () => {
    const carousel = document.createElement('copio-carousel');
    carousel.docId = 'doc-123';
    carousel.docName = 'Guitar Lesson 1';
    carousel.images = [{ id: 'p1', type: 'image', src: SAMPLE_PNG_DATA_URL, name: 'Page 1' }];
    document.body.appendChild(carousel);
    await carousel.updateComplete;

    const btn = carousel.shadowRoot.querySelector('.handoff-btn');
    expect(btn).to.exist;

    let eventDetail = null;
    carousel.addEventListener('doc:scan-with-phone', (e) => {
      eventDetail = e.detail;
    });

    btn.click();
    expect(eventDetail).to.deep.equal({ docId: 'doc-123', docName: 'Guitar Lesson 1' });
  });

  it('normalizes blob URLs to data URLs and deduplicates pages in <copio-handoff-dialog>', async () => {
    const dialog = document.createElement('copio-handoff-dialog');
    dialog.docId = 'doc-abc';
    dialog.docName = 'Chord Sheet';
    dialog.transport = 'loopback';
    document.body.appendChild(dialog);
    await dialog.updateComplete;

    const handoffEl = dialog.querySelector('copio-handoff');
    expect(handoffEl).to.exist;

    const addedEvents = [];
    const completeEvents = [];
    dialog.addEventListener('handoff:page-added', (e) => addedEvents.push(e.detail));
    dialog.addEventListener('handoff:complete', (e) => completeEvents.push(e.detail));

    const blob = new Blob(['fake-image-bytes'], { type: 'image/png' });
    const blobUrl = URL.createObjectURL(blob);

    try {
      handoffEl.dispatchEvent(
        new CustomEvent('copio:page-added', {
          bubbles: true,
          composed: true,
          detail: {
            page: {
              id: 'handoff-p1',
              src: blobUrl,
              blob,
              label: 'Phone Page 1',
            },
          },
        }),
      );

      const gotAdded = await waitFor(() => addedEvents.length === 1);
      expect(gotAdded).to.be.true;
      expect(addedEvents[0].docId).to.equal('doc-abc');
      expect(addedEvents[0].page.id).to.equal('handoff-p1');
      expect(addedEvents[0].page.src).to.match(/^data:image\/png;base64,/);

      // Firing scan-complete with the same page ID should not duplicate it
      handoffEl.dispatchEvent(
        new CustomEvent('copio:scan-complete', {
          bubbles: true,
          composed: true,
          detail: {
            pages: [{ id: 'handoff-p1', src: blobUrl, blob }],
          },
        }),
      );

      const gotComplete = await waitFor(() => completeEvents.length === 1);
      expect(gotComplete).to.be.true;
      expect(completeEvents[0].pages).to.have.lengthOf(0);
      expect(completeEvents[0].totalReceived).to.equal(1);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  });

  it('appends pages from <copio-handoff> directly into an open document in <copio-app>', async () => {
    await docRepository.init();
    const docId = `handoff-open-${Date.now()}`;
    await docRepository.saveDoc(docId, {
      name: 'Lesson Notes',
      pages: [{ id: 'existing-p1', type: 'image', src: SAMPLE_PNG_DATA_URL, originalSrc: SAMPLE_PNG_DATA_URL, name: 'Page 1' }],
    });

    const app = document.createElement('copio-app');
    document.body.appendChild(app);
    await app.updateComplete;
    await waitFor(() => Boolean(app.docsData[docId]));

    // Open the document in carousel view
    router.navigate(`/doc/${docId}`);
    await waitFor(() => app.showCarousel === true);

    // Open handoff dialog targeting this open doc
    app.openHandoffDialog({ docId, docName: 'Lesson Notes', mode: 'doc', transport: 'loopback' });
    await app.updateComplete;

    const handoffDialog = app.querySelector('copio-handoff-dialog');
    expect(handoffDialog).to.exist;
    await handoffDialog.updateComplete;

    const handoffEl = handoffDialog.querySelector('copio-handoff');
    expect(handoffEl).to.exist;

    handoffEl.dispatchEvent(
      new CustomEvent('copio:page-added', {
        bubbles: true,
        composed: true,
        detail: {
          page: {
            id: 'phone-p2',
            src: SAMPLE_PNG_DATA_URL,
            label: 'Page 2 (Phone)',
          },
        },
      }),
    );

    const saved = await waitFor(() => (docRepository.getDocSync(docId)?.pages?.length || 0) === 2);
    expect(saved).to.be.true;

    const updatedDoc = docRepository.getDocSync(docId);
    expect(updatedDoc.pages.map((p) => p.id)).to.deep.equal(['existing-p1', 'phone-p2']);

    const carousel = app.querySelector('copio-carousel');
    expect(carousel.images).to.have.lengthOf(2);

    // Cleanup
    await docRepository.deleteDoc(docId);
  });

  it('activates mobile handoff sender mode when URL hash contains #copio-handoff=', async () => {
    window.location.hash = '#copio-handoff=test-token-123';
    const app = document.createElement('copio-app');
    document.body.appendChild(app);
    await app.updateComplete;

    const overlayShown = await waitFor(() => Boolean(app.querySelector('.mobile-handoff-overlay')));
    expect(overlayShown).to.be.true;

    const mobileScanner = app.querySelector('.mobile-handoff-scanner');
    expect(mobileScanner).to.exist;
    expect(mobileScanner.getAttribute('handoff')).to.equal('#copio-handoff=test-token-123');

    app.closeMobileHandoff();
    await app.updateComplete;
    expect(app.querySelector('.mobile-handoff-overlay')).to.be.null;
  });
});
