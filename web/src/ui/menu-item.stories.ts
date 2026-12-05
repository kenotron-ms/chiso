import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import './menu.js';
import './button.js';

const meta = {
  title: 'Components/Menu Item',
  tags: ['autodocs'],
  parameters: { layout: 'fullscreen' },
  render: () => html`<div style="position:relative;min-height:360px;padding:var(--ui-space-7);background:var(--ui-surface-nav)">
    <chiso-ui-button variant="secondary">Project options</chiso-ui-button>
    <chiso-ui-menu label="Project actions">
      <chiso-ui-menu-item>New chat</chiso-ui-menu-item>
      <chiso-ui-menu-item href="https://example.com/project">Open project site</chiso-ui-menu-item>
      <chiso-ui-menu-item disabled>Unavailable action</chiso-ui-menu-item>
      <div role="separator"></div>
      <chiso-ui-menu-item tone="danger">Remove project</chiso-ui-menu-item>
    </chiso-ui-menu>
  </div>`,
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;
export const Actions: Story = {};
export const PhoneSheet: Story = { globals: { viewport: { value: 'phone390', isRotated: false } } };
