import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { DEFAULT_RESOLVED_CONFIG, parseResolvedConfig, type ResolvedConfig } from '../lib/config.js';
import { APP_THEMES, BACKDROPS } from '../lib/app-appearance.js';
import { isLightTheme } from '../lib/theme.js';
import { DEFAULT_VOICE_STATUS, type VoiceStatus } from '../lib/voice-settings.js';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import '../ui/dialog.js';
import type { ChisoUITextField } from '../ui/text-field.js';
import './settings-surface.js';
import { AGENT_LIBRARY_NAMES, type ChisoAgentLibrary } from './chiso-agent-library.js';
import type { ChisoSettingsSurface, SettingsSection } from './settings-surface.js';

const remotes = {
  connected: [
    { id:'ssh:build-box', name:'build-box', target:'dev@build-box', transport:'ssh', managed:true, state:'connected', probe:'present' },
  ],
  discovered: [
    { id:'ssh:gpu-01', name:'gpu-01', target:'dev@gpu-01', transport:'ssh', managed:false, state:'never-connected', probe:'present' },
    { id:'ssh:research-lab', name:'research-lab', target:'dev@research-lab.example', transport:'ssh', managed:true, state:'never-connected', probe:'absent' },
  ],
  errors: [
    { id:'ssh:archive', name:'archive', target:'dev@archive', transport:'ssh', managed:true, state:'unreachable', probe:'unknown', error:'No route to host' },
  ],
};

const openAIConfigured: VoiceStatus = {
  ...DEFAULT_VOICE_STATUS,
  enabled:true,
  mode:'openai_key',
  endpoint:'https://api.openai.com/v1',
  model:'gpt-realtime-2.1',
  keySource:'stored',
  keyConfigured:true,
  configPath:'~/.config/muxterm/config.toml',
  keyPath:'~/.config/muxterm/voice_api_key',
};

const azureEntra: VoiceStatus = {
  ...DEFAULT_VOICE_STATUS,
  enabled:true,
  mode:'azure_entra',
  endpoint:'https://team.openai.azure.com/openai/v1',
  model:'gpt-realtime',
  entraScope:'https://ai.azure.com/.default',
  allowedScopes:['https://ai.azure.com/.default', 'https://cognitiveservices.azure.com/.default'],
  configPath:'~/.config/muxterm/config.toml',
};

const azureKeyMissing: VoiceStatus = {
  ...DEFAULT_VOICE_STATUS,
  mode:'azure_key',
  endpoint:'https://team.openai.azure.com/openai/v1',
  model:'gpt-realtime',
  configPath:'~/.config/muxterm/config.toml',
};

