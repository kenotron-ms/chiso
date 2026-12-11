import type * as Monaco from 'monaco-editor';
import { applyMuxMonacoTheme, chisoMonacoThemeKey } from './chiso-monaco-theme.js';
import { browserStorageKey, hasBrowserStorageScope } from '../lib/browser-storage.js';

type Runtime = typeof Monaco;
let runtime: Promise<{ monaco: Runtime; stylesheet: string }> | null = null;
const styledRoots = new WeakSet<ShadowRoot | Document>();
const savedViews = new Map<string, { state: Monaco.editor.ICodeEditorViewState; line?: number }>();
const MAX_SAVED_VIEWS = 32;
const viewStorageKey = browserStorageKey('file-source-views:v1');
try {
  const saved: unknown = hasBrowserStorageScope() ? JSON.parse(sessionStorage.getItem(viewStorageKey) || '[]') : [];
  if (Array.isArray(saved)) for (const entry of saved.slice(-MAX_SAVED_VIEWS)) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !entry[1]?.state || !Array.isArray(entry[1].state.cursorState) ||
        !entry[1].state.viewState || (entry[1].line !== undefined && !Number.isSafeInteger(entry[1].line))) continue;
    savedViews.set(entry[0], entry[1]);
  }
} catch { /* Editor state still survives view changes in memory. */ }

/** Load the editor and Vite workers only when a chat opens source. */
export function loadMonaco(): Promise<{ monaco: Runtime; stylesheet: string }> {
  runtime ??= Promise.all([
    import('monaco-editor'),
    import('../../node_modules/monaco-editor/min/vs/editor/editor.main.css?inline'),
    import('../../node_modules/monaco-editor/esm/vs/editor/editor.worker.js?worker'),
    import('../../node_modules/monaco-editor/esm/vs/language/json/json.worker.js?worker'),
    import('../../node_modules/monaco-editor/esm/vs/language/css/css.worker.js?worker'),
    import('../../node_modules/monaco-editor/esm/vs/language/html/html.worker.js?worker'),
    import('../../node_modules/monaco-editor/esm/vs/language/typescript/ts.worker.js?worker'),
  ]).then(([monaco, stylesheet, editor, json, css, html, typescript]) => {
    self.MonacoEnvironment = {
      getWorker(_id: string, label: string): Worker {
        if (label === 'json') return new json.default();
        if (label === 'css' || label === 'scss' || label === 'less') return new css.default();
        if (label === 'html' || label === 'handlebars' || label === 'razor') return new html.default();
        if (label === 'typescript' || label === 'javascript') return new typescript.default();
        return new editor.default();
      },
    };
    return { monaco, stylesheet: stylesheet.default };
  });
  return runtime;
}

export function ensureMonacoStyles(root: Node, stylesheet: string): void {
  if (!(root instanceof ShadowRoot || root instanceof Document) || styledRoots.has(root)) return;
  const style = document.createElement('style');
  style.textContent = stylesheet;
  if (root instanceof ShadowRoot) root.append(style);
  else root.head.append(style);
  styledRoots.add(root);
}

/** File source surface; view state follows the caller's file scope and path. */
export class ChisoMonacoSource extends HTMLElement {
  private sourceText = '';
  private allowEditing = false;
  private targetLine?: number;
  private pendingLineRequest = false;

  set line(value: number | undefined) {
    // Citation navigation reissues the bound line after Lit updates. Preserve
    // that explicit request while the editor's lazy import is still pending.
    if (value !== this.targetLine || value === undefined) this.pendingLineRequest = false;
    else if (!this.editor) this.pendingLineRequest = true;
    this.targetLine = value;
    this.editor?.updateOptions({ renderLineHighlight: value ? 'line' : 'none' });
    this.revealLine();
  }
  get line() { return this.targetLine; }

  private revealLine() {
    const line = this.targetLine;
    if (!this.editor || !this.model || !line || line > this.model.getLineCount()) return;
    this.editor.setPosition({ lineNumber: line, column: 1 });
    this.editor.revealLineInCenter(line);
  }

  set editable(value: boolean) {
    this.allowEditing = value;
    this.editor?.updateOptions({ readOnly: !value, domReadOnly: !value });
  }
  get editable(): boolean { return this.allowEditing; }
  private filePath = '';
  private chatId = '';
  private monaco: Runtime | null = null;
  private editor: Monaco.editor.IStandaloneCodeEditor | null = null;
  private model: Monaco.editor.ITextModel | null = null;
  private themeObserver: MutationObserver | null = null;
  private themeColors = '';
  private generation = 0;
  private readonly rememberBeforePageHide = () => this.rememberView();

  set source(value: string) { if (value !== this.sourceText) { this.sourceText = value; this.syncModel(); } }
  get source() { return this.sourceText; }
  set path(value: string) { if (value !== this.filePath) { this.filePath = value; this.syncModel(); } }
  get path() { return this.filePath; }
  set scope(value: string) { if (value !== this.chatId) { this.chatId = value; this.syncModel(); } }
  get scope() { return this.chatId; }

