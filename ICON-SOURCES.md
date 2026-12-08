# Official icon provenance

Verified/downloaded 2026-12-08 UTC. These exact source assets replace every generated logo approximation in the selected mockups and self-contained preview. Native tile backgrounds communicate installation state around the unmodified assets; absent/installing views apply grayscale to the tile. The preview embeds the same bytes. The names remain explicit. These are identity references, not endorsement or promises that every sample harness is currently supported.

| Harness | Primary product/author source and exact asset | Identity used |
|---|---|---|
| Codex | [OpenAI Codex](https://openai.com/codex/); [official OpenAI extension listing](https://marketplace.visualstudio.com/items?itemName=openai.chatgpt); [publisher icon asset](https://openai.gallery.vsassets.io/_apis/public/gallery/publisher/openai/extension/chatgpt/latest/assetbyname/Microsoft.VisualStudio.Services.Icons.Default) | Official Codex/OpenAI extension icon. It currently uses the shared OpenAI knot; this is explicitly a shared vendor identity, not a claim of a distinct CLI-only mark. |
| Claude Code | [Claude Code product](https://claude.com/product/claude-code); [official Anthropic extension linked by that product page](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code); [publisher icon asset](https://anthropic.gallery.vsassets.io/_apis/public/gallery/publisher/anthropic/extension/claude-code/latest/assetbyname/Microsoft.VisualStudio.Services.Icons.Default) | Official Claude Code extension’s terracotta/white asterisk; shared Claude identity, not the generated approximation. |
| Antigravity | [Official product](https://antigravity.google/), [press assets](https://antigravity.google/press/), [product-declared logo asset](https://antigravity.google/assets/image/antigravity-logo.png) | Actual multicolor Antigravity mark, replacing the invented purple A tile. |
| Gemini CLI | [Official CLI site](https://geminicli.com/), [page’s image labelled “Gemini CLI Icon”](https://geminicli.com/_astro/icon.Bo4M5sF3.png) | Actual CLI product asset, not a third-party Gemini mask. |
| GitHub Copilot | [Official product](https://github.com/features/copilot), [GitHub’s Copilot favicon](https://github.githubassets.com/favicons/favicon-copilot.svg) | Official Copilot identity. |
| OpenCode | [Official product](https://opencode.ai/), [favicon](https://opencode.ai/favicon.svg) | Official product identity. |
| Pi | [Author product/press kit](https://pi.dev/press-kit), [product favicon](https://pi.dev/favicon.svg) | Official Pi product identity. |
| DeepSeek Harness | [Official DeepSeek organization](https://github.com/deepseek-ai), [organization avatar](https://avatars.githubusercontent.com/u/148330874?v=4) | **Vendor fallback.** A distinct current harness icon was not established. Preserve this label in asset metadata; do not misrepresent a third-party mask as an official harness logo. |
| Amplifier | [Microsoft Amplifier repository](https://github.com/microsoft/amplifier), [author-published icon](https://raw.githubusercontent.com/microsoft/amplifier/main/assets/branding/icons/amplifier-icon-48.png) | Official project identity. Source is 48px; avoid enlarging for shipping where a higher-resolution author asset is available. |

Gemini’s guessed legacy path returned 404; recovery used the current product-page image. DeepSeek’s public CDN/site attempts timed out; recovery used its official organization avatar. The `deepseek-ai/dsh` lookup returned 404, so no distinct harness mark is asserted. Other existing repo masks were deliberately not reused as proof of official/current product identity.

## Integrity

The source files in `icons/` are preserved as downloaded. SHA-256 values below pin the actual reviewed bytes even when a “latest” publisher endpoint changes later.

```text
6c337d5b7b8f4342658230ed16998e09094969555247095030a87bee8b82a26d  icons/amplifier.png
193ba1805de11c23cd0c7a1df92aa0a886708e57350f6f7766100afe5befed73  icons/antigravity.png
e8dba9ae740e482533638ba1f4a45f6dc79cf0695428977f085d210781ae094b  icons/claude.png
2ce1c57dd3b312417106a487815ab1235bddce17e1fa9b32a2f048bd71ee25d3  icons/codex.png
97a980b621123a0d6edfffe311753b62777715247bb2d2b37231b59d27041c3d  icons/copilot.svg
e51e06079e62216c018ca7feb48bc1ff49c8359e86b88692609c6c694d3c13fc  icons/deepseek.png
351e9f5b1bf863d738cd7be4ed040a625a1419450ae7fc490143e4042b7c2438  icons/gemini.png
e29bbe33380ad1c1ada9134b52f229d30e9776d60481512c9d81f2bb6f37def9  icons/opencode.svg
d266b2c1d2c7bf169ca30d438963b176fba16fea6263b9ac30c8302f34ad7ce7  icons/pi.svg
```
