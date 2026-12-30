import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import './chiso-unified-providers.js';

const rows = [
  {id:'studio',module:'provider-chat-completions',model:'studio-mini',models:['studio','studio-mini']},
  {id:'work',module:'provider-openai',model:'example',models:['example']},
];
const fixture:ApiFixture=({url})=>url.pathname.endsWith('/api/ai/unified/providers')
  ?fixtureJSON({providers:rows,host:'fixture'}):fixtureJSON({},404);
const meta:Meta={
  title:'Settings/Unified providers',component:'chiso-unified-providers',
  parameters:{layout:'padded',apiFixture:fixture},
  render:()=>html`<chiso-unified-providers .expanded=${true} .rows=${rows} .host=${'fixture'}
    .selected=${rows[0].id} .model=${rows[0].model}></chiso-unified-providers>`,
};
export default meta;
type Story=StoryObj;
export const Connected:Story={};
export const Add:Story={render:()=>html`<chiso-unified-providers .expanded=${true} .adding=${true}
  .moduleID=${'provider-chat-completions'} .url=${'http://localhost:1234/v1'} .name=${'studio'}></chiso-unified-providers>`};
export const Unavailable:Story={render:()=>html`<chiso-unified-providers .expanded=${true}
  .error=${'Connect Amplifier Unified first'}></chiso-unified-providers>`};
