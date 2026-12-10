# Approved Project memory design

The human approved this prototype and requested implementing it in Work #221 and PR #812 before merging. These files preserve that approved reference. The requested delivery ends with a merged PR. Release publication is excluded.

The [interactive source](prototype.html) is a self-contained HTML fragment used by the conversation preview. Its SHA-256 is `011a7bfa99dd265a789d1f167fda9ebea1c4f7c9e72659821582bae9b90fab73`.

![Project memory pane](pane.png)

The header pairs Project memory with the project-wide Meditate switch. Each connected KB has a table row with its source icon and an independently chosen icon-and-text lens dropdown. Use the app's existing named Lucide catalog assets and shared UI components.

![Add knowledge base source menu](add-menu.png)

The whole Add knowledge base button opens Local directory, URL, and GitHub repository choices. A selection opens a source-specific configuration modal. Use the same modal for creating a connection and editing an existing connection.

![Edit an existing GitHub connection](edit-github.png)

Existing connections have editable locations, names, and lenses. GitHub also supports changing the ref and folder. Save changes commits the edits. Cancel and Escape preserve the saved connection.

![Confirm disconnection](confirm-disconnect.png)

Disconnect… identifies the KB and its saved location, then focuses Keep connected. Only the separate affirmative Disconnect detaches it from the project. Source files remain in place. Undo and purge are outside this design.

![Mobile edit modal](phone-edit.png)

Preserve keyboard navigation, focus restoration, narrow layouts, and working dialogs when the on-screen keyboard reduces space. Connect the source forms and controls to real persisted KB state and retrieval. The prototype's example rows illustrate interactions. Its browser-only state does not implement source loading.

Preset lenses are Handbook, Reference, Code map, Decisions, Runbooks, Lessons learned, Research, and Customer insights. Preserve compatible custom lens definitions. New project chats participate automatically. Bounded learning and Meditate turns use the app's saved default harness, provider, model and effort with the fewest supported tools.
