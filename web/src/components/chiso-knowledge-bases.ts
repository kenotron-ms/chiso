import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  BookOpen,
  BookA,
  Network,
  Signpost,
  ListChecks,
  History,
  LibraryBig,
  MessagesSquare,
  FolderOpen,
  Link,
  GitFork,
  ChevronDown,
  Check,
  FileArchive,
} from "lucide";
import { icon } from "../lib/icons.js";
import { apiPath } from "../lib/base-path.js";
import { remoteChatPath } from "../lib/remote-chat-routes.js";
import { popupPresence } from "../lib/popup-presence.js";
import "../ui/button.js";
import "../ui/switch.js";
import "../ui/text-field.js";
import "../ui/select.js";
import "../ui/dialog.js";
import "../ui/menu.js";
import "./chiso-folder-picker.js";

type Lens = { id: string; name: string; purpose: string };
type KB = {
  id: string;
  name: string;
  kind: string;
  location: string;
  ref?: string;
  folder?: string;
  lens: Lens;
  version: number;
  contentRevision: number;
  requestId?: string;
  sourceChat?: string;
  paused?: boolean;
  indexing?: boolean;
};
type Draft = {
  id?: string;
  name: string;
  kind: string;
  location: string;
  ref: string;
  folder: string;
  lensId: string;
  refreshLens?: boolean;
  expected: number;
  requestId: string;
};
type Processor = {
  reason: string;
  defaultAI?: { harness: string; model?: string; provider?: string };
  runs: {
    status: string;
    targetBundle?: string;
    harness?: string;
    configuredModel?: string;
    provider?: string;
    failureKind?: string;
    attempts?: number;
    retryAt?: string;
  }[];
};
type DreamRun = {
  id: string;
  at?: string;
  bundle?: string;
  status: string;
  error?: string;
  processor?: { model: string };
  diff: { edits: { path: string; before: string; after: string }[] };
};
type Dream = {
  running?: boolean;
  enabled: boolean;
  intervalHours: number;
  provider: string;
  runs: DreamRun[];
};
const kinds = [
  { id: "local", name: "Local directory", glyph: FolderOpen },
  { id: "url", name: "URL", glyph: Link },
  { id: "github", name: "GitHub repository", glyph: GitFork },
];
const labels: Record<string, string> = {
  "project-handbook": "Handbook",
  reference: "Reference",
  "code-map": "Code map",
  "decisions-tradeoffs": "Decisions",
  "howtos-runbooks": "Runbooks",
  "lessons-postmortems": "Lessons learned",
  "research-evidence": "Research",
  "product-insights": "Customer insights",
};
const glyphs: Record<string, typeof BookOpen> = {
  "project-handbook": BookOpen,
  reference: BookA,
  "code-map": Network,
  "decisions-tradeoffs": Signpost,
  "howtos-runbooks": ListChecks,
  "lessons-postmortems": History,
  "research-evidence": LibraryBig,
  "product-insights": MessagesSquare,
};

@customElement("chiso-knowledge-bases")
export class ChisoKnowledgeBases extends LitElement {
  @property() projectId = "";
  @property() remoteHost = "";
  @state() private bases: KB[] = [];
  @state() private lenses: Lens[] = [];
  @state() private dream?: Dream;
  @state() private pending = true;
  @state() private saving = false;
  @state() private error = "";
  @state() private formError = "";
  @state() private notice = "";
  @state() private processor?: Processor;
  private editTarget?: KB;
  @state() private menu?: {
    kind: "add" | "lens";
    anchor: HTMLElement;
    kb?: KB;
  };
  @state() private draft?: Draft;
  @state() private confirming = false;
  @state() private reviewing = false;
  private generation = 0;
  private poll?: ReturnType<typeof setTimeout>;
  private dialogTrigger?: HTMLElement;

