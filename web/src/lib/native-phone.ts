interface NativePhoneBridge { capabilities?(): string }

let cachedBridge: NativePhoneBridge | undefined;
let cachedProviderOnly=false;

/** Read-only platform capabilities exist before the trusted app page loads. */
export function providerOnlyUI(): boolean {
  try {
    if (/\bChisoNativePhone\/1\b/.test(navigator.userAgent)) return true;
    const bridge = (window as Window & { muxtermNative?: NativePhoneBridge }).muxtermNative;
    if (!bridge) return false;
    if (bridge!==cachedBridge) { cachedProviderOnly=JSON.parse(bridge.capabilities?.() || '{}').providerOnly === true; cachedBridge=bridge; }
    return cachedProviderOnly;
  } catch { return false; }
}

/** Native listener checks the sending origin and main-frame identity. */
export function openPhoneSurface(surface:'browser'|'termux'):void {
  (window as Window&{chisoPhone?:{postMessage(message:string):void}}).chisoPhone?.postMessage(surface);
}
export function phoneSurfacesAvailable():boolean {
  return providerOnlyUI() && !!(window as Window&{chisoPhone?:unknown}).chisoPhone;
}
import { apiPath } from './base-path.js';


let workspaceConnected = false;
let checkingWorkspace: Promise<void> | undefined;
export function phoneWorkspaceConnected(): boolean { return !providerOnlyUI() || workspaceConnected; }

/** Connection observations never create a shell or retry a submitted action. */
export function refreshPhoneWorkspace(): Promise<void> {
  if (!providerOnlyUI()) return Promise.resolve();
  return checkingWorkspace ??= (async () => {
    let connected = false;
    try {
      const response = await globalThis.fetch(apiPath('/api/android/termux'), {cache:'no-store'});
      connected = response.ok && (await response.json() as {state:string}).state === 'connected';
    } catch { /* Keep the workspace unavailable until an authoritative read succeeds. */ }
    if (connected !== workspaceConnected) {
      workspaceConnected = connected;
      window.dispatchEvent(new Event('chiso-phone-workspace'));
    }
  })().finally(() => { checkingWorkspace = undefined; });
}
