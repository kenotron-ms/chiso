import { refreshWorkSnapshot } from '../lib/work-snapshot.js';
import { markMissingChat } from '../lib/missing-chats.js';
import { apiPathForHost } from '../lib/base-path.js';
import { renderChatReference } from '../lib/chat-reference.js';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import { sdkChats, type SDKChat } from '../lib/sdk-chats.js';
import type { ChisoSDKChat } from './chiso-sdk-chat.js';
import './chiso-sdk-chat.js';
import './title-bar.js';

type ChatEvent = {
  recovery?:string; at:string; type:string; workId?:string; workGoalRevision?:number; message?:string; text?:string; kind?:string; source?:string;
  generationId?:string; inputId?:string; inputIds?:string[]; itemId?:string; complete?:boolean;
  toolId?:string; name?:string; raw?:unknown; summary?:boolean;
  agent?:string; childSessionId?:string; parentSessionId?:string;
  cancelReason?:'user'|'agent'|'question_dismissed';
  origin?:{type:'chat-message';chatId:string;name:string;harness:string;status:string;relation?:'chat-to-chat'};
};

const at = (second: number) => `2026-10-22T10:00:${String(second).padStart(2,'0')}Z`;
const transcript: ChatEvent[] = [
  {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'message-1',text:'Can you review the component catalog and tell me what to tackle next?'},
  {at:at(2),type:'commentary.delta',itemId:'progress-1',text:'I’m checking the catalog and the remaining open screens.',complete:true},
  {at:at(3),type:'tool.started',toolId:'tool-1',name:'functions.exec',raw:{cmd:'rg "Open" docs/design-system/inventory.md'}},
  {at:at(4),type:'tool.completed',toolId:'tool-1',name:'functions.exec',raw:{type:'commandExecution',exitCode:0,status:'completed',aggregatedOutput:'Main chat, utility, dock, and document previews remain open.'}},
  {at:at(7),type:'assistant.delta',text:'The next useful pass is the **main chat surface**. Catalog its transcript, work disclosure, and composer states together.\n\nThen review the utility pane and document previews at phone width.'},
  {at:at(8),type:'turn.completed',inputIds:['message-1']},
  {at:at(12),type:'input.accepted',kind:'user',source:'browser',inputId:'message-2',text:'Show me how a completed tool call appears.'},
  {at:at(13),type:'commentary.delta',itemId:'progress-2',text:'I’ll open the work details so the command and result are visible.',complete:true},
  {at:at(14),type:'tool.started',toolId:'tool-2',name:'functions.exec',raw:{cmd:'npm run check:fast'}},
  {at:at(16),type:'tool.completed',toolId:'tool-2',name:'functions.exec',raw:{type:'commandExecution',exitCode:0,status:'completed',aggregatedOutput:'Typecheck and lint completed with zero errors.'}},
  {at:at(18),type:'assistant.delta',text:'The check passed with zero errors. The command and output are available in the work disclosure above.'},
  {at:at(19),type:'turn.completed',inputIds:['message-2']},
];

const running: ChatEvent[] = [
  ...transcript,
  {at:at(25),type:'input.accepted',kind:'user',source:'browser',inputId:'message-3',text:'Now inspect the phone composer and report any seams.'},
  {at:at(26),type:'commentary.delta',itemId:'progress-3',text:'I’m comparing the phone composer with the shared controls.',complete:true},
];
const interrupted: ChatEvent[] = [
  ...running,
  {at:at(27),type:'session.uncertain',text:'The SDK sidecar stopped before the turn reached a terminal event. The accepted input was not replayed.'},
];
const userStopped: ChatEvent[] = [
  {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'stop-1',text:'Explain terminal multiplexers in detail.'},
  {at:at(2),type:'assistant.delta',text:'A terminal multiplexer keeps several shell sessions available within one terminal. You can split panes, switch windows, and detach while processes continue running.'},
  {at:at(3),type:'turn.cancelled',inputIds:['stop-1'],cancelReason:'user'},
];
const questionDismissed: ChatEvent[] = [
  {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'question-1',text:'Ask which terminal multiplexer I use.'},
  {at:at(2),type:'tool.started',toolId:'question-tool',name:'question'},
  {at:at(3),type:'tool.completed',toolId:'question-tool',name:'question',raw:{error:'The user dismissed this question'}},
  {at:at(4),type:'turn.cancelled',inputIds:['question-1'],cancelReason:'question_dismissed'},
];
const agentCancelled: ChatEvent[] = [
  {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'agent-cancel-1',text:'Explain this terminal state.'},
  {at:at(2),type:'assistant.delta',text:'I started inspecting the terminal state, but the turn ended before I could finish the explanation.'},
  {at:at(3),type:'turn.cancelled',inputIds:['agent-cancel-1'],cancelReason:'agent'},
];
const mermaidTranscript: ChatEvent[] = [
  {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'diagram-1',text:'Show the path from a new chat to a rendered answer.'},
  {at:at(2),type:'assistant.delta',text:'Here is the chat flow:\n\n```mermaid\nflowchart LR\n  Draft --> Send\n  Send --> Agent\n  Agent --> Reply\n```\n\nThe reply appears in the session.'},
  {at:at(3),type:'turn.completed',inputIds:['diagram-1']},
];
const citationTranscript: ChatEvent[] = [
  {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'citation-1',text:'Show the citation marker in context.'},
  {at:at(2),type:'assistant.delta',text:'The cited result appears here. citeturn912394view0turn272550view1\n\nCodex supplied reference IDs without source URLs.'},
  {at:at(3),type:'turn.completed',inputIds:['citation-1']},
];
const referenceChatId = 'af2ea207df6a4bf1b92d2229372c20ef';
const referenceWork = {
  id:'2fed4b32e4e1496ea92bb9629a872cf2', reference:'Work #42',
  title:'Review the field notes', status:'active', ownerSessionId:referenceChatId,
};
const secondReferenceChatId = '193b424fb83a48ee826bd1f41badff916';
const secondReferenceWork = {
  id:'09f3f3d56229422181bda8e321189f0e', reference:'Work #43',
  title:'Publish the field notes', status:'done', ownerSessionId:secondReferenceChatId,
};
const referenceTranscript: ChatEvent[] = [
  {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'reference-1',
    text:'Read “Field notes” first.\nThen check Work #42 for the review.'},
  {at:at(2),type:'assistant.delta',
    text:'See “Field notes” for the draft.\n\nThe review is tracked in Work #42 and publication is tracked in Work #43.\n\n“Unfiled notes” is still plain text.'},
  {at:at(3),type:'turn.completed',inputIds:['reference-1']},
];
const goalify: ChatEvent[] = [
  ...transcript,
  {at:at(24),type:'input.accepted',kind:'user',source:'goalify',inputId:'goalify-1',text:'Refine goal with goalify'},
  {at:at(25),type:'assistant.delta',text:'# Component review\n\nCatalog every shared control, then stop after browser review.'},
  {at:at(26),type:'turn.completed',inputIds:['goalify-1']},
];

const delegated: ChatEvent[] = [
  {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'delegation-1',text:'Ask the design agent to review the chat controls.'},
  {at:at(2),type:'tool.started',toolId:'delegate-tool',name:'delegate',raw:{prompt:'Review the chat controls and report remaining seams.'}},
  {at:at(3),type:'delegate.spawned',toolId:'delegate-tool',childSessionId:'design-agent-1',agent:'Design review'},
  {at:at(4),type:'delegate.message',childSessionId:'design-agent-1',text:'Comparing shared controls with the chat surface.',complete:true},
  {at:at(5),type:'delegate.completed',childSessionId:'design-agent-1',agent:'Design review'},
  {at:at(6),type:'assistant.delta',text:'The delegated review is complete. Open its card to inspect the work.'},
  {at:at(7),type:'turn.completed',inputIds:['delegation-1']},
];
const settings = {
  admissionConfiguration:'storybook-configuration',
  model:'gpt-6-sol', effort:'medium', permission:'full-permission', mode:'agent',
  permissions:['read-only','workspace-write','full-permission'], modes:['agent','plan'],
  models:[
    {id:'gpt-6-astra',label:'GPT-6-Astra',efforts:['low','medium','high'],defaultEffort:'medium'},
    {id:'gpt-6-sol',label:'GPT-6-Sol',efforts:['low','medium','high'],defaultEffort:'medium'},
  ],
};

const sourceCitationTranscript: ChatEvent[] = [
  {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'sources',text:'Where is the source?'},
  {at:at(2),type:'assistant.delta',text:'See [Goal loop source](/home/demo/chiso/goal%20loop.py:1800) and [an unavailable source](/outside/source.py:8). Then review [the generated dispatcher for queued requests and resumable background work](/home/demo/chiso/very/long/generated/dispatcher-name.py:42) before retrying. See “Field notes” and Work #42 for context.'},
  {at:at(3),type:'turn.completed',inputIds:['sources']},
];

