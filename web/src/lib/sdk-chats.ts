import { browserDiagnostics } from './browser-diagnostics.js';
import { readOfflineSnapshot, writeOfflineSnapshot } from './offline-snapshots.js';
import { isMissingChat, markMissingChat, onMissingChat } from './missing-chats.js';
import { notificationFetch as fetch } from './app-notifications.js';
import { apiPath, apiPathForHost } from './base-path.js';
import { agentLibrary } from './agent-library-store.js';
import { remotesStore } from './remotes-store.js';
import { chatHost, projectHost, rememberChatHost, rememberProjectHost, remoteChatPath } from './remote-chat-routes.js';
export const SDK_HARNESSES = ['codex', 'claude', 'copilot', 'amplifier-unified', 'pi', 'opencode', 'deepseek', 'antigravity'] as const;
// Old chat records keep their original harness ID until they are migrated or archived.
export type SDKHarnessName = typeof SDK_HARNESSES[number] | 'amplifier' | 'gemini' | 'antigravity-sdk';
export function sdkHarnessLabel(harness: SDKHarnessName): string {
  return { codex:'Codex', claude:'Claude Code', copilot:'GitHub Copilot', amplifier:'Amplifier (legacy)', 'amplifier-unified':'Amplifier', pi:'Pi', opencode:'OpenCode', deepseek:'DeepSeek Harness', gemini:'Gemini CLI', antigravity:'Antigravity', 'antigravity-sdk':'Antigravity SDK (legacy)' }[harness];
}
export interface SDKChat { id: string; sideParentId?: string; purgedSideParentId?: string; remoteHost?: string; workspaceId?: string; terminalWorkspaceId?: string; projectPath: string; sourceFolders?: string[]; title: string; harness: SDKHarnessName; runtimeFlavor?: string; legacyNativeId?: string; migrationPending?: boolean; provider?: string; bundle?: string; model?: string; effort?: string; nativeId?: string; priorNativeSegments?: { harness: SDKHarnessName }[]; state: string; recoveryChecking?: boolean; createdAt: string; updatedAt?: string; lastActivity?: string; lastOutput?: string; lastTurnOutcome?: 'completed' | 'cancelled'; archived?: boolean; archiveCancellation?: 'confirmed' | 'unconfirmed' | 'no-active-turn'; pinned?: boolean; workMode?: 'local' | 'worktree'; approval?: string; goal?: string; goalState?: string; goalReason?: string; goalSummary?: string; branchPending?: boolean }
export interface SDKProject { id: string; remoteHost?: string; name: string; path: string; managedFolder?: boolean; sourceFolders?: string[]; pinned?: boolean }
export interface SDKRemoteHost { id: string; name: string; state: string }
export interface FolderListing { path: string; base: string; parent: string; folders: string[] }
class SDKChatStore {
  constructor() {
    const saved = readOfflineSnapshot<{chats:SDKChat[];projects:SDKProject[];hosts:SDKRemoteHost[]}>('chat-inventory')?.value;
    if (saved && Array.isArray(saved.chats) && Array.isArray(saved.projects) && Array.isArray(saved.hosts)) {
      this.chats = saved.chats;
      this.projects = saved.projects;
      this.remoteHosts = saved.hosts.map(host => ({...host,state:'unreachable'}));
      for (const chat of this.chats) rememberChatHost(chat.id,chat.remoteHost || '');
      for (const project of this.projects) rememberProjectHost(project.id,project.remoteHost || '');
    }
    window.addEventListener('offline', () => this.suspend());
    onMissingChat(({id,host}) => {
      this.refreshGeneration++;
      this.chats=this.chats.filter(chat=>chat.id!==id || (chat.remoteHost || '')!==host);
      for(const [key,chat] of this.archivedCache) if(chat.id===id && (chat.remoteHost || '')===host) this.archivedCache.delete(key);
      this.archiveSearchDirty=true;
      this.archiveSearchRevision++;
      this.persistInventory();
      for(const fn of this.listeners) fn();
    });
  }
  private persistInventory() {
    const saved={chats:this.chats.slice(0,200),projects:this.projects.slice(0,100),hosts:[...this.remoteHosts]};
    // Keep the navigation index small enough to coexist with a maximum-size
    // selected transcript; other read snapshots may be evicted before it.
    while(JSON.stringify(saved).length>100_000) {
      const groups=[saved.chats,saved.projects,saved.hosts].filter(rows=>rows.length);
      if(!groups.length)break;
      groups.sort((a,b)=>JSON.stringify(b).length-JSON.stringify(a).length)[0].pop();
    }
    writeOfflineSnapshot('chat-inventory',saved);
  }
  private available(chat:SDKChat) {return !isMissingChat(apiPathForHost(chat.remoteHost || '',`/api/sdk-chats/${encodeURIComponent(chat.id)}`));}
  chats: SDKChat[] = [];
  inventoryReady = false;
  remoteInventoryReady = false;
  projects: SDKProject[] = [];
  remoteHosts: SDKRemoteHost[] = [];
  archivedCount = 0;
  archiveSearchRevision = 0;
  private archiveSearchSnapshot = '';
  private archiveSearchDirty = false;
  private archivedCache = new Map<string, SDKChat>();
  private listeners = new Set<() => void>();
  private nameEvents?: EventSource;
  private remoteUnsub?: () => void;
  private refreshGeneration = 0;
  private lastResumeAt = 0;
  private reconcileArchived = false;
  private connectNameEvents() {
    this.nameEvents?.close();
    const source = new EventSource(apiPath('/api/sdk-chat-names/events'));
    this.nameEvents = source;
    source.addEventListener('agent-library',event=>{
      if(this.nameEvents!==source)return;
      try{agentLibrary.adopt(JSON.parse((event as MessageEvent).data));}catch{/* Reconnect/HTTP catch-up retains known state. */}
    });
    source.onerror=()=>{void browserDiagnostics.record({component:'chat-stream',operation:'event-source',error:'network-unavailable'});if(this.nameEvents===source&&!document.hidden)agentLibrary.connectionInterrupted();};
    source.onopen = () => {
      if (this.nameEvents === source && Date.now()-this.lastResumeAt >= 250) void this.refresh();
    };
    source.onmessage = event => {
      if (this.nameEvents !== source) return;
      try {
        const {id,purged} = JSON.parse(event.data) as {id?: string;purged?:boolean};
        if(id && purged) markMissingChat(apiPathForHost('',`/api/sdk-chats/${encodeURIComponent(id)}`));
        const chat = this.chats.find(row => row.id === id);
        if (!chat || chat.archived) {this.archiveSearchDirty = true;this.reconcileArchived=true;}
      } catch { this.archiveSearchDirty = true; }
      void this.refresh();
    };
  }
  resume() {
    if (!this.listeners.size || document.hidden || !navigator.onLine || Date.now()-this.lastResumeAt < 250) return;
    this.lastResumeAt = Date.now();
    this.reconcileArchived = true;
    this.connectNameEvents();
    void this.refresh();
  }
  suspend() {
    this.lastResumeAt = 0;
    this.nameEvents?.close();
    this.nameEvents = undefined;
    window.clearTimeout(this.refreshRetry);
    this.refreshRetry = undefined;
  }
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    if (!this.nameEvents && !document.hidden && navigator.onLine) this.connectNameEvents();
    this.remoteUnsub ??= remotesStore.subscribe(() => { void this.refresh(); });
    return () => {
      this.listeners.delete(fn);
      if (!this.listeners.size) { this.suspend(); this.remoteUnsub?.(); this.remoteUnsub = undefined; }
    };
  }
  private refreshRetry?: number;
  private refreshFlight?:Promise<void>;
  private refreshFailures = 0;
  private scheduleRefresh() {
    if (!this.listeners.size || document.hidden || !navigator.onLine || this.refreshRetry) return;
    this.refreshRetry = window.setTimeout(() => { this.refreshRetry=undefined; void this.refresh(); },Math.min(30_000,1500 * 2 ** Math.min(this.refreshFailures,5)) * (0.8 + Math.random()*0.4));
  }
  async refresh() {
    if (!navigator.onLine) return;
    if (this.refreshFlight) return this.refreshFlight;
    this.refreshFlight = this.runRefresh();
    try { await this.refreshFlight; } finally { this.refreshFlight = undefined; }
  }
  private async runRefresh() {
    const generation = this.refreshGeneration+1;
    try {
      await this.refreshCatalog();
      if (generation !== this.refreshGeneration) return;
      window.clearTimeout(this.refreshRetry);
      this.refreshRetry=undefined;
      if (this.remoteHosts.some(host => host.state === 'unreachable')) { this.refreshFailures++; this.scheduleRefresh(); }
      else this.refreshFailures = 0;
    } catch {
      // Retain the last catalog while automatic refresh and wake catch-up recover.
      if (generation === this.refreshGeneration) { this.refreshFailures++; this.scheduleRefresh(); }
    }
  }
  private async refreshCatalog() {
    const generation = ++this.refreshGeneration;
    const [response, projects, remotes] = await Promise.all([
      fetch(apiPath('/api/sdk-chats?archived=false'), undefined, {reportErrors:false}),
      fetch(apiPath('/api/sdk-projects'), undefined, {reportErrors:false}),
      fetch(apiPath('/api/remotes'), undefined, {reportErrors:false}),
    ]);
    if (!response.ok || !projects.ok) throw new Error('Chat catalog temporarily unavailable');
    const [localChats, localProjects] = await Promise.all([response.json() as Promise<SDKChat[]>, projects.json() as Promise<SDKProject[]>]);
    const remoteRows = remotes.ok ? await remotes.json() as {connected?:SDKRemoteHost[];discovered?:SDKRemoteHost[];errors?:SDKRemoteHost[]} : {};
    // Discovery and reconnection are not chat connections. Hide remote rows
    // until the daemon link is live again, including after transient drops.
    const hosts = (remoteRows.connected || []).filter(host => host.state === 'connected');
    if (generation !== this.refreshGeneration) return;
    // A connected host is not a completed remote chat inventory. Keep boot
    // restoration pending until its HTTP catalog has reconciled.
    this.remoteInventoryReady = false;
    this.remoteHosts = hosts;
    this.archivedCount = Number(response.headers.get('X-Archived-Count') || 0);
    for (const chat of localChats) this.archivedCache.delete(JSON.stringify([chat.remoteHost || '',chat.id]));
    const oldChats = this.chats;
    const oldProjects = this.projects;
    const previousChats = oldChats.filter(chat => chat.remoteHost && hosts.some(host => host.id === chat.remoteHost));
    const previousProjects = oldProjects.filter(project => project.remoteHost && hosts.some(host => host.id === project.remoteHost));
    for (const [id, chat] of this.archivedCache) {
      if (chat.remoteHost && !hosts.some(host => host.id === chat.remoteHost)) this.archivedCache.delete(id);
    }
    this.chats = [...localChats, ...this.archivedCache.values(), ...previousChats].filter(chat=>this.available(chat));
    this.projects = [...localProjects, ...previousProjects];
    for (const fn of this.listeners) fn();
    const remoteResults = await Promise.all(hosts.map(async host => {
      try {
        const [chatResponse, projectResponse] = await Promise.all([
          fetch(apiPath(remoteChatPath(host.id, '/api/sdk-chats?archived=false')), undefined, {reportErrors:false}),
          fetch(apiPath(remoteChatPath(host.id, '/api/sdk-projects')), undefined, {reportErrors:false}),
        ]);
        if (!chatResponse.ok || !projectResponse.ok) throw new Error('Remote chat backend unavailable');
        return { host:{...host, state:'connected'}, chats: await chatResponse.json() as SDKChat[], projects: await projectResponse.json() as SDKProject[], archived: Number(chatResponse.headers.get('X-Archived-Count') || 0) };
      } catch {
        return { host:{...host, state:'unreachable'}, chats: previousChats.filter(chat => chat.remoteHost === host.id), projects: previousProjects.filter(project => project.remoteHost === host.id), archived: 0 };
      }
    }));
    if (generation !== this.refreshGeneration) return;
    // Archived entries are not in the active catalog. Reconcile their cached
    // records on wake/reconnect too, including a purge missed while hidden.
    const reconcileArchived=this.reconcileArchived;
    this.reconcileArchived=false;
    if(reconcileArchived) await Promise.all([...this.archivedCache.values()].map(async chat=>{
      const host=chat.remoteHost || '';
      if(host && !remoteResults.some(result=>result.host.id===host && result.host.state==='connected')) return;
      await fetch(apiPathForHost(host,`/api/sdk-chats/${encodeURIComponent(chat.id)}`),undefined,{reportErrors:false}).catch(()=>undefined);
    }));
    if(generation!==this.refreshGeneration) {this.scheduleRefresh();return;}
    this.remoteHosts = remoteResults.map(result => result.host);
    this.archivedCount += remoteResults.reduce((sum, result) => sum + result.archived, 0);
    const archiveSnapshot = JSON.stringify({local:Number(response.headers.get('X-Archived-Count') || 0),hosts:remoteResults.map(result => [result.host.id,result.host.name,result.host.state,result.archived])});
    if (this.archiveSearchDirty || archiveSnapshot !== this.archiveSearchSnapshot) {
      this.archiveSearchRevision++;
      this.archiveSearchDirty = false;
      this.archiveSearchSnapshot = archiveSnapshot;
    }
    const activeChats = [...localChats, ...remoteResults.flatMap(result => result.chats.map(chat => ({...chat, remoteHost: result.host.id})))];
    for (const chat of activeChats) this.archivedCache.delete(JSON.stringify([chat.remoteHost || '',chat.id]));
    this.chats = [...activeChats, ...this.archivedCache.values()].filter(chat=>this.available(chat));
    this.inventoryReady = true;
    this.remoteInventoryReady = remotes.ok;
    this.projects = [...localProjects, ...remoteResults.flatMap(result => result.projects.map(project => ({...project, remoteHost: result.host.id})))];
    for (const chat of oldChats) {
      if (!this.chats.some(current => current.id === chat.id)) rememberChatHost(chat.id, '');
    }
    for (const project of oldProjects) {
      if (!this.projects.some(current => current.id === project.id)) rememberProjectHost(project.id, '');
    }
    for (const chat of this.chats) rememberChatHost(chat.id, chat.remoteHost || '');
    for (const project of this.projects) rememberProjectHost(project.id, project.remoteHost || '');
    this.persistInventory();
    for (const fn of this.listeners) fn();
  }
  async archived(page = 0, query = ''): Promise<{ chats: SDKChat[]; total: number }> {
    const size = 25;
    const sources = ['', ...this.remoteHosts.filter(host => host.state === 'connected').map(host => host.id)];
    const load = async (host: string) => {
      const rows: SDKChat[] = [];
      let total = 0;
      for (let index = 0; index <= page; index++) {
        if (index > 0 && index * size >= total) break;
        const params = new URLSearchParams({archived:'true', page:String(index), q:query});
        const response = await fetch(apiPath(remoteChatPath(host, `/api/sdk-chats?${params}`)));
        if (!response.ok) throw new Error(await response.text());
        const result = await response.json() as {chats:SDKChat[];total:number};
        total = result.total;
        rows.push(...result.chats.map(chat => ({...chat, remoteHost:host || undefined})));
      }
      return {rows,total};
    };
    const local = await load('');
    const remote = await Promise.allSettled(sources.slice(1).map(load));
    const available = [local, ...remote.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])];
    const all = available.flatMap(result => result.rows).sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    const chats = all.filter(chat=>this.available(chat)).slice(page * size, (page + 1) * size);
    for (const chat of chats) {
      this.archivedCache.delete(JSON.stringify([chat.remoteHost || '',chat.id]));
      this.archivedCache.set(JSON.stringify([chat.remoteHost || '',chat.id]),chat);
      rememberChatHost(chat.id,chat.remoteHost || '');
    }
    while (this.archivedCache.size > 75) this.archivedCache.delete(this.archivedCache.keys().next().value!);
    this.chats = [...this.chats.filter(chat => !chat.archived), ...this.archivedCache.values()];
    return {chats,total:available.reduce((sum,result) => sum + result.total,0)};
  }
  async searchArchived(query: string, signal?: AbortSignal): Promise<{chats: SDKChat[]; warnings: string[]}> {
    const connectedHosts = this.remoteHosts.filter(host => host.state === 'connected');
    const hosts = ['', ...connectedHosts.map(host => host.id)];
    const load = async (host: string): Promise<SDKChat[]> => {
      const getPage = async (page: number) => {
        const params = new URLSearchParams({archived:'true', page:String(page), q:query});
        const response = await fetch(apiPath(remoteChatPath(host, `/api/sdk-chats?${params}`)), {signal});
        if (!response.ok) throw new Error(`Archived sessions could not load (${response.status})`);
        return response.json() as Promise<{chats:SDKChat[];total:number}>;
      };
      const first = await getPage(0);
      const pages = await Promise.all(Array.from({length:Math.max(0,Math.ceil(first.total / 25)-1)},(_,index) => getPage(index+1)));
      return [first,...pages].flatMap(page => page.chats.map(chat => ({...chat,remoteHost:host || undefined})));
    };
    const results = await Promise.allSettled(hosts.map(load));
    if (signal?.aborted) throw new DOMException('Search cancelled', 'AbortError');
    if (results[0].status === 'rejected') throw results[0].reason;
    const warnings = results.slice(1).flatMap((result,index) => result.status === 'rejected' ? [`Could not search archived sessions on ${connectedHosts[index]?.name || hosts[index+1]}.`] : []);
    const chats = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
    for (const chat of chats) rememberChatHost(chat.id,chat.remoteHost || '');
    return {chats,warnings};
  }
  async create(request: { memoryExcluded?: boolean; sideParentId?: string; sideConfig?: boolean; creationId?: string; remoteHost?: string; workspaceId?: string; projectPath?: string; workMode?: 'local' | 'worktree'; harness: string; provider: string; bundle?: string; model?: string; effort?: string; useHarnessDefault?: boolean; prompt: string; attachments?: string[] }) {
    const host = request.remoteHost || (request.workspaceId ? projectHost(request.workspaceId) : '');
    let definitive = false;
    try {
      const response = await fetch(apiPath(remoteChatPath(host, '/api/sdk-chats')), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) }, {reportErrors:false});
      if (!response.ok) { definitive = response.status >= 400 && response.status < 500 && response.status !== 409; throw new Error(await response.text()); }
      const chat = {...await response.json() as SDKChat, remoteHost: host || undefined};
      rememberChatHost(chat.id, host);
      void this.refresh();
      return chat;
    } catch (error) {
      if (!definitive && request.creationId) {
        const accepted = await this.reconcileCreation(request.creationId, host).catch(() => undefined);
        if (accepted) return accepted;
        throw Object.assign(new Error('Chat creation or opening message acceptance is unconfirmed. Check status before starting another chat.'), {creationUncertain:true});
      }
      throw error;
    }
  }
  async reconcileCreation(id:string, host = ''):Promise<SDKChat | undefined> {
    // A planned identity may not exist yet; do not tombstone a creation in flight.
    const response = await globalThis.fetch(apiPath(remoteChatPath(host, `/api/sdk-chats/${encodeURIComponent(id)}`)), {cache:'no-store'});
    if (!response.ok) return undefined;
    const chat = {...await response.json() as SDKChat, remoteHost:host || undefined};
    const history = await fetch(apiPath(remoteChatPath(host, `/api/sdk-chats/${encodeURIComponent(id)}/history?view=messages`)), {cache:'no-store'}, {reportErrors:false});
    if (!history.ok) return undefined;
    const page = await history.json() as {events:{type:string;inputId?:string}[]};
    if (!page.events.some(event => event.type === 'input.accepted' && event.inputId === id + ':opening')) return undefined;
    rememberChatHost(id,host); void this.refresh(); return chat;
  }
  async rename(id: string, title: string) {
    const response = await fetch(apiPath(`/api/sdk-chats/${encodeURIComponent(id)}`), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
    if (!response.ok) throw new Error(await response.text());
    this.archiveSearchDirty = true;
    await this.refresh();
  }
  async archiveFinishedWork(scope: {projectId?:string; host?:string} | undefined, currentSession: string) {
    const hosts = scope ? [scope.host || ''] : ['', ...this.remoteHosts.filter(host => host.state === 'connected').map(host => host.id)];
    const results = await Promise.allSettled(hosts.map(async host => {
      const response = await fetch(apiPath(remoteChatPath(host, '/api/sdk-chats/archive-finished-work')), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({projectId:scope?.projectId, excludeSessionIds:currentSession && chatHost(currentSession) === host ? [currentSession] : []}),
      });
      if (!response.ok) throw new Error(await response.text());
      return await response.json() as {archived:number; skipped:Record<string,number>; failed:string[]};
    }));
    let archived = 0, failed = 0;
    const skipped:Record<string,number> = {};
    const unavailable = scope ? [] : this.remoteHosts.filter(host => host.state !== 'connected').map(host => host.name);
    results.forEach((result,index) => {
      if (result.status === 'rejected') unavailable.push(this.remoteHosts.find(host => host.id === hosts[index])?.name || 'This machine');
      else {
        archived += result.value.archived;
        failed += result.value.failed.length;
        for (const [reason,count] of Object.entries(result.value.skipped)) skipped[reason] = (skipped[reason] || 0) + count;
      }
    });
    this.archiveSearchDirty = true;
    await this.refresh();
    return {archived, failed, skipped, unavailable};
  }
  async setArchived(id: string, archived: boolean) {
    const response = await fetch(apiPath(`/api/sdk-chats/${encodeURIComponent(id)}`), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived }) });
    if (!response.ok) throw new Error(await response.text());
    this.archiveSearchDirty = true;
    await this.refresh();
  }
  async setPinned(id: string, pinned: boolean) {
    const response = await fetch(apiPath(`/api/sdk-chats/${encodeURIComponent(id)}`), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned }) });
    if (!response.ok) throw new Error(await response.text());
    this.archiveSearchDirty = true;
    await this.refresh();
  }
  async setTerminalWorkspace(id: string, terminalWorkspaceId: string) {
    const response = await fetch(apiPath(`/api/sdk-chats/${encodeURIComponent(id)}`), { method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({terminalWorkspaceId}) });
    if (!response.ok) throw new Error(await response.text());
    await this.refresh();
  }
  async useFolderProject(path: string, host = '') {
    return this.projects.find(project => !project.managedFolder && project.path === path && (project.remoteHost || '') === host)
      ?? this.createProject(path, '', [], false, false, host);
  }
  async createProject(path: string, name = '', sourceFolders: string[] = [], createFolder = false, managedFolder = false, host = '') {
    const response = await fetch(apiPath(remoteChatPath(host, '/api/sdk-projects')), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, name, sourceFolders, createFolder, managedFolder }) });
    if (!response.ok) throw new Error(await response.text());
    const project = {...await response.json() as SDKProject, remoteHost: host || undefined};
    rememberProjectHost(project.id, host);
    await this.refresh();
    return project;
  }
  async updateProject(id: string, changes: Partial<Pick<SDKProject, 'name' | 'path' | 'sourceFolders' | 'pinned'>>) {
    const response = await fetch(apiPath(`/api/sdk-projects/${encodeURIComponent(id)}`), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) });
    if (!response.ok) throw new Error(await response.text());
    if (changes.path || changes.sourceFolders) this.archiveSearchDirty = true;
    await this.refresh();
  }
  async removeProject(id: string) {
    const response = await fetch(apiPath(`/api/sdk-projects/${encodeURIComponent(id)}`), { method: 'DELETE' });
    if (!response.ok) throw new Error(await response.text());
    await this.refresh();
  }
  async moveChat(sessionId: string, projectId: string): Promise<void> {
    if (projectId && chatHost(sessionId) !== projectHost(projectId)) throw new Error('Choose a project on the same machine as this chat.');
    const response = await fetch(apiPath(`/api/sdk-chats/${encodeURIComponent(sessionId)}/project`), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId }),
    });
    if (!response.ok) throw new Error(await response.text());
    this.archiveSearchDirty = true;
    await this.refresh();
  }
  async folders(path = '', host = ''): Promise<FolderListing> {
    const response = await fetch(apiPath(remoteChatPath(host, `/api/sdk-folders${path ? `?path=${encodeURIComponent(path)}` : ''}`)));
    if (!response.ok) throw new Error(await response.text());
    return response.json() as Promise<FolderListing>;
  }
}
export const sdkChats = new SDKChatStore();
