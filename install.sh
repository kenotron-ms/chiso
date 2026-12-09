#!/usr/bin/env bash
set +x # Credentials below must never enter shell tracing.
set -euo pipefail

# chiso installer
# Installs the chiso binary to ~/.local/bin — no sudo required.
#
# Usage (pipe):
#   curl -fsSL https://raw.githubusercontent.com/kenotron-ms/chiso/main/install.sh | bash
#
# Usage (with flags via bash -s):
#   curl -fsSL .../install.sh | bash -s -- --version v0.2.1
#   curl -fsSL .../install.sh | bash -s -- --no-modify-path
#
# Review first:
#   curl -fsSL .../install.sh -o install.sh && less install.sh && bash install.sh

REPO="kenotron-ms/chiso"
INSTALL_DIR="$HOME/.local/bin"

# ---------------------------------------------------------------------------
# Colors (only when stdout is a terminal)
# ---------------------------------------------------------------------------
if [ -t 1 ]; then
  BOLD=$'\033[1m'
  GREEN=$'\033[32m'
  YELLOW=$'\033[33m'
  RED=$'\033[31m'
  RESET=$'\033[0m'
else
  BOLD=""
  GREEN=""
  YELLOW=""
  RED=""
  RESET=""
fi

# ---------------------------------------------------------------------------
# Flags
# ---------------------------------------------------------------------------
VERSION=""
NO_MODIFY_PATH=0
FORCE=0

usage() {
  printf "chiso installer\n\n"
  printf "Usage: install.sh [OPTIONS]\n\n"
  printf "Options:\n"
  printf "  --version <ver>     Install a specific version (e.g. v0.2.1). Default: latest.\n"
  printf "  --no-modify-path    Skip adding ~/.local/bin to shell RC files.\n"
  printf "  --force             Install even on macOS instead of recommending Homebrew.\n"
  printf "  --help              Show this help.\n"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      if [ $# -lt 2 ]; then
        printf "${RED}error:${RESET} --version requires an argument\n" >&2
        exit 1
      fi
      VERSION="$2"
      shift 2
      ;;
    --no-modify-path)
      NO_MODIFY_PATH=1
      shift
      ;;
    --force)
      FORCE=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      printf "${RED}error:${RESET} unknown flag: %s\n" "$1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

# ---------------------------------------------------------------------------
# Tmpdir + cleanup trap
# ---------------------------------------------------------------------------
CHISO_TMP="$(mktemp -d)"

cleanup() {
  rm -rf "$CHISO_TMP"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Detect OS and architecture
# ---------------------------------------------------------------------------
OS="$(uname -s)"
ARCH="$(uname -m)"

# Normalize OS — bash 3.2 compatible (no ${var,,})
case "$OS" in
  Linux)  OS="linux" ;;
  Darwin) OS="darwin" ;;
  MINGW*|MSYS*|CYGWIN*)
    printf "${RED}error:${RESET} Windows is not supported — chiso requires Unix PTYs.\n" >&2
    printf "       Use WSL2 if you need chiso on a Windows host.\n" >&2
    exit 1
    ;;
  *)
    printf "${RED}error:${RESET} unsupported OS: %s\n" "$OS" >&2
    exit 1
    ;;
esac

# Normalize ARCH
case "$ARCH" in
  x86_64)          ARCH="amd64" ;;
  aarch64|arm64)   ARCH="arm64" ;;
  *)
    printf "${RED}error:${RESET} unsupported architecture: %s\n" "$ARCH" >&2
    exit 1
    ;;
esac

# WSL detection — informational only, not a blocker
if [ "$OS" = "linux" ] && grep -qi microsoft /proc/version 2>/dev/null; then
  printf "${YELLOW}note:${RESET} WSL detected. chiso runs, but browser auto-open may not work inside WSL.\n"
fi

