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
  await appNotifications.publish({id,type:'storybook',severity,title,detail,actionLabel},actionLabel ? () => { document.querySelector('[data-action-result]')?.replaceChildren(document.createTextNode(`${actionLabel} activated. The read receipt remains in history.`)); } : undefined);
};
export const Playground: Story = {render:() => html`<main style="padding:24px;color:var(--ui-text);font:var(--ui-text-md)/1.5 var(--ui-font-sans)"><h2>Application notifications</h2><p>Notices appear below the header on phones and at bottom-right on desktop without taking focus. Errors stay until dismissed. Open Notifications to inspect the complete history.</p><button @click=${()=>show('info','3 new Inbox items','kenotron-ms/chiso','Open Inbox')}>Inbox</button> <button @click=${()=>show('success','Work #42 · done','Fix sidebar spacing','View work')}>Success</button> <button @click=${()=>show('warning','Work #43 · blocked','Waiting for credentials','View work')}>Warning</button> <button @click=${()=>show('error','GitHub · Permission required','Grant repository access to continue. Your Inbox is unchanged.','Access corrected')}>Permission required</button> <button @click=${()=>show('info','A longer notification','The background worker has finished checking the project. This deliberately long message wraps without displacing its actions or close control. You can retrieve it later in notification history.','View work')}>Long text</button> <button @click=${()=>{ for(let i=0;i<8;i++) show('info',`Queued notice ${i+1}`,'All notices remain in history.'); }}>Queue and overflow</button> <button @click=${()=>{ void appNotifications.publish({id:crypto.randomUUID(),type:'approval',severity:'warning',title:'Work #44 · Approval required',detail:'Review the proposed change before this Work can continue.',actionLabel:'View work'}); }}>Approval required</button><input placeholder="Type here to check focus preservation"><chiso-notification-bell></chiso-notification-bell><chiso-notification-host></chiso-notification-host></main>`};
export const Narrow:Story={...Playground,globals:{viewport:{value:'mobile1',isRotated:false}}};
export const ReducedMotion:Story={...Playground,parameters:{chromatic:{prefersReducedMotion:'reduce'}}};

function stateStory(severity:NotificationSeverity,title:string,detail:string,actionLabel?:string):Story {
  return {play:async()=>{for(const n of appNotifications.history) await appNotifications.dismiss(n.id); await show(severity,title,detail,actionLabel);},render:()=>html`<main style="padding:24px;color:var(--ui-text);font:var(--ui-text-md)/1.5 var(--ui-font-sans)"><h2>${title}</h2><p>Press Show notification to inspect this state. The Notifications control retains the history.</p><button @click=${()=>show(severity,title,detail,actionLabel)}>Show notification</button><input placeholder="Check keyboard focus"><chiso-notification-bell></chiso-notification-bell><chiso-notification-host></chiso-notification-host></main>`};
}
export const Information=stateStory('info','3 new Inbox items','kenotron-ms/chiso','Open Inbox');
export const Success=stateStory('success','Work #42 · done','Fix sidebar spacing','View work');
export const Warning=stateStory('warning','Work #43 · blocked','Waiting for credentials','View work');
export const ErrorWithRetry=stateStory('error','GitHub · Permission required','Grant repository access to continue. Your Inbox is unchanged.','Retry');
export const LongText=stateStory('info','Background verification completed','The worker finished checking the project. This longer notice wraps across several lines while its action and dismiss control remain available. The complete message stays in notification history.','View work');

export const Light:Story={...ErrorWithRetry,globals:{appMode:'light'}};
export const Dark:Story={...ErrorWithRetry,globals:{appMode:'dark'}};
export const QueueAndOverflow:Story={...Playground,play:async()=>{for(const n of appNotifications.history) await appNotifications.dismiss(n.id);for(let i=0;i<8;i++) show('info',`Queued notice ${i+1}`,'Every notice remains in history.');}};
export const PendingAndRetry:Story={...Playground,play:async()=>{
  for(const n of appNotifications.history) await appNotifications.dismiss(n.id);
  const id=crypto.randomUUID();
  await appNotifications.publish({id,type:'approval',severity:'warning',title:'Work #44 · Approval required',detail:'Review the proposed change before this Work can continue.',actionLabel:'Approval recorded'},async()=>{await appNotifications.dismiss(id);});
}};

// Recovery diagnostics never become a pending toast. Only confirmed user
// intervention enters this shared, durable incident surface.
const recoveryRender=(label:string)=>html`<main style="padding:24px;font:var(--ui-text-md)/1.5 var(--ui-font-sans);color:var(--ui-text)"><h2>${label}</h2><p>Interrupted turns are checked before a notice is shown.</p><input placeholder="Continue typing while Chiso checks"><chiso-notification-bell></chiso-notification-bell><chiso-notification-host></chiso-notification-host></main>`;
async function resetRecoveryNotices() { for(const n of appNotifications.history) await appNotifications.dismiss(n.id); }
export const RecoveryChecking:Story={render:()=>recoveryRender('Checking the interrupted turn…'),play:resetRecoveryNotices};
export const RecoveryReconciled:Story={render:()=>recoveryRender('Turn recovered'),play:async()=>{await resetRecoveryNotices();await appNotifications.publish({id:'story-recovered',type:'chat.incident',severity:'error',title:'Interrupted chat needs attention',resolved:true,revision:2});}};
export const SharedOutage:Story={render:()=>recoveryRender('Shared runtime interruption'),play:async()=>{await resetRecoveryNotices();await appNotifications.publish({id:crypto.randomUUID(),type:'chat.incident',severity:'error',title:'3 interrupted chats need attention',detail:'2 runtime interruptions. Open the affected chats, inspect current work and tool results, then choose Continue where work remains. Accepted inputs were not resent.',sessionId:'chat-a',sessionIds:['chat-a','chat-b','chat-c'],revision:2});}};
export const PhoneSharedOutage:Story={...SharedOutage,globals:{viewport:{value:'phone390',isRotated:false}}};

