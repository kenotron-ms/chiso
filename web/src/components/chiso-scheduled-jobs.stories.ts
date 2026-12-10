import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import './chiso-scheduled-jobs.js';
import './title-bar.js';

const now = Date.now();
const iso = (offsetHours: number) => new Date(now + offsetHours * 3600_000).toISOString();
const chats = [
  { id:'chat-release', title:'Release notes', projectPath:'/projects/chiso', harness:'codex', state:'idle', createdAt:iso(-240) },
  { id:'chat-health', title:'Service health', projectPath:'/projects/ops', harness:'codex', state:'idle', createdAt:iso(-200) },
  { id:'chat-report', title:'Weekly report', projectPath:'/projects/reports', harness:'codex', state:'idle', createdAt:iso(-160) },
  { id:'chat-review', title:'Pull request review', projectPath:'/projects/chiso', harness:'codex', state:'idle', createdAt:iso(-120) },
  { id:'chat-draft', title:'Customer update draft', projectPath:'/projects/reports', harness:'codex', state:'idle', createdAt:iso(-24) },
];
const jobs = [
  { id:'job-release', chatId:'chat-release', name:'Release notes', brief:'Summarize changes and draft release notes.', revision:2, schedule:'0 9 * * 1-5', scheduleLabel:'Weekdays at 9am', timezone:'UTC', enabled:true, nextRun:iso(14), createdAt:iso(-120) },
  { id:'job-health', chatId:'chat-health', name:'Service health', brief:'Check service status and summarize incidents.', revision:1, schedule:'0 * * * *', scheduleLabel:'Every hour', timezone:'UTC', enabled:true, activeRunId:'run-health', nextRun:iso(1), createdAt:iso(-96) },
  { id:'job-report', chatId:'chat-report', name:'Weekly report', brief:'Collect project updates for the team.', revision:1, schedule:'0 10 * * 1', scheduleLabel:'Mondays at 10am', timezone:'UTC', enabled:false, createdAt:iso(-72) },
  { id:'job-review', chatId:'chat-review', name:'Pull request review', brief:'Review new pull requests and summarize risks.', revision:3, schedule:'0 16 * * 1-5', scheduleLabel:'Weekdays at 4pm', timezone:'UTC', enabled:true, nextRun:iso(21), createdAt:iso(-48), latestRun:{ id:'run-review', jobId:'job-review', chatId:'chat-review', trigger:'scheduled', status:'failed', startedAt:iso(-3), finishedAt:iso(-2.9) } },
];
const reviewRun = {
  id:'run-review', jobId:'job-review', chatId:'chat-review', trigger:'scheduled',
  revision:3, status:'failed', startedAt:iso(-3), finishedAt:iso(-2.9),
  summary:'The review stopped before it could post a summary.',
  logs:[
    {at:iso(-3),kind:'started',message:'Opened the review conversation.'},
    {at:iso(-2.9),kind:'error',message:'The repository service was unavailable.'},
  ],
};

function jobsFixture(rows: unknown[]): ApiFixture {
  return ({ url, method }) => {
    if (method !== 'GET') return fixtureJSON({ error:'This Storybook example shows job state; use dev-local to edit or run jobs.' }, 501);
    if (url.pathname.endsWith('/api/sdk-jobs')) return fixtureJSON(rows);
    if (url.pathname.endsWith('/api/sdk-chats')) return fixtureJSON(chats);
    if (url.pathname.endsWith('/api/sdk-projects')) return fixtureJSON([]);
    if (url.pathname.endsWith('/api/sdk-jobs/job-review/runs/run-review')) return fixtureJSON(reviewRun);
    if (url.pathname.endsWith('/api/sdk-jobs/job-review/runs')) return fixtureJSON([reviewRun]);
    if (/\/api\/sdk-jobs\/[^/]+\/runs$/.test(url.pathname)) return fixtureJSON([]);
    return fixtureJSON({ error:`No story fixture for ${url.pathname}` }, 404);
  };
}

