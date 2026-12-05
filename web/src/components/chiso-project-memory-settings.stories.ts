import { html } from 'lit';
import type { Meta, StoryObj } from '@storybook/web-components';
import './chiso-project-memory-settings.js';

const meta = {
  title: 'Chat/Project memory settings',
  component: 'chiso-project-memory-settings',
} satisfies Meta;
export default meta;

export const Unavailable: StoryObj = {
  render: () => html`<chiso-project-memory-settings projectId="storybook-project"></chiso-project-memory-settings>`,
};
