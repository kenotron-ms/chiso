import { html } from 'lit';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { appNotifications } from '../lib/app-notifications.js';
import { ChisoStore } from '../state.js';
import { SessiondType } from '../types.js';
import { createVoiceFixture } from '../stories/voice-fixture.js';
import './shell-actions.js';
import './screen-header.js';
import '../components/title-bar.js';
const meta:Meta = {
  title:'Shell/Global notification actions', component:'chiso-shell-actions', parameters:{layout:'fullscreen',fullBleed:true},
  render:args=>{
    const count=1+Number(!!args.library)+Number(!!args.utility)+Number(!!args.terminal)+Number(!!args.navigation);
    const control=args.compact ? '--ui-control-lg' : '--ui-control-sm';
    const gap=args.compact ? '--ui-space-1' : '--ui-space-4';
    return html`<main style=${`position:relative;--ui-global-actions-width:calc(${count} * var(${control}) + ${count-1} * var(${gap}) + var(--ui-space-5))`}>
      <chiso-ui-screen-header heading=${args.heading || 'New Chat'} show-on-phone></chiso-ui-screen-header>
      <chiso-shell-actions style="position:absolute;right:var(--ui-space-5);top:0" .compact=${!!args.compact} .library=${!!args.library} .terminal=${!!args.terminal} .navigation=${!!args.navigation} .utility=${!!args.utility} .utilityOpen=${!!args.utilityOpen}></chiso-shell-actions>
      <p style="padding:var(--ui-space-6)">${args.message || 'Notifications is last unless the utility trigger follows it.'}</p>
    </main>`;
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
export const Unread:Story={play:async()=>{await appNotifications.publish({id:'shell-story-unread',type:'storybook',severity:'info',title:'Update available from any screen'});}};

export const PhoneNavigation:Story={args:{heading:"Navigation",compact:true,navigation:true},globals:{viewport:{value:"phone390",isRotated:false}}};

export const PhoneTerminal:Story={globals:{viewport:{value:'phone390',isRotated:false}},render:()=>{
  const paneStore=new ChisoStore();
  paneStore.applySessiond({type:SessiondType.WorkspaceList,workspaces:[{workspaceId:'bell-story',name:'Terminal',paneCount:1}]});
  paneStore.applySessiond({type:SessiondType.Composition,workspaceId:'bell-story',panes:[{paneId:1,title:'Pane 1',cols:80,rows:24}],layout:''});
  return html`<main style="position:relative"><chiso-title-bar shell-actions .paneStore=${paneStore} .voiceController=${createVoiceFixture()} .terminalActive=${true} style="padding-right:calc(2 * var(--ui-control-lg) + var(--ui-space-1) + var(--ui-space-5))"></chiso-title-bar><chiso-shell-actions compact terminal style="position:absolute;right:var(--ui-space-5);top:0"></chiso-shell-actions><p>Pane selection, search, files, microphone and Settings remain available.</p></main>`;
}};

export const ChatUtilityClosed:Story={args:{heading:'Chat',library:true,utility:true,utilityOpen:false}};