// Network duration does not change the attention policy. These states carry
// connection details locally and deliberately produce no notification receipts.
export const ProlongedOffline:Story={render:()=>recoveryRender('Offline · waiting for a connection'),play:resetRecoveryNotices};
export const InactiveRetryBudgetExpired:Story={render:()=>recoveryRender('Waiting for renewed activity · automatic recovery remains available'),play:resetRecoveryNotices};
export const WakeAndCatchUp:Story={render:()=>recoveryRender('Up to date after waking · no recovery notice'),play:resetRecoveryNotices};
export const AccessRequired:Story={render:()=>recoveryRender('GitHub Inbox · access required'),play:async()=>{
  await resetRecoveryNotices();
  const id=crypto.randomUUID();
  await appNotifications.publish({id,type:'chat.incident',severity:'error',title:'GitHub Inbox · Permission required',detail:'Grant repository access in GitHub settings, then return to continue. Saved Inbox items are retained.',revision:1,attentionVersion:1,occurrences:1,actionLabel:'Access corrected'},async()=>{
    await appNotifications.publish({id,type:'chat.incident',severity:'error',title:'Access restored',resolved:true,revision:2});
  });
}};
export const PhoneAccessRequired:Story={...AccessRequired,globals:{viewport:{value:'phone390',isRotated:false}}};

// Exercise shared receipts: swipes must also remove history and counts.
const phoneRender=()=>html`<header style="height:calc(var(--ui-nav-height) + env(safe-area-inset-top,0px));padding-top:env(safe-area-inset-top,0px);box-sizing:border-box;display:flex;justify-content:space-between;align-items:center;background:var(--ui-surface-nav);color:var(--ui-text)"><span>Chiso</span><chiso-notification-bell compact></chiso-notification-bell></header><main style="padding:24px;color:var(--ui-text);font:var(--ui-text-md)/1.5 var(--ui-font-sans)"><p>Swipe a notice left or right to dismiss it. Open Notifications to swipe older notices or scroll through history.</p><button @click=${()=>show('error','Repository access required','Reconnect GitHub to continue.','Access corrected')}>Show error</button><input placeholder="Open keyboard"><chiso-notification-host></chiso-notification-host></main>`;
export const PhoneSwipeQueue:Story={render:phoneRender,globals:{viewport:{value:'phone390',isRotated:false}},play:async()=>{
  await resetRecoveryNotices();
  for(let i=1;i<=4;i++) await show(i===1 ? 'error' : 'warning',i===1 ? 'Repository access required' : `Queued notice ${i}`,'Swipe either direction. Dismissal removes the receipt from Notifications.','Access corrected');
}};
export const PhoneLandscapeSwipe:Story={...PhoneSwipeQueue,globals:{viewport:{value:'phone390',isRotated:true}}};
export const PhoneGroupedIncident:Story={...PhoneSwipeQueue,play:async()=>{
  await resetRecoveryNotices();
  await appNotifications.publish({id:crypto.randomUUID(),type:'chat.incident',severity:'error',title:'3 interrupted chats need attention',detail:'Inspect each chat before continuing.',sessionId:'chat-a',sessionIds:['chat-a','chat-b','chat-c'],sessionNames:{'chat-a':'Release','chat-b':'Inbox','chat-c':'Review'},revision:1,occurrences:3,attentionVersion:1});
}};
export const PhoneReducedMotion:Story={...PhoneSwipeQueue,parameters:{chromatic:{prefersReducedMotion:'reduce'}}};

// The action deliberately keeps history, so closure is owned by the shared host.
export const ActionClosesBubble:Story={render:()=>html`<main style="padding:24px;color:var(--ui-text);font:var(--ui-text-md)/1.5 var(--ui-font-sans)"><h2>Notification actions</h2><p data-action-result role="status">Activate Open chat with the pointer, Enter or Space.</p><button @click=${async()=>{const n=appNotifications.history.find(n=>n.id.startsWith('story-action-'));if(n) await appNotifications.publish({...n,revision:2,title:'Release chat needs attention · updated',detail:'The refreshed action closes this bubble too.'});}}>Refresh notification</button><chiso-notification-bell></chiso-notification-bell><chiso-notification-host></chiso-notification-host></main>`,play:async()=>{
  await resetRecoveryNotices();
  await appNotifications.publish({id:'story-action-'+crypto.randomUUID(),type:'chat.incident',severity:'warning',title:'Release chat needs attention',detail:'Opening the chat keeps its read receipt in history.',actionLabel:'Open chat',revision:1},()=>{document.querySelector('[data-action-result]')?.replaceChildren(document.createTextNode('Open chat activated. The read receipt remains in history.'));});
  await show('warning','Another notice remains','Activating Open chat leaves this notice available.');
}};
export const PhoneActionClosesBubble:Story={...ActionClosesBubble,globals:{viewport:{value:'phone390',isRotated:false}}};
