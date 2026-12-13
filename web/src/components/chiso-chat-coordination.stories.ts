import type { InboxSource } from '../lib/work-inbox.js';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import { sdkChats, type SDKChat } from '../lib/sdk-chats.js';
import type { ChisoChatCoordination } from './chiso-chat-coordination.js';
import './chiso-chat-coordination.js';

const projectId = 'storybook-project';
const intake = 'storybook-work-intake';
const builder = 'storybook-work-builder';
const reviewer = 'storybook-work-reviewer';
const openCodeWorker = 'storybook-work-opencode';
const unifiedWorker = 'storybook-work-unified';
const longTitle = 'Trace the invitation delivery across the worker, remote deployment and archived launch conversations';
const longSession = 'storybook-long-session';
const unloadedSession = 'storybook-unloaded-session';
const archivedSession = 'storybook-archived-session';
const now = '2026-11-18T18:30:00Z';
const chats: SDKChat[] = [
  {id:longSession, workspaceId:projectId, title:longTitle, harness:'codex', state:'ready', projectPath:'/work/member-welcome', createdAt:now},
  { id:unifiedWorker, workspaceId:projectId, title:'Amplifier Unified verification', harness:'amplifier-unified', state:'ready', projectPath:'/work/member-welcome', createdAt:now },
  { id:intake, workspaceId:projectId, title:'Member welcome planning', harness:'codex', state:'ready', projectPath:'/work/member-welcome', createdAt:now },
  { id:builder, workspaceId:projectId, title:'Build invitations', harness:'codex', state:'working', projectPath:'/work/member-welcome', createdAt:now },
  { id:reviewer, workspaceId:projectId, title:'Review onboarding', harness:'codex', state:'ready', projectPath:'/work/member-welcome', createdAt:now },
  { id:openCodeWorker, workspaceId:projectId, title:'OpenCode implementation', harness:'opencode', state:'working', projectPath:'/work/member-welcome', createdAt:now },
];
const unloadedChat: SDKChat = {...chats[0]!, id:unloadedSession, title:'Unloaded delivery investigation'};
const archivedChat: SDKChat = {...chats[0]!, id:archivedSession, title:'Archived launch discussion', archived:true};
const base = { createdBy:{kind:'chat',sessionId:intake}, reviewerSessionId:'', sessionIds:[], projectIds:[projectId], labels:[], dependsOn:[], waitingOn:[], ownerSessionId:'', revision:2, createdAt:now, updatedAt:now, updates:[] };
const work = [
  {...base, id:'resolve-ready', title:'Delegate project search to Resolve', status:'open', readiness:'draft', execution:{target:'resolve',service:'team-resolve',allowed:['submit','upload']}, nextAction:'Select execution, then file the checked goal.'},
  {...base, id:'resolve-return', title:'Verify the Resolve search implementation', status:'active', readiness:'ready', ownerSessionId:builder, execution:{target:'resolve',service:'team-resolve',allowed:['submit','upload']}, resolveRun:{operationId:'chiso-work-resolve-return-goal-1',stateDirectory:'/private/chiso/resolve/resolve-return',phase:'received',reference:{instance_id:'search-implementation',project_id:'project-search'},lifecycle:'completed',reportedOutcome:'Implementation returned',receivedPath:'/private/chiso/returns/project-search'}, progress:'Source received; browser verification is pending.'},
  {...base, id:'confirmed-dispatch', title:'Continue after delayed startup confirmation', status:'active', readiness:'ready', ownerSessionId:builder, goalCondition:'Verify the invitation flow.', goalRevision:1, goalFiledRevision:1, progress:'The original startup receipt is confirmed. Verification continues.', dispatch:{clientRef:'confirmed-attempt',sessionId:builder,state:'sent',goalMode:'native'}, updates:[{id:'uncertain-history',at:now,actor:{kind:'external-tool'},status:'blocked',text:'Native goal activation could not be confirmed.'},{id:'owner-checkpoint',at:now,actor:{kind:'chat',sessionId:builder},status:'active',text:'Implementation is in progress.'},{id:'confirmed-history',at:now,actor:{kind:'external-tool'},status:'active',text:'Confirmed the original worker received kickoff; no command was replayed.'}]},
  {...base, id:'unconfirmed-dispatch', title:'Inspect startup awaiting its receipt', status:'active', readiness:'ready', ownerSessionId:builder, dispatch:{clientRef:'pending-attempt',sessionId:builder,state:'uncertain',goalMode:'native',detail:'Native goal activation could not be confirmed.'}},
  {...base, id:'confirmed-human-blocker', title:'Choose the invitation sender account', status:'active', readiness:'ready', ownerSessionId:builder, needsHuman:true, blockedReason:'Choose which account should send invitations.', dispatch:{clientRef:'confirmed-human-attempt',sessionId:builder,state:'sent',goalMode:'native'}},
  {...base, id:'cancelled-startup', title:'Cancelled startup keeps its receipt history', status:'cancelled', readiness:'ready', dispatch:{clientRef:'cancelled-attempt',sessionId:builder,state:'uncertain',detail:'Historical startup uncertainty; Work was cancelled.'}},
  {...base, id:'finished-startup', title:'Finished Work keeps its receipt history', status:'done', readiness:'ready', dispatch:{clientRef:'finished-attempt',sessionId:builder,state:'uncertain',detail:'Historical startup uncertainty; Work is finished.'}},
  {...base, id:'session-cases', title:'Inspect linked session references', brief:'Known, unloaded, archived and unavailable conversations.', status:'active', readiness:'ready', ownerSessionId:longSession, reviewerSessionId:'', sessionIds:[builder, unloadedSession, archivedSession, 'unavailable-session']},
  { ...base, id:'invite-copy', title:'Review invitation wording', brief:'Check the welcome invitation before the pilot goes out.', status:'review', readiness:'ready', progress:'Copy and examples are ready to inspect.', labels:['onboarding','pilot'], updates:[{id:'review-update',at:now,actor:{kind:'chat',sessionId:builder},status:'review',text:'Drafted two versions and shared the preview.',evidence:['Preview in worker chat']}] },
  { ...base, id:'launch-date', title:'Choose a launch date', brief:'The invitation schedule needs a date.', status:'blocked', readiness:'ready', needsHuman:true, blockedReason:'Choose which week the pilot should begin.', labels:['pilot'] },
  { ...base, id:'build-invites', title:'Build invitation flow', brief:'Let members accept an invitation and finish their welcome.', status:'active', readiness:'ready', ownerSessionId:builder, reviewerSessionId:reviewer, progress:'The first browser flow is running.', nextAction:'Verify the invite link on mobile.', dependsOn:['signup'], labels:['labels','navigation','work','needs review','C++ / UI & QA #1','labels'], dispatch:{clientRef:'storybook-build-dispatch',sessionId:builder,state:'sent',selectionReason:'Reused the worker from completed prerequisite Build signup form.',contextWorkId:'signup',configuration:{harness:'codex',provider:'openai',bundle:'',model:'gpt-6-sol',effort:'medium'}}, updates:[
    {id:'build-update',at:'2026-11-18T18:10:00Z',actor:{kind:'chat',sessionId:builder},status:'active',text:'Started the invitation flow.'},
    {id:'legacy-update',at:'2026-11-18T18:20:00Z',actor:{kind:'chat',sessionId:builder},text:'The invitation form is wired to the project service, but an existing pilot account still uses the earlier email template. I am checking the template migration before I ask for review. The desktop browser path passed; the phone path is still waiting for the test account to be refreshed.'},
    {id:'review-followup',at:now,actor:{kind:'chat',sessionId:builder},summary:'Review found an older email template; I’m updating existing pilot accounts.',text:'**Review finding:** New invitations use the updated email, but existing pilot accounts still have the older template.\n\n- Updated the invitation form and checked the desktop flow.\n- Updating the existing accounts before rerunning the phone flow.\n- Next: verify both flows in the browser, then request review.',evidence:['Desktop browser run in worker chat']},
  ] },
  { ...base, id:'search', title:'Add project search', brief:'Find a project by name from the switcher.', status:'open', readiness:'ready', nextAction:'Create the search interaction.', labels:['navigation'] },
  { ...base, id:'docs', title:'Document project search', brief:'Explain search once it ships.', status:'open', readiness:'ready', dependsOn:['search'], waitingOn:['search'], nextAction:'Draft a short guide.', labels:['docs'] },
  { ...base, id:'provider', title:'Check provider credentials', brief:'Confirm the pilot account can use the selected model.', status:'blocked', readiness:'ready', needsHuman:false, blockedReason:'Waiting for the provider to finish provisioning.', labels:['pilot'] },
  { ...base, id:'fresh-worker', title:'Draft welcome checklist', brief:'Prepare a short checklist for new members.', status:'active', readiness:'ready', ownerSessionId:reviewer, labels:['onboarding'], dispatch:{clientRef:'storybook-fresh-dispatch',sessionId:reviewer,state:'sent',selectionReason:'Created a fresh worker; no eligible completed prerequisite worker has compatible, goal-free task context.',configuration:{harness:'codex',provider:'openai',bundle:'',model:'gpt-6-sol',effort:'medium'}} },
  { ...base, id:'unavailable-worker', title:'Prepare launch notes', brief:'Draft the launch notes for the pilot.', harness:'antigravity', status:'blocked', readiness:'ready', blockedReason:'Selected Work harness "antigravity" is unavailable or lacks a safe Work goal path; install or qualify that harness, then retry this Work item.', labels:['pilot'], dispatch:{clientRef:'storybook-unavailable-dispatch',sessionId:'',state:'failed',choiceSource:'item',configuration:{harness:'antigravity',provider:'',bundle:'',model:'',effort:''}} },
  { ...base, id:'opencode-worker', title:'Implement the welcome page', brief:'Build and verify the welcome page.', harness:'opencode', status:'active', readiness:'ready', ownerSessionId:openCodeWorker, labels:['onboarding'], dispatch:{clientRef:'storybook-opencode-dispatch',sessionId:openCodeWorker,state:'claimed',choiceSource:'item',goalMode:'muxterm-work',selectionReason:'Created a fresh worker; no eligible completed prerequisite worker has compatible, goal-free task context.',configuration:{harness:'opencode',provider:'configured',bundle:'',model:'opencode/tidepool-alpha-free',effort:'default'}} },
  { ...base, id:'unified-worker', title:'Verify the welcome instructions', brief:'Follow the instructions in a fresh browser and record the result.', harness:'amplifier-unified', status:'active', readiness:'ready', ownerSessionId:unifiedWorker, dispatch:{clientRef:'storybook-unified-dispatch',sessionId:unifiedWorker,state:'sent',choiceSource:'item',goalMode:'muxterm-work',configuration:{harness:'amplifier-unified',provider:'configured'}} },
  { ...base, id:'welcome-email', title:'Write welcome email', brief:'Prepare the welcome note for new members.', status:'open', readiness:'draft', labels:['onboarding'] },
  { ...base, id:'goal-review', title:'Plan the member welcome pilot', brief:'Make the first invitation flow understandable and reliable for new members.', status:'open', readiness:'draft', goalCondition:'Finish when the invitation can be sent, accepted, and verified in a real browser on desktop and phone, with the result and any remaining gaps recorded in Work. If access or dependencies prevent verification, record the blocker and stop for a human decision.', goalRevision:1, goalApprovedRevision:0, labels:['onboarding','pilot'] },
  { ...base, id:'signup', title:'Build signup form', brief:'Create the signup form and verify it in a browser.', status:'done', readiness:'ready', ownerSessionId:builder, outcome:'Verified the signup path at desktop and phone widths.', goalCondition:'Verify signup in a **real browser**.', acceptanceCriteria:'- Desktop signup works.\n- Mobile signup works.', labels:['onboarding'] },
  { ...base, id:'linked-signup', title:'Roll out signup improvements to pilot members', brief:'Make the updated signup form available to pilot members.', status:'done', readiness:'ready', outcome:'Rolled out the updated signup form.', githubSource:{id:72,owner:'example',repo:'member-welcome',number:42}, githubResultUrl:'https://github.com/example/member-welcome/issues/42#issuecomment-72' },
  {...base,id:'resolve-questions',title:'Answer the exact Resolve question',status:'blocked',readiness:'ready',ownerSessionId:builder,needsHuman:true,blockedReason:'Choose the report format requested by Resolve.',execution:{target:'resolve',service:'team-resolve',allowed:['submit']},resolveRun:{operationId:'storybook-questions',stateDirectory:'/private/chiso/resolve/questions',phase:'needs_input',snapshot:'storybook-continuation',tool:{source:{repository:'example/member-welcome',revision:'a'.repeat(40)},model:{provider:'openai',model:'preparation-model'},received:false,calls:[{id:'storybook-format-question',capability:'submit-goal'}]}}},
].map((item, index) => ({ ...item, reference: `Work #${index + 31}` }));
let control: {projectId:string;paused:boolean;parallelism:number;version:number;active:number;execution?:{target:'native'|'resolve';service?:string;allowed?:string[]};resolveExecution?:{target:'native'|'resolve';service?:string;allowed?:string[]}} = {projectId, paused:false, parallelism:4, version:1, active:1};
const inboxSources:InboxSource[] = [{
  id:'welcome-inbox',provider:'github',projectId,repository:'example/member-welcome',account:'alex',labels:'muxterm:work',assignee:'none',claimLabel:'muxterm:claimed',revision:1,
  lastSync:new Date().toISOString(),nextSync:new Date(Date.now()+120000).toISOString(),requests:8,notModified:6,
  items:[
    {issue:{id:751,number:51,title:'Keep the invitation link after sign in',body:'Preserve the invitation through sign in.',state:'open',assignees:[]},incoming:true,present:true,claim:'local'},
    {issue:{id:752,number:52,title:'Explain expired invitations',body:'Show a recovery action.',state:'open',assignees:[{login:'alex'}]},incoming:false,present:true,work:{id:'build-invites',reference:'Work #31',title:'Build invitation flow',status:'active'},claim:'upstream'},
    {issue:{id:753,number:53,title:'Make the welcome message readable on a phone',body:'Verify narrow layouts.',state:'open',assignees:[]},incoming:false,present:true,work:{id:'provider',reference:'Work #34',title:'Check provider credentials',status:'blocked'},claim:'failed',claimError:'GitHub HTTP 403; local Work is retained. Check label permissions, then retry acknowledgment.'},
  ],
},{id:'docs-inbox',provider:'github',projectId,repository:'example/welcome-docs',account:'alex',labels:'help wanted',assignee:'',claimLabel:'',revision:1,lastSync:new Date().toISOString(),nextSync:new Date(Date.now()+300000).toISOString(),requests:2,notModified:0,error:'GitHub account unavailable; reconnect in Connections',items:[]}];
const fixture: ApiFixture = ({url,method,init}) => {
  url = new URL(url);
  url.pathname = url.pathname.replace('/api/remote-chat/build-host', '');
  if(url.pathname==='/api/resolve/readiness')return fixtureJSON({capability:'readiness',outcome:'completed',data:{client_version:'0.1.1 (fixture)',agent_installed:true,service_checked:false,model_checked:false},issues:[]});
  if(url.pathname==='/api/sdk-work/resolve-questions/resolve' && method==='GET')return fixtureJSON({id:'storybook-format-question',state:'returned',result:{capability:'submit-goal',outcome:'needs_input',operation_id:'storybook-questions',data:{continuation_snapshot:'storybook-continuation'},issues:[{id:'report-format',question:'Which output format should the report use?',answer_shape:'Answer report-format with the requested format.'}]}});
  if (url.pathname === `/api/sdk-chats/${builder}/goal` && url.searchParams.get('workId') === 'build-invites') {
    return fixtureJSON({requestedRevision:1,appliedRevision:1,controlVersion:1,state:'active',humanPaused:false,receipts:[]});
  }
  if (url.pathname === '/api/work-inbox' && method === 'GET') return fixtureJSON({sources:inboxSources});
  if (url.pathname.startsWith('/api/work-inbox/') && url.pathname.endsWith('/refresh')) return fixtureJSON(inboxSources[0]);
  if (url.pathname.endsWith('/goal')) return fixtureJSON({error:'No matching goal'},409);
  if (url.pathname.startsWith('/api/sdk-chats/') && method === 'GET') return fixtureJSON([...chats, unloadedChat, archivedChat].find(chat => chat.id === url.pathname.split('/').at(-1)) || {error:'Chat not found'}, [...chats, unloadedChat, archivedChat].some(chat => chat.id === url.pathname.split('/').at(-1)) ? 200 : 404);
  if (url.pathname === '/api/sdk-work' && method === 'GET' && url.searchParams.get('project_id') === projectId) return fixtureJSON({work});
  if (url.pathname.startsWith('/api/sdk-work/') && method === 'GET') return fixtureJSON(work.find(item => item.id === url.pathname.split('/').at(-1)));
  if (url.pathname === `/api/sdk-projects/${projectId}/resolve-projects`) return fixtureJSON({version:control.version,projects:[{project_id:'member-welcome',name:'Member welcome'},{project_id:'project-search',name:'Project search'}]});
  if (url.pathname === `/api/sdk-projects/${projectId}/work-control`) {
    if (method === 'PATCH') {
      const body = JSON.parse(String(init?.body || '{}')) as {paused?:boolean;parallelism?:number;expectedVersion?:number;execution?:typeof control.execution};
      if (body.expectedVersion !== control.version) return fixtureJSON({error:'Project work controls changed; refresh.'},409);
      control = {...control,execution:body.execution ?? control.execution, paused:body.paused ?? control.paused, parallelism:body.parallelism ?? control.parallelism, version:control.version+1};
    }
    return fixtureJSON(control);
  }
  return fixtureJSON({error:`No Work fixture for ${method} ${url.pathname}`},501);
};