  static styles = css`
    :host {
      display: block;
      min-width: 0;
      height: 100%;
      overflow: auto;
      color: var(--ui-text);
    }
    section {
      max-width: var(--ui-page-content-width);
      margin-inline: auto;
      padding: var(--ui-space-6);
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--ui-space-5);
      padding-bottom: var(--ui-space-5);
      border-bottom: 1px solid var(--ui-border);
    }
    h2 {
      font: 600 var(--ui-text-lg)/1.3 var(--ui-font-sans);
      margin: 0;
    }
    h3 {
      font-size: var(--ui-text-lg);
      margin: 0;
    }
    table {
      width: 100%;
      table-layout: fixed;
      border-collapse: collapse;
    }
    th,
    td {
      text-align: start;
      padding: var(--ui-space-3) 0;
      border-bottom: 1px solid var(--ui-border);
      vertical-align: middle;
    }
    thead th {
      font: 500 var(--ui-text-xs)/1.4 var(--ui-font-sans);
      color: var(--ui-text-muted);
      padding-top: var(--ui-space-5);
      border: 0;
    }
    th:first-child {
      width: 47%;
      padding-inline-end: var(--ui-space-4);
    }
    .name {
      min-width: 0;
      max-width: 100%;
    }
    .name::part(button) {
      white-space: normal;
      overflow-wrap: anywhere;
      justify-content: flex-start;
      text-align: start;
    }
    .lens {
      width: 100%;
    }
    .lens::part(button) {
      width: 100%;
      white-space: normal;
      text-align: start;
      justify-content: flex-start;
      gap: var(--ui-space-3);
    }
    .lens .label {
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .source-icon {
      color: var(--ui-text-muted);
      display: flex;
      flex-shrink: 0;
    }
    .lens-icon {
      display: flex;
      color: var(--ui-accent);
      flex-shrink: 0;
    }
    .add {
      margin-top: var(--ui-space-4);
    }
    .toolbar {
      display: flex;
      gap: var(--ui-space-3);
      flex-wrap: wrap;
      align-items: center;
    }
    p {
      margin: var(--ui-space-3) 0;
      color: var(--ui-text-muted);
      font-size: var(--ui-text-sm);
      line-height: 1.5;
      overflow-wrap: anywhere;
    }
    [role="alert"] {
      color: var(--ui-danger-text);
    }
    .modal {
      display: flex;
      flex-direction: column;
      max-height: inherit;
      min-height: 0;
    }
    .modal-head {
      display: flex;
      gap: var(--ui-space-4);
      align-items: center;
      padding: var(--ui-space-6);
      border-bottom: 1px solid var(--ui-border);
    }
    .fields {
      display: grid;
      gap: var(--ui-space-5);
      padding: var(--ui-space-6);
      overflow: auto;
      min-height: 0;
    }
    chiso-folder-picker {
      --folder-list-height: 210px;
    }
    .footer {
      display: flex;
      flex-wrap: wrap;
      gap: var(--ui-space-3);
      align-items: center;
      justify-content: flex-end;
      border-top: 1px solid var(--ui-border);
      padding: var(--ui-space-5) var(--ui-space-6);
      flex-shrink: 0;
    }
    .disconnect {
      margin-inline-end: auto;
    }
    .source-location {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      margin: 0;
    }
    .branch {
      display: grid;
      gap: var(--ui-space-4);
    }
    details summary {
      color: var(--ui-text-muted);
      cursor: pointer;
      font-size: var(--ui-text-sm);
    }
    details[open] summary {
      margin-bottom: var(--ui-space-4);
    }
    .select-label {
      font-size: var(--ui-text-sm);
      font-weight: 500;
      margin: 0 0 var(--ui-space-2);
      color: var(--ui-text-muted);
    }
    .menu-copy {
      display: flex;
      flex-direction: column;
      gap: var(--ui-space-1);
      min-width: 0;
    }
    .menu-copy small {
      font-size: var(--ui-text-xs);
      font-weight: 400;
      color: var(--ui-text-muted);
      white-space: normal;
    }
    .check {
      margin-inline-start: auto;
      display: flex;
    }
    .review {
      display: grid;
      gap: var(--ui-space-4);
    }
    .review pre {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      font-size: var(--ui-text-sm);
      padding: var(--ui-space-3);
      border-inline-start: 2px solid var(--ui-border);
    }
    @media (max-width: 420px) {
      section {
        padding: var(--ui-space-4);
      }
      th:first-child {
        width: 44%;
        padding-inline-end: var(--ui-space-2);
      }
      .modal-head,
      .fields,
      .footer {
        padding: var(--ui-space-4);
      }
    }
  `;
  private get path() {
    return this.projectId
      ? `/api/sdk-projects/${encodeURIComponent(this.projectId)}/knowledge-bases`
      : "/api/sdk-knowledge-bases";
  }
  private get dreamPath() {
    return `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory-dream`;
  }
  private async api<T>(
    path: string,
    method = "GET",
    body?: object,
  ): Promise<T> {
    const response = await fetch(
      apiPath(remoteChatPath(this.remoteHost, path)),
      {
        method,
        ...(body
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : {}),
      },
    );
    if (!response.ok)
      throw new Error(
        (await response.text()).trim() || "Knowledge base request failed.",
      );
    return response.status === 204
      ? (undefined as T)
      : (response.json() as Promise<T>);
  }
  protected override updated(changes: PropertyValues) {
    if (changes.has("projectId") || changes.has("remoteHost")) void this.load();
  }
  override disconnectedCallback() {
    this.generation++;
    clearTimeout(this.poll);
    super.disconnectedCallback();
  }
  private async load() {
    const generation = ++this.generation;
    clearTimeout(this.poll);
    this.pending = true;
    this.processor = undefined;
    this.dream = undefined;
    this.error = "";
    this.draft = undefined;
    this.menu = undefined;
    this.reviewing = false;
    try {
      const [bases, config, dream, processor] = await Promise.all([
        this.api<KB[]>(this.path),
        this.api<{ lenses: Lens[] }>(this.path + "?lenses=true"),
        this.projectId
          ? this.api<Dream>(this.dreamPath)
          : Promise.resolve(undefined),
        this.projectId
          ? this.api<Processor>(
              `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory-processor`,
            )
          : Promise.resolve(undefined),
      ]);
      if (generation !== this.generation) return;
      this.bases = bases;
      this.lenses = config.lenses.filter(
        (l) =>
          l.id !== "learning-onboarding" ||
          bases.some((b) => b.lens.id === l.id),
      );
      this.dream = dream;
      this.processor = processor;
      this.pollDream();
    } catch (e) {
      if (generation === this.generation) this.error = this.message(e);
    } finally {
      if (generation === this.generation) this.pending = false;
    }
  }
  private message(e: unknown) {
    return e instanceof Error ? e.message : String(e);
  }
  private lensName(lens: Lens) {
    return labels[lens.id] || lens.name;
  }
  private sourceIcon(kind: string) {
    return (
      kinds.find((k) => k.id === kind)?.glyph ||
      (kind === "project" ? BookOpen : FileArchive)
    );
  }
  private setMenu(kind: "add" | "lens", event: Event, kb?: KB) {
    const anchor = event.currentTarget as HTMLElement;
    this.menu = this.menu?.anchor === anchor ? undefined : { kind, anchor, kb };
  }
  private async open(kind: string, event?: Event, kb?: KB) {
    this.dialogTrigger =
      (event?.currentTarget as HTMLElement) || this.menu?.anchor;
    this.menu = undefined;
    this.editTarget = kb ? { ...kb } : undefined;
    this.confirming = false;
    this.formError = "";
    this.draft = {
      id: kb?.id,
      name: kb?.name || "",
      kind,
      location: kb?.location || "",
      ref: kb?.ref || "",
      folder: kb?.folder || "",
      lensId: kb?.lens.id || "project-handbook",
      expected: kb?.version || 0,
      requestId: "",
    };
    await this.updateComplete;
    if (kind !== "local") this.renderRoot
      .querySelector<HTMLElement>("chiso-ui-text-field[name=location]")
      ?.focus();
  }
  private close() {
    if (this.saving) return;
    this.draft = undefined;
    this.confirming = false;
    this.formError = "";
    this.updateComplete.then(() => this.dialogTrigger?.focus());
  }
  private field(key: keyof Draft, event: Event) {
    this.setField(key, (event.currentTarget as HTMLInputElement).value);
  }
  private setField(key: keyof Draft, value: string) {
    if (this.draft)
      this.draft = {
        ...this.draft,
        [key]: value,
        refreshLens: key === "lensId" ? true : this.draft.refreshLens,
        requestId: "",
      };
  }
  private request(draft: Draft): Draft {
    return { ...draft, requestId: draft.requestId || crypto.randomUUID() };
  }
  private async save() {
    if (!this.draft || this.saving) return;
    const draft = this.request(this.draft),
      generation = this.generation;
    this.draft = draft;
    this.saving = true;
    this.formError = "";
    try {
      try {
        await this.api<KB>(this.path, "POST", draft);
      } catch (error) {
        const current = await this.api<KB[]>(this.path).catch(() => undefined);
        if (!current?.some((kb) => kb.requestId === draft.requestId))
          throw error;
      }
      if (generation !== this.generation) return;
      this.bases = await this.api<KB[]>(this.path);
      this.draft = undefined;
      this.notice = "Knowledge base saved.";
      this.pollDream();
      this.updateComplete.then(() => this.dialogTrigger?.focus());
    } catch (e) {
      if (generation === this.generation) this.formError = this.message(e);
    } finally {
      if (generation === this.generation) this.saving = false;
    }
  }
  private async chooseLens(kb: KB, lens: Lens) {
    const trigger = this.menu?.anchor;
    this.menu = undefined;
    if (this.saving || JSON.stringify(kb.lens) === JSON.stringify(lens)) return;
    const generation = this.generation;
    this.saving = true;
    this.error = "";
    try {
      await this.api(this.path, "POST", {
        id: kb.id,
        name: kb.name,
        kind: kb.kind,
        location: kb.location,
        ref: kb.ref || "",
        folder: kb.folder || "",
        expected: kb.version,
        lensId: lens.id,
        refreshLens: true,
        requestId: crypto.randomUUID(),
      });
      if (generation === this.generation)
        this.bases = await this.api<KB[]>(this.path);
    } catch (e) {
      if (generation === this.generation) this.error = this.message(e);
    } finally {
      if (generation === this.generation) {
        this.saving = false;
        trigger?.focus();
      }
    }
  }
  private async confirm() {
    this.confirming = true;
    this.formError = "";
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>("#keep-connected")?.focus();
  }
  private keep() {
    this.confirming = false;
    this.formError = "";
    this.updateComplete.then(() =>
      this.renderRoot.querySelector<HTMLElement>("#disconnect-source")?.focus(),
    );
  }
  private async disconnect() {
    const kb = this.editTarget;
    if (!kb || !this.confirming || this.saving) return;
    const generation = this.generation;
    this.saving = true;
    this.formError = "";
    try {
      try {
        await this.api(this.path, "DELETE", {
          id: kb.id,
          expected: kb.version,
        });
      } catch (e) {
        const current = await this.api<KB[]>(this.path).catch(() => undefined);
        if (!current || current.some((b) => b.id === kb.id)) throw e;
      }
      if (generation !== this.generation) return;
      this.bases = await this.api<KB[]>(this.path);
      this.draft = undefined;
      this.confirming = false;
      this.notice = kb.name + " disconnected.";
      this.updateComplete.then(() =>
        this.renderRoot.querySelector<HTMLElement>("#add-kb")?.focus(),
      );
    } catch (e) {
      if (generation === this.generation) this.formError = this.message(e);
    } finally {
      if (generation === this.generation) this.saving = false;
    }
  }
  private async setMeditate(enabled: boolean) {
    const generation = this.generation;
    this.saving = true;
    this.error = "";
    try {
      const dream = await this.api<Dream>(this.dreamPath, "POST", {
        action: "configure",
        enabled,
        provider: "default",
        intervalHours: this.dream?.intervalHours || 24,
      });
      if (generation === this.generation) {
        this.dream = dream;
        this.pollDream();
      }
    } catch (e) {
      if (generation === this.generation) this.error = this.message(e);
    } finally {
      if (generation === this.generation) this.saving = false;
    }
  }
  private get processingIssue() {
    if (this.processor?.reason) return this.processor.reason;
    return "";
  }