# ---------------------------------------------------------------------------
# macOS redirect (unless --force)
# ---------------------------------------------------------------------------
if [ "$OS" = "darwin" ] && [ "$FORCE" = "0" ]; then
  printf "\n"
  printf "${BOLD}chiso is available via Homebrew on macOS:${RESET}\n"
  printf "\n"
  printf "  brew install kenotron-ms/tap/chiso\n"
  printf "\n"
  printf "To install anyway (no Homebrew), re-run with --force\n"
  printf "\n"
  exit 0
fi

# ---------------------------------------------------------------------------
# Dependency checks
# ---------------------------------------------------------------------------
need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf "${RED}error:${RESET} required command not found: %s\n" "$1" >&2
    exit 1
  fi
}

need_cmd curl
need_cmd tar

# Prefer sha256sum (Linux); fall back to shasum (macOS)
if command -v sha256sum >/dev/null 2>&1; then
  SHASUM_CMD=(sha256sum)
elif command -v shasum >/dev/null 2>&1; then
  SHASUM_CMD=(shasum -a 256)
else
  printf "${RED}error:${RESET} no checksum tool found (need sha256sum or shasum)\n" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Resolve version
# ---------------------------------------------------------------------------
anonymous_version() (
  # Cache the public lookup, including failed attempts, across installer runs.
  # This lock is intentionally separate from credential-bearing gh state.
  umask 077
  cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/chiso/installer-discovery"
  mkdir -p "$cache_dir"
  if ! mkdir "$cache_dir/lock" 2>/dev/null; then
    printf 'Another installer discovery is in progress; retry later or use --version <tag>.\n' >&2
    exit 1
  fi
  trap 'rmdir "$cache_dir/lock" 2>/dev/null || true' EXIT
  now="$(date +%s)"
  last=0
  if [ -f "$cache_dir/attempted" ]; then read -r last < "$cache_dir/attempted" || last=0; fi
  case "$last" in ''|*[!0-9]*) last=0 ;; esac
  if [ "$((now - last))" -lt 3600 ]; then
    if [ -s "$cache_dir/tag" ]; then
      printf 'Using the cached public release; anonymous checks run at most hourly.\n' >&2
      cat "$cache_dir/tag"
      exit 0
    fi
    printf 'Anonymous discovery was attempted within the last hour; sign in with gh or use --version <tag>.\n' >&2
    exit 1
  fi
  printf '%s\n' "$now" > "$cache_dir/attempted"
  # No authorization header, no API redirects, no automatic retries.
  curl --proto '=https' --max-redirs 0 -fsS \
    -H 'Accept: application/vnd.github+json' \
    "https://api.github.com/repos/${REPO}/releases/latest" -o "$CHISO_TMP/release.json" || exit 1
  tag="$(sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' "$CHISO_TMP/release.json" | head -1)"
  if [[ ! "$tag" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+([._+-][a-zA-Z0-9._+-]+)?$ ]]; then exit 1; fi
  printf '%s\n' "$tag" > "$cache_dir/tag"
  printf '%s\n' "$tag"
)

if [ -z "$VERSION" ]; then
  printf "Fetching latest version... "
  authenticated=0
  if command -v gh >/dev/null 2>&1 && \
    GH_DEBUG= GH_PROMPT_DISABLED=1 gh auth token --hostname github.com >/dev/null 2>&1; then
    # gh owns credential resolution; no token ever enters this shell or argv.
    if GH_DEBUG= GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 gh api \
      --hostname github.com --include "https://api.github.com/repos/${REPO}/releases/latest" \
      > "$CHISO_TMP/gh-response" 2>/dev/null; then
      VERSION="$(sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' "$CHISO_TMP/gh-response" | head -1)"
      authenticated=1
    elif head -1 "$CHISO_TMP/gh-response" | grep -Eq ' (401|403) '; then
      if grep -Eiq '^x-ratelimit-remaining: *0|^retry-after:|rate limit' "$CHISO_TMP/gh-response"; then
        printf '\nGitHub is rate limited; retry after its reset or use --version <tag>.\n' >&2
        exit 1
      fi
    else
      printf '\nCould not check GitHub; retry later or use --version <tag>.\n' >&2
      exit 1
    fi
  fi
  if [ "$authenticated" = 0 ]; then
    printf '\nGitHub is not signed in; public discovery checks at most hourly.\n' >&2
    VERSION="$(anonymous_version)" || {
      printf 'Sign in with gh auth login --hostname github.com, or use --version <tag>.\n' >&2
      exit 1
    }
  fi
  printf "%s\n" "$VERSION"
