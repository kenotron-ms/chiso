import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { chatListFixture, resetChatListFixture, rejectNextFinishedWorkSweep } from '../stories/chat-list-fixture.js';
import { sdkChats, type SDKChat, type SDKProject } from '../lib/sdk-chats.js';
import type { ChisoChatList, ChisoChatWorkspace } from './chiso-chat-list.js';
import type { ChisoUIDialog } from '../ui/dialog.js';
import type { ChisoUIButton } from '../ui/button.js';
import type { ChisoUIListRow } from '../ui/list-row.js';
import type { ChisoUIMenuItem } from '../ui/menu-item.js';
import './chiso-chat-list.js';

function view(selectedSession = 'chat-editor', phone = false, empty = false, linkedLane = false, failProjectUpdate = false) {
  resetChatListFixture(empty, linkedLane, failProjectUpdate);
  return html`<div style="box-sizing:border-box;width:${phone ? '335px' : '348px'};max-width:100vw;min-height:844px;padding:var(--ui-space-4);background:var(--ui-surface-nav);color:var(--ui-text)">
    <chiso-chat-list .selectedSession=${selectedSession}></chiso-chat-list>
  </div>`;
}

const meta = {
  title:'Composites/Chat list', tags:['autodocs'],
  parameters:{layout:'fullscreen',fullBleed:true,apiFixture:chatListFixture},
  render:() => view(),
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ProjectsAndPinned: Story = {};
export const AddFolder: Story = { play:async ({canvasElement}) => {
  const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  const action = list?.shadowRoot?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Add folder"]');
  if (!action) throw new Error('The Add folder action did not render');
  action.click();
} };
export const PhoneAddFolder: Story = {
  globals:{viewport:{value:'phone390',isRotated:false}},
  render:() => view('chat-editor',true),
  play:AddFolder.play,
};
const openProjectActions = async ({canvasElement}: {canvasElement: HTMLElement}) => {
  const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  const project = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'atlas');
  project?.shadowRoot?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Project options for Atlas"]')?.click();
};
export const ProjectActions: Story = { play:openProjectActions };
export const PhoneProjectActions: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true),play:ProjectActions.play };
const remoteProjectView = (phone = false) => {
  resetChatListFixture();
  const project: SDKProject = {id:'remote-build',name:'Build workspace',path:'/home/demo/build',remoteHost:'ssh:build-box'};
  sdkChats.remoteHosts = [{id:'ssh:build-box',name:'build-box',state:'connected'}];
  return html`<div style="box-sizing:border-box;width:${phone ? '335px' : '348px'};max-width:100vw;min-height:844px;padding:var(--ui-space-4);background:var(--ui-surface-nav);color:var(--ui-text)">
    <chiso-chat-workspace .model=${{id:project.id,name:project.name,project,remoteHost:project.remoteHost,chats:[],laneIds:new Set<string>()}}></chiso-chat-workspace>
  </div>`;
};
const openRemoteProjectActions = async ({canvasElement}: {canvasElement: HTMLElement}) => {
  const project = canvasElement.querySelector<ChisoChatWorkspace>('chiso-chat-workspace');
  await project?.updateComplete;
  project?.shadowRoot?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Project options for Build workspace"]')?.click();
};
export const RemoteProjectActions: Story = {render:() => remoteProjectView(),play:openRemoteProjectActions};
export const PhoneRemoteProjectActions: Story = {globals:{viewport:{value:'phone390',isRotated:false}},render:() => remoteProjectView(true),play:openRemoteProjectActions};
const remoteChatView = (phone = false) => {
  resetChatListFixture();
  sdkChats.remoteHosts = [{id:'ssh:build-box',name:'build-box',state:'connected'}];
  const chat: SDKChat = {id:'remote-chat',remoteHost:'ssh:build-box',projectPath:'/home/demo',title:'Build status',harness:'codex',state:'idle',createdAt:'2026-11-12T10:00:00Z'};
  return html`<div style="box-sizing:border-box;width:${phone ? '335px' : '348px'};max-width:100vw;min-height:844px;padding:var(--ui-space-4);background:var(--ui-surface-nav);color:var(--ui-text)">
    <chiso-chat-workspace .model=${{id:'ungrouped:ssh:build-box',name:'Chat',remoteHost:'ssh:build-box',chats:[chat],laneIds:new Set<string>()}}></chiso-chat-workspace>
  </div>`;
};
const openRemoteChatActions = async ({canvasElement}: {canvasElement: HTMLElement}) => {
  const group = canvasElement.querySelector<ChisoChatWorkspace>('chiso-chat-workspace');
  await group?.updateComplete;
  group?.shadowRoot?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Remote options for ssh:build-box"]')?.click();
};
export const RemoteChatActions: Story = {render:() => remoteChatView(),play:openRemoteChatActions};
export const PhoneRemoteChatActions: Story = {globals:{viewport:{value:'phone390',isRotated:false}},render:() => remoteChatView(true),play:openRemoteChatActions};
const showProjectActionError = async (context: {canvasElement: HTMLElement}) => {
  await openProjectActions(context);
  const list = context.canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  const project = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'atlas');
  await project?.updateComplete;
  [...(project?.shadowRoot?.querySelectorAll<ChisoUIMenuItem>('chiso-ui-menu-item') ?? [])].find(item => item.textContent?.includes('Unpin project'))?.click();
};
export const ProjectActionError: Story = { render:() => view('chat-editor',false,false,false,true), play:showProjectActionError };
export const PhoneProjectActionError: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true,false,false,true), play:showProjectActionError };
const showPinnedActionError = async ({canvasElement}: {canvasElement: HTMLElement}) => {
  const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  list?.shadowRoot?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Project options for Atlas"]')?.click();
  await list?.updateComplete;
  [...(list?.shadowRoot?.querySelectorAll<ChisoUIMenuItem>('chiso-ui-menu-item') ?? [])].find(item => item.textContent?.includes('Unpin project'))?.click();
};
export const PinnedActionError: Story = { render:() => view('chat-editor',false,false,false,true), play:showPinnedActionError };
export const PhonePinnedActionError: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true,false,false,true), play:showPinnedActionError };
const openMoveChat = async ({canvasElement}: {canvasElement: HTMLElement}) => {
  const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  const project = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'atlas');
  const row = [...(project?.shadowRoot?.querySelectorAll<HTMLElement>('.chat-row') ?? [])].find(node => node.querySelector<ChisoUIListRow>('chiso-ui-list-row')?.label === 'Build and deployment logs');
  row?.querySelector<ChisoUIButton>('.action.more')?.click();
  await project?.updateComplete;
  [...(row?.querySelectorAll<ChisoUIMenuItem>('chiso-ui-menu-item') ?? [])].find(item => item.textContent?.includes('Move to project'))?.click();
};
export const MoveChatActions: Story = { play:openMoveChat };
export const PhoneMoveChatActions: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true),play:openMoveChat };
export const Empty: Story = { render:() => view('',false,true) };
export const AnotherSelectedChat: Story = { render:() => view('chat-notes') };
export const ArchivedExpanded: Story = { play:async ({canvasElement}) => {
  const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  const archived = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'archived');
  archived?.shadowRoot?.querySelector<ChisoUIListRow>('.group')?.click();
} };
export const ArchivedChatMenu: Story = { play:async ({canvasElement}) => {
  const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  const archived = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'archived');
  archived?.shadowRoot?.querySelector<ChisoUIListRow>('.group')?.click();
  await archived?.updateComplete;
  archived?.shadowRoot?.querySelector<ChisoUIButton>('.chat-row .action.more')?.click();
} };
export const PhoneList: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true) };
export const PhoneArchivedExpanded: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true), play:ArchivedExpanded.play };
const openProjectEditor = async ({canvasElement}: {canvasElement: HTMLElement}) => {
  const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  const project = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'atlas');
  project?.shadowRoot?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Edit Atlas"]')?.click();
};
export const EditProject: Story = { play:openProjectEditor };
export const PhoneEditProject: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true), play:openProjectEditor };
const showEditProjectError = async (context: {canvasElement: HTMLElement}) => {
  await openProjectEditor(context);
  const list = context.canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  const project = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'atlas');
  await project?.updateComplete;
  project?.shadowRoot?.querySelector<ChisoUIButton>('.editor-actions chiso-ui-button[variant="primary"]')?.click();
};
export const EditProjectError: Story = { render:() => view('chat-editor',false,false,false,true), play:showEditProjectError };
export const PhoneEditProjectError: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true,false,false,true), play:showEditProjectError };
const openProjectFolderPicker = async (context: {canvasElement:HTMLElement}) => {
  await openProjectEditor(context);
  const list = context.canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  const project = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'atlas');
  await project?.updateComplete;
  await project?.shadowRoot?.querySelector<ChisoUIDialog>('chiso-ui-dialog')?.updateComplete;
  const picker = project?.shadowRoot?.querySelector<HTMLElement>('chiso-folder-picker');
  picker?.shadowRoot?.querySelector<HTMLElement>('.trigger')?.click();
  for (let attempt=0; attempt<20; attempt++) {
    await project?.updateComplete;
    if (picker?.shadowRoot?.querySelector('.menu')) return;
    await new Promise(resolve => setTimeout(resolve,50));
  }
  throw new Error('The project folder picker did not open');
};
export const EditProjectFolderPicker: Story = { play:openProjectFolderPicker };
export const PhoneEditProjectFolderPicker: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true),play:openProjectFolderPicker };
const openProjectRemoval = async ({canvasElement}: {canvasElement: HTMLElement}) => {
  const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  const project = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'atlas');
  project?.shadowRoot?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Project options for Atlas"]')?.click();
  await project?.updateComplete;
  [...(project?.shadowRoot?.querySelectorAll<ChisoUIMenuItem>('chiso-ui-menu-item') ?? [])].find(item => item.textContent?.includes('Remove from Sessions'))?.click();
};
export const RemoveProjectConfirmation: Story = { play:openProjectRemoval };
export const PhoneRemoveProjectConfirmation: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:() => view('chat-editor',true), play:openProjectRemoval };
export const LinkedLaneArchiveConfirmation: Story = {
  render:() => view('chat-editor',false,false,true),
  play:async ({canvasElement}) => {
    const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
    await list?.updateComplete;
    const project = [...(list?.shadowRoot?.querySelectorAll<ChisoChatWorkspace>('chiso-chat-workspace') ?? [])].find(row => row.model.id === 'atlas');
    const row = [...(project?.shadowRoot?.querySelectorAll<HTMLElement>('.chat-row') ?? [])].find(node => node.querySelector<ChisoUIListRow>('chiso-ui-list-row')?.label === 'Build and deployment logs');
    row?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Options for Build and deployment logs"]')?.click();
    await project?.updateComplete;
    [...(row?.querySelectorAll<ChisoUIMenuItem>('chiso-ui-menu-item') ?? [])].find(item => item.textContent?.includes('Archive chat'))?.click();
  },
};

