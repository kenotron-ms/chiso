# Actual first-run evidence

Read-only excerpts from the retained Mac audit, observed 2026-12-08 UTC. These are historical observations, not new VM runs or proof of successful account authentication. Graphics are proposals.

## codex-reentered-options.json

Observed: 2026-12-08T00:29:36.067516+00:00

```text
Welcome to Codex, OpenAI's command-line coding agent

  Choose how you want to use Codex.

> 1. Sign in with ChatGPT
     Usage included with Plus, Pro, Business, and Enterprise plans

  2. Sign in with Device Code
     Sign in from another device with a one-time code

  3. Sign in another way
     Use an API key or another provider

  Press enter to continue
```

## claude-signin-options.json

Observed: 2026-12-08T00:29:02.570799+00:00

```text
Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.

 Select login method:

 ❯ 1. Claude account with subscription · Individual, Team, or Enterprise
   2. Anthropic Console account · API usage billing
   3. 3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI
```

## codex-start-readback.json

Observed: 2026-12-08T00:27:21.741930+00:00

```text
==> Installing standalone package to <user installation directory>/0.174.0-aarch64-apple-darwin
Codex CLI 0.174.0 installed successfully.
Start Codex now? [y/N] y
==> Launching Codex
Error: stdin is not a terminal
```

## Antigravity

The retained UI audit reached the Google entry step and was cancelled before private authentication. Source inspection confirms the current `agy acp --login` route and protected authorization-code or full localhost-callback input. Automatic callback capture is not promised. No codes, callback URLs or browser authentication captures are included.

## Interpretation

Installation can finish before first-run interaction, authentication or runtime readiness. The failed non-terminal Codex launch makes retaining an interactive PTY a requirement. Claude’s full observed menu also includes a third-party platform route; the generated modal is a selected excerpt. Production must render the current CLI output, never a hardcoded menu. No private login or successful first response is claimed.