  private get meditateBusy() {
    return this.dream?.running || this.dream?.runs.some(r => r.status === "running");
  }

  private get meditateFailed() {
    const latest = this.dream?.runs[0];
    return this.dream?.enabled && !this.meditateBusy && latest &&
      this.dream.runs.some(r => r.at === latest.at && r.status === "failed");
  }

  private meditateReason(message: string) {
    if (/proposal tool was not called/i.test(message)) return "No proposal received";
    if (/invalid learning result|invalid dream page|invalid json/i.test(message)) {
      if (message.endsWith("empty response")) return "Empty response";
      if (message.endsWith("too many pages")) return "Too many edits";
      return "Unreadable response";
    }
    if (/authentication|sign in|not authenticated/i.test(message)) return "Check sign-in in AI settings";
    if (/timed out|deadline exceeded/i.test(message)) return "Request timed out";
    if (/quote does not match/i.test(message)) return "Source quote mismatch";
    return "No changes applied";
  }

  private get learningAttempt() {
    const last = this.processor?.runs[0];
    const current = this.processor?.defaultAI;
    if (!last || this.processor?.reason || !current ||
        last.harness !== current.harness ||
        (last.configuredModel || "") !== (current.model || "") ||
        last.provider !== current.provider) return;
    return last;
  }

