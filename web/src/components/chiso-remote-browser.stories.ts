import type {Meta,StoryObj} from '@storybook/web-components-vite';
import {html} from 'lit';
import './chiso-remote-browser.js';

const meta:Meta={title:'Product/Remote browser',parameters:{layout:'fullscreen'},render:()=>html`<div style="height:100vh"><chiso-remote-browser></chiso-remote-browser></div>`};
export default meta;
type Story=StoryObj;
/** Live pixels and ownership use the authenticated browser service. */
export const Connecting:Story={};
