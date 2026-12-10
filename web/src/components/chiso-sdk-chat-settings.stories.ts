import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import './chiso-sdk-chat-settings.js';

const codex = {
  model:'gpt-6-sol', effort:'medium', permission:'full-permission', mode:'agent',
  permissions:['read-only','workspace-write','full-permission'], modes:['agent','plan'],
  models:[
    { id:'gpt-6-astra', label:'GPT-6-Astra', efforts:['low','medium','high'], defaultEffort:'medium' },
    { id:'gpt-6-sol', label:'GPT-6-Sol', efforts:['low','medium','high','ultra'], defaultEffort:'medium' },
    { id:'gpt-6-luna', label:'GPT-6-Luna', efforts:['low','medium','high'], defaultEffort:'medium' },
  ],
};

const claude = {
  model:'claude-sonnet', effort:'medium', permission:'read-only', mode:'plan',
  permissions:['read-only','workspace-write','full-permission'], modes:['agent','plan'],
  models:[
    { id:'claude-sonnet', label:'Claude Sonnet', efforts:['low','medium','high'], defaultEffort:'medium' },
    { id:'claude-opus', label:'Claude Opus', efforts:['medium','high'], defaultEffort:'medium' },
  ],
};

const amplifier = {
  model:'amplifier-default', effort:'', permission:'full-permission', mode:'careful',
  permissions:[], modes:[], bundle:'developer', provider:'provider-openai',
  bundles:['developer','research'], providers:['provider-openai','provider-anthropic'],
  modeOptions:[
    { name:'careful', description:'Check each step before changing files.' },
    { name:'explore', description:'Inspect the project and report findings.' },
    { name:'plan', description:'Prepare a plan before acting.' },
  ],
  models:[{ id:'amplifier-default', label:'Bundle default', efforts:[] }],
};

function settingsFixture(initial: Record<string, unknown>, failLoad = false, failFirstLoad = false): ApiFixture {
  let settings = { ...initial, admissionConfiguration:'storybook-configuration' };
  let getCount = 0;
  return ({ url, method, init }) => {
    if (url.pathname.endsWith('/api/sdk-chats/storybook-chat/settings')) {
      if (method === 'GET') return failLoad || (failFirstLoad && getCount++ === 0)
        ? new Response('Settings are unavailable for this chat.', { status:503 })
        : fixtureJSON(settings);
      if (method === 'PATCH') {
        settings = { ...settings, ...JSON.parse(String(init?.body || '{}')) as Record<string, unknown> };
        return fixtureJSON(settings);
      }
    }
    return fixtureJSON({ error:`No chat-settings fixture for ${method} ${url.pathname}` }, 501);
  };
}

interface ChatSettingsArgs { harness: string; turnBusy: boolean }

const meta = {
  title:'Composites/Chat settings',
  tags:['autodocs'],
  parameters:{ layout:'fullscreen', apiFixture:settingsFixture(codex) },
  args:{ harness:'codex', turnBusy:false },
  argTypes:{ harness:{ control:'select', options:['codex','claude','amplifier','amplifier-unified'] } },
  render:(args: ChatSettingsArgs) => html`
    <div style="position:fixed;inset:auto 16px 16px;box-sizing:border-box;width:calc(100% - 32px);max-width:780px;margin:auto;padding:var(--ui-space-5);border:1px solid var(--ui-border);border-radius:var(--ui-radius-xl);background:var(--ui-surface-raised)">
      <div style="min-height:52px;color:var(--ui-text-muted)">Message the agent…</div>
      <chiso-sdk-chat-settings sessionId="storybook-chat" .harness=${args.harness} .turnBusy=${args.turnBusy}></chiso-sdk-chat-settings>
    </div>`,
} satisfies Meta<ChatSettingsArgs>;

