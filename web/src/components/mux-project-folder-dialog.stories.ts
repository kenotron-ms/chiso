import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import './mux-project-folder-dialog.js';

const fixture: ApiFixture = ({ url }) => {
  const path = url.searchParams.get('path') || '/home/demo';
  return fixtureJSON({ path, parent:'/home', base:'/home/demo', folders:['.config', 'notes', 'projects'] });
};

const meta = {
  title:'Composites/Project folder dialog',
  tags:['autodocs'],
  parameters:{layout:'fullscreen',apiFixture:fixture},
  render:() => html`<mux-project-folder-dialog></mux-project-folder-dialog>`,
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ChooseFolder: Story = { play:({canvasElement}) => {
  const picker = canvasElement.querySelector('mux-project-folder-dialog');
  if (!picker) throw new Error('The project folder dialog did not mount');
  picker.show();
} };
