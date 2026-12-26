interface NativePhoneBridge { capabilities?(): string }

let cachedBridge: NativePhoneBridge | undefined;
let cachedProviderOnly=false;

/** Read-only platform capabilities exist before the trusted app page loads. */
export function providerOnlyUI(): boolean {
  try {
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