const archivedActionsView=()=>html`<div style="width:340px;max-width:100vw;padding:16px"><chiso-chat-workspace .filtered=${true} .model=${{id:'archived',name:'Archived',archived:true,total:1,chats:[{id:'a'.repeat(32),title:'Investigate terminal reconnect',harness:'codex',projectPath:'/projects/chiso',archived:true,state:'ready',createdAt:'2026-06-01T12:00:00Z'}]}}></chiso-chat-workspace></div>`;
const openArchivedActions=async({canvasElement}:{canvasElement:HTMLElement})=>{
  const workspace=canvasElement.querySelector<ChisoChatWorkspace>('chiso-chat-workspace');
  await workspace?.updateComplete;
  workspace?.shadowRoot?.querySelector<ChisoUIButton>('.chat-harness')?.click();
};
export const ArchivedChatActions:Story={render:archivedActionsView,play:openArchivedActions};
export const ArchivedChatActionsLight:Story={render:archivedActionsView,play:openArchivedActions,globals:{appMode:'light'}};
export const ArchivedChatActionsDark:Story={render:archivedActionsView,play:openArchivedActions,globals:{appMode:'dark'}};
export const PhoneArchivedChatActions:Story={render:archivedActionsView,play:openArchivedActions,globals:{viewport:{value:'phone390',isRotated:false}}};

