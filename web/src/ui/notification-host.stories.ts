import { html } from 'lit';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import './notification-host.js';
import './notification-bell.js';
import { appNotifications, type NotificationSeverity } from '../lib/app-notifications.js';
const meta: Meta = {title:'UI/Notifications',component:'chiso-notification-host',parameters:{layout:'fullscreen'}};
export default meta;
type Story = StoryObj;
const show = async (severity:NotificationSeverity, title:string, detail='', actionLabel?:string) => {
  const id=crypto.randomUUID();
  await appNotifications.publish({id,type:'storybook',severity,title,detail,actionLabel},actionLabel ? () => { void appNotifications.dismiss(id); void appNotifications.publish({id:crypto.randomUUID(),type:'storybook',severity:'success',title:'Retry completed'}); } : undefined);
};
export const Playground: Story = {render:() => html`<main style="padding:24px;color:var(--ui-text);font:var(--ui-text-md)/1.5 var(--ui-font-sans)"><h2>Application notifications</h2><p>Notices appear at bottom-right without taking focus. Errors stay until dismissed. Open Notifications to inspect the complete history.</p><button @click=${()=>show('info','3 new Inbox items','kenotron-ms/chiso','Open Inbox')}>Inbox</button> <button @click=${()=>show('success','Work #42 · done','Fix sidebar spacing','View work')}>Success</button> <button @click=${()=>show('warning','Work #43 · blocked','Waiting for credentials','View work')}>Warning</button> <button @click=${()=>show('error','GitHub sync failed','Connection timed out. Your Inbox is unchanged.','Retry')}>Persistent error and retry</button> <button @click=${()=>show('info','A longer notification','The background worker has finished checking the project. This deliberately long message wraps without displacing its actions or close control. You can retrieve it later in notification history.','View work')}>Long text</button> <button @click=${()=>{ for(let i=0;i<8;i++) show('info',`Queued notice ${i+1}`,'All notices remain in history.'); }}>Queue and overflow</button> <button @click=${()=>{ void appNotifications.publish({id:crypto.randomUUID(),type:'pending',severity:'info',title:'Syncing Inbox…',detail:'Waiting for GitHub. This notice stays available.',actionLabel:'Retry'},()=>show('success','Inbox synced')); }}>Pending</button><input placeholder="Type here to check focus preservation"><chiso-notification-bell></chiso-notification-bell><chiso-notification-host></chiso-notification-host></main>`};
export const Narrow:Story={...Playground,globals:{viewport:{value:'mobile1',isRotated:false}}};
export const ReducedMotion:Story={...Playground,parameters:{chromatic:{prefersReducedMotion:'reduce'}}};

function stateStory(severity:NotificationSeverity,title:string,detail:string,actionLabel?:string):Story {
  return {play:async()=>{for(const n of appNotifications.history) await appNotifications.dismiss(n.id); await show(severity,title,detail,actionLabel);},render:()=>html`<main style="padding:24px;color:var(--ui-text);font:var(--ui-text-md)/1.5 var(--ui-font-sans)"><h2>${title}</h2><p>Press Show notification to inspect this state. The Notifications control retains the history.</p><button @click=${()=>show(severity,title,detail,actionLabel)}>Show notification</button><input placeholder="Check keyboard focus"><chiso-notification-bell></chiso-notification-bell><chiso-notification-host></chiso-notification-host></main>`};
}
export const Information=stateStory('info','3 new Inbox items','kenotron-ms/chiso','Open Inbox');
export const Success=stateStory('success','Work #42 · done','Fix sidebar spacing','View work');
export const Warning=stateStory('warning','Work #43 · blocked','Waiting for credentials','View work');
export const ErrorWithRetry=stateStory('error','GitHub sync failed','Connection timed out. Your Inbox is unchanged.','Retry');
export const LongText=stateStory('info','Background verification completed','The worker finished checking the project. This longer notice wraps across several lines while its action and dismiss control remain available. The complete message stays in notification history.','View work');

export const Light:Story={...ErrorWithRetry,globals:{appMode:'light'}};
export const Dark:Story={...ErrorWithRetry,globals:{appMode:'dark'}};
export const QueueAndOverflow:Story={...Playground,play:async()=>{for(const n of appNotifications.history) await appNotifications.dismiss(n.id);for(let i=0;i<8;i++) show('info',`Queued notice ${i+1}`,'Every notice remains in history.');}};
export const PendingAndRetry:Story={...Playground,play:async()=>{
  for(const n of appNotifications.history) await appNotifications.dismiss(n.id);
  const id=crypto.randomUUID();
  await appNotifications.publish({id,type:'pending',severity:'info',title:'Syncing Inbox…',detail:'Waiting for GitHub.',actionLabel:'Retry'},async()=>{await appNotifications.dismiss(id);show('success','Inbox synced');});
}};

// Recovery diagnostics never become a pending toast. Only confirmed user
// intervention enters this shared, durable incident surface.
const recoveryRender=(label:string)=>html`<main style="padding:24px;font:var(--ui-text-md)/1.5 var(--ui-font-sans);color:var(--ui-text)"><h2>${label}</h2><p>Interrupted turns are checked before a notice is shown.</p><input placeholder="Continue typing while Chiso checks"><chiso-notification-bell></chiso-notification-bell><chiso-notification-host></chiso-notification-host></main>`;
async function resetRecoveryNotices() { for(const n of appNotifications.history) await appNotifications.dismiss(n.id); }
export const RecoveryChecking:Story={render:()=>recoveryRender('Checking the interrupted turn…'),play:resetRecoveryNotices};
export const RecoveryReconciled:Story={render:()=>recoveryRender('Turn recovered'),play:async()=>{await resetRecoveryNotices();await appNotifications.publish({id:'story-recovered',type:'chat.incident',severity:'error',title:'Interrupted chat needs attention',resolved:true,revision:2});}};
export const SharedOutage:Story={render:()=>recoveryRender('Shared runtime interruption'),play:async()=>{await resetRecoveryNotices();await appNotifications.publish({id:crypto.randomUUID(),type:'chat.incident',severity:'error',title:'3 interrupted chats need attention',detail:'2 runtime interruptions. Open the affected chats, inspect current work and tool results, then choose Continue where work remains. Accepted inputs were not resent.',sessionId:'chat-a',sessionIds:['chat-a','chat-b','chat-c'],revision:2});}};
export const PhoneSharedOutage:Story={...SharedOutage,globals:{viewport:{value:'phone390',isRotated:false}}};
