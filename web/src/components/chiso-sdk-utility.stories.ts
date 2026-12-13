import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { fixtureJSON, type ApiFixture } from '../stories/api-fixture.js';
import type { ChisoSDKUtility } from './chiso-sdk-utility.js';
import type { ChisoMeetings } from './chiso-meetings.js';
import type { ChisoUIButton } from '../ui/button.js';
import './chiso-sdk-utility.js';

const root = '/home/demo/chiso';
const sessionId = (name: string) => `storybook-utility-${name}`;
const listing = (path: string) => fixtureJSON({
  root, path, truncated: false,
  entries: path === '.' ? [
    { name:'docs', dir:true, size:0, modified:1761120000 },
    { name:'src', dir:true, size:0, modified:1761120000 },
    { name:'README.md', dir:false, size:1268, modified:1761120000 },
    { name:'preview.html', dir:false, size:131, modified:1761120000 },
    { name:'package.json', dir:false, size:489, modified:1761120000 },
  ] : path === 'docs' ? [
    { name:'design-system.md', dir:false, size:608, modified:1761120000 },
  ] : path === 'src' ? [
    { name:'app.ts', dir:false, size:716, modified:1761120000 },
  ] : [],
});

const artifacts: Record<string, {kind:'markdown'|'text'; text:string; contentType?:string}> = {
  'README.md': {kind:'markdown',text:'# Chiso component library\n\nA shared visual language for the terminal, chat, and project tools.\n\n## Review checklist\n\n- Browse every component in Storybook\n- Inspect the phone layout\n- Use semantic tokens for color and spacing'},
  'docs/design-system.md': {kind:'markdown',text:'# Design system\n\nUse the shared Button, Feedback, Dialog, and navigation components.\n\n**Themes** provide semantic surfaces, borders, text, accent, and focus.'},
  'src/app.ts': {kind:'text',text:'export class ChisoApp {\n  render() {\n    return "Component library";\n  }\n}\n'},
  'preview.html': {kind:'text',contentType:'text/html',text:'<main id="result">Preview ready</main><script>document.querySelector("#result").textContent="Interactive preview running";</script>'},
  'package.json': {kind:'text',text:'{"name":"chiso-demo","scripts":{"storybook":"storybook dev"}}'},
};

function utilityFixture(id: string, emptyPages = false, markdownSource?: string): ApiFixture {
  let fileRequests = 0;
  let rawRequests = 0;
  let treeRequests = 0;
  let changesRequests = 0;
  let diffRequests = 0;
  let pagesRequests = 0;
  return ({url,method}) => {
    const base = `/api/sdk-chats/${id}/utility/`;
    if (method === 'GET' && url.pathname === '/api/sdk-chats') return fixtureJSON([]);
    if (method === 'GET' && url.pathname === `${base}files`) {
      if (id.endsWith('-tree-error') || (id.endsWith('-tree-recovery') && treeRequests++ === 0)) return fixtureJSON({error:'Folder unavailable'},503);
      return listing(url.searchParams.get('path') || '.');
    }
    if (method === 'GET' && url.pathname === `${base}file`) {
      const path = url.searchParams.get('path') || '';
      if (id.endsWith('-file-error') || (id.endsWith('-file-recovery') && fileRequests++ === 0)) return fixtureJSON({error:'File unavailable'},503);
      const artifact = artifacts[path];
      if (!artifact) return fixtureJSON({error:'File not found'},404);
      const text = path === 'README.md' ? markdownSource ?? artifact.text : artifact.text;
      return fixtureJSON({path,name:path.split('/').pop(),size:text.length,modified:1761120000,kind:artifact.kind,contentType:artifact.contentType || (artifact.kind === 'markdown' ? 'text/markdown' : 'text/plain'),text,tooLarge:id.endsWith('-file-large'),maxBytes:2097152,binary:false,revision:(id.includes('-markdown-') && artifact.kind === 'markdown') || (id.endsWith('-text-edit') && path === 'src/app.ts') ? 'story-revision' : undefined});
    }
    if (method === 'GET' && url.pathname === `${base}raw`) {
      if (id.endsWith('-raw-error') || (id.endsWith('-raw-recovery') && rawRequests++ === 0)) return fixtureJSON({error:'Preview unavailable'},503);
      const artifact = artifacts[url.searchParams.get('path') || ''];
      return artifact ? new Response(artifact.text,{headers:{'Content-Type':artifact.contentType || 'text/plain'}}) : fixtureJSON({error:'File not found'},404);
    }
    if (method === 'GET' && url.pathname === `${base}search`) {
      if (id.endsWith('-search-error')) return fixtureJSON({error:'Search unavailable'},503);
      const query = (url.searchParams.get('q') || '').toLowerCase();
      return fixtureJSON({results:Object.keys(artifacts).filter(path => path.toLowerCase().includes(query)).map(path => ({path,name:path.split('/').pop(),size:artifacts[path].text.length})),truncated:false});
    }
    if (method === 'GET' && url.pathname === `${base}changes`) {
      if (id.endsWith('-changes-error') || (id.endsWith('-changes-recovery') && changesRequests++ === 0)) return fixtureJSON({error:'Changes unavailable'},503);
      if (id.endsWith('-changes-no-repo')) return fixtureJSON({repos:[],changes:[],truncated:false});
      if (id.endsWith('-changes-empty')) return fixtureJSON({repos:[{root,name:'chiso',branch:'design-system'}],changes:[],truncated:false});
      const longPath = 'src/components/long-path-for-phone-review/changed-file-with-a-descriptive-name.ts';
      return fixtureJSON({repos:[{root,name:'chiso',branch:'design-system'}],changes:[{repo:root,path:id.endsWith('-changes-long-path') ? longPath : 'README.md',status:' M'},{repo:root,path:'src/app.ts',status:' M'}],truncated:false});
    }
    if (method === 'GET' && url.pathname === `${base}change`) {
      if (id.endsWith('-diff-error') || (id.endsWith('-diff-recovery') && diffRequests++ === 0)) return fixtureJSON({error:'Diff unavailable'},503);
      return fixtureJSON({repo:root,path:url.searchParams.get('path'),before:'# Chiso\n',after:'# Chiso component library\n',binary:id.endsWith('-diff-binary'),tooLarge:id.endsWith('-diff-large')});
    }
    if (method === 'GET' && url.pathname === `${base}pages`) {
      if (id.endsWith('-pages-error') || (id.endsWith('-pages-recovery') && pagesRequests++ === 0)) return fixtureJSON({error:'Pages unavailable'},503);
      return fixtureJSON({version:1,pages:emptyPages ? [] : [
      {id:'review-page',title:id.endsWith('-subpage') ? 'Document actions review' : 'Component review',blocks:[],content:[{type:'paragraph',content:'Review the shared controls and phone layout.'}]},
      ...(id.endsWith('-subpage') ? [{id:'child-page',parentId:'review-page',title:'Phone child review of document actions',blocks:[],content:[{type:'paragraph',content:'Check the page breadcrumb.'}]}] : []),
      ]});
    }
    if (method === 'PUT' && url.pathname === `${base}pages`) return fixtureJSON({version:2});
    if (method === 'GET' && url.pathname === `/api/sdk-chats/${id}/meetings`) return fixtureJSON([]);
    return fixtureJSON({error:`No utility fixture for ${method} ${url.pathname}`},501);
  };
}

