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
async function clear() {await appNotifications.dismissAll(appNotifications.history);}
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

export const AgentOutcomes:Story={play:async({canvasElement})=>{await clear();for(const [harness,severity] of [['codex','success'],['copilot','warning']] as const)await appNotifications.publish({id:crypto.randomUUID(),type:'agent.notification',severity,title:'Verification finished',detail:'The release is ready for your next step.',origin:{chatId:harness,chatTitle:'Release checks',harness,projectName:'Chiso',machine:'dev-machine'},workId:'example'});await open(canvasElement);}};
export const PhoneAgentOutcomes:Story={...AgentOutcomes,globals:{viewport:{value:'phone390',isRotated:false}}};

export const DismissAll:Story={play:async({canvasElement})=>{
 await clear();
 for(const [type,severity,title,actionLabel] of [
  ['app.error','error','Connection needs attention',''],
  ['inbox.updated','info','Inbox has three updates','Open Inbox'],
  ['work.state','success','Work is ready for review','View work'],
  ['inbox.updated','warning','Inbox source needs attention','Open Inbox'],
 ] as const) await appNotifications.publish({id:crypto.randomUUID(),type,severity,title,actionLabel});
 await open(canvasElement);
}};
export const AfterDismissAll:Story={play:async({canvasElement})=>{
 await clear();
 const n={id:crypto.randomUUID(),type:'work.state',severity:'success' as const,title:'Dismissed work update'};
 await appNotifications.publish(n);
 await appNotifications.dismissAll(appNotifications.history);
 await appNotifications.publish(n);
 await open(canvasElement);
}};
export const NewAfterDismissAll:Story={play:async({canvasElement})=>{
 await clear();
 await appNotifications.publish({id:crypto.randomUUID(),type:'inbox.updated',severity:'info',title:'Earlier Inbox update'});
 const snapshot=appNotifications.history;
 await appNotifications.publish({id:crypto.randomUUID(),type:'work.state',severity:'success',title:'New work update remains visible',actionLabel:'View work'});
 await appNotifications.dismissAll(snapshot);
 await open(canvasElement);
}};
export const PhoneDismissAll:Story={...DismissAll,globals:{viewport:{value:'phone390',isRotated:false}}};
export const LightDismissAll:Story={...DismissAll,globals:{appMode:'light'}};
export const DarkDismissAll:Story={...DismissAll,globals:{appMode:'dark'}};

export const PhoneSwipeAndScroll:Story={globals:{viewport:{value:'phone390',isRotated:false}},play:async({canvasElement})=>{
 await clear();
 for(let i=1;i<=12;i++) await appNotifications.publish({id:crypto.randomUUID(),type:'storybook',severity:i%3===0 ? 'error' : 'info',title:`Project update ${i}`,detail:'Swipe this row left or right to dismiss. Vertical gestures scroll through older notifications.',actionLabel:'Open update'});
 await open(canvasElement);
}};
export const PhoneLandscapeHistory:Story={...PhoneSwipeAndScroll,globals:{viewport:{value:'phone390',isRotated:true}}};

export const ClosedAfterDismissAll:Story={play:async(context)=>{
 await DismissAll.play?.(context);
 const bell=context.canvasElement.querySelector<ChisoNotificationBell>('chiso-notification-bell');
 const button=[...bell?.shadowRoot?.querySelectorAll<HTMLElement>('chiso-ui-button') || []].find(n=>n.textContent?.trim()==='Dismiss all');
 button?.click();
 await bell?.updateComplete;
}};
export const PhoneClosedAfterDismissAll:Story={...ClosedAfterDismissAll,globals:{viewport:{value:'phone390',isRotated:false}}};
