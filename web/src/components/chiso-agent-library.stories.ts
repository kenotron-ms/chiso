import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import { AGENT_LIBRARY_NAMES, type LibraryAgent, type ChisoAgentLibrary } from './chiso-agent-library.js';

type ViewState = 'unknown' | 'absent' | 'installed' | 'enabled-stopped' | 'running' |
  'failure' | 'loading' | 'starting' | 'installing' | 'signing-in' | 'updating' | 'update' | 'favoriting' | 'favorite-failed' | 'install-failed' | 'needs-setup' | 'runtime-unavailable' | 'setup-uncertain' | 'setup-not-started' | 'access-denied' | 'update-incompatible' | 'update-failed';
function fixture(state: ViewState): ApiFixture {
  const present = !['unknown', 'absent', 'installing','favoriting','favorite-failed','install-failed','setup-not-started'].includes(state);
  const installation = state === 'unknown' ? 'unknown' : present ? 'present' : 'absent';
  const enabled = ['enabled-stopped', 'running', 'failure', 'loading', 'starting', 'signing-in', 'updating', 'update','needs-setup','runtime-unavailable','setup-uncertain'].includes(state);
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
  const selected=agents.find(agent=>agent.id==='codex')!;
  const recovery:Record<string,LibraryAgent['recovery']>={
    unknown:{code:'unconfirmed',title:'Installation needs checking',message:'Chiso couldn’t confirm access to this agent’s files. Check access to the installation, then check again.',actions:[{kind:'refresh',label:'Check again'}]},
    failure:{code:'runtime-failed',title:'The agent needs attention',message:'The agent reported a problem while working. Check its connection or finish its setup before trying again.',actions:[{kind:'refresh',label:'Check again'},{kind:'enable',label:'Finish setup'}]},
    'favorite-failed':{code:'default-setup-failed',title:'Default setup didn’t finish',message:'Your previous default is still selected. Continue setup to make this agent ready.',actions:[{kind:'favorite',label:'Try setup again'}]},
    'install-failed':{code:'setup-failed',title:'Installation didn’t finish',message:'Try again, or review the setup output to see what needs attention.',actions:[{kind:'install',label:'Retry install'},{kind:'output',label:'View setup output'}]},
    'needs-setup':{code:'setup-required',title:'Finish setting up this agent',message:'Continue the provider’s setup to make this agent available.',actions:[{kind:'enable',label:'Finish setup'},{kind:'refresh',label:'Check again'}]},
    'runtime-unavailable':{code:'runtime-unavailable',title:'Repair the agent connection',message:'A required runtime component couldn’t start. Repair reconnects the runtime only when its active work is finished.',actions:[{kind:'repair-runtime',label:'Repair runtime'},{kind:'refresh',label:'Check again'}]},
    'setup-uncertain':{code:'setup-uncertain',title:'Reconnect to your setup',message:'Chiso is keeping the original setup. Check its status instead of starting another copy.',actions:[{kind:'refresh',label:'Check status'},{kind:'reconnect',label:'Reconnect terminal'}]},
    'setup-not-started':{code:'setup-not-started',title:'Setup couldn’t start',message:'The command was not started. You can safely try this setup again.',actions:[{kind:'retry-setup',label:'Try setup again'},{kind:'refresh',label:'Check status'}]},
    'access-denied':{code:'unconfirmed',title:'Installation needs checking',message:'Chiso couldn’t confirm access to this agent’s files. Check access to the installation, then check again.',actions:[{kind:'refresh',label:'Check again'}]},
  };
  selected.recovery=recovery[state];
  if(state==='update-incompatible'){
    selected.version='0.174.0';selected.latestVersion=undefined;selected.updateAvailable=false;
    selected.updateError='Codex update unavailable: 0.175.0-alpha.9-win32-x64 is incompatible with darwin/arm64. Your current installation is kept. Refresh Codex to check again';
  }
  if(state==='update-failed'){
    selected.version='0.174.0';selected.latestVersion='0.177.0';selected.updateAvailable=false;
    selected.updateError='The last Codex update did not finish. Review its setup output, then refresh Codex before trying again.';
    selected.operation={id:'failed-update-preview',kind:'update',state:'failed',workspace:'preview',pane:1,outputAvailable:true};
    selected.recovery={code:'setup-failed',title:'Update didn’t finish',message:'Review the setup output, then refresh Codex to establish a compatible update before trying again.',actions:[{kind:'refresh',label:'Refresh Codex'},{kind:'output',label:'View setup output'}]};
  }
  if(state==='install-failed'){selected.error='Official command exited with status 1';selected.operation={id:'',kind:'install',state:'failed',workspace:'preview',pane:1};}
  if(state==='setup-uncertain'||state==='setup-not-started')selected.operation={id:'',kind:'install',state:'uncertain',workspace:'preview',commandRequested:state==='setup-uncertain'};
  if(state==='access-denied')selected.uncertainty='Configuration metadata could not be inspected';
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
export const InstallFailed:Story={parameters:{apiFixture:fixture('install-failed')},play:({canvasElement})=>details(canvasElement)};
export const FinishSetup:Story={parameters:{apiFixture:fixture('needs-setup')},play:({canvasElement})=>details(canvasElement)};
export const RuntimeUnavailable:Story={parameters:{apiFixture:fixture('runtime-unavailable')},play:({canvasElement})=>details(canvasElement)};
export const RetainedSetup:Story={parameters:{apiFixture:fixture('setup-uncertain')},play:({canvasElement})=>details(canvasElement)};
export const SetupNotStarted:Story={parameters:{apiFixture:fixture('setup-not-started')},play:({canvasElement})=>details(canvasElement)};
export const AccessDenied:Story={parameters:{apiFixture:fixture('access-denied')},play:({canvasElement})=>details(canvasElement)};
export const PhoneRecovery:Story={globals:{viewport:{value:'phone390',isRotated:false}},parameters:{apiFixture:fixture('runtime-unavailable')},play:({canvasElement})=>details(canvasElement)};

function unifiedToolsFixture(enabled:boolean,remote=false):ApiFixture {
  const fallback=fixture('enabled-stopped');
  const amplifier:LibraryAgent={id:'amplifier-unified',name:'Amplifier',installation:'present',enabled:true,auth:'verified',runtime:'stopped',revision:1,version:'1.0',updateAvailable:false,ready:true};
  return request=>{
    const path=request.url.pathname;
    if(path.endsWith('/api/ai/library'))return fixtureJSON({agents:[amplifier],full:true,choices:[{harness:'amplifier-unified',provider:'configured'}]});
    if(path.includes('/api/ai/library/amplifier-unified'))return fixtureJSON({agents:[amplifier]});
    if(path.endsWith('/api/ai/unified/connection'))return fixtureJSON({mode:remote?'existing':'local',url:remote?'https://unified.example':'http://127.0.0.1:8941',tokenConfigured:true,sessionMcp:!remote&&enabled,sessionMcpLocal:!remote});
    return fallback(request);
  };
}
async function unifiedToolsDetails(canvasElement:HTMLElement):Promise<void>{
  const library=canvasElement.querySelector<ChisoAgentLibrary>('chiso-agent-library');if(!library)return;
  await library.updateComplete;
  library.shadowRoot?.querySelector<HTMLElement>('[data-agent="amplifier-unified"]')?.click();
  await library.updateComplete;
  [...library.shadowRoot?.querySelectorAll<HTMLElement>('chiso-ui-button')||[]].find(button=>button.textContent?.trim()==='Connection settings')?.click();
  await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
}
export const AmplifierSessionTools:Story={parameters:{apiFixture:unifiedToolsFixture(true)},play:({canvasElement})=>unifiedToolsDetails(canvasElement)};
export const AmplifierSessionToolsDisabled:Story={parameters:{apiFixture:unifiedToolsFixture(false)},play:({canvasElement})=>unifiedToolsDetails(canvasElement)};
export const AmplifierRemoteTools:Story={parameters:{apiFixture:unifiedToolsFixture(false,true)},play:({canvasElement})=>unifiedToolsDetails(canvasElement)};
export const AmplifierSessionToolsPhone:Story={globals:{viewport:{value:'phone390',isRotated:false}},parameters:{apiFixture:unifiedToolsFixture(true)},play:({canvasElement})=>unifiedToolsDetails(canvasElement)};

export const IncompatibleUpdate:Story={parameters:{apiFixture:fixture('update-incompatible')},play:({canvasElement})=>details(canvasElement)};
export const PhoneIncompatibleUpdate:Story={globals:{viewport:{value:'phone390',isRotated:false}},parameters:{apiFixture:fixture('update-incompatible')},play:({canvasElement})=>details(canvasElement)};

export const UpdateFailed:Story={parameters:{apiFixture:fixture('update-failed')},play:({canvasElement})=>details(canvasElement)};
export const PhoneUpdateFailed:Story={globals:{viewport:{value:'phone390',isRotated:false}},parameters:{apiFixture:fixture('update-failed')},play:({canvasElement})=>details(canvasElement)};

function antigravityKeyFixture(saved=false):ApiFixture {
  const base=fixture('installed');
  const agent:LibraryAgent={id:'antigravity',name:'Antigravity',installation:'present',enabled:true,auth:'unknown',runtime:'stopped',revision:1,version:'1.5.15',updateAvailable:false};
  return request=>{
    const path=request.url.pathname;
    if(path.endsWith('/api/ai/antigravity/auth'))return fixtureJSON({mode:'api-key',apiKeyDetected:saved,apiKeySaved:saved,installed:true});
    if(path.endsWith('/api/ai/library'))return fixtureJSON({agents:[agent],full:true,choices:[]});
    if(path.includes('/api/ai/library/antigravity'))return fixtureJSON({agents:[agent]});
    if(path.endsWith('/api/sdk-chat-catalog'))return fixtureJSON({models:[]});
    return base(request);
  };
}
async function antigravityDetails(canvasElement:HTMLElement):Promise<void>{
  const library=canvasElement.querySelector<ChisoAgentLibrary>('chiso-agent-library');if(!library)return;
  await library.updateComplete;library.shadowRoot?.querySelector<HTMLElement>('[data-agent="antigravity"]')?.click();
}
export const GeminiAPIKey:Story={parameters:{apiFixture:antigravityKeyFixture()},play:({canvasElement})=>antigravityDetails(canvasElement)};
export const GeminiAPIKeySaved:Story={parameters:{apiFixture:antigravityKeyFixture(true)},play:({canvasElement})=>antigravityDetails(canvasElement)};
export const GeminiAPIKeyPhone:Story={globals:{viewport:{value:'phone390',isRotated:false}},parameters:{apiFixture:antigravityKeyFixture(true)},play:({canvasElement})=>antigravityDetails(canvasElement)};
