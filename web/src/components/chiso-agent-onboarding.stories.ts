import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { DEFAULT_RESOLVED_CONFIG } from '../lib/config.js';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import { AGENT_LIBRARY_NAMES } from './chiso-agent-library.js';
import './chiso-agent-onboarding.js';

const fixture: ApiFixture = ({ url, method }) => {
  if(url.pathname.endsWith('/api/remotes'))return fixtureJSON({connected:[]});
  if(url.pathname.endsWith('/api/sdk-chat-catalog'))return fixtureJSON({models:[],defaultModel:''});
  if(url.pathname.endsWith('/api/ai/providers'))return fixtureJSON([{id:'openai',name:'OpenAI',configured:false,source:'none',saved:false}]);
  if (url.pathname.endsWith('/api/ai/library')) return fixtureJSON({
    full: true,
    agents: Object.entries(AGENT_LIBRARY_NAMES).map(([id, name]) => ({
      id, name, installation: 'absent', enabled: false, auth: 'unknown',
      runtime: 'stopped', revision: 1, ready: false, updateAvailable: false,
    })),
  });
  if (url.pathname.endsWith('/api/config')) return fixtureJSON({
    ai: { default_harness: 'antigravity', harness_defaults: {}, onboarding_completed: method === 'PATCH' },
  });
  return fixtureJSON({}, 404);
};

const meta: Meta = {
  title: 'Onboarding/Agents',
  component: 'chiso-agent-onboarding',
  parameters: { layout: 'fullscreen', fullBleed: true, apiFixture: fixture },
  args: { loading: false, loadError: '', providerOnly:false },
  render: args => html`<div style="height:100dvh"><chiso-agent-onboarding
    .config=${DEFAULT_RESOLVED_CONFIG} .providerOnly=${args.providerOnly} .loading=${args.loading} .loadError=${args.loadError}
  ></chiso-agent-onboarding></div>`,
};
export default meta;
type Story = StoryObj;

export const Grid: Story = {};
export const PhoneGrid: Story = { globals: { viewport: { value: 'phone390', isRotated: false } } };
export const Loading: Story = { args: { loading: true } };
export const LoadFailure: Story = { args: { loading: true, loadError: 'Couldn’t load setup' } };

export const AndroidProviders: Story = { args: { providerOnly:true }, globals: { viewport: { value: 'phone390', isRotated:false } } };
