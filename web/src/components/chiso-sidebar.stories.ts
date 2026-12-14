import { inertWhen } from '../lib/inert-background.js';
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { LitElement, css, html } from 'lit';
import { navigationPaneMotion } from '../ui/utility-pane-motion.js';
import '../ui/pane-divider.js';
import '../ui/button.js';
import { fixtureJSON } from '../stories/api-fixture.js';
import './chiso-sidebar.js';

type Destination = 'newChatActive' | 'terminalActive' | 'jobsActive' | 'connectionsActive' | 'skillsActive';

const chats = [
  { id:'sidebar-claude', title:'Refine the mobile sidebar', harness:'claude', state:'working', projectPath:'/home/demo/chiso', createdAt:'2026-11-02T05:00:00Z', pinned:true, workspaceId:'sidebar-project' },
  { id:'sidebar-codex', title:'Normalize harness icon sizing', harness:'codex', state:'idle', projectPath:'/home/demo/chiso', createdAt:'2026-11-02T04:00:00Z', workspaceId:'sidebar-project' },
  { id:'sidebar-copilot', title:'Check navigation spacing', harness:'copilot', state:'working', projectPath:'/home/demo/chiso', createdAt:'2026-11-02T03:00:00Z', workspaceId:'sidebar-project' },
  { id:'sidebar-pi', title:'Keep session labels on one line', harness:'pi', state:'idle', projectPath:'/home/demo/chiso', createdAt:'2026-11-02T02:00:00Z', workspaceId:'sidebar-project' },
  { id:'sidebar-opencode', title:'Review scroll behavior', harness:'opencode', state:'idle', projectPath:'/home/demo/chiso', createdAt:'2026-11-02T01:00:00Z', workspaceId:'sidebar-project' },
  { id:'sidebar-deepseek', title:'Verify footer actions', harness:'deepseek', state:'idle', projectPath:'/home/demo/chiso', createdAt:'2026-11-02T00:00:00Z', workspaceId:'sidebar-project' },
];

function view(destination: Destination = 'newChatActive', drawer = false, appTheme = 'neutral', backdrop = 'contours', width = '348px') {
  const sidebar = html`<chiso-sidebar
    style="width:100%;height:100%"
    .newChatActive=${destination === 'newChatActive'}
    .terminalActive=${destination === 'terminalActive'}
    .jobsActive=${destination === 'jobsActive'}
    .connectionsActive=${destination === 'connectionsActive'}
    .skillsActive=${destination === 'skillsActive'}
    .selectedSDKChat=${'sidebar-claude'}
    .drawer=${drawer}
    .appTheme=${appTheme}
    .backdrop=${backdrop}
  ></chiso-sidebar>`;
  return html`<div style="box-sizing:border-box;display:flex;flex-direction:column;align-items:stretch;height:100dvh;width:${drawer ? '100vw' : width};max-width:100vw;overflow:hidden;background:var(--ui-surface-nav);border-right:1px solid var(--ui-border);border-radius:0">
    ${drawer ? html`<header style="box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;flex:none;min-height:60px;padding:env(safe-area-inset-top,0px) 24px 0;background:var(--ui-surface-nav);border-bottom:1px solid var(--ui-border);font-size:32px;font-weight:600"><span>chiso</span><button aria-label="Close navigation" style="border:0;background:transparent;color:inherit;font-size:20px">×</button></header>` : ''}
    <div style="flex:1;min-height:0">${sidebar}</div>
  </div>`;
}