function chatFixture(id:string, state:'ready'|'working'|'uncertain' = 'ready', goalState:'none'|'active'|'proposal'|'cleared'|'paused'|'blocked'|'uncertain'|'achieved' = 'none', scenario:'default'|'delegated'|'goalify'|'mermaid'|'citation'|'user-stop'|'question-dismissed'|'agent-cancelled'|'inline-references'|'source-citations' = 'default'): ApiFixture {
  const showReferences = scenario === 'inline-references' || scenario === 'source-citations';
  let historyRequests = 0;
  const openCode = scenario === 'user-stop' || scenario === 'question-dismissed' || scenario === 'agent-cancelled';
  const unified = id.includes('unified-requests') || id.includes('unified-ordering');
  const chat: SDKChat = {
    id, title:'Component library review', workspaceId:'project-1',
    projectPath:'/home/demo/chiso',
    harness:id.includes('-antigravity-') ? 'antigravity' : id.endsWith('-unsupported') ? 'opencode' : unified || id.includes('amplifier-running-steer') || id.includes('-amplifier-attachment') ? 'amplifier-unified' : openCode ? 'opencode' : 'codex', state,
    ...(openCode ? {provider:'configured',model:'opencode/tidepool-alpha-free'} : {}),
    createdAt:'2026-10-22T10:00:00Z',
  };
  if(id.includes('recovery-checking')) chat.recoveryChecking=true;
  const goal = {
    schema:1, chatId:id, harness:chat.harness, version:goalState === 'none' ? 0 : 3,
    controlVersion:goalState === 'none' ? 0 : 3,
    requestedRevision:goalState === 'none' ? 0 : 1,
    appliedRevision:goalState === 'none' ? 0 : 1,
    humanPaused:goalState === 'paused', state:goalState === 'none' ? 'not-set' : goalState === 'proposal' ? 'active' : goalState,
    gap:id.endsWith('-unsupported') ? 'Native goal controls are unavailable for this harness.' : '',
    revisions:goalState === 'none' ? [] : [{revision:1,condition:'Catalog every shared control, then stop after browser review.',provenance:'human',at:at(1)}],
    receipts:goalState === 'none' ? [] : [
      {id:'goal-start',action:'set',revision:1,actor:'human',status:'acknowledged',at:at(2)},
      ...(id.endsWith('-control-pending') ? [{id:'goal-pause',action:'pause',revision:1,actor:'human',status:'dispatching',at:at(3)}] : []),
      ...(id.endsWith('-control-failed') ? [{id:'goal-pause',action:'pause',revision:1,actor:'human',status:'failed',detail:'Runtime connection failed. Reconnect, then try again.',at:at(3)}] : []),
      ...(id.endsWith('-control-uncertain') ? [{id:'goal-pause',action:'pause',revision:1,actor:'human',status:'uncertain',at:at(3)}] : []),
      ...(goalState === 'proposal' ? [{id:'goal-proposal',action:'propose',revision:2,actor:'agent',status:'recorded',objective:'Review and replace remaining chat one-offs.',at:at(3)}] : []),
      ...(goalState === 'paused' ? [{id:'goal-conversation-resume',action:'resume',revision:1,actor:'human',status:'acknowledged',humanIntent:{source:'side-chat'},at:at(2)}, {id:'goal-human-pause',action:'pause',revision:1,actor:'human',status:'acknowledged',at:at(3)}] : []),
      ...(goalState === 'cleared' ? [{id:'goal-clear',action:'clear',revision:1,actor:'human',status:'acknowledged',at:at(3)}] : []),
    ],
    observations:goalState === 'none' ? [] : [{at:at(4),event:{type:'goal.progress',goalState,goalSummary:goalState === 'achieved' ? 'The component catalog and browser review are complete.' : goalState === 'blocked' ? 'Staging access is required to finish the browser review.' : ''}}],
  };
  if (id.includes('-antigravity-held-goal')) {
    goal.gap = 'Pause cancels the native goal and holds its unchanged objective; Resume explicitly starts it again.';
    Object.assign(goal,{nativeGoal:{condition:goal.revisions[0].condition,state:'cancelled'}});
  }
  if (id.includes('native-adopted')) {
    goal.requestedRevision = goal.appliedRevision = 2;
    goal.revisions.push({revision:2,condition:'Verify the revised native objective and record the result.',provenance:'native-harness:codex:native-thread',at:at(3)});
    goal.observations = [{at:at(4),event:{type:'goal.snapshot',goalState:'active',goalSummary:'The native objective changed. Chiso synchronized the goal and linked Work.'}}];
  }
  if (id.includes('native-replacement-after-clear')) {
    goal.requestedRevision = goal.appliedRevision = 2;
    goal.revisions.push({revision:2,condition:'Verify the native replacement after Clear.',provenance:'native-harness:codex:native-thread',at:at(5)});
    goal.receipts.push({id:'old-clear',action:'clear',revision:1,actor:'human',status:'acknowledged',at:at(4)});
  }
  let events = scenario === 'source-citations' ? sourceCitationTranscript : scenario === 'inline-references' ? referenceTranscript : scenario === 'delegated' ? delegated : scenario === 'goalify' ? goalify : scenario === 'mermaid' ? mermaidTranscript : scenario === 'citation' ? citationTranscript : scenario === 'user-stop' ? userStopped : scenario === 'question-dismissed' ? questionDismissed : scenario === 'agent-cancelled' ? agentCancelled : state === 'working' ? running : state === 'uncertain' ? interrupted : transcript;
  if (unified) events = [
    {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'review-input',text:'Review the report and ask before saving it.'},
    {at:at(2),type:'question.requested',itemId:'unified:question:layout',raw:{questions:[{
      id:'answer',header:'Report layout',question:'Which layout should the report use?',isOther:true,isSecret:false,distinguishChoice:true,
      options:[{label:'Summary',value:'summary',description:'Use a one-page summary.'}],
    }]}},
    {at:at(3),type:'question.requested',itemId:'unified:approval:save',raw:{questions:[{
      id:'decision',header:'Permission request',question:'Save report.md in the workspace?',isOther:false,isSecret:false,
      options:[{label:'Allow this request',value:'allow',description:''},{label:'Deny this request',value:'deny',description:''}],
    }]}},
    {at:at(4),type:'question.requested',itemId:'unified:approval:external',raw:{
      unavailable:'Review and respond in Amplifier Unified.',
      questions:[{id:'decision',header:'Permission request',question:'Approve this external agent operation?',isOther:false,isSecret:false,options:[]}],
    }},
  ];
  if (id.includes('activity') && state === 'working') {
    const now = Date.now();
    events = [...transcript,
      {at:new Date(now - 18_000).toISOString(),type:'turn.started',generationId:'activity-turn'},
      {at:new Date(now - 17_000).toISOString(),type:'input.accepted',kind:'user',source:'browser',inputId:'activity-input',text:'Verify the staging release.'},
      {at:new Date(now - 5_000).toISOString(),type:'commentary.delta',itemId:'activity-comment',text:'The Linux build passed. I’m checking the remaining release assets.',complete:true},
      ...(id.endsWith('-pending') ? [] : [{at:new Date(now - 2_000).toISOString(),type:'usage.observed',kind:'turn-total',generationId:'activity-turn',raw:{inputTokens:18120,outputTokens:280,estimatedCostUsd:0.0149}}]),
    ];
  }
  if (id.includes('turn-details')) events = [
    {at:at(1),type:'turn.started',generationId:'details-turn'},
    {at:at(2),type:'input.accepted',kind:'user',source:'browser',inputId:'details-input',text:'Check the component catalog.'},
    {at:at(3),type:'commentary.delta',itemId:'details-comment',text:'I’m checking the catalog and its shared controls.',complete:true},
    {at:at(4),type:'tool.started',toolId:'details-tool',name:'functions.exec',raw:{cmd:'rg "Activity" docs/design-system/inventory.md'}},
    {at:at(5),type:'tool.completed',toolId:'details-tool',name:'functions.exec',raw:{type:'commandExecution',exitCode:0,status:'completed',aggregatedOutput:'Chat activity chip and disclosure are cataloged.'}},
    {at:at(6),type:'usage.observed',kind:'turn-total',generationId:'details-turn',raw:{inputTokens:18120,outputTokens:280,attribution:['openai / gpt-6-sol'],...(id.includes('stopped') ? {partial:true,costUnavailableReason:'Pricing is unavailable for this model.'} : {estimatedCostUsd:0.0149})}},
    {at:at(7),type:'assistant.delta',text:'The catalog includes the activity chip and its tool timeline.'},
    id.includes('stopped') ? {at:at(8),type:'turn.cancelled',inputIds:['details-input'],cancelReason:'user'} : {at:at(8),type:'turn.completed',inputIds:['details-input']},
  ];
  const review = id.includes('-work-review');
  const proposedWork = {...referenceWork, createdBy:{kind:'chat',sessionId:id}, status:'open', ownerSessionId:undefined, readiness:id.endsWith('-resolved') ? 'ready' : 'draft',
    revision:5, goalRevision:3, goalFiledRevision:id.endsWith('-resolved') ? 3 : 0};
  if (review) events = [...events,
    {at:at(28),type:'work.goal.proposed',workId:proposedWork.id,workGoalRevision:3},
    {at:at(29),type:'work.goal.proposed',workId:proposedWork.id,workGoalRevision:2},
  ];
  if(id.includes('recovery-checking') || id.includes('recovery-reconciled')) {
    events=[...running,{at:at(27),type:'session.uncertain',recovery:'checking'}];
    if(id.includes('recovery-reconciled')) events.push({at:at(28),type:'assistant.delta',text:'The phone composer follows the shared controls.'},{at:at(29),type:'turn.completed',inputIds:['message-3'],recovery:'reconciled'});
  }
  if (id.includes('unified-ordering')) {
    events = [
      {at:at(1),type:'input.accepted',kind:'user',inputId:'order-start',generationId:'order-start',text:'Inspect desktop and phone.'},
      {at:at(2),type:'assistant.delta',inputId:'order-start',generationId:'order-start',itemId:'reply-a',text:'I will inspect the desktop first.'},
      {at:at(3),type:'tool.started',inputId:'order-start',itemId:'reply-a',toolId:'order-tool-a',name:'Inspect desktop'},
      {at:at(4),type:'input.accepted',kind:'steer',inputId:'order-steer-a',generationId:'order-steer-a',text:'Check the phone too.'},
      {at:at(5),type:'tool.completed',inputId:'order-start',itemId:'reply-a',toolId:'order-tool-a',name:'Inspect desktop'},
      {at:at(6),type:'assistant.delta',inputId:'order-steer-a',generationId:'order-start',itemId:'reply-b',text:'The desktop passed. Checking the phone now.'},
      {at:at(7),type:'tool.started',inputId:'order-start',itemId:'reply-b',toolId:'order-tool-b',name:'Inspect phone'},
      {at:at(8),type:'input.accepted',kind:'steer',inputId:'order-steer-b',generationId:'order-steer-b',text:'Check the phone too.'},
      {at:at(9),type:'tool.completed',inputId:'order-start',itemId:'reply-b',toolId:'order-tool-b',name:'Inspect phone'},
      {at:at(10),type:'assistant.delta',inputId:'order-steer-b',generationId:'order-start',itemId:'reply-final',text:'Both layouts passed.'},
      {at:at(11),type:'turn.completed',generationId:'order-start',inputIds:['order-start','order-steer-a','order-steer-b']},
      {at:at(12),type:'assistant.delta',inputId:'order-steer-b',generationId:'order-start',itemId:'reply-final',text:' Ready to ship.'},
      {at:at(13),type:'input.accepted',kind:'user',inputId:'order-next',generationId:'order-next',text:'Repeat the result.'},
      {at:at(14),type:'assistant.delta',inputId:'order-next',generationId:'order-next',itemId:'reply-distinct',text:'Both layouts passed. Ready to ship.'},
      {at:at(15),type:'turn.completed',generationId:'order-next',inputIds:['order-next']},
      // An already-journaled native alias is repaired by an identity receipt.
      {at:at(16),type:'assistant.delta',itemId:'native-final-alias',text:'Both layouts passed. Ready to ship.\n'},
      {at:at(17),type:'assistant.reconciled',itemId:'reply-final',raw:{aliases:['native-final-alias']}},
      {at:'2026-10-22T10:00:06.500Z',type:'assistant.delta',inputId:'order-steer-a',generationId:'order-start',itemId:'late-distinct',text:'An earlier native segment recovered later.'},
    ].map(event => ({...event,harness:'amplifier-unified'}));
  }
  if (id.includes('-human-steering-')) {
    const draftState = id.endsWith('-rejected') || id.endsWith('-pending') || id.endsWith('-uncertain');
    const running = id.endsWith('-running');
    events = [
      {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'human-start',generationId:'human-generation',text:'Inspect the release assets, then report the result.'},
      {at:at(2),type:'turn.started',generationId:'human-generation'},
      {at:at(3),type:'tool.started',toolId:'asset-check',name:'Command',raw:{command:'verify-release-assets'}},
      ...(!draftState ? [
        {at:at(5),type:'input.accepted',kind:'steer',source:'browser',inputId:'human-steer-a',text:'Include the phone layout in your review.'},
        {at:'2026-10-22T10:00:05.500Z',type:'commentary.delta',text:'The desktop assets are present; checking the phone layout next.'},
        {at:at(6),type:'input.accepted',kind:'steer',source:'browser',inputId:'human-steer-b',text:'Include the phone layout in your review.'},
        ...(!running ? [{at:at(7),type:'tool.completed',toolId:'asset-check',name:'Command',raw:{exitCode:0,output:'Desktop and phone assets verified.'}},
        {at:at(8),type:'assistant.delta',text:'The release assets and both layouts passed verification.'},
        {at:at(9),type:'turn.completed',inputIds:['human-start','human-steer-a','human-steer-b']}] : []),
        ...(id.endsWith('-late') ? [{at:at(10),type:'input.accepted',kind:'steer',source:'browser',inputId:'human-steer-a',text:'Include the phone layout in your review.'}] : []),
      ] : []),
    ];
  }
  if (id.includes('-antigravity-human-steering-')) {
    events.push(
      {at:at(4),type:'input.submitted',kind:'steer',source:'browser',inputId:'native-steer-a',text:'Include the desktop layout in this same review.'},
      {at:at(5),type:'input.accepted',kind:'steer',source:'browser',inputId:'native-steer-a',text:'Include the desktop layout in this same review.'},
      {at:at(6),type:'input.submitted',kind:'steer',source:'browser',inputId:'native-steer-b',text:'Also check the phone layout before finishing.'},
    );
    if (id.endsWith('-uncertain')) events.push(
      {at:at(7),type:'input.uncertain',inputId:'native-steer-b',message:'The native acknowledgement is unavailable.'},
      {at:at(8),type:'session.uncertain',inputIds:['native-steer-b'],message:'The runtime disconnected before confirmation.'},
    );
  }
  if (id.includes('-antigravity-remapped-input')) events = [
    {at:at(1),type:'input.accepted',kind:'user',source:'browser',inputId:'original-task',text:'Inspect the first file.'},
    {at:at(2),type:'tool.started',toolId:'original-command',name:'Command',raw:{command:'inspect first.txt'}},
    {at:at(3),type:'turn.cancelled',inputIds:['original-task'],cancelReason:'user'},
    {at:at(4),type:'input.accepted',kind:'user',source:'browser',inputId:'new-task',text:'Now inspect the release notes.'},
    {at:at(5),type:'assistant.delta',text:'The release notes are complete.'},
    {at:at(6),type:'turn.completed',inputIds:['new-task']},
  ];
  const messages = events.filter(event => event.type !== 'tool.started' && event.type !== 'tool.completed');
  return ({url,method,init}) => {
    if (method === 'GET' && url.pathname.endsWith('/api/sdk-chats')) {
      return fixtureJSON(showReferences
        ? [chat, {...chat, id:referenceChatId, title:'Field notes'},
          {...chat, id:secondReferenceChatId, title:'Publication', harness:'opencode'}]
        : [chat]);
    }
    if (review && method === 'GET' && url.pathname.endsWith('/api/sdk-work')) { const response=fixtureJSON({work:[proposedWork]}); response.headers.set('X-Chiso-Work-Scope','a'.repeat(64)); return response; }
    if (review && method === 'GET' && url.pathname.endsWith(`/api/sdk-work/${proposedWork.id}`)) return fixtureJSON(proposedWork);
    if (showReferences && method === 'GET' && url.pathname.endsWith('/api/sdk-work')) {
      return fixtureJSON({work:[referenceWork, secondReferenceWork]});
    }
    if (method === 'GET' && url.pathname.endsWith('/api/sdk-work')) return fixtureJSON({work:[]});
    if (method === 'GET' && url.pathname.endsWith('/api/sdk-projects')) return fixtureJSON([{id:'project-1',name:'Component library',path:'/home/demo/chiso'}]);
    if (scenario === 'source-citations' && method === 'GET') {
      if (url.pathname.endsWith('/utility/files')) return fixtureJSON({path:'.',root:chat.projectPath,entries:[]});
      if (url.pathname.endsWith('/utility/file')) {
        if (url.searchParams.get('path') === '/outside/source.py') return new Response(null, {status:403});
        const text = Array.from({length:1802}, (_, index) => index === 1799 ? 'def resume_goal_loop():' : '# Goal loop source').join('\n');
        return fixtureJSON({path:'goal loop.py',name:'goal loop.py',text,kind:'text',size:text.length,maxBytes:524288});
      }
    }
    if (method === 'GET' && url.pathname.endsWith('/api/sdk-jobs')) return fixtureJSON([]);
    if (method === 'GET' && url.pathname.endsWith(`/api/sdk-chats/${id}/goal`)) {
      if (id.endsWith('-command-error')) return new Response('Goal unavailable',{status:503,headers:{'Content-Type':'text/plain'}});
      return fixtureJSON(goal);
    }
    if (method === 'GET' && url.pathname.endsWith('/api/sdk-goal-ledger')) return fixtureJSON(goalState === 'none' ? [] : [goal]);
    if (method === 'GET' && url.pathname.endsWith('/api/voice/settings')) return fixtureJSON({enabled:false,restartRequired:false});
    if (method === 'GET' && url.pathname.endsWith(`/api/sdk-chats/${id}/agents`)) return fixtureJSON(scenario === 'delegated' ? delegated.filter(event => event.type.startsWith('delegate.') || event.type.startsWith('tool.')) : []);
    if (url.pathname.endsWith(`/api/sdk-chats/${id}/settings`)) {
      if (method === 'GET') return fixtureJSON(openCode ? {...settings,model:'opencode/tidepool-alpha-free',models:[{id:'opencode/tidepool-alpha-free',label:'Tidepool Alpha Free',efforts:['default'],defaultEffort:'default'}]} : settings);
      if (method === 'PATCH') return fixtureJSON({...settings,...JSON.parse(String(init?.body || '{}')) as Record<string,unknown>});
    }
    if (method === 'GET' && url.pathname.endsWith(`/api/sdk-chats/${id}/history`)) {
      if (id.endsWith('-history-error') || (id.endsWith('-history-recovery') && historyRequests++ < 2)) return fixtureJSON({error:'History unavailable'},503);
      return fixtureJSON({from:0,to:100,hasMore:false,events:url.searchParams.get('view') === 'messages' ? messages : events});
    }
    if (method === 'GET' && url.pathname.endsWith(`/api/sdk-chats/${id}/input-receipts`)) return fixtureJSON({accepted:[]});
    if (method === 'POST' && url.pathname.endsWith('/api/sdk-chat-attachments')) return fixtureJSON({id:'story-attachment',kind:'file'});
    if (method === 'POST' && url.pathname.endsWith(`/api/sdk-chats/${id}/interrupt`)) return fixtureJSON({ok:true});
    if (method === 'POST' && url.pathname.endsWith(`/api/sdk-chats/${id}`)) {
      if (id.endsWith('human-steering-uncertain')) { const response=new Response('The native acknowledgement was lost.',{status:503}); response.headers.set('X-Chiso-Input-Outcome','uncertain'); return response; }
      if (id.endsWith('human-steering-pending')) return new Promise<Response>(()=>{});
      if (id.endsWith('human-steering-rejected')) { const response=new Response('The native turn changed. Review the draft and send again.',{status:409}); response.headers.set('X-Chiso-Input-Outcome','not-sent'); return response; }
      return fixtureJSON({ok:true});
    }
    return fixtureJSON({error:`No chat fixture for ${method} ${url.pathname}`},501);
  };
}

