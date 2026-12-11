import { browserDiagnostics } from './browser-diagnostics.js';
import { hasBrowserStorageScope } from './browser-storage.js';
import type { ComposeAttachment } from './compose-attachments.js';

// Ordinary authored drafts and in-document attachment handoff. No actions,
// dispatch requests, timers or replay are stored here.
export const composeDraftMemory = new Map<string,string>();
export const composeDraftFailures = new Set<string>();
export const retainedComposeFiles = new Map<string,ComposeAttachment[]>();
export function saveAuthoredDraft(key:string,value:string):void {
  composeDraftMemory.set(key,value);
  if (!hasBrowserStorageScope()) return;
  try {
    if (value) localStorage.setItem(key,value); else localStorage.removeItem(key);
    composeDraftFailures.delete(key);
  } catch (error) { composeDraftFailures.add(key); void browserDiagnostics.record({component:'chat',operation:'draft-storage',error}); }
}
