import { html } from 'lit';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { BookOpen } from 'lucide';
import { icon } from '../lib/icons.js';
import { appNotifications } from '../lib/app-notifications.js';
import './notification-bell.js';
import type { ChisoNotificationBell } from './notification-bell.js';
import './notification-host.js';

const meta:Meta={title:'UI/Notification history',component:'chiso-notification-bell',parameters:{layout:'fullscreen'},render:()=>html`<header style="display:flex;justify-content:flex-end;align-items:center;height:var(--ui-nav-height);padding:0 var(--ui-space-5);background:var(--ui-surface-nav)"><chiso-ui-button icon-only size="small" variant="quiet" accessible-label="Library">${icon(BookOpen,{size:17})}</chiso-ui-button><chiso-notification-bell></chiso-notification-bell></header><chiso-notification-host></chiso-notification-host>`};
export default meta;
type Story=StoryObj;
async function clear() {for(const n of appNotifications.history)await appNotifications.dismiss(n.id);}
async function open(canvas:HTMLElement) {
 const bell=canvas.querySelector<ChisoNotificationBell>('chiso-notification-bell');
 await bell?.updateComplete;
 bell?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-button')?.click();
 await bell?.updateComplete;
}
export const Empty:Story={play:async({canvasElement})=>{await clear();await open(canvasElement);}};
export const Unread:Story={play:async({canvasElement})=>{await clear();await appNotifications.publish({id:crypto.randomUUID(),type:'storybook',severity:'info',title:'Inbox is ready',detail:'Three project updates are available.',actionLabel:'Open Inbox'});await open(canvasElement);}};
export const Read:Story={play:async({canvasElement})=>{await clear();await appNotifications.publish({id:crypto.randomUUID(),type:'storybook',severity:'success',title:'Work completed',detail:'Verification finished.',actionLabel:'View work'});await appNotifications.markRead(appNotifications.history.map(n=>n.id));await open(canvasElement);}};
export const Populated:Story={play:async({canvasElement})=>{await clear();for(const [title,actionLabel] of [['Work is ready for review','View work'],['Inbox has three updates','Open Inbox'],['Chat finished','Open chat']])await appNotifications.publish({id:crypto.randomUUID(),type:'storybook',severity:'info',title,actionLabel});await open(canvasElement);}};
export const Dismissed:Story={play:async({canvasElement})=>{await clear();const n={id:crypto.randomUUID(),type:'storybook',severity:'info' as const,title:'Dismissed event stays hidden'};await appNotifications.publish(n);await appNotifications.dismiss(n.id);await appNotifications.publish(n);await open(canvasElement);}};
export const Phone:Story={...Populated,globals:{viewport:{value:'phone390',isRotated:false}}};
export const Light:Story={...Populated,globals:{appMode:'light'}};
export const Dark:Story={...Populated,globals:{appMode:'dark'}};

export const InboxFailures:Story={play:async({canvasElement})=>{
 await clear();
 for(const [sourceId,sourceName,projectName,host] of [['api','example/api','Atlas',''],['docs','example/docs','Atlas',''],['remote','example/worker','Orion','ssh:build-machine']]) {
 await appNotifications.publish({id:crypto.randomUUID(),type:'inbox.error',severity:'error',title:'Inbox check unsuccessful',detail:'GitHub account unavailable; reconnect in Connections',sourceId,sourceName,projectId:projectName,projectName,host,lastAttempt:new Date().toISOString(),nextSync:new Date(Date.now()+120000).toISOString(),failures:2,actionLabel:'Open source'});
 }
 await open(canvasElement);
}};
export const SessionInboxBlocked:Story={play:async({canvasElement})=>{
 await clear();
 await appNotifications.publish({id:crypto.randomUUID(),type:'inbox.session-check',severity:'error',title:'Session Inbox check blocked',detail:'Access to the saved session Inbox was denied. Restore access, then retry the Inbox read.',sessionId:'session-review',sessionName:'Review incoming changes',projectName:'Atlas',host:'ssh:build-machine',actionLabel:'View chat'});
 await open(canvasElement);
}};
export const DeletedOrigin:Story={play:async({canvasElement})=>{
 await clear();
 await appNotifications.publish({id:crypto.randomUUID(),type:'inbox.error',severity:'error',title:'Inbox check unsuccessful',detail:'GitHub HTTP 404; check account permissions in Connections',sourceId:'removed',sourceName:'example/retired-service',projectName:'Archived migration',actionLabel:'Open source'});
 await open(canvasElement);
}};
export const InboxFailuresPhone:Story={...InboxFailures,globals:{viewport:{value:'phone390',isRotated:false}}};

export const QuietRecovery:Story={play:async({canvasElement})=>{
 await clear();
 const id=crypto.randomUUID();
 await appNotifications.publish({id,type:'inbox.session-check',severity:'error',title:'Session Inbox check blocked',sessionName:'Review incoming changes',projectName:'Atlas'});
 await appNotifications.publish({id:crypto.randomUUID(),resolvesId:id,type:'inbox.session-check',severity:'info',title:'Recovered'});
 await open(canvasElement);
}};

export const DeletedSession:Story={play:async({canvasElement})=>{
 await clear();
 await appNotifications.publish({id:crypto.randomUUID(),type:'inbox.session-check',severity:'error',title:'Session Inbox check blocked',detail:'The notification keeps the last known chat name when its conversation is removed.',sessionId:'removed-session',sessionName:'Archived intake review',projectName:'Atlas',actionLabel:'Open chat'});
 await open(canvasElement);
}};
