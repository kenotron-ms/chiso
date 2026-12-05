import { html, nothing } from 'lit';
import { Paperclip } from 'lucide';
import { icon } from '../lib/icons.js';
import '../ui/choice-item.js';
import '../ui/choice-list.js';
import '../ui/choice-picker.js';
import '../ui/choice-section.js';

/** The same attachment choices in new chats and existing conversations. */
export function chatComposerAttachment(onChooseFiles: () => void, onPasteImage?: () => void) {
  const choose = (event: Event) => {
    (event.currentTarget as HTMLElement).closest('chiso-ui-choice-picker')?.close();
    onChooseFiles();
  };
  const paste = (event: Event) => {
    (event.currentTarget as HTMLElement).closest('chiso-ui-choice-picker')?.close();
    onPasteImage?.();
  };
  return html`<chiso-ui-choice-picker class="attach-picker" icon-only label="Add attachment" placement="above" appearance="plain" panel-align="left"><span slot="summary-icon">${icon(Paperclip,{size:16})}</span><chiso-ui-choice-section heading="Add to message"><chiso-ui-choice-list><chiso-ui-choice-item label=${onPasteImage ? 'Choose files or images' : 'Choose files'} @click=${choose}></chiso-ui-choice-item>${onPasteImage ? html`<chiso-ui-choice-item label="Paste image from clipboard" @click=${paste}></chiso-ui-choice-item>` : nothing}</chiso-ui-choice-list></chiso-ui-choice-section></chiso-ui-choice-picker>`;
}
