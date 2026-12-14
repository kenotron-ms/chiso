import { html } from 'lit';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { appNotifications } from '../lib/app-notifications.js';
import { ChisoStore } from '../state.js';
import { SessiondType } from '../types.js';
import { createVoiceFixture } from '../stories/voice-fixture.js';
import './shell-actions.js';
import './screen-header.js';
import '../components/title-bar.js';
import '../components/chiso-sidebar.js';
const meta:Meta = {
  title:'Shell/Global notification actions', component:'chiso-shell-actions', parameters:{layout:'fullscreen',fullBleed:true},
  render:args=>{
    return html`<div style="display:flex;height:100dvh"><chiso-sidebar style="width:${args.compact ? '100%' : '280px'};${args.compact ? 'min-width:0;max-width:none' : ''}" .drawer=${!!args.compact}></chiso-sidebar><main style="flex:1;min-width:0;${args.compact ? 'display:none' : ''}">
      <chiso-ui-screen-header context="screen" heading=${args.heading || 'New Chat'} show-on-phone>
        <chiso-shell-actions slot="shell-actions" context="screen" .compact=${!!args.compact} .library=${!!args.library} .utility=${!!args.utility} .utilityOpen=${!!args.utilityOpen}></chiso-shell-actions>
      </chiso-ui-screen-header>
      <p style="padding:var(--ui-space-6)">${args.message || 'Notifications beside Settings.'}</p>
    </main></div>`;
  },
};
export default meta;
type Story=StoryObj;
export const NewChat:Story={args:{heading:'New Chat'}};
export const Terminal:Story={args:{heading:'Terminal'}};
export const JobsEmpty:Story={args:{heading:'Jobs',message:'No jobs yet.'}};
export const MemoryLoading:Story={args:{heading:'Memory',message:'Loading memory…'}};
export const SkillsError:Story={args:{heading:'Skills',message:'Skills could not be loaded.'}};
export const Connections:Story={args:{heading:'Customizations'}};
export const ChatUtilityOpen:Story={args:{heading:'Chat',library:true,utility:true,utilityOpen:true}};
export const Phone:Story={args:{heading:'New Chat',compact:true},globals:{viewport:{value:'phone390',isRotated:false}}};
export const Light:Story={globals:{appMode:'light'}};
export const Unread:Story={play:async()=>{await appNotifications.publish({id:'shell-story-unread',type:'work.state',workId:'42',severity:'info',title:'Work #42 · done'});}};

export const ModalContext:Story={render:()=>html`<chiso-ui-screen-header context="modal" heading="Settings" show-on-phone></chiso-ui-screen-header><p style="padding:var(--ui-space-6)">Modal headers have no global notification actions.</p>`};

export const PhoneTerminal:Story={globals:{viewport:{value:'phone390',isRotated:false}},render:()=>{
  const paneStore=new ChisoStore();
  paneStore.applySessiond({type:SessiondType.WorkspaceList,workspaces:[{workspaceId:'bell-story',name:'Terminal',paneCount:1}]});
  paneStore.applySessiond({type:SessiondType.Composition,workspaceId:'bell-story',panes:[{paneId:1,title:'Pane 1',cols:80,rows:24}],layout:''});
  return html`<main><chiso-title-bar context="screen" .paneStore=${paneStore} .voiceController=${createVoiceFixture()} .terminalActive=${true}></chiso-title-bar><p>Terminal controls.</p></main>`;
}};

export const ChatUtilityClosed:Story={args:{heading:'Chat',library:true,utility:true,utilityOpen:false}};
