// Keep the React editor ecosystem in one module so the app and visualization
// blocks use the same React instance, without Rollup traversing its internals.
export { createElement, useState } from 'react';
export { createRoot } from 'react-dom/client';
export { getDefaultReactSlashMenuItems, SuggestionMenuController, useCreateBlockNote, createReactBlockSpec } from '@blocknote/react';
export { BlockNoteView } from '@blocknote/mantine';
export { filterSuggestionItems } from '@blocknote/core/extensions';
export { BlockNoteSchema } from '@blocknote/core';
