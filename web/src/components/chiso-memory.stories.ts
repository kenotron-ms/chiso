import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { waitFor } from 'storybook/test';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import type { ChisoMemory } from './chiso-memory.js';
import './chiso-memory.js';
import './title-bar.js';

const installed = [
  {id:'release-handbook', title:'Release Handbook', formatVersion:'0.3', revision:2},
  {id:'operations', title:'Operations and Incident Response Handbook', formatVersion:'0.3', revision:1},
];

function memoryFixture(): ApiFixture {
  return ({url}) => {
    if (url.pathname.endsWith('/api/sdk-memory')) return fixtureJSON(installed);
    if (url.pathname.endsWith('/api/sdk-projects/demo/knowledge-bases')) return fixtureJSON(url.searchParams.has('lenses')?{lenses:[{id:'project-handbook',name:'Handbook',purpose:'Project working agreements.'}]}:[{id:'project-notes',name:'Project decisions',kind:'project',location:'',version:3,contentRevision:3,lens:{id:'project-handbook',name:'Handbook'}}]);
 if(url.pathname.endsWith('/memory-dream'))return fixtureJSON({enabled:false,intervalHours:24,provider:'default',runs:[]});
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
  render:() => html`<chiso-memory></chiso-memory>`,
};

export const ProjectMemory: Story = {
  parameters:{apiFixture:memoryFixture()},
  render:() => html`<chiso-memory project projectId="demo"></chiso-memory>`,
};

function sourceFixture(empty = false): ApiFixture {
  return (request) => {
    if (request.url.pathname === '/api/sdk-memory/folder') {
      return empty ? new Response('No OKF pages recognized. Select a folder with an OKF index.md.', {status:422}) : new Response('archive fixture');
    }
    if (request.url.pathname === '/api/sdk-memory/preview') {
      return fixtureJSON({
        title:'Resolve runbooks', formatVersion:'0.3', digest:'sha256:fixture',
        markdown:[
          {path:'index.md',text:'---\nokf_version: "0.3"\n---\n# Resolve runbooks'},
          {path:'staging-checks.md',text:'# Staging checks\n\nConfirm the environment before deploying.'},
        ],
      });
    }
    if (request.url.pathname === '/api/sdk-folders') {
      return fixtureJSON({path:'/work',parent:'/',base:'/work',folders:['knowledge']});
    }
    return memoryFixture()(request);
  };
}

function renderMemory(folder = '') {
  return html`<chiso-memory .reviewFolder=${folder}></chiso-memory>`;
}

async function chooseSource(canvas: HTMLElement, source?: string) {
  const view = canvas.querySelector<ChisoMemory>('chiso-memory');
  if (!view) throw new Error('Memory screen is missing');
  await view.updateComplete;
  const button = view.shadowRoot?.querySelector('.add-source chiso-ui-button');
  if (!button) throw new Error('Add source button is missing');
  await waitFor(() => {
    if (button.hasAttribute('disabled')) throw new Error('Memory sources are still loading');
  });
  button.dispatchEvent(new MouseEvent('click', {bubbles:true}));
  await view.updateComplete;
  if (source) {
    const items = view.shadowRoot?.querySelectorAll('chiso-ui-menu-item');
    const choice = Array.from(items ?? []).find(item => item.textContent?.trim() === source);
    choice?.dispatchEvent(new MouseEvent('click', {bubbles:true}));
  }
}

export const SourceChooser: Story = {
  parameters:{apiFixture:sourceFixture()},
  render:() => renderMemory(),
  play:({canvasElement}) => chooseSource(canvasElement),
};

export const LocalFolderSetup: Story = {
  ...SourceChooser,
  play:({canvasElement}) => chooseSource(canvasElement, 'Local folder'),
};

export const GitHubRepositorySetup: Story = {
  ...SourceChooser,
  play:({canvasElement}) => chooseSource(canvasElement, 'GitHub repository'),
};

export const SourceReview: Story = {
  parameters:{apiFixture:sourceFixture()},
  render:() => renderMemory('/work/knowledge'),
};

export const NoRecognizedPages: Story = {
  ...SourceReview,
  parameters:{apiFixture:sourceFixture(true)},
};

export const NarrowSourceReview: Story = {
  ...SourceReview,
  render:() => html`<div style="width:min(320px, 100%);height:640px"><chiso-memory reviewFolder="/work/knowledge"></chiso-memory></div>`,
};

export const GitHubRepositoryError: Story = {
  ...GitHubRepositorySetup,
  parameters:{apiFixture:((request) => request.url.pathname === '/api/sdk-memory/github'
    ? new Response('Repository or ref was not found. Check the repository and branch.', {status:404})
    : sourceFixture()(request)) satisfies ApiFixture},
  play:async ({canvasElement}) => {
    await chooseSource(canvasElement, 'GitHub repository');
    const view = canvasElement.querySelector<ChisoMemory>('chiso-memory')!;
    await view.updateComplete;
    const field = view.shadowRoot!.querySelector<HTMLElementTagNameMap['chiso-ui-text-field']>('chiso-ui-text-field[name=repo]')!;
    await field.updateComplete;
    const input = field.shadowRoot!.querySelector('input')!;
    input.value = 'example/missing-handbook';
    input.dispatchEvent(new InputEvent('input', {bubbles:true, composed:true}));
    view.shadowRoot!.querySelector<HTMLFormElement>('#memory-github-form')!.requestSubmit();
  },
};

export const TitleBarLight: Story = { ...InstalledSources, globals:{palette:'github-light'} };
export const TitleBarPhone: Story = { ...InstalledSources, globals:{viewport:{value:'phone390',isRotated:false}}, render:() => html`<chiso-title-bar chatTitle="Memory" section="memory"></chiso-title-bar><chiso-memory></chiso-memory>` };
