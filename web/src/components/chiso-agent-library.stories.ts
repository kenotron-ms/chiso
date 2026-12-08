import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import { AGENT_LIBRARY_NAMES, type LibraryAgent, type ChisoAgentLibrary } from './chiso-agent-library.js';

type ViewState = 'absent' | 'installed' | 'running' | 'failure' | 'loading' | 'installing' | 'update';
function fixture(state: ViewState): ApiFixture {
  const agents: LibraryAgent[] = Object.entries(AGENT_LIBRARY_NAMES).map(([id,name])=>({
    id,name,installation:id==='codex'&&state!=='absent'&&state!=='installing'?'present':'absent',
    enabled:id==='codex'&&state==='running',auth:'unknown',runtime:id==='codex'&&state==='running'?'running':'stopped',revision:1,
    version:id==='codex'&&state!=='absent'?'1.2.3':undefined,latestVersion:'1.2.4',updateAvailable:id==='codex'&&state==='update',
    checking:id==='codex'&&state==='loading',error:id==='codex'&&state==='failure'?'The agent reported a chat runtime failure':undefined,
    operation:id==='codex'&&state==='installing'?{id:'',kind:'install',state:'running',workspace:'preview'}:undefined,
  }));
  return ({url,method})=>{
    if(url.pathname.endsWith('/api/ai/library/reconcile'))return fixtureJSON({},202);
    if(url.pathname.endsWith('/api/ai/library'))return fixtureJSON({agents});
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
