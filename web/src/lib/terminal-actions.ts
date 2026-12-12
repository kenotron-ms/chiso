import type { ILink, ITerminalAddon, Terminal } from '@xterm/xterm';

interface AndroidTerminalBridge {
  openLink?(url: string): boolean;
  showTerminalSelection?(payload: string): void;
}
interface CellPosition { start: number; end: number; row: number; col: number; width: number }
interface LogicalLine { startRow: number; endRow: number; text: string; cells: CellPosition[] }
interface TextRange { start: number; end: number; text: string }

function androidBridge(): AndroidTerminalBridge | undefined {
  return (window as Window & { muxtermNative?: AndroidTerminalBridge }).muxtermNative;
}

// Keep the existing HTTP(S) link rules, but inspect the complete wrapped line.
// The default addon limits its search window and opens an empty window first.
const urlPattern = /(https?|HTTPS?):[/]{2}[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/g;

function linksIn(text: string): TextRange[] {
  return [...text.matchAll(urlPattern)].flatMap(match => {
    try {
      const url = new URL(match[0]);
      return url.host && ['http:', 'https:'].includes(url.protocol)
        ? [{ start: match.index!, end: match.index! + match[0].length, text: match[0] }] : [];
    } catch { return []; }
  });
}

function logicalLine(term: Terminal, row: number): LogicalLine {
  const buffer = term.buffer.active;
  let startRow = Math.max(0, Math.min(row, buffer.length - 1));
  while (startRow > 0 && buffer.getLine(startRow)?.isWrapped) startRow--;
  let endRow = startRow;
  while (buffer.getLine(endRow + 1)?.isWrapped) endRow++;
  let text = '';
  const cells: CellPosition[] = [];
  const cell = buffer.getNullCell();
  for (let y = startRow; y <= endRow; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    for (let x = 0; x < line.length; x++) {
      line.getCell(x, cell);
      const width = cell.getWidth();
      if (!width) continue;
      const chars = cell.getChars();
      // A wide character wrapping onto the next row leaves a padding cell.
      if (!chars && x === term.cols - 1 && y < endRow && buffer.getLine(y + 1)?.getCell(0)?.getWidth() === 2) continue;
      const start = text.length;
      text += chars || ' ';
      cells.push({ start, end: text.length, row: y, col: x, width });
    }
  }
  text = text.trimEnd();
  return { startRow, endRow, text, cells: cells.filter(cell => cell.start < text.length) };
}

function cellsFor(line: LogicalLine, range: TextRange) {
  const first = line.cells.find(cell => cell.end > range.start);
  const last = [...line.cells].reverse().find(cell => cell.start < range.end);
  return first && last ? { first, last } : undefined;
}

function openLink(value: string): void {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !url.host) return;
  } catch { return; }
  const native = androidBridge();
  if (typeof native?.openLink === 'function' && native.openLink(value)) return;
  window.open(value, '_blank', 'noopener,noreferrer');
}

/** Shared by workspace terminals and official agent setup/output terminals. */
export class TerminalActionsAddon implements ITerminalAddon {
  private term?: Terminal;
  private controller = new AbortController();
  private provider?: { dispose(): void };
  private holdTimer?: ReturnType<typeof setTimeout>;
  private openTimer?: ReturnType<typeof setTimeout>;
  private down?: { x: number; y: number; url?: string };
  private lastTap?: { x: number; y: number; at: number };
  private suppressClickUntil = 0;
  private lastPointerTouch = false;

  constructor(private readonly host: HTMLElement) {}

