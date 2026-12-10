// Classify the written host before WHATWG URL canonicalizes numeric or IPv6
// aliases. This matches Go's explicit loopback allowlist and is shared by the UI.
export function isUnifiedLoopbackOrigin(value, hosts) {
  if (typeof value !== 'string') return false;
  const host = /^https?:\/\/(\[[^\]]+\]|[^:/?#]+)(?::[0-9]*)?\/?(?:\?)?(?:#)?$/i.exec(value.trim())?.[1];
  return !!host && hosts.includes(host.replace(/^\[|\]$/g, '').toLowerCase());
}