export const PhoneArchivedChatActionsLight:Story={render:archivedActionsView,play:openArchivedActions,globals:{appMode:'light',viewport:{value:'phone390',isRotated:false}}};

const openFinishedWorkActions = async ({canvasElement}:{canvasElement:HTMLElement}) => {
  const list = canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  list?.shadowRoot?.querySelector<ChisoUIButton>('[accessible-label="Finished Work session actions"]')?.click();
};
const sweepFinishedWork = async (context:{canvasElement:HTMLElement}) => {
  await openFinishedWorkActions(context);
  const list = context.canvasElement.querySelector<ChisoChatList>('chiso-chat-list');
  await list?.updateComplete;
  list?.shadowRoot?.querySelector<ChisoUIMenuItem>('.sweep-actions chiso-ui-menu-item')?.click();
};
export const FinishedWorkActions:Story = {play:openFinishedWorkActions};
export const FinishedWorkActionsLight:Story = {play:openFinishedWorkActions,globals:{appMode:'light'}};
export const PhoneFinishedWorkActions:Story = {play:openFinishedWorkActions,globals:{viewport:{value:'phone390',isRotated:false}},render:()=>view('chat-editor',true)};
export const FinishedWorkArchived:Story = {play:sweepFinishedWork};
export const FinishedWorkEmpty:Story = {render:()=>view('',false,true),play:sweepFinishedWork};

export const FinishedWorkActionsDark:Story = {play:openFinishedWorkActions,globals:{appMode:'dark'}};
export const PhoneFinishedWorkEmpty:Story = {render:()=>view('',true,true),play:sweepFinishedWork,globals:{viewport:{value:'phone390',isRotated:false}}};
export const FinishedWorkRetry:Story = {render:()=>{const result=view();rejectNextFinishedWorkSweep();return result;},play:sweepFinishedWork};