interface ChatArgs { sessionId:string; compact:boolean; standalone?:boolean }

const meta = {
  title:'Screens/Chat', tags:['autodocs'],
  parameters:{layout:'fullscreen',fullBleed:true,apiFixture:chatFixture('storybook-chat-conversation')},
  args:{sessionId:'storybook-chat-conversation',compact:false},
  render:(args:ChatArgs) => html`<div style="position:relative;width:100%;height:100vh"><chiso-sdk-chat .sessionId=${args.sessionId} .compact=${args.compact} .standalone=${args.standalone ?? false}></chiso-sdk-chat></div>`,
  play:async () => { await sdkChats.refresh(); },
} satisfies Meta<ChatArgs>;
export default meta;
type Story = StoryObj<ChatArgs>;

export const ActivityRunning: Story = {
  args:{sessionId:'storybook-chat-activity-running'},
  parameters:{apiFixture:chatFixture('storybook-chat-activity-running','working')},
  play:({canvasElement}) => showActivity(canvasElement),
};

async function showActivity(canvasElement: HTMLElement, open = false) {
  await sdkChats.refresh();
  const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
  for (let attempt = 0; attempt < 60; attempt++) {
    // The prompt renders before the story sets the busy state and opens activity.
    if (chat?.shadowRoot?.textContent?.includes('Verify the staging release.')) {
      await showRunningTurn({canvasElement});
      await chat.updateComplete;
      const trigger = chat.shadowRoot.querySelector<HTMLElement>('.activity-trigger');
      if (!trigger) throw new Error('Activity chip did not render');
      if (open) trigger.click();
      return;
    }
    await new Promise(resolve => window.setTimeout(resolve, 50));
  }
  throw new Error('Activity chip did not render');
}