  getSelectedText(): string {
    const selection = this.editor?.getSelection();
    return selection && this.model ? this.model.getValueInRange(selection).trim().slice(0, 600) : '';
  }

  connectedCallback(): void {
    window.addEventListener('pagehide', this.rememberBeforePageHide);
    const generation = ++this.generation;
    const host = document.createElement('div');
    host.className = 'monaco-host';
    this.replaceChildren(host);
    void loadMonaco().then(({ monaco, stylesheet }) => {
      if (!this.isConnected || generation !== this.generation) return;
      ensureMonacoStyles(this.getRootNode(), stylesheet);
      this.monaco = monaco;
      this.model = monaco.editor.createModel(this.sourceText, undefined, this.modelURI(monaco));
      this.editor = monaco.editor.create(host, {
        model: this.model,
        readOnly: !this.allowEditing,
        domReadOnly: !this.allowEditing,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        wordWrap: 'on',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 12,
        lineNumbers: 'on',
        renderLineHighlight: this.targetLine ? 'line' : 'none',
        renderLineHighlightOnlyWhenFocus: false,
        accessibilitySupport: 'auto',
      });
      this.editor.onDidChangeModelContent(() => {
        if (!this.allowEditing || !this.model) return;
        const value = this.model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true);
        if (value === this.sourceText) return;
        this.sourceText = value;
        this.dispatchEvent(new CustomEvent('source-change', { detail: value }));
      });
      this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        if (this.allowEditing) this.dispatchEvent(new Event('source-save'));
      }, '!editorReadonly');
      this.themeObserver = new MutationObserver(() => this.syncTheme());
      this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-app-mode'] });
      this.syncTheme();
      if (this.pendingLineRequest || !this.restoreView()) this.revealLine();
      this.pendingLineRequest = false;
    }).catch(() => {
      if (this.isConnected && generation === this.generation) host.textContent = 'Could not load source viewer.';
    });
  }

  disconnectedCallback(): void {
    window.removeEventListener('pagehide', this.rememberBeforePageHide);
    this.generation++;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.rememberView();
    this.editor?.dispose();
    this.editor = null;
    this.model?.dispose();
    this.model = null;
    this.monaco = null;
    this.themeColors = '';
  }

  private modelURI(monaco: Runtime): Monaco.Uri {
    const name = this.filePath.split('/').pop() || 'untitled';
    return monaco.Uri.file(`/chiso-chat/${encodeURIComponent(this.chatId)}/${encodeURIComponent(this.filePath)}/${name}`);
  }

  private rememberView(): void {
    const state = this.editor?.saveViewState();
    if (!state || !this.model) return;
    const key = this.model.uri.toString();
    savedViews.delete(key);
    savedViews.set(key, { state, line:this.targetLine });
    if (savedViews.size > MAX_SAVED_VIEWS) savedViews.delete(savedViews.keys().next().value!);
    if (hasBrowserStorageScope()) {
      try { sessionStorage.setItem(viewStorageKey, JSON.stringify([...savedViews])); }
      catch { /* Editing remains available when session storage is restricted. */ }
    }
  }

  private restoreView(): boolean {
    if (!this.editor || !this.model) return false;
    const view = savedViews.get(this.model.uri.toString());
    // A new line citation takes precedence over the previous reading position.
    if (!view || view.line !== this.targetLine) return false;
    try { this.editor.restoreViewState(view.state); return true; }
    catch { savedViews.delete(this.model.uri.toString()); return false; }
  }

  private syncModel(): void {
    const monaco = this.monaco;
    if (!monaco || !this.editor) return;
    const uri = this.modelURI(monaco);
    if (this.model?.uri.toString() !== uri.toString()) {
      this.rememberView();
      this.model?.dispose();
      this.model = monaco.editor.createModel(this.sourceText, undefined, uri);
      this.editor.setModel(this.model);
      const model = this.model;
      // Lit assigns path, source and line in the same turn. Restore only after
      // all three describe the incoming file, without retaining its old model.
      queueMicrotask(() => {
        if (this.model === model && !this.restoreView()) this.revealLine();
      });
    } else if (this.model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true) !== this.sourceText) {
      this.model.setValue(this.sourceText);
      this.revealLine();
    }
  }

  private syncTheme(): void {
    const monaco = this.monaco;
    if (!monaco) return;
    const colors = chisoMonacoThemeKey(this);
    if (colors === this.themeColors) return;
    this.themeColors = applyMuxMonacoTheme(monaco, this);
  }
}

customElements.define('chiso-monaco-source', ChisoMonacoSource);

declare global {
  interface HTMLElementTagNameMap { 'chiso-monaco-source': ChisoMonacoSource }
}
