/** Responsive terminal restoration must yield to an active notification control. */
export function notificationOwnsFocus():boolean {
  for(let focused:Element|null=document.activeElement;focused;focused=focused.shadowRoot?.activeElement || null) {
    if(focused.matches('chiso-notification-host,chiso-notification-bell')) return true;
  }
  return false;
}