fi

if [[ ! "$VERSION" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+([._+-][a-zA-Z0-9._+-]+)?$ ]]; then
  printf "${RED}error:${RESET} could not determine latest version.\n" >&2
  printf "       Try: --version v0.2.1\n" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Download tarball + checksums
# ---------------------------------------------------------------------------
TARBALL="chiso_${OS}_${ARCH}.tar.gz"
URL="https://github.com/${REPO}/releases/download/${VERSION}/${TARBALL}"
CHECKSUMS_URL="https://github.com/${REPO}/releases/download/${VERSION}/checksums.txt"

printf "Downloading chiso %s (%s/%s)...\n" "$VERSION" "$OS" "$ARCH"
ARCHIVE_BINARY=chiso
if ! curl -fsSL "$URL" -o "$CHISO_TMP/$TARBALL"; then
  # Older published releases predate canonical asset names. The checksum
  # manifest is still mandatory and selects exactly this bounded fallback.
  TARBALL="muxterm_${OS}_${ARCH}.tar.gz"
  ARCHIVE_BINARY=muxterm
  URL="https://github.com/${REPO}/releases/download/${VERSION}/${TARBALL}"
  curl -fsSL "$URL" -o "$CHISO_TMP/$TARBALL"
fi
curl -fsSL "$CHECKSUMS_URL" -o "$CHISO_TMP/checksums.txt"

# ---------------------------------------------------------------------------
# Verify checksum
# ---------------------------------------------------------------------------
printf "Verifying checksum... "

EXPECTED="$(grep "$TARBALL" "$CHISO_TMP/checksums.txt" | awk '{print $1}')"
if [ -z "$EXPECTED" ]; then
  printf "${RED}FAILED${RESET}\n" >&2
  printf "${RED}error:${RESET} %s not found in checksums.txt\n" "$TARBALL" >&2
  exit 1
fi

ACTUAL="$("${SHASUM_CMD[@]}" "$CHISO_TMP/$TARBALL" | awk '{print $1}')"

if [ "$EXPECTED" != "$ACTUAL" ]; then
  printf "${RED}FAILED${RESET}\n" >&2
  printf "${RED}error:${RESET} checksum mismatch for %s\n" "$TARBALL" >&2
  printf "  expected: %s\n" "$EXPECTED" >&2
  printf "  actual:   %s\n" "$ACTUAL" >&2
  exit 1
fi

printf "${GREEN}ok${RESET}\n"

# ---------------------------------------------------------------------------
# Extract and install
# ---------------------------------------------------------------------------
# Refuse independent supervisor families before replacing either executable.
if [ "$OS" = linux ]; then
  canonical_units=0
  legacy_units=0
  for unit in chiso chiso-sessiond; do
    unit_path="$HOME/.config/systemd/user/$unit.service"
    if [ -e "$unit_path" ] && [ ! -L "$unit_path" ]; then canonical_units=1; fi
  done
  for unit in muxterm muxterm-sessiond; do
    unit_path="$HOME/.config/systemd/user/$unit.service"
    if [ -e "$unit_path" ] && [ ! -L "$unit_path" ]; then legacy_units=1; fi
  done
  if [ "$canonical_units" = 1 ] && [ "$legacy_units" = 1 ]; then
    printf 'Independent chiso.service/muxterm.service units exist; reconcile them before retrying.\n' >&2
    exit 1
  fi
