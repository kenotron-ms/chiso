import { html, LitElement } from 'lit';
import { Settings } from 'lucide';
import { icon } from '../lib/icons.js';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import './notification-host.js';
import './notification-bell.js';
import { appNotifications, reportAppError } from '../lib/app-notifications.js';
import { NotificationErrors } from '../lib/notification-errors.js';

class InlineDiagnosticExample extends LitElement {
  private errors=new NotificationErrors(this);
  override render(){void this.errors;return html`<p role="alert">Folder unavailable. Choose another folder or retry.</p><button @click=${()=>{void reportAppError('Folder unavailable','Folder unavailable','files');}}>Retry</button>`;}
}
if(!customElements.get('chiso-inline-diagnostic-example'))customElements.define('chiso-inline-diagnostic-example',InlineDiagnosticExample);
const meta:Meta={title:'UI/Notifications',component:'chiso-notification-host',parameters:{layout:'fullscreen'},render:()=>html`<header style="height:var(--ui-nav-height);display:flex;align-items:center;justify-content:space-between;padding:0 20px;background:var(--ui-surface-nav);color:var(--ui-text)"><span>Chiso</span></header><nav aria-label="App actions" style="position:fixed;bottom:16px;left:16px;display:flex;align-items:center;gap:4px"><chiso-notification-bell compact placement="top-start"></chiso-notification-bell><chiso-ui-button icon-only size="large" variant="quiet" accessible-label="Settings">${icon(Settings,{size:18})}</chiso-ui-button></nav><main style="padding:24px;color:var(--ui-text);font:var(--ui-text-md)/1.5 var(--ui-font-sans)"><h2>Work notifications</h2><p>Work updates appear here. Errors stay beside the action that needs attention.</p><chiso-inline-diagnostic-example></chiso-inline-diagnostic-example><input placeholder="Check focus preservation"><chiso-notification-host></chiso-notification-host></main>`};
export default meta;
type Story=StoryObj;
async function clear(){await appNotifications.dismissAll(appNotifications.history);}
export const WorkOnly:Story={play:async()=>{
 await clear();
 await appNotifications.publish({id:crypto.randomUUID(),type:'app.error',workId:'example',severity:'error',title:'Generic error with a Work ID stays local'});
 await appNotifications.publish({id:crypto.randomUUID(),type:'inbox.updated',severity:'info',title:'Inbox update stays in Inbox'});
 await appNotifications.publish({id:crypto.randomUUID(),type:'work.state',workId:'example',severity:'success',title:'Work #42 · done',detail:'Browser verification finished.',actionLabel:'View work'});
}};
export const WorkAttention:Story={play:async()=>{await clear();await appNotifications.publish({id:crypto.randomUUID(),type:'work.attention',workId:'example',severity:'error',title:'Work #43 · needs attention',detail:'Worker recovery needs a decision. Inspect the recorded attempts before continuing.',actionLabel:'View work',revision:1,occurrences:2,attentionVersion:1});}};
export const InlineError:Story={play:clear};
export const Phone:Story={...WorkOnly,globals:{viewport:{value:'phone390',isRotated:false}}};
export const PhoneAttention:Story={...WorkAttention,globals:{viewport:{value:'phone390',isRotated:false}}};
export const Light:Story={...WorkOnly,globals:{appMode:'light'}};
export const Dark:Story={...WorkOnly,globals:{appMode:'dark'}};