const meta = {
  title: 'Screens/Scheduled jobs',
  tags: ['autodocs'],
  parameters: { layout:'fullscreen', apiFixture:jobsFixture(jobs) },
  render: () => html`<chiso-scheduled-jobs></chiso-scheduled-jobs>`,
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;
export const Statuses: Story = {};
export const PhoneStatuses: Story = { globals:{viewport:{value:'phone390',isRotated:false}} };
export const Empty: Story = { parameters: { apiFixture:jobsFixture([]) } };
export const NewJobEditor: Story = { play:async ({canvasElement}) => {
  const host = canvasElement.querySelector('chiso-scheduled-jobs');
  await host?.updateComplete;
  host?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-page-intro chiso-ui-button[slot="action"]')?.click();
} };
export const PhoneNewJobEditor: Story = {
  ...NewJobEditor,
  globals:{viewport:{value:'phone390',isRotated:false}},
};
export const EditJobEditor: Story = { play:async ({canvasElement}) => {
  const host = canvasElement.querySelector('chiso-scheduled-jobs');
  for (let attempt=0;attempt<100;attempt++) {
    const row = [...(host?.shadowRoot?.querySelectorAll('tbody tr') ?? [])].find(item=>item.textContent?.includes('Release notes'));
    const action = row?.querySelector<HTMLElement>('.row-actions chiso-ui-button[accessible-label="Edit job"]');
    if (action?.shadowRoot?.querySelector('button')) { action.click(); return; }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error('Release notes Edit action did not appear');
} };
export const PausedJobEditor: Story = { play:async ({canvasElement}) => {
  const host = canvasElement.querySelector('chiso-scheduled-jobs');
  for (let attempt=0;attempt<100;attempt++) {
    const row = [...(host?.shadowRoot?.querySelectorAll('tbody tr') ?? [])].find(item=>item.textContent?.includes('Weekly report'));
    const action = row?.querySelector<HTMLElement>('.row-actions chiso-ui-button[accessible-label="Edit job"]');
    if (action?.shadowRoot?.querySelector('button')) { action.click(); return; }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error('Weekly report Edit action did not appear');
} };
export const FailedRunHistory: Story = { play:async ({canvasElement}) => {
  const host = canvasElement.querySelector('chiso-scheduled-jobs');
  for (let attempt=0;attempt<100;attempt++) {
    const row = [...(host?.shadowRoot?.querySelectorAll('tbody tr') ?? [])].find(item=>item.textContent?.includes('Pull request review'));
    const action = row?.querySelector<HTMLElement>('.row-actions chiso-ui-button[accessible-label="History"]');
    if (action?.shadowRoot?.querySelector('button')) { action.click(); return; }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error('Pull request review History action did not appear');
} };

export const TitleBarLight: Story = { ...Statuses, globals:{palette:'github-light'} };
export const TitleBarPhone: Story = { ...Statuses, globals:{viewport:{value:'phone390',isRotated:false}}, render:() => html`<chiso-title-bar chatTitle="Jobs" section="jobs"></chiso-title-bar><chiso-scheduled-jobs></chiso-scheduled-jobs>` };
export const Enabled: Story = { parameters:{apiFixture:jobsFixture([jobs[0]])} };
export const Paused: Story = { parameters:{apiFixture:jobsFixture([jobs[2]])} };
export const Running: Story = { parameters:{apiFixture:jobsFixture([jobs[1]])} };
export const RunError: Story = { parameters:{apiFixture:jobsFixture([jobs[3]])} };
const openArchiveMenu = async ({canvasElement}:{canvasElement:HTMLElement}) => {
  const host=canvasElement.querySelector('chiso-scheduled-jobs');
  for(let attempt=0;attempt<100;attempt++) {
    const trigger=host?.shadowRoot?.querySelector<HTMLElement>('.job-menu-trigger');
    if(trigger?.shadowRoot?.querySelector('button')) { trigger.click(); return; }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error('Job actions did not appear');
};
export const ArchiveMenu: Story = { play:openArchiveMenu };
export const PhoneArchiveMenu: Story = { ...ArchiveMenu,globals:{viewport:{value:'phone390',isRotated:false}} };
export const Archiving: Story = {
  parameters:{apiFixture:async (request:Parameters<ApiFixture>[0]) => {
    if(request.method==='POST' && request.url.pathname.endsWith('/archive')) return new Promise<Response>(()=>{});
    return jobsFixture([jobs[0]])(request);
  }},
  play:async context => {
    await openArchiveMenu(context);
    const host=context.canvasElement.querySelector('chiso-scheduled-jobs');
    await host?.updateComplete;
    host?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-menu-item')?.click();
  },
};
export const ArchiveError: Story = {
  parameters:{apiFixture:(request:Parameters<ApiFixture>[0]) => {
    if(request.method==='POST') return fixtureJSON({error:'Archive could not be saved. Try again.'},409);
    if(request.url.pathname.endsWith('/job-release')) return fixtureJSON(jobs[0]);
    return jobsFixture([jobs[0]])(request);
  }},
  play:Archiving.play,
};

const watchRows=['pending','failure','superseded','retrying','delivered','target-archived','refused','budget-exhausted'].map((state,index)=>({
  id:`watch-${state}`,chatId:'chat-review',name:`PR watch · ${state}`,brief:'Tell me when required checks succeed',revision:1,schedule:'',timezone:'UTC',enabled:!['delivered','refused','budget-exhausted'].includes(state),nextRun:iso(0.05),createdAt:iso(-index),
  watch:{sourceUrl:'https://github.com/example/project/pull/42',condition:'required_checks_success',state,checks:4,requests:8,agentInvocations:0,last:{head:'abc123def4567890',state,summary:state==='retrying'?'GitHub: rate limited':`3 required checks: ${state}`,at:iso(-0.01)}},
}));
export const PRWatches: Story = {parameters:{apiFixture:jobsFixture(watchRows)}};
export const PhonePRWatches: Story = {...PRWatches,globals:{viewport:{value:'phone390',isRotated:false}}};

export const ExhaustedPRWatch: Story = {parameters:{apiFixture:jobsFixture(watchRows.filter(row=>row.watch.state==='budget-exhausted'))}};

const commandRows=['baseline','watching','matched','retrying','delivered'].map((state,index)=>({
  id:`command-${state}`,chatId:'chat-review',name:`ACA execution · ${state}`,brief:'Projected output changes',revision:1,schedule:'',scheduleLabel:'Projected output changes · continuous',timezone:'UTC',enabled:state!=='delivered',nextRun:iso(0.02),createdAt:iso(-index),
  watch:{sourceUrl:'',condition:'change',state,checks:12,requests:12,agentInvocations:0,executionDirectory:'/projects/ops',credentialContext:'Server OS user and existing CLI login',command:{version:1,observer:{executable:'az',args:['containerapp','job','execution','list','--subscription','example','--resource-group','ops','--name','nightly','--output','json'],timeoutSeconds:15,maxOutputBytes:65536},projection:{format:'json',paths:['/name','/properties/status'],identityPath:'/name'},mode:'change',continuous:true,intervalSeconds:60},commandState:{sequence:index,baseline:{at:iso(-0.01),digest:'a19d278dca76f012'},lastError:state==='retrying'?'Command timed out or was cancelled':undefined}},
}));
export const CommandWatches: Story = {parameters:{apiFixture:jobsFixture(commandRows)}};
export const PhoneCommandWatches: Story = {...CommandWatches,globals:{viewport:{value:'phone390',isRotated:false}}};
export const CommandWatchEditor: Story = {play:async context=>{
 await NewJobEditor.play?.(context);
 const host=context.canvasElement.querySelector('chiso-scheduled-jobs');
 for(let attempt=0;attempt<100;attempt++) {
  const select=host?.shadowRoot?.querySelector<HTMLElement & {value:string}>('chiso-ui-select[label="Job type"]');
  if(select) {select.value='command';select.dispatchEvent(new Event('change',{bubbles:true}));return;}
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 throw new Error('Command watch type selector did not appear');
}};
export const PhoneCommandWatchEditor: Story = {...CommandWatchEditor,globals:{viewport:{value:'phone390',isRotated:false}}};

// The server's literal survives the browser's rounded numeric representation.
const exactNumberRows=[{...commandRows[0],name:'Exact execution count',watch:{...commandRows[0].watch,conditionValueJson:'9007199254740993',command:{...commandRows[0].watch.command,mode:'match',predicate:{op:'equals',path:'/count',value:9007199254740992}}}}];
export const ExactNumericCondition: Story = {parameters:{apiFixture:jobsFixture(exactNumberRows)}};
export const PhoneExactNumericCondition: Story = {...ExactNumericCondition,globals:{viewport:{value:'phone390',isRotated:false}}};
