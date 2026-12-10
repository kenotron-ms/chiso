import { html } from 'lit';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import './chiso-project-memory-settings.js';

const meta = {
  title: 'Chat/Project memory settings',
  component: 'chiso-project-memory-settings',
  render: () => html`<chiso-project-memory-settings projectId="storybook-project"></chiso-project-memory-settings>`,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function captureFixture(adopted: boolean, proposal = false): ApiFixture {
  const preset={id:'project-handbook',name:'Project handbook',purpose:'Build a practical handbook of current project knowledge and working agreements.',audience:'Project contributors',keep:['Explicit human preferences','Verified outcomes'],skip:['Speculation'],pageTypes:['Overview','Working agreements','Decisions','Lessons','Glossary'],updateRules:[]};
  return ({url, method}) => {
    if (method === 'HEAD' && url.pathname.endsWith('/memory/learned')) return new Response(null, {status: 200});
    if (method !== 'GET') return fixtureJSON({error: 'This story displays settings; use dev-local to save changes.'}, 501);
    if (url.pathname.includes('/sdk-chats/') && url.pathname.endsWith('/memory-settings')) return fixtureJSON({excluded:false});
    if (url.pathname.endsWith('/memory-settings')) return fixtureJSON({
      enabled: true, revision: 1, processor: adopted ? 'default' : '', lensSpec:adopted ? preset : undefined,
      lens: '# Purpose\nLearn explicit human preferences and verified project outcomes.\n\n## Skip\nCredentials, speculation and mechanical verification output.',
    });
    if (url.pathname.endsWith('/memory-processor')) return fixtureJSON({defaultAI:{harness:'claude',provider:'anthropic',model:'haiku',effort:'low'},adopted,learningQualified:true,runs:adopted ? [{status:'committed',harness:'claude',model:'claude-haiku-5-5'}] : [],reason:adopted ? '' : 'Save Project memory settings to adopt default-AI processing.',lenses:[{id:'project-handbook',name:'Project handbook',purpose:'Build a practical handbook of current project knowledge and working agreements.',audience:'Project contributors',keep:['Explicit human preferences','Verified outcomes'],skip:['Speculation'],pageTypes:['Overview','Working agreements','Decisions','Lessons','Glossary'],updateRules:[]}]});
    if (url.pathname.endsWith('/memory-dream')) return fixtureJSON({enabled:proposal,provider:'default',intervalHours:0,next:'',runs:proposal ? [{id:'dream-example',at:'2026-12-09T12:00:00Z',status:'ready',processor:{harness:'claude',provider:'anthropic',model:'claude-haiku-5-5',effort:'low'},diff:{baseRevision:3,lensRevision:1,edits:[{path:'learning/release-notes.md',before:'# Release notes\n\nUse present tense.\nUse one sentence.',after:'# Release notes\n\nWrite each release note as one plain sentence in present tense.\n\n## Evidence\n\n> I prefer present tense.'}]}}] : []});
    return fixtureJSON({error: 'No memory fixture for this route'}, 404);
  };
}

export const Unavailable: Story = {};
export const ConfiguredLearning: Story = {parameters: {apiFixture: captureFixture(true)}};
export const LearningPaused: Story = {parameters: {apiFixture: captureFixture(false)}};
export const PhoneConfiguredLearning: Story = {
  ...ConfiguredLearning,
  globals: {viewport: {value: 'phone390', isRotated: false}},
};

export const WithChatPrivacy: Story = {
  ...ConfiguredLearning,
  render:()=>html`<chiso-project-memory-settings projectId="storybook-project" sessionId="storybook-chat"></chiso-project-memory-settings>`,
};
export const DreamProposal: Story = {parameters:{apiFixture:captureFixture(true,true)}};
export const PhoneDreamProposal: Story = {
  ...DreamProposal,
  globals:{viewport:{value:'phone390',isRotated:false}},
};
