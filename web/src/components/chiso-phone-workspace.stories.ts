import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import './chiso-phone-workspace.js';

const meta: Meta = {
  title:'Onboarding/Termux', component:'chiso-phone-workspace',
  parameters:{layout:'fullscreen'},
  render:()=>html`<chiso-phone-workspace></chiso-phone-workspace>`,
};
export default meta;
type Story = StoryObj;
export const Setup: Story = {};
export const Phone: Story = {globals:{viewport:{value:'phone390',isRotated:false}}};