const meta = {
  title:'Screens/Work', tags:['autodocs'],
  parameters:{layout:'fullscreen',fullBleed:true,apiFixture:fixture},
  args:{paused:false,narrow:false,resolveDefault:false},
  render:({paused,narrow,resolveDefault}: {paused:boolean;narrow:boolean;resolveDefault:boolean}) => {
    sdkChats.chats = chats;
    sdkChats.projects = [{id:projectId,name:'Member welcome',path:'/work/member-welcome'}];
    const linked={target:'resolve' as const,service:'team-resolve',allowed:['submit','upload']};
    control = {projectId, paused, parallelism:8, version:1, active:3,resolveExecution:linked,...(resolveDefault?{execution:linked}:{})};
    return html`<div style=${narrow ? "height:100vh;max-width:320px" : "height:100vh"}><chiso-chat-coordination .sessionId=${intake} .projectId=${projectId}></chiso-chat-coordination></div>`;
  },
} satisfies Meta<{paused:boolean;narrow:boolean;resolveDefault:boolean}>;
export default meta;
type Story = StoryObj<{paused:boolean;narrow:boolean;resolveDefault:boolean}>;

const activate = (selector:string, text?:string):NonNullable<Story['play']> => async ({canvasElement}) => {
  const view = canvasElement.querySelector<ChisoChatCoordination>('chiso-chat-coordination');
  for (let attempt=0; attempt<80; attempt++) {
    await view?.updateComplete;
    const button = [...(view?.shadowRoot?.querySelectorAll<HTMLElement>(selector) || [])].find(element => !text || element.textContent?.includes(text));
    if (button) { button.click(); await view?.updateComplete; return; }
    await new Promise(resolve => setTimeout(resolve,25));
  }
  throw new Error(`Work control ${text || selector} did not appear`);
};