// Browser filesystem mode keeps the project identity while returning absolute
// directory paths, including an accessible parent and a locally denied parent.
function filesystemFixture(id: string): ApiFixture {
  const fallback = utilityFixture(id);
  return request => {
    if (request.method === 'GET' && request.url.pathname.endsWith('/utility/files')) {
      const requested = request.url.searchParams.get('path') || '.';
      const path = requested === '.' ? root : requested;
      if (path === '/home/demo' && id.endsWith('-denied')) return new Response('You do not have permission to read this folder', {status:403});
      return fixtureJSON({root,path,truncated:false,entries:path === root ? [
        {name:'docs',dir:true,size:0,modified:1761120000},
        {name:'README.md',dir:false,size:1268,modified:1761120000},
      ] : path === '/home/demo' ? [
        {name:'chiso',dir:true,size:0,modified:1761120000},
        {name:'shared',dir:true,size:0,modified:1761120000},
        {name:'welcome.txt',dir:false,size:63,modified:1761120000},
      ] : []});
    }
    return fallback(request);
  };
}

async function clickFilesControl(canvasElement: HTMLElement, label: string) {
  const utility = canvasElement.querySelector<ChisoSDKUtility>('chiso-sdk-utility');
  utility?.showPanel('files');
  for (let frame = 0; frame < 120; frame++) {
    const control = utility?.querySelector<ChisoUIButton>(`chiso-ui-button[accessible-label="${label}"]`);
    const location = utility?.querySelector('chiso-ui-rail-row[data-path="/home/demo/chiso"]');
    if (control && location) { control.click(); await utility?.updateComplete; return; }
    await new Promise(requestAnimationFrame);
  }
  throw new Error(`Files control did not load: ${label}`);
}

interface UtilityArgs { sessionId:string; goalText:string; goalState:string; goalHumanPaused:boolean; goalLabel:string; goalControlPending:boolean; goalControlSupported?:boolean; goalEditSupported?:boolean; goalResetSupported?:boolean; goalFeedback?:string; goalResumeReceipt?:{source:string;status:string;detail?:string} }
const meta = {
  title:'Screens/Utility', tags:['autodocs'],
  parameters:{layout:'fullscreen',fullBleed:true,apiFixture:utilityFixture(sessionId('files'))},
  args:{sessionId:sessionId('files'),goalText:'',goalState:'',goalHumanPaused:false,goalLabel:'No goal set',goalControlPending:false},
  render:(args:UtilityArgs) => html`<div style="width:100%;height:100vh"><chiso-sdk-utility .sessionId=${args.sessionId} .projectPath=${root} .goalText=${args.goalText} .goalState=${args.goalState} .goalLabel=${args.goalLabel} .goalControlPending=${args.goalControlPending} .goalControlSupported=${args.goalControlSupported ?? true} .goalEditSupported=${args.goalEditSupported ?? true} .goalResetSupported=${args.goalResetSupported ?? true} .goalFeedback=${args.goalFeedback || ''} .goalHumanPaused=${args.goalHumanPaused} .goalResumeReceipt=${args.goalResumeReceipt} .touched=${['docs/design-system.md']}></chiso-sdk-utility></div>`,
} satisfies Meta<UtilityArgs>;
export default meta;
type Story = StoryObj<UtilityArgs>;