function fixtureForVoice(initialVoice: VoiceStatus): ApiFixture {
  let voice = initialVoice;
  const agents = Object.entries(AGENT_LIBRARY_NAMES).map(([id,name])=>({id,name,installation:id==='codex'?'present':'absent',enabled:id==='codex',auth:id==='codex'?'verified':'unknown',runtime:'stopped',revision:1,version:id==='codex'?'1.2.3':undefined,latestVersion:'1.2.4',updateAvailable:id==='codex'}));
  return ({ url, method, init }) => {
    if(url.pathname.endsWith('/api/ai/providers'))return fixtureJSON([{id:'openai',name:'OpenAI',configured:true,source:'settings',saved:true}]);
    if (url.pathname.endsWith('/api/ai/library') && method === 'GET') return fixtureJSON({agents});
    if (url.pathname.endsWith('/api/ai/library/reconcile')) return fixtureJSON({},202);
    const selected=url.pathname.match(/\/api\/ai\/library\/([^/]+)(?:\/(refresh|enable|disable|install|update))?$/);
    if(selected){const agent=agents.find(a=>a.id===selected[1]);if(!agent)return fixtureJSON({},404);if(selected[2]==='install'||selected[2]==='update')return new Response('Installer unavailable',{status:503});if(selected[2]==='enable')agent.enabled=true;if(selected[2]==='disable')agent.enabled=false;return fixtureJSON({agents:[agent]});}
    if (url.pathname.endsWith('/api/remotes') && method === 'GET') return fixtureJSON(remotes);
    if (url.pathname.endsWith('/api/sdk-chat-start-options') && method === 'GET') return fixtureJSON([
      {harness:'copilot',provider:'github'},
    ]);
    if (url.pathname.endsWith('/api/ai/antigravity/auth') && method === 'GET') return fixtureJSON({mode:'google',apiKeyDetected:false,installed:false,installSupported:true});
    if (url.pathname.endsWith('/api/ai/antigravity/login') && method === 'GET') return fixtureJSON({state:'idle'});
    if ((url.pathname.endsWith('/api/ai/agents/versions') && method === 'GET') || (url.pathname.endsWith('/api/ai/agents/versions/refresh') && method === 'POST')) return fixtureJSON({agents:[
      {harness:'codex',installed:true,version:'0.150.0',latestVersion:'0.160.0',updateAvailable:true,checkedAt:'2026-11-14T07:00:00Z'},
      {harness:'amplifier',installed:true,version:'0.1.0',updateAvailable:false,checkedAt:'2026-11-14T07:00:00Z'},
      ...['claude','copilot','opencode','pi','deepseek'].map(harness => ({harness,installed:false,updateAvailable:false,checkedAt:'2026-11-14T07:00:00Z'})),
    ]});
    if (url.pathname.endsWith('/api/ai/agents/runtimes') && method === 'GET') return fixtureJSON({agents:['codex','claude','copilot','opencode','pi','deepseek','amplifier','amplifier-unified','antigravity'].map(harness => ({harness,scope:harness === 'amplifier' ? 'amplifier' : 'shared',state:'running',activeChats:0}))});
    if (url.pathname.endsWith('/api/ai/unified/connection') && method === 'GET') return fixtureJSON({mode:'local',url:'',installed:false,installSupported:true,tokenConfigured:false,connected:false});
    if (url.pathname.endsWith('/api/update/status') && method === 'GET') return fixtureJSON({
      currentVersion:'0.14.0', latestVersion:'0.14.0', updateAvailable:false,
      canUpdate:false, devBuild:true, method:'unsupported', reason:'Development build',
    });
    if (url.pathname.endsWith('/api/update/automatic') && method === 'GET') return fixtureJSON({
      enabled:false, eligible:false, phase:'off', reason:'Development builds cannot install automatic releases.',
    });
    if (url.pathname.endsWith('/api/voice/settings')) {
      if (method === 'GET') return fixtureJSON(voice);
      if (method === 'PUT') {
        const input = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        voice = {
          ...voice,
          enabled:input['enabled'] === true,
          mode:input['mode'] === 'azure_entra' || input['mode'] === 'azure_key' || input['mode'] === 'openai_key' ? input['mode'] : voice.mode,
          endpoint:String(input['endpoint'] ?? ''),
          model:String(input['model'] ?? ''),
          entraScope:String(input['entraScope'] ?? ''),
          keyConfigured:typeof input['apiKey'] === 'string' && input['apiKey'] !== '' ? true : voice.keyConfigured,
          keySource:typeof input['apiKey'] === 'string' && input['apiKey'] !== '' ? 'stored' : voice.keySource,
        };
        return fixtureJSON(voice);
      }
    }
    if (url.pathname.endsWith('/api/voice/key') && method === 'DELETE') {
      voice = { ...voice, enabled:false, keyConfigured:false, keySource:'none' };
      return fixtureJSON(voice);
    }
    if (url.pathname.endsWith('/api/voice/check') && method === 'POST') {
      if (voice.mode !== 'azure_entra' && !voice.keyConfigured) {
        return fixtureJSON({ ok:false, detail:'No credential is configured for this mode.' }, 400);
      }
      return fixtureJSON({ ok:true, detail:'The Storybook sign-in fixture responded.' });
    }
    return fixtureJSON({ error:`No Storybook fixture for ${method} ${url.pathname}` }, 501);
  };
}