export const ActivityOpen: Story = {
  args:{sessionId:'storybook-chat-activity-open'},
  parameters:{apiFixture:chatFixture('storybook-chat-activity-open','working','active')},
  play:({canvasElement}) => showActivity(canvasElement, true),
};

export const ActivityDismissal: Story = {
  args:{sessionId:'storybook-chat-activity-dismissal'},
  parameters:{apiFixture:chatFixture('storybook-chat-activity-dismissal','working','active')},
  play:({canvasElement}) => showActivity(canvasElement),
};

export const ActivityPending: Story = {
  args:{sessionId:'storybook-chat-activity-pending'},
  parameters:{apiFixture:chatFixture('storybook-chat-activity-pending','working')},
  play:({canvasElement}) => showActivity(canvasElement, true),
};

export const ActivityBetweenTurns: Story = {
  args:{sessionId:'storybook-chat-activity-between-turns'},
  parameters:{apiFixture:chatFixture('storybook-chat-activity-between-turns','ready','active')},
  play:async ({canvasElement}) => {
    await sdkChats.refresh();
    const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    for (let attempt = 0; attempt < 60; attempt++) {
      const trigger = chat?.shadowRoot?.querySelector<HTMLElement>('.activity-trigger');
      if (trigger) { trigger.click(); return; }
      await new Promise(resolve => window.setTimeout(resolve, 50));
    }
    throw new Error('Goal activity did not render');
  },
};

async function showTurnDetails(canvasElement: HTMLElement, popup = false) {
  await sdkChats.refresh();
  const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
  for (let attempt = 0; attempt < 60; attempt++) {
    const summary = chat?.shadowRoot?.querySelector<HTMLElement>('.work-disclosure > summary');
    if (summary) {
      summary.click();
      await chat!.updateComplete;
      if (popup) chat!.shadowRoot!.querySelector<HTMLElement>('.activity-trigger')!.click();
      return;
    }
    await new Promise(resolve => window.setTimeout(resolve, 50));
  }
  throw new Error('Turn disclosure did not render');
}

export const TurnDetailsCompleted: Story = {
  args:{sessionId:'storybook-chat-turn-details-completed'},
  parameters:{apiFixture:chatFixture('storybook-chat-turn-details-completed')},
  play:({canvasElement}) => showTurnDetails(canvasElement),
};
export const TurnDetailsCompletedPopup: Story = {
  ...TurnDetailsCompleted,
  play:({canvasElement}) => showTurnDetails(canvasElement, true),
};
export const TurnDetailsStopped: Story = {
  args:{sessionId:'storybook-chat-turn-details-stopped'},
  parameters:{apiFixture:chatFixture('storybook-chat-turn-details-stopped')},
  play:({canvasElement}) => showTurnDetails(canvasElement),
};
export const TurnDetailsStoppedPopup: Story = {
  ...TurnDetailsStopped,
  play:({canvasElement}) => showTurnDetails(canvasElement, true),
};
export const PhoneTurnDetailsCompletedPopup: Story = {
  ...TurnDetailsCompletedPopup,
  globals:{viewport:{value:'phone390',isRotated:false}},
};
export const PhoneTurnDetailsStopped: Story = {
  ...TurnDetailsStopped,
  globals:{viewport:{value:'phone390',isRotated:false}},
};

export const PhoneActivityOpen: Story = {
  ...ActivityOpen,
  globals:{viewport:{value:'phone390',isRotated:false}},
};

