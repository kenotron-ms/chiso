import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import './question-form.js';

const questions = [{ id:'shape', header:'Button shape', question:'Should the button be square or round?', isOther:true, isSecret:false,
  options:[{label:'Square',description:'Use a square button.'},{label:'Round',description:'Use a round button.'}] }];
const meta = { title:'Components/Question form', tags:['autodocs'], render:() => html`<div style="width:min(100%,760px)"><mux-ui-question-form agentLabel="Codex" .questions=${questions}></mux-ui-question-form></div>` } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Choices:Story = {};
export const Phone:Story = { globals:{viewport:{value:'phone390',isRotated:false}} };
export const Answered:Story = { render:() => html`<mux-ui-question-form agentLabel="Codex" .questions=${questions} answered></mux-ui-question-form>` };
export const Secret:Story = { render:() => html`<mux-ui-question-form agentLabel="Codex" .questions=${[{id:'key',header:'Private key',question:'Enter the key',isOther:false,isSecret:true,options:null}]}></mux-ui-question-form>` };

// Disposable sign-in instructions: no real account or device credentials.
const signIn = [{id:'signin',header:'GitHub sign-in',isOther:true,isSecret:false,
  question:'Open https://github.com/login/device and enter **DEMO-CODE** for **Example account**.\n\nUse `gh auth status` after signing in. This disposable code expires in **15 minutes**.\n\n1. Check the account name.\n2. Return here and choose **Signed in**.\n\nKeep this question open while you finish signing in on another device.',
  options:[{label:'Signed in',description:'Continue with **Example account**. See [device help](https://docs.github.com/authentication).'}, {label:'Cancel',description:'Leave sign-in for later.'}]}];
export const Markdown:Story = {render:() => html`<div style="width:min(100%,760px)"><mux-ui-question-form agentLabel="Codex" .questions=${signIn}></mux-ui-question-form></div>`};
export const MarkdownAnswered:Story = {render:() => html`<div style="width:min(100%,760px)"><mux-ui-question-form agentLabel="Codex" .questions=${signIn} answered></mux-ui-question-form></div>`};
export const MarkdownPermission:Story = {render:() => html`<div style="width:min(100%,760px)"><mux-ui-question-form agentLabel="Amplifier" .questions=${signIn} permission></mux-ui-question-form></div>`};
export const MarkdownUnsafe:Story = {render:() => html`<mux-ui-question-form .questions=${[{id:'unsafe',header:'Untrusted instructions',question:'**Readable text** [script](javascript:alert%281%29) [data](data:text/html,unsafe) [relative](/api/sdk-chats)\n\n<img src=x onerror="alert(1)">\n\n<script>alert(1)</script>',isOther:false,isSecret:false,options:null}]}></mux-ui-question-form>`};