function agentForceRestartFixture(failed = false): ApiFixture {
  const base=fixtureForVoice(DEFAULT_VOICE_STATUS);
  let repaired=false;
  return async request=>{
    if(request.url.pathname.endsWith('/api/sdk-chat-catalog'))return fixtureJSON({models:[{id:'gpt-5.4-mini',label:'GPT-5.4 mini'}],defaultModel:'gpt-5.4-mini'});
    if(request.url.pathname.endsWith('/api/ai/agents/runtimes'))return fixtureJSON({agents:[{harness:'codex',scope:'shared',state:'running',instanceId:repaired?'shared:502':'shared:501',health:repaired?'responsive':'unknown',activeChats:repaired?0:2,activeChatsExact:false,activeChatIds:repaired?[]:['codex-project-chat','deepseek-research-chat']}]});
    if(request.url.pathname.endsWith('/api/ai/agents/codex/runtime/force-restart')){
      const body=JSON.parse(String(request.init?.body||'{}')) as {confirmed?:boolean;expectedInstanceId?:string};
      if(request.method!=='POST'||body.confirmed!==true)return new Response('Explicit confirmation required',{status:400});
      if(body.expectedInstanceId!==(repaired?'shared:502':'shared:501'))return new Response('Runtime changed since confirmation',{status:409,headers:{'X-Chiso-Runtime-Outcome':'failed'}});
      if(failed)return new Response('Shared chat runtime could not restart: executable unavailable',{status:502,headers:{'X-Chiso-Runtime-Outcome':'failed'}});
      repaired=true;
      return fixtureJSON({scope:'shared',state:'running',previousInstanceId:'shared:501',interruptedChats:2});
    }
    const response=await base(request);
    if(request.url.pathname.includes('/api/ai/library')&&response){
      const copy=response.clone();let body;try{body=await copy.json() as {agents?:Array<Record<string,unknown>>}}catch{return response}
      if(body.agents){body.agents=body.agents.map(a=>a['id']==='codex'?{...a,error:repaired?'':'The agent reported a chat runtime failure'}:a);return fixtureJSON(body)}
    }
    return response;
  };
}

function remotesLoadFailureFixture(status = 500): ApiFixture {
  const base = fixtureForVoice(DEFAULT_VOICE_STATUS);
  let failed = false;
  return request => {
    if (request.url.pathname.endsWith('/api/remotes') && request.method === 'GET' && !failed) {
      failed = true;
      // Gateway 503s recover through read retries; this default models a real server error.
      return fixtureJSON({ error:'Could not load remote hosts. Try again.' }, status);
    }
    return base(request);
  };
}

function remotesAddFailureFixture(): ApiFixture {
  const base = fixtureForVoice(DEFAULT_VOICE_STATUS);
  return request => request.url.pathname.endsWith('/api/remotes') && request.method === 'POST'
    ? fixtureJSON({ error:'That host address could not be added.' }, 400)
    : base(request);
}

function agentScanFailureFixture(): ApiFixture {
  const base=fixtureForVoice(DEFAULT_VOICE_STATUS);
  return request=>request.url.pathname.endsWith('/api/ai/library/codex/refresh')
    ? new Response('Selected agent status unavailable',{status:503}) : base(request);
}

function updateCheckFailureFixture(): ApiFixture {
  const base = fixtureForVoice(DEFAULT_VOICE_STATUS);
  return request => request.url.pathname.endsWith('/api/update/status') && request.method === 'GET'
    ? fixtureJSON({ error:'Version service unavailable.' }, 503)
    : base(request);
}

function automaticUpdateFixture(phase: 'current' | 'deferred'): ApiFixture {
  const base = fixtureForVoice(DEFAULT_VOICE_STATUS);
  let enabled = true;
  return request => {
    if (request.url.pathname.endsWith('/api/update/status') && request.method === 'GET') return fixtureJSON({
      currentVersion:'0.14.0', latestVersion:'0.14.0', updateAvailable:false,
      canUpdate:false, devBuild:false, method:'binary',
    });
    if (request.url.pathname.endsWith('/api/update/automatic')) {
      if (request.method === 'PUT') enabled = (JSON.parse(String(request.init?.body ?? '{}')) as {enabled?: boolean}).enabled === true;
      return fixtureJSON({
        enabled, eligible:true, phase:enabled ? phase : 'off', latestVersion:'0.15.0',
        message:enabled ? phase === 'deferred' ? 'Pane 1 is busy (foreground-process).' : 'Chiso is up to date.' : 'Automatic checks are off.',
        lastCheck:'2026-11-23T08:30:00Z', lastUpdate:'2026-11-22T17:00:00Z',
      });
    }
    return base(request);
  };
}