export default meta;
type Story = StoryObj<ChatSettingsArgs>;
export const Codex: Story = {};
export const ClaudePlan: Story = { args:{ harness:'claude' }, parameters:{ apiFixture:settingsFixture(claude) } };
export const Amplifier: Story = { args:{ harness:'amplifier' }, parameters:{ apiFixture:settingsFixture(amplifier) } };
export const TurnBusy: Story = { args:{ turnBusy:true } };
export const LoadError: Story = { parameters:{ apiFixture:settingsFixture(codex,true) } };
export const LoadRecovery: Story = {
  parameters:{apiFixture:settingsFixture(codex,false,true)},
};
export const NoModels: Story = {
  parameters:{ apiFixture:settingsFixture({...codex,model:'',models:[]}) },
  play:async ({canvasElement}) => {
    const settings = canvasElement.querySelector('chiso-sdk-chat-settings');
    for (let attempt = 0; attempt < 20; attempt++) {
      const summary = settings?.shadowRoot?.querySelector('chiso-ui-choice-picker.model-picker')?.shadowRoot?.querySelector<HTMLElement>('summary');
      if (summary) { summary.click(); return; }
      await new Promise(resolve => setTimeout(resolve,50));
    }
    throw new Error('The model picker did not render');
  },
};

const unified = {
  provider:'provider-openai',
  providers:['provider-openai'],
  model:'gpt-6-sol',
  effort:'medium',
  models:codex.models,
  configurationRevision:3,
  unifiedConfiguration:{ bundle:'foundation', nextBundle:'developer', model:'gpt-6-sol' },
  unifiedBundles:[{ value:'foundation', label:'Foundation' }, { value:'developer', label:'Developer' }],
  unifiedModes:{ available:true, active:'plan', modes:[{ name:'plan', description:'Inspect and plan before making changes.' }] },
  unifiedAccess:{ mode:'ask', source:'workspace', revision:'storybook', overrides:{ session:{ mode:'inherit' } } },
};

async function openExecutionPicker({ canvasElement }: { canvasElement: HTMLElement }) {
  const settings = canvasElement.querySelector('chiso-sdk-chat-settings');
  for (let attempt = 0; attempt < 20; attempt++) {
    const summary = settings?.shadowRoot?.querySelector('chiso-ui-choice-picker.execution-picker')
      ?.shadowRoot?.querySelector<HTMLElement>('summary');
    if (summary) { summary.click(); return; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('The Unified execution picker did not render');
}

export const UnifiedExecution: Story = {
  args:{ harness:'amplifier-unified' },
  parameters:{ apiFixture:settingsFixture(unified) },
  play:openExecutionPicker,
};

export const UnifiedWithoutModes: Story = {
  args:{ harness:'amplifier-unified' },
  parameters:{ apiFixture:settingsFixture({
    ...unified, unifiedModes:{ available:false, modes:[] }, unifiedBundles:[], unifiedAccess:null,
    unifiedConfiguration:{ bundle:'foundation' },
  }) },
  play:openExecutionPicker,
};

// Application-native failure stays local and keeps its diagnostic reference.
export const AgentSignInRequired: Story = {
 parameters:{ apiFixture:(({url}) => url.pathname.endsWith('/settings')
  ? new Response('Sign in to this agent in AI Settings, then retry. Reference: read-example (authentication).', {status:502, headers:{'X-Chiso-Error-Origin':'application','X-Chiso-Error-Code':'authentication'}})
  : fixtureJSON({})) satisfies ApiFixture },
};
export const DeferredControls: Story = {
 render:() => html`<div style="padding:24px"><chiso-sdk-chat-settings sessionId="storybook-chat" harness="codex" .deferLoad=${true}></chiso-sdk-chat-settings></div>`,
};

export const SavedControls: Story = {
  play:async ({canvasElement}) => {
    const element=canvasElement.querySelector('chiso-sdk-chat-settings') as unknown as {settings?:unknown;savedSettings:boolean;loading:boolean;updateComplete:Promise<unknown>};
    for(let attempt=0;attempt<50 && !element?.settings;attempt++)await new Promise(resolve=>setTimeout(resolve,25));
    element.savedSettings=true;element.loading=false;await element.updateComplete;
  },
};
export const SavedControlsPhone: Story = {...SavedControls,globals:{viewport:{value:'phone390',isRotated:false}}};

export const QuietReadiness: Story = {
  parameters:{apiFixture:(({url}) => url.pathname.endsWith('/settings')
    ? new Promise<Response>(() => {}) : fixtureJSON({})) satisfies ApiFixture},
};
export const QuietReadinessPhone: Story = {...QuietReadiness,globals:{viewport:{value:'phone390',isRotated:false}}};