export const Conversation: Story = {};
export const OpenCodeUserStop: Story = {
  args:{sessionId:'storybook-chat-opencode-user-stop'},
  parameters:{apiFixture:chatFixture('storybook-chat-opencode-user-stop','ready','none','user-stop')},
};
export const PhoneOpenCodeUserStop: Story = {
  args:{sessionId:'storybook-chat-phone-opencode-user-stop'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-opencode-user-stop','ready','none','user-stop')},
};
export const OpenCodeQuestionDismissed: Story = {
  args:{sessionId:'storybook-chat-opencode-question-dismissed'},
  parameters:{apiFixture:chatFixture('storybook-chat-opencode-question-dismissed','ready','none','question-dismissed')},
};
export const PhoneOpenCodeQuestionDismissed: Story = {
  args:{sessionId:'storybook-chat-phone-opencode-question-dismissed'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-opencode-question-dismissed','ready','none','question-dismissed')},
};
export const OpenCodeAgentCancelled: Story = {
  args:{sessionId:'storybook-chat-opencode-agent-cancelled'},
  parameters:{apiFixture:chatFixture('storybook-chat-opencode-agent-cancelled','ready','none','agent-cancelled')},
};
export const PhoneOpenCodeAgentCancelled: Story = {
  args:{sessionId:'storybook-chat-phone-opencode-agent-cancelled'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-opencode-agent-cancelled','ready','none','agent-cancelled')},
};
export const MermaidDiagram: Story = {
  args:{sessionId:'storybook-chat-mermaid'},
  parameters:{apiFixture:chatFixture('storybook-chat-mermaid','ready','none','mermaid')},
};
export const CitationUnavailable: Story = {
  args:{sessionId:'storybook-chat-citation'},
  parameters:{apiFixture:chatFixture('storybook-chat-citation','ready','none','citation')},
};
export const PhoneCitationUnavailable: Story = {
  ...CitationUnavailable,
  args:{sessionId:'storybook-chat-phone-citation'},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-citation','ready','none','citation')},
  globals:{viewport:{value:'phone390',isRotated:false}},
};
function sourceCitationStory(id: string, label?: string): Story {
  return {
    args:{sessionId:id},
    parameters:{apiFixture:chatFixture(id,'ready','none','source-citations')},
    play:label ? async ({canvasElement}) => {
      await sdkChats.refresh();
      const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
      for (let attempt = 0; attempt < 50; attempt++) {
        const button = [...(chat?.shadowRoot?.querySelectorAll<HTMLElement>('chiso-ui-button.md-file-link') || [])]
          .find(item => item.querySelector('.md-file-label')?.textContent === label);
        if (button) { button.click(); return; }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error(`Source citation did not render: ${label}`);
    } : undefined,
  };
}
export const SourceCitations = sourceCitationStory('storybook-chat-source-citations');
export const PhoneSourceCitations: Story = {
  ...sourceCitationStory('storybook-chat-phone-source-citations'),
  args:{sessionId:'storybook-chat-phone-source-citations',compact:true},
  globals:{appMode:'light',viewport:{value:'phone390',isRotated:false}},
};
export const SourceCitationLine = sourceCitationStory('storybook-chat-source-line', 'Goal loop source');
export const SourceCitationUnavailable = sourceCitationStory('storybook-chat-source-unavailable', 'an unavailable source');

function embeddedSourceCitationStory(id: string, label?: string): Story {
  return {
    args:{sessionId:id},
    parameters:{apiFixture:chatFixture(`${id}-side`,'ready','none','source-citations')},
    render:() => {
      localStorage.setItem(`muxterm.sdk.utility.tabs.${id}`, JSON.stringify({
        tabs:[{id:'source-side',kind:'side',sideChatId:`${id}-side`,title:'Source discussion'}],
        activeTabId:'source-side',
      }));
      localStorage.setItem(`muxterm.sdk.utility.tabs.${id}.side-chat-migrated`, '1');
      return html`<div style="height:100vh"><chiso-sdk-utility .sessionId=${id} projectPath="/home/demo/chiso"></chiso-sdk-utility></div>`;
    },
    play:async ({canvasElement}) => {
      await sdkChats.refresh();
      for (let attempt = 0; attempt < 80; attempt++) {
        const side = canvasElement.querySelector('chiso-side-chat')?.shadowRoot?.querySelector<ChisoSDKChat>('chiso-sdk-chat');
        const buttons = [...(side?.shadowRoot?.querySelectorAll<HTMLElement>('.md-file-link') || [])];
        const button = buttons.find(item => item.querySelector('.md-file-label')?.textContent === (label || 'Goal loop source'));
        if (button) { if (label) button.click(); return; }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('Embedded source discussion did not render');
    },
  };
}
export const SideChatSourceCitations = embeddedSourceCitationStory('storybook-side-source');
export const SideChatSourceFile = embeddedSourceCitationStory('storybook-side-source-file', 'Goal loop source');
export const SideChatSourceUnavailable = embeddedSourceCitationStory('storybook-side-source-unavailable', 'an unavailable source');
export const PhoneSideChatSourceFile: Story = {
  ...embeddedSourceCitationStory('storybook-phone-side-source-file', 'Goal loop source'),
  globals:{viewport:{value:'phone390',isRotated:false}},
};

export const InlineReferences: Story = {
  args:{sessionId:'storybook-chat-inline-references'},
  parameters:{apiFixture:chatFixture('storybook-chat-inline-references','ready','none','inline-references')},
};
export const PhoneInlineReferences: Story = {
  args:{sessionId:'storybook-chat-phone-inline-references',compact:true},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-inline-references','ready','none','inline-references')},
};
export const ScrollToBottom: Story = {
  args:{sessionId:'storybook-chat-scroll-bottom'},
  parameters:{apiFixture:chatFixture('storybook-chat-scroll-bottom')},
  render:(args:ChatArgs) => html`<div style="position:relative;width:100%;height:520px"><chiso-sdk-chat .sessionId=${args.sessionId} .compact=${args.compact}></chiso-sdk-chat></div>`,
  play:async ({canvasElement}) => {
    await sdkChats.refresh();
    const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    for (let attempt=0; attempt<50; attempt++) {
      const body = chat?.shadowRoot?.querySelector<HTMLElement>('.body');
      if (body && chat?.shadowRoot?.querySelectorAll('.block').length === 6 && body.scrollHeight - body.clientHeight > 100) {
        await new Promise(resolve=>setTimeout(resolve,150));
        body.scrollTop = 0;
        body.dispatchEvent(new Event('scroll'));
        await chat?.updateComplete;
        await new Promise(resolve=>setTimeout(resolve,150));
        if (chat?.shadowRoot?.querySelector('chiso-ui-button.scroll-bottom')) return;
      }
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw new Error('Scroll-to-bottom control did not appear after scrolling up');
  },
};
const showHistoryFailure = async ({canvasElement}:{canvasElement:HTMLElement}) => {
  await sdkChats.refresh();
  const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
  if (chat) (chat as unknown as {reconnectFailures:number}).reconnectFailures = 6;
};
export const HistoryUnavailable: Story = {
  args:{sessionId:'storybook-chat-history-error'},
  parameters:{apiFixture:chatFixture('storybook-chat-history-error')},
  play:showHistoryFailure,
};
export const PhoneHistoryUnavailable: Story = {
  ...HistoryUnavailable,
  args:{sessionId:'storybook-chat-phone-history-error'},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-history-error')},
  globals:{viewport:{value:'phone390',isRotated:false}},
};
export const HistoryRecovery: Story = {
  args:{sessionId:'storybook-chat-history-recovery'},
  parameters:{apiFixture:chatFixture('storybook-chat-history-recovery')},
  play:showHistoryFailure,
};
const inspectGoalCommand = async ({canvasElement}:{canvasElement:HTMLElement}) => {
  await sdkChats.refresh();
  const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
  for (let attempt=0; attempt<40; attempt++) {
    const field = chat?.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea');
    if (field) {
      field.value = '/goal';
      field.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true}));
      await chat?.updateComplete;
      chat?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-button[accessible-label="Send message"]')?.click();
      return;
    }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error('The chat command composer did not render');
};
export const GoalCommandNotice: Story = {
  args:{sessionId:'storybook-chat-command-notice'},
  parameters:{apiFixture:chatFixture('storybook-chat-command-notice')},
  play:inspectGoalCommand,
};
export const GoalCommandUnavailable: Story = {
  args:{sessionId:'storybook-chat-command-error'},
  parameters:{apiFixture:chatFixture('storybook-chat-command-error')},
  play:inspectGoalCommand,
};
export const PhoneGoalCommandUnavailable: Story = {
  ...GoalCommandUnavailable,
  args:{sessionId:'storybook-chat-phone-command-error'},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-command-error')},
  globals:{viewport:{value:'phone390',isRotated:false}},
};
export const MessageEdit: Story = {
  args:{sessionId:'storybook-chat-message-edit'},
  parameters:{apiFixture:chatFixture('storybook-chat-message-edit')},
  play:async ({canvasElement}) => {
    await sdkChats.refresh();
    const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    for (let attempt = 0; attempt < 20; attempt++) {
      const edit = chat?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-button[accessible-label="Edit message in a new chat"]');
      if (edit) {
        edit.click();
        await chat?.updateComplete;
        await new Promise(resolve => setTimeout(resolve, 100));
        chat?.shadowRoot?.querySelector<HTMLElement>('.body')?.scrollTo({top:0});
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('The message edit action did not render');
  },
};
export const WorkDetails: Story = {
  args:{sessionId:'storybook-chat-work'},
  parameters:{apiFixture:chatFixture('storybook-chat-work')},
  play:async ({canvasElement}) => {
    await sdkChats.refresh();
    const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    await chat?.updateComplete;
    const disclosures = chat?.shadowRoot?.querySelectorAll<HTMLDetailsElement>('.work-disclosure');
    disclosures?.item(1)?.querySelector('summary')?.click();
  },
};
export const DelegatedWork: Story = {
  args:{sessionId:'storybook-chat-delegated'},
  parameters:{apiFixture:chatFixture('storybook-chat-delegated','ready','none','delegated')},
};
export const PhoneDelegatedWork: Story = {
  args:{sessionId:'storybook-chat-phone-delegated'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-delegated','ready','none','delegated')},
};
export const DelegatedWorkOpen: Story = {
  args:{sessionId:'storybook-chat-delegated-open'},
  parameters:{apiFixture:chatFixture('storybook-chat-delegated-open','ready','none','delegated')},
  play:async ({canvasElement}) => {
    await sdkChats.refresh();
    const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    for (let attempt = 0; attempt < 20; attempt++) {
      const card = chat?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-action-tile.delegate-card');
      if (card) { card.click(); return; }
      const disclosure = chat?.shadowRoot?.querySelector<HTMLDetailsElement>('.work-disclosure');
      if (disclosure && !disclosure.open) disclosure.querySelector('summary')?.click();
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('The delegated work card did not render');
  },
};
const showRunningTurn = async ({canvasElement}: {canvasElement:HTMLElement}) => {
  await sdkChats.refresh();
  const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
  await chat?.updateComplete;
  if (chat) (chat as unknown as {busy:boolean}).busy = true;
};
export const RunningTurn: Story = {
  args:{sessionId:'storybook-chat-running'},
  parameters:{apiFixture:chatFixture('storybook-chat-running','working')},
  play:showRunningTurn,
};
export const RunningSteer: Story = {
  args:{sessionId:'storybook-chat-running-steer'},
  parameters:{apiFixture:chatFixture('storybook-chat-running-steer','working')},
  play:async context => {
    await showRunningTurn(context);
    const chat = context.canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    const field = chat?.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea');
    if (!field) throw new Error('Chat composer did not render');
    field.value = 'Steer this turn toward the latest changes.';
    field.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true}));
  },
};
export const AmplifierRunningSteer: Story = {
  ...RunningSteer,
  args:{sessionId:'storybook-chat-amplifier-running-steer'},
  parameters:{apiFixture:chatFixture('storybook-chat-amplifier-running-steer','working')},
};
export const PhoneRunningTurn: Story = {
  args:{sessionId:'storybook-chat-phone-running'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-running','working')},
  play:showRunningTurn,
};
export const DraftMessage: Story = {
  args:{sessionId:'storybook-chat-draft'},
  parameters:{apiFixture:chatFixture('storybook-chat-draft')},
  play:async ({canvasElement}) => {
    await sdkChats.refresh();
    const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    await chat?.updateComplete;
    const field = chat?.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea');
    if (field) {
      field.value = 'Please summarize the remaining design-system seams.';
      field.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true}));
    }
  },
};
export const PhoneDraftMessage: Story = {
  args:{sessionId:'storybook-chat-phone-draft'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-draft')},
  play:DraftMessage.play,
};
const showCommandSuggestions = async ({canvasElement}: {canvasElement: HTMLElement}) => {
  await sdkChats.refresh();
  const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
  await chat?.updateComplete;
  const field = chat?.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea');
  if (field) {
    field.value = '/goal ';
    field.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true}));
    field.focus();
  }
};
export const CommandSuggestions: Story = {
  args:{sessionId:'storybook-chat-commands'},
  parameters:{apiFixture:chatFixture('storybook-chat-commands')},
  play:showCommandSuggestions,
};
export const PhoneCommandSuggestions: Story = {
  args:{sessionId:'storybook-chat-phone-commands'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-commands')},
  play:showCommandSuggestions,
};
const attachFile = async ({canvasElement}:{canvasElement:HTMLElement}, expectedState:'ready'|'error' = 'ready') => {
    await sdkChats.refresh();
    const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    await chat?.updateComplete;
    const input = chat?.shadowRoot?.querySelector<HTMLInputElement>('.file-input');
    if (input) {
      const files = new DataTransfer();
      files.items.add(new File(['Component review notes'], 'review-notes.txt', {type:'text/plain'}));
      input.files = files.files;
      input.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
    }
    for (let attempt=0; attempt<30; attempt++) {
      await chat?.updateComplete;
      if (chat?.shadowRoot?.querySelector('chiso-ui-attachment')?.getAttribute('state') === expectedState) return;
      await new Promise(resolve => setTimeout(resolve,50));
    }
    throw new Error(`Attachment did not reach ${expectedState}`);
};
const failedAttachmentFixture = (id:string):ApiFixture => {
  const fixture = chatFixture(id);
  return request => request.method === 'POST' && request.url.pathname.endsWith('/api/sdk-chat-attachments')
    ? fixtureJSON({reason:'The file could not be uploaded. Try attaching it again.'},413)
    : fixture(request);
};
export const FileAttached: Story = {
  args:{sessionId:'storybook-chat-attachment'},
  parameters:{apiFixture:chatFixture('storybook-chat-attachment')},
  play:attachFile,
};
export const AmplifierFileAttached: Story = {
  args:{sessionId:'storybook-chat-amplifier-attachment'},
  parameters:{apiFixture:chatFixture('storybook-chat-amplifier-attachment')},
  play:attachFile,
};
export const PhoneFileAttached: Story = {
  args:{sessionId:'storybook-chat-phone-attachment'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-attachment')},
  play:FileAttached.play,
};
export const FileUploadFailed: Story = {
  args:{sessionId:'storybook-chat-attachment-error'},
  parameters:{apiFixture:failedAttachmentFixture('storybook-chat-attachment-error')},
  play:context => attachFile(context,'error'),
};
const showVoiceSpeaking = async ({canvasElement}: {canvasElement:HTMLElement}) => {
  await sdkChats.refresh();
  const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
  await chat?.updateComplete;
  if (chat) (chat as unknown as {voiceState:'speaking'}).voiceState = 'speaking';
};
export const VoiceSpeaking: Story = {
  args:{sessionId:'storybook-chat-speaking'},
  parameters:{apiFixture:chatFixture('storybook-chat-speaking')},
  play:showVoiceSpeaking,
};
export const PhoneVoiceSpeaking: Story = {
  args:{sessionId:'storybook-chat-phone-speaking'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-speaking')},
  play:showVoiceSpeaking,
};
export const RecoveryRequired: Story = {
  args:{sessionId:'storybook-chat-recovery'},
  parameters:{apiFixture:chatFixture('storybook-chat-recovery','uncertain')},
};
export const PhoneRecoveryRequired: Story = {
  args:{sessionId:'storybook-chat-phone-recovery'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-recovery','uncertain')},
};
export const LightRecoveryRequired: Story = {
  args:{sessionId:'storybook-chat-light-recovery'},
  globals:{palette:'github-light'},
  parameters:{apiFixture:chatFixture('storybook-chat-light-recovery','uncertain')},
};
export const PhoneConversation: Story = {
  args:{sessionId:'storybook-chat-phone'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone')},
};
export const EmbeddedPhoneChat: Story = {
  args:{sessionId:'storybook-chat-embedded-phone',compact:true},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-embedded-phone')},
  render:(args:ChatArgs) => html`<div style="display:flex;flex-direction:column;height:100dvh;background:var(--ui-surface-base)">
    <chiso-title-bar .chatTitle=${'Component library review'}></chiso-title-bar>
    <div style="position:relative;flex:1;min-height:0"><chiso-sdk-chat .sessionId=${args.sessionId} .compact=${args.compact}></chiso-sdk-chat></div>
  </div>`,
};
const openGoalTab = async ({canvasElement}: {canvasElement: HTMLElement}) => {
  await sdkChats.refresh();
  const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
  await chat?.updateComplete;
  await chat?.navigateUI('tab',undefined,'goal');
};
export const GoalRail: Story = {
  args:{sessionId:'storybook-chat-goal-rail'},
  parameters:{apiFixture:chatFixture('storybook-chat-goal-rail','ready','active')},
};
export const GoalInlineResponse: Story = {
  args:{sessionId:'storybook-chat-goal-inline'},
  parameters:{apiFixture:chatFixture('storybook-chat-goal-inline','ready','active')},
};
export const GoalifyChoice: Story = {
  args:{sessionId:'storybook-chat-goalify-choice'},
  parameters:{apiFixture:chatFixture('storybook-chat-goalify-choice','ready','active','goalify')},
};
export const GoalTab: Story = {
  args:{sessionId:'storybook-chat-goal-tab'},
  parameters:{apiFixture:chatFixture('storybook-chat-goal-tab','ready','active')},
  play:openGoalTab,
};
export const GoalPausedAfterConversationalResume: Story = {
  args:{sessionId:'storybook-chat-paused-after-conversational-resume'},
  parameters:{apiFixture:chatFixture('storybook-chat-paused-after-conversational-resume','ready','paused')},
  play:openGoalTab,
};
export const GoalRailCleared: Story = {
  args:{sessionId:'storybook-chat-goal-rail-cleared'},
  parameters:{apiFixture:chatFixture('storybook-chat-goal-rail-cleared','ready','cleared')},
};
export const PhoneGoalTab: Story = {
  args:{sessionId:'storybook-chat-phone-goal'},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-chat-phone-goal','ready','active')},
  play:openGoalTab,
};

function goalLifecycleStory(state:'paused'|'blocked'|'uncertain'|'achieved'): Story {
  const id = `storybook-chat-activity-${state}`;
  return {
    ...ActivityBetweenTurns,
    args:{sessionId:id},
    parameters:{apiFixture:chatFixture(id,'ready',state)},
  };
}

export const ActivityGoalPaused = goalLifecycleStory('paused');
export const ActivityGoalBlocked = goalLifecycleStory('blocked');
export const ActivityGoalUncertain = goalLifecycleStory('uncertain');
export const ActivityGoalAchieved = goalLifecycleStory('achieved');

function goalControlStory(suffix:string): Story {
  const id = `storybook-chat-activity-${suffix}`;
  return {...ActivityBetweenTurns,args:{sessionId:id},parameters:{apiFixture:chatFixture(id,'ready','active')}};
}
export const ActivityGoalControlPending = goalControlStory('control-pending');
export const ActivityGoalControlFailed = goalControlStory('control-failed');
export const ActivityGoalControlUncertain = goalControlStory('control-uncertain');
export const ActivityGoalUnsupported = goalControlStory('unsupported');
export const ActivityGoalCleared: Story = {
  ...ActivityBetweenTurns,args:{sessionId:'storybook-chat-activity-cleared'},
  parameters:{apiFixture:chatFixture('storybook-chat-activity-cleared','ready','cleared')},
};
export const PhoneActivityGoalPaused: Story = {
  ...ActivityGoalPaused,globals:{viewport:{value:'phone390',isRotated:false}},
};
export const ActivityGoalIconsLight: Story = {
  ...ActivityGoalPaused,globals:{appMode:'light'},
};
export const PhoneActivityGoalReset: Story = {
  ...ActivityGoalAchieved,globals:{viewport:{value:'phone390',isRotated:false}},
};



export const WorkGoalReviewPending: Story = {
  args:{sessionId:'storybook-chat-work-review-pending'},
  parameters:{apiFixture:chatFixture('storybook-chat-work-review-pending')},
};

export const WorkGoalReviewResolved: Story = {
  args:{sessionId:'storybook-chat-work-review-resolved'},
  parameters:{apiFixture:chatFixture('storybook-chat-work-review-resolved')},
};


export const UnifiedRequests: Story = {
  args:{sessionId:'storybook-chat-unified-requests'},
  parameters:{apiFixture:chatFixture('storybook-chat-unified-requests','working')},
};

export const UnifiedTurnOrdering: Story = {
  args:{sessionId:'storybook-unified-ordering'},
  parameters:{apiFixture:chatFixture('storybook-unified-ordering')},
  play:async ({canvasElement}) => {
    await sdkChats.refresh();
    const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    const view = chat as unknown as {historyTo:number;loadDetails:()=>Promise<void>};
    for(let attempt=0;attempt<100 && !view.historyTo;attempt++) await new Promise(resolve=>setTimeout(resolve,50));
    await view.loadDetails();
  },
};
export const PhoneUnifiedTurnOrdering: Story = {
  ...UnifiedTurnOrdering,
  globals:{viewport:{value:'phone390',isRotated:false}},
};

export const ChatPopOut: Story = {
  args:{sessionId:'storybook-chat-popout',standalone:true},
  parameters:{apiFixture:chatFixture('storybook-chat-popout','working','active')},
};

export const NarrowChatPopOut: Story = {
  ...ChatPopOut,
  args:{...ChatPopOut.args,compact:true},
  globals:{viewport:{value:'phone390',isRotated:false}},
};

// Use the header toggle to reverse the motion at any point; the pane remains
// mounted so drafts and selection survive closing. Change tabs while open to
// confirm the surface does not replay its entry transition.
export const UtilityPaneMotion: Story = {
  args:{sessionId:'storybook-utility-motion'},
  parameters:{
    apiFixture:chatFixture('storybook-utility-motion'),
    docs:{description:{story:'Open and close with the header toggle, reverse rapidly, switch utility tabs, and resize the viewport. Emulate reduced motion to check immediate layout changes.'}},
  },
  play:openGoalTab,
};
export const PhoneUtilityPaneMotion: Story = {
  args:{sessionId:'storybook-phone-utility-motion',compact:true},
  globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:chatFixture('storybook-phone-utility-motion')},
  play:openGoalTab,
};

// Exercise with DevTools' Window Controls Overlay mode as well as a normal
// viewport. The 62px sibling clearance matches the app shell's sidebar toggle;
// the right inset stands in for browser-owned controls, never app buttons.
export const PwaHeaderClearance: Story = {
  args:{sessionId:'storybook-pwa-header-clearance'},
  parameters:{
    apiFixture:chatFixture('storybook-pwa-header-clearance'),
    docs:{description:{story:'Enable Window Controls Overlay in DevTools. The shell reserves 62px on the left and 200px on the right. Chat options, Library and the utility toggle must stay inside the shell bounds. Verify native hit testing separately in an installed PWA.'}},
  },
  render:(args:ChatArgs) => html`<div style="position:relative;width:100%;height:100vh;--ui-window-chrome-height:${args.compact ? 44 : 0}px;--ui-screen-header-clearance:62px;--ui-screen-header-padding-left:62px;--ui-screen-header-wco-padding-left:0px;--wco-right-inset:200px"><div style="position:absolute;inset:var(--ui-window-chrome-height) 0 0"><chiso-sdk-chat .sessionId=${args.sessionId} .compact=${args.compact}></chiso-sdk-chat></div></div>`,
};
export const PwaHeaderWithUtility: Story = {
  ...PwaHeaderClearance,
  play:openGoalTab,
};
export const PhonePwaHeader: Story = {
  ...PwaHeaderClearance,
  args:{sessionId:'storybook-pwa-header-clearance',compact:true},
  globals:{viewport:{value:'phone390',isRotated:false}},
};
export const PhonePwaUtility: Story = {
  ...PhonePwaHeader,
  play:openGoalTab,
};

export const RecoveryChecking:Story={args:{sessionId:'storybook-recovery-checking'},parameters:{apiFixture:chatFixture('storybook-recovery-checking','uncertain')}};
export const RecoveryReconciled:Story={args:{sessionId:'storybook-recovery-reconciled'},parameters:{apiFixture:chatFixture('storybook-recovery-reconciled')}};

export const GoalNativeAdopted:Story={args:{sessionId:'storybook-native-adopted'},parameters:{apiFixture:chatFixture('storybook-native-adopted','ready','active')}};
export const GoalNativeEditWhilePausePending:Story={args:{sessionId:'storybook-native-adopted-control-pending'},parameters:{apiFixture:chatFixture('storybook-native-adopted-control-pending','working','active')}};

export const GoalNativeReplacementAfterClear:Story={args:{sessionId:'storybook-native-replacement-after-clear'},parameters:{apiFixture:chatFixture('storybook-native-replacement-after-clear','ready','active')}};

const missingFixture=(id:string):ApiFixture => request => {
  if(request.url.pathname.startsWith(`/api/sdk-chats/${id}`)) return new Response('This chat is no longer available.',{status:410,headers:{'X-Chiso-Chat-Missing':'true'}});
  return chatFixture(id)(request);
};
export const RemovedChat:Story={args:{sessionId:'storybook-removed-chat'},parameters:{apiFixture:missingFixture('storybook-removed-chat')}};
export const PhoneRemovedChat:Story={args:{sessionId:'storybook-phone-removed-chat',compact:true},globals:{viewport:{value:'phone390',isRotated:false}},parameters:{apiFixture:missingFixture('storybook-phone-removed-chat')}};

export const RemovedReference:Story={
  parameters:{apiFixture:chatFixture('storybook-removed-reference')},
  render:()=>{
    const id='storybook-removed-reference';
    markMissingChat(apiPathForHost('',`/api/sdk-chats/${id}`));
    return html`<p style="padding:var(--ui-space-7);color:var(--ui-text);font:var(--ui-text-md)/1.5 var(--ui-font-sans)">A retained history link: ${renderChatReference({sessionId:id,host:''},'Archived investigation')}</p>`;
  },
};

const delayedComposeFixture: ApiFixture = request => request.url.pathname.endsWith('/settings')
  ? new Promise<Response>(() => { /* Keep the documented readiness state visible. */ })
  : chatFixture('storybook-compose-readiness')(request);
export const QuietComposeReadiness: Story = {
  args:{sessionId:'storybook-compose-readiness'},
  parameters:{apiFixture:delayedComposeFixture},
};
export const QueuedComposeSend: Story = {
  ...QuietComposeReadiness,
  play:async ({canvasElement}) => {
    await sdkChats.refresh();
    const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    for (let attempt=0; attempt<60; attempt++) {
      const input = chat?.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea');
      if (input) {
        input.value = 'Review the plan when chat settings are confirmed.';
        input.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true}));
        input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,composed:true}));
        return;
      }
      await new Promise(resolve => setTimeout(resolve,25));
    }
    throw new Error('The compose readiness example did not render');
  },
};
export const QueuedComposeSendPhone: Story = {...QueuedComposeSend,globals:{viewport:{value:'phone390',isRotated:false}}};

