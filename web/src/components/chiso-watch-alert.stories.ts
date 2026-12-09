import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import './chiso-watch-alert.js';
const alert={id:'watch:fixture:abc123',watchId:'fixture',sourceUrl:'https://github.com/example/project/pull/42',condition:'required_checks_success',observation:{head:'abc123def4567890',at:'2026-12-08T12:00:00Z',summary:'3 required checks: green'}};
export default {title:'Chat/PR watch alert',parameters:{layout:'padded'},render:()=>html`<chiso-watch-alert .alert=${alert}></chiso-watch-alert>`} satisfies Meta;
export const Delivered:StoryObj={};
export const Phone:StoryObj={globals:{viewport:{value:'phone390',isRotated:false}}};
