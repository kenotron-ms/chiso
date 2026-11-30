import { html } from 'lit';
import type { Meta, StoryObj } from '@storybook/web-components';
import './mux-project-memory-settings.js';

const meta = {
  title: 'Chat/Project memory settings',
  component: 'mux-project-memory-settings',
} satisfies Meta;
export default meta;

export const Unavailable: StoryObj = {
  render: () => html`<mux-project-memory-settings projectId="storybook-project"></mux-project-memory-settings>`,
};
