import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import './work-watch.js';
import './chiso-work-bubbles.js';
import { bubbleKey, selectBubble } from '../lib/work-bubbles.js';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';

const namespace='d'.repeat(64);
const fixture:ApiFixture=({url})=>url.pathname.endsWith('/api/sdk-work')
  ? new Response(JSON.stringify({work:[{id:'watch-example',reference:'Work #256',title:'Watch the same Work from any surface',status:'active',projectIds:['watch-story'],plan:[{id:'controls',title:'Connect the existing scoped selection',status:'in_progress'}]}]}),{headers:{'Content-Type':'application/json','X-Chiso-Work-Scope':namespace}})
  : fixtureJSON({error:'No watch fixture for this request'},404);
const meta:Meta={title:'Work/Watch control',component:'chiso-work-watch',parameters:{layout:'fullscreen',fullBleed:true,apiFixture:fixture},render:()=>{
  selectBubble(bubbleKey('watch-story','watch-story',namespace),'watch-example',false);
  return html`<div style="position:relative;min-height:600px;padding:24px;box-sizing:border-box"><p>The icon and menu action share the same selection.</p><chiso-work-watch hostId="watch-story" projectId="watch-story" workId="watch-example"></chiso-work-watch><chiso-work-watch text hostId="watch-story" projectId="watch-story" workId="watch-example"></chiso-work-watch><chiso-work-bubbles hostId="watch-story" projectId="watch-story"></chiso-work-bubbles></div>`;
}};
export default meta;
type Story=StoryObj;
export const Synchronized:Story={};
export const Phone:Story={globals:{viewport:{value:'mobile1',isRotated:false}}};
