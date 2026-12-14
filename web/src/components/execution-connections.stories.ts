import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { expect, userEvent, within } from 'storybook/test';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import type { ExecutionConnection } from '../lib/execution-connections.js';
import './execution-connections.js';

const connection: ExecutionConnection = {id:'storybook-resolve',scope:'storybook',provider:'resolve',name:'Team Resolve',service:'team',bindingIdentity:'storybook-binding',revision:1,disconnected:false,readiness:'unchecked',endpoint:'https://staging-resolve.amplifier.ms',audience:'api://amplifier-resolve',tenant:'example-tenant',subscription:'example-subscription',account:'member@example.com'};
const providers=[{id:'resolve',name:'Resolve',setup:['add','import','signin'],capabilities:['projects','submit','observe','receive']}];
function fixture(rows: ExecutionConnection[], unavailable=false): ApiFixture {
  return ({url,method}) => {
    if(url.pathname==='/api/resolve-setup') return fixtureJSON({clientReady:true,installSupported:true,azureAvailable:true,accounts:[{id:'example-subscription',name:'Team subscription',tenantId:'example-tenant',user:{name:'member@example.com'}}]});
    if(url.pathname==='/api/execution-connections'&&method==='GET') return unavailable ? fixtureJSON({},503) : fixtureJSON({connections:rows,providers,scope:'storybook'});
    return fixtureJSON({},501);
  };
}
const meta={title:'Settings/Sandboxes',parameters:{layout:'padded',apiFixture:fixture([connection])},render:()=>html`<chiso-execution-connections></chiso-execution-connections>`} satisfies Meta;
export default meta;
type Story=StoryObj;
export const Unchecked: Story={};
export const Connected: Story={parameters:{apiFixture:fixture([{...connection,readiness:'connected',checkedAt:'2026-12-14T14:00:00Z'}])}};
export const Forgotten: Story={parameters:{apiFixture:fixture([{...connection,disconnected:true}])}};
export const Unavailable: Story={parameters:{apiFixture:fixture([{...connection,readiness:'unavailable',checkedAt:'2026-12-14T14:00:00Z'}])}};
export const Empty: Story={parameters:{apiFixture:fixture([])}};
export const LoadError: Story={parameters:{apiFixture:fixture([],true)}};
export const Phone: Story={parameters:{viewport:{defaultViewport:'phone'},apiFixture:fixture([{...connection,name:'Team Resolve for product delivery'}])}};

export const AddConnection:Story={play:async({canvasElement})=>{const canvas=within(canvasElement);await userEvent.click(await canvas.findByRole('button',{name:'Add connection'}));await expect(canvas.findByRole('heading',{name:'Connect Resolve'})).resolves.toBeVisible();}};
export const PhoneAddConnection:Story={...AddConnection,parameters:{viewport:{defaultViewport:'phone'},apiFixture:fixture([])}};
export const AccountRequired:Story={parameters:{apiFixture:fixture([{...connection,readiness:'unavailable',issueCode:'service_auth'}])}};
