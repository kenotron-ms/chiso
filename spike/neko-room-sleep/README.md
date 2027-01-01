# Neko room sleep prototype

A standalone, Docker-isolated prototype for one future Chiso browser-tab room.
It uses Neko **3.2.0's framework-free client core**, a video element and input
overlay. The viewer has Browser/Notes tabs, navigation controls and control
handoff. The Neko React application, chat, member list and settings panels are
not loaded. The minified viewer bundle is approximately 39 KB.

This spike evaluates live page preservation and idle resource use. Connecting
rooms to Chiso's authenticated chat/tab records is a subsequent integration.

## Run

Prerequisites: Docker, Go 1.27.5, Node 22 or later, and npm. Docker must run Linux
containers. Ports 18314/TCP and 56000/UDP must be available on loopback.

```sh
cd spike/neko-room-sleep
./run.sh
```

Open `http://127.0.0.1:18314`. Enter the password from the private password file
whose path the launcher prints. No credentials are compiled into the client.
Use **Take control**, enter a draft on the test page and scroll. Switch to Notes
for several seconds, then return to Browser. Another visible viewer or an
active agent lease keeps the room awake.

```sh
./run.sh stop
```

The stop command verifies the prototype ownership label before removing its
one container. This explicit teardown deletes the disposable browser profile.
Hiding the browser does not remove its container or profile.

The launcher writes generated files beneath
`$HOME/artifacts/neko-sleep-prototype/`; `CHISO_NEKO_ARTIFACTS` selects another
directory. Its password and environment files are private. The base Chromium
image is pinned by version and manifest digest in `Dockerfile`.

## Sleep and wake

1. Each visible viewer heartbeats every two seconds. Abandoned viewers expire
   after seven seconds. Selecting Notes or hiding the document disconnects its
   WebRTC peer, rather than merely pausing video playback.
2. Neko stops the capture/encoding pipeline after its last media subscriber
   disconnects. Other viewers keep their own streams and leases.
3. With no visible viewers and no active agent leases, a three-second grace
   period precedes suspending Chromium's process group with `SIGSTOP`.
   Chromium's main process, renderers, GPU process and network process sleep;
   Neko, Xorg and the controller remain available.
4. A viewer or agent lease resumes that same group with `SIGCONT`, then the
   viewer can reconnect its WebRTC stream. The page is not reloaded or rebuilt.

The controller identifies only the configured browser in its own container.
It verifies the uid, profile argument, debugging port, separate process group
and kernel start time. A changed process generation is refused. There is no
Docker socket or host process namespace mounted into the container.

This preserves RAM and live page state; it primarily saves **CPU and video
bandwidth**, not browser memory. Network connections and server-side logins may
expire during sleep. The prototype deliberately uses an owned test page.

An earlier CDP page-lifecycle freeze experiment produced hidden/blank Chromium
windows around navigation. Process-group suspension avoids modifying the page's
visibility lifecycle. CDP remains private to the container for navigation and
agent commands. The pinned image's DevTools policy is explicitly enabled for
that purpose; only the viewer gateway and WebRTC UDP mux reach host loopback.

## Agent activity

Authenticated prototype requests use an `X-Prototype-Request: 1` header.
`POST /prototype/agent` accepts `{id, active}`. Renew an active lease at least
every ten seconds; abandoned leases expire after thirty seconds. While a lease
is active, `POST /prototype/command` accepts `{agentID, method, params}` for a
small CDP allowlist. Commands execute once; an unconfirmed result is never
automatically replayed. The diagnostic state endpoint returns activity counts,
sleep state and a transition counter, not agent lease identities.

Agent leases currently protect activity from sleep. They do not yet arbitrate
simultaneous agent and human input. Production integration needs authoritative
agent-work hooks and protections for other ongoing page activity such as
downloads, calls and navigations.

## Private-network preview

The default media bind/advertisement is loopback. To try the room from another
machine on the same private network, set `CHISO_NEKO_MEDIA_IP` to this host's
concrete reachable IPv4 address before launching. For example, use its Tailscale
address, and open the HTTPS viewer from a device on the same tailnet. This only
changes the room's UDP port mapping and ICE advertisement; HTTP/CDP stay on
loopback. No host firewall or production service changes are made.

An HTTPS reverse proxy can expose the viewer/signaling; media still travels to
the explicitly configured address. A private-network preview is not a public
ICE/TURN deployment. A `#key=` room-password fragment supports a temporary demo
link and is removed from browser history after sign-in.

## Verify

The verification uses real Chromium clients, WebRTC media, input forwarding and
the running Neko container. It checks two viewers, agent activity without
viewers, actual stopped Chromium processes, preserved page identity/form/scroll,
timer suspension, automatic wake, expired agent leases and a narrow viewport.
Docker CPU/memory observations and screenshots are written outside the repo.

With the repository's `web/node_modules` installed:

```sh
export CHISO_BROWSER_DIR="$HOME/.cache/chiso-neko-verification"
export CHISO_BROWSER_ARTIFACTS="$HOME/artifacts/neko-sleep-prototype/browser"
node web/scripts/browser/control.mjs start
PROTOTYPE_PASSWORD_FILE=/absolute/path/from/launcher/password \
  node spike/neko-room-sleep/verify.mjs
node web/scripts/browser/control.mjs drain
```

Run against a fresh prototype container. The workload intentionally spends up
to 4 ms per 30 ms timer tick to make pause/resume and CPU savings observable.
These local measurements are not an internet/mobile latency benchmark.

## Integration limits

- One room and one remote page; no Chiso chat/tab provisioning yet.
- Loopback is the default; a private-network preview is opt-in. Public clients
  still require real ICE/TURN configuration and authenticated HTTPS signaling.
- Narrow desktop viewport is checked; physical-phone keyboard/touch, audio,
  real-account sign-in and browser crash recovery are unqualified.
- Sleep retains the browser in memory. A container restart or explicit stop
  is not a hibernation/restore mechanism.
- The upstream browser/container dependencies remain part of the server even
  though their full UI is omitted from the viewer.

References: [Neko client core](https://github.com/m1k1o/neko/tree/v3.2.0/client/core),
[capture lifecycle](https://neko.m1k1o.net/docs/v3/configuration/capture).
Neko and its client core are Apache-2.0 licensed; see the installed package and
upstream license. No upstream application code is vendored here.
