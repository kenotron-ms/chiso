import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import { AGENT_LIBRARY_NAMES, type LibraryAgent, type ChisoAgentLibrary } from './chiso-agent-library.js';

type ViewState = 'unknown' | 'absent' | 'installed' | 'enabled-stopped' | 'running' |
  'failure' | 'loading' | 'starting' | 'installing' | 'signing-in' | 'updating' | 'update' | 'favoriting' | 'favorite-failed';
function fixture(state: ViewState): ApiFixture {
  const present = !['unknown', 'absent', 'installing','favoriting','favorite-failed'].includes(state);
  const installation = state === 'unknown' ? 'unknown' : present ? 'present' : 'absent';
  const enabled = ['enabled-stopped', 'running', 'failure', 'loading', 'starting', 'signing-in', 'updating', 'update'].includes(state);
  const authenticated = ['enabled-stopped', 'running', 'failure', 'loading', 'starting', 'updating', 'update'].includes(state);
  const operationKind = state === 'signing-in' ? 'auth' : state === 'updating' ? 'update' : ['installing','favoriting'].includes(state) ? 'install' : '';
  const agents: LibraryAgent[] = Object.entries(AGENT_LIBRARY_NAMES).map(([id, name]) => ({
    id, name, installation: id === 'codex' ? installation : 'absent',
    enabled: id === 'codex' && enabled,
    auth: id === 'codex' && authenticated ? 'verified' : id === 'codex' && state === 'signing-in' ? 'pending' : 'unknown',
    runtime: id === 'codex' && state === 'running' ? 'running' : id === 'codex' && state === 'starting' ? 'starting' : id === 'codex' && state === 'unknown' ? 'unknown' : 'stopped',
    revision: 1,
    version: id === 'codex' && present ? '1.2.3' : undefined,
    latestVersion: id === 'codex' && present && !['update', 'updating'].includes(state) ? '1.2.3' : '1.2.4',
    updateAvailable: id === 'codex' && ['update', 'updating'].includes(state),
    checking: id === 'codex' && ['loading', 'starting'].includes(state),
    error: id === 'codex' && state === 'failure' ? 'The agent reported a chat runtime failure' : undefined,
    operation: id === 'codex' && operationKind ? { id: '', kind: operationKind, state: 'running', workspace: 'preview' } : undefined,
  }));
  return ({url,method})=>{
    if(url.pathname.endsWith('/api/sdk-chat-catalog'))return fixtureJSON({provider:'openai',model:'gpt-6.2',defaultModel:'gpt-6.2',models:[{id:'gpt-6.2',label:'GPT 6.2',efforts:['low','medium','high','xhigh']} ]});
    if(url.pathname.endsWith('/api/ai/library/reconcile'))return fixtureJSON({},202);
    if(url.pathname.endsWith('/api/ai/library'))return fixtureJSON({agents,full:true,choices:enabled?[{harness:'codex',provider:'openai'}]:[],favorite:['favoriting','favorite-failed'].includes(state)?{id:'favorite-preview',harness:'codex',state:state==='favoriting'?'running':'failed',stage:'install',error:state==='favorite-failed'?'Official command exited with status 130':undefined}:null});
    const selected=url.pathname.match(/\/api\/ai\/library\/([^/]+)/)?.[1];
    if(selected){if(method==='POST'&&!url.pathname.endsWith('/refresh'))return new Response('Installer unavailable',{status:503});return fixtureJSON({agents:agents.filter(a=>a.id===selected)})}
    return fixtureJSON({});
  };
}
async function details(canvasElement:HTMLElement):Promise<void>{
  const library=canvasElement.querySelector<ChisoAgentLibrary>('chiso-agent-library');if(!library)return;
  await library.updateComplete;library.shadowRoot?.querySelector<HTMLElement>('[data-agent="codex"]')?.click();
}
const meta={title:'Features/Agent library',component:'chiso-agent-library',parameters:{layout:'padded',apiFixture:fixture('installed')},render:()=>html`<chiso-agent-library></chiso-agent-library>`} satisfies Meta;
export default meta;
type Story=StoryObj<typeof meta>;
export const Grid:Story={};
export const Absent:Story={parameters:{apiFixture:fixture('absent')},play:({canvasElement})=>details(canvasElement)};
export const Installed:Story={play:({canvasElement})=>details(canvasElement)};
export const Running:Story={parameters:{apiFixture:fixture('running')},play:({canvasElement})=>details(canvasElement)};
export const Failure:Story={parameters:{apiFixture:fixture('failure')},play:({canvasElement})=>details(canvasElement)};
export const Loading:Story={parameters:{apiFixture:fixture('loading')},play:({canvasElement})=>details(canvasElement)};
export const Installing:Story={parameters:{apiFixture:fixture('installing')},play:({canvasElement})=>details(canvasElement)};
export const Update:Story={parameters:{apiFixture:fixture('update')},play:({canvasElement})=>details(canvasElement)};
export const Phone:Story={globals:{viewport:{value:'phone390',isRotated:false}},play:({canvasElement})=>details(canvasElement)};

export const Unknown: Story = { parameters: { apiFixture: fixture('unknown') }, play: ({canvasElement}) => details(canvasElement) };
export const EnabledStopped: Story = { name: 'Enabled and stopped', parameters: { apiFixture: fixture('enabled-stopped') }, play: ({canvasElement}) => details(canvasElement) };
export const Starting: Story = { parameters: { apiFixture: fixture('starting') }, play: ({canvasElement}) => details(canvasElement) };
export const OfficialSignIn: Story = { name: 'Official sign-in required', parameters: { apiFixture: fixture('signing-in') }, play: ({canvasElement}) => details(canvasElement) };
export const Updating: Story = { parameters: { apiFixture: fixture('updating') }, play: ({canvasElement}) => details(canvasElement) };
export const SettingUpDefault: Story = { parameters: { apiFixture: fixture('favoriting') }, play: ({canvasElement}) => details(canvasElement) };
export const DefaultSetupFailed: Story = { parameters: { apiFixture: fixture('favorite-failed') }, play: ({canvasElement}) => details(canvasElement) };
