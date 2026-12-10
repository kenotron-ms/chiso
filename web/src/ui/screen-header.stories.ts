import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { CalendarClock, Folder, PanelLeft, Target } from 'lucide';
import { icon } from '../lib/icons.js';
import './screen-header.js';
import './button.js';
import './page-intro.js';

interface HeaderArgs { section: string; heading: string }
const meta = {
  title:'Patterns/Screen header',
  tags:['autodocs'],
  args:{section:'Tools',heading:'Skills'},
  render:(args:HeaderArgs) => html`<div style="margin:-32px"><chiso-ui-screen-header context="screen" .section=${args.section} .heading=${args.heading}></chiso-ui-screen-header><chiso-ui-page-intro .heading=${args.heading} description="Find and install shared skills for your chats."></chiso-ui-page-intro></div>`,
} satisfies Meta<HeaderArgs>;

export default meta;
type Story = StoryObj<HeaderArgs>;
export const Standard: Story = {};
export const WithWorkspace: Story = { render:() => html`<div style="margin:-32px"><chiso-ui-screen-header context="screen" section="Atlas" heading="New chat" label="New chat" with-section-icon><span slot="section-icon">${icon(Folder,{size:14})}</span></chiso-ui-screen-header><div style="padding:var(--ui-space-8);font-size:var(--ui-text-2xl)">What would you like to do?</div></div>` };
export const LongLabels: Story = { args:{section:'A workspace with a long descriptive name',heading:'A scheduled task with a long descriptive name'}, render:(args:HeaderArgs) => html`<div style="width:min(360px,100%);margin:-32px 0"><chiso-ui-screen-header context="screen" .section=${args.section} .heading=${args.heading}></chiso-ui-screen-header><chiso-ui-page-intro heading="Scheduled jobs" description="Repeatable work in persistent conversations"></chiso-ui-page-intro></div>` };
export const Light: Story = { globals:{palette:'github-light'} };
export const PhoneHidesDuplicateStrip: Story = { globals:{viewport:{value:'phone390',isRotated:false}} };
export const ActionToolbar: Story = { render:() => html`<div style="margin:-32px"><chiso-ui-screen-header context="screen" section="Component library" heading="Design review" label="Design review" with-section-icon with-actions show-on-phone><span slot="section-icon">${icon(Folder,{size:14})}</span><h1 slot="heading" style="margin:0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:600 var(--ui-text-xl) var(--ui-font-sans)">Design review</h1><div slot="actions" style="display:flex;align-items:center;gap:var(--ui-space-4)"><chiso-ui-button icon-only variant="quiet" size="small" accessible-label="Open goal">${icon(Target,{size:16})}</chiso-ui-button></div><chiso-shell-actions slot="shell-actions" context="screen" utility></chiso-shell-actions></chiso-ui-screen-header></div>` };
export const PhoneActionToolbar: Story = { globals:{viewport:{value:'phone390',isRotated:false}},render:ActionToolbar.render };
export const LightActionToolbar: Story = { globals:{palette:'github-light'},render:ActionToolbar.render };
export const LongActionToolbar: Story = { render:() => html`<div style="width:min(520px,100%);margin:-32px 0"><chiso-ui-screen-header context="screen" section="A workspace with a long descriptive name" heading="A conversation with a long descriptive title" with-actions><div slot="actions" style="display:flex;align-items:center;gap:var(--ui-space-4)"><chiso-ui-button icon-only variant="quiet" size="small" accessible-label="Open goal">${icon(Target,{size:16})}</chiso-ui-button></div><chiso-shell-actions slot="shell-actions" context="screen" utility></chiso-shell-actions></chiso-ui-screen-header></div>` };

/** The shell owns the trigger; the shared header starts immediately after it. */
export const TitleOnly: Story = { render:() => html`<div style="position:relative;margin:-32px;--ui-screen-header-padding-left:64px"><chiso-ui-button style="position:absolute;left:12px;top:6px" icon-only variant="quiet" accessible-label="Hide sidebar">${icon(PanelLeft,{size:17})}</chiso-ui-button><chiso-ui-screen-header context="screen" heading="Jobs" with-title-icon><span slot="title-icon">${icon(CalendarClock,{size:18})}</span></chiso-ui-screen-header></div>` };
export const LightTitleOnly: Story = { ...TitleOnly, globals:{palette:'github-light'} };
export const TitleWithoutBreadcrumb: Story = { args:{section:'',heading:'Memory'} };

/** Content and modal headers do not opt into global screen controls. */
export const ModalHeader: Story = { render:() => html`<chiso-ui-screen-header context="modal" heading="Settings" show-on-phone></chiso-ui-screen-header>` };
export const PaneAwareActions: Story = { render:() => html`<div style="display:flex;margin:-32px;min-height:240px"><div style="flex:1;min-width:0"><chiso-ui-screen-header context="screen" section="Atlas" heading="Design review" show-on-phone><chiso-shell-actions slot="shell-actions" context="screen" library utility .utilityOpen=${true}></chiso-shell-actions></chiso-ui-screen-header></div><aside style="width:35%;border-left:1px solid var(--ui-border);background:var(--ui-surface-raised)"><chiso-ui-screen-header context="modal" heading="Utility" show-on-phone with-actions><chiso-ui-button slot="actions" icon-only variant="quiet" accessible-label="Close utility pane">×</chiso-ui-button></chiso-ui-screen-header></aside></div>` };
export const PhoneModalHeader: Story = { ...ModalHeader, globals:{viewport:{value:'phone390',isRotated:false}} };