const openDetail = (title:string) => activate('.row-detail', title);
const showAll = activate('.filter', 'All');
const openScheduler = activate('.capacity');

export const Inbox: Story = {play:showAll};
export const SchedulerOpen: Story = {play:async context => {
  await showAll(context);
  await openScheduler(context);
}};
export const SchedulerPaused: Story = {args:{paused:true}, play:showAll};
export const SchedulerPhone: Story = {globals:{viewport:{value:'phone390',isRotated:false}},play:openScheduler};
export const InboxPhone: Story = {globals:{viewport:{value:'phone390',isRotated:false}}};
export const Detail: Story = {play:openDetail('Build invitation flow')};
export const DetailPhone: Story = {globals:{viewport:{value:'phone390',isRotated:false}},play:openDetail('Build invitation flow')};
export const SessionLinks: Story = {play:async context => {
  await openDetail('Build invitation flow')(context);
  await activate('#work-tab-sessions')(context);
  const view = context.canvasElement.querySelector<ChisoChatCoordination>('chiso-chat-coordination')!;
  const sessionLink = (id:string) => Array.from(view.shadowRoot!.querySelectorAll('.section chiso-chat-ref'))
    .map(ref => ref.shadowRoot?.querySelector<HTMLAnchorElement>('a'))
    .find(link => link?.getAttribute('href') === `#chat=${id}&host=`);
  for (const id of [intake, builder, reviewer]) {
    const link = sessionLink(id);
    if (!link) throw new Error(`Missing session link for ${id}`);
    const navigation = new Promise<CustomEvent<{sessionId:string; host:string; revealConversation:boolean}>>(resolve => {
      view.addEventListener('chat-open', event => {
        event.preventDefault();
        resolve(event as CustomEvent<{sessionId:string; host:string; revealConversation:boolean}>);
      }, {once:true});
    });
    link.click();
    const {detail} = await navigation;
    if (detail.sessionId !== id || detail.host !== '' || !detail.revealConversation) {
      throw new Error(`Wrong conversation navigation for ${id}`);
    }
  }
  view.dataset.sessionLinksVerified = 'true';
}};
export const SessionLinksPhone: Story = {
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:SessionLinks.play,
};
export const DetailActionsOpen: Story = {play:async context => {
  await openDetail('Build invitation flow')(context);
  await activate('.work-actions-trigger')(context);
}};
export const DetailActionsPhone: Story = {
  args:{narrow:true},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:DetailActionsOpen.play,
};
export const DetailActionsWithoutGoal: Story = {play:async context => {
  await openDetail('Choose a launch date')(context);
  await activate('.work-actions-trigger')(context);
}};
export const FreshDetail: Story = {play:openDetail('Draft welcome checklist')};
export const UnavailableHarnessDetail: Story = {play:openDetail('Prepare launch notes')};
export const UnavailableHarnessDetailPhone: Story = {globals:{viewport:{value:'phone390',isRotated:false}},play:openDetail('Prepare launch notes')};
export const UnifiedManagedGoalDetail: Story = {play:openDetail('Verify the welcome instructions')};
export const OpenCodeDetail: Story = {play:openDetail('Implement the welcome page')};
export const ActivityExpanded: Story = {play:async context => {
  await openDetail('Build invitation flow')(context);
  await activate('#work-tab-activity')(context);
  const view = context.canvasElement.querySelector<ChisoChatCoordination>('chiso-chat-coordination');
  view?.shadowRoot?.querySelector<HTMLDetailsElement>('.activity-full')?.setAttribute('open', '');
}};
export const GoalReview: Story = {play:openDetail('Plan the member welcome pilot')};
export const GoalReviewPhone: Story = {globals:{viewport:{value:'phone390',isRotated:false}},play:openDetail('Plan the member welcome pilot')};