async function submitRejectedHost(canvasElement: HTMLElement): Promise<void> {
  const settings = canvasElement.querySelector<ChisoSettingsSurface>('chiso-settings-surface');
  await settings?.updateComplete;
  const field = settings?.shadowRoot?.querySelector<ChisoUITextField>('chiso-ui-text-field[aria-label="Host address"]');
  await field?.updateComplete;
  const input = field?.shadowRoot?.querySelector('input');
  if (!input || !settings) throw new Error('Host address field is missing');
  input.value = 'bad host';
  input.dispatchEvent(new InputEvent('input', { bubbles:true, composed:true }));
  await settings.updateComplete;
  const add = [...settings.shadowRoot!.querySelectorAll('chiso-ui-button')].find(button => button.textContent?.trim() === 'Add host');
  if (!add) throw new Error('Add host action is missing');
  add.click();
}

async function openAgentDetails(canvasElement:HTMLElement,harness:string):Promise<ChisoAgentLibrary> {
  const settings=canvasElement.querySelector<ChisoSettingsSurface>('chiso-settings-surface');
  if(!settings)throw Error('Settings surface is missing');await settings.updateComplete;
  const library=settings.shadowRoot?.querySelector<ChisoAgentLibrary>('chiso-agent-library');
  if(!library)throw Error('Agent library is missing');
  for(let attempt=0;attempt<50;attempt++){await library.updateComplete;const button=library.shadowRoot?.querySelector<HTMLElement>(`[data-agent="${harness}"]`);if(button){button.click();await library.updateComplete;return library}await new Promise(r=>setTimeout(r,20))}
  throw Error('Agent tile is missing');
}
async function showAgentForceRestart(canvasElement:HTMLElement,confirm=false):Promise<void> {
  const library=await openAgentDetails(canvasElement,'codex');
  library.shadowRoot?.querySelector<HTMLElement>('.runtime-menu-trigger')?.click();
  await library.updateComplete;
  const open=library.shadowRoot?.querySelector<HTMLElement>('.force-restart');
  if(!open)throw Error('Force restart action is missing');
  open.click();
  for(let attempt=0;attempt<100;attempt++){
    await library.updateComplete;
    const button=library.shadowRoot?.querySelector<HTMLElement>('.confirm-force-restart');
    if(button&&!button.hasAttribute('disabled')){if(confirm)button.click();return;}
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  throw Error('Force restart confirmation is missing or did not finish checking status');
}

function onConfigChange(event: Event): void {
  (event.target as ChisoSettingsSurface).config =
    (event as CustomEvent<{ config: ResolvedConfig }>).detail.config;
}

interface SettingsArgs { section: SettingsSection | null; config?: ResolvedConfig }

function storyConfig(globals: Record<string, unknown>): ResolvedConfig {
  const app = APP_THEMES.find(theme => theme.id === globals['appTheme'])?.id ?? 'neutral';
  const mode = globals['appMode'] === 'light' || globals['appMode'] === 'dark'
    ? globals['appMode'] : isLightTheme(String(globals['palette'] || 'tokyo-night')) ? 'light' : 'dark';
  const backdrop = BACKDROPS.find(item => item.id === globals['chatBackdrop'])?.id ?? 'contours';
  return { ...DEFAULT_RESOLVED_CONFIG, theme:{ ...DEFAULT_RESOLVED_CONFIG.theme, app, mode, backdrop } };
}

const renderPhonePage = (args: SettingsArgs, context: { globals: Record<string, unknown> }) => html`<div style="height:100dvh;display:flex;background:var(--ui-surface-base)">
  <chiso-settings-surface
    page-mode
    .config=${args.config ?? storyConfig(context.globals)}
    .openSection=${args.section}
    serverAddr="chiso.example.test"
    @config-change=${onConfigChange}
  ></chiso-settings-surface>
</div>`;

const meta = {
  title: 'Screens/Settings',
  tags: ['autodocs'],
  parameters: { layout:'fullscreen', apiFixture:fixtureForVoice(DEFAULT_VOICE_STATUS) },
  args: { section:'appearance' as SettingsSection },
  argTypes: {
    section: { control:'select', options:[null,'appearance','terminal','notifications','ai','voice','meetings','remotes','shortcuts','about'] },
  },
  render: (args: SettingsArgs, context: { globals: Record<string, unknown> }) => html`
    <chiso-ui-dialog open size="wide" label="Settings">
      <div style="flex:1;min-height:0;overflow:hidden">
        <chiso-settings-surface
          .config=${args.config ?? storyConfig(context.globals)}
          .openSection=${args.section}
          serverAddr="chiso.example.test"
          @config-change=${onConfigChange}
        ></chiso-settings-surface>
      </div>
    </chiso-ui-dialog>
  `,
} satisfies Meta<SettingsArgs>;

export default meta;
type Story = StoryObj<SettingsArgs>;
export const Appearance: Story = {};
export const PhoneAppearance: Story = { globals:{viewport:{value:'phone390',isRotated:false}}, render:renderPhonePage };
export const Terminal: Story = { args:{section:'terminal'} };
export const PhoneTerminal: Story = { args:{section:'terminal'}, globals:{viewport:{value:'phone390',isRotated:false}}, render:renderPhonePage };
export const LightAppearance: Story = { globals:{palette:'github-light',appMode:'light'} };
export const PhoneLightAppearance: Story = {
  globals:{palette:'github-light',appMode:'light',viewport:{value:'phone390',isRotated:false}},
  render:renderPhonePage,
};
export const Notifications: Story = { args: { section:'notifications' } };
export const PhoneNotifications: Story = { args:{section:'notifications'}, globals:{viewport:{value:'phone390',isRotated:false}}, render:renderPhonePage };
async function showNotificationPermission(canvasElement: HTMLElement, permission: NotificationPermission | 'unsupported') {
  const settings = canvasElement.querySelector<ChisoSettingsSurface>('chiso-settings-surface');
  if (!settings) return;
  await settings.updateComplete;
  Object.assign(settings, { _notifPermission:permission });
  await settings.updateComplete;
}
export const NotificationsEnabled: Story = {
  args:{section:'notifications'},
  play:({canvasElement}) => showNotificationPermission(canvasElement, 'granted'),
};
export const NotificationsBlocked: Story = {
  args:{section:'notifications'},
  play:({canvasElement}) => showNotificationPermission(canvasElement, 'denied'),
};
export const PhoneNotificationsBlocked: Story = {
  args:{section:'notifications'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  render:renderPhonePage,
  play:({canvasElement}) => showNotificationPermission(canvasElement, 'denied'),
};
export const NotificationsUnsupported: Story = {
  args:{section:'notifications'},
  play:({canvasElement}) => showNotificationPermission(canvasElement, 'unsupported'),
};
export const AIOff: Story = { args: { section:'ai' } };
export const AIAgentInstall: Story = {
  args:{section:'ai'},
  play:async({canvasElement})=>{await openAgentDetails(canvasElement,'claude');},
};
export const PhoneAIAgentInventory: Story = {
  args:{section:'ai'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  render:renderPhonePage,
};
export const AIAgentRuntimeMenu: Story = {
  args:{section:'ai'},
  parameters:{apiFixture:agentForceRestartFixture()},
  play:async({canvasElement})=>{const library=await openAgentDetails(canvasElement,'codex');library.shadowRoot?.querySelector<HTMLElement>('.runtime-menu-trigger')?.click();},
};
export const PhoneAIAgentRuntimeMenu: Story = {
  ...AIAgentRuntimeMenu,
  globals:{viewport:{value:'phone390',isRotated:false}},
  render:renderPhonePage,
};
export const AIAgentForceRestart: Story = {
  name:'Restart shared runtime',
  args:{section:'ai'},
  parameters:{apiFixture:agentForceRestartFixture()},
  play:async ({canvasElement}) => showAgentForceRestart(canvasElement),
};
export const PhoneAIAgentForceRestart: Story = {
  name:'Phone restart shared runtime',
  args:{section:'ai'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:agentForceRestartFixture()},
  render:renderPhonePage,
  play:async ({canvasElement}) => showAgentForceRestart(canvasElement),
};
export const AIAgentForceRestartRecovery: Story = {
  name:'Selected agent recovery',
  args:{section:'ai'},
  parameters:{apiFixture:agentForceRestartFixture()},
  play:async ({canvasElement}) => showAgentForceRestart(canvasElement, true),
};
export const AIAgentForceRestartError: Story = {
  name:'Restart failed',
  args:{section:'ai'},
  parameters:{apiFixture:agentForceRestartFixture(true)},
  play:async ({canvasElement}) => showAgentForceRestart(canvasElement, true),
};
export const AIAgentScanError: Story = {
  args:{section:'ai'},parameters:{apiFixture:agentScanFailureFixture()},
  play:async({canvasElement})=>{await openAgentDetails(canvasElement,'codex');},
};
export const VoiceOpenAIKey: Story = {
  args: { section:'voice' },
  parameters: { apiFixture:fixtureForVoice(openAIConfigured) },
};
export const VoiceAzureEntra: Story = {
  args: { section:'voice' },
  parameters: { apiFixture:fixtureForVoice(azureEntra) },
};
export const PhoneVoiceAzureEntra: Story = {
  args:{section:'voice'}, globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:fixtureForVoice(azureEntra)},
  render:renderPhonePage,
};
export const VoiceAzureKeyMissing: Story = {
  args: { section:'voice' },
  parameters: { apiFixture:fixtureForVoice(azureKeyMissing) },
};
export const Remotes: Story = { args: { section:'remotes' } };
const reconnectingBaseFixture = fixtureForVoice(DEFAULT_VOICE_STATUS);
const remotesReconnectingFixture: ApiFixture = request => request.url.pathname.endsWith('/api/remotes') && request.method === 'GET'
  ? fixtureJSON({...remotes,connected:[{...remotes.connected[0],state:'reconnecting'}]})
  : reconnectingBaseFixture(request);
export const RemotesReconnecting: Story = {args:{section:'remotes'},parameters:{apiFixture:remotesReconnectingFixture}};
export const PhoneRemotesReconnecting: Story = {args:{section:'remotes'},globals:{viewport:{value:'phone390',isRotated:false}},parameters:{apiFixture:remotesReconnectingFixture},render:renderPhonePage};
export const RemotesLoadError: Story = { name:'Remotes recover after transient 500', args:{section:'remotes'}, parameters:{apiFixture:remotesLoadFailureFixture()} };
export const RemotesRecoveredTransient: Story = { args:{section:'remotes'}, parameters:{apiFixture:remotesLoadFailureFixture(503)} };
export const PhoneRemotesLoadError: Story = { name:'Phone remotes recover after transient 500', args:{section:'remotes'}, globals:{viewport:{value:'phone390',isRotated:false}}, parameters:{apiFixture:remotesLoadFailureFixture()}, render:renderPhonePage };
export const PhoneRemotesAddError: Story = { args:{section:'remotes'}, globals:{viewport:{value:'phone390',isRotated:false}}, parameters:{apiFixture:remotesAddFailureFixture()}, render:renderPhonePage, play:async ({canvasElement}) => submitRejectedHost(canvasElement) };
export const KeyboardShortcuts: Story = { args: { section:'shortcuts' } };
export const AboutDevelopmentBuild: Story = { args: { section:'about' } };
export const AboutCheckError: Story = { args:{section:'about'}, parameters:{apiFixture:updateCheckFailureFixture()} };
export const AboutAutomaticCurrent: Story = { args:{section:'about'}, parameters:{apiFixture:automaticUpdateFixture('current')} };
export const AboutAutomaticDeferred: Story = { args:{section:'about'}, parameters:{apiFixture:automaticUpdateFixture('deferred')} };
export const PhoneAboutAutomaticCurrent: Story = {
  args:{section:'about'}, globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:automaticUpdateFixture('current')}, render:renderPhonePage,
};
export const PhoneAboutAutomaticDeferred: Story = {
  args:{section:'about'}, globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:automaticUpdateFixture('deferred')}, render:renderPhonePage,
};
export const RemotesPageMode: Story = {
  args: { section:'remotes' },
  render: (args: SettingsArgs, context: { globals: Record<string, unknown> }) => html`<div style="height:100vh;min-height:500px">
    <chiso-settings-surface
      page-mode
      .config=${args.config ?? storyConfig(context.globals)}
      .openSection=${args.section}
      serverAddr="chiso.example.test"
      @config-change=${onConfigChange}
    ></chiso-settings-surface>
  </div>`,
};

