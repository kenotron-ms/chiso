import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import './chiso-provider-settings.js';

const providers = [
  { id:'openai', name:'OpenAI', supportsProfiles:true, configured:true, source:'settings', saved:true,apiKey:true,subscription:true,subscriptionName:'ChatGPT',signedIn:false },
  { id:'anthropic', name:'Anthropic', supportsProfiles:true, configured:false, source:'none', saved:false },
  { id:'gemini', name:'Google Gemini', configured:false, source:'none', saved:false },
];
const fixture:ApiFixture=({url,method})=>{
  if(url.pathname.endsWith('/api/remotes'))return fixtureJSON({connected:[]});
  if(url.pathname.endsWith('/api/sdk-chat-catalog'))return fixtureJSON({models:[{id:'openai/example',label:'OpenAI · Example model'}],defaultModel:'openai/example'});
  if(url.pathname.endsWith('/auth'))return fixtureJSON({provider:'openai',state:'disconnected',signedIn:false});
  if(url.pathname.endsWith('/api/ai/providers'))return fixtureJSON(providers);
  if(url.pathname.endsWith('/key')&&method!=='GET')return fixtureJSON({saved:method==='PUT'});
  return fixtureJSON({},404);
};
const meta:Meta={
  title:'Settings/Providers',component:'chiso-provider-settings',
  parameters:{layout:'padded',apiFixture:fixture},
  render:()=>html`<chiso-provider-settings></chiso-provider-settings>`,
};
export default meta;
type Story=StoryObj;
export const Configured:Story={};
export const Phone:Story={render:()=>html`<chiso-provider-settings providerOnly></chiso-provider-settings>`,globals:{viewport:{value:'phone390',isRotated:false}}};
export const Empty:Story={parameters:{apiFixture:()=>fixtureJSON(providers.map(p=>({...p,configured:false,source:'none',saved:false})))}};
export const LoadFailure:Story={parameters:{apiFixture:()=>fixtureJSON({},503)}};
export const LocalEndpoint:Story={render:()=>html`<chiso-provider-settings .adding=${true}
  .connectionName=${'Local studio'} .baseUrl=${'http://localhost:1234/v1'} .modelIDs=${'studio, studio-mini'}></chiso-provider-settings>`};
