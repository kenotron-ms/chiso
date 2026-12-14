/// <reference types="vite/client" />

/** Git SHA injected at build time by vite.config.ts `define`. */
declare const __GIT_SHA__: string;

declare module 'virtual:muxterm-monaco' {
  const directory: string;
  export default directory;
}

declare module 'virtual:muxterm-notes' {
  export { createElement, useState } from 'react';
  export { createRoot } from 'react-dom/client';
  export { getDefaultReactSlashMenuItems, SuggestionMenuController, useCreateBlockNote, createReactBlockSpec } from '@blocknote/react';
  export { BlockNoteView } from '@blocknote/mantine';
  export { filterSuggestionItems } from '@blocknote/core/extensions';
  export { BlockNoteSchema } from '@blocknote/core';
}