// Exercise the actual recovery handlers, not a generic component error flag.
export const TurnErrorsInStatusChip: Story = {
  args:{sessionId:'storybook-actionable-attachment'},
  parameters:{apiFixture:failedAttachmentFixture('storybook-actionable-attachment')},
  play:async context => {
    await attachFile(context,'error');
    context.canvasElement.querySelector('chiso-sdk-chat')?.shadowRoot?.querySelector<HTMLButtonElement>('.activity-trigger')?.click();
  },
};
export const TurnErrorsInStatusChipPhone: Story = {...TurnErrorsInStatusChip,globals:{viewport:{value:'phone390',isRotated:false}}};
export const CommandWithAttachments:Story = {
  args:{sessionId:'storybook-command-attachments'},
  parameters:{apiFixture:chatFixture('storybook-command-attachments')},
  play:async context => {
    await attachFile(context);
    const chat=context.canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    const input=chat?.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea');
    if (!input) throw new Error('Composer did not render');
    input.value='/goal';input.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true}));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,composed:true}));
    await chat?.updateComplete;
    chat?.shadowRoot?.querySelector<HTMLButtonElement>('.activity-trigger')?.click();
  },
};
export const PhoneCommandWithAttachments:Story = {...CommandWithAttachments,globals:{viewport:{value:'phone390',isRotated:false}}};
export const MultipleActionableIssues:Story = {
  ...TurnErrorsInStatusChip,
  play:async context => {await TurnErrorsInStatusChip.play?.(context);await attachFile(context,'error');},
};
export const RecoveredAttachmentIssue:Story = {
  ...TurnErrorsInStatusChip,
  play:async context => {
    await TurnErrorsInStatusChip.play?.(context);
    const chat=context.canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    const button=chat?.shadowRoot?.querySelector<HTMLElement>('[data-issue-kind="attachment"] chiso-ui-button:last-child');
    button?.click(); await chat?.updateComplete;
  },
};
export const HandledCommandFailure:Story = {
  args:{sessionId:'storybook-handled-command-failure'},
  parameters:{apiFixture:chatFixture('storybook-handled-command-failure')},
  play:async ({canvasElement}) => {
    await sdkChats.refresh();
    const chat=canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    await chat?.updateComplete;
    if (!chat) throw new Error('Chat did not render');
    const state=chat as unknown as {onEvent:(event:Record<string,unknown>)=>void;error:string};
    state.onEvent({type:'tool.started',toolId:'handled-failure',name:'Command',raw:{command:'false'}});
    state.onEvent({type:'tool.completed',toolId:'handled-failure',name:'Command',raw:{exitCode:1,output:'Handled command failure'},failed:true});
    state.error='Chat connection interrupted. Reconnecting automatically…';
    await chat.updateComplete;
  },
};
export const StaleRecoveryAction:Story = {
  ...TurnErrorsInStatusChip,
  play:async context => {
    await TurnErrorsInStatusChip.play?.(context);
    const chat=context.canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    if (!chat) return;
    const state=chat as unknown as {turnIssues:(turn:number)=>Array<{scope:string}>;activityTurn:()=>number;runIssueAction:(issue:unknown,id:string)=>Promise<void>;attachments:unknown[]};
    const issue=state.turnIssues(state.activityTurn())[0];
    if (!issue) throw new Error('No attachment recovery issue');
    // A popup handler captured by a different context must be inert.
    await state.runIssueAction({...issue,scope:'previous-chat-context'},'clear');
    if (!state.attachments.length) throw new Error('Stale action removed current attachment');
  },
};


