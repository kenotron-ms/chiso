import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import {fixtureJSON,type ApiFixture} from '../stories/api-fixture.js';
import './mux-chat-purge.js';
import type { ChatPurgeBatch } from './mux-chat-purge.js';
const receipt = (state='preview'):ChatPurgeBatch => ({id:'a'.repeat(32),state,createdAt:'2026-12-04T12:00:00Z',cutoff:'2026-09-01T00:00:00Z',missingDates:2,excluded:1,more:false,sqlite:'Goal rows are logically removed. SQLite pages become reusable; file shrinkage is not promised.',items:[
  {id:'1'.repeat(32),title:'Investigate terminal reconnect',harness:'codex',archivedAt:'2026-06-12T10:00:00Z',state:state==='complete'?'purged':state==='running'?'purged':'eligible',native:'Retained native history; Muxterm-owned cleanup is available',fileBytes:12480},
  {id:'2'.repeat(32),title:'Release checklist',harness:'claude',archivedAt:'2026-07-10T10:00:00Z',state:state==='complete'?'purged':state==='running'?'pending':'eligible',native:state==='complete'?'Native history removed through harness API (deleted)':'Delete exclusively owned native history through the harness API',fileBytes:25670},
]});
let example=receipt();
const apiFixture:ApiFixture=({url,method,init})=>{
  if(url.pathname==='/api/sdk-chat-purges' && method==='GET')return fixtureJSON({batches:[]});
  if(url.pathname==='/api/sdk-chat-purges')return fixtureJSON(example=receipt());
  if(url.pathname.startsWith('/api/sdk-chat-purges/')) {
    const body=init?.body ? JSON.parse(String(init.body)) as {action?:string;ids?:string[]} : {};
    if(body.action==='confirm') {example={...example,state:'running',items:example.items.map(item=>({...item,state:body.ids?.includes(item.id)?'pending':'unselected'}))};}
    if(body.action==='step') {const next=example.items.find(item=>item.state==='pending'||item.state==='failed');if(next)next.state='purged';if(example.items.every(item=>item.state==='purged'||item.state==='unselected'||item.state==='skipped'))example.state='complete';}
    return fixtureJSON(example);
  }
  return fixtureJSON([]);
};
const meta={title:'Composites/Archived chat purge',parameters:{layout:'fullscreen',fullBleed:true,apiFixture},render:()=>html`<mux-chat-purge open .batch=${receipt()}></mux-chat-purge>`} satisfies Meta;
export default meta;
type Story=StoryObj<typeof meta>;
export const Cutoff:Story={render:()=>html`<mux-chat-purge open></mux-chat-purge>`};
export const Preview:Story={};
export const PhonePreview:Story={globals:{viewport:{value:'phone390',isRotated:false}}};
export const Progress:Story={render:()=>html`<mux-chat-purge open .batch=${receipt('running')}></mux-chat-purge>`};
export const Completed:Story={render:()=>html`<mux-chat-purge open .batch=${receipt('complete')}></mux-chat-purge>`};
export const Empty:Story={render:()=>html`<mux-chat-purge open .batch=${{...receipt(),items:[]}}></mux-chat-purge>`};
export const FailedAndRestored:Story={render:()=>html`<mux-chat-purge open .batch=${{...receipt('running'),items:receipt().items.map((item,index)=>({...item,state:index?'skipped':'failed',detail:index?'Restored since preview':'Cannot remove an owned file: permission denied'}))}}></mux-chat-purge>`};
