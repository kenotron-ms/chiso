import { browserStorageKey } from './browser-storage.js';
import { refreshWorkSnapshot, subscribeWorkSnapshot, type WorkSnapshot } from './work-snapshot.js';

export const workBubbleChange = 'chiso-work-bubbles-change';
const memory = new Map<string,string[]>();
export const bubbleKey = (host:string, _project:string, namespace:string) => browserStorageKey(`work-bubbles:v2:${JSON.stringify([host,namespace])}`);
export function selectedBubbles(key:string):string[] {
  if (!memory.has(key)) {
    try { const value:unknown=JSON.parse(localStorage.getItem(key) || '[]'); memory.set(key,Array.isArray(value) ? [...new Set(value.filter((id):id is string=>typeof id==='string'))] : []); }
    catch { memory.set(key,[]); }
  }
  return memory.get(key)!;
}
/** Import only IDs validated by this authenticated root. Consume imported legacy
 * IDs so unwatch never resurrects them. Inaccessible selections stay quarantined
 * in their original account/root key until access is restored. */
export function migrateBubbleSelections(host:string, namespace:string, items:readonly WorkSnapshot[]) {
  const key=bubbleKey(host,'',namespace), previous=selectedBubbles(key), ids=new Set(previous);
  let changed=false;
  const accessible=new Set(items.map(item=>item.id));
  try {
    const prefix=browserStorageKey('work-bubbles:');
    const consumed:{key:string;remaining:string[]}[]=[];
    for(const legacy of Object.keys(localStorage)) {
      if(!legacy.startsWith(prefix) || legacy.startsWith(prefix+'v2:'))continue;
      let scope:unknown, saved:unknown;
      try {scope=JSON.parse(legacy.slice(prefix.length));saved=JSON.parse(localStorage.getItem(legacy)||'[]');}catch{continue;}
      if(!Array.isArray(scope) || scope.length!==3 || scope[0]!==host || scope[2]!==namespace || !Array.isArray(saved))continue;
      const remaining:string[]=[];
      for(const id of saved)if(typeof id==='string') {if(accessible.has(id))ids.add(id);else remaining.push(id);}
      consumed.push({key:legacy,remaining});
    }
    // Preserve all explicit legacy selections, even when their union exceeds five.
    if(!consumed.length)return;
    localStorage.setItem(key,JSON.stringify([...ids]));
    memory.set(key,[...ids]);
    changed=ids.size!==previous.length || [...ids].some((id,index)=>id!==previous[index]);
    for(const legacy of consumed) {
      if(legacy.remaining.length)localStorage.setItem(legacy.key,JSON.stringify(legacy.remaining));
      else localStorage.removeItem(legacy.key);
    }
  }catch{/* Do not consume legacy data when durable import is unavailable. */}
  if(changed)window.dispatchEvent(new Event(workBubbleChange));
}
export function selectBubble(key:string,id:string,selected:boolean) {
  if(selectedBubbles(key).includes(id)===selected)return;
  const ids=selectedBubbles(key).filter(value=>value!==id);
  if(selected) ids.push(id);
  if(selected && ids.length>5) throw new Error('Up to five Work bubbles can be shown. Remove a bubble first.');
  memory.set(key,ids);
  try { localStorage.setItem(key,JSON.stringify(ids)); } catch { /* Selection remains available in memory. */ }
  window.dispatchEvent(new Event(workBubbleChange));
}
/** Resolve explicit human selection against a fresh, authenticated shared snapshot. */
export async function showWorkBubble(host:string,project:string,reference:string,selected=true, stillCurrent:()=>boolean=()=>true, expectedNamespace=''):Promise<void> {
  await new Promise<void>((resolve,reject)=>{
    let stop=()=>{}, subscribed=false;
    const timeout=window.setTimeout(()=>{stop();reject(new Error('Work is unavailable. Try again when connected.'));},16_000);
    stop=subscribeWorkSnapshot(host,(items,_fresh,namespace)=>{
      if(!subscribed) return;
      stop(); clearTimeout(timeout);
      try {
        if(!stillCurrent()) throw new Error('The Work selection scope changed. Try again.');
        if(expectedNamespace && namespace!==expectedNamespace) throw new Error('The authenticated Work scope changed.');
        if(!items || !namespace) throw new Error('Work is unavailable. Try again when connected.');
        const matches=items.filter(item=>(item.id===reference || item.reference?.toLowerCase()===reference.toLowerCase()));
        if(matches.length!==1) throw new Error('That Work is unavailable. Open Work to select an item.');
        migrateBubbleSelections(host,namespace,items);
        selectBubble(bubbleKey(host,project,namespace),matches[0].id,selected); resolve();
      } catch(error) { reject(error); }
    });
    subscribed=true; refreshWorkSnapshot(host);
  });
}

// Pop-outs share explicit selections, while each document retains its own focus.
window.addEventListener('storage',event=>{
  let storage:Storage;
  try {storage=localStorage;} catch {return;}
  if(event.storageArea!==storage || (event.key && !event.key.startsWith(browserStorageKey('work-bubbles:')))) return;
  if(event.key) memory.delete(event.key); else memory.clear();
  window.dispatchEvent(new Event(workBubbleChange));
});
