import { html } from 'lit';
import { Settings } from 'lucide';
import { icon } from '../lib/icons.js';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { appNotifications } from '../lib/app-notifications.js';
import './notification-bell.js';
import './notification-host.js';
import type { ChisoNotificationBell } from './notification-bell.js';
const meta:Meta={title:'UI/Notification history',component:'chiso-notification-bell',parameters:{layout:'fullscreen'},render:args=>html`<nav aria-label="App actions" style="position:fixed;bottom:16px;left:16px;display:flex;align-items:center;gap:4px"><chiso-notification-bell compact .sheet=${!!args.sheet} placement="top-start"></chiso-notification-bell><chiso-ui-button icon-only size="large" variant="quiet" accessible-label="Settings">${icon(Settings,{size:18})}</chiso-ui-button></nav><chiso-notification-host></chiso-notification-host>`};
export default meta;
type Story=StoryObj;
async function clear(){await appNotifications.dismissAll(appNotifications.history);}
async function open(canvas:HTMLElement){const bell=canvas.querySelector<ChisoNotificationBell>('chiso-notification-bell');await bell?.updateComplete;bell?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-button')?.click();await bell?.updateComplete;}
export const Empty:Story={play:async({canvasElement})=>{await clear();await open(canvasElement);}};
export const WorkOnly:Story={play:async({canvasElement})=>{
 await clear();
 for(const [workId,severity,title] of [['42','success','Work #42 · done'],['43','warning','Work #43 · blocked']] as const)await appNotifications.publish({id:crypto.randomUUID(),type:'work.state',workId,severity,title,detail:'Inspect Work for the recorded outcome and next action.',actionLabel:'View work'});
 await appNotifications.publish({id:crypto.randomUUID(),type:'app.error',workId:'42',severity:'error',title:'Generic errors are excluded'});
 await appNotifications.publish({id:crypto.randomUUID(),type:'inbox.updated',severity:'info',title:'Inbox items remain in Inbox'});
 await open(canvasElement);
}};
export const Read:Story={play:async(context)=>{await WorkOnly.play?.(context);await appNotifications.markRead(appNotifications.history.map(n=>n.id));}};
export const DismissAll:Story={play:async(context)=>{await WorkOnly.play?.(context);await appNotifications.dismissAll(appNotifications.history);}};
export const Phone:Story={...WorkOnly,globals:{viewport:{value:'phone390',isRotated:false}}};
export const Light:Story={...WorkOnly,globals:{appMode:'light'}};
export const Dark:Story={...WorkOnly,globals:{appMode:'dark'}};

export const Drawer:Story={...WorkOnly,args:{sheet:true}};

export const LongDrawer:Story={args:{sheet:true},globals:{viewport:{value:'phone390',isRotated:false}},play:async({canvasElement})=>{
 await clear();
 for(let index=1;index<=12;index++)await appNotifications.publish({id:crypto.randomUUID(),type:'work.state',workId:String(index),severity:'info',title:`Work #${index} · done`,detail:'History check'});
 await open(canvasElement);
 const bell=canvasElement.querySelector<ChisoNotificationBell>('chiso-notification-bell');
 const menu=bell?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-menu');
 if(menu)await new Promise<void>(resolve=>requestAnimationFrame(()=>{menu.scrollTop=menu.scrollHeight;resolve();}));
}};
