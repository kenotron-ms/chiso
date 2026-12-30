import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import type { SDKChat } from '../lib/sdk-chats.js';
import type { CONTINUATION_HARNESSES, ContinuationCatalog } from './chiso-chat-continuation.js';
import './chiso-chat-continuation.js';

interface Args { source?: SDKChat; destination: (typeof CONTINUATION_HARNESSES)[number]; catalog?: ContinuationCatalog; error: string; blocked: boolean; switching: boolean }
const chat: SDKChat = {
  id:'continuation-story', projectPath:'/workspace/release', title:'Prepare the next release',
  harness:'codex', nativeId:'source-thread', state:'ready', createdAt:'2026-11-30T08:00:00Z',
};
const catalog: ContinuationCatalog = {
  model:'opencode/nemotron-3.5-lightning-free', effort:'',
  models:[
    {id:'opencode/nemotron-3.5-lightning-free', label:'Nemotron 3.5 Lightning', efforts:[], defaultEffort:''},
    {id:'opencode/big-pickle', label:'Big Pickle', efforts:['low','high'], defaultEffort:'low'},
  ],
};
const meta = {
  title:'Chat/Fork chat',
  args:{destination:'opencode', catalog, error:'', blocked:false, switching:false},
  render:(args:Args) => html`<chiso-chat-continuation .chat=${args.source ?? chat} .catalog=${args.catalog} .selectedDestination=${args.destination}
    .destinations=${['opencode','claude','amplifier-unified','crush']}
    .error=${args.error} .blocked=${args.blocked} .switching=${args.switching}></chiso-chat-continuation>`,
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<Args>;
export const ChooseModel: Story = {};
export const Forking: Story = {args:{switching:true}};

export const DestinationFailure: Story = {args:{error:'Could not prepare OpenCode. Try again or choose a different model.'}};

export const AmplifierProvider: Story = {args:{
  destination:'amplifier-unified',
  catalog:{provider:'openai', providers:['openai','anthropic'], model:'gpt-6.2-sol', effort:'',
    models:[{id:'gpt-6.2-sol',label:'GPT-6.2-Sol',efforts:['low','medium','high'],defaultEffort:'low'}]},
}};

export const CrushWithoutEffort: Story = {args:{
  source:{...chat, harness:'crush', model:'openai/example'},
  destination:'crush',
  catalog:{provider:'configured', model:'openai/example', models:[{id:'openai/example', label:'Example'}]},
}};