const finishedOverview: NonNullable<Story['play']> = async context => {
  await showAll(context);
  await openDetail('Build signup form')(context);
  await activate('#work-tab-overview')(context);
};
export const FinishedOverview: Story = {play:finishedOverview};
export const PublicationOpen: Story = {play:async context => {
  await finishedOverview(context);
  await activate('#work-github-publish')(context);
}};
export const PublicationLinked: Story = {play:async context => {
  await showAll(context);
  await openDetail('Roll out signup improvements')(context);
  await activate('#work-tab-overview')(context);
}};
export const SessionsWithDependencies: Story = {play:async context => {
  await openDetail('Build invitation flow')(context);
  await activate('#work-tab-sessions')(context);
}};
export const NarrowDetail: Story = {args:{narrow:true},play:finishedOverview};

const sessionsDetail = (title:string):NonNullable<Story['play']> => async context => {
  await openDetail(title)(context);
  await activate('#work-tab-sessions')(context);
};
export const SessionsMixed: Story = {play:sessionsDetail('Inspect linked session references')};
export const SessionsUnassigned: Story = {play:sessionsDetail('Review invitation wording')};
export const SessionsRemote: Story = {
  render:() => {
    sdkChats.chats = chats.map(chat => ({...chat, remoteHost:'build-host'}));
    sdkChats.projects = [{id:projectId,name:'Member welcome',path:'/work/member-welcome',remoteHost:'build-host'}];
    return html`<chiso-chat-coordination style="height:100vh" .sessionId=${intake} .projectId=${projectId} remoteHost="build-host"></chiso-chat-coordination>`;
  },
  play:SessionsMixed.play,
};
export const SessionsMenu: Story = {play:async context => {
  await sessionsDetail('Build invitation flow')(context);
  const view = context.canvasElement.querySelector<ChisoChatCoordination>('chiso-chat-coordination')!;
  const link = view.shadowRoot!.querySelector('.session-roles chiso-chat-ref')!.shadowRoot!.querySelector('a')!;
  link.dispatchEvent(new KeyboardEvent('keydown', {key:'ContextMenu', bubbles:true, composed:true}));
}};