// Authored Work references remain interactive; addressed catalogue reports
// must never synthesize transcript rows, including after catalogue refresh.
type PlanExample = 'ambiguous-owner'|'historical'|'missing-owner'|'skipped'|'zero'|'plans'|'mixed'|'blocked'|'done'|'all-steps-done'|'empty'|'unavailable'|'held'|'short'|'long';
function planFixture(id:string, example:PlanExample = 'mixed'):ApiFixture {
  const base = chatFixture(id,'ready','none','inline-references');
  let reads = 0;
  const statuses = ['done','in_progress','pending','blocked','skipped'] as const;
  const work = {
    ...referenceWork, title:'Routine progress stays in Work', revision:7, planRevision:2,
    createdBy:{kind:'chat',sessionId:id}, sessionIds:[],
    report:{revision:7,kind:example==='plans' ? 'plans' : 'progress',at:at(30),targets:[{kind:'chat',sessionId:id,scope:'a'.repeat(64)}]},
    ownerSessionId:example==='missing-owner' ? undefined : referenceChatId,
    status:example === 'blocked' ? 'blocked' : example === 'done' ? 'done' : 'active',
    heldByHuman:example === 'held',
    needsHuman:example === 'blocked', blockedReason:example === 'blocked' ? 'A connected verification machine needs account access.' : '',
    nextAction:example === 'done' ? '' : 'Verify the latest plan in a fresh browser workspace.',
    plan:example === 'empty' ? [] : example === 'short' ? [{id:'review',title:'Review the changes',status:'done'},{id:'verify',title:'Check phone and desktop',status:'in_progress'}] : example === 'long' ? Array.from({length:16},(_,index)=>({id:`step${index}`,title:`${index+1}. Verify the workspace update on a fresh connected browser and shell`,status:statuses[index%statuses.length]})) : statuses.map((status,index) => ({id:`step${index}`,title:['Trace report provenance','Show live plan progress','Verify browser and worker delivery','Check remote account access','Replace the old status cards'][index],status:example==='skipped' ? 'skipped' : example==='zero' ? 'pending' : example === 'done' || example === 'all-steps-done' ? 'done' : status})),
  };
  return request => {
    if (request.method === 'GET' && request.url.pathname.endsWith('/api/sdk-work')) {
      if(example === 'unavailable' && ++reads > 1) return new Response('Machine is unavailable',{status:503});
      const response=fixtureJSON({work:[...(example==='historical' ? Array.from({length:24},(_,index)=>({...work,id:`historic-${index}`,reference:`Work #${index+1}`,report:undefined})) : []),work]});
      response.headers.set('X-Chiso-Work-Scope','a'.repeat(64));
      return response;
    }
    if (request.method === 'GET' && request.url.pathname.endsWith('/api/sdk-chats')) return fixtureJSON([
      {id,title:'Plan progress',projectPath:'/home/demo/chiso',harness:'codex',state:'ready',createdAt:at(1)},
      {id:referenceChatId,title:'Quiet progress worker',projectPath:'/home/demo/chiso',harness:'amplifier-unified',state:'working',createdAt:at(1)},
      ...(example==='ambiguous-owner' ? [{id:referenceChatId,remoteHost:'ssh:other-account',title:'Same ID in another account',projectPath:'/home/other/chiso',harness:'codex',state:'ready',createdAt:at(1)}] : []),
    ]);
    return base(request);
  };
}
async function showPlan(canvasElement:HTMLElement) {
  await sdkChats.refresh();
  const chat = canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
  for(let attempt=0; attempt<100; attempt++) {
    const trigger = chat?.shadowRoot?.querySelector('chiso-work-ref')?.shadowRoot?.querySelector<HTMLElement>('button.action');
    if(trigger) { trigger.focus(); trigger.click(); return; }
    await new Promise(resolve => setTimeout(resolve,50));
  }
  throw new Error('Authored Work reference did not render');
}
export const LiveWorkPlan:Story = {args:{sessionId:'storybook-live-work-plan'},parameters:{apiFixture:planFixture('storybook-live-work-plan')}};
export const LiveWorkPlanPopup:Story = {...LiveWorkPlan,play:({canvasElement}) => showPlan(canvasElement)};
export const LiveWorkPlanPhone:Story = {...LiveWorkPlanPopup,globals:{viewport:{value:'phone390',isRotated:false}}};
export const BlockedWorkPlan:Story = {args:{sessionId:'storybook-blocked-work-plan'},parameters:{apiFixture:planFixture('storybook-blocked-work-plan','blocked')},play:({canvasElement}) => showPlan(canvasElement)};
export const CompletedWorkPlan:Story = {args:{sessionId:'storybook-completed-work-plan'},parameters:{apiFixture:planFixture('storybook-completed-work-plan','done')}};
export const AllStepsDoneWorkActive:Story = {args:{sessionId:'storybook-steps-done-work-active'},parameters:{apiFixture:planFixture('storybook-steps-done-work-active','all-steps-done')},play:({canvasElement}) => showPlan(canvasElement)};
export const EmptyWorkPlan:Story = {args:{sessionId:'storybook-empty-work-plan'},parameters:{apiFixture:planFixture('storybook-empty-work-plan','empty')}};
export const UnavailableWorkPlan:Story = {args:{sessionId:'storybook-unavailable-work-plan'},parameters:{apiFixture:planFixture('storybook-unavailable-work-plan','unavailable')},play:({canvasElement}) => showPlan(canvasElement)};
export const HeldWorkPlan:Story = {args:{sessionId:'storybook-held-work-plan'},parameters:{apiFixture:planFixture('storybook-held-work-plan','held')},play:({canvasElement}) => showPlan(canvasElement)};

export const ShortWorkPlanPhone:Story = {args:{sessionId:'storybook-short-plan'},parameters:{apiFixture:planFixture('storybook-short-plan','short')},globals:{viewport:{value:'phone390',isRotated:false}},play:({canvasElement})=>showPlan(canvasElement)};
export const LongWorkPlanPhone:Story = {args:{sessionId:'storybook-long-plan'},parameters:{apiFixture:planFixture('storybook-long-plan','long')},globals:{viewport:{value:'phone390',isRotated:false}},play:({canvasElement})=>showPlan(canvasElement)};

