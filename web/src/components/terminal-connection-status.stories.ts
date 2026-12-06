import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import './terminal-connection-status.js';

const meta = {
  title: 'Patterns/Terminal connection',
  args: { phase:'retrying', fatal:false, message:'', detail:'' },
  render: (args) => html`<div style="max-width:900px;border:1px solid var(--ui-border)">
    <chiso-terminal-connection-status .phase=${args.phase} .fatal=${args.fatal}
      .message=${args.message} .detail=${args.detail} .nextAttemptAt=${Date.now()+8000}></chiso-terminal-connection-status>
    <p style="padding:24px;color:var(--ui-text-muted)">Terminal output stays here while the connection recovers.</p>
  </div>`,
} satisfies Meta;
export default meta;
type Story = StoryObj;
export const Connecting: Story = {};
export const Waiting: Story = {args:{phase:'waiting'}};
export const Offline: Story = {args:{phase:'offline'}};
export const Unavailable: Story = {args:{phase:'waiting',fatal:true,message:'Cannot reach the terminal service.',detail:'The terminal service is unavailable. Check the server connection, then retry.'}};