elif [ -e "$HOME/Library/LaunchAgents/com.chiso.plist" ] && [ -e "$HOME/Library/LaunchAgents/com.muxterm.plist" ] && ! [ "$HOME/Library/LaunchAgents/com.chiso.plist" -ef "$HOME/Library/LaunchAgents/com.muxterm.plist" ]; then
  printf 'Independent com.chiso/com.muxterm launch agents exist; reconcile them before retrying.\n' >&2
  exit 1
fi
mkdir -p "$INSTALL_DIR"
for executable in chiso muxterm; do
  if [ -d "$INSTALL_DIR/$executable" ]; then
    printf 'Executable destination is a directory: %s\n' "$INSTALL_DIR/$executable" >&2
    exit 1
  fi
done
# The repository rename produced canonical archive names before every
# published archive contained a canonical executable. Accept either exact
# root entry, independently of the archive's distribution spelling.
if tar -tzf "$CHISO_TMP/$TARBALL" chiso >/dev/null 2>&1; then
  ARCHIVE_BINARY=chiso
elif tar -tzf "$CHISO_TMP/$TARBALL" muxterm >/dev/null 2>&1; then
  ARCHIVE_BINARY=muxterm
else
  printf 'Archive contains neither a chiso nor muxterm executable.\n' >&2
  exit 1
fi
tar -xzf "$CHISO_TMP/$TARBALL" -C "$CHISO_TMP" "$ARCHIVE_BINARY"
if [ ! -f "$CHISO_TMP/$ARCHIVE_BINARY" ] || [ -L "$CHISO_TMP/$ARCHIVE_BINARY" ]; then
  printf 'Archive executable is not a regular file.\n' >&2
  exit 1
fi
if [ "$ARCHIVE_BINARY" != chiso ]; then
  mv "$CHISO_TMP/$ARCHIVE_BINARY" "$CHISO_TMP/chiso"
fi
chmod +x "$CHISO_TMP/chiso"

# Detect existing install for upgrade message
PREV_VERSION=""
PREV_BINARY="$INSTALL_DIR/chiso"
if [ ! -x "$PREV_BINARY" ] && [ -x "$INSTALL_DIR/muxterm" ]; then
  PREV_BINARY="$INSTALL_DIR/muxterm"
fi
if [ -x "$PREV_BINARY" ]; then
  PREV_VERSION="$("$PREV_BINARY" version 2>/dev/null | awk '{print $NF}' || true)"
fi

INSTALL_ACTION="Installing"
if [ -n "$PREV_VERSION" ] && [ "$PREV_VERSION" != "$VERSION" ]; then
  INSTALL_ACTION="Upgrading"
fi

printf "%s chiso to %s/chiso...\n" "$INSTALL_ACTION" "$INSTALL_DIR"
# Rename in the destination filesystem, even when TMPDIR is on another mount.
install_tmp="$(mktemp "$INSTALL_DIR/.chiso-install.XXXXXX")"
cp "$CHISO_TMP/chiso" "$install_tmp"
chmod 755 "$install_tmp"
mv -f "$install_tmp" "$INSTALL_DIR/chiso"
# Historical service ExecStart paths and MCP registrations keep working.
alias_tmp="$(mktemp -d "$INSTALL_DIR/.chiso-alias.XXXXXX")"
ln -s chiso "$alias_tmp/muxterm"
mv -f "$alias_tmp/muxterm" "$INSTALL_DIR/muxterm"
rmdir "$alias_tmp"

# ---------------------------------------------------------------------------
# Service setup / restart
# ---------------------------------------------------------------------------
# Existing units already point to one of the executable aliases. Keeping
# those units also lets an older binary roll back without installing a second
# supervisor family. A failed first install with no units remains retryable.
if [ "$OS" = linux ] && { [ -e "$HOME/.config/systemd/user/chiso.service" ] || [ -e "$HOME/.config/systemd/user/muxterm.service" ]; }; then
  service_name=chiso.service
  if [ -e "$HOME/.config/systemd/user/muxterm.service" ]; then service_name=muxterm.service; fi
  systemctl --user restart "$service_name"