export const LabelPlan: Story = {play:async context => {
  await openDetail('Build invitation flow')(context);
  await activate('#work-tab-plan')(context);
}};
export const LabelPlanPhone: Story = {args:{narrow:true}, play:LabelPlan.play};
export const LabelFiltered: Story = {play:async context => {
  await openDetail('Build invitation flow')(context);
  await activate('.tag', 'navigation')(context);
}};

export const SavedInbox:Story = {play:activate('.work-tabs chiso-ui-button','Inbox')};
export const SavedInboxPhone:Story = {args:{narrow:true},play:activate('.work-tabs chiso-ui-button','Inbox')};
export const InboxProcessed:Story = {play:async context => {await activate('.work-tabs chiso-ui-button','Inbox')(context);await activate('.filters chiso-ui-button','Processed')(context);}};
export const InboxSourceEditor:Story = {play:async context => {await activate('.work-tabs chiso-ui-button','Inbox')(context);await activate('.inbox-heading chiso-ui-button','Add source')(context);}};
export const InboxEmpty:Story = {parameters:{apiFixture:((request) => request.url.pathname==='/api/work-inbox' ? fixtureJSON({sources:[]}) : fixture(request)) satisfies ApiFixture},play:activate('.work-tabs chiso-ui-button','Inbox')};