function apiFixture(version = '0.60.21') {
  return ({url}:{url:URL}) => {
    if (url.pathname.endsWith('/api/sdk-chats')) return fixtureJSON(chats);
    if (url.pathname.endsWith('/api/sdk-projects')) return fixtureJSON([{id:'sidebar-project',name:'Chiso',path:'/home/demo/chiso',pinned:true,sourceFolders:[]}]);
    if (url.pathname.endsWith('/api/remotes')) return fixtureJSON({connected:[],discovered:[]});
    if (url.pathname.endsWith('/api/update/status')) {
      if (version === 'loading') return new Promise<Response>(() => {});
      if (version === 'unavailable') return fixtureJSON({error:'Unavailable'},503);
      return fixtureJSON({devBuild:false,currentVersion:version});
    }
    return fixtureJSON({});
  };
}
const meta = {
  title:'Composites/Sidebar', tags:['autodocs'],
  parameters:{ fullBleed:true, layout:'fullscreen', apiFixture:apiFixture() },
  render:(_args, context) => view('newChatActive',false,String(context.globals['appTheme'] || 'neutral'),String(context.globals['chatBackdrop'] || 'contours')),
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const NewChatSelected: Story = {};
export const TerminalSelected: Story = { render:() => view('terminalActive') };
export const ScheduledJobsSelected: Story = { render:() => view('jobsActive') };
export const ConnectionsSelected: Story = { render:() => view('connectionsActive') };
export const SkillsSelected: Story = { render:() => view('skillsActive') };
export const PhoneDrawer: Story = {
  globals:{ viewport:{value:'phone390',isRotated:false} }, render:() => view('newChatActive',true),
};
export const LightPalette: Story = { globals:{palette:'github-light',appMode:'light'} };
export const DarkPalette: Story = { globals:{appMode:'dark'} };
export const VersionLoading: Story = { parameters:{apiFixture:apiFixture('loading')} };
export const VersionUnavailable: Story = { parameters:{apiFixture:apiFixture('unavailable')} };
export const LongVersionNarrow: Story = { parameters:{apiFixture:apiFixture('v0.60.21-preview.123456789+abcdef')}, render:() => view('newChatActive',false,'neutral','none','160px') };
export const NativeVersion: Story = {
  beforeEach:() => {
    window.muxtermDesktopVersion = '0.60.20';
    return () => { delete window.muxtermDesktopVersion; };
  },
};
export const PhoneDrawerLight: Story = { ...PhoneDrawer, globals:{viewport:{value:'phone390',isRotated:false},appMode:'light'} };


/** Interactive shell fixture shares the production motion styles and keeps the
 * same sidebar and editor nodes through reversal. Use OS reduced motion too. */
class SidebarMotionStory extends LitElement {
  static properties = { closed: { type: Boolean }, narrowSidebar: { type: Boolean } };
  closed = false;
  narrowSidebar = false;
  static styles = [navigationPaneMotion, css`
    :host { display:block; height:100dvh; color:var(--ui-text); }
    .shell { display:flex; height:100%; overflow:hidden; --navigation-motion-width:348px; }
    .shell.narrow { --navigation-motion-width:240px; }
    chiso-sidebar { width:var(--navigation-motion-width); }
    main { flex:1; min-width:0; background:var(--ui-surface-base); }
    header { display:flex; flex-wrap:wrap; align-items:center; gap:12px; min-height:var(--ui-nav-height); padding:0 12px; }
    article { padding:24px; }
    textarea { box-sizing:border-box; width:100%; min-height:120px; padding:16px; background:var(--ui-surface-raised); color:inherit; border:1px solid var(--ui-border); border-radius:12px; font:inherit; }
  `];
  override render() {
    return html`<div class="shell ${this.narrowSidebar ? 'narrow' : ''}">
      <chiso-sidebar class="navigation-motion" ?data-open=${!this.closed} ${inertWhen(this.closed)} aria-hidden=${this.closed} .selectedSDKChat=${'sidebar-claude'}></chiso-sidebar>
      <chiso-ui-pane-divider fixed></chiso-ui-pane-divider>
      <main><header>
        <chiso-ui-button @click=${() => { this.closed = !this.closed; }}>${this.closed ? 'Show sidebar' : 'Hide sidebar'}</chiso-ui-button>
        <chiso-ui-button @click=${async () => { for (let i=0;i<3;i++) { this.closed=!this.closed; await new Promise(resolve=>setTimeout(resolve,40)); } }}>Rapid reversal</chiso-ui-button>
        <chiso-ui-button @click=${() => { this.narrowSidebar = !this.narrowSidebar; }}>Change width</chiso-ui-button>
      </header><article><h2>Navigation motion</h2><p>Toggle the sidebar, reverse it mid-slide, resize the viewport, or enable reduced motion. Project disclosure, sidebar scroll and this draft stay mounted.</p><textarea aria-label="Draft">Keep this draft while toggling navigation.</textarea></article></main>
    </div>`;
  }
}
customElements.define('sidebar-motion-story', SidebarMotionStory);
export const DesktopMotion: Story = { render:() => html`<sidebar-motion-story></sidebar-motion-story>` };
export const RestoredClosed: Story = { render:() => html`<sidebar-motion-story .closed=${true}></sidebar-motion-story>` };
