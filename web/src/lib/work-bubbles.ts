import { browserStorageKey } from './browser-storage.js';
import { refreshWorkSnapshot, subscribeWorkSnapshot, type WorkSnapshot } from './work-snapshot.js';

export const workBubbleChange = 'chiso-work-bubbles-change';
const memory = new Map<string,string[]>();
export const bubbleKey = (host:string, project:string, namespace:string) => browserStorageKey(`work-bubbles:${JSON.stringify([host,project,namespace])}`);
export function selectedBubbles(key:string):string[] {
  if (!memory.has(key)) {
    try { const value:unknown=JSON.parse(localStorage.getItem(key) || '[]'); memory.set(key,Array.isArray(value) ? value.filter((id):id is string=>typeof id==='string').slice(0,5) : []); }
    catch { memory.set(key,[]); }
  }
  return memory.get(key)!;
}
export function selectBubble(key:string,id:string,selected:boolean) {
  if(selectedBubbles(key).includes(id)===selected)return;
  const ids=selectedBubbles(key).filter(value=>value!==id);
  if(selected) ids.push(id);
  if(ids.length>5) throw new Error('Up to five Work bubbles can be shown. Remove a bubble first.');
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
        if(!stillCurrent()) throw new Error('The Work selection scope changed. Try again in the current project.');
        if(expectedNamespace && namespace!==expectedNamespace) throw new Error('The authenticated Work scope changed.');
        if(!items || !namespace) throw new Error('Work is unavailable. Try again when connected.');
        const matches=items.filter(item=>(item.id===reference || item.reference?.toLowerCase()===reference.toLowerCase()) && inBubbleProject(item,project));
        if(matches.length!==1) throw new Error('That Work is unavailable in this project. Open Work to select an item.');
        selectBubble(bubbleKey(host,project,namespace),matches[0].id,selected); resolve();
      } catch(error) { reject(error); }
    });
    subscribed=true; refreshWorkSnapshot(host);
  });
}
export const inBubbleProject=(item:WorkSnapshot,project:string)=>project ? !!item.projectIds?.includes(project) : !item.projectIds?.length;

// Pop-outs share explicit selections, while each document retains its own focus.
window.addEventListener('storage',event=>{
  let storage:Storage;
  try {storage=localStorage;} catch {return;}
  if(event.storageArea!==storage || (event.key && !event.key.startsWith(browserStorageKey('work-bubbles:')))) return;
  if(event.key) memory.delete(event.key); else memory.clear();
  window.dispatchEvent(new Event(workBubbleChange));
});