// Presentation states keep the real shared source controls and diagnostics.
const inboxState = (sources:InboxSource[]):Pick<Story,'parameters'|'play'> => ({
  parameters:{apiFixture:((request) => request.url.pathname === '/api/work-inbox' ? fixtureJSON({sources}) : fixture(request)) satisfies ApiFixture},
  play:activate('.work-tabs chiso-ui-button','Inbox'),
});
const emptySavedSources = inboxSources.map(source => ({...source,error:undefined,items:[]}));
export const InboxSavedEmpty:Story = {...inboxState([emptySavedSources[0]!])};
export const InboxMultipleEmpty:Story = {...inboxState(emptySavedSources)};
export const InboxEmptyLight:Story = {...inboxState([emptySavedSources[0]!]),globals:{appMode:'light'}};
export const InboxEmptyPhone:Story = {...inboxState(emptySavedSources),globals:{viewport:{value:'phone390',isRotated:false},appMode:'light'}};
export const InboxSourceActions:Story = {play:async context => {
  await SavedInbox.play!(context);
  await activate('[accessible-label="Actions for example/member-welcome"]')(context);
}};
export const InboxSourceActionsPhone:Story = {...InboxSourceActions,globals:{viewport:{value:'phone390',isRotated:false}}};
export const InboxSourceDetails:Story = {play:async context => {
  await SavedInbox.play!(context);
  await activate('.inbox-sync summary')(context);
}};
export const InboxRetry:Story = {...inboxState([{...inboxSources[0]!,error:'GitHub temporarily unavailable (HTTP 503); cached Inbox items retained while retrieval retries'}])};

