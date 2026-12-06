import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import './chiso-chat-library.js';

function libraryFixture(): ApiFixture {
  let selection: string[] | null = ['project-memory','release-handbook'];
  return ({url, method, init}) => {
    if (url.pathname.endsWith('/api/sdk-memory')) return fixtureJSON([
      {id:'release-handbook',title:'Release Handbook',formatVersion:'0.3',revision:2},
      {id:'operations',title:'Operations and Incident Response Handbook',formatVersion:'0.3',revision:1},
    ]);
    if (url.pathname.endsWith('/api/sdk-chats/demo/library')) {
      if (method === 'PUT') selection = JSON.parse(String(init?.body)).sources;
      return fixtureJSON({sources:selection ?? ['project-memory'],useDefaults:selection === null,hasProject:true});
    }
    return fixtureJSON({},404);
  };
}

const meta = {
  title:'Chat/Library',
  parameters:{layout:'fullscreen',apiFixture:libraryFixture()},
  render:() => html`<header style="display:flex;justify-content:flex-end;padding:var(--ui-space-4)"><chiso-chat-library sessionId="demo" compact></chiso-chat-library></header>`,
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;
export const Picker: Story = {};
