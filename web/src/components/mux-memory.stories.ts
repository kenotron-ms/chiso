import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import './mux-memory.js';

const installed = [
  {id:'release-handbook', title:'Release Handbook', formatVersion:'0.3', revision:2},
  {id:'operations', title:'Operations and Incident Response Handbook', formatVersion:'0.3', revision:1},
];

function memoryFixture(): ApiFixture {
  return ({url}) => {
    if (url.pathname.endsWith('/api/sdk-memory')) return fixtureJSON(installed);
    if (url.pathname.endsWith('/api/sdk-projects/demo/memory')) {
      return fixtureJSON([{id:'project-notes',title:'Project decisions',formatVersion:'0.3',revision:3,pages:[{path:'decisions.md',title:'Project decisions'}]}]);
    }
    return fixtureJSON({},404);
  };
}

const meta = {
  title:'Screens/Memory',
  parameters:{layout:'fullscreen'},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const InstalledSources: Story = {
  parameters:{apiFixture:memoryFixture()},
  render:() => html`<mux-memory></mux-memory>`,
};

export const ProjectMemory: Story = {
  parameters:{apiFixture:memoryFixture()},
  render:() => html`<mux-memory project projectId="demo"></mux-memory>`,
};
