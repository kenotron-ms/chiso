import { NotificationErrors } from '../lib/notification-errors.js';
import { LitElement, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import '../ui/button.js';
import { parseMarkdown, type MdSegment } from '../lib/markdown-stream.js';
import { renderSegments } from '../lib/markdown-view.js';
import { browserStorageKey, hasBrowserStorageScope } from '../lib/browser-storage.js';

const SEGMENTS_PER_CHUNK = 32;
const CHUNKS_PER_BATCH = 4;
const WORKER_THRESHOLD = 128 * 1024;
type ReadingPosition = { chunk: number; block: number; offset: number; renderedChunks: number; atEnd: boolean };
const readingPositions = new Map<string, ReadingPosition>();
const MAX_READING_POSITIONS = 8;
const readingStorageKey = browserStorageKey('markdown-reading-positions:v1');
try {
  const saved: unknown = hasBrowserStorageScope() ? JSON.parse(sessionStorage.getItem(readingStorageKey) || '[]') : [];
  if (Array.isArray(saved)) for (const entry of saved.slice(-MAX_READING_POSITIONS)) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !entry[1]) continue;
    const position = entry[1] as Partial<ReadingPosition>;
    if (![position.chunk, position.block, position.renderedChunks].every(value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
        typeof position.offset !== 'number' || !Number.isFinite(position.offset) || typeof position.atEnd !== 'boolean') continue;
    readingPositions.set(entry[0], position as ReadingPosition);
  }
} catch { /* Position restoration remains available in memory. */ }

@customElement('chiso-markdown-chunk')
class ChisoMarkdownChunk extends LitElement {
  @property({ attribute:false }) segments: MdSegment[] = [];
  override createRenderRoot() { return this; }

  override render() { return renderSegments(this.segments); }
}

/** A file preview keeps its own render state so utility chrome updates never rebuild it. */
@customElement('chiso-markdown-document')
export class ChisoMarkdownDocument extends LitElement {
  private readonly notificationErrors = new NotificationErrors(this);
  @property({ attribute:false }) source = '';
  @property() name = '';
  @property({ attribute:false }) viewKey = '';
  private chunks: MdSegment[][] = [];
  private visibleChunks = 0;
  private parsing = false;
  private error = '';
  private worker?: Worker;
  private observer?: IntersectionObserver;
  private visibilityObserver?: IntersectionObserver;
  private readonly observedChunks = new Set<Element>();
  private scrollRoot?: HTMLElement;
  private resizeObserver?: ResizeObserver;
  private rootWidth = 0;
  private rootHeight = 0;
  private rootHidden = false;
  private captureFrame = 0;
  private positionKey = '';
  private position?: ReadingPosition;
  private pendingPosition?: ReadingPosition;
  private restoringPosition = false;
  private viewEpoch = 0;

