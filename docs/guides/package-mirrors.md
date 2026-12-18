# Internal package mirrors and proxies

Configure package managers for the OS user running Chiso. User configuration
works without shell startup exports, including when the Mac app or a background
service launches the package manager. Preserve existing settings when editing.
The addresses below are placeholders; use your organization's approved endpoints.

## Microsoft Package Feed Proxy

Where your environment permits Microsoft Package Feed Proxy, configure:

| Tool | Setting | Value |
| --- | --- | --- |
| npm | `registry` in `~/.npmrc` | `https://packagefeedproxy.microsoft.io/npm/` |
| pip | `global.index-url` | `https://packagefeedproxy.microsoft.io/pypi/simple/` |
| uv | default user-level index | `https://packagefeedproxy.microsoft.io/pypi/simple/` |

These endpoints accepted anonymous package downloads from the investigated Mac.
The direct Azure Artifacts feed required authentication. Do not copy a direct
feed's access token into proxy settings.

For Codex, a mirror's `latest` tag can identify a platform-specific prerelease.
When a channel tag resolves to a payload or a different channel, Chiso selects
the newest portable release in the requested channel from the same registry's
version inventory, then validates its platform payload and integrity metadata.
Installation uses the exact validated version and rechecks the selected target
before modifying files. Fallback never downgrades an installed release. If the
feed has no suitable release, the working installation stays in place.

This npm recovery does not change the update method for Homebrew installations.

Chiso's shared chat runtime also installs locked npm dependencies independently
of the agent executable. Its lock retains exact versions and integrity hashes,
while npm obtains registry tarball locations from your configured registry.
This preserves mirror path prefixes such as `/npm/`. An existing Homebrew Codex
can therefore be usable in Terminal while a failed runtime dependency download
still prevents Chiso from loading New Chat choices.

## Azure Artifacts / CFS

In Azure DevOps, open **Artifacts → your feed → Connect to feed** and copy the
npm and pip endpoints. Use a feed with npmjs/PyPI upstreams enabled. Copy the
actual endpoints: organization-scoped feeds omit the project segment.

For npm, put the feed registry in `~/.npmrc` so global agent installs can use it:

```ini
registry=https://pkgs.dev.azure.com/ORGANIZATION/PROJECT/_packaging/FEED/npm/registry/
always-auth=true
```

For repository builds, also put the non-secret registry configuration beside
each `package.json` identified by the CFS detector. Keep credentials only in the
user configuration. Replace any scoped registry entries pointing at public npm.
Follow **Connect to feed → npm → Other** for Mac credentials: the documented
Azure Artifacts setup uses a nonempty username and a base64-encoded PAT as
`_password`, scoped to both the feed's `/npm/registry/` and `/npm/` paths.
Base64 does not encrypt the PAT. Do not assume generic `npm login` is supported.
Use the authentication method approved for your feed. The CFS template includes
`always-auth=true`; newer npm versions may warn that this is an unknown setting.

For pip, use the feed's `/pypi/simple/` endpoint as `global.index-url`. For uv,
use the same endpoint in the user-level configuration shown below with
`default = true`. Remove extra-index settings from the relevant configuration
and launch environment; route upstream packages through the feed instead.

Authentication must work for both tools. uv supports Azure Artifacts tokens or
the `keyring` CLI with `artifacts-keyring` and `keyring-provider = "subprocess"`.
The latter needs the CLI on Chiso's PATH and the documented `VssSessionToken`
username. Provision the credential tooling through an approved source first;
installing it from blocked public PyPI is not a bootstrap solution. Shell-only
token exports do not reach an already running Mac app or service.

The CFS pipeline tasks (`npmAuthenticate` and `PipAuthenticate@1`) configure
pipeline jobs; they do not authenticate a Mac desktop installation. In ADO,
authenticate before consumption in every relevant stage and keep
`onlyAddExtraIndex` false for pip.

References: [Azure Artifacts npm setup](https://learn.microsoft.com/en-us/azure/devops/artifacts/npm/npmrc?view=azure-devops),
[Python setup](https://learn.microsoft.com/en-us/azure/devops/artifacts/quickstarts/python-packages?view=azure-devops),
and [uv Azure authentication](https://docs.astral.sh/uv/guides/integration/azure/).

## npm

Set the default registry in `~/.npmrc`:

```ini
registry=https://packages.example.com/npm/
```

Global agent installs and their update checks use npm's user/global configuration.
A project's `.npmrc` does not configure global installs. Existing scoped registry
entries such as `@openai:registry=...` can override the default for that scope;
check those entries if only some packages still contact the public registry.

Use your registry's supported login method. Scope tokens to the registry host
and path in `.npmrc`; never put credentials in project files, screenshots or logs.
See [npm configuration](https://docs.npmjs.com/cli/using-npm/config/) and
[npmrc](https://docs.npmjs.com/cli/configuring-npm/npmrc/).

## Python: configure both pip and uv

For pip, set its user configuration with the Python used by your installation:

```sh
python3 -m pip config --user set global.index-url https://packages.example.com/pypi/simple/
```

uv uses separate configuration; pip's settings do not configure uv. In
`~/.config/uv/uv.toml` (or `$XDG_CONFIG_HOME/uv/uv.toml` when set), add:

```toml
[[index]]
name = "company"
url = "https://packages.example.com/pypi/simple/"
default = true
```

Making the mirror the default replaces public PyPI. Merely adding an extra index
leaves public PyPI enabled. User-level uv configuration also applies to `uv tool`
installs, which ignore project configuration. Environment variables and command
arguments can override configuration files; check for inherited `PIP_INDEX_URL`,
`UV_DEFAULT_INDEX` or `UV_INDEX_URL` values when behavior differs.

See [pip configuration](https://pip.pypa.io/en/stable/topics/configuration/),
[uv configuration](https://docs.astral.sh/uv/concepts/configuration-files/) and
[uv indexes](https://docs.astral.sh/uv/concepts/indexes/).

## Forward proxies and company certificates

A package mirror and an HTTP forward proxy are different settings. If your
organization also requires a forward proxy, npm accepts `proxy` and `https-proxy`
in its user configuration. pip accepts `global.proxy`. uv accepts `HTTP_PROXY`,
`HTTPS_PROXY` and `NO_PROXY` in the launching process environment. Shell exports
alone do not configure an already running Mac app or service.

Keep TLS verification enabled. Configure the company CA using the package
manager's supported certificate settings (npm `cafile`, pip `cert`, and uv's
system certificate or certificate bundle options). Use your organization's
credential provider for authenticated mirrors.

## Verify the complete path

Check metadata and download an actual package through each mirror, using the
same OS user and launch context as Chiso. A reachable index alone does not prove
that package downloads work: metadata can reference a different artifact host.
Check scoped npm packages as well as ordinary packages. Avoid sharing full
configuration dumps or verbose output; these can expose credentials.

Some agent installers also fetch scripts, native binaries, Python interpreters
or Git repositories from other hosts. npm/PyPI mirrors only cover their package
traffic. In particular, the Resolve client bootstrap downloads managed Python
and a pinned GitHub source before resolving Python dependencies. These endpoints
need approved access or a supported upstream mirror too.
