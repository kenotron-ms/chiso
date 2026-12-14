import { css, html, LitElement } from 'lit';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { notificationCard, notificationCardStyles } from './notification-card.js';
import type { NotificationReceipt } from '../lib/app-notifications.js';

class NotificationCardExample extends LitElement {
  static override styles=[notificationCardStyles,css`:host { display:block; max-width:var(--ui-notification-width); margin:var(--ui-space-6); border:var(--ui-space-px) solid var(--ui-notification-border); border-radius:var(--ui-radius-sm); background:var(--ui-surface-raised); color:var(--ui-text); font:var(--ui-text-md)/1.45 var(--ui-font-sans); }`];
  notification:NotificationReceipt={id:'example',type:'work.attention',workId:'269',severity:'error',title:'Work #269 · needs attention',detail:'Review the recorded outcome.',at:'2026-12-14T09:00:00Z'};
  history=false;
  override render() { return notificationCard(this.notification,{activate:()=>{},dismiss:()=>{},markRead:()=>{}},this.history); }
}
if(!customElements.get('chiso-notification-card-example'))customElements.define('chiso-notification-card-example',NotificationCardExample);
const receipt:NotificationReceipt={id:'example',type:'work.attention',workId:'269',severity:'error',title:'Work #269 · needs attention',detail:'Review the recorded outcome.',at:'2026-12-14T09:00:00Z'};
const meta:Meta={title:'UI/Notification card',render:()=>html`<chiso-notification-card-example></chiso-notification-card-example>`};
export default meta;
type Story=StoryObj;
export const Actionable:Story={};
export const Passive:Story={render:()=>html`<chiso-notification-card-example .notification=${{...receipt,workId:undefined,actionLabel:'Unavailable action'}}></chiso-notification-card-example>`};
export const History:Story={render:()=>html`<chiso-notification-card-example .notification=${{...receipt,sessionIds:['a','b'],sessionNames:{a:'Coordinator',b:'Worker'}}} .history=${true}></chiso-notification-card-example>`};
export const Phone:Story={...History,globals:{viewport:{value:'phone390',isRotated:false}}};