// The same direct action applies to graph Work, including unfinished plans.
const humanCompletionFixture = (failure = false): ApiFixture => {
  const initial = {
    ...base, id:'human-completion', reference:'Work #52', title:'Finish the pilot rollout',
    brief:'A human can finish this graph Work directly.', graphId:'pilot-graph', status:'blocked',
    blockedReason:'Waiting for the pilot decision.', outcome:'Desktop flow previously verified.',
    plan:[{id:'desktop',title:'Verify desktop',status:'done'}, {id:'phone',title:'Verify phone',status:'pending'}],
    updates:[{id:'previous-report',at:now,actor:{kind:'chat'},text:'Desktop flow previously verified.',evidence:['Desktop browser report']}],
  };
  let item: Omit<typeof initial, 'updates'> & {updates:unknown[]} = initial;
  return request => {
    const path = request.url.pathname;
    if (path === '/api/sdk-work' && request.method === 'GET') return fixtureJSON({work:[item]});
    if (path === '/api/sdk-work/human-completion' && request.method === 'GET') return fixtureJSON(item);
    if (path === '/api/sdk-work/human-completion/complete') {
      if (failure) return fixtureJSON({error:'Could not save Work. Please try again.'},500);
      const before = structuredClone(item.plan);
      item = {...item, status:'done', blockedReason:'', revision:item.revision+1,
        plan:item.plan.map(step => step.status === 'done' ? step : {...step,status:'skipped'}),
        updates:[...item.updates, {id:'human-decision',at:now,actor:{kind:'human'},text:'Human marked this Work complete. Unfinished plan steps were skipped; no additional verification is claimed.',evidence:[],
          status:'done', completion:{closedWithoutReview:true}, planBefore:before,
            planAfter:before.map(step => step.status === 'done' ? step : {...step,status:'skipped'})}],
      };
      return fixtureJSON(item);
    }
    return fixture(request);
  };
};
const markHumanComplete:NonNullable<Story['play']> = async context => {
  await openDetail('Finish the pilot rollout')(context);
  await activate('.work-actions-trigger')(context);
  await activate('chiso-ui-menu-item','Mark complete')(context);
};
export const HumanGraphCompletion:Story = {parameters:{apiFixture:humanCompletionFixture()},play:markHumanComplete};
export const HumanGraphCompletionPhone:Story = {args:{narrow:true},parameters:{apiFixture:humanCompletionFixture()},play:markHumanComplete};
export const HumanCompletionFailure:Story = {parameters:{apiFixture:humanCompletionFixture(true)},play:markHumanComplete};

export const ResolveExecution: Story = {play:async context => {await openDetail('Delegate project search to Resolve')(context); await activate('#work-tab-execution')(context);}};
export const ResolveExecutionEditor: Story = {play:async context => {
  await ResolveExecution.play!(context);
  await activate('.execution chiso-ui-button','Change execution')(context);
}};
export const ResolveExecutionPhone: Story = {globals:{viewport:{value:'phone390',isRotated:false}},play:ResolveExecutionEditor.play};
export const ResolveReturn: Story = {play:async context => {await openDetail('Verify the Resolve search implementation')(context); await activate('#work-tab-execution')(context);}};
export const ResolveReturnPhone: Story = {globals:{viewport:{value:'phone390',isRotated:false}},play:ResolveReturn.play};
export const ResolveQuestions:Story = {play:async context=>{
  await openDetail('Answer the exact Resolve question')(context);
  await activate('#work-tab-execution')(context);
  await activate('.resolve-response chiso-ui-button','Read Resolve response')(context);
}};
export const ResolveQuestionsPhone:Story = {globals:{viewport:{value:'phone390',isRotated:false}},play:ResolveQuestions.play};

