import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import './chiso-chat-visualization.js';

const root = '/home/demo/project';
const projectPath = `${root}/storyboard/connections.html`;
const artifactPath = '/home/demo/artifacts/connections.html';
const document = `<!doctype html><html><head><style>body{font:16px system-ui;background:#f7f2dd;color:#203040;padding:24px}button{padding:10px 16px}</style></head><body><h1>Project connections</h1><p id="status">Ready</p><button onclick="document.getElementById('status').textContent='Clicked'">Interact</button></body></html>`;

const fixture: ApiFixture = ({ url, method }) => {
  if (method !== 'GET' || !url.pathname.endsWith('/api/sdk-chats/storybook-visualization/utility/raw')) return fixtureJSON({ error: 'File unavailable' }, 404);
  const path = url.searchParams.get('path');
  if (path === projectPath || path === artifactPath) return new Response(document, { headers: { 'Content-Type': 'application/octet-stream' } });
  return new Response('', { status: path?.endsWith('unreadable.html') ? 403 : path?.endsWith('oversized.html') ? 413 : 404 });
};

interface Args { mode: string; path: string; remoteHost: string }
const meta = {
  title: 'Chat/Inline visualization',
  tags: ['autodocs'],
  parameters: { apiFixture: fixture },
  args: { mode: 'wide', path: artifactPath, remoteHost: '' },
  render: (args: Args) => html`<div style="width:min(100%,760px);margin:auto"><chiso-chat-visualization .path=${args.path} .projectPath=${root} .sessionId=${'storybook-visualization'} .remoteHost=${args.remoteHost} .mode=${args.mode}></chiso-chat-visualization></div>`,
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<Args>;

export const Wide: Story = {};
export const InProject: Story = { args: { path: projectPath } };
export const Narrow: Story = { args: { mode: '' } };
export const Phone: Story = { globals: { viewport: { value: 'phone390', isRotated: false } } };
export const RemoteArtifact: Story = { args: { remoteHost: 'source-machine' } };
export const Missing: Story = { args: { path: '/home/demo/artifacts/missing.html' } };
export const Unreadable: Story = { args: { path: '/home/demo/artifacts/unreadable.html' } };
export const NonHTML: Story = { args: { path: '/home/demo/artifacts/notes.txt' } };
export const Oversized: Story = { args: { path: '/home/demo/artifacts/oversized.html' } };
