# Chiso user stories

These stories describe what a person can accomplish in Chiso and what success looks like on screen. They come from the landing-page and guide review conversation, shipped git history, and the current UI code. The conversation established the audience: people who already use AI and are new to coordinating several agents. It also supplied the examples of creating a field guide, breaking down a bird-walk kit, and researching a purchase in the Mac browser.

## First success

| As a user, I want to… | I know it worked when… | Guide | Product evidence |
| --- | --- | --- | --- |
| Install Chiso and connect an agent I already use so I can start in a familiar tool | New Chat shows my connected agent and accepts a request | [Setup](user/installation.md) | #616, #618; `web/src/components/chiso-new-chat.ts`, `settings-surface.ts` |
| Start a chat in a project folder so my conversation and its output stay together | The composer shows the intended folder, and the conversation appears under it | [First chat](user/first-chat.md) | #669; `chiso-new-chat.ts`, `chiso-chat-list.ts` |
| Ask for a file and read it next to the conversation so I can check and revise the result | Files opens the saved Markdown beside the chat | [Create and open a file](user/create-a-file.html) | Verified first-file walkthrough from this conversation; `chiso-sdk-utility.ts` |

## Direct the agents

| As a user, I want to… | I know it worked when… | Guide | Product evidence |
| --- | --- | --- | --- |
| Choose an agent and model for the task, steer its response, or ask a separate question | The composer shows the chosen agent or model. A side chat keeps the main conversation available | [Work in chats](user/chats.md) | #638, #645, #665, #671; `chiso-new-chat.ts`, `chiso-sdk-chat.ts`, `chiso-sdk-utility.ts` |
| Give one chat a clear stopping point so it can work toward an outcome | Goal shows the condition and progress, and I can pause or continue it where supported | [Set a goal](user/goals.md) | #653; `docs/guides/goal-ledger.md` |
| Review a task before handing it off, then inspect the result | The draft can be approved. Work shows its owner, progress, comments, and outcome | [Delegate and review work](user/work.md) | #651, #658, #661, #662; `chiso-chat-coordination.ts` |
| Give the agent an epic so independent parts can run together and dependent parts wait | Work shows linked tasks and the final item’s prerequisites. I can see what is waiting or blocked | [Break down a project](user/linked-work.md) | #646, #660, #670; `internal/server/sdk_work_graph.go`, `chiso-chat-coordination.ts` |
| Bring a GitHub issue into a project so I can follow it in Work | A Work row links back to the issue, with a result link when one is published | [GitHub issues](user/linked-work.md#bring-in-github-issues) | #663; `chiso-chat-coordination.ts` |

## Use tools alongside chat

| As a user, I want to… | I know it worked when… | Guide | Product evidence |
| --- | --- | --- | --- |
| Ask an agent to exercise a browser flow so I can see what actually happened | The Mac browser pane shows the interaction and the chat reports the observed result | [Browser automation on Mac](user/browser.md) | `63a95bc2`; `desktop/browser_control.go`; form and shopping captures from this conversation |
| Repeat a routine on a schedule or when Work changes | Jobs shows standing instructions, an enabled trigger, and run history | [Schedule jobs](user/jobs.md) | #627; `web/src/components/chiso-scheduled-jobs.ts` |
| Keep a terminal available while working in chats | I can return to the same shell after reconnecting, provided the host and session remain running | [Use the terminal](user/terminal.md) | `internal/sessiond/`; `chiso-sidebar.ts` |
| Take notes or revisit a recorded conversation where the feature is available | Notes and Meetings show the relevant material in the chat’s tools | [Chat tools](user/chats.md#use-the-tools-beside-chat) | #468, #553; `chiso-sdk-utility.ts`, `chiso-meetings.ts` |

## Make the workspace yours

| As a user, I want to… | I know it worked when… | Guide | Product evidence |
| --- | --- | --- | --- |
| Adjust the workspace for my eyes and make chats feel familiar | Appearance shows my palette, backdrop, and typography choices in the workspace | [Change appearance](user/appearance.md) | #518, #596, #650; `settings-surface.ts`, `web/src/lib/app-appearance.ts` |
| Check work away from my desk or open a project on an SSH machine | I can reopen the same chat from a reachable address, or select the remote project before sending | [Other devices and hosts](user/remote-projects.md) | `d0317d4c`, `0fb884b1`; `docs/guides/remote-projects-and-chats.md` |

Start the published guide with a concrete result. Introduce Work only once the reader has seen the difference between a chat reply and a saved artifact. Treat supported agents, connected accounts, permissions, and host availability as prerequisites where they affect the task. Describe scheduler states honestly, including blocked starts.
