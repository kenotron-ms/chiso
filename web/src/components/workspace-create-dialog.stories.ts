import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import './workspace-create-dialog.js';

interface WorkspaceCreateArgs { busy:boolean; connecting:boolean; error:string }
const meta = {
  title:'Composites/Workspace create dialog', tags:['autodocs'],
  args:{busy:false,connecting:false,error:''},
  render:(args:WorkspaceCreateArgs) => html`<div style="min-height:600px;background:var(--ui-surface-base);color:var(--ui-text)"><chiso-workspace-create-dialog open .busy=${args.busy} .connecting=${args.connecting} .error=${args.error}></chiso-workspace-create-dialog></div>`,
} satisfies Meta<WorkspaceCreateArgs>;
export default meta;
type Story = StoryObj<WorkspaceCreateArgs>;
export const Desktop: Story = {};
export const Phone: Story = {globals:{viewport:{value:'phone390',isRotated:false}}};
export const Busy: Story = {args:{busy:true}};
export const Light: Story = {globals:{palette:'github-light'}};

export const Connecting: Story = {args:{connecting:true}};
export const Unconfirmed: Story = {args:{error:'Workspace creation could not be confirmed. Check existing workspaces before retrying.'}};