export const ResolveProjectDefaults: Story = {args:{resolveDefault:true},play:openScheduler};
export const ResolveProjectDefaultsPhone: Story = {args:{resolveDefault:true},globals:{viewport:{value:'phone390',isRotated:false}},play:ResolveProjectDefaults.play};

export const ResolveProjectsUnavailable:Story = {args:{resolveDefault:true},parameters:{apiFixture:((request)=>request.url.pathname.endsWith('/resolve-projects') ? fixtureJSON({error:'Service unavailable'},503) : fixture(request)) satisfies ApiFixture},play:openScheduler};

const pausedGoalFixture = (resolve:boolean):ApiFixture => request => {
  const url=request.url;
  const workId=resolve ? 'resolve-return' : 'build-invites';
  if(url.pathname===`/api/sdk-chats/${builder}/goal` && url.searchParams.get('workId')===workId)return fixtureJSON({requestedRevision:1,appliedRevision:1,controlVersion:1,state:'paused',humanPaused:true,receipts:[]});
  if(resolve && request.method==='GET') {
    const paused={...work.find(item=>item.id===workId)!,dispatch:{clientRef:'paused-resolve-fixture',sessionId:builder,state:'sent',goalMode:'native'}};
    if(url.pathname===`/api/sdk-work/${workId}`)return fixtureJSON(paused);
    if(url.pathname==='/api/sdk-work')return fixtureJSON({work:work.map(item=>item.id===workId?paused:item)});
  }
  return fixture(request);
};
export const PausedResolveGoal:Story = {parameters:{apiFixture:pausedGoalFixture(true)},play:async context=>{await openDetail('Verify the Resolve search implementation')(context);await activate('#work-tab-overview')(context);}};
export const PausedResolveGoalPhone:Story = {globals:{viewport:{value:'phone390',isRotated:false}},parameters:{apiFixture:pausedGoalFixture(true)},play:PausedResolveGoal.play};
export const PausedNativeGoal:Story = {parameters:{apiFixture:pausedGoalFixture(false)},play:async context=>{await openDetail('Build invitation flow')(context);await activate('#work-tab-overview')(context);}};

// The same compact row handles percentages in every status group.
const percentageWork = [
  {...base,id:'percent-mixed',reference:'Work #51',title:'Verify quiet chat progress',status:'active',ownerSessionId:builder,progress:'Checking desktop and phone behavior.',plan:[{id:'a',title:'Implement',status:'done'},{id:'b',title:'Verify',status:'in_progress'},{id:'c',title:'Release',status:'pending'},{id:'d',title:'Superseded approach',status:'skipped'}]},
  {...base,id:'percent-complete-active',reference:'Work #52',title:'All steps done; Work remains active',status:'active',ownerSessionId:reviewer,plan:[{id:'a',title:'Implementation',status:'done'}]},
  {...base,id:'percent-zero',reference:'Work #53',title:'Ready plan',status:'open',readiness:'ready',goalCondition:'Verify the ready plan',goalRevision:1,goalFiledRevision:1,plan:[{id:'a',title:'Begin',status:'pending'}]},
  {...base,id:'percent-skipped',reference:'Work #54',title:'All plan steps skipped',status:'blocked',plan:[{id:'a',title:'Superseded',status:'skipped'}]},
  {...base,id:'percent-missing',reference:'Work #55',title:'No plan filed yet',status:'open'},
  {...base,id:'percent-finished',reference:'Work #56',title:'Delivered with one step skipped',status:'done',plan:[{id:'a',title:'Verify',status:'done'},{id:'b',title:'Superseded',status:'skipped'}]},
];
const percentageFixture:ApiFixture = request => request.method==='GET' && request.url.pathname.endsWith('/api/sdk-work')
  ? fixtureJSON({work:percentageWork}) : fixture(request);
export const PlanPercentages:Story = {parameters:{apiFixture:percentageFixture},play:showAll};
export const PlanPercentagesPhone:Story = {...PlanPercentages,globals:{viewport:{value:'phone390',isRotated:false}}};
export const PlanPercentagesNarrow:Story = {...PlanPercentages,args:{narrow:true}};