  activate(term: Terminal): void {
    this.term = term;
    const activate = (event: MouseEvent, url: string): void => {
      event.preventDefault();
      if (performance.now() < this.suppressClickUntil) return;
      if (this.lastPointerTouch && typeof androidBridge()?.showTerminalSelection === 'function') {
        // Distinguish a tap from a double tap before handing off to Android.
        clearTimeout(this.openTimer);
        this.openTimer = setTimeout(() => openLink(url), 350);
      } else openLink(url);
    };
    term.options.linkHandler = { activate };
    this.provider = term.registerLinkProvider({
      provideLinks: (row, callback) => {
        const line = logicalLine(term, row - 1);
        const links: ILink[] = [];
        for (const range of linksIn(line.text)) {
          const cells = cellsFor(line, range);
          if (!cells) continue;
          links.push({ text: range.text, activate, range: {
            start: { x: cells.first.col + 1, y: cells.first.row + 1 },
            end: { x: cells.last.col + cells.last.width, y: cells.last.row + 1 },
          } });
        }
        callback(links);
      },
    });
    const options = { capture: true, signal: this.controller.signal };
    this.host.addEventListener('pointerdown', event => {
      this.lastPointerTouch = event.pointerType === 'touch';
      if (!this.lastPointerTouch || typeof androidBridge()?.showTerminalSelection !== 'function') return;
      clearTimeout(this.holdTimer);
      if (!event.isPrimary) { this.down = undefined; this.lastTap = undefined; return; }
      clearTimeout(this.openTimer);
      const url = this.target(event.clientX, event.clientY)?.link?.text;
      this.down = { x: event.clientX, y: event.clientY, url };
      // Focusing xterm opens the keyboard and resizes the PTY before a second
      // tap. Handle URL taps ourselves so the original wrapped link survives.
      if (url) event.preventDefault();
      const previous = this.lastTap;
      if (previous && performance.now() - previous.at < 350 && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < 24) {
        event.preventDefault();
        event.stopPropagation();
        this.present(event.clientX, event.clientY);
        this.lastTap = undefined;
      } else {
        this.holdTimer = setTimeout(() => this.present(event.clientX, event.clientY), 500);
      }
    }, options);
    this.host.addEventListener('pointermove', event => {
      if (this.down && Math.hypot(event.clientX - this.down.x, event.clientY - this.down.y) > 10) {
        clearTimeout(this.holdTimer);
        this.down = undefined;
        this.lastTap = undefined;
      }
    }, options);
    this.host.addEventListener('pointerup', event => {
      clearTimeout(this.holdTimer);
      if (this.down && performance.now() >= this.suppressClickUntil) {
        this.lastTap = { x: event.clientX, y: event.clientY, at: performance.now() };
        const url = this.down.url;
        if (url) {
          event.preventDefault();
          this.suppressClickUntil = performance.now() + 800;
          this.openTimer = setTimeout(() => openLink(url), 350);
        }
      }
      this.down = undefined;
    }, options);
    this.host.addEventListener('pointercancel', () => {
      clearTimeout(this.holdTimer);
      this.down = undefined;
      this.lastTap = undefined;
    }, options);
    this.host.addEventListener('click', event => {
      if (performance.now() >= this.suppressClickUntil) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, options);
    this.host.addEventListener('contextmenu', event => {
      if (typeof androidBridge()?.showTerminalSelection !== 'function') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (performance.now() >= this.suppressClickUntil) this.present(event.clientX, event.clientY);
    }, options);
  }

  private target(x: number, y: number) {
    const term = this.term;
    const screen = term?.element?.querySelector('.xterm-screen');
    if (!term || !screen) return;
    const rect = screen.getBoundingClientRect();
    if (!rect.width || !rect.height || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return;
    const col = Math.min(term.cols - 1, Math.floor((x - rect.left) * term.cols / rect.width));
    const row = term.buffer.active.viewportY + Math.min(term.rows - 1, Math.floor((y - rect.top) * term.rows / rect.height));
    const line = logicalLine(term, row);
    const position = line.cells.find(cell => cell.row === row && cell.col <= col && cell.col + cell.width > col);
    if (!position) return;
    const link = linksIn(line.text).find(range => range.start <= position.start && range.end > position.start);
    return { term, line, position, link };
  }

  private present(x: number, y: number): void {
    if (typeof androidBridge()?.showTerminalSelection !== 'function') return;
    const target = this.target(x, y);
    if (!target) return;
    const { term, line, position, link } = target;
    const word = [...line.text.matchAll(/\S+/g)].find(match => match.index! <= position.start && match.index! + match[0].length > position.start);
    const range = link || (word ? { start: word.index!, end: word.index! + word[0].length, text: word[0] } : undefined);
    if (!range) return;
    const cells = cellsFor(line, range);
    if (!cells) return;
    clearTimeout(this.holdTimer);
    clearTimeout(this.openTimer);
    this.suppressClickUntil = performance.now() + 800;
    this.lastTap = undefined;
    term.select(cells.first.col, cells.first.row, (cells.last.row - cells.first.row) * term.cols + cells.last.col + cells.last.width - cells.first.col);

    // Native text handles can extend through surrounding logical lines. Soft
    // wraps have no inserted newline, so Copy preserves a complete URL.
    let startRow = Math.max(0, line.startRow - 80);
    while (startRow > 0 && term.buffer.active.getLine(startRow)?.isWrapped) startRow--;
    const endRow = Math.min(term.buffer.active.length - 1, line.endRow + 80);
    let text = '', offset = 0;
    for (let current = startRow; current <= endRow;) {
      const block = logicalLine(term, current);
      if (block.startRow === line.startRow) offset = text.length;
      text += block.text + '\n';
      current = block.endRow + 1;
    }
    androidBridge()!.showTerminalSelection!(JSON.stringify({
      text, start: offset + range.start, end: offset + range.end, url: link?.text || '',
      x: x / window.innerWidth, y: y / window.innerHeight,
    }));
  }

  dispose(): void {
    clearTimeout(this.holdTimer);
    clearTimeout(this.openTimer);
    this.controller.abort();
    this.provider?.dispose();
  }
}