elif [ "$OS" = darwin ] && { [ -e "$HOME/Library/LaunchAgents/com.chiso.plist" ] || [ -e "$HOME/Library/LaunchAgents/com.muxterm.plist" ]; }; then
  plist="$HOME/Library/LaunchAgents/com.chiso.plist"
  if [ -e "$HOME/Library/LaunchAgents/com.muxterm.plist" ]; then plist="$HOME/Library/LaunchAgents/com.muxterm.plist"; fi
  launchctl unload "$plist"
  launchctl load "$plist"
else
  "$INSTALL_DIR/chiso" install
fi

# ---------------------------------------------------------------------------
# PATH detection + optional shell RC update
# ---------------------------------------------------------------------------
NEED_PATH=0
MODIFIED_FILE=""
SOURCE_CMD=""

case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) NEED_PATH=0 ;;
  *)                    NEED_PATH=1 ;;
esac

if [ "$NEED_PATH" = "1" ] && [ "$NO_MODIFY_PATH" = "0" ]; then
  SHELL_NAME="$(basename "${SHELL:-bash}")"
  PATH_EXPORT='export PATH="$HOME/.local/bin:$PATH"'

  case "$SHELL_NAME" in
    bash)
      for rc in "$HOME/.bashrc" "$HOME/.bash_profile"; do
        if ! grep -qF '.local/bin' "$rc" 2>/dev/null; then
          printf '\n# Added by chiso installer\n%s\n' "$PATH_EXPORT" >> "$rc"
        fi
      done
      MODIFIED_FILE="~/.bashrc and ~/.bash_profile"
      SOURCE_CMD="source ~/.bashrc"
      ;;
    zsh)
      rc="$HOME/.zshrc"
      if ! grep -qF '.local/bin' "$rc" 2>/dev/null; then
        printf '\n# Added by chiso installer\n%s\n' "$PATH_EXPORT" >> "$rc"
      fi
      MODIFIED_FILE="~/.zshrc"
      SOURCE_CMD="source ~/.zshrc"
      ;;
    fish)
      rc="$HOME/.config/fish/config.fish"
      mkdir -p "$(dirname "$rc")"
      if ! grep -qF '.local/bin' "$rc" 2>/dev/null; then
        printf '\n# Added by chiso installer\nset -gx PATH "$HOME/.local/bin" $PATH\n' >> "$rc"
      fi
      MODIFIED_FILE="~/.config/fish/config.fish"
      SOURCE_CMD="source ~/.config/fish/config.fish"
      ;;
    *)
      rc="$HOME/.profile"
      if ! grep -qF '.local/bin' "$rc" 2>/dev/null; then
        printf '\n# Added by chiso installer\n%s\n' "$PATH_EXPORT" >> "$rc"
      fi
      MODIFIED_FILE="~/.profile"
      SOURCE_CMD="source ~/.profile"
      ;;
  esac
fi

# ---------------------------------------------------------------------------
# Print result
# ---------------------------------------------------------------------------
printf "\n"

if [ "$INSTALL_ACTION" = "Upgrading" ]; then
  printf "${GREEN}${BOLD}chiso upgraded %s → %s${RESET}\n" "$PREV_VERSION" "$VERSION"
  printf "Existing service identity retained and restarted\n"
else
  printf "${GREEN}${BOLD}chiso %s installed and running${RESET}\n" "$VERSION"
  printf "\n"
  printf "  Open: ${BOLD}http://localhost:8311${RESET}\n"
  printf "\n"
  printf "  chiso doctor              # check daemon and service status\n"
  printf "\n"
  printf "To keep running after logout (optional, requires sudo once):\n"
  printf "  sudo loginctl enable-linger %s\n" "$USER"
fi

if [ -n "$MODIFIED_FILE" ]; then
  printf "\n"
  printf "${YELLOW}~/.local/bin added to PATH in %s${RESET}\n" "$MODIFIED_FILE"
  printf "Run: ${BOLD}%s${RESET}\n" "$SOURCE_CMD"
fi

printf "\n"
