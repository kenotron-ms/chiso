import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import './chiso-work-bubbles.js';
import { bubbleKey, selectBubble } from '../lib/work-bubbles.js';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';

const namespace='e'.repeat(64);
const works=[
  {id:'bubble-254',reference:'Work #254',title:'Deliver floating Work plans',status:'active',projectIds:['bubble-story'],plan:[{id:'design',title:'Match the approved elevated design',status:'done'},{id:'verify',title:'Verify live plans and navigation',status:'in_progress'},{id:'release',title:'Publish the verified release',status:'pending'}]},
  {id:'bubble-253',reference:'Work #253',title:'Keep routine progress quiet',status:'done',projectIds:['another-project'],plan:[{id:'quiet',title:'Keep the composer available',status:'done'}]},
];
const fixture:ApiFixture=({url})=>url.pathname.endsWith('/api/sdk-work')
  ? new Response(JSON.stringify({work:works}),{headers:{'Content-Type':'application/json','X-Chiso-Work-Scope':namespace}})
  : fixtureJSON({error:'No floating-plan fixture for this request'},404);
const meta:Meta={
  title:'Work/Floating plans',component:'chiso-work-bubbles',
  parameters:{layout:'fullscreen',fullBleed:true,apiFixture:fixture,docs:{story:{inline:false}}},
  render:()=>{
    const key=bubbleKey('bubble-story','bubble-story',namespace);
    works.forEach(item=>selectBubble(key,item.id,true));
    return html`<div style="position:relative;height:650px;background:var(--ui-surface-base);color:var(--ui-text);padding:20px;box-sizing:border-box"><p>Selected Work from different projects stays available across the app.</p><chiso-work-bubbles hostId="bubble-story" projectId="bubble-story"></chiso-work-bubbles></div>`;
  },
};
export default meta;
type Story=StoryObj;
export const Selected:Story={};
export const Phone:Story={globals:{viewport:{value:'mobile1',isRotated:false}}};