function target(canvasElement: HTMLElement): ChisoSDKUtility | null { return canvasElement.querySelector('chiso-sdk-utility'); }

export const Files: Story = {};
export const FilesDropTarget: Story = {
  play:async ({canvasElement}) => {
    const utility = target(canvasElement);
    utility?.showPanel('files');
    for (let frame = 0; frame < 60; frame++) {
      const panel = utility?.querySelector('.files-panel');
      if (panel) {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['Example upload'], 'notes.txt', {type:'text/plain'}));
        panel.dispatchEvent(new DragEvent('dragenter', {bubbles:true,cancelable:true,dataTransfer}));
        await utility?.updateComplete;
        return;
      }
      await new Promise(requestAnimationFrame);
    }
  },
};
export const PhoneFilesDropTarget: Story = {
  ...FilesDropTarget, globals:{viewport:{value:'phone390',isRotated:false}},
};

export const PhoneFileBrowse: Story = {
  args:{sessionId:sessionId('phone-browse')},parameters:{apiFixture:utilityFixture(sessionId('phone-browse'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:async ({canvasElement}) => { target(canvasElement)?.showPanel('files'); },
};
export const FolderActions: Story = {
  args:{sessionId:sessionId('folder-actions')},
  parameters:{apiFixture:utilityFixture(sessionId('folder-actions'))},
  play:async ({canvasElement}) => {
    const utility = target(canvasElement);
    utility?.showPanel('files');
    for (let frame = 0; frame < 60; frame++) {
      const folder = utility?.querySelector('chiso-ui-rail-row[data-path="docs"]');
      if (folder) {
        folder.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, clientX:50, clientY:140}));
        await utility?.updateComplete;
        return;
      }
      await new Promise(requestAnimationFrame);
    }
    throw new Error('Folder row did not load');
  },
};
export const PhoneFolderActions: Story = {
  ...FolderActions,
  args:{sessionId:sessionId('phone-folder-actions')},
  parameters:{apiFixture:utilityFixture(sessionId('phone-folder-actions'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
};
export const AccessibleParentFolder: Story = {
  args:{sessionId:sessionId('filesystem-parent')},
  parameters:{apiFixture:filesystemFixture(sessionId('filesystem-parent'))},
  play:async ({canvasElement}) => clickFilesControl(canvasElement, 'Up to parent folder'),
};
export const PhoneAccessibleParentFolder: Story = {
  ...AccessibleParentFolder,
  globals:{viewport:{value:'phone390',isRotated:false}},
};
export const ParentPermissionDenied: Story = {
  args:{sessionId:sessionId('filesystem-denied')},
  parameters:{apiFixture:filesystemFixture(sessionId('filesystem-denied'))},
  play:async ({canvasElement}) => clickFilesControl(canvasElement, 'Up to parent folder'),
};
export const NewFileDialog: Story = {
  args:{sessionId:sessionId('filesystem-new-file')},
  parameters:{apiFixture:filesystemFixture(sessionId('filesystem-new-file'))},
  play:async ({canvasElement}) => clickFilesControl(canvasElement, 'New file'),
};
export const NewFolderDialog: Story = {
  args:{sessionId:sessionId('filesystem-new-folder')},
  parameters:{apiFixture:filesystemFixture(sessionId('filesystem-new-folder'))},
  play:async ({canvasElement}) => clickFilesControl(canvasElement, 'New folder'),
};
export const PhoneNewFolderDialog: Story = {
  ...NewFolderDialog,
  globals:{viewport:{value:'phone390',isRotated:false}},
};
export const EditableText: Story = {
  args:{sessionId:sessionId('text-edit')},
  parameters:{apiFixture:utilityFixture(sessionId('text-edit'))},
  play:async ({canvasElement}) => { await target(canvasElement)?.showFile('src/app.ts'); },
};
export const Goal: Story = {
  args:{sessionId:sessionId('goal'),goalState:'active',goalLabel:'Goal active',goalText:'# Goal\n\nCatalog every shared control, then stop after browser review.\n\n- Check the chat and utility layouts.\n- Record any remaining gaps.'},
  parameters:{apiFixture:utilityFixture(sessionId('goal'))},
  play:async ({canvasElement}) => { target(canvasElement)?.showPanel('goal'); },
};
export const GoalPaused: Story = {
  ...Goal,
  args:{...Goal.args,sessionId:sessionId('goal-paused'),goalState:'paused',goalHumanPaused:true,goalLabel:'Goal paused'},
  parameters:{apiFixture:utilityFixture(sessionId('goal-paused'))},
};
export const NativeGoalUnavailable: Story = {
  ...Goal,
  args:{...Goal.args,goalText:'',goalState:'not-set',goalLabel:'No goal set',goalControlSupported:false,
    goalFeedback:'Pi has no native goal lifecycle in its installed SDK. Goal-backed execution is unsupported; ordinary chat remains available.'},
};
export const NativeGoalPausedReplacementUnavailable: Story = {
  ...GoalPaused,
  args:{...GoalPaused.args,goalEditSupported:false,
    goalFeedback:'This native runtime cannot replace an objective while paused. The current condition and pause are preserved; use a separate native assignment for a different objective.'},
};
export const NativeActiveGoalEditUnavailable: Story = {
  ...Goal,
  args:{...Goal.args,goalEditSupported:false,
    goalFeedback:'Pause the current native Unified task before editing its objective.'},
};
export const GoalResumedFromChat: Story = {
  ...Goal,
  args:{...Goal.args,goalResumeReceipt:{source:'main-chat',status:'acknowledged'}},
};
export const GoalResumedFromVoice: Story = {
  ...Goal,
  args:{...Goal.args,goalResumeReceipt:{source:'voice',status:'acknowledged'}},
};
export const GoalResumePending: Story = {
  ...Goal,
  args:{...Goal.args,goalState:'resuming',goalLabel:'Resuming goal…',goalControlPending:true,goalResumeReceipt:{source:'side-chat',status:'dispatching'}},
};
export const GoalResumeUncertain: Story = {
  ...GoalPaused,
  args:{...GoalPaused.args,goalLabel:'Goal delivery uncertain',goalResumeReceipt:{source:'main-chat',status:'uncertain',detail:'The runtime did not confirm admission. The accepted request will not be replayed.'}},
};
export const GoalResumeOtherBlockers: Story = {
  ...Goal,
  args:{...Goal.args,goalState:'blocked',goalLabel:'Goal blocked',goalResumeReceipt:{source:'side-chat',status:'blocked'}},
};
export const GoalAchieved: Story = {
  ...Goal,
  args:{...Goal.args,sessionId:sessionId('goal-achieved'),goalState:'achieved',goalLabel:'Goal achieved'},
  parameters:{apiFixture:utilityFixture(sessionId('goal-achieved'))},
};
export const NativeCompletedGoalWithoutReset: Story = {
  ...GoalAchieved,
  args:{...GoalAchieved.args,goalResetSupported:false,
    goalFeedback:'This native runtime resumes saved pauses. Set a new goal explicitly to restart.'},
};
export const FileTreeUnavailable: Story = {
  args:{sessionId:sessionId('tree-error')},parameters:{apiFixture:utilityFixture(sessionId('tree-error'))},
};
export const FileTreeRecovery: Story = {
  args:{sessionId:sessionId('tree-recovery')},parameters:{apiFixture:utilityFixture(sessionId('tree-recovery'))},
};
export const FilePreview: Story = {
  args:{sessionId:sessionId('preview')},parameters:{apiFixture:utilityFixture(sessionId('preview'))},
  play:async ({canvasElement}) => { await target(canvasElement)?.showFile('README.md'); },
};
export const MarkdownPreview: Story = {
  args:{sessionId:sessionId('markdown-preview')},
  parameters:{apiFixture:utilityFixture(sessionId('markdown-preview'))},
  play:FilePreview.play,
};

const widthReviewMarkdown = `# Android project guide

A file preview should stay readable when its viewer changes width. Wrapped paragraphs, tables and code blocks exercise different layout paths.

## Build and inspect

Keep this paragraph visible while moving the divider, focusing the viewer, or returning from the source editor. The document keeps its content and useful reading position as the available line width changes.

| Surface | Expected result |
| --- | --- |
| Narrow viewer | Paragraphs wrap and the table scrolls when needed |
| Wide viewer | The document stays centered and readable |

\`\`\`sh
echo "a long code line that can scroll independently without widening the entire file viewer or hiding the following paragraph"
\`\`\`

## Continue reading

The last paragraph remains visible after hiding and revealing the same file tab.
`;

function markdownWidthStory(name: string, width: number, source = widthReviewMarkdown): Story {
  const id = sessionId(`markdown-width-${name}`);
  return {
    args:{sessionId:id},
    parameters:{apiFixture:utilityFixture(id, false, source)},
    render:(args:UtilityArgs) => html`<div data-markdown-width-review style=${`width:${width}px;max-width:100vw`}>${meta.render(args)}</div>`,
    play:FilePreview.play,
  };
}

export const MarkdownNarrow: Story = {
  ...markdownWidthStory('narrow', 390),
  globals:{viewport:{value:'phone390',isRotated:false}},
};
export const MarkdownWidth880: Story = markdownWidthStory('880', 880);
export const MarkdownWidth767: Story = markdownWidthStory('767', 767);
export const MarkdownWidth768: Story = markdownWidthStory('768', 768);
export const MarkdownWidth769: Story = markdownWidthStory('769', 769);
export const MarkdownWide: Story = markdownWidthStory('wide', 1100);
export const MarkdownHiddenReveal: Story = {
  ...markdownWidthStory('hidden-reveal', 880),
  play:async context => {
    await FilePreview.play?.(context);
    const utility = target(context.canvasElement);
    if (!utility) throw new Error('Markdown utility did not mount');
    const wrapper = utility.closest<HTMLElement>('[data-markdown-width-review]');
    if (!wrapper) throw new Error('Markdown width wrapper did not mount');
    wrapper.style.width = '767px';
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    wrapper.style.width = '880px';
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    utility.style.display = 'none';
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    utility.style.display = '';
    await new Promise(requestAnimationFrame);
  },
};
export const MarkdownLongDocument: Story = markdownWidthStory('long', 880,
  Array.from({length:240}, (_, index) => `# Chapter ${index + 1}\n\n${widthReviewMarkdown}`).join('\n\n'));

export const MarkdownEdit: Story = {
  args:{sessionId:sessionId('markdown-edit')},
  parameters:{apiFixture:utilityFixture(sessionId('markdown-edit'))},
  play:async ({canvasElement}) => {
    const utility = target(canvasElement);
    await utility?.showFile('README.md');
    await utility?.updateComplete;
    utility?.querySelector<ChisoUIButton>('.markdown-actions chiso-ui-button')?.click();
    await utility?.updateComplete;
  },
};
export const MarkdownUnsavedPreview: Story = {
  args:{sessionId:sessionId('markdown-draft')},
  parameters:{apiFixture:utilityFixture(sessionId('markdown-draft'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:async context => {
    await MarkdownEdit.play?.(context);
    const utility = target(context.canvasElement);
    utility?.querySelector('chiso-monaco-source')?.dispatchEvent(new CustomEvent('source-change', {
      detail:'# Design review notes\n\n- Review the updated Files panel at phone width.',
    }));
    utility?.querySelector<ChisoUIButton>('.markdown-actions chiso-ui-button')?.click();
    await utility?.updateComplete;
  },
};
export const FileUnavailable: Story = {
  args:{sessionId:sessionId('file-error')},parameters:{apiFixture:utilityFixture(sessionId('file-error'))},
  play:async ({canvasElement}) => { await target(canvasElement)?.showFile('README.md'); },
};
export const FileRecovery: Story = {
  args:{sessionId:sessionId('file-recovery')},parameters:{apiFixture:utilityFixture(sessionId('file-recovery'))},
  play:FileUnavailable.play,
};
export const FileTooLarge: Story = {
  args:{sessionId:sessionId('file-large')},parameters:{apiFixture:utilityFixture(sessionId('file-large'))},
  play:async ({canvasElement}) => { await target(canvasElement)?.showFile('README.md'); },
};
export const PhoneFileUnavailable: Story = {
  args:{sessionId:sessionId('phone-file-error')},parameters:{apiFixture:utilityFixture(sessionId('phone-file-error'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:FileUnavailable.play,
};
export const HTMLPreviewUnavailable: Story = {
  args:{sessionId:sessionId('raw-error')},parameters:{apiFixture:utilityFixture(sessionId('raw-error'))},
  play:async ({canvasElement}) => { await target(canvasElement)?.showFile('preview.html'); },
};
export const HTMLPreviewRecovery: Story = {
  args:{sessionId:sessionId('raw-recovery')},parameters:{apiFixture:utilityFixture(sessionId('raw-recovery'))},
  play:HTMLPreviewUnavailable.play,
};
export const HTMLPreview: Story = {
  args:{sessionId:sessionId('html-preview')},parameters:{apiFixture:utilityFixture(sessionId('html-preview'))},
  play:async ({canvasElement}) => { await target(canvasElement)?.showFile('preview.html'); },
};
export const PhoneHTMLPreview: Story = {
  args:{sessionId:sessionId('phone-html-preview')},parameters:{apiFixture:utilityFixture(sessionId('phone-html-preview'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:HTMLPreview.play,
};
export const NestedFilePreview: Story = {
  args:{sessionId:sessionId('nested-preview')},parameters:{apiFixture:utilityFixture(sessionId('nested-preview'))},
  play:async ({canvasElement}) => { await target(canvasElement)?.showFile('docs/design-system.md'); },
};
export const PhoneNestedFilePreview: Story = {
  args:{sessionId:sessionId('phone-nested-preview')},parameters:{apiFixture:utilityFixture(sessionId('phone-nested-preview'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:NestedFilePreview.play,
};
export const HiddenFileBrowser: Story = {
  args:{sessionId:sessionId('hidden-browser')},parameters:{apiFixture:utilityFixture(sessionId('hidden-browser'))},
  play:async ({canvasElement}) => {
    const utility = target(canvasElement);
    await utility?.showFile('docs/design-system.md');
    utility?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Hide file browser"]')?.click();
  },
};
export const FileOpenActions: Story = {
  args:{sessionId:sessionId('file-actions')},parameters:{apiFixture:utilityFixture(sessionId('file-actions'))},
  play:async ({canvasElement}) => {
    const utility = target(canvasElement);
    await utility?.showFile('README.md');
    utility?.querySelector<ChisoUIButton>('.file-open-button')?.click();
  },
};
export const PhoneFileOpenActions: Story = {
  args:{sessionId:sessionId('phone-file-actions')},parameters:{apiFixture:utilityFixture(sessionId('phone-file-actions'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:async ({canvasElement}) => {
    const utility = target(canvasElement);
    await utility?.showFile('README.md');
    utility?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="File actions"]')?.click();
  },
};
export const QuickOpen: Story = {
  args:{sessionId:sessionId('quick-open')},parameters:{apiFixture:utilityFixture(sessionId('quick-open'))},
  play:async ({canvasElement}) => {
    const utility = target(canvasElement);
    utility?.showPanel('files');
    await utility?.updateComplete;
    utility?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Quick open file"]')?.click();
  },
};
export const PhoneQuickOpen: Story = {
  args:{sessionId:sessionId('phone-quick-open')},parameters:{apiFixture:utilityFixture(sessionId('phone-quick-open'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:async ({canvasElement}) => {
    const utility = target(canvasElement);
    utility?.showPanel('files');
    await utility?.updateComplete;
    utility?.querySelector<ChisoUIButton>('.mobile-files-footer chiso-ui-button[accessible-label="Quick open file"]')?.click();
  },
};
const typeQuickOpen = async (canvasElement: HTMLElement, query: string) => {
  const utility = target(canvasElement);
  utility?.showPanel('files');
  await utility?.updateComplete;
  utility?.querySelector<ChisoUIButton>(window.matchMedia('(max-width:767.98px)').matches
    ? '.mobile-files-footer chiso-ui-button[accessible-label="Quick open file"]'
    : 'chiso-ui-button[accessible-label="Quick open file"]')?.click();
  await utility?.updateComplete;
  const input = utility?.querySelector('chiso-ui-command-search')?.shadowRoot?.querySelector<HTMLInputElement>('input');
  if (input) { input.value = query; input.dispatchEvent(new InputEvent('input', { bubbles:true, composed:true })); }
};
export const QuickOpenResults: Story = {
  args:{sessionId:sessionId('quick-open-results')},parameters:{apiFixture:utilityFixture(sessionId('quick-open-results'))},
  play:async ({canvasElement}) => typeQuickOpen(canvasElement,'md'),
};
export const PhoneQuickOpenResults: Story = {
  args:{sessionId:sessionId('phone-quick-open-results')},parameters:{apiFixture:utilityFixture(sessionId('phone-quick-open-results'))},
  globals:{viewport:{value:'phone390',isRotated:false}}, play:QuickOpenResults.play,
};
export const QuickOpenNoResults: Story = {
  args:{sessionId:sessionId('quick-open-empty')},parameters:{apiFixture:utilityFixture(sessionId('quick-open-empty'))},
  play:async ({canvasElement}) => typeQuickOpen(canvasElement,'nothing-matches'),
};
export const QuickOpenError: Story = {
  args:{sessionId:sessionId('quick-open-search-error')},parameters:{apiFixture:utilityFixture(sessionId('quick-open-search-error'))},
  play:async ({canvasElement}) => typeQuickOpen(canvasElement,'readme'),
};
export const Changes: Story = {
  args:{sessionId:sessionId('changes')},parameters:{apiFixture:utilityFixture(sessionId('changes'))},
  play:async ({canvasElement}) => { target(canvasElement)?.showPanel('changes'); },
};
export const ChangesUnavailable: Story = {
  args:{sessionId:sessionId('changes-error')},parameters:{apiFixture:utilityFixture(sessionId('changes-error'))},
  play:Changes.play,
};
export const ChangesRecovery: Story = {
  args:{sessionId:sessionId('changes-recovery')},parameters:{apiFixture:utilityFixture(sessionId('changes-recovery'))},
  play:Changes.play,
};
export const PhoneChangesBrowse: Story = {
  args:{sessionId:sessionId('phone-changes-browse')},parameters:{apiFixture:utilityFixture(sessionId('phone-changes-browse'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:Changes.play,
};
export const PhoneChangesUnavailable: Story = {
  args:{sessionId:sessionId('changes-error')},parameters:{apiFixture:utilityFixture(sessionId('changes-error'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:Changes.play,
};
export const PhoneChangesRecovery: Story = {
  args:{sessionId:sessionId('changes-recovery')},parameters:{apiFixture:utilityFixture(sessionId('changes-recovery'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:Changes.play,
};
export const PhoneChangesEmpty: Story = {
  args:{sessionId:sessionId('changes-empty')},parameters:{apiFixture:utilityFixture(sessionId('changes-empty'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:Changes.play,
};
export const PhoneChangesNoRepository: Story = {
  args:{sessionId:sessionId('changes-no-repo')},parameters:{apiFixture:utilityFixture(sessionId('changes-no-repo'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:Changes.play,
};
const openFirstChange = async (canvasElement: HTMLElement) => {
  const utility = target(canvasElement);
  utility?.showPanel('changes');
  let row: HTMLElement | null = null;
  for (let attempt=0; attempt<40 && !row; attempt++) {
    row = utility?.querySelector<HTMLElement>('.changes-list chiso-ui-rail-row') || null;
    if (!row) await new Promise(resolve=>window.setTimeout(resolve,50));
  }
  row?.click();
};
export const DiffUnavailable: Story = {
  args:{sessionId:sessionId('diff-error')},parameters:{apiFixture:utilityFixture(sessionId('diff-error'))},
  play:async ({canvasElement}) => openFirstChange(canvasElement),
};
export const DiffRecovery: Story = {
  args:{sessionId:sessionId('diff-recovery')},parameters:{apiFixture:utilityFixture(sessionId('diff-recovery'))},
  play:DiffUnavailable.play,
};
export const PhoneChangesLongDiff: Story = {
  args:{sessionId:sessionId('changes-long-path')},parameters:{apiFixture:utilityFixture(sessionId('changes-long-path'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:DiffUnavailable.play,
};
export const PhoneDiffUnavailable: Story = {
  args:{sessionId:sessionId('diff-error')},parameters:{apiFixture:utilityFixture(sessionId('diff-error'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:DiffUnavailable.play,
};
export const PhoneDiffRecovery: Story = {
  args:{sessionId:sessionId('diff-recovery')},parameters:{apiFixture:utilityFixture(sessionId('diff-recovery'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:DiffUnavailable.play,
};
export const PhoneChangesLightDiff: Story = {
  args:{sessionId:sessionId('phone-light-diff')},parameters:{apiFixture:utilityFixture(sessionId('phone-light-diff'))},
  globals:{viewport:{value:'phone390',isRotated:false},appMode:'light'},play:DiffUnavailable.play,
};
export const PhoneChangesBinary: Story = {
  args:{sessionId:sessionId('diff-binary')},parameters:{apiFixture:utilityFixture(sessionId('diff-binary'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:DiffUnavailable.play,
};
export const PhoneChangesTooLarge: Story = {
  args:{sessionId:sessionId('diff-large')},parameters:{apiFixture:utilityFixture(sessionId('diff-large'))},
  globals:{viewport:{value:'phone390',isRotated:false}},play:DiffUnavailable.play,
};
export const NotesLibrary: Story = {
  args:{sessionId:sessionId('pages')},parameters:{apiFixture:utilityFixture(sessionId('pages'))},
  play:async ({canvasElement}) => { target(canvasElement)?.showPanel('pages'); },
};
export const NoteEditor: Story = {
  args:{sessionId:sessionId('note-editor')},parameters:{apiFixture:utilityFixture(sessionId('note-editor'))},
  play:async ({canvasElement}) => {
    target(canvasElement)?.showPanel('pages');
    let row: HTMLElement | null = null;
    for (let attempt=0; attempt<40 && !row; attempt++) {
      row = target(canvasElement)?.querySelector<HTMLElement>('chiso-ui-rail-row[label="Component review"]') || null;
      if (!row) await new Promise(resolve=>window.setTimeout(resolve,50));
    }
    row?.click();
  },
};
export const NotesUnavailable: Story = {
  args:{sessionId:sessionId('pages-error')},parameters:{apiFixture:utilityFixture(sessionId('pages-error'))},
  play:NotesLibrary.play,
};
export const NotesRecovery: Story = {
  args:{sessionId:sessionId('pages-recovery')},parameters:{apiFixture:utilityFixture(sessionId('pages-recovery'))},
  play:NotesLibrary.play,
};
export const EmptyNotes: Story = {
  args:{sessionId:sessionId('empty-pages')},parameters:{apiFixture:utilityFixture(sessionId('empty-pages'),true)},
  play:async ({canvasElement}) => { target(canvasElement)?.showPanel('pages'); },
};
export const NewTab: Story = {
  args:{sessionId:sessionId('new')},parameters:{apiFixture:utilityFixture(sessionId('new'))},
  play:async ({canvasElement}) => { target(canvasElement)?.querySelector('chiso-ui-tab-strip')?.shadowRoot?.querySelector<HTMLButtonElement>('button.add')?.click(); },
};
export const PhoneNewTab: Story = {
  args:{sessionId:sessionId('phone-new')},parameters:{apiFixture:utilityFixture(sessionId('phone-new'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:NewTab.play,
};
export const PhoneFiles: Story = {
  args:{sessionId:sessionId('phone')},parameters:{apiFixture:utilityFixture(sessionId('phone'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:async ({canvasElement}) => { await target(canvasElement)?.showFile('README.md'); },
};
export const PhoneChanges: Story = {
  args:{sessionId:sessionId('phone-changes')},parameters:{apiFixture:utilityFixture(sessionId('phone-changes'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:async ({canvasElement}) => { target(canvasElement)?.showPanel('changes'); },
};
export const PhoneNotes: Story = {
  args:{sessionId:sessionId('phone-pages')},parameters:{apiFixture:utilityFixture(sessionId('phone-pages'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:async ({canvasElement}) => { target(canvasElement)?.showPanel('pages'); },
};
export const PhoneSubpage: Story = {
  args:{sessionId:sessionId('phone-subpage')},parameters:{apiFixture:utilityFixture(sessionId('phone-subpage'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:async ({canvasElement}) => {
    target(canvasElement)?.showPanel('pages');
    let row: HTMLElement | null = null;
    for (let attempt=0; attempt<40 && !row; attempt++) {
      row = target(canvasElement)?.querySelector<HTMLElement>('chiso-ui-rail-row[label="Phone child review of document actions"]') || null;
      if (!row) await new Promise(resolve=>window.setTimeout(resolve,50));
    }
    row?.click();
  },
};
export const PhonePageDeleteConfirmation: Story = {
  args:{sessionId:sessionId('phone-page-delete')},parameters:{apiFixture:utilityFixture(sessionId('phone-page-delete'))},
  globals:{viewport:{value:'phone390',isRotated:false}},
  play:async ({canvasElement}) => {
    target(canvasElement)?.showPanel('pages');
    let button: ChisoUIButton | null = null;
    for (let attempt=0; attempt<40 && !button; attempt++) {
      button = target(canvasElement)?.querySelector<ChisoUIButton>('chiso-ui-button[accessible-label="Delete note Component review"]') || null;
      if (!button) await new Promise(resolve=>window.setTimeout(resolve,50));
    }
    button?.click();
  },
};
export const LightFilePreview: Story = {
  args:{sessionId:sessionId('light')},parameters:{apiFixture:utilityFixture(sessionId('light'))},
  globals:{palette:'github-light'},
  play:async ({canvasElement}) => { await target(canvasElement)?.showFile('README.md'); },
};

type MeetingScene = Parameters<ChisoMeetings['showSample']>[0];
function meetingStory(name:string,scene:MeetingScene,phone=false):Story {
  const id=sessionId(`meeting-${name}`);
  return {
    args:{sessionId:id},parameters:{apiFixture:utilityFixture(id)},
    ...(phone ? {globals:{viewport:{value:'phone390',isRotated:false}}} : {}),
    play:async ({canvasElement}) => {
      const utility=target(canvasElement);
      utility?.showPanel('meetings');
      await utility?.updateComplete;
      utility?.querySelector<ChisoMeetings>('chiso-meetings')?.showSample(scene);
    },
  };
}

/** Production utility and meeting components, with sample data marked in the rail. */
export const MeetingLibrary:Story=meetingStory('library','library');
export const MeetingReview:Story=meetingStory('review','review');
export const MeetingRecorder:Story=meetingStory('recorder','recorder');
export const MeetingCallPreflight:Story=meetingStory('preflight','preflight');
export const MeetingHostingRequired:Story=meetingStory('hosting-required','hosting-required');
export const MeetingWaiting:Story=meetingStory('waiting','waiting');
export const MeetingVideoCall:Story=meetingStory('video-call','call');
export const MeetingDirectRoute:Story=meetingStory('direct-route','call');
export const MeetingRelayRoute:Story=meetingStory('relay-route','relay');
export const MeetingConnectionStalled:Story=meetingStory('connection-stalled','stalled');
export const MeetingConnectionFailed:Story=meetingStory('connection-failed','failed');
export const MeetingScreenShare:Story=meetingStory('screen-share','share');
export const MeetingRecording:Story=meetingStory('recording','recording');
export const MeetingRecordingScreenShare:Story=meetingStory('recording-share','recording-share');
export const PhoneMeetingLibrary:Story=meetingStory('phone-library','library',true);
export const PhoneMeetingHostingRequired:Story=meetingStory('phone-hosting-required','hosting-required',true);
export const PhoneMeetingReview:Story=meetingStory('phone-review','review',true);
export const PhoneMeetingCall:Story=meetingStory('phone-call','call',true);
export const PhoneMeetingConnectionFailed:Story=meetingStory('phone-connection-failed','failed',true);
export const PhoneMeetingScreenShare:Story=meetingStory('phone-share','share',true);

export const GoalEditing: Story = {
  ...Goal,
  play:async ({canvasElement}) => { const view=target(canvasElement); view?.showPanel('goal'); await view?.updateComplete; view?.querySelector<ChisoUIButton>('.goal-edit-button')?.click(); },
};
export const GoalPausedEditing: Story = {
  ...GoalPaused,
  play:async ({canvasElement}) => { const view=target(canvasElement); view?.showPanel('goal'); await view?.updateComplete; view?.querySelector<ChisoUIButton>('.goal-edit-button')?.click(); },
};