  private learningDetails() {
    const run = this.learningAttempt;
    if (!run || (run.attempts || 0) < 2 ||
        !["model-failed", "publication-rejected", "preparation-failed"].includes(run.status)) return nothing;
    const causes: Record<string, string> = {
      authentication: "Check sign-in in AI settings",
      permission: "Check access in AI settings",
      timeout: "Request timed out",
      quota: "Provider limit reached",
      unavailable: "Agent unavailable",
      "missing-proposal": "No proposal received",
      "invalid-output": "Invalid learning response",
      "output-limit": "Response too large",
      "model-missing": "Missing model information",
      interactive: "Agent requested input",
      "missing-page": "Refreshing page context",
    };
    const reason = causes[run.failureKind || ""] ||
      (run.status === "publication-rejected" ? "Update could not be saved" :
        run.status === "preparation-failed" ? "Could not prepare learning" : "Request unsuccessful");
    return html`<details><summary>Learning activity</summary>
      <small>${run.harness} · ${reason} · ${run.attempts} attempts</small>
    </details>`;
  }

  private pollDream() {
    clearTimeout(this.poll);
    const attempt = this.learningAttempt;
    const busy = this.meditateBusy ||
      this.bases.some(b => b.indexing) || attempt?.status === "running";
    const retryAt = Date.parse(attempt?.retryAt || "");
    const retry = retryAt > 0 && attempt?.status !== "committed";
    if (
      !this.isConnected ||
      (!busy && !retry)
    )
      return;
    const generation = this.generation;
    this.poll = setTimeout(() => {
      void Promise.all([
        this.api<KB[]>(this.path),
        this.projectId
          ? this.api<Dream>(this.dreamPath)
          : Promise.resolve(undefined),
        this.projectId
          ? this.api<Processor>(
              `/api/sdk-projects/${encodeURIComponent(this.projectId)}/memory-processor`,
            )
          : Promise.resolve(undefined),
      ])
        .then(([bases, dream, processor]) => {
          if (generation !== this.generation || !this.isConnected) return;
          this.bases = bases;
          this.dream = dream;
          this.processor = processor;
          this.pollDream();
        })
        .catch(() => {
          if (generation === this.generation && this.isConnected)
            this.pollDream();
        });
    }, busy ? 5000 : Math.max(30000, Math.min(60000, retryAt - Date.now())));
  }
  private async dreamAction(action: string, runId?: string) {
    const generation = this.generation;
    this.saving = true;
    this.error = "";
    try {
      const d = await this.api<Dream>(this.dreamPath, "POST", {
        action,
        runId,
      });
      if (generation === this.generation) {
        this.dream = d;
        this.pollDream();
      }
    } catch (e) {
      if (generation === this.generation) this.error = this.message(e);
    } finally {
      if (generation === this.generation) this.saving = false;
    }
  }
  private renderMenu() {
    const menu = this.menu;
    if (!menu) return nothing;
    return html`<chiso-ui-menu
      .reference=${menu.anchor}
      .label=${menu.kind === "add" ? "Knowledge base source" : "Knowledge lens"}
      @menu-dismiss=${() => {
        this.menu = undefined;
        menu.anchor.focus();
      }}
    >
      ${
        menu.kind === "add"
          ? kinds.map(
              (k) =>
                html`<chiso-ui-menu-item @click=${() => void this.open(k.id)}
                  >${icon(k.glyph, { size: 16 })}${k.name}</chiso-ui-menu-item
                >`,
            )
          : this.lenses.map(
              (l) =>
                html`<chiso-ui-menu-item
                  @click=${() => void this.chooseLens(menu.kb!, l)}
                  ><span class="lens-icon"
                    >${icon(glyphs[l.id] || BookOpen, { size: 16 })}</span
                  ><span class="menu-copy"
                    >${this.lensName(l)}<small>${l.purpose}</small></span
                  >${JSON.stringify(l) === JSON.stringify(menu.kb?.lens) ? html`<span class="check">${icon(Check, { size: 14 })}</span>` : nothing}</chiso-ui-menu-item
                >`,
            )
      }
    </chiso-ui-menu>`;
  }
  private renderDialog() {
    const d = this.draft;
    if (!d) return nothing;
    const kb = this.editTarget,
      external = kinds.some((k) => k.id === d.kind);
    const sourceName =
      kinds.find((k) => k.id === d.kind)?.name || "knowledge base";
    const heading = this.confirming
      ? `Disconnect ${kb?.name}?`
      : `${d.id ? "Edit" : "Add"} ${d.kind === "local" ? "local directory" : sourceName}`;
    return html`<chiso-ui-dialog
      .open=${live(true)}
      size="compact"
      presentation="adaptive"
      .label=${heading}
      .dismissable=${!this.saving}
      @dismiss=${() => (this.confirming ? this.keep() : this.close())}
      ><div class="modal">
        <div class="modal-head">
          <span class="source-icon"
            >${icon(this.sourceIcon(d.kind), { size: 18 })}</span
          >
          <h3>${heading}</h3>
        </div>
        ${
          this.confirming
            ? html`<div class="fields">
                  <p>
                    This removes the connection from this project. The source
                    files stay in place.
                  </p>
                  <p class="source-location">
                    ${kb?.location || kb?.name}${kb?.ref ? ` · Ref: ${kb.ref}` : ""}${kb?.folder ? ` · Folder: ${kb.folder}` : ""}
                  </p>
                  ${this.formError ? html`<p role="alert">${this.formError}</p>` : nothing}
                </div>
                <div class="footer">
                  <chiso-ui-button
                    id="keep-connected"
                    ?disabled=${this.saving}
                    @click=${this.keep}
                    >Keep connected</chiso-ui-button
                  ><chiso-ui-button
                    ?disabled=${this.saving}
                    @click=${this.disconnect}
                    >Disconnect</chiso-ui-button
                  >
                </div>`
            : html` <div class="fields">
                  ${d.kind === "local" ? html`
                    <chiso-folder-picker
                      inline
                      .remoteHost=${this.remoteHost}
                      .value=${d.location}
                      ?inert=${this.saving}
                      @folder-selected=${(event: CustomEvent<{path: string}>) =>
                        this.setField("location", event.detail.path)}
                    ></chiso-folder-picker>
                    <small>Creates index.md if missing</small>` : nothing}
                  ${external ? html`<chiso-ui-text-field name="location" .label=${d.kind === "local" ? "Directory path" : d.kind === "url" ? "Page URL" : "Repository"} .placeholder=${d.kind === "local" ? "~/projects/handbook" : d.kind === "url" ? "https://example.org/guide" : "owner/repository"} .value=${live(d.location)} ?disabled=${this.saving} @input=${(e: Event) => this.field("location", e)}></chiso-ui-text-field>` : html`<p>${this.editTarget?.sourceChat ? (this.editTarget.paused ? "Chat learning paused" : "Learns from one chat") : d.kind === "project" ? "Knowledge learned from this project’s chats and Work." : "Imported snapshot. Its original location was not recorded."}</p>`}
                  ${
                    d.kind === "github"
                      ? html`<details ?open=${!!d.ref || !!d.folder}>
                          <summary>Branch and folder</summary>
                          <div class="branch">
                            <chiso-ui-text-field
                              name="ref"
                              label="Branch, tag, or commit"
                              placeholder="Default branch"
                              .value=${live(d.ref)}
                              ?disabled=${this.saving}
                              @input=${(e: Event) => this.field("ref", e)}
                            ></chiso-ui-text-field
                            ><chiso-ui-text-field
                              name="folder"
                              label="Folder in repository"
                              placeholder="Repository root"
                              .value=${live(d.folder)}
                              ?disabled=${this.saving}
                              @input=${(e: Event) => this.field("folder", e)}
                            ></chiso-ui-text-field>
                          </div>
                        </details>`
                      : nothing
                  }
                  <chiso-ui-text-field
                    name="name"
                    label="Knowledge base name"
                    placeholder="From source"
                    .value=${live(d.name)}
                    ?disabled=${this.saving}
                    @input=${(e: Event) => this.field("name", e)}
                  ></chiso-ui-text-field>
                  <chiso-ui-select
                    label="Lens"
                    .value=${d.lensId}
                    .options=${this.lenses.map((l) => ({ value: l.id, label: this.lensName(l) }))}
                    ?disabled=${this.saving}
                    @change=${(e: Event) => this.field("lensId", e)}
                  ></chiso-ui-select>
                  ${this.formError ? html`<p role="alert">${this.formError}</p>` : nothing}
                </div>
                <div class="footer">
                  ${d.id ? html`<chiso-ui-button id="disconnect-source" class="disconnect" variant="quiet" ?disabled=${this.saving} @click=${this.confirm}>Disconnect…</chiso-ui-button>` : nothing}<chiso-ui-button
                    variant="quiet"
                    ?disabled=${this.saving}
                    @click=${this.close}
                    >Cancel</chiso-ui-button
                  ><chiso-ui-button
                    variant="primary"
                    ?disabled=${this.saving || (d.kind === "local" && !d.location.trim())}
                    @click=${this.save}
                    >${this.saving ? "Saving…" : d.id ? "Save changes" : "Add"}</chiso-ui-button
                  >
                </div>`
        }
      </div></chiso-ui-dialog
    >`;
  }
  private renderReview() {
    if (!this.reviewing) return nothing;
    const prose = (text: string) =>
      text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim();
    return html`<chiso-ui-dialog
      .open=${live(true)}
      size=${this.dream?.runs.some(r => r.diff.edits?.length) ? "wide" : "compact"}
      presentation="adaptive"
      label="Meditate activity"
      .dismissable=${!this.saving}
      @dismiss=${() => {
        this.reviewing = false;
      }}
      ><div class="modal">
        <div class="modal-head"><h3>Meditate activity</h3></div>
        <div class="fields review">
          ${this.dream?.runs.map(
            (r) =>
              html`<details>
                <summary>
                  ${this.bases.find((b) => b.id === r.bundle)?.name || "Project knowledge"}
                  · ${r.status.replaceAll("-", " ")}
                </summary>
                ${r.error ? html`<p>${this.meditateReason(r.error)}</p>` : nothing}${r.diff.edits?.map(
                  (e) =>
                    html`<details>
                      <summary>${e.path}</summary>
                      <p>Before</p>
                      <pre>${prose(e.before)}</pre>
                      <p>After</p>
                      <pre>${prose(e.after)}</pre>
                    </details>`,
                )}${r.status === "ready" ? html`<chiso-ui-button ?disabled=${this.saving} @click=${() => this.dreamAction("promote", r.id)}>Apply suggestions</chiso-ui-button>` : r.status === "promoted" ? html`<chiso-ui-button ?disabled=${this.saving} @click=${() => this.dreamAction("rollback", r.id)}>Roll back changes</chiso-ui-button>` : nothing}
              </details>`,
          )}
        </div>
        <div class="footer">
          <chiso-ui-button
            variant="quiet"
            ?disabled=${this.saving || !this.dream?.enabled || this.meditateBusy}
            @click=${() => this.dreamAction("run")}
            >${this.meditateBusy ? "Meditating…" : this.meditateFailed ? "Retry Meditate" : "Meditate now"}</chiso-ui-button
          ><chiso-ui-button
            @click=${() => {
              this.reviewing = false;
            }}
            >Close</chiso-ui-button
          >
        </div>
      </div></chiso-ui-dialog
    >`;
  }
  override render() {
    return html`<section aria-label="Knowledge bases">
        <header>
          <h2>${this.projectId ? "Project memory" : "Knowledge bases"}</h2>
          ${this.projectId ? html`<chiso-ui-switch label="Meditate" .checked=${live(this.dream?.enabled ?? false)} ?disabled=${this.pending || this.saving} @change=${(e: Event) => void this.setMeditate((e.currentTarget as HTMLInputElement).checked)}></chiso-ui-switch>` : nothing}
        </header>
        ${
          this.error || this.processingIssue
            ? html`<p role="alert">${this.error || this.processingIssue}</p>
                <chiso-ui-button variant="quiet" @click=${this.load}
                  >Reload</chiso-ui-button
                >`
            : nothing
        }
        ${
          this.pending
            ? html`<p role="status">Loading knowledge bases…</p>`
            : html`<table>
                  <thead>
                    <tr>
                      <th>Knowledge base</th>
                      <th>Lens</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${this.bases.map(
                      (b) =>
                        html`<tr>
                          <th scope="row">
                            <chiso-ui-button
                              class="name"
                              variant="quiet"
                              ?disabled=${this.saving}
                              .accessibleLabel=${"Edit " + b.name}
                              @click=${(e: Event) => this.open(b.kind, e, b)}
                              ><span class="source-icon"
                                >${icon(this.sourceIcon(b.kind), { size: 16 })}</span
                              >${b.name}</chiso-ui-button
                            >
                          </th>
                          <td>
                            <chiso-ui-button
                              class="lens"
                              haspopup="menu"
                              expandable
                              .expanded=${this.menu?.kb?.id === b.id}
                              ?disabled=${this.saving}
                              .accessibleLabel=${"Lens for " + b.name}
                              @click=${(e: Event) => this.setMenu("lens", e, b)}
                              ><span class="lens-icon"
                                >${icon(glyphs[b.lens.id] || BookOpen, { size: 16 })}</span
                              ><span class="label"
                                >${this.lensName(b.lens)}</span
                              >${icon(ChevronDown, { size: 12 })}</chiso-ui-button
                            >
                          </td>
                        </tr>`,
                    )}
                  </tbody>
                </table>
                ${!this.bases.length ? html`<p>No knowledge bases connected.</p>` : nothing}`
        }
        ${this.learningDetails()}
        <div class="toolbar">
          <chiso-ui-button
            id="add-kb"
            class="add"
            size="small"
            haspopup="menu"
            expandable
            .expanded=${this.menu?.kind === "add"}
            ?disabled=${this.pending || this.saving}
            @click=${(e: Event) => this.setMenu("add", e)}
            >Add knowledge base
            ${icon(ChevronDown, { size: 12 })}</chiso-ui-button
          >${
            this.projectId &&
            this.dream?.runs.some(r => r.status === "ready" || r.status === "promoted" || r.status === "failed")
              ? html`<chiso-ui-button
                  size="small"
                  variant="quiet"
                  @click=${() => {
                    this.reviewing = true;
                  }}
                  >${this.dream?.runs.some(r => r.status === "ready") ? "Review suggestions" : "Meditate activity"}</chiso-ui-button
                >`
              : nothing
          }
        </div>
        ${this.notice ? html`<p role="status">${this.notice}</p>` : nothing}
      </section>
      ${popupPresence(this.renderMenu())}${popupPresence(this.renderDialog())}${popupPresence(this.renderReview())}`;
  }
}
declare global {
  interface HTMLElementTagNameMap {
    "chiso-knowledge-bases": ChisoKnowledgeBases;
  }
}