export const AIAmplifier: Story = {
  args:{ section:'ai', config:parseResolvedConfig({ai:{default_harness:'amplifier'}}) },
  parameters:{
    apiFixture: ((request: Parameters<ApiFixture>[0]) => {
      if (request.method === 'GET' && request.url.pathname.endsWith('/api/sdk-chat-start-options')) {
        return fixtureJSON([{harness:'amplifier-unified',provider:'configured'}]);
      }
      if (request.method === 'GET' && request.url.pathname.endsWith('/api/ai/unified/connection')) {
        return fixtureJSON({mode:'existing',url:'https://unified.example',installed:false,installSupported:true,tokenConfigured:true,connected:true,sessionMcpLocal:false});
      }
      return fixtureForVoice(DEFAULT_VOICE_STATUS)(request);
    }) satisfies ApiFixture,
  },
};

function harnessDefaultsStory(model: string, effort: string): Story {
  return {
    args:{ section:'ai', config:parseResolvedConfig({ ai:{
      default_harness:'codex', harness_defaults:{ codex:{ model, effort } },
    } }) },
    parameters:{
      apiFixture: ((request: Parameters<ApiFixture>[0]) => {
        if (request.url.pathname.endsWith('/api/sdk-chat-start-options')) return fixtureJSON([{harness:'codex',provider:'openai'}]);
        if (request.url.pathname.endsWith('/api/sdk-chat-catalog')) return fixtureJSON({ models:[
          {id:'gpt-6.2-sol',label:'GPT-6.2 Sol',efforts:['low','medium','high']},
          {id:'fast-model',label:'Fast model',efforts:[]},
        ] });
        return fixtureForVoice(DEFAULT_VOICE_STATUS)(request);
      }) satisfies ApiFixture,
    },
    play:async ({canvasElement}) => {
      const settings = canvasElement.querySelector<ChisoSettingsSurface>('chiso-settings-surface');
      await settings?.updateComplete;
      const harness = settings?.shadowRoot?.querySelector('chiso-ui-select[label="Harness"]') as HTMLElementTagNameMap['chiso-ui-select'] | undefined;
      if (!harness) throw new Error('Harness defaults selector is missing');
      harness.value = 'codex';
      harness.dispatchEvent(new Event('change'));
      await settings?.updateComplete;
    },
  };
}

export const AISavedHarnessDefaults = harnessDefaultsStory('gpt-6.2-sol', 'high');
export const AIUnavailableHarnessDefault = harnessDefaultsStory('previous-model', 'high');
export const AIModelWithoutReasoningEffort = harnessDefaultsStory('fast-model', '');

// A generic entry starts at the mobile section list; section stories exercise direct entry.
export const PhoneSectionList: Story = { args:{section:null}, globals:{viewport:{value:'phone390',isRotated:false}}, render:renderPhonePage };
export const NarrowSectionList: Story = { args:{section:null}, globals:{viewport:{value:'phone320',isRotated:false}}, render:renderPhonePage };
export const PhoneAboutDirectEntry: Story = { args:{section:'about'}, globals:{viewport:{value:'phone390',isRotated:false}}, render:renderPhonePage };
export const PhoneLongAppearance: Story = { globals:{viewport:{value:'phone390',isRotated:false}}, render:renderPhonePage };
