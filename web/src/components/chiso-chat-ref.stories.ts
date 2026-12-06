import { html } from 'lit';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { renderChatReference } from '../lib/chat-reference.js';

const local = {sessionId:'0133a18401ab4db38f3f23c99901f202', host:''};
const remote = {sessionId:'2332a18401ab4db38f3f23c99901f202', host:'build-host'};

const meta: Meta = {
  title:'Components/Chat reference',
  render:() => html`<div style="max-inline-size:34rem; padding:var(--ui-space-5)">
    <p>Review the deployment in ${renderChatReference(local, 'Deployment review')}, then check
      ${renderChatReference(remote, 'Investigate unreleased changes in the remote build environment')}.</p>
    <p>Work #145 ${renderChatReference(local, 'Deployment review', {
      variant:'icon', label:title => `Open owner chat: ${title}`,
    })}</p>
  </div>`,
};
export default meta;
type Story = StoryObj;

export const InContent: Story = {};
export const Phone: Story = {globals:{viewport:{value:'phone390',isRotated:false}}};