  override createRenderRoot() { return this; }

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener('pagehide', this.rememberBeforePageHide);
    if (this.parsing && !this.worker && this.source) { this.parseSource(); this.requestUpdate(); }
    // Reattaching the same document need not trigger a Lit update.
    void this.updateComplete.then(() => this.observeDocument());
  }

  override disconnectedCallback() {
    window.removeEventListener('pagehide', this.rememberBeforePageHide);
    this.rememberPosition();
    this.scrollRoot?.removeEventListener('scroll', this.scheduleCapture);
    this.scrollRoot = undefined;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    cancelAnimationFrame(this.captureFrame);
    this.captureFrame = 0;
    this.viewEpoch++;
    this.restoringPosition = false;
    this.worker?.terminate();
    this.worker = undefined;
    this.observer?.disconnect();
    this.observer = undefined;
    this.resetChunkVisibility();
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: Map<PropertyKey, unknown>) {
    if (changed.has('source') || changed.has('viewKey')) {
      this.capturePosition();
      this.rememberPosition();
      this.positionKey = this.viewKey;
      this.position = this.pendingPosition = readingPositions.get(this.positionKey);
      this.viewEpoch++;
      this.restoringPosition = false;
      this.parseSource();
    }
  }

  private parseSource() {
    this.worker?.terminate();
    this.worker = undefined;
    this.observer?.disconnect();
    this.observer = undefined;
    this.resetChunkVisibility();
    this.chunks = [];
    this.visibleChunks = 0;
    this.error = '';
    const source = this.source;
    if (!source) { this.parsing = false; return; }
    this.parsing = true;
    if (source.length < WORKER_THRESHOLD) {
      try { this.acceptSegments(parseMarkdown(source)); }
      catch (error) { this.fail(error); }
      return;
    }
    let worker: Worker;
    try { worker = new Worker(new URL('../lib/markdown-document-worker.ts', import.meta.url), { type:'module' }); }
    catch (error) { this.fail(error); return; }
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<{ segments?: MdSegment[]; error?: string }>) => {
      if (this.worker !== worker || this.source !== source) return;
      worker.terminate();
      this.worker = undefined;
      if (event.data.error) this.fail(event.data.error);
      else this.acceptSegments(event.data.segments || []);
    };
    worker.onerror = () => {
      if (this.worker !== worker) return;
      worker.terminate();
      this.worker = undefined;
      this.fail('Markdown parsing failed');
    };
    try { worker.postMessage({ source }); }
    catch (error) { worker.terminate(); this.worker = undefined; this.fail(error); }
  }

  private acceptSegments(segments: MdSegment[]) {
    this.chunks = [];
    for (let i = 0; i < segments.length; i += SEGMENTS_PER_CHUNK)
      this.chunks.push(segments.slice(i, i + SEGMENTS_PER_CHUNK));
    this.visibleChunks = Math.min(Math.max(CHUNKS_PER_BATCH, this.pendingPosition?.renderedChunks || 0), this.chunks.length);
    this.parsing = false;
    this.requestUpdate();
  }

  private fail(error: unknown) {
    this.error = error instanceof Error ? error.message : String(error);
    this.parsing = false;
    this.requestUpdate();
  }

  private showMore() {
    if (this.visibleChunks >= this.chunks.length) return;
    this.visibleChunks = Math.min(this.chunks.length, this.visibleChunks + CHUNKS_PER_BATCH);
    this.requestUpdate();
  }

  private resetChunkVisibility() {
    this.visibilityObserver?.disconnect();
    this.visibilityObserver = undefined;
    this.observedChunks.clear();
  }

  private rememberPosition() {
    if (!this.positionKey || !this.position) return;
    readingPositions.delete(this.positionKey);
    readingPositions.set(this.positionKey, this.position);
    if (readingPositions.size > MAX_READING_POSITIONS) readingPositions.delete(readingPositions.keys().next().value!);
    if (hasBrowserStorageScope()) {
      try { sessionStorage.setItem(readingStorageKey, JSON.stringify([...readingPositions])); }
      catch { /* Storage restrictions must not interrupt reading or editing. */ }
    }
  }

  private readonly rememberBeforePageHide = () => { this.capturePosition(); this.rememberPosition(); };

  private readonly scheduleCapture = () => {
    if (this.captureFrame) return;
    this.captureFrame = requestAnimationFrame(() => { this.captureFrame = 0; this.capturePosition(); });
  };

  private capturePosition() {
    const root = this.scrollRoot;
    if (!root || !this.isConnected || this.parsing || this.restoringPosition || !root.clientHeight ||
        root.clientWidth !== this.rootWidth || root.clientHeight !== this.rootHeight) return;
    const chunks = this.querySelectorAll<HTMLElement>('chiso-markdown-chunk');
    if (!chunks.length) return;
    const top = root.getBoundingClientRect().top;
    // Find the first visible chunk without walking a large document's blocks.
    let low = 0, high = chunks.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (chunks[middle].getBoundingClientRect().bottom <= top) low = middle + 1;
      else high = middle;
    }
    for (let index = low; index < chunks.length; index++) {
      if (chunks[index].getBoundingClientRect().top >= top + root.clientHeight) break;
      const blocks = Array.from(chunks[index].children);
      const block = blocks.findIndex(element => {
        const rect = element.getBoundingClientRect();
        return rect.height > 0 && rect.bottom > top;
      });
      if (block < 0) continue;
      this.position = { chunk:index, block, offset:blocks[block].getBoundingClientRect().top - top,
        renderedChunks:this.visibleChunks, atEnd:root.scrollTop + root.clientHeight >= root.scrollHeight - 2 };
      return;
    }
  }

  private restorePosition(position: ReadingPosition) {
    const root = this.scrollRoot;
    const chunk = this.querySelectorAll<HTMLElement>('chiso-markdown-chunk')[position.chunk];
    if (!root?.clientHeight || !chunk) return;
    // Lay out only the saved anchor's chunk, including after a lazy reattach.
    chunk.setAttribute('data-preview-visible', '');
    const block = chunk.children[position.block] || chunk.lastElementChild;
    if (!block) return;
    const epoch = this.viewEpoch;
    this.restoringPosition = true;
    const align = () => {
      if (!this.isConnected || epoch !== this.viewEpoch || root !== this.scrollRoot) return false;
      root.scrollTop += block.getBoundingClientRect().top - root.getBoundingClientRect().top - position.offset;
      if (position.atEnd) root.scrollTop = root.scrollHeight - root.clientHeight;
      return true;
    };
    align();
    // Nearby chunks replace intrinsic placeholder heights as the observer
    // activates them. Keep the anchor until that first layout has settled.
    requestAnimationFrame(() => {
      if (!align()) return;
      requestAnimationFrame(() => {
        if (!align()) return;
        this.restoringPosition = false;
        this.scheduleCapture();
      });
    });
  }

  private observeScrollRoot() {
    const root = this.closest<HTMLElement>('.viewer-body') || undefined;
    if (root === this.scrollRoot) return;
    this.scrollRoot?.removeEventListener('scroll', this.scheduleCapture);
    this.resizeObserver?.disconnect();
    this.scrollRoot = root;
    if (!root) return;
    this.rootWidth = root.clientWidth;
    this.rootHeight = root.clientHeight;
    root.addEventListener('scroll', this.scheduleCapture, {passive:true});
    this.resizeObserver = new ResizeObserver(() => {
      if (!root.clientWidth || !root.clientHeight) { this.rootHidden = true; return; }
      const changed = this.rootHidden || root.clientWidth !== this.rootWidth || root.clientHeight !== this.rootHeight;
      this.rootHidden = false;
      this.rootWidth = root.clientWidth;
      this.rootHeight = root.clientHeight;
      if (changed && this.position && !this.restoringPosition) this.restorePosition(this.position);
      this.scheduleCapture();
    });
    this.resizeObserver.observe(root);
  }

  private observeChunkVisibility() {
    this.visibilityObserver ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        // WKWebView can retain skipped descendants after the utility crosses
        // its compact layout boundary. Keep chunks near the actual scrollport
        // laid out; distant chunks still use the browser's rendering deferral.
        entry.target.toggleAttribute('data-preview-visible', entry.isIntersecting);
      }
      this.scheduleCapture();
    }, { root:this.closest('.viewer-body'), rootMargin:'600px' });
    for (const chunk of this.querySelectorAll('chiso-markdown-chunk')) {
      if (this.observedChunks.has(chunk)) continue;
      this.observedChunks.add(chunk);
      this.visibilityObserver.observe(chunk);
    }
  }

  private observeDocument() {
    if (!this.isConnected) return;
    this.observeScrollRoot();
    this.observeChunkVisibility();
    if (this.pendingPosition && !this.parsing && !this.restoringPosition) {
      const position = this.pendingPosition, epoch = this.viewEpoch;
      this.restoringPosition = true;
      void Promise.all(Array.from(this.querySelectorAll<ChisoMarkdownChunk>('chiso-markdown-chunk'), chunk => chunk.updateComplete)).then(() => {
        if (!this.isConnected || epoch !== this.viewEpoch) return;
        this.pendingPosition = undefined;
        this.restoringPosition = false;
        this.restorePosition(position);
      });
    }
    this.observer?.disconnect();
    const more = this.querySelector<HTMLElement>('.markdown-more');
    if (!more) return;
    this.observer ??= new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) this.showMore();
    }, { root:this.closest('.viewer-body'), rootMargin:'600px' });
    this.observer.observe(more);
  }

  override updated() { this.observeDocument(); }

  override render() {
    return html`
      ${this.parsing ? html`<div class="sandbox-note" role="status">Preparing Markdown preview…</div>` : nothing}
      ${this.error ? html`<div class="sandbox-note" role="alert">Preview unavailable: ${this.error}. View source to read this file.</div>` : nothing}
      <article class="document-view" aria-label=${`Preview of ${this.name}`}>
        ${repeat(this.chunks.slice(0, this.visibleChunks), chunk => chunk[0]?.key, chunk => html`<chiso-markdown-chunk .segments=${chunk}></chiso-markdown-chunk>`)}
      </article>
      ${this.visibleChunks < this.chunks.length ? html`<div class="markdown-more"><chiso-ui-button size="small" variant="secondary" @click=${() => this.showMore()}>Show more Markdown</chiso-ui-button></div>` : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'chiso-markdown-document': ChisoMarkdownDocument;
    'chiso-markdown-chunk': ChisoMarkdownChunk;
  }
}