// The reported phone case and stress labels use the real composer sizing chain.
const compactComposerFixture = (id:string, long = false, working = false):ApiFixture => {
  const base = chatFixture(id,working ? 'working' : 'ready');
  return request => request.url.pathname.endsWith('/settings')
    ? fixtureJSON({...settings,model:'gpt-6.1-sol',mode:long ? 'plan' : 'agent',models:[{id:'gpt-6.1-sol',label:long ? 'Research provider / GPT-6.1-Sol extended reasoning preview' : 'GPT-6.1-Sol',efforts:['low','medium','high']}]})
    : base(request);
};
export const CompactPhoneComposer:Story = {
  args:{sessionId:'storybook-compact-composer'}, globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:compactComposerFixture('storybook-compact-composer')},
};
export const CompactPhoneComposerWorking:Story = {
  args:{sessionId:'storybook-compact-composer-working'}, globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:compactComposerFixture('storybook-compact-composer-working',false,true)},
};
export const CompactComposerLongLabels:Story = {
  args:{sessionId:'storybook-compact-composer-long'}, globals:{viewport:{value:'phone390',isRotated:false}},
  parameters:{apiFixture:compactComposerFixture('storybook-compact-composer-long',true)},
  render:args => html`<div style="position:relative;width:320px;max-width:100%;height:100vh;--app-text-scale:1.35"><chiso-sdk-chat .sessionId=${args.sessionId}></chiso-sdk-chat></div>`,
};

export const CompactDesktopSideComposer:Story = {
  args:{sessionId:'storybook-compact-desktop-side'},
  parameters:{apiFixture:compactComposerFixture('storybook-compact-desktop-side')},
  render:args => html`<div style="position:relative;width:280px;height:100vh"><chiso-sdk-chat side-mode .sessionId=${args.sessionId}></chiso-sdk-chat></div>`,
};
export const CompactDesktopSideLargeText:Story = {
  ...CompactDesktopSideComposer,
  render:args => html`<div style="position:relative;width:280px;height:100vh;--app-text-scale:1.5"><chiso-sdk-chat side-mode .sessionId=${args.sessionId}></chiso-sdk-chat></div>`,
};

export const HistoricalWorkCatalogue:Story = {args:{sessionId:'storybook-historical-work'},parameters:{apiFixture:planFixture('storybook-historical-work','historical')}};
export const WorkPlansReport:Story = {args:{sessionId:'storybook-plans-report'},parameters:{apiFixture:planFixture('storybook-plans-report','plans')}};
export const MissingWorkOwner:Story = {args:{sessionId:'storybook-missing-owner'},parameters:{apiFixture:planFixture('storybook-missing-owner','missing-owner')},play:({canvasElement})=>showPlan(canvasElement)};
export const AllWorkStepsSkipped:Story = {args:{sessionId:'storybook-skipped-plan'},parameters:{apiFixture:planFixture('storybook-skipped-plan','skipped')},play:({canvasElement})=>showPlan(canvasElement)};
export const ZeroWorkStepsDone:Story = {args:{sessionId:'storybook-zero-plan'},parameters:{apiFixture:planFixture('storybook-zero-plan','zero')},play:({canvasElement})=>showPlan(canvasElement)};

export const AmbiguousWorkOwner:Story = {args:{sessionId:'storybook-ambiguous-owner'},parameters:{apiFixture:planFixture('storybook-ambiguous-owner','ambiguous-owner')},play:({canvasElement})=>showPlan(canvasElement)};

// Journal attention and catalogue reports stay in Work across account changes.
const changedAttentionBase=chatFixture('storybook-chat-work-review-account-change');
let attentionAccountChanged=false;
let changedAttentionReads=0;
export const AttentionAfterAccountChange:Story = {
  args:{sessionId:'storybook-chat-work-review-account-change'},
  parameters:{apiFixture:(request:Parameters<ApiFixture>[0])=>{
    const response=changedAttentionBase(request);
    if(request.method==='GET' && request.url.pathname.endsWith('/api/sdk-work')) {
      const patch=(response:Response)=>{response.headers.set('X-Chiso-Work-Scope',(attentionAccountChanged ? 'b' : 'a').repeat(64));if(attentionAccountChanged)changedAttentionReads++;return response;};
      return response instanceof Promise ? response.then(patch) : patch(response);
    }
    return response;
  }},
  play:async({canvasElement})=>{
    await sdkChats.refresh();
    const chat=canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
    for(let attempt=0;attempt<100;attempt++){if(chat?.shadowRoot?.querySelector('.block'))break;await new Promise(resolve=>setTimeout(resolve,50));}
    if(!chat)throw new Error('Chat did not render');
    if(chat.shadowRoot?.querySelector('.work-charm,.work-digest'))throw new Error('Work attention created a transcript row');
    attentionAccountChanged=true;refreshWorkSnapshot('');
    for(let attempt=0;attempt<100;attempt++){
      await chat.updateComplete;
      if(changedAttentionReads && !chat.shadowRoot?.querySelector('.work-charm')){chat.dataset['accountAttentionFenced']='true';return;}
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw new Error('The old account attention was replayed into the new account');
  },
};
const goalReportId='storybook-goal-report-without-journal';
const goalReportBase=chatFixture(goalReportId);
export const GoalReportWithoutJournal:Story = {
  args:{sessionId:goalReportId},
  parameters:{apiFixture:(request:Parameters<ApiFixture>[0])=>{
    if(request.method==='GET' && request.url.pathname.endsWith('/api/sdk-work')) {
      const response=fixtureJSON({work:[{...referenceWork,ownerSessionId:undefined,status:'open',readiness:'draft',revision:8,goalRevision:3,goalFiledRevision:0,
        report:{revision:8,kind:'goal',goalRevision:3,at:at(30),targets:[{kind:'remote-chat',sessionId:goalReportId,scope:'a'.repeat(64)}]}}]});
      response.headers.set('X-Chiso-Work-Scope','a'.repeat(64));return response;
    }
    return goalReportBase(request);
  }},
};

function humanSteeringStory(state:string, phone=false):Story {
  const id = `storybook-human-steering-${state}`;
  const active = state === 'pending' || state === 'rejected' || state === 'uncertain';
  const running = active || state === 'running';
  return {args:{sessionId:id},parameters:{apiFixture:chatFixture(id,running ? 'working' : 'ready')},
    ...(phone ? {globals:{viewport:{value:'phone390',isRotated:false}}} : {}),
    play:async context=>{
      const {canvasElement}=context;
      await sdkChats.refresh();
      const chat=canvasElement.querySelector<ChisoSDKChat>('chiso-sdk-chat');
      const view=chat as unknown as {busy:boolean;restoringView:boolean;historyTo:number;loadDetails:()=>Promise<void>};
      for(let attempt=0;attempt<100;attempt++) {
        const input=chat?.shadowRoot?.querySelector<HTMLTextAreaElement>('.composer-row textarea');
        if(input && chat?.shadowRoot?.querySelector('.block.user') && !view.restoringView && view.historyTo>0) {
          await view.loadDetails();
          await new Promise(resolve=>setTimeout(resolve,100));
          if(running) { (chat as unknown as {busy:boolean}).busy=true; await chat!.updateComplete; }
          if(!active) return;
          input.value='Include the phone layout in your review.';input.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
          await chat!.updateComplete;
          chat?.shadowRoot?.querySelector<HTMLElement>('chiso-ui-button.send')?.click();return;
        }
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw new Error('Steering composer did not render');
    }};
}
export const HumanSteeringPending = humanSteeringStory('pending');
export const HumanSteeringAccepted = humanSteeringStory('accepted');
export const HumanSteeringLateReceipt = humanSteeringStory('late');
export const HumanSteeringReplayed = humanSteeringStory('replayed');
export const HumanSteeringRejected = humanSteeringStory('rejected');
export const PhoneHumanSteeringAccepted = humanSteeringStory('accepted',true);

export const HumanSteeringDuringTool = humanSteeringStory('running');
export const PhoneHumanSteeringDuringTool = humanSteeringStory('running',true);

export const HumanSteeringUncertain = humanSteeringStory('uncertain');
export const PhoneHumanSteeringUncertain = humanSteeringStory('uncertain',true);
export const PhoneHumanSteeringPending = humanSteeringStory('pending',true);
export const QuietWorkProgress:Story = {...LiveWorkPlan};
export const QuietWorkProgressPhone:Story = {...QuietWorkProgress,globals:{viewport:{value:'phone390',isRotated:false}}};

export const AntigravityPendingSteering: Story = {
  args:{sessionId:'storybook-antigravity-human-steering-pending'},
  parameters:{apiFixture:chatFixture('storybook-antigravity-human-steering-pending','working')},
};
export const AntigravityPendingSteeringPhone: Story = {...AntigravityPendingSteering,globals:{viewport:{value:'phone390',isRotated:false}}};
export const AntigravityUnconfirmedSteering: Story = {
  args:{sessionId:'storybook-antigravity-human-steering-uncertain'},
  parameters:{apiFixture:chatFixture('storybook-antigravity-human-steering-uncertain','uncertain')},
};
export const AntigravityUnconfirmedSteeringPhone: Story = {...AntigravityUnconfirmedSteering,globals:{viewport:{value:'phone390',isRotated:false}}};

export const AntigravityHeldGoal: Story = {
  args:{sessionId:'storybook-antigravity-held-goal'},
  parameters:{apiFixture:chatFixture('storybook-antigravity-held-goal','ready','paused')},
};
export const AntigravityHeldGoalPhone: Story = {...AntigravityHeldGoal,globals:{viewport:{value:'phone390',isRotated:false}}};

export const AntigravityNewMessageAfterStop: Story = {
  args:{sessionId:'storybook-antigravity-remapped-input'},
  parameters:{apiFixture:chatFixture('storybook-antigravity-remapped-input','ready')},
};
export const AntigravityNewMessageAfterStopPhone: Story = {...AntigravityNewMessageAfterStop,globals:{viewport:{value:'phone390',isRotated:false}}};

export const RemovedPopout:Story={args:{sessionId:'storybook-removed-popout',standalone:true},parameters:{apiFixture:missingFixture('storybook-removed-popout')}};
export const PhoneRemovedPopout:Story={...RemovedPopout,args:{sessionId:'storybook-removed-popout-phone',standalone:true,compact:true},globals:{viewport:{value:'phone390',isRotated:false}},parameters:{apiFixture:missingFixture('storybook-removed-popout-phone')}};
