import { notificationFetch as fetch } from './app-notifications.js';
import { apiPath } from './base-path.js';
import { remoteChatPath } from './remote-chat-routes.js';
import { offlineStorageKey } from './offline-scope.js';
import type { WorkReference } from './chat-markdown-policy.js';
import type { WorkStep } from '../components/work-plan.js';

export type WorkSnapshot = Omit<WorkReference,'remoteHost'|'reference'> & {
  reference?:string; revision?:number; plan?:WorkStep[]; planRevision?:number;
  createdBy?:{kind:string;sessionId?:string;scope?:string}; sessionIds?:string[];
  readiness?:string; heldByHuman?:boolean; goalRevision?:number; goalFiledRevision?:number; goalApprovedRevision?:number;
  needsHuman?:boolean; blockedReason?:string; progress?:string; nextAction?:string; outcome?:string; updatedAt?:string; createdAt?:string;
  dispatch?:{state:string;detail?:string;sessionId?:string};
};
type Listener = (items:readonly WorkSnapshot[] | undefined, fresh:boolean, namespace:string) => void;
type Scope = {host:string; key:string; listeners:Set<Listener>; timer:number; request?:AbortController; dirty:boolean; namespace?:string; items?:readonly WorkSnapshot[]};
const scopes = new Map<string,Scope>();
const keyFor = (host:string) => offlineStorageKey(`work-snapshot:${JSON.stringify(host)}`);

async function refresh(scope:Scope, invalidate=false) {
  if (scope.request) { scope.dirty ||= invalidate; return; }
  if (!scope.listeners.size || document.hidden) return;
  const request = scope.request = new AbortController();
  const timeout = window.setTimeout(() => request.abort(), 15_000);
  try {
    const response = await fetch(apiPath(remoteChatPath(scope.host,'/api/sdk-work')), {cache:'no-store',signal:request.signal});
    if (!response.ok) throw new Error('Work unavailable');
    const {work} = await response.json() as {work:WorkSnapshot[]};
    if (!Array.isArray(work)) throw new Error('Work unavailable');
    if (keyFor(scope.host) !== scope.key || !scope.listeners.size) return;
    const identity=response.headers.get('X-Chiso-Work-Scope') || '';
    const namespace=/^[a-f0-9]{64}$/i.test(identity) ? identity : '';
    if (scope.namespace!==namespace) { scope.items=undefined; scope.namespace=namespace; }
    const previous = new Map(namespace ? scope.items?.map(item => [item.id,item]) : undefined);
    scope.items = work.map(item => (previous.get(item.id)?.revision ?? 0) > (item.revision ?? 0) ? previous.get(item.id)! : item);
    for (const listener of scope.listeners) listener(scope.items,!scope.dirty,scope.namespace || '');
  } catch {
    if (keyFor(scope.host) === scope.key) for (const listener of scope.listeners) listener(undefined,!scope.dirty,scope.namespace || '');
  } finally {
    clearTimeout(timeout);
    scope.request = undefined;
    if (scope.dirty) { scope.dirty = false; void refresh(scope); }
  }
}

/** One bounded read per account/host, shared by all mounted chat references and
 * plan charms. Chat events invalidate it; polling recovers missed remote events. */
export function subscribeWorkSnapshot(host:string, listener:Listener):() => void {
  const key = keyFor(host);
  let scope = scopes.get(key);
  if (!scope) {
    scope = {host,key,listeners:new Set(),timer:0,dirty:false};
    const current = scope;
    scope.timer = window.setInterval(() => { void refresh(current); }, 3000);
    scopes.set(key,scope);
  }
  scope.listeners.add(listener);
  void refresh(scope);
  return () => {
    scope.listeners.delete(listener);
    if (!scope.listeners.size) { clearInterval(scope.timer); scope.request?.abort(); scopes.delete(key); }
  };
}

export function refreshWorkSnapshot(host:string):void {
  const scope = scopes.get(keyFor(host));
  if (scope) void refresh(scope,true);
}
