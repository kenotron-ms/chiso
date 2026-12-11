import { browserStorageKey, hasBrowserStorageScope } from './browser-storage.js';

export const DIAGNOSTIC_LIMITS = {records:250, bytes:1_048_576, recordBytes:8192, stack:6000, burstMs:5000} as const;
interface DiagnosticInput { component:string; operation:string; error?:unknown; route?:string; status?:number }
export interface BrowserDiagnostic {
  id:string; firstAt:string; lastAt:string; repeats:number; component:string; operation:string;
  error:string; route?:string; status?:number; stack?:string;
}
interface Query { limit?:number; component?:string; after?:string }
interface PendingDiagnostic {
  scope:string; fingerprint:string; clean:Pick<BrowserDiagnostic,'component'|'operation'|'error'|'route'|'status'|'stack'>;
  firstAt:string; lastAt:string; count:number; done:()=>void; promise:Promise<void>;
}
const encoder=new TextEncoder();
const bytes=(value:unknown)=>encoder.encode(JSON.stringify(value)).length;
// Arbitrary error strings may contain prompts, private file content or credentials.
// Keep only known classifications, never the original text or request/response bodies.
function classify(error:unknown):string {
  const message=error instanceof Error ? error.message : typeof error==='string' ? error : '';
  if(/offline|reconnect|failed to fetch|network|load failed/i.test(message))return 'network-unavailable';
  if(/permission|forbidden/i.test(message))return 'permission-required';
  if(/unauthorized|sign.in|authentication/i.test(message))return 'authentication-required';
  if(/not found|unavailable|404/i.test(message))return 'resource-unavailable';
  if(/abort/i.test(message))return 'aborted';
  return error instanceof Error && ['TypeError','RangeError','ReferenceError','SyntaxError','Error'].includes(error.name) ? error.name : 'application-error';
}
function label(value:string):string {return /^[a-zA-Z][a-zA-Z0-9._:-]{0,63}$/.test(value) ? value : 'application';}
function route(value?:string):string|undefined {
  if(!value)return;
  try {
    const url=new URL(value,location.href);
    // Keep the API shape, excluding IDs, private paths, query strings and origins.
    const known=new Set(['api','remote-chat','sdk-chats','work','work-inbox','events','notifications','files','fs','config','stream','messages','inbox','projects','offline-scope','utility','entry','tree','artifact','sdk-projects','sdk-folders','sdk-chat-catalog','sdk-chat-start-options','sdk-chat-names','choices','browser-diagnostics']);
    return url.pathname.split('/').slice(0,12).map(part=>!part || known.has(part) ? part : ':id').join('/');
  } catch {return ':invalid-route';}
}
function stack(error:unknown):string|undefined {
  if(!(error instanceof Error) || !error.stack)return;
  // Source locations only: no message line, local paths, URL queries or arbitrary arguments.
  return error.stack.split('\n').slice(1,81).map(line=>{
    const match=line.match(/(?:https?:\/\/[^\s)]+\/)?(?:[^\s/()]+\/)*([^\s/()?#]+\.(?:js|ts)):(\d+):(\d+)/);
    return match ? `${/^[a-zA-Z0-9._-]{1,96}$/.test(match[1]) ? match[1] : '[source]'}:${match[2]}:${match[3]}` : '[frame]';
  }).join('\n').slice(0,DIAGNOSTIC_LIMITS.stack);
}
class BrowserDiagnostics {
  private memory:BrowserDiagnostic[]=[];
  private storage=true;
  private queue:PendingDiagnostic[]=[];
  private draining=false;
  private namespace=browserStorageKey('diagnostics:v1');
  private database?:Promise<IDBDatabase>;
  private flight:Promise<void>=Promise.resolve();
  private scope() {
    const next=browserStorageKey('diagnostics:v1');
    if(next!==this.namespace) {
      void this.database?.then(db=>db.close(),()=>{});
      for(const pending of this.queue)pending.done();
      this.queue=[];this.namespace=next;this.memory=[];this.storage=true;this.database=undefined;
    }
  }
  private open():Promise<IDBDatabase> {
    return this.database ??= new Promise((resolve,reject)=>{
      let finished=false;
      const fail=()=>{if(!finished){finished=true;reject(new Error('Diagnostic storage unavailable'));}};
      const timer=window.setTimeout(fail,2000);
      try {
        const request=indexedDB.open(this.namespace,1);
        request.onupgradeneeded=()=>{request.result.createObjectStore('records');};
        request.onerror=()=>{window.clearTimeout(timer);fail();};
        request.onblocked=()=>{window.clearTimeout(timer);fail();};
        request.onsuccess=()=>{
          window.clearTimeout(timer);
          if(finished){request.result.close();return;}
          finished=true;request.result.onversionchange=()=>request.result.close();resolve(request.result);
        };
      } catch {window.clearTimeout(timer);fail();}
    });
  }
  /** Read, rotate and replace in one cross-tab transaction; no stale localStorage cache. */
  private transact<T>(fn:()=>T,write=false):Promise<T> {
    const scope=this.namespace;
    const run=this.flight.then(()=>this.perform(fn,write,scope));
    this.flight=run.then(()=>{},()=>{});
    return run;
  }
  private async perform<T>(fn:()=>T,write:boolean,scope:string):Promise<T> {
    if(scope!==browserStorageKey('diagnostics:v1')){this.scope();this.memory=[];this.storage=false;return fn();}
    if(!this.storage || !hasBrowserStorageScope())return fn();
    let entered=false;
    let result:T;
    try {
      const db=await this.open();
      if(scope!==browserStorageKey('diagnostics:v1'))throw new Error('Diagnostic scope changed');
      return await new Promise<T>((resolve,reject)=>{
        const transaction=db.transaction('records',write ? 'readwrite' : 'readonly');
        const records=transaction.objectStore('records');
        // The store is written only with bounded records. Limit even a corrupted
        // or manually modified store before adopting anything into memory.
        const request=records.getAll(undefined,DIAGNOSTIC_LIMITS.records+1);
        request.onsuccess=()=>{
          try {
            if(scope!==browserStorageKey('diagnostics:v1'))throw new Error('Diagnostic scope changed');
            this.memory=(request.result as BrowserDiagnostic[]).filter(row=>row && typeof row.id==='string' && typeof row.component==='string' && typeof row.operation==='string' && typeof row.firstAt==='string' && typeof row.lastAt==='string' && typeof row.error==='string' && Number.isFinite(row.repeats) && bytes(row)<=DIAGNOSTIC_LIMITS.recordBytes);
            this.trim();entered=true;result=fn();
            if(write) {
              this.trim();records.clear();
              for(const [slot,row] of this.memory.entries())records.put(row,slot);
            }
          } catch(error) {transaction.abort();reject(error);}
        };
        transaction.oncomplete=()=>{if(scope!==browserStorageKey('diagnostics:v1'))reject(new Error('Diagnostic scope changed'));else resolve(result!);};
        transaction.onabort=()=>reject(transaction.error || new Error('Diagnostic storage unavailable'));
        transaction.onerror=()=>{ /* onabort owns the bounded fallback. */ };
      });
    } catch {
      if(scope!==browserStorageKey('diagnostics:v1')){this.scope();this.memory=[];this.storage=false;return fn();}
      this.storage=false;
      // A failed commit keeps the captured record in bounded memory. Never
      // replay an already-applied capture or recursively report storage errors.
      return entered ? result! : fn();
    }
  }
  private trim() {
    while(this.memory.length>DIAGNOSTIC_LIMITS.records || bytes(this.memory)>DIAGNOSTIC_LIMITS.bytes)this.memory.shift();
  }
  record(input:DiagnosticInput):Promise<void> {
    try {
      this.scope();
      const clean={component:label(input.component),operation:label(input.operation),error:classify(input.error),route:route(input.route),status:input.status,stack:stack(input.error)};
      const scope=this.namespace, fingerprint=JSON.stringify(clean), now=new Date().toISOString();
      const index=this.queue.findIndex(p=>p.scope===scope && p.fingerprint===fingerprint && Date.parse(now)-Date.parse(p.lastAt)<=DIAGNOSTIC_LIMITS.burstMs);
      if(index>=0) {
        const pending=this.queue.splice(index,1)[0];
        pending.count=Math.min(Number.MAX_SAFE_INTEGER,pending.count+1);pending.lastAt=now;
        this.queue.push(pending);return pending.promise;
      }
      let done!:()=>void;
      const promise=new Promise<void>(resolve=>{done=resolve;});
      this.queue.push({scope,fingerprint,clean,firstAt:now,lastAt:now,count:1,done,promise});
      // Retain the newest captures under a flood, rather than discarding new
      // errors while an older storage transaction is pending.
      while(this.queue.length>DIAGNOSTIC_LIMITS.records)this.queue.shift()!.done();
      void this.drain();return promise;
    } catch {return Promise.resolve();}
  }
  private async drain() {
    if(this.draining)return;
    this.draining=true;
    try {
      while(this.queue.length) {
        const capture=this.queue.shift()!;
        try {
          if(capture.scope!==browserStorageKey('diagnostics:v1'))continue;
          await this.transact(()=>{
            if(capture.scope!==browserStorageKey('diagnostics:v1'))return;
            const existing=this.memory.findIndex(row=>Date.parse(capture.firstAt)-Date.parse(row.lastAt)<=DIAGNOSTIC_LIMITS.burstMs && JSON.stringify({component:row.component,operation:row.operation,error:row.error,route:row.route,status:row.status,stack:row.stack})===capture.fingerprint);
            if(existing>=0) {
              const row=this.memory.splice(existing,1)[0];
              row.repeats=Math.min(Number.MAX_SAFE_INTEGER,row.repeats+capture.count);row.lastAt=capture.lastAt;
              this.memory.push(row);
            } else {
              const row:BrowserDiagnostic={id:crypto.randomUUID(),firstAt:capture.firstAt,lastAt:capture.lastAt,repeats:capture.count,...capture.clean};
              while(bytes(row)>DIAGNOSTIC_LIMITS.recordBytes && row.stack)row.stack=row.stack.slice(0,-256);
              this.memory.push(row);
            }
            this.trim();
          },true);
        } catch { /* Diagnostics cannot break the original operation. */ }
        finally {capture.done();}
      }
    } finally {this.draining=false;}
  }
  async inspect(query:Query={}) {
    this.scope();
    const snapshot=await this.transact(()=>{
      const limit=Math.max(1,Math.min(100,Math.floor(query.limit || 50)));
      const records=this.memory.filter(row=>(!query.component || row.component===query.component) && (!query.after || row.lastAt>query.after)).slice(-limit);
      while(bytes(records)>131072)records.shift();
      return {source:{origin:location.origin,windowId:this.windowId,capturedAt:new Date().toISOString()},total:this.memory.length,bytes:bytes(this.memory),limits:DIAGNOSTIC_LIMITS,records:structuredClone(records)};
    });
    const persistent=this.storage && hasBrowserStorageScope();
    return {...snapshot,status:snapshot.records.length ? 'available' : !this.storage ? 'unavailable' : 'empty',persistence:persistent ? 'local' : 'memory',...(!this.storage ? {storageUnavailable:true} : {})};
  }
  async clear() {
    this.scope();
    for(const pending of this.queue)pending.done();this.queue=[];
    await this.transact(()=>{this.memory=[];},true);
    const persistent=this.storage && hasBrowserStorageScope();
    return {status:persistent ? 'cleared' : 'memory-cleared',windowId:this.windowId,persistence:persistent ? 'local' : 'unavailable'};
  }
  readonly windowId=crypto.randomUUID();
}
export const browserDiagnostics=new BrowserDiagnostics();
// Explicit local inspection/export fallback; never sends records anywhere.
Object.defineProperty(window,'chisoDiagnostics',{value:browserDiagnostics,configurable:true});

// Capture transport metadata at the fetch boundary so shared reads and safe
// retries are covered too. Responses and exception objects flow through intact.
const nativeFetch=globalThis.fetch.bind(globalThis);
globalThis.fetch=async (input:RequestInfo|URL,init?:RequestInit):Promise<Response>=>{
  const method=(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const url=input instanceof Request ? input.url : String(input);
  try {
    const response=await nativeFetch(input,init);
    if(!response.ok)void browserDiagnostics.record({component:'fetch',operation:method,route:url,status:response.status,error:response.statusText});
    return response;
  } catch(error) {
    if(!(error instanceof DOMException && error.name==='AbortError') && !init?.signal?.aborted)void browserDiagnostics.record({component:'fetch',operation:method,route:url,error});
    throw error;
  }
};
