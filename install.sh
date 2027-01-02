#!/usr/bin/env bash
# install.sh: Couchside box agent installer.
#
# Run this ON the box (SteamOS / Bazzite), as your normal desktop user:
#
#   curl -fsSL https://couchside.tv/install.sh | bash
#
# Or from a git checkout:  ./install.sh
#
# Flags (full list: --help):
#   --no-sudoers   skip installing /etc/sudoers.d/couchside (high-danger
#                  actions and system journal reads will fail without it)
#   --no-decky     turn the Decky Loader Game Mode panel OFF for this box and
#                  REMEMBER it: couchside.service runs standalone, and later
#                  plain runs (couchside update, the app's update) keep it off
#   --decky        turn the panel back ON (undoes --no-decky, or a removal of
#                  the panel from Decky's own plugin list)
#   --uninstall    remove the agent (asks before deleting the token/sudoers)
#   --help         this text
set -euo pipefail

# Partial-download guard: the ENTIRE installer runs inside this brace group, so
# `curl … | bash` must have received the closing brace — i.e. the whole file —
# before bash executes a single command. A connection dropped mid-download fails
# to parse (no closing brace) and runs NOTHING, instead of executing a truncated,
# half-configured install. The matching `}` is the last line of this file.
{

# Agent file sources (used when not running from a git checkout). These are the
# maintainer-SIGNED release assets — NOT mutable `main` — so `couchside update`
# fetches a pinned, authenticated agent. releases/latest resolves to the newest
# published release; each carries these files + a SHA256SUMS signed with the
# offline key (see scripts/release-agent.sh). install.sh verifies the signature
# (against RELEASE_PUBKEY_PEM below) AND each file's hash before installing.
AGENT_BASE="https://github.com/emerytech/couchside/releases/latest/download"
DAEMON_URL="${AGENT_BASE}/couchsided.py"
UNIT_URL="${AGENT_BASE}/couchside.service"
# Pure-stdlib terminal QR renderer, so the installer can draw the pairing QR
# without qrencode (immutable distros like Bazzite rarely ship it). Optional:
# a failed fetch leaves 'couchside pair' and --show-token available.
QR_URL="${AGENT_BASE}/qr.py"
# Aerial-screensaver player script (agent's /api/screensaver launches it via a
# Steam shortcut). Optional: a failed fetch just means the feature stays absent.
SCREENSAVER_URL="${AGENT_BASE}/couchside-screensaver.sh"
# Branded Steam grid art for the screensaver tile (real capsule, not the
# filename-on-gradient placeholder). Optional: a failed fetch just means the
# tile falls back to Steam's placeholder. Basenames match agent/steam-grid/.
SCREENSAVER_ART_PORTRAIT_URL="${AGENT_BASE}/screensaver-portrait.png"
SCREENSAVER_ART_LANDSCAPE_URL="${AGENT_BASE}/screensaver-landscape.png"
SCREENSAVER_ART_LOGO_URL="${AGENT_BASE}/screensaver-logo.png"
# The installed player's basename IS the Steam tile name (Steam titles a
# non-Steam shortcut from the basename). Display name + legacy name.
PLAYER_URL="${AGENT_BASE}/couchside-player.sh"
PLAYER_ART_PORTRAIT_URL="${AGENT_BASE}/player-portrait.png"
PLAYER_ART_LANDSCAPE_URL="${AGENT_BASE}/player-landscape.png"
PLAYER_ART_LOGO_URL="${AGENT_BASE}/player-logo.png"
# Steam titles a non-Steam shortcut from the file BASENAME, so this is the name
# on the Game Mode tile.
PLAYER_DEST_NAME="Couchside Player"

SCREENSAVER_DEST_NAME="Couchside Screensaver"
SCREENSAVER_DEST_LEGACY="couchside-screensaver.sh"
# OpenPuck firmware .uf2 (nRF52840 nice!nano), an AGPL-3.0 build from the EmeryTech
# OpenPuck fork. Couchside does NOT republish it: the box downloads it STRAIGHT from
# the fork's GitHub release, PINNED by tag + sha256, and drops it root-owned at a
# fixed path as an OFFLINE SEED for Setup -> Utilities flashing. The agent
# re-verifies (and can re-fetch the pinned or a newer build) at flash time, so a
# failed/absent seed just means the first flash needs the box online — the flash
# feature never depends on this file existing.
OPENPUCK_FW_TAG="0.9.40"
OPENPUCK_FW_NAME="OpenPuck-0.9.40-standard.uf2"
OPENPUCK_FW_SHA256="ee2de6a415f87cacc2999893fd7803462a6d76f1ad4acbcd7962f0115575f478"
OPENPUCK_FW_URL="https://github.com/emerytech/openpuck/releases/download/${OPENPUCK_FW_TAG}/${OPENPUCK_FW_NAME}"
OPENPUCK_FW_DEST="/etc/couchside/openpuck/firmware.uf2"
# Signature + checksums for the agent files above, published as sibling assets
# in the SAME release. install.sh verifies the sig (authenticity) + hashes
# (integrity) before installing any fetched agent file.
AGENT_SUMS_URL="${AGENT_BASE}/SHA256SUMS"
AGENT_SIG_URL="${AGENT_BASE}/SHA256SUMS.sig"
# Built Decky Loader plugin, shipped as a tarball because the compiled frontend
# (dist/) isn't checked into git, so raw source wouldn't give a working panel.
PLUGIN_URL="https://github.com/emerytech/couchside-decky/releases/latest/download/Couchside.tar.gz"
# Checksum for the tarball above, published as a sibling asset in the SAME
# release. Verifying against it guards against a corrupted/truncated download,
# transport tampering, or a swapped-in Couchside.tar.gz asset. Note: because the
# sums file comes from the same release, this is integrity, NOT full authenticity
# — a signing key + branch protection would be needed to prove the release itself
# wasn't produced maliciously (out of scope here).
PLUGIN_SUMS_URL="https://github.com/emerytech/couchside-decky/releases/latest/download/SHA256SUMS"
PLUGIN_SIG_URL="https://github.com/emerytech/couchside-decky/releases/latest/download/SHA256SUMS.sig"
# Ed25519 public keys for verifying that SHA256SUMS was signed by the maintainer.
# The matching SECRET keys are held OFFLINE (never in CI), so a compromised
# repo/CI/account cannot forge a signature. These halves are public — safe to
# embed. A signature from EITHER key is accepted: the BACKUP is a cold rollover
# key, so if the primary is ever lost or compromised the maintainer can sign
# with the backup WITHOUT locking out already-installed boxes.
# Signed with: openssl pkeyutl -sign -rawin (see scripts/sign-release.sh).
RELEASE_PUBKEY_PEM='-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA+9aBnheHC7N3J9JNfkP2PoBf89SCkBxmqlZ/2lrcwGA=
-----END PUBLIC KEY-----'
RELEASE_PUBKEY_PEM_BACKUP='-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAtW4oYkhFGiWZ8nM8u3ldwecPekFQHdabdTI807VoUmE=
-----END PUBLIC KEY-----'

# Verify SHA256SUMS file ($1) against its detached signature ($2) using EITHER
# release key. Prints nothing; returns:
#   0 = a good signature from one of the keys (authentic)
#   1 = present but BOTH keys rejected it (tampering) — caller must abort
#   2 = openssl lacks Ed25519 -rawin support. Agent downloads must stop.
verify_release_sig() {
    command -v openssl >/dev/null 2>&1 || return 2
    local sums="$1" sig="$2" pub out tmpd saw_fail=0
    tmpd="$(mktemp -d)" || return 2
    for pub in "$RELEASE_PUBKEY_PEM" "$RELEASE_PUBKEY_PEM_BACKUP"; do
        [ -n "$pub" ] || continue
        printf '%s\n' "$pub" > "$tmpd/k.pub" || { rm -rf "$tmpd"; return 2; }
        out="$(openssl pkeyutl -verify -pubin -inkey "$tmpd/k.pub" -rawin \
                -in "$sums" -sigfile "$sig" 2>&1 || true)"
        if printf '%s' "$out" | grep -qi 'Verified Successfully'; then
            rm -rf "$tmpd"; return 0
        elif printf '%s' "$out" | grep -qi 'Verification Failure'; then
            saw_fail=1
        fi
    done
    rm -rf "$tmpd"
    [ "$saw_fail" -eq 1 ] && return 1 || return 2
}

PORT_DEFAULT=8787
INSTALL_DIR="${HOME}/.local/opt/couchside"
ETC_DIR="/etc/couchside"
TOKEN_FILE="${ETC_DIR}/token"
# Agent-MUTATED state (TV pairings, launcher edits) lives in a user-owned state
# dir, NOT the root-owned ETC_DIR. The agent runs as the desktop user and writes
# config atomically (temp file in the dir + os.replace), so the dir must be
# user-writable — but ETC_DIR must stay root-owned to protect the sudo-granted
# couchside-journal wrapper (a user-writable ETC_DIR = replace the wrapper = root
# code via the sudoers grant). Splitting them keeps both invariants.
STATE_DIR="/var/lib/couchside"
CONFIG_FILE="${STATE_DIR}/config.json"
# Fixed-argument, root-owned wrapper for system-journal reads. The sudoers rule
# grants ONLY this script (no wildcards); it validates its inputs and calls
# journalctl with a locked-down option set, so --file/--directory can't be
# injected to read arbitrary files as root. Lives in the root-owned ETC_DIR so
# the desktop user can execute but never modify it.
JOURNAL_WRAPPER="${ETC_DIR}/couchside-journal"
# Fixed-argument, root-owned wrapper that updates SYSTEM flatpaks. Installed
# ALWAYS (it is inert on its own); it only does anything once the OPT-IN grant
# exists (`couchside allow-system-updates on`, sudoers file below). Root-owned in
# the root-owned ETC_DIR so the desktop user can execute but never modify it —
# modifiable would mean root-code injection via the grant.
FLATPAK_UPDATE_WRAPPER="${ETC_DIR}/couchside-flatpak-update"
# Same idea for the atomic OS updater (rpm-ostree / steamos-update).
OS_UPDATE_WRAPPER="${ETC_DIR}/couchside-os-update"
# Opt-in sudoers grant for the flatpak (and, later, OS) update wrappers. A
# SEPARATE file from SUDOERS_FILE so the opt-in is one file to add/remove and the
# always-on core grants are never touched. zz-couchside-updates sorts after
# zz-couchside; both are ours and grant disjoint commands, so order is moot
# between them (see the zz- note below for why it must beat foreign files).
UPDATES_SUDOERS_FILE="/etc/sudoers.d/zz-couchside-updates"
# zz- prefix is LOAD-BEARING: sudoers.d files apply in lexical order and
# sudoers is last-match-wins, so a distro/user "wheel" file ("(ALL) ALL",
# password required) sorting AFTER ours silently shadowed every NOPASSWD grant
# on a real box for three days — the rules were visible in `sudo -l` and dead
# in practice. zz- sorts after any conventional file name, making our
# fixed-argument grants the last (winning) match for exactly their commands.
SUDOERS_FILE="/etc/sudoers.d/zz-couchside"
SUDOERS_FILE_LEGACY="/etc/sudoers.d/couchside"
UNIT_DST="/etc/systemd/system/couchside.service"

# Decky Loader's plugin directory (root-owned). The optional Game Mode panel is
# installed here when Decky is present, and removed from here on --uninstall.
DECKY_PLUGINS="${HOME}/homebrew/plugins"
DECKY_PLUGIN_DIR="${DECKY_PLUGINS}/Couchside"
# Checksum of the plugin tarball we last installed. Lets an update skip the
# rm/extract/restart when the panel is already this exact build — restarting
# plugin_loader restarts DECKY ITSELF, reloading every OTHER plugin the user
# has, so it must not happen for no reason (KI-037).
DECKY_STAMP="/etc/couchside/decky-plugin.sha256"
# The owner's "no Couchside panel in Decky on this box" choice, PERSISTED.
# Written by --no-decky, or when this installer finds the panel IT installed
# (DECKY_STAMP present) gone from Decky's plugin dir while Decky Loader is still
# installed -- i.e. the owner removed it from Decky's own Settings > Plugins
# list. Removing it there is otherwise harmless (the plugin has no _uninstall;
# couchside.service keeps running), but every plain run used to put it straight
# back and re-do the dormant hand-off to it -- including `couchside update` and
# the app's update button, which pass no flags. While this file exists every run
# skips the panel and runs couchside.service STANDALONE. --decky removes it.
# Lives in the user-owned STATE_DIR, NOT /etc/couchside: a SteamOS update has
# been observed to drop /etc/couchside wholesale while /var/lib/couchside
# survived (KI-088), and losing THIS file would silently reinstall the panel on
# the next update. Presence is the whole gate; the text inside is for a human.
DECKY_PANEL_OFF="${STATE_DIR}/no-decky-panel"
# What actually proves Decky Loader is INSTALLED. Its own uninstaller removes
# the unit and homebrew/services/PluginLoader but LEAVES homebrew/plugins behind
# (see decky-loader dist/uninstall.sh), so `[ -d "$DECKY_PLUGINS" ]` reports a
# box that has uninstalled Decky as still having it. That is not cosmetic: the
# co-existence branch then leaves couchside.service DORMANT and hands the agent
# to a plugin that can never load, so the box ends up with no running agent at
# all. The agent gates the same decision on the unit file for this reason.
DECKY_UNIT="/etc/systemd/system/plugin_loader.service"
DECKY_LOADER="${HOME}/homebrew/services/PluginLoader"

decky_installed() {
    [ -f "$DECKY_UNIT" ] || [ -e "$DECKY_LOADER" ]
}

# Record the owner's panel opt-out (see DECKY_PANEL_OFF). Written as the desktop
# user into the user-owned STATE_DIR (section e0 chowns it on every run). Never
# fatal: a failed write is reported and this run still skips the panel.
decky_panel_mark_off() { # $1 = how the owner turned it off (for the human reading the file)
    if { printf '%s\n' \
            "# Written by install.sh: the Couchside panel for Decky Loader is OFF on this box" \
            "# ($1). couchside.service runs on its own and updates will not reinstall" \
            "# the panel. Turn it back on with:" \
            "#   curl -fsSL https://couchside.tv/install.sh | bash -s -- --decky" \
            > "$DECKY_PANEL_OFF"; } 2>/dev/null; then
        return 0
    fi
    note "couldn't save that choice to $DECKY_PANEL_OFF; this run still skips the panel."
    return 0
}

# Decide ONCE per run whether this install manages the Couchside Decky panel
# (DECKY_PANEL=1: install/refresh it and hand the agent to the plugin, when Decky
# Loader is installed) or runs couchside.service standalone (DECKY_PANEL=0).
# First match wins:
#   --decky           opt back in: drop the marker, and drop the stamp when the
#                     panel is not on disk (else a reinstall that fails -- e.g.
#                     offline -- would read as "removed" on the next run and
#                     silently opt the owner back out) -> 1
#   --no-decky        persist the opt-out -> 0
#   marker present    the owner already chose -> 0
#   Decky installed + stamp present + panel dir gone
#                     we installed it and the owner removed it in Decky: record
#                     that and do NOT reinstall it -> 0
#   anything else     today's behaviour -> 1. That includes stamp AND panel both
#                     absent, which is "never installed" OR "removed, then
#                     /etc/couchside was lost" (KI-088) and cannot be told apart.
# Only a box WITH Decky Loader can have had the panel removed through it, so the
# removal inference is gated on decky_installed; the flags persist regardless.
decky_panel_resolve() {
    DECKY_PANEL=1
    if [ "${DECKY_OPTIN:-0}" -eq 1 ]; then
        sudo rm -f "$DECKY_PANEL_OFF" 2>/dev/null || true
        if ! sudo test -d "$DECKY_PLUGIN_DIR"; then
            sudo rm -f "$DECKY_STAMP" 2>/dev/null || true
        fi
        if sudo test -e "$DECKY_PANEL_OFF"; then
            note "--decky: couldn't remove $DECKY_PANEL_OFF; later updates will still skip the panel."
        elif decky_installed; then
            note "--decky: the Couchside panel for Decky Loader is ON for this box again."
        else
            note "--decky: panel ON, but Decky Loader isn't installed; it is added on the first run after it is."
        fi
        return 0
    fi
    local why=""
    if [ "${NO_DECKY:-0}" -eq 1 ]; then
        DECKY_PANEL=0
        decky_panel_mark_off "you ran install.sh --no-decky"
        why="--no-decky: Couchside panel for Decky Loader OFF, and remembered for later updates."
    elif sudo test -e "$DECKY_PANEL_OFF"; then
        DECKY_PANEL=0
        # Stay quiet about a Decky panel on a box that has no Decky.
        decky_installed || return 0
        why="Couchside panel for Decky Loader: OFF on this box (you chose that earlier)."
    elif decky_installed && sudo test -s "$DECKY_STAMP" && ! sudo test -d "$DECKY_PLUGIN_DIR"; then
        DECKY_PANEL=0
        decky_panel_mark_off "you removed the Couchside plugin in Decky Loader"
        why="The Couchside panel was removed from Decky Loader, so it will NOT be reinstalled."
    else
        return 0
    fi
    note "$why"
    note "couchside.service runs on its own (choice saved in $DECKY_PANEL_OFF)."
    if sudo test -d "$DECKY_PLUGIN_DIR"; then
        note "The panel is still in Decky's plugin list and will no longer be updated from"
        note "here: remove it in Decky > Settings > Plugins, or re-run with --decky to keep it."
    fi
    note "Want the panel back?  curl -fsSL https://couchside.tv/install.sh | bash -s -- --decky"
    return 0
}

# Decky Loader MANAGER (agent 2.9.105+, project_decky-manager.md §4): the
# phone can install / repair / uninstall Decky Loader itself, but ONLY through
# this fixed, root-owned wrapper, started as a pinned systemd oneshot template
# instance (couchside-decky-loader@install|uninstall). Installed ALWAYS in
# section (f1c) and inert on its own, exactly like the update wrappers above;
# nothing runs until the owner writes the opt-in marker with
# `couchside allow-decky on`, which is also what the unit's
# ConditionPathExists= and the wrapper's own first check look for. The helper
# (agent/couchside-helper.py, verb decky.loader) hardcodes DECKY_WRAP and
# DECKY_MARKER — keep them in step.
DECKY_WRAP="${ETC_DIR}/couchside-decky-loader"
DECKY_UNIT_TMPL="/etc/systemd/system/couchside-decky-loader@.service"
DECKY_MARKER="${ETC_DIR}/allow-decky"
# Written when the owner answers "n" to the one-time install-time offer, so a
# re-run (or the app-driven update) never nags. `allow-decky on` removes it.
DECKY_DECLINED="${ETC_DIR}/decky-optin-declined"
# Opt-in grant: two EXACT systemctl argvs starting the two unit instances.
# The wrapper itself gets no grant, so the grant cannot run it with other
# arguments. Separate file, like zz-couchside-updates, so it is one file to
# add/remove and the always-on core grants are never touched.
DECKY_SUDOERS_FILE="/etc/sudoers.d/zz-couchside-decky"

# Pairing-QR launcher: a script that opens http://localhost:PORT/pair full-screen
# on the box's own display, plus a .desktop entry to add it to Steam (Game Mode).
PAIR_SCRIPT="${INSTALL_DIR}/couchside-pair"
PAIR_DESKTOP="${HOME}/.local/share/applications/couchside-pair.desktop"

# Prior installs to migrate FROM, oldest first. The chain is:
#   rescue-agent  ->  couchpilot  ->  couchside
# Each entry is "etc_dir|unit|sudoers"; the migration step below retires every
# one it finds, copying the first token it sees into TOKEN_FILE (so paired
# phones keep working) and disabling/removing the old unit + sudoers rule.
OLD_INSTALLS=(
    "/etc/rescue-agent|rescue-agent.service|/etc/sudoers.d/rescue-agent"
    "/etc/couchpilot|couchpilot.service|/etc/sudoers.d/couchpilot"
)

NO_SUDOERS=0
UNINSTALL=0
NO_DECKY=0
DECKY_OPTIN=0   # --decky: undo a persisted panel opt-out (see DECKY_PANEL_OFF)
DECKY_PANEL=1   # resolved once per run by decky_panel_resolve
NO_OPEN=0
OFFER_CONTROLLER=0
SHOW_TOKEN=0
FRESH_TOKEN=0   # flipped to 1 only on a truly fresh token mint (see below)

usage() {
    cat <<'USAGE'
Couchside box agent installer. Run ON the box as your desktop user.

Usage: install.sh [--no-sudoers] [--no-decky|--decky] [--screensaver] [--no-screensaver] [--no-open] [--uninstall] [--help]

  (no flags)        install/upgrade the agent (idempotent, safe to re-run)
  --no-sudoers      skip installing /etc/sudoers.d/couchside (high-danger
                    actions and system journal reads will fail without it)
  --no-decky        turn the Decky Loader Game Mode panel OFF for this box and
                    remember it (saved in /var/lib/couchside/no-decky-panel):
                    couchside.service runs on its own, and later plain runs
                    (couchside update, the app's update button) keep it off.
                    Removing Couchside in Decky's Settings > Plugins does the
                    same: the next run notices and remembers it.
                    With --uninstall: leave the panel in place.
  --decky           turn the panel back ON (undoes --no-decky or a removal)
  --screensaver     install the Couchside screensaver add-on without asking
  --no-screensaver  skip the Couchside screensaver add-on
  --themes          enable the optional SteamOS themes add-on
  --no-themes       disable themes and restore the normal Steam home
  --player          install the Couchside Player add-on (EXPERIMENTAL)
  --no-player       skip the Couchside Player add-on
  --virtual-controller=[USER@]HOST
                    set up the SteamOS or Bazzite beta over SSH from the
                    handheld. Run separately after installing Couchside.
  --offer-controller  offer the Steam shortcut even on an existing handheld install
  --no-open         skip opening the pairing tutorial or controller on first install
  --show-token      print the bearer token and pairing link as plain text in
                    the closing banner (KI-022: by default only the QR is
                    shown, so the secret doesn't persist in scrollback,
                    screenshots, or screen shares)
  --uninstall       remove the agent (asks before deleting the token/sudoers)
  --help            this text

On supported handhelds the first interactive install offers a Virtual
Controller (Beta) Steam shortcut. To add it later, run
couchside virtual-controller --handheld

When a release includes Couchside Portal (Beta), select each supported
SteamOS device in the Couchside app and open Setup → Prefs → General → Couchside Portal
(Setup → Add-ons in version 2.9.92). Portal downloads
after you approve the installation. To check availability, run couchside portal status.

The Couchside Player add-on (EXPERIMENTAL: streaming services on the TV, driven
from your phone) is asked about on a terminal and, when it cannot ask, is left
exactly as it already is — never added silently. Set COUCHSIDE_PLAYER=1/0 (or
the flags above) to decide up front.

The screensaver add-on (Apple-TV-style aerials as a Game Mode tile) is asked
about interactively; set COUCHSIDE_SCREENSAVER=1/0 (or the flags above) to
answer non-interactively. Piped installs (curl | bash) default to installing it.
USAGE
}

# This path is also installed alongside the CLI, with the same pinned keys.
# Only explicit opt-in fetches the controller. Keep this SSH path separate
# from the local Steam shortcut, which doesn't need receiver login details.
virtual_controller_setup() (
    set -euo pipefail
    umask 077
    if [ "$#" -ne 1 ] || [[ "$1" == root@* ]] ||
       ! [[ "$1" =~ ^([a-zA-Z_][a-zA-Z0-9_.-]{0,31}@)?[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$ ]]; then
        echo "Usage: couchside virtual-controller [USER@]HOST  (receiver login and hostname or IPv4 address)" >&2
        exit 2
    fi
    if [ "$(id -u)" = 0 ] || [ ! -f "$HOME/.local/opt/couchside/couchsided.py" ]; then
        echo "Run as the handheld's desktop user after installing Couchside on both devices." >&2
        exit 1
    fi
    local tmp asset=Couchside-Virtual-Controller.tar.gz
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    echo "Checking the signed Couchside Virtual Controller (Beta)..."
    curl -fsSL --max-time 45 "$AGENT_BASE/SHA256SUMS" -o "$tmp/SHA256SUMS"
    curl -fsSL --max-time 45 "$AGENT_BASE/SHA256SUMS.sig" -o "$tmp/SHA256SUMS.sig"
    if ! verify_release_sig "$tmp/SHA256SUMS" "$tmp/SHA256SUMS.sig"; then
        echo "Cannot verify the controller release with the trusted keys. Setup stopped." >&2
        exit 1
    fi
    curl -fsSL --max-time 45 "$AGENT_BASE/$asset" -o "$tmp/$asset"
    (
        cd "$tmp"
        awk -v f="$asset" 'NF == 2 && $2 == f && length($1) == 64 && $1 ~ /^[a-f0-9]+$/ {
            print $1 "  " f; n++
        } END { exit (n != 1) }' SHA256SUMS > controller.sha256 &&
            sha256sum -c controller.sha256
    ) || { echo "Missing or invalid signed controller checksum. Setup stopped." >&2; exit 1; }
    tar -xzf "$tmp/$asset" -C "$tmp" --no-same-owner
    python3 -B "$tmp/virtual-controller/install.py" --local-handheld "$1"
)

if [[ "${1:-}" == --virtual-controller=* ]]; then
    [ "$#" = 1 ] || { echo "Run --virtual-controller=HOST on its own." >&2; exit 2; }
    virtual_controller_setup "${1#*=}" </dev/tty
    exit 0
fi

for arg in "$@"; do
    case "$arg" in
        --no-sudoers)     NO_SUDOERS=1 ;;
        --no-decky)       NO_DECKY=1 ;;
        --decky)          DECKY_OPTIN=1 ;;
        --screensaver)    COUCHSIDE_SCREENSAVER=1 ;;
        --no-screensaver) COUCHSIDE_SCREENSAVER=0 ;;
        --themes)         COUCHSIDE_THEMES=1 ;;
        --no-themes)      COUCHSIDE_THEMES=0 ;;
        --player)         COUCHSIDE_PLAYER=1 ;;
        --no-player)      COUCHSIDE_PLAYER=0 ;;
        --no-open)        NO_OPEN=1 ;;
        --offer-controller) OFFER_CONTROLLER=1 ;;
        --show-token)     SHOW_TOKEN=1 ;;
        --uninstall)      UNINSTALL=1 ;;
        --help|-h)        usage; exit 0 ;;
        *) echo "error: unknown flag: $arg" >&2; usage >&2; exit 2 ;;
    esac
done
# Reject rather than guess which one was meant.
if [ "$NO_DECKY" -eq 1 ] && [ "$DECKY_OPTIN" -eq 1 ]; then
    echo "error: --decky and --no-decky contradict each other; pass one" >&2
    exit 2
fi
# WANT_SCREENSAVER is resolved below, once ask_yn is defined (see the gate).

say()  { echo "==> $*"; }
note() { echo "    $*"; }
die()  { echo "error: $*" >&2; exit 1; }

installer_has_tty() {
    # /dev/tty can be readable even when a phone update has no terminal.
    { true </dev/tty; } 2>/dev/null
}

ask_yn() {
    # ask_yn "question" -> returns 0 for yes. Reads from the tty so it works
    # even when the script itself came in on stdin (curl | bash).
    local reply
    if installer_has_tty; then
        read -r -p "$1 [y/N] " reply < /dev/tty || reply=""
    else
        reply=""  # non-interactive: default to "no" (keep the files)
    fi
    [[ "$reply" == [yY]* ]]
}

deregister_steam_shortcut() {
    # Remove the "Couchside — Pair Phone" tile from every Steam account's
    # shortcuts.vdf (symmetric with register_steam_shortcut, used on --uninstall).
    # If a pristine .couchside-bak backup exists, restore it verbatim; otherwise
    # surgically drop our entry and reserialize. Steam only reads shortcuts.vdf at
    # startup and rewrites it on exit, so edits while Steam runs are lost — note
    # that and continue (best-effort, never fatal).
    local steamroot=""
    for d in "$HOME/.local/share/Steam" "$HOME/.steam/steam" \
             "$HOME/.var/app/com.valvesoftware.Steam/data/Steam"; do
        [ -d "$d/userdata" ] && { steamroot="$(cd "$d" && pwd -P)"; break; }
    done
    if [ -z "$steamroot" ]; then
        return 0
    fi
    if pgrep -x steam >/dev/null 2>&1; then
        note "Steam is running; it rewrites shortcuts.vdf on exit. Close Steam and"
        note "re-run --uninstall if the 'Couchside — Pair Phone' tile lingers."
    fi

    STEAMROOT="$steamroot" python3 - <<'PYVDF'
# Remove our non-Steam shortcut from shortcuts.vdf (binary VDF, pure stdlib).
# Prefer restoring the pristine .couchside-bak; else drop our entry in place.
import os, struct

APPNAME = "Couchside — Pair Phone"
STEAMROOT = os.environ["STEAMROOT"]


def parse_map(buf, pos):
    out = {}
    while True:
        t = buf[pos]; pos += 1
        if t == 0x08:
            return out, pos
        end = buf.index(b"\x00", pos)
        key = buf[pos:end].decode("utf-8", "replace"); pos = end + 1
        if t == 0x00:
            val, pos = parse_map(buf, pos)
        elif t == 0x01:
            end = buf.index(b"\x00", pos)
            val = buf[pos:end].decode("utf-8", "replace"); pos = end + 1
        elif t == 0x02:
            val = struct.unpack_from("<i", buf, pos)[0]; pos += 4
        else:
            raise ValueError("unknown VDF field type 0x%02x" % t)
        out[key] = val


def ser_map(m):
    out = bytearray()
    for k, v in m.items():
        kb = k.encode("utf-8")
        if isinstance(v, dict):
            out += b"\x00" + kb + b"\x00" + ser_map(v)
        elif isinstance(v, int):
            out += b"\x02" + kb + b"\x00" + struct.pack("<i", v)
        else:
            out += b"\x01" + kb + b"\x00" + str(v).encode("utf-8") + b"\x00"
    out += b"\x08"
    return bytes(out)


def is_ours(entry):
    if not isinstance(entry, dict):
        return False
    name = entry.get("AppName", entry.get("appname", ""))
    return isinstance(name, str) and name.strip().lower() == APPNAME.strip().lower()


udir = os.path.join(STEAMROOT, "userdata")
if not os.path.isdir(udir):
    raise SystemExit(0)
for acct in sorted(os.listdir(udir)):
    if not acct.isdigit() or acct == "0":
        continue
    cfg = os.path.join(udir, acct, "config")
    path = os.path.join(cfg, "shortcuts.vdf")
    bak = path + ".couchside-bak"
    if not os.path.exists(path):
        continue
    # Surgically remove ONLY our entry and reserialize. Do NOT restore the
    # pristine .couchside-bak verbatim as the preferred path: Steam rewrites
    # shortcuts.vdf on exit, so the backup lacks any non-Steam tiles the user
    # added AFTER install — restoring it would silently wipe them. The backup is
    # kept only as a last-resort fallback when the live file can't be parsed.
    with open(path, "rb") as f:
        buf = f.read()
    root = None
    try:
        root, _ = parse_map(buf, 0)
    except Exception as e:
        print("    ! %s: could not parse (%s)" % (path, e))
    # Edit in place only if we parsed it AND can reproduce it byte-for-byte.
    if root is not None and isinstance(root.get("shortcuts"), dict) and ser_map(root) == buf:
        shortcuts = root["shortcuts"]
        ours = [k for k, v in shortcuts.items() if is_ours(v)]
        if ours:
            for k in ours:
                del shortcuts[k]
            # Renumber remaining entries to keep the 0..N-1 index Steam expects.
            kept = [shortcuts[k] for k in sorted(shortcuts, key=lambda x: int(x)
                                                 if x.isdigit() else 1 << 30)]
            root["shortcuts"] = {str(i): v for i, v in enumerate(kept)}
            tmp = path + ".couchside-tmp"
            with open(tmp, "wb") as f:
                f.write(ser_map(root))
            os.replace(tmp, path)
            print("    - account %s: removed the Couchside tile" % acct)
    elif os.path.exists(bak):
        # Live file unparseable/unreproducible: fall back to the pristine backup.
        tmp = path + ".couchside-tmp"
        with open(bak, "rb") as bf, open(tmp, "wb") as tf:
            tf.write(bf.read())
        os.replace(tmp, path)
        print("    = account %s: unparseable live file; restored pre-Couchside backup" % acct)
    else:
        print("    ! %s: could not edit and no backup, leaving it alone" % path)
        continue
    # The pristine backup has served its purpose; drop it so a later reinstall
    # re-captures a fresh one.
    if os.path.exists(bak):
        try:
            os.remove(bak)
        except OSError:
            pass
PYVDF
}

# ---------------------------------------------------------------------------
# (a) Preflight checks
# ---------------------------------------------------------------------------
if [ "$(id -u)" -eq 0 ]; then
    die "do not run this as root. Run it as your normal desktop user (deck,
       bazzite, ...). The agent runs as that user and the script uses sudo
       only for the few steps that need it."
fi
# The ONLY dependency the installer needs the user to provide. Preinstalled on
# SteamOS, Bazzite and CachyOS; the hint names the package manager THIS box
# actually has rather than assuming a distro (detected by presence, which is
# what decides whether the command will work — os-release names would not).
if ! command -v python3 >/dev/null 2>&1; then
    PYHINT="install python3 with your package manager and re-run"
    if command -v pacman >/dev/null 2>&1; then PYHINT="sudo pacman -S python"
    elif command -v dnf >/dev/null 2>&1; then PYHINT="sudo dnf install python3"
    elif command -v apt-get >/dev/null 2>&1; then PYHINT="sudo apt install python3"
    elif command -v zypper >/dev/null 2>&1; then PYHINT="sudo zypper install python3"
    fi
    die "python3 not found. Couchside needs python3. Fix: $PYHINT — then re-run."
fi
command -v systemctl >/dev/null 2>&1 || die "systemctl not found: Couchside requires a systemd distro."

USER_NAME="$(id -un)"
USER_UID="$(id -u)"

# Heads-up for the Steam Deck's most common snag: a fresh Deck's "deck" user
# has no password, so sudo can't authenticate until one is set.
if ! sudo -n true 2>/dev/null; then
    note "The next steps use sudo and will prompt for your password."
    note "On a fresh Steam Deck the 'deck' user has NO password yet. If sudo"
    note "rejects you, run 'passwd' to set one, then re-run this installer."
fi

# Bazzite already grants the active seat UHID access through its Sunshine
# rule, but its static /dev/uhid can exist before the driver has registered.
# Load the driver only. Never grant access ourselves or unload a shared module.
_cs_bazzite_uhid() {
    local conf=/etc/modules-load.d/couchside-uhid.conf
    local marker='# Managed by Couchside Virtual Controller'
    local rules=60-sunshine-ublue.rules dir managed=0
    if [ "$1" = install ]; then
        grep -Eq "^ID=(bazzite|'bazzite'|\"bazzite\")$" /etc/os-release 2>/dev/null || return 0
        # Leave a masked or replaced distribution rule to the administrator.
        for dir in /etc /run /usr/local/lib; do
            [ ! -e "$dir/udev/rules.d/$rules" ] && [ ! -L "$dir/udev/rules.d/$rules" ] || return 0
        done
        grep -Fxq 'KERNEL=="uhid", TAG+="uaccess"' "/usr/lib/udev/rules.d/$rules" 2>/dev/null || return 0
        # Do not shadow a boot policy supplied by the OS or an administrator.
        for dir in /run /usr/local/lib /usr/lib; do
            [ ! -e "$dir/modules-load.d/couchside-uhid.conf" ] &&
                [ ! -L "$dir/modules-load.d/couchside-uhid.conf" ] || return 0
        done
    elif [ "$1" != remove ]; then
        return 1
    fi
    [ ! -L /etc/modules-load.d ] || return 0
    if [ -e "$conf" ] || [ -L "$conf" ]; then
        if [ ! -L "$conf" ] && [ -f "$conf" ] &&
           [ "$(stat -c '%u:%g:%h' "$conf" 2>/dev/null)" = 0:0:1 ] &&
           printf '%s\n' "$marker" uhid | cmp -s - "$conf"; then
            managed=1
        else
            note "Keeping the existing $conf."
            return 0
        fi
    fi
    if [ "$1" = remove ]; then
        if [ "$managed" -eq 1 ]; then
            sudo /usr/bin/unlink "$conf" || note "Could not remove $conf."
        fi
        return 0
    fi
    # Respect an explicit opt-out even when another program already loaded
    # UHID. A blacklist can make modprobe return success without registering it.
    if ! /usr/bin/modprobe -c 2>/dev/null |
            awk '($1 == "blacklist" || $1 == "install") && $2 == "uhid" {blocked = 1} END {exit blocked}' ||
       ! sudo /usr/bin/modprobe --use-blacklist uhid 2>/dev/null ||
       ! grep -Fxq '10:239' /sys/class/misc/uhid/dev 2>/dev/null; then
        note "UHID unavailable. Virtual Controller can still use standard gamepad mode."
        return 0
    fi
    if [ "$managed" -eq 0 ]; then
        # Exclusive creation also refuses a dangling symlink.
        printf '%s\n' "$marker" uhid | (umask 022; sudo /usr/bin/dd "of=$conf" conv=excl status=none) ||
            note "UHID loaded for this boot. Could not save $conf."
    fi
}

# ---------------------------------------------------------------------------
# --uninstall
# ---------------------------------------------------------------------------
if [ "$UNINSTALL" -eq 1 ]; then
    # The private Portal receiver runs independently of the system agent.
    # Never remove its executable while the launcher or a stream is active.
    PORTAL_DIR="$INSTALL_DIR/portal-beta/installed"
    PORTAL_UNIT="$HOME/.config/systemd/user/couchside-deck.service"
    # Startup hooks live outside the install tree. Remove only owned hooks,
    # even when the optional runtime is absent, before deleting their helper.
    if [ ! -e "$INSTALL_DIR/portal_startup.py" ]; then
        for hook in "$HOME"/.config/systemd/user/{,gamescope-session.target.wants/}couchside-portal-{prepare,finish}.service \
                    /run/user/1000/systemd/user/gamescope-session.service.d/99-couchside-portal-boot.conf; do
            [ ! -e "$hook" ] && [ ! -L "$hook" ] ||
                die "Portal startup settings need their helper. Update Couchside before uninstalling."
        done
    fi
    if [ -f "$PORTAL_DIR/portal-addon.json" ] || [ -e "$INSTALL_DIR/portal_startup.py" ] ||
       [ -L "$INSTALL_DIR/portal_startup.py" ]; then
        [ ! -L "$INSTALL_DIR" ] && [ ! -L "$INSTALL_DIR/portal-beta" ] && [ ! -L "$PORTAL_DIR" ] &&
            [ ! -L "$PORTAL_DIR/launcher.lock" ] && [ ! -L "$INSTALL_DIR/portal-beta/addon.lock" ] ||
            die "Unexpected Portal installation path. Kept the installation."
        exec 8>>"$INSTALL_DIR/portal-beta/addon.lock"
        flock -n 8 || die "Wait for the Portal update to finish."
        if [ -f "$PORTAL_DIR/portal-addon.json" ]; then
            exec 9>>"$PORTAL_DIR/launcher.lock"
            flock -n 9 || die "Close Portal before removing Couchside."
            PORTAL_STREAMS="$(ss -Htn state established '( sport = :19781 or dport = :19781 or sport = :19782 or dport = :19782 )')" ||
                die "Could not check active Portal connections."
            [ -z "$PORTAL_STREAMS" ] || die "Disconnect Portal before removing Couchside."
            if [ -e "$PORTAL_UNIT" ] || [ -L "$PORTAL_UNIT" ]; then
                [ -f "$PORTAL_UNIT" ] && [ ! -L "$PORTAL_UNIT" ] &&
                    cmp -s "$PORTAL_UNIT" "$PORTAL_DIR/couchside-deck.service" ||
                    die "The Portal service has local changes. Kept the installation."
            fi
        fi
        if [ -e "$INSTALL_DIR/portal_startup.py" ] || [ -L "$INSTALL_DIR/portal_startup.py" ]; then
            [ -f "$INSTALL_DIR/portal_startup.py" ] && [ ! -L "$INSTALL_DIR/portal_startup.py" ] &&
                [ -O "$INSTALL_DIR/portal_startup.py" ] ||
                die "Unexpected Portal startup helper. Kept the installation."
            /usr/bin/python3 -IB "$INSTALL_DIR/portal_startup.py" disable >/dev/null ||
                die "Could not safely remove Portal startup settings. Kept the installation."
        fi
        if [ -f "$PORTAL_DIR/portal-addon.json" ]; then
            if [ -e "$PORTAL_UNIT" ]; then
                systemctl --user disable --now couchside-deck.service ||
                    die "Could not stop the Portal receiver. Kept the installation."
                rm -f "$PORTAL_UNIT"
                systemctl --user daemon-reload
            fi
            if [ -f "$INSTALL_DIR/portal_shortcut.py" ] && [ ! -L "$INSTALL_DIR/portal_shortcut.py" ]; then
                /usr/bin/python3 -IB "$INSTALL_DIR/portal_shortcut.py" remove >/dev/null ||
                    note "Keeping a customized Couchside Portal desktop entry."
            fi
            note "Remove the Couchside Portal shortcut from Steam if it remains in your library."
        fi
    fi
    # Remove the receiver before deleting its service executable. Keep the
    # pairing data for reinstall. Never run the add-on script as root.
    VC_DIR="$INSTALL_DIR/wifi-pad"
    if [ -f "$VC_DIR/couchside-wifi-pad.service" ] &&
       { [ -e "$HOME/.config/systemd/user/couchside-wifi-pad.service" ] ||
         [ -e /etc/udev/rules.d/70-couchside-wifi-pad.rules ]; }; then
        [ -x "$VC_DIR/disable-receiver.sh" ] && [ ! -L "$VC_DIR/disable-receiver.sh" ] ||
            die "Remove the Virtual Controller receiver before uninstalling Couchside."
        "$VC_DIR/disable-receiver.sh" || die "Could not remove the Virtual Controller receiver. Kept the installation."
    fi
    if [ -f "$VC_DIR/Wi-Fi Pad" ]; then
        rm -f "$HOME/.local/share/applications/couchside-virtual-controller.desktop"
        note "Remove the Couchside Virtual Controller shortcut in Steam if present."
    fi
    say "Uninstalling Couchside agent (sudo may prompt for your password)"
    sudo systemctl disable --now couchside.service 2>/dev/null || true
    sudo rm -f "$UNIT_DST"
    sudo systemctl daemon-reload
    note "removed couchside.service"
    rm -rf "$INSTALL_DIR"
    note "removed $INSTALL_DIR (incl. the couchside-pair launcher script)"
    rm -f "${HOME}/.local/bin/couchside"
    note "removed the couchside command"
    rm -f "$PAIR_DESKTOP"
    note "removed $PAIR_DESKTOP"
    # Symmetric with install: pull the "Couchside — Pair Phone" tile out of every
    # Steam account's shortcuts.vdf so uninstall doesn't leave a dead tile.
    deregister_steam_shortcut || note "couldn't clean the Steam tile (skipping)"
    sudo rm -f /etc/systemd/network/50-couchside-wol.link
    note "removed the Wake-on-LAN .link file"
    # Drop the journal wrapper explicitly so a KEPT $ETC_DIR doesn't retain it.
    sudo rm -f "$JOURNAL_WRAPPER" "$FLATPAK_UPDATE_WRAPPER" "$OS_UPDATE_WRAPPER"
    # The privileged helper (agent >= 2.9.69): the ONLY root process we
    # install, so leaving any of it behind on uninstall is worse than leaving
    # a wrapper — a root-run unit pointing at a binary we no longer maintain.
    # Disable the units first (the socket owns /run/couchside), then remove
    # binary + units together; absent files make every step a no-op, so this
    # is safe on boxes that never had the helper.
    sudo systemctl disable --now couchside-helper.socket couchside-helper.service 2>/dev/null || true
    sudo rm -f /etc/systemd/system/couchside-helper.socket \
               /etc/systemd/system/couchside-helper.service \
               /usr/local/libexec/couchside-helper.py
    # The SteamOS fallback tree (KI-092) and the old pre-KI-092 location. The
    # old one sits in $STATE_DIR, which is only purged when the owner also
    # removes $ETC_DIR below -- drop it here so a kept state dir never retains
    # a root file a root unit once ran.
    sudo rm -rf /var/lib/couchside-root /var/lib/couchside/libexec
    # The Decky Loader MANAGER pieces (agent 2.9.105+): stop a run in flight
    # (its EXIT trap rolls the box back to the previous loader), then drop the
    # wrapper, the unit template, the opt-in marker + declined stamp + grant,
    # the run-state files and the user-side caches. Decky Loader ITSELF — the
    # unit, ~/homebrew, its plugins — is the user's and is deliberately left
    # alone: uninstalling Couchside must never uninstall their Decky.
    sudo systemctl stop couchside-decky-loader@install.service \
                        couchside-decky-loader@uninstall.service 2>/dev/null || true
    sudo rm -f "$DECKY_WRAP" "$DECKY_UNIT_TMPL" "$DECKY_MARKER" "$DECKY_DECLINED" \
               "$DECKY_SUDOERS_FILE" \
               /run/couchside/decky-loader.lock /run/couchside/decky-loader.log \
               /run/couchside/decky-loader.result
    rm -rf "${HOME}/.cache/couchside/decky-icons" "${HOME}/.cache/couchside/decky-job.json"
    note "removed the Decky Loader manager (wrapper, unit template, opt-in); Decky Loader itself is untouched"
    # Couchside-Ports opt-in marker + install transcript. Installed ports
    # (~/Applications/...) are left in place — each has its own uninstaller.
    sudo rm -f /etc/couchside/allow-ports 2>/dev/null || true
    rm -f "${HOME}/.cache/couchside/ports-install.log"
    sudo rm -rf /run/couchside
    # The block above runs after the earlier daemon-reload, so reload again or
    # systemd keeps ghost helper units until the next boot.
    sudo systemctl daemon-reload
    note "removed the privileged helper (binary, units, socket dir)"
    sudo rm -f /etc/udev/rules.d/99-couchside-uinput.rules \
               /etc/udev/rules.d/99-couchside-rtc.rules \
               /etc/udev/rules.d/99-couchside-cec.rules \
               /etc/udev/rules.d/99-couchside-openpuck.rules \
               /etc/udev/rules.d/99-couchside-usb-wake-*.rules \
               /etc/modules-load.d/couchside-uinput.conf
    _cs_bazzite_uhid remove
    sudo rm -rf /etc/couchside/openpuck
    sudo udevadm control --reload-rules 2>/dev/null || true
    note "removed the udev/modules-load drop-ins"
    # The (g1) manifest describes an install that no longer exists; a kept
    # STATE_DIR must not carry it into a later, different install.
    sudo rm -f "$STATE_DIR/install-manifest"
    # (f4) SteamOS keep-list drop-in: nothing of ours left to keep. (If the
    # owner keeps $ETC_DIR below, the next SteamOS update drops it -- which is
    # what an uninstall asked for anyway.)
    sudo rm -f /etc/atomic-update.conf.d/couchside.conf
    if [ "$NO_DECKY" -eq 0 ] && sudo test -d "$DECKY_PLUGIN_DIR"; then
        sudo rm -rf "$DECKY_PLUGIN_DIR"
        sudo rm -f "$DECKY_STAMP"
        sudo systemctl restart plugin_loader.service 2>/dev/null || true
        note "removed the Decky Loader Game Mode panel"
    fi
    if sudo test -e "$ETC_DIR"; then
        if ask_yn "Remove $ETC_DIR (pairing token + config; phones will need re-pairing)?"; then
            sudo rm -rf "$ETC_DIR"
            note "removed $ETC_DIR"
            # The agent-mutated config (TV pairings) lives in STATE_DIR now —
            # remove it alongside, so a purge doesn't leave stale pairings.
            sudo rm -rf "$STATE_DIR" 2>/dev/null || true
            note "removed $STATE_DIR"
        else
            note "kept $ETC_DIR"
        fi
    fi
    if sudo test -e "$SUDOERS_FILE" || sudo test -e "$SUDOERS_FILE_LEGACY"; then
        if ask_yn "Remove sudoers rule $SUDOERS_FILE?"; then
            sudo rm -f "$SUDOERS_FILE" "$SUDOERS_FILE_LEGACY"
            note "removed $SUDOERS_FILE"
            sudo rm -f "$UPDATES_SUDOERS_FILE"
        else
            note "kept $SUDOERS_FILE"
        fi
    fi
    say "Couchside agent uninstalled."
    exit 0
fi

# ---------------------------------------------------------------------------
# (b) Get the agent files: local checkout, or fetch from GitHub
# ---------------------------------------------------------------------------
WORK_DIR="$(mktemp -d)"
_cs_cleanup() {
    rm -rf "$WORK_DIR"
    # Fail-safe against a stranded Decky box. On a Decky install we DISABLE the
    # standalone couchside.service for the plugin to own (see the service block),
    # then re-arm it later via the plugin or the h3 poll. If we reach this trap
    # with DECKY_OWNS_AGENT set but the service still not running — which includes
    # an install ABORTED by `set -e` between those two points — enable it now so
    # setup never ends with a box that has no agent to pair against. On the normal
    # path the service is already active here (plugin or h3 armed it) so this is a
    # no-op; the plugin's on-load takeover reconciles the version later regardless.
    if [ "${DECKY_OWNS_AGENT:-0}" -eq 1 ] \
        && ! systemctl is-active --quiet couchside.service 2>/dev/null; then
        sudo systemctl enable --now couchside.service >/dev/null 2>&1 || true
    fi
}
trap _cs_cleanup EXIT

# Fresh unattended installs default to the screensaver. A phone update
# preserves the existing choice. An explicit flag always wins.
WANT_SCREENSAVER=1
case "${COUCHSIDE_SCREENSAVER:-ask}" in
    1|yes|true|YES|TRUE)  WANT_SCREENSAVER=1 ;;
    0|no|false|NO|FALSE)  WANT_SCREENSAVER=0 ;;
    *) if installer_has_tty; then
           ask_yn "Install the Couchside screensaver add-on (Apple-TV-style aerials in Game Mode)?" \
               && WANT_SCREENSAVER=1 || WANT_SCREENSAVER=0
       elif [ -f "$INSTALL_DIR/couchsided.py" ] && [ ! -f "$INSTALL_DIR/$SCREENSAVER_DEST_NAME" ] \
            && [ ! -f "$INSTALL_DIR/$SCREENSAVER_DEST_LEGACY" ]; then
           WANT_SCREENSAVER=0
       fi ;;
esac

# --- Couchside Player add-on (EXPERIMENTAL) --------------------------------
# DELIBERATELY a different default policy from the screensaver above.
#
# The screensaver defaults to INSTALLED on a piped/non-interactive run. That is
# right for a finished add-on, but this one is experimental and most installs
# are `curl … | bash`, so the same default would silently opt in nearly
# everybody. Equally, defaulting to OFF would rip it back off every box that
# already chose it, on the next unattended update.
#
# So the rule is PRESERVE, never opt in silently: if the tile is already
# installed, keep it; if it is not and we cannot ask, leave it alone. A real
# terminal is asked. Explicit wins either way via --player / --no-player /
# COUCHSIDE_PLAYER.
PLAYER_INSTALL_DIR="${HOME}/.local/opt/couchside-player"
if [ -f "$PLAYER_INSTALL_DIR/$PLAYER_DEST_NAME" ]; then
    WANT_PLAYER=1        # already chosen on this box; an update must not drop it
else
    WANT_PLAYER=0
fi
case "${COUCHSIDE_PLAYER:-ask}" in
    1|yes|true|YES|TRUE)  WANT_PLAYER=1 ;;
    0|no|false|NO|FALSE)  WANT_PLAYER=0 ;;
    *) if installer_has_tty; then
           echo
           echo "  Couchside Player (EXPERIMENTAL add-on)"
           echo "  Puts Netflix, YouTube, Max, Hulu, Disney+ and more on the TV as"
           echo "  one Game Mode tile, driven from your phone: pick a service, send"
           echo "  it a link, or search without typing on the TV. Needs a browser"
           echo "  that can play protected video (Chrome); boxes without one are"
           echo "  unaffected."
           echo "  It is EARLY — expect rough edges while it is being finished, and"
           echo "  streaming sites still need the trackpad rather than the d-pad."
           echo "  You can add or remove it any time by re-running this installer."
           ask_yn "Install the Couchside Player add-on?" \
               && WANT_PLAYER=1 || WANT_PLAYER=0
       fi ;;
esac

# Opt-in remote-desktop module (couchside-portal.py): REFRESH its helper when
# an agent update runs, but ONLY on a box that already installed it — the base
# install NEVER opts a box in here (that stays scripts/portal-module.sh / the
# app's setup). This carries the module's own fixes to boxes that chose it,
# instead of stranding them on the helper version they first installed. PRESERVE,
# never opt in: presence of the installed helper is the whole gate.
REFRESH_PORTAL=0
if [ -f "$INSTALL_DIR/couchside-portal.py" ]; then
    REFRESH_PORTAL=1
fi

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]:-}" ]; then
    SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/agent/couchsided.py" ]; then
    say "Installing from local checkout: $SCRIPT_DIR"
    for cue in ignition deactivation deactivation-menu; do
        cp "$SCRIPT_DIR/agent/crimson-saber/$cue.wav" "$WORK_DIR/$cue.wav"
    done
    cp "$SCRIPT_DIR/agent/couchsided.py" "$WORK_DIR/couchsided.py"
    cp "$SCRIPT_DIR/agent/couchside.service" "$WORK_DIR/couchside.service"
    if [ -f "$SCRIPT_DIR/agent/controller_menu.py" ]; then
        cp "$SCRIPT_DIR/agent/controller_menu.py" "$WORK_DIR/controller_menu.py"
    fi
    # Optional QR helper: present in a checkout, harmless if not.
    [ -f "$SCRIPT_DIR/agent/qr.py" ] && cp "$SCRIPT_DIR/agent/qr.py" "$WORK_DIR/qr.py"
    # Privileged helper + its units. Optional as a SET: the (g2) block installs
    # only when all three are present, and the agent falls back to sudo when
    # the helper is absent — so a checkout that predates the helper installs
    # exactly as before.
    for f in couchside-helper.py couchside-helper.socket couchside-helper.service; do
        [ -f "$SCRIPT_DIR/agent/$f" ] && cp "$SCRIPT_DIR/agent/$f" "$WORK_DIR/$f"
    done
    # Remote-desktop module helper + unit — ONLY when already installed (refresh).
    if [ "$REFRESH_PORTAL" = 1 ]; then
        for f in couchside-portal.py couchside-portal.service; do
            [ -f "$SCRIPT_DIR/agent/$f" ] && cp "$SCRIPT_DIR/agent/$f" "$WORK_DIR/$f"
        done
    fi
    # Optional Couchside Player tile + its branded art, only when wanted.
    if [ "$WANT_PLAYER" = 1 ]; then
        [ -f "$SCRIPT_DIR/agent/couchside-player.sh" ] && \
            cp "$SCRIPT_DIR/agent/couchside-player.sh" "$WORK_DIR/couchside-player.sh"
        for art in portrait landscape logo; do
            [ -f "$SCRIPT_DIR/agent/steam-grid/player-$art.png" ] && \
                cp "$SCRIPT_DIR/agent/steam-grid/player-$art.png" \
                   "$WORK_DIR/player-$art.png"
        done
    fi
    # Optional aerial-screensaver player + branded tile art (agent's
    # /api/screensaver drives it), only when the add-on is wanted.
    if [ "$WANT_SCREENSAVER" = 1 ]; then
        [ -f "$SCRIPT_DIR/agent/couchside-screensaver.sh" ] && \
            cp "$SCRIPT_DIR/agent/couchside-screensaver.sh" "$WORK_DIR/couchside-screensaver.sh"
        for art in portrait landscape logo; do
            [ -f "$SCRIPT_DIR/agent/steam-grid/screensaver-$art.png" ] && \
                cp "$SCRIPT_DIR/agent/steam-grid/screensaver-$art.png" \
                   "$WORK_DIR/screensaver-$art.png"
        done
    fi
else
    command -v curl >/dev/null 2>&1 || die "curl not found (needed to fetch the agent files)."
    say "Fetching agent files from GitHub"
    note "$DAEMON_URL"
    for cue in ignition deactivation deactivation-menu; do
        curl -fsSL "${AGENT_BASE}/$cue.wav" -o "$WORK_DIR/$cue.wav" || die "Could not fetch $cue.wav"
    done
    curl -fsSL "$DAEMON_URL" -o "$WORK_DIR/couchsided.py"
    note "$UNIT_URL"
    curl -fsSL "$UNIT_URL" -o "$WORK_DIR/couchside.service"
    # Optional: don't abort the install if only the QR helper fails to fetch.
    curl -fsSL "$QR_URL" -o "$WORK_DIR/qr.py" 2>/dev/null || true
    # Privileged helper + units — optional as a SET, and all-or-nothing: a
    # release that predates the helper simply has no such assets, and (g2)
    # skips. A PARTIAL fetch must not install (a socket unit pointing at a
    # helper that failed to download would leave a dead root service), so if
    # any of the three is missing, drop the set.
    curl -fsSL "${AGENT_BASE}/couchside-helper.py" -o "$WORK_DIR/couchside-helper.py" 2>/dev/null || true
    curl -fsSL "${AGENT_BASE}/couchside-helper.socket" -o "$WORK_DIR/couchside-helper.socket" 2>/dev/null || true
    curl -fsSL "${AGENT_BASE}/couchside-helper.service" -o "$WORK_DIR/couchside-helper.service" 2>/dev/null || true
    if [ ! -s "$WORK_DIR/couchside-helper.py" ] || \
       [ ! -s "$WORK_DIR/couchside-helper.socket" ] || \
       [ ! -s "$WORK_DIR/couchside-helper.service" ]; then
        rm -f "$WORK_DIR/couchside-helper.py" \
              "$WORK_DIR/couchside-helper.socket" \
              "$WORK_DIR/couchside-helper.service"
    fi
    # Remote-desktop module helper + unit — fetched ONLY to refresh a box that
    # already installed it. Signed like the privileged helper (gated below); a
    # partial fetch drops the pair so a stale unit never points at a missing file.
    if [ "$REFRESH_PORTAL" = 1 ]; then
        curl -fsSL "${AGENT_BASE}/couchside-portal.py" -o "$WORK_DIR/couchside-portal.py" 2>/dev/null || true
        curl -fsSL "${AGENT_BASE}/couchside-portal.service" -o "$WORK_DIR/couchside-portal.service" 2>/dev/null || true
        if [ ! -s "$WORK_DIR/couchside-portal.py" ] || [ ! -s "$WORK_DIR/couchside-portal.service" ]; then
            rm -f "$WORK_DIR/couchside-portal.py" "$WORK_DIR/couchside-portal.service"
        fi
    fi
    # Optional Couchside Player tile + art, same policy. The tile is CODE, so it
    # goes through the same signature + checksum gate as everything else below;
    # the art is plain PNG.
    if [ "$WANT_PLAYER" = 1 ]; then
        curl -fsSL "$PLAYER_URL" -o "$WORK_DIR/couchside-player.sh" 2>/dev/null || true
        curl -fsSL "$PLAYER_ART_PORTRAIT_URL"  -o "$WORK_DIR/player-portrait.png"  2>/dev/null || true
        curl -fsSL "$PLAYER_ART_LANDSCAPE_URL" -o "$WORK_DIR/player-landscape.png" 2>/dev/null || true
        curl -fsSL "$PLAYER_ART_LOGO_URL"      -o "$WORK_DIR/player-logo.png"      2>/dev/null || true
    fi
    # Optional aerial-screensaver player + branded tile art, same policy, only
    # when the add-on is wanted. The art is plain PNG (no code) so it isn't
    # gated by the signature check below; the player IS (bash -n at install).
    if [ "$WANT_SCREENSAVER" = 1 ]; then
        curl -fsSL "$SCREENSAVER_URL" -o "$WORK_DIR/couchside-screensaver.sh" 2>/dev/null || true
        curl -fsSL "$SCREENSAVER_ART_PORTRAIT_URL"  -o "$WORK_DIR/screensaver-portrait.png"  2>/dev/null || true
        curl -fsSL "$SCREENSAVER_ART_LANDSCAPE_URL" -o "$WORK_DIR/screensaver-landscape.png" 2>/dev/null || true
        curl -fsSL "$SCREENSAVER_ART_LOGO_URL"      -o "$WORK_DIR/screensaver-logo.png"      2>/dev/null || true
    fi
    # OpenPuck firmware seed (optional): fetched best-effort DIRECT from the fork's
    # pinned release and verified against a PINNED sha256 at install (below) — it is
    # deliberately NOT in the signed SHA256SUMS manifest, because Couchside
    # references the AGPL firmware rather than republishing it. Its AGPL notice DOES
    # ride the signed manifest. A failed fetch just leaves the seed absent; the
    # agent downloads + verifies the firmware itself at flash time.
    curl -fsSL --max-time 60 "$OPENPUCK_FW_URL" -o "$WORK_DIR/$OPENPUCK_FW_NAME" 2>/dev/null || true
    curl -fsSL "${AGENT_BASE}/OPENPUCK-NOTICE.txt" -o "$WORK_DIR/OPENPUCK-NOTICE.txt" 2>/dev/null || true

    # --- Supply-chain gate (FAIL CLOSED): the fetched agent must be SIGNED by
    # the maintainer's offline Ed25519 key AND match its SHA256SUMS before we
    # install it. The signature proves authenticity even against a
    # repo/CI/account compromise (the secret key is never in CI); the hashes
    # catch corruption/transport tampering.
    curl -fsSL "$AGENT_SUMS_URL" -o "$WORK_DIR/SHA256SUMS" \
        || die "couldn't fetch the agent SHA256SUMS — refusing to install unverified."
    # A detached update can restart via the helper even without sudo.
    # Never replace the service's code on a missing or invalid signature.
    curl -fsSL "$AGENT_SIG_URL" -o "$WORK_DIR/SHA256SUMS.sig" \
        || die "couldn't fetch the agent signature — refusing to install unverified."
    verify_release_sig "$WORK_DIR/SHA256SUMS" "$WORK_DIR/SHA256SUMS.sig" \
        || die "couldn't verify the agent signature — refusing to install unverified."
    note "agent signature: verified (maintainer offline key)."
    # Hash every fetched file against SHA256SUMS. Build the check list from only
    # the files that actually landed (the optional ones may not have).
    # Older releases have no controller menu. Fetch it only for signed releases
    # that list it, then require a single matching checksum before installing.
    menu_count="$(awk '$2 == "controller_menu.py" {n++} END {print n+0}' "$WORK_DIR/SHA256SUMS")"
    if [ "$menu_count" != 0 ]; then
        [ "$menu_count" = 1 ] || die "Duplicate controller menu in release manifest."
        curl -q -fsSL --proto '=https' --proto-redir '=https' --max-time 15 --max-filesize 1048576 \
            "${AGENT_BASE}/controller_menu.py" -o "$WORK_DIR/controller_menu.py" \
            || die "Could not fetch controller_menu.py."
    else
        rm -f "$WORK_DIR/controller_menu.py"
    fi
    (
        cd "$WORK_DIR" || exit 1
        : > SUMS.check
        while read -r h f; do
            [ -n "$f" ] && [ -f "$f" ] && printf '%s  %s\n' "$h" "$f" >> SUMS.check
        done < SHA256SUMS
        grep -qF ' couchsided.py' SUMS.check && grep -qF ' couchside.service' SUMS.check || exit 1
        if [ "$menu_count" = 1 ]; then
            awk '$2 == "controller_menu.py" && NF == 2 && length($1) == 64 && $1 ~ /^[0-9a-f]+$/ {n++}
                 END {exit n != 1}' SUMS.check || exit 1
        fi
        for cue in ignition deactivation deactivation-menu; do
            awk -v f="$cue.wav" '$2 == f { found=1 } END { exit !found }' SUMS.check || exit 1
        done
        if command -v sha256sum >/dev/null 2>&1; then
            sha256sum -c SUMS.check >/dev/null 2>&1
        elif command -v shasum >/dev/null 2>&1; then
            shasum -a 256 -c SUMS.check >/dev/null 2>&1
        else
            exit 1
        fi
    ) || die "agent checksum verification FAILED (corrupt/tampered/missing) — refusing to install."
fi
# The helper is ROOT CODE, so it gets a STRICTER rule than the other optional
# files: present-but-not-listed in the signed SHA256SUMS means DROP IT, not
# "install unverified". The general hash loop above only checks files that are
# both landed and listed, which is right for art but would let a file injected
# alongside an older release (whose signed sums predate the helper) through.
# A fetch-mode install with no SHA256SUMS at all also drops it — a local
# checkout (SIG skipped for everything) is the only unverified path, same as
# the agent itself.
if [ -f "$WORK_DIR/couchside-helper.py" ]; then
    if [ ! -f "$WORK_DIR/SHA256SUMS" ] && [ -z "$SCRIPT_DIR" ]; then
        note "helper present but no signed manifest; dropping it (agent keeps its sudo path)."
        rm -f "$WORK_DIR"/couchside-helper.py "$WORK_DIR"/couchside-helper.socket \
              "$WORK_DIR"/couchside-helper.service
    elif [ -f "$WORK_DIR/SHA256SUMS" ] && \
         ! grep -qF ' couchside-helper.py' "$WORK_DIR/SHA256SUMS"; then
        note "helper not in the signed manifest; dropping it (agent keeps its sudo path)."
        rm -f "$WORK_DIR"/couchside-helper.py "$WORK_DIR"/couchside-helper.socket \
              "$WORK_DIR"/couchside-helper.service
    fi
fi
# And root code must compile, same as the agent.
if [ -f "$WORK_DIR/couchside-helper.py" ]; then
    python3 -m py_compile "$WORK_DIR/couchside-helper.py" \
        || die "downloaded couchside-helper.py does not compile, aborting."
fi
# The remote-desktop module helper gets the SAME strict rule: present-but-not in
# the signed manifest means DON'T refresh it (leave the working one in place),
# never install unverified. A local checkout skips the crypto, same as the agent.
if [ -f "$WORK_DIR/couchside-portal.py" ]; then
    if [ -f "$WORK_DIR/SHA256SUMS" ] && \
       ! grep -qF ' couchside-portal.py' "$WORK_DIR/SHA256SUMS"; then
        note "remote-desktop module not in the signed manifest; keeping the installed helper."
        rm -f "$WORK_DIR"/couchside-portal.py "$WORK_DIR"/couchside-portal.service
    elif [ ! -f "$WORK_DIR/SHA256SUMS" ] && [ -z "$SCRIPT_DIR" ]; then
        note "remote-desktop module present but no signed manifest; keeping the installed helper."
        rm -f "$WORK_DIR"/couchside-portal.py "$WORK_DIR"/couchside-portal.service
    fi
fi
if [ -f "$WORK_DIR/couchside-portal.py" ]; then
    python3 -m py_compile "$WORK_DIR/couchside-portal.py" \
        || die "downloaded couchside-portal.py does not compile, aborting."
fi
# Secondary sanity gate: even a correctly-signed file must actually parse (a
# git-checkout install skips the crypto above, and this catches a bad local
# tree too). py_compile also rejects a truncated read or an HTML error page.
python3 -m py_compile "$WORK_DIR/couchsided.py" || die "downloaded couchsided.py does not compile, aborting."
if [ -f "$WORK_DIR/controller_menu.py" ]; then
    python3 -I -m py_compile "$WORK_DIR/controller_menu.py" || die "Invalid controller_menu.py."
fi
# The unit is not Python; sanity-check it's a non-empty [Service] file so a
# failed/HTML fetch can't be installed as the systemd unit.
if ! grep -q '^\[Service\]' "$WORK_DIR/couchside.service" 2>/dev/null; then
    die "downloaded couchside.service is missing/invalid (no [Service] section), aborting."
fi

# Portal gaming add-on. Separate from the remote-desktop helper above. Install
# only its local approval helpers and metadata. Steam shortcuts, credentials,
# runtime files and the receiver remain untouched until the user approves.
_cs_portal_addon() {
    local f assets="" sums="$WORK_DIR/SHA256SUMS" stage="$WORK_DIR/portal-addon"
    local graphics=0
    local dir="$INSTALL_DIR/portal-beta"
    local helpers=(portal_addon.py portal_shortcut.py portal_display.py portal_startup.py)
    if [ -e "$dir/installed/controller.pin" ] || [ -L "$dir/installed/controller.pin" ] ||
       { [ -f "$INSTALL_DIR/portal_addon.py" ] && [ ! -L "$INSTALL_DIR/portal_addon.py" ] &&
         grep -q '^PINNED = {[^}]' "$INSTALL_DIR/portal_addon.py"; }; then
        note "Keeping this device's existing private Portal registration."
        return 0
    fi
    mkdir -m 0700 "$stage"
    if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/agent/couchsided.py" ]; then
        # An explicit checkout source can seed the matching offline tar.
        # Never accept this override on a piped or downloaded install.
        assets="${COUCHSIDE_PORTAL_ASSETS:-}"
        [ -n "$assets" ] || return 0
        for f in "${helpers[@]}"; do
            [ -f "$SCRIPT_DIR/agent/$f" ] && [ ! -L "$SCRIPT_DIR/agent/$f" ] ||
                die "Invalid Portal helper: $f"
            cp "$SCRIPT_DIR/agent/$f" "$stage/$f"
        done
        [ -f "$assets/portal-release.json" ] && [ ! -L "$assets/portal-release.json" ] ||
            die "Missing Portal release metadata"
        cp "$assets/portal-release.json" "$stage/portal-release.json"
    else
        # Only consider the complete set in the already verified release
        # manifest. An older release or interrupted optional download leaves
        # an existing installation alone. The signed catalog pins the separate on-demand download.
        [ -f "$sums" ] || return 0
        for f in "${helpers[@]}" portal-release.json; do
            awk -v name="$f" '$2==name {n++} END {exit n!=1}' "$sums" || return 0
        done
        for f in "${helpers[@]}" portal-release.json; do
            if ! curl -q -fsSL --proto '=https' --proto-redir '=https' --max-time 15 \
                    --max-filesize 1048576 "${AGENT_BASE}/$f" -o "$stage/$f"; then
                note "Portal setup files unavailable. Keeping any installed version."
                return 0
            fi
        done
        # An optional signed release can cache the reviewed compositor as
        # private data on Steam Machines. Activation still needs approval.
        if grep -Eiq '^VALVE[[:space:]]*$' /sys/class/dmi/id/sys_vendor 2>/dev/null &&
           grep -Eiq '^FREMONT[[:space:]]*$' /sys/class/dmi/id/product_name 2>/dev/null &&
           awk '$2=="portal-gamescope" {b++} $2=="PORTAL-GAMESCOPE-NOTICE.txt" {n++}
                END {exit b!=1 || n!=1}' "$sums"; then
            graphics=1
            for f in PORTAL-GAMESCOPE-NOTICE.txt portal-gamescope; do
                if ! curl -q -fsSL --proto '=https' --proto-redir '=https' --max-time 60 \
                        --max-filesize 8388608 "${AGENT_BASE}/$f" -o "$stage/$f"; then
                    note "Optional Portal video component unavailable. Keeping any installed version."
                    graphics=0
                    break
                fi
            done
        fi
    fi
    python3 -IB - "$stage" "$INSTALL_DIR" "$sums" "$assets" "$graphics" <<'PORTAL_SETUP' ||
import fcntl, hashlib, json, os, re, shutil, stat, sys, tempfile
from pathlib import Path

stage, base, sums = map(Path, sys.argv[1:4])
assets = sys.argv[4]
root = base / "portal-beta"
names = ("portal_shortcut.py", "portal_display.py", "portal_startup.py", "portal_addon.py", "portal-release.json")
tar = "Couchside-Portal.tar"

def check(ok):
    if not ok:
        raise SystemExit("Invalid Portal release or installation path")

def regular(path):
    st = path.lstat()
    check(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid() and st.st_nlink == 1)

def directory(path):
    st = path.lstat()
    check(stat.S_ISDIR(st.st_mode) and st.st_uid == os.geteuid() and not st.st_mode & 0o022)

data = {name: (stage/name).read_bytes() for name in names}
if not assets:
    rows = [line.split() for line in sums.read_text().splitlines()]
    def expected(name):
        matches = [row for row in rows if len(row) > 1 and row[1] == name]
        check(len(matches) == 1 and len(matches[0]) == 2)
        return matches[0][0]
    for name, content in data.items():
        check(hashlib.sha256(content).hexdigest() == expected(name))
for name in names[:-1]:
    check(0 < len(data[name]) <= 1 << 20)
    compile(data[name], name, "exec")
# The old per-device provisioner fills in this dictionary. A portable
# installer must never ship a helper already bound to a specific device.
check(re.search(rb"(?m)^PINNED = \{\}(?:[ \t]+#.*)?$", data["portal_addon.py"]))
check(len(data[names[-1]]) <= 2048)
meta = json.loads(data[names[-1]])
check(set(meta) == {"archive", "key", "manifest", "size", "version", "portable"})
check(meta["portable"] is True and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+-beta\.[0-9]+", meta["version"]))
check(type(meta["size"]) is int and 0 < meta["size"] <= 256 << 20)
check(all(re.fullmatch("[0-9a-f]{64}", meta[field]) for field in ("archive", "manifest", "key")))

if sys.argv[5] == "1":
    check(not assets)
    pins = (
        ("PORTAL-GAMESCOPE-NOTICE.txt", "f8c5c6e276dfb65bae709e86ec73736b4f87a5b5852a0efd2b7aa0825eba9848"),
        ("portal-gamescope", "619f302566c225d54f98a0e479b5292c07ebb3ab284e7644ff145e5a1d66537a"),
    )
    for name, pin in pins:
        data[name] = (stage/name).read_bytes()
        check(hashlib.sha256(data[name]).hexdigest() == expected(name) == pin)
    names = (*names[:-1], *(name for name, _ in pins), names[-1])

if base.lstat().st_mode & 0o022:
    raise SystemExit("Check ownership of ~/.local/opt/couchside and remove group and other write access before updating.")
directory(base)
root.mkdir(mode=0o700, exist_ok=True)
directory(root)
check(stat.S_IMODE(root.stat().st_mode) == 0o700)
lock = root / "addon.lock"
if os.path.lexists(lock):
    regular(lock)
    check(not lock.stat().st_mode & 0o022)
with os.fdopen(os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), "r+b") as fd:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    check(not (root/"installed").is_symlink())
    if os.path.lexists(root/"installed/controller.pin"):
        sys.exit(0)
    # A private enrollment may have finished while the signed files downloaded.
    existing = base / "portal_addon.py"
    if os.path.lexists(existing):
        regular(existing)
        check(existing.stat().st_size <= 1 << 20)
        if re.search(rb"(?m)^PINNED = \{[^}]", existing.read_bytes()):
            sys.exit(0)
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        tmp = Path(tmp)
        if assets:
            source = Path(assets)/tar
            check(stat.S_ISREG(source.lstat().st_mode) and source.stat().st_size == meta["size"])
            archive = root / ("bundle-" + meta["archive"] + ".tar")
            digest = hashlib.sha256()
            with source.open("rb") as src, (tmp/tar).open("xb") as dst:
                for chunk in iter(lambda: src.read(262144), b""):
                    digest.update(chunk)
                    dst.write(chunk)
            check(digest.hexdigest() == meta["archive"])
            (tmp/tar).chmod(0o600)
            if os.path.lexists(archive):
                regular(archive)
            (tmp/tar).replace(archive)
        # Publish metadata last. Restore previous helpers on any failure.
        for name in names:
            if os.path.lexists(base/name):
                regular(base/name)
            (tmp/name).write_bytes(data[name])
            (tmp/name).chmod(0o600)
        replaced = []
        try:
            for name in names:
                old = tmp/(name + ".old")
                if (base/name).exists():
                    shutil.copy2(base/name, old)
                replaced.append((base/name, old))
                (tmp/name).replace(base/name)
        except Exception:
            for current, old in reversed(replaced):
                if old.exists():
                    old.replace(current)
                else:
                    current.unlink(missing_ok=True)
            raise
PORTAL_SETUP
        die "Portal setup files could not be installed. Check the release and close any active update."
}

# ---------------------------------------------------------------------------
# (c) Install the daemon to ~/.local/opt/couchside
# ---------------------------------------------------------------------------
sound_dir="$HOME/.local/share/couchside/bundled-crimson-saber"
install -d "$sound_dir"
for cue in ignition deactivation deactivation-menu; do
    install -m 0644 "$WORK_DIR/$cue.wav" "$sound_dir/$cue.wav"
done

say "Installing daemon to $INSTALL_DIR"
( umask go-w; mkdir -p "$INSTALL_DIR" )
_cs_portal_addon
if [ -f "$WORK_DIR/controller_menu.py" ]; then
    install -m 0644 "$WORK_DIR/controller_menu.py" "$INSTALL_DIR/controller_menu.py"
fi
install -m 0755 "$WORK_DIR/couchsided.py" "$INSTALL_DIR/couchsided.py"
# Refresh the opt-in remote-desktop module helper (only reached when the box
# already had it — REFRESH_PORTAL, and only if it survived the signed-manifest
# gate above). Same install dir + __PORTAL__ unit substitution scripts/
# portal-module.sh uses. The base install NEVER lands this file.
if [ -f "$WORK_DIR/couchside-portal.py" ]; then
    install -m 0755 "$WORK_DIR/couchside-portal.py" "$INSTALL_DIR/couchside-portal.py"
    if [ -f "$WORK_DIR/couchside-portal.service" ]; then
        mkdir -p "$HOME/.config/systemd/user"
        sed "s#__PORTAL__#$INSTALL_DIR/couchside-portal.py#g" \
            "$WORK_DIR/couchside-portal.service" > "$HOME/.config/systemd/user/couchside-portal.service"
    fi
    # Best-effort restart so the fix takes effect now. It is a USER unit; an
    # update fired from the headless service context may have no reachable user
    # systemd instance — then the new file simply loads on the next graphical
    # login instead (the running old helper keeps serving until then). Never
    # fatal: the file is already in place.
    _cs_xrd="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    if XDG_RUNTIME_DIR="$_cs_xrd" systemctl --user daemon-reload 2>/dev/null \
       && XDG_RUNTIME_DIR="$_cs_xrd" systemctl --user restart couchside-portal.service 2>/dev/null; then
        note "remote-desktop module refreshed + restarted."
    else
        note "remote-desktop module file refreshed; restart deferred to next login."
    fi
fi
# OpenPuck firmware (optional OFFLINE seed): install ONLY if the fetched .uf2
# matches the sha256 PINNED in this installer. It comes straight from the fork, not
# via the signed manifest, so this pin is its integrity gate — fail closed: no
# match (or no file), no install, and the agent fetches + verifies at flash time
# instead. Dropped root-owned at the fixed path the agent reads for Setup ->
# Utilities flashing.
# Can we get root at all? Computed HERE rather than at the fast-path gate below,
# because the OPTIONAL steps between here and there must be able to ask. A
# detached app-triggered update has no tty and, on a box whose user has a sudo
# password, no way to become root -- and under `set -e` an unguarded sudo in an
# optional step aborts the WHOLE update before the service is ever restarted.
CAN_PRIVILEGE=0
if sudo -n true 2>/dev/null; then
    CAN_PRIVILEGE=1                       # passwordless sudo (e.g. a fresh Deck)
elif installer_has_tty; then
    CAN_PRIVILEGE=1                       # a terminal we can prompt on
fi

if [ -f "$WORK_DIR/$OPENPUCK_FW_NAME" ]; then
    openpuck_got="$( { command -v sha256sum >/dev/null 2>&1 \
        && sha256sum "$WORK_DIR/$OPENPUCK_FW_NAME" \
        || shasum -a 256 "$WORK_DIR/$OPENPUCK_FW_NAME"; } | cut -d' ' -f1)"
    if [ "$openpuck_got" != "$OPENPUCK_FW_SHA256" ]; then
        note "OpenPuck firmware sha256 mismatch — skipping seed (agent fetches at flash time)."
    elif [ "$CAN_PRIVILEGE" -eq 0 ]; then
        # KI-064: this seed is OPTIONAL and sits BEFORE the detached-update
        # fast-path below, so its sudo must never be able to abort the run.
        # Under `set -e` it did exactly that -- an app-triggered update on a
        # password-sudo box died here with "a terminal is required to read the
        # password", leaving the new agent on disk and the OLD one still
        # serving (observed on a Legion Go, 2026-08-16). Skipping is a
        # SUPPORTED outcome: the agent fetches + verifies this firmware at
        # flash time whenever the seed is absent.
        note "no way to get root here — skipping the OpenPuck seed (agent fetches at flash time)."
    else
        sudo install -d -m 0755 "$(dirname "$OPENPUCK_FW_DEST")" \
            || note "OpenPuck seed dir failed — skipping (agent fetches at flash time)."
        sudo install -m 0644 -o root -g root "$WORK_DIR/$OPENPUCK_FW_NAME" "$OPENPUCK_FW_DEST" \
            || note "OpenPuck seed copy failed — skipping (agent fetches at flash time)."
        # AGPL-3.0: the notice (attribution + source offer) rides beside the binary;
        # it came through the signed SHA256SUMS gate above.
        if [ -f "$WORK_DIR/OPENPUCK-NOTICE.txt" ] \
           && [ -f "$WORK_DIR/SHA256SUMS" ] \
           && grep -qF ' OPENPUCK-NOTICE.txt' "$WORK_DIR/SHA256SUMS"; then
            sudo install -m 0644 -o root -g root "$WORK_DIR/OPENPUCK-NOTICE.txt" \
                "$(dirname "$OPENPUCK_FW_DEST")/OPENPUCK-NOTICE.txt"
        fi
        note "installed OpenPuck firmware seed ($OPENPUCK_FW_NAME)"
    fi
fi
# The aerial-screensaver player is optional: install only if wanted AND it
# fetched and parses (bash -n), so a failed/HTML fetch can't land as an
# executable script. Installed UNDER THE DISPLAY NAME "Couchside Screensaver" —
# Steam titles the Game Mode tile from this basename. The branded capsule art
# (plain PNGs) rides alongside for the agent to drop into Steam's grid folder.
if [ "$WANT_SCREENSAVER" = 1 ] \
   && [ -f "$WORK_DIR/couchside-screensaver.sh" ] \
   && bash -n "$WORK_DIR/couchside-screensaver.sh" 2>/dev/null \
   && head -1 "$WORK_DIR/couchside-screensaver.sh" | grep -q '^#!'; then
    install -m 0755 "$WORK_DIR/couchside-screensaver.sh" "$INSTALL_DIR/$SCREENSAVER_DEST_NAME"
    mkdir -p "$INSTALL_DIR/steam-grid"
    for art in portrait landscape logo; do
        [ -f "$WORK_DIR/screensaver-$art.png" ] && \
            install -m 0644 "$WORK_DIR/screensaver-$art.png" "$INSTALL_DIR/steam-grid/screensaver-$art.png"
    done
fi
# The Couchside Player tile is optional, and gated exactly like the screensaver:
# installed only if wanted AND it fetched and parses (bash -n), so a failed or
# HTML-error fetch can never land as an executable script. It goes in its OWN
# directory, NOT alongside the screensaver: the agent finds the screensaver's
# Steam shortcut by searching shortcuts.vdf for the literal "couchside/Couchside",
# which a player tile one directory over would also match — silently breaking the
# screensaver's launch on any box that had both.
if [ "$WANT_PLAYER" = 1 ] \
   && [ -f "$WORK_DIR/couchside-player.sh" ] \
   && bash -n "$WORK_DIR/couchside-player.sh" 2>/dev/null \
   && head -1 "$WORK_DIR/couchside-player.sh" | grep -q '^#!'; then
    mkdir -p "$PLAYER_INSTALL_DIR"
    install -m 0755 "$WORK_DIR/couchside-player.sh" "$PLAYER_INSTALL_DIR/$PLAYER_DEST_NAME"
    for art in portrait landscape logo; do
        [ -f "$WORK_DIR/player-$art.png" ] && \
            install -m 0644 "$WORK_DIR/player-$art.png" "$PLAYER_INSTALL_DIR/player-$art.png"
    done
elif [ "$WANT_PLAYER" = 0 ] && [ -d "$PLAYER_INSTALL_DIR" ]; then
    # Explicitly declined on a box that had it: take it back off, so
    # --no-player actually removes rather than merely not-updating. The Steam
    # shortcut itself must be removed in Steam's own UI — file-level edits to
    # shortcuts.vdf do not stick.
    rm -rf "$PLAYER_INSTALL_DIR"
fi
# The QR helper is optional: install it only if it fetched and compiles, so the
# terminal pairing QR works without qrencode. The link is printed only with --show-token.
if [ -f "$WORK_DIR/qr.py" ] && python3 -m py_compile "$WORK_DIR/qr.py" 2>/dev/null; then
    install -m 0755 "$WORK_DIR/qr.py" "$INSTALL_DIR/qr.py"
fi

# --no-decky / --decky on the passwordless fast path (review finding, PR #558):
# they are CHOICES, not privileged work. The marker lives in the user-owned
# STATE_DIR, so save them here -- the fast path below exits long before
# decky_panel_resolve runs, and silently dropping the flag would leave the owner
# believing it took. The panel itself is only added or removed by the next full
# (privileged) install, so say that too.
if [ "$CAN_PRIVILEGE" -eq 0 ]; then
    if [ "$NO_DECKY" -eq 1 ]; then
        decky_panel_mark_off "you ran install.sh --no-decky"
        if [ -e "$DECKY_PANEL_OFF" ]; then
            note "--no-decky: saved; later updates keep the Couchside panel off. A panel"
            note "already in Decky's list stays until you remove it there (Decky > Settings > Plugins)."
        fi
    elif [ "$DECKY_OPTIN" -eq 1 ]; then
        rm -f "${DECKY_PANEL_OFF:?}" 2>/dev/null || true
        if [ -e "$DECKY_PANEL_OFF" ]; then
            note "--decky: couldn't remove $DECKY_PANEL_OFF; re-run the installer from a terminal."
        else
            note "--decky: saved; the Couchside panel is added on the next full install (run the"
            note "installer from a terminal on the box: curl -fsSL https://couchside.tv/install.sh | bash)."
        fi
    fi
fi

# ---------------------------------------------------------------------------
# couchside CLI: a one-word manager on PATH so updating never needs the full
# curl one-liner again. `couchside update` re-runs THIS installer, which pulls
# the latest agent + Decky plugin, re-verifies, and restarts — an in-place
# upgrade. ~/.local/bin is on PATH under systemd user sessions (SteamOS/Bazzite
# included); if it isn't, we note it.
CLI_DIR="${HOME}/.local/bin"
CLI="${CLI_DIR}/couchside"
# Refresh the unprivileged command on phone upgrades too. Keep shell
# startup changes in the interactive installation below.
say "Installing the couchside command ($CLI)"
mkdir -p "$CLI_DIR"
# Keep the release verifier local so the opt-in command never pipes a fresh
# installer into a shell. These are public keys and the two functions above.
{
    declare -p AGENT_BASE RELEASE_PUBKEY_PEM RELEASE_PUBKEY_PEM_BACKUP
    declare -f verify_release_sig virtual_controller_setup
    echo 'virtual_controller_setup "$@"'
} > "$INSTALL_DIR/virtual-controller-setup.sh"
cat > "$CLI" <<'CLIEOF'
#!/usr/bin/env bash
# couchside — manage the Couchside agent on this box.
set -u
INSTALL_URL="https://couchside.tv/install.sh"
RELEASE_API="https://api.github.com/repos/emerytech/couchside/releases/latest"
# The AGENT version of the latest release (a signed release asset). This is the
# right number to compare against — the release TAG is the APP version, a
# separate numbering scheme, so tag-vs-agent looks mismatched. Same asset the
# box-side update check (couchsided.py) uses.
AGENT_VER_URL="https://github.com/emerytech/couchside/releases/latest/download/agent-version.txt"
DIR="${HOME}/.local/opt/couchside"
DAEMON="${DIR}/couchsided.py"
# THE config the agent actually reads. The unit's ExecStart carries
# `--config <this>` (install.sh CONFIG_FILE -> couchside.service), and
# couchsided.py's load_config() opens exactly that path with no fallback.
#
# ONE variable for every verb that edits or REPORTS config, because the
# alternative already failed: `allow-launchers` had the pre-2.9 /etc path
# hardcoded, so the write and its own status grep agreed with each other and
# with nothing else. Turning it on did nothing, and status then said "on".
CFG="/var/lib/couchside/config.json"

# Restart the agent so a config edit actually TAKES EFFECT.
#
# The argv here is not free-form: the sudoers grant install.sh writes is
# EXACT-argument, allowing only
#     /usr/bin/systemctl restart --no-block couchside.service
# (spelled as a passwordless rule in the sudoers block above -- deliberately not
# quoted verbatim here, because tests/test_readme_sudo_grants.py counts those
# rules textually and a comment that looks like one is counted as a real grant),
# so `sudo systemctl restart couchside` (what these verbs used to run) does
# NOT match it, demands a password, and with 2>/dev/null attached fails
# SILENTLY. Measured on a real box 2026-08-16: `couchside allow-launchers on`
# wrote the config correctly, reported success, and the agent went on serving
# the old value because the restart never happened. Same for allow-updates and
# tls, where `tls off` left HTTPS up while telling the user it was off.
#
# -n so it can never hang waiting on a password, the granted argv verbatim, and
# a LOUD message when neither path works -- the silence is what hid this.
_restart_agent() {
    sudo -n systemctl restart --no-block couchside.service 2>/dev/null && return 0
    systemctl --user restart couchside 2>/dev/null && return 0
    echo "warning: could not restart the agent, so this change is NOT live yet." >&2
    echo "         Run:  sudo systemctl restart couchside" >&2
    return 1
}

# Ask a yes/no question on the CONTROLLING TERMINAL, never stdin, so it works
# when this script is piped and can never be answered by a piped "y". Returns
# 0 = yes, 1 = anything else, 2 = no terminal at all. The caller decides what
# 2 means; for an opt-in it must be "fail closed", never "default to yes".
# Factored out of the /dev/tty read so tests/test_decky_optin.sh can stub the
# FUNCTION after eval'ing the shipped text (the `sudo() { "$@"; }` precedent)
# instead of rewriting it.
confirm_tty() {
    local ans=""
    printf '%s ' "$1"
    read -r ans </dev/tty 2>/dev/null || { echo; echo "No terminal for the prompt — rerun from an interactive shell."; return 2; }
    case "$ans" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

case "${1:-help}" in
  portal)
    if [ "$#" != 2 ] || [[ ! "$2" =~ ^(enable|disable|status|headless|startup-enable|startup-disable)$ ]]; then
        echo "Usage: couchside portal status|enable|disable|headless|startup-enable|startup-disable" >&2
        exit 2
    fi
    if [ ! -f "$DIR/portal_addon.py" ] || [ -L "$DIR/portal_addon.py" ]; then
        echo "Update Couchside to a release with Portal support on this device." >&2
        exit 1
    fi
    if [ "$2" = headless ]; then
        confirm_tty "Start a private Steam display and allow setup from your paired phone? [y/N]" || exit 1
        exec /usr/bin/python3 -IB "$DAEMON" --portal-headless
    fi
    if [ "$2" = startup-enable ] || [ "$2" = startup-disable ]; then
        if [ ! -f "$DIR/portal_startup.py" ] || [ -L "$DIR/portal_startup.py" ]; then
            echo "Update Couchside to a release with Portal startup support." >&2
            exit 1
        fi
        if [ "$2" = startup-enable ]; then
            echo "On future boots, compatible Gaming Mode sessions will use a checked local copy of Gamescope in place of stock Gamescope."
            prompt="Enable Portal streaming at startup on this Steam Machine?"
        else
            echo "On future boots, Gaming Mode will use stock Gamescope. Portal stays enabled."
            prompt="Disable Portal streaming at startup on this Steam Machine?"
        fi
        echo "No automatic reboot. Pairings and sharing permissions stay the same."
        confirm_tty "$prompt [y/N]" || exit 1
    elif [ "$2" != status ]; then
        confirm_tty "Do you want to $2 Couchside Portal on this device? [y/N]" || exit 1
    fi
    exec /usr/bin/python3 -IB "$DIR/portal_addon.py" "$2"
    ;;
  virtual-controller)
    shift
    if [ "$#" = 1 ] && [ "$1" = --handheld ]; then
        exec python3 -IB "$DAEMON" --handheld-launcher open
    fi
    exec bash "$DIR/virtual-controller-setup.sh" "$@"
    ;;
  update|upgrade)
    yes=0; force=0
    for a in "$@"; do
      case "$a" in
        -y|--yes) yes=1 ;;
        -f|--force|--reinstall) force=1 ;;
      esac
    done
    installed="$(grep -m1 '^VERSION' "$DAEMON" 2>/dev/null | cut -d'"' -f2 || echo unknown)"
    echo "Couchside agent — installed ${installed}"

    # Latest AGENT version, from the signed release asset (NOT the release tag,
    # which is the app version). Best-effort: empty on a failed fetch.
    latest="$(curl -fsSL -m 10 "$AGENT_VER_URL" 2>/dev/null | tr -d '[:space:]')"

    # Release tag + notes for the human-readable preview (tab-separated so we can
    # reassemble and splice in the agent version). Best-effort.
    info="$(curl -fsSL -m 10 -H 'Accept: application/vnd.github+json' "$RELEASE_API" 2>/dev/null \
      | python3 -c 'import json,sys
try:
    d=json.load(sys.stdin)
    tag=d.get("tag_name") or "?"
    body=(d.get("body") or "").strip() or "(no release notes published)"
    print(tag+"\t"+body)
except Exception:
    sys.exit(1)' 2>/dev/null)"
    tag="${info%%$'\t'*}"; body="${info#*$'\t'}"
    [ -n "$tag" ] || tag="?"

    # Decide whether a NEWER agent is actually published. Compare agent-to-agent
    # as integer tuples (2.9.10 > 2.9.9). If we couldn't fetch the latest version,
    # fall through and let the user decide (best-effort, as before).
    available=1
    if [ -n "$latest" ] && [ "$installed" != "unknown" ]; then
      if python3 - "$installed" "$latest" <<'PY'
import re, sys
def t(s): return tuple(int(x) for x in re.findall(r'\d+', s))
sys.exit(0 if t(sys.argv[2]) > t(sys.argv[1]) else 1)
PY
      then available=1; else available=0; fi
    fi

    verline="Latest release: ${tag}"
    [ -n "$latest" ] && verline="${verline} (agent ${latest})"

    # Already current is NOT the same as healthy. An OS update can take the
    # installer's root-owned files out of /etc while the agent binary in $HOME
    # stays current (SteamOS dropped /etc/couchside, the udev rules and
    # modules-load on a real Deck while the agent kept running). The full
    # installer rewrites every one of them, so a damaged box must not be told
    # "Nothing to update" -- it reinstalls instead. Readable as this user: the
    # token is ours, the rest are world-readable.
    lost=""
    for p in /etc/couchside/token /etc/udev/rules.d/99-couchside-uinput.rules \
             /etc/modules-load.d/couchside-uinput.conf \
             /etc/udev/rules.d/99-couchside-rtc.rules; do
      [ -s "$p" ] || lost="$lost $p"
    done
    if [ -n "$lost" ] && [ "$force" -ne 1 ]; then
      echo
      echo "This box's installation is damaged -- missing:$lost"
      echo "(an OS update can remove these). Re-running the installer to restore them;"
      echo "that needs your password unless passwordless sudo is set up on this box."
      force=1
    fi

    # Already current (and not forced): say so plainly and stop. No misleading
    # prompt, no needless reinstall.
    if [ "$available" -eq 0 ] && [ "$force" -ne 1 ]; then
      echo
      echo "$verline"
      echo "You're on the latest agent (${installed}). Nothing to update."
      echo "Re-run with --force to reinstall the current version anyway."
      exit 0
    fi

    # An update is available (or --force). Show the notes BEFORE confirming.
    echo
    echo "$verline"
    if [ -n "$body" ]; then
      echo
      echo "Changes:"
      printf '%s\n' "$body"
    else
      echo "(could not fetch release notes; you can still proceed)"
    fi
    echo

    if [ "$yes" -ne 1 ]; then
      printf 'Update now? [y/N] '
      # Read from the terminal. If there's no tty (piped / non-interactive),
      # DON'T block on stdin — default to cancel; use `couchside update -y`.
      ans=""
      read -r ans </dev/tty 2>/dev/null || { echo; echo "No terminal for the prompt — re-run as: couchside update -y"; exit 0; }
      case "$ans" in y|Y|yes|YES) ;; *) echo "Cancelled."; exit 0 ;; esac
    fi
    # On a Decky box the Couchside plugin owns the agent; the installer is
    # Decky-aware (it refreshes the plugin and leaves the standalone service
    # dormant for the plugin to run), so `couchside update` still does the right
    # thing — it just updates the plugin rather than the standalone service.
    # UNLESS the owner turned the panel off: the installer remembers that in
    # /var/lib/couchside/no-decky-panel and runs the standalone service, so say
    # that instead of promising a plugin update. The plugin line needs Decky
    # Loader itself AND our panel on disk -- a bare ~/homebrew/plugins is left
    # behind by Decky's own uninstaller and proves neither.
    if [ -e /var/lib/couchside/no-decky-panel ]; then
      echo "The Couchside panel for Decky Loader is OFF on this box — updating the standalone agent."
      echo "(Want the panel back?  curl -fsSL ${INSTALL_URL} | bash -s -- --decky)"
    elif [ -d "$HOME/homebrew/plugins/Couchside" ] \
         && { [ -f /etc/systemd/system/plugin_loader.service ] || [ -e "$HOME/homebrew/services/PluginLoader" ]; }; then
      echo "Decky Loader detected — updating the Couchside plugin (it owns the agent on this box)."
    fi
    echo "Updating from ${INSTALL_URL} ..."
    # A box installed with --no-sudoers has a (g1) manifest that names
    # token_canonical but no sudoers_grant. Carry the flag into the re-run so a
    # damage-triggered reinstall never installs the grant the owner declined.
    # Read as this user (the manifest is ours); no manifest -> no flags.
    flags=""
    m=/var/lib/couchside/install-manifest
    if [ -f "$m" ] && [ ! -L "$m" ] && grep -qx token_canonical "$m" 2>/dev/null \
       && ! grep -qx sudoers_grant "$m" 2>/dev/null; then
      flags=" -s -- --no-sudoers"
      echo "(installed with --no-sudoers; keeping that)"
    fi
    # exec so THIS couchside process is replaced by the updater: the installer
    # overwrites this very script, and a still-running bash would then read the
    # new file's bytes at its old offset and error out. exec frees our file.
    exec bash -c "curl -fsSL '$INSTALL_URL' | bash$flags"
    ;;
  pair)
    exec "${DIR}/couchside-pair"
    ;;
  version|-v|--version)
    grep -m1 '^VERSION' "$DAEMON" 2>/dev/null | cut -d'"' -f2 || echo "unknown"
    ;;
  status)
    systemctl --user status couchside.service 2>/dev/null \
      || systemctl status couchside.service 2>/dev/null || true
    ;;
  allow-updates)
    # Opt-in: let the phone app trigger an update (POST /api/update/apply).
    # OFF by default. Must be set HERE on the box (not by the app), so the
    # capability only exists when you consciously enable it. Edits config.json
    # (user-owned state dir) + restarts the agent — no sudo: the desktop user
    # owns the state dir, and a sudo write would re-root the file the agent must
    # itself be able to rewrite.
    case "${2:-}" in
      on|off)
        val="false"; [ "$2" = "on" ] && val="true"
        python3 - "$val" "$CFG" <<'PY' || { echo "failed to update config" >&2; exit 1; }
import json, os, sys
val = sys.argv[1] == "true"
p = sys.argv[2]
try:
    with open(p) as f: d = json.load(f)
    if not isinstance(d, dict): d = {}
except Exception:
    d = {}
d["allow_app_update"] = val
os.makedirs(os.path.dirname(p), exist_ok=True)
tmp = p + ".tmp"
with open(tmp, "w") as f: json.dump(d, f, indent=2)
os.replace(tmp, p)
PY
        _restart_agent
        echo "App-triggered updates: ${2}"
        ;;
      ""|status)
        grep -q '"allow_app_update"[[:space:]]*:[[:space:]]*true' "$CFG" 2>/dev/null \
          && echo "App-triggered updates: on" || echo "App-triggered updates: off"
        ;;
      *) echo "usage: couchside allow-updates on|off" >&2; exit 2 ;;
    esac
    ;;
  allow-system-updates)
    # OPT-IN, root-touching: grant the agent passwordless sudo for the FIXED
    # update wrapper(s), so the phone app can update system flatpaks. OFF by
    # default. Must be run HERE on the box — the app can never enable this
    # itself. The grant names exact root-owned wrapper paths, never the package
    # managers, so a token holder can trigger these updates and nothing else.
    WRAP="/etc/couchside/couchside-flatpak-update"
    OSWRAP="/etc/couchside/couchside-os-update"
    UPD_SUDOERS="/etc/sudoers.d/zz-couchside-updates"
    case "${2:-}" in
      on)
        # At least one wrapper must exist (flatpak and/or OS, depending on
        # what this box has). Grant only the ones present.
        [ -x "$WRAP" ] || [ -x "$OSWRAP" ] || { echo "error: no update wrapper installed — re-run install.sh first" >&2; exit 1; }
        echo "This grants the Couchside agent (and so anyone holding this box's"
        echo "pairing token) the ability to run SYSTEM updates as root, via fixed"
        echo "root-owned scripts that accept no arbitrary arguments:"
        echo
        [ -x "$WRAP" ]   && echo "    $WRAP   (flatpak apps)"
        [ -x "$OSWRAP" ] && echo "    $OSWRAP   (OS image, staged for next boot)"
        echo
        echo "It cannot install new software or run arbitrary commands — only"
        echo "update what is already installed, from already-trusted sources."
        echo "Turn it off anytime:  couchside allow-system-updates off"
        echo
        printf 'Enable? [y/N] '
        ans=""
        read -r ans </dev/tty 2>/dev/null || { echo; echo "No terminal for the prompt — rerun from an interactive shell."; exit 1; }
        case "$ans" in y|Y|yes|YES) ;; *) echo "Cancelled."; exit 0 ;; esac
        tmpf="$(mktemp)"
        cat > "$tmpf" <<GRANT
# couchside OPT-IN (couchside allow-system-updates): let the agent run exactly
# these fixed, root-owned, zero-argument update wrappers without a password.
# Remove with: couchside allow-system-updates off
$([ -x "$WRAP" ]   && echo "$(id -un) ALL=(root) NOPASSWD: $WRAP")
$([ -x "$OSWRAP" ] && echo "$(id -un) ALL=(root) NOPASSWD: $OSWRAP")
GRANT
        sudo visudo -cf "$tmpf" || { rm -f "$tmpf"; echo "sudoers validation failed — nothing installed" >&2; exit 1; }
        sudo install -m 0440 -o root -g root "$tmpf" "$UPD_SUDOERS"
        rm -f "$tmpf"
        echo "System updates from the app: on"
        ;;
      off)
        sudo rm -f "$UPD_SUDOERS"
        echo "System updates from the app: off"
        ;;
      ""|status)
        sudo test -e "$UPD_SUDOERS" 2>/dev/null \
          && echo "System updates from the app: on" \
          || echo "System updates from the app: off"
        ;;
      *) echo "usage: couchside allow-system-updates on|off" >&2; exit 2 ;;
    esac
    ;;
  allow-ports)
    # OPT-IN: let the phone app install / remove Couchside-Ports (game ports
    # from the frozen catalogue the agent ships). OFF by default and set HERE on
    # the box — the app can never enable it itself. UNLIKE allow-decky this
    # touches NO root: ports install as the desktop user (~/Applications + user
    # Steam shortcuts), so the only artefact is a marker file whose existence IS
    # the consent. The agent only ever runs the FROZEN bootstrap URL of a port
    # the owner installed; a port ships the engine only and the player always
    # supplies their own game dump — no game data is ever downloaded.
    PORTS_MARKER="/etc/couchside/allow-ports"
    case "${2:-}" in
      on)
        echo "Couchside-Ports installs a game PORT onto this box: the agent downloads"
        echo "the port's engine (an AppImage) from its pinned GitHub release over TLS and"
        echo "runs its installer AS YOUR DESKTOP USER (no root). Game ports ship the engine"
        echo "ONLY — you always supply your own legally-dumped game files; nothing copies a"
        echo "game for you."
        echo
        echo "Turning this on lets the Couchside app (and so anyone holding this box's"
        echo "pairing token) install or remove any port in the catalogue the agent ships."
        echo "Turn it off anytime:  couchside allow-ports off"
        echo
        confirm_tty 'Enable? [y/N]'; rc=$?
        [ "$rc" -eq 2 ] && exit 1
        [ "$rc" -eq 0 ] || { echo "Cancelled."; exit 0; }
        sudo mkdir -p /etc/couchside
        tmpf="$(mktemp)"
        printf '# Written by `couchside allow-ports on`. While this file exists the Couchside\n# app may install/remove game ports (engine-only) from the agent catalogue.\n# Remove with: couchside allow-ports off\n' > "$tmpf"
        sudo install -m 0644 -o root -g root "$tmpf" "$PORTS_MARKER"
        rm -f "$tmpf"
        echo "Port installs from the app: on"
        ;;
      off)
        sudo rm -f "$PORTS_MARKER"
        echo "Port installs from the app: off"
        ;;
      ""|status)
        if sudo test -e "$PORTS_MARKER" 2>/dev/null; then
          echo "Port installs from the app: on"
        else
          echo "Port installs from the app: off"
        fi
        ;;
      *) echo "usage: couchside allow-ports on|off|status" >&2; exit 2 ;;
    esac
    ;;
  allow-decky)
    # OPT-IN, root-touching: let the phone app install / repair / remove Decky
    # Loader and install its store plugins. OFF by default and must be run
    # HERE on the box — the app can never enable this itself, and no flag or
    # environment variable enables it non-interactively. Two artefacts, both
    # written only here: a sudoers grant on the two EXACT `systemctl start`
    # argvs for the pinned oneshot units (the wrapper they run gets NO grant of
    # its own), and the marker file that the helper, the units'
    # ConditionPathExists= and the wrapper itself all check. Deliberately NOT
    # folded into allow-system-updates: that one promises it "cannot install
    # new software", and this one is exactly that.
    DECKY_WRAP="/etc/couchside/couchside-decky-loader"
    DECKY_UNIT_TMPL="/etc/systemd/system/couchside-decky-loader@.service"
    DECKY_MARKER="/etc/couchside/allow-decky"
    DECKY_DECLINED="/etc/couchside/decky-optin-declined"
    DECKY_SUDOERS="/etc/sudoers.d/zz-couchside-decky"
    case "${2:-}" in
      on)
        [ -x "$DECKY_WRAP" ] && [ -f "$DECKY_UNIT_TMPL" ] || { echo "error: the Decky Loader manager is not installed — re-run install.sh first" >&2; exit 1; }
        # The material fact FIRST, in this wording (project_decky-manager.md §5).
        echo "Decky Loader runs as root from your home directory. On a Decky box, anyone"
        echo "who can act as your desktop user — including a paired phone, through the"
        echo "gamepad — can become root. That is Decky's design, not something Couchside"
        echo "can wall off."
        echo
        echo "Turning this on lets the Couchside app (and so anyone holding this box's"
        echo "pairing token):"
        echo
        echo "  * install, repair or remove Decky Loader as a ROOT service, downloaded"
        echo "    from GitHub over TLS — Decky publishes NO checksum for it, so TLS plus"
        echo "    a pinned download host is the only verification there is;"
        echo "  * install plugins from Decky's curated store. Decky Loader sha256-checks"
        echo "    each one against the store's hash, but plugins run as your user or,"
        echo "    when a plugin is flagged for it, AS ROOT."
        echo
        echo "The root work is one fixed procedure (/etc/couchside/couchside-decky-loader,"
        echo "root-owned, install|uninstall only) started through a pinned systemd unit."
        echo "Turn it off anytime:  couchside allow-decky off"
        echo
        confirm_tty 'Enable? [y/N]'; rc=$?
        [ "$rc" -eq 2 ] && exit 1
        [ "$rc" -eq 0 ] || { echo "Cancelled."; exit 0; }
        tmpf="$(mktemp)"
        cat > "$tmpf" <<GRANT
# couchside OPT-IN (couchside allow-decky): let the agent START exactly these
# two pinned oneshot units (install / uninstall Decky Loader) without a
# password. The wrapper they run has NO grant of its own, so this can never
# run it with any other argument. Remove with: couchside allow-decky off
$([ -f "$DECKY_UNIT_TMPL" ] && echo "$(id -un) ALL=(root) NOPASSWD: /usr/bin/systemctl start --no-block couchside-decky-loader@install.service")
$([ -f "$DECKY_UNIT_TMPL" ] && echo "$(id -un) ALL=(root) NOPASSWD: /usr/bin/systemctl start --no-block couchside-decky-loader@uninstall.service")
GRANT
        sudo visudo -cf "$tmpf" || { rm -f "$tmpf"; echo "sudoers validation failed — nothing installed" >&2; exit 1; }
        sudo install -m 0440 -o root -g root "$tmpf" "$DECKY_SUDOERS"
        # The marker: root-owned 0644 so the agent (the desktop user) can see it
        # but never write it. Its existence IS the consent.
        printf '# Written by `couchside allow-decky on`. While this file exists the Couchside\n# app may install/repair/remove Decky Loader and its plugins on this box.\n# Remove with: couchside allow-decky off\n' > "$tmpf"
        sudo install -m 0644 -o root -g root "$tmpf" "$DECKY_MARKER"
        rm -f "$tmpf"
        sudo rm -f "$DECKY_DECLINED"
        echo "Decky management from the app: on"
        ;;
      off)
        sudo rm -f "$DECKY_SUDOERS" "$DECKY_MARKER"
        echo "Decky management from the app: off"
        ;;
      ""|status)
        if sudo test -e "$DECKY_MARKER" 2>/dev/null; then
          echo "Decky management from the app: on"
        else
          echo "Decky management from the app: off"
        fi
        [ -x "$DECKY_WRAP" ] && [ -f "$DECKY_UNIT_TMPL" ] \
          || echo "(the Decky Loader manager is not installed — re-run install.sh before turning it on)"
        ;;
      *) echo "usage: couchside allow-decky on|off|status" >&2; exit 2 ;;
    esac
    ;;
  allow-launchers)
    # Opt-in: let the phone app CREATE custom launchers (POST /api/launchers).
    # OFF by default. A launcher's argv is run verbatim as the desktop user, so
    # remote creation is arbitrary user-level command exec for any token holder.
    # Must be set HERE on the box, not by the app. Triggering launchers you
    # already defined is unaffected; this only gates minting new ones remotely.
    case "${2:-}" in
      on|off)
        val="false"; [ "$2" = "on" ] && val="true"
        # NO sudo, same as allow-updates above: the desktop user owns the state
        # dir, and a sudo write would os.replace() the file into root ownership
        # — after which the agent (which runs as that user) can no longer rewrite
        # it, and every TV pairing / launcher edit 500s. This verb used to shell
        # out with sudo AND at the wrong path; both halves are the fix.
        python3 - "$val" "$CFG" <<'PY' || { echo "failed to update config" >&2; exit 1; }
import json, os, sys
val = sys.argv[1] == "true"
p = sys.argv[2]
try:
    with open(p) as f: d = json.load(f)
    if not isinstance(d, dict): d = {}
except Exception:
    d = {}
d["allow_app_launchers"] = val
os.makedirs(os.path.dirname(p), exist_ok=True)
tmp = p + ".tmp"
with open(tmp, "w") as f: json.dump(d, f, indent=2)
os.replace(tmp, p)
PY
        _restart_agent
        echo "App-created launchers: ${2}  (${CFG})"
        ;;
      ""|status)
        # Print the file that was read. A status line that names its source
        # cannot silently report on a config nothing loads, which is exactly
        # how this verb lied for as long as it did.
        grep -q '"allow_app_launchers"[[:space:]]*:[[:space:]]*true' "$CFG" 2>/dev/null \
          && echo "App-created launchers: on  (${CFG})" \
          || echo "App-created launchers: off  (${CFG})"
        ;;
      *) echo "usage: couchside allow-launchers on|off" >&2; exit 2 ;;
    esac
    ;;
  new-token)
    # Revocation: mint a NEW bearer token, invalidating every paired phone at
    # once. This is the remedy for a lost/stolen phone or a token that leaked
    # (scrollback, screenshot, screen share): the agent has ONE shared token,
    # so cutting off one device means rotating it for all of them. The token
    # itself is never printed (same rule as the install banner, KI-022) — the
    # new QR carries it to the camera and nowhere else.
    TOKEN_FILE="/etc/couchside/token"
    echo "This mints a NEW pairing token and restarts the agent."
    echo "EVERY paired phone stops working until it re-pairs (scan the new QR"
    echo "or PIN-pair again from the app's Setup tab)."
    printf 'Continue? [y/N] '
    ans=""
    read -r ans </dev/tty 2>/dev/null || { echo; echo "No terminal for the prompt — rerun from an interactive shell."; exit 1; }
    case "$ans" in y|Y|yes|YES) ;; *) echo "Cancelled."; exit 0 ;; esac
    if command -v openssl >/dev/null 2>&1; then
      new="$(openssl rand -hex 24)"
    else
      new="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
    fi
    # Canonical first: the agent reads /etc/couchside/token before anything
    # else, so this write IS the revocation. Recreate the directory if an OS
    # update removed it.
    sudo mkdir -p "$(dirname "$TOKEN_FILE")"
    printf '%s\n' "$new" | sudo tee "$TOKEN_FILE" >/dev/null || { echo "failed to write $TOKEN_FILE" >&2; exit 1; }
    sudo chmod 600 "$TOKEN_FILE"
    sudo chown "$(id -un)" "$TOKEN_FILE"
    # Mirror (the agent's fallback if the file above is ever lost). The agent
    # also re-syncs it on start, so a failure here is not fatal.
    STATE_TOKEN="/var/lib/couchside/token"
    if sudo test -d "$(dirname "$STATE_TOKEN")"; then
      { printf '%s\n' "$new" | sudo tee "$STATE_TOKEN" >/dev/null && sudo chmod 600 "$STATE_TOKEN" && sudo chown "$(id -un)" "$STATE_TOKEN"; } \
        || echo "note: could not update $STATE_TOKEN (the agent re-syncs it on restart)" >&2
    fi
    # Restart so the auth gate compares against the NEW token (the agent loads
    # it at startup; without this the old token would still authorize).
    _restart_agent
    echo "New token minted. Old pairings are now invalid."
    echo "Show the new pairing QR on this box's screen with:  couchside pair"
    ;;
  tls)
    # On-wire encryption (agent >= 2.9.88 defaults ON: HTTPS beside plaintext,
    # dual-listen). This flips config.json's tls.enabled and restarts the
    # agent. Config lives in the user-owned state dir, so no sudo — same as
    # allow-updates. Uses the hoisted $CFG (one source of truth for all verbs).
    case "${2:-status}" in
      on|off)
        if [ "$2" = "off" ]; then
          echo "NOTE: a phone that already pinned this box's certificate FAILS"
          echo "CLOSED rather than silently downgrading to plaintext — after"
          echo "turning TLS off, such a phone will show the box as unreachable"
          echo "until you remove and re-pair it."
        fi
        val="false"; [ "$2" = "on" ] && val="true"
        python3 - "$val" "$CFG" <<'PY' || { echo "failed to update config" >&2; exit 1; }
import json, os, sys
val = sys.argv[1] == "true"
p = sys.argv[2]
try:
    with open(p) as f: d = json.load(f)
    if not isinstance(d, dict): d = {}
except Exception:
    d = {}
tls = d.get("tls")
if not isinstance(tls, dict): tls = {}
tls["enabled"] = val
d["tls"] = tls
os.makedirs(os.path.dirname(p), exist_ok=True)
tmp = p + ".tmp"
with open(tmp, "w") as f: json.dump(d, f, indent=2)
os.replace(tmp, p)
PY
        _restart_agent
        echo "TLS (HTTPS listener): ${2}"
        ;;
      status)
        # LIVE state, not the config's opinion: /api/ping advertises tls_port
        # only while the HTTPS listener is actually up (a box without openssl
        # degrades closed to plaintext even with tls.enabled true).
        PORT="$(python3 - "$CFG" <<'PY' 2>/dev/null || echo 8787
import json, sys
try:
    with open(sys.argv[1]) as f:
        print(json.load(f).get("port") or 8787)
except Exception:
    print(8787)
PY
)"
        ping="$(curl -fsS --max-time 3 "http://127.0.0.1:${PORT}/api/ping" 2>/dev/null)"
        if [ -z "$ping" ]; then
          echo "agent not reachable on 127.0.0.1:${PORT} — is the service running?"
          exit 1
        fi
        printf '%s' "$ping" | python3 -c 'import json,sys
d = json.load(sys.stdin)
p = d.get("tls_port")
if p:
    print("TLS: on — HTTPS listener on port %s" % p)
    print("  cert sha256: %s" % d.get("tls_fp", "?"))
    print("  spki sha256: %s" % d.get("tls_spki", "?"))
else:
    print("TLS: off — plaintext only")'
        ;;
      *) echo "usage: couchside tls on|off|status" >&2; exit 2 ;;
    esac
    ;;
  help|-h|--help|"")
    cat <<USAGE
couchside — manage the Couchside agent on this box
  couchside update          show the release notes, then update on confirm
  couchside update -y       update without the prompt
  couchside portal status|enable|disable|headless   manage the optional Portal beta on supported devices
  couchside portal startup-enable|startup-disable   choose streaming support for future Steam Machine boots
  couchside virtual-controller --handheld   add the Steam tile and find a PC without a phone
  couchside virtual-controller [USER@]HOST   set up the controller using SSH from the handheld
  couchside allow-updates on|off   let (or stop) the phone app trigger updates
  couchside allow-system-updates on|off   let the app run system package updates (root, via fixed wrappers)
  couchside allow-decky on|off|status     let the app install/manage Decky Loader + plugins (root; shows what it grants first)
  couchside allow-launchers on|off let (or stop) the phone app create launchers
  couchside allow-ports on|off|status     let the app install/remove game ports (engine-only; you supply your own game dump)
  couchside new-token       mint a new pairing token (revokes EVERY paired phone)
  couchside tls on|off|status      the HTTPS listener (on by default; status shows
                            the live cert fingerprints)
  couchside pair            show the pairing QR on this box's screen
  couchside version         print the installed agent version
  couchside status          show the agent service status
Decky Loader panel off (remembered across updates) / back on:
  curl -fsSL https://couchside.tv/install.sh | bash -s -- --no-decky   (or --decky)
USAGE
    ;;
  *)
    echo "couchside: unknown command '${1}'  (try: couchside help)" >&2
    exit 2
    ;;
esac
CLIEOF
chmod +x "$CLI"
note "wrote $CLI"

# ---------------------------------------------------------------------------
# (c2) Detached update fast-path — restart without a password, or finish clean
# ---------------------------------------------------------------------------
# Everything from here down needs GENERAL root (mkdir /etc/couchside, install
# wrappers, write sudoers, install the unit). The phone's app-triggered update
# runs this installer DETACHED (no controlling terminal), so it can neither type
# a sudo password nor, on a box whose 'deck'/user has a password set, get root at
# all -- and `set -e` then aborts right here, BEFORE the service restart, leaving
# the freshly-downloaded agent on disk but the OLD one still running. That is the
# stall a real Legion Go S hit (2026-07-23).
#
# On an EXISTING install only the agent BINARY normally changes, and it is
# already replaced above (signature-verified). So when we have no way to run the
# privileged setup, don't barrel into a sudo we can't answer: reload the new
# binary via the helper's fixed restart verb, or the exact NOPASSWD grant
# on installations without a helper. Neither path edits system permissions.
#
# Gate on couchside.service being ACTIVE -- i.e. it IS the live system agent, so
# restarting it reloads the binary we just replaced. That holds even when Decky
# is ALSO installed (the reported Legion Go S ran couchside.service active AND had
# Decky). Decky can also manage this same system unit. An inactive service
# is never started by the quick update path.
# A box whose /etc token was lost but whose agent (>= 2.9.114) is serving from
# the STATE_DIR mirror (or a minted token) is still a live install: accept either
# copy, or a phone-triggered update on exactly that box would fall into the sudo
# section below and abort detached.
# This path writes NOTHING under /etc, so it cannot repair a box whose OS update
# took part of /etc away (a SteamOS image update drops /etc/couchside, the udev
# rules and modules-load; docs/memory/steamos-etc-persistence.md). Say so plainly
# rather than report a clean update over a damaged install. Readable as the
# desktop user: the token is theirs, the rest are world-readable. (The sudo grant
# cannot be checked from here -- /etc/sudoers.d is root-only -- the agent's
# install_health does that.)
_cs_quick_path_damage_note() {
    local p lost=""
    for p in "$TOKEN_FILE" /etc/udev/rules.d/99-couchside-uinput.rules \
             /etc/modules-load.d/couchside-uinput.conf \
             /etc/udev/rules.d/99-couchside-rtc.rules; do
        [ -s "$p" ] || lost="$lost $p"
    done
    [ -n "$lost" ] || return 0
    note "WARNING: this box's installation is damaged -- missing:$lost"
    note "(an OS update can remove these). A quick update cannot restore them."
    note "Re-run the installer from a terminal on the box (Desktop Mode on a Deck):"
    note "  curl -fsSL https://couchside.tv/install.sh | bash$(_cs_optout_flags)"
}
# " -s -- --no-sudoers" when the (g1) manifest says this box was installed with
# --no-sudoers, so the repair we print never installs the grant the owner
# declined. Read as this user (the manifest is ours); no manifest = no flags.
_cs_optout_flags() {
    local m="$STATE_DIR/install-manifest"
    if [ -f "$m" ] && [ ! -L "$m" ] && grep -qx 'token_canonical' "$m" 2>/dev/null \
       && ! grep -qx 'sudoers_grant' "$m" 2>/dev/null; then
        printf ' -s -- --no-sudoers'
    fi
}
# This installer also runs under older agents. Keep the local request fixed
# here so the repair works on the update that first delivers a new agent.
# Only a missing listener allows the legacy sudo path. Once connected, even
# a lost reply can mean the restart was queued, so never issue a second one.
_cs_restart_with_helper() {
    python3 -IB - <<'PYRESTART'
import json
import socket

with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
    client.settimeout(10)
    try:
        client.connect("/run/couchside/helper.sock")
    except (FileNotFoundError, ConnectionRefusedError):
        raise SystemExit(3)
    except OSError:
        raise SystemExit(1)
    try:
        client.sendall(b'{"verb":"unit.restart","arg":"couchside"}\n')
        with client.makefile("rb") as stream:
            line = stream.readline(65537)
        if len(line) > 65536 or not line.endswith(b"\n"):
            raise SystemExit(1)
        reply = json.loads(line)
    except (OSError, ValueError):
        raise SystemExit(1)
    if not isinstance(reply, dict) or reply.get("ok") is not True:
        raise SystemExit(1)
PYRESTART
}

if [ "$CAN_PRIVILEGE" -eq 0 ] && { [ -s "$TOKEN_FILE" ] || [ -s "$STATE_DIR/token" ]; } \
   && systemctl is-active --quiet couchside.service 2>/dev/null; then
    # systemd can stop this installer along with the old service. Clean up
    # the downloads and report damage before asking it to queue the restart.
    _cs_quick_path_damage_note
    trap - EXIT
    _cs_cleanup
    say "Requesting a Couchside service restart"
    if _cs_restart_with_helper; then
        say "Couchside helper queued the service restart."
    elif [ "$?" -ne 3 ]; then
        say "Restart unconfirmed. Check the running version before retrying."
        exit 1
    elif sudo -n systemctl restart --no-block couchside.service 2>/dev/null; then
        say "Queued the Couchside service restart using the existing restart permission."
    else
        say "Restart unavailable. Try Decky → Couchside → Restart service."
        note "The agent was downloaded, but this device needs permission to reload it."
        note "To repair the installation from a terminal on the box, run:"
        note "  curl -fsSL https://couchside.tv/install.sh | bash$(_cs_optout_flags)"
        exit 1
    fi
    note "Quick update: agent binary only. Check the running version in the app."
    exit 0
fi

# ---------------------------------------------------------------------------
# (d) Token: /etc/couchside/token (sudo from here on)
# ---------------------------------------------------------------------------
say "Setting up $ETC_DIR (sudo may prompt for your password)"
sudo mkdir -p "$ETC_DIR"

# Read a token candidate SAFELY into a shell value (KI-093). Refuses a symlink,
# accepts only one token-shaped line, and prints it; empty on reject. Root then
# writes the validated VALUE into root-owned /etc -- never a copy through the
# candidate path. WHO reads depends on who owns the directory:
#   _safe_token_from PATH        as this user -- for the STATE_DIR mirror. That
#                                dir is user-owned (e0), so its contents are
#                                user-controlled; root must not open them.
#                                (No sudo: install.sh refuses root and already
#                                runs AS $USER_NAME.)
#   _safe_token_from PATH root   as root -- ONLY for /etc/<old-name>/token,
#                                whose directory is root-owned 0755 so the user
#                                cannot plant anything there, and whose token
#                                may be root-only 0600 on a never-upgraded box.
_safe_token_from() {
    local src="$1" S="" v
    [ "${2:-}" = root ] && S=sudo
    $S test -f "$src" 2>/dev/null || return 1
    $S test -L "$src" 2>/dev/null && return 1
    v="$($S head -n 1 -- "$src" 2>/dev/null | tr -d '\r\n')" || return 1
    case "$v" in ''|*[!A-Za-z0-9_-]*) return 1 ;; esac
    [ "${#v}" -ge 16 ] && [ "${#v}" -le 256 ] || return 1
    printf '%s' "$v"
}

# A regular, non-empty, non-symlink canonical token is authoritative. Anything
# else at that path is damage and is rebuilt below.
CANON_OK=0
if sudo test -f "$TOKEN_FILE" && sudo test -s "$TOKEN_FILE" && ! sudo test -L "$TOKEN_FILE"; then
    CANON_OK=1
fi
MIGRATED_VALUE=""
MIGRATED_FROM=""
if [ "$CANON_OK" -eq 1 ]; then
    note "token already exists, keeping it (existing phone pairings keep working)"
else
    # The agent (>= 2.9.114) keeps a MIRROR of the token in STATE_DIR, which
    # survived when a SteamOS 3.8.28 update removed /etc/couchside/token on a
    # user's Deck. If the canonical file is gone but the mirror is a valid token,
    # THAT is the token the phones are paired to RIGHT NOW -- restore it; minting
    # a fresh one here would silently break every pairing that still worked.
    #
    # The mirror OUTRANKS every pre-rename install: a leftover /etc/couchpilot or
    # /etc/rescue-agent token is from an install retired long ago (section (i)
    # keeps those dirs on purpose), and letting it win would un-pair every phone.
    # Old installs are consulted ONLY when there is no valid mirror
    # (tests/test_installer_token_order.sh).
    if v="$(_safe_token_from "$STATE_DIR/token")"; then
        MIGRATED_VALUE="$v"; MIGRATED_FROM="$STATE_DIR/token"
    else
        # Prior installs live under root-owned /etc/<name>: not user-plantable,
        # so read as root (the token may be root-only 0600 on a box that never
        # upgraded), same symlink + shape guard. OLD_INSTALLS is oldest-first
        # and the last hit wins.
        for entry in "${OLD_INSTALLS[@]}"; do
            old_token="${entry%%|*}/token"
            if v="$(_safe_token_from "$old_token" root)"; then
                MIGRATED_VALUE="$v"; MIGRATED_FROM="$old_token"
            fi
        done
    fi
fi
# Root writes only a VALIDATED VALUE. `rm -f` first, so `tee` always creates a
# fresh regular file at $TOKEN_FILE rather than writing into whatever is there.
if [ "$CANON_OK" -eq 1 ]; then
    :
elif [ -n "$MIGRATED_VALUE" ]; then
    note "migrating token from $MIGRATED_FROM (existing phone pairings keep working)"
    sudo rm -f "$TOKEN_FILE"
    printf '%s\n' "$MIGRATED_VALUE" | sudo tee "$TOKEN_FILE" > /dev/null
else
    note "generating new pairing token"
    # FRESH install (no valid token anywhere) -- the ONE case the pairing tutorial
    # auto-opens for. The branches above keep their token, so re-runs and
    # upgrades leave FRESH_TOKEN at 0 and stay silent.
    FRESH_TOKEN=1
    sudo rm -f "$TOKEN_FILE"
    if command -v openssl >/dev/null 2>&1; then
        openssl rand -hex 24 | sudo tee "$TOKEN_FILE" > /dev/null
    else
        python3 -c 'import secrets; print(secrets.token_hex(24))' | sudo tee "$TOKEN_FILE" > /dev/null
    fi
fi
# Daemon reads the token as the desktop user, so enforce every run.
sudo chmod 600 "$TOKEN_FILE"
sudo chown "$USER_NAME" "$TOKEN_FILE"

# ---------------------------------------------------------------------------
# (e0) State dir for the agent-mutated config (user-owned; see STATE_DIR note).
# Older installs kept config.json inside the root-owned $ETC_DIR, where the
# non-root agent couldn't write it (every TV pairing / launcher edit 500'd).
# Create the user-owned state dir and migrate any legacy config into it.
# ---------------------------------------------------------------------------
sudo mkdir -p "$STATE_DIR"
sudo chown "$USER_NAME" "$STATE_DIR"
sudo chmod 700 "$STATE_DIR"
# Mirror the canonical token into STATE_DIR (0600, user-owned). The agent reads
# /etc/couchside/token first and falls back to this copy only if that file is
# ever lost. ALWAYS overwrite: the canonical file is the truth, so after any
# rotation (new-token, the Decky plugin's Regenerate) the mirror must follow.
# Written AS THIS USER, no sudo (install.sh refuses root and runs as $USER_NAME):
# temp file + mv inside the dir they own, so root never writes through a path
# under STATE_DIR and nothing planted there can redirect a privileged write
# (KI-093). $TOKEN_FILE is user-readable after the chown just above.
( umask 077; t="$STATE_DIR/.token.$$"; cp -- "$TOKEN_FILE" "$t" && mv -f -- "$t" "$STATE_DIR/token" )
LEGACY_CONFIG="${ETC_DIR}/config.json"
if sudo test -s "$LEGACY_CONFIG" && ! sudo test -L "$LEGACY_CONFIG" && ! [ -s "$CONFIG_FILE" ]; then
    note "migrating config $LEGACY_CONFIG -> $CONFIG_FILE (pairings preserved)"
    # KI-093 rule: root READS from root-owned /etc (not user-plantable) and THIS
    # USER writes into the user-owned STATE_DIR via temp+mv. The old
    # `sudo mv; sudo chown; sudo chmod` trio operated as root through the user
    # dir -- a planted symlink between the steps redirected the chown. A symlink
    # sitting at $CONFIG_FILE is replaced by the mv, never followed.
    # `[ -s "$t" ]` before the mv: a failed/denied root read yields an EMPTY pipe
    # with rc 0 from the inner cat, and landing a 0-byte config would make (e)
    # mint a fresh default and strand the legacy pairings for good (review nit).
    if sudo cat -- "$LEGACY_CONFIG" | ( umask 077; t="$STATE_DIR/.config.$$"; cat > "$t" && [ -s "$t" ] && mv -f -- "$t" "$CONFIG_FILE" || { rm -f -- "$t"; false; } ); then
        sudo rm -f -- "$LEGACY_CONFIG"
    else
        note "  could not write $CONFIG_FILE; leaving $LEGACY_CONFIG in place"
    fi
fi

# ---------------------------------------------------------------------------
# (e0) Which display manager is actually ENABLED?
#
# systemd maintains the answer for us: display-manager.service is an alias
# symlink to the enabled manager's unit — the same probe CachyOS's own
# steamos-session-select uses. The old probe (`systemctl cat sddm.service`)
# answered "is the sddm PACKAGE installed", which lies on a plasmalogin box
# that still carries sddm on disk: the restart-session action then aimed
# `systemctl restart sddm` at a manager that was not running, i.e. STARTED a
# second display manager over the live session. VERIFIED on real CachyOS
# hardware 2026-07-30 (enabled: plasmalogin.service, /etc/sddm.conf.d absent).
#
# The name is ALLOWLISTED before it goes anywhere near sudoers or config.json
# (§ reject rather than sanitise): anything but the two conf-dir managers the
# agent can drive collapses to "no manager", which skips the grants and the
# action entirely — the agent degrades closed and the card/button never appear.
# ---------------------------------------------------------------------------
DM_UNIT="$(systemctl show -p Id --value display-manager 2>/dev/null || true)"
DM_NAME="${DM_UNIT%.service}"
case "$DM_NAME" in
    sddm|plasmalogin)
        note "display manager: $DM_NAME" ;;
    *)
        DM_NAME="" ;;
esac
# The drop-in dir must EXIST before the boot-session feature can work: the
# sudoers grant names only the file, and `sudo tee` cannot create parent
# directories. SteamOS/Bazzite/CachyOS ship the dir; vanilla Arch SDDM installs
# often do not until an admin creates it. The agent refuses the capability when
# the dir is missing, so creating it here is what arms the feature.
if [ -n "$DM_NAME" ]; then
    sudo install -d -m 0755 "/etc/${DM_NAME}.conf.d"
fi

# ---------------------------------------------------------------------------
# (e) Initial config.json (only if absent)
# ---------------------------------------------------------------------------
# No sudo on $CONFIG_FILE, read or write: it lives in the user-owned STATE_DIR and
# install.sh runs as that user. A root `install`/`test` here operated through a
# user-controlled path (KI-093 class; GNU install's path-based chmod follows a
# symlink swapped in after the create -- reproduced 98/3000 in review).
if [ -s "$CONFIG_FILE" ]; then
    say "Config $CONFIG_FILE already exists, keeping it"
else
    say "Generating initial $CONFIG_FILE"
    if [ -n "$DM_NAME" ]; then
        note "adding $DM_NAME.service to the watchlist + restart-session action"
    else
        note "no supported display manager on this box, skipping the session-restart action"
    fi
    HAVE_KODI=0
    if command -v flatpak >/dev/null 2>&1 && flatpak info tv.kodi.Kodi >/dev/null 2>&1; then
        HAVE_KODI=1
        note "found Kodi flatpak, adding a stop-kodi action"
    fi
    DM_NAME="$DM_NAME" HAVE_KODI="$HAVE_KODI" python3 - > "$WORK_DIR/config.json" <<'PYEOF'
import json, os

dm = os.environ.get("DM_NAME", "")
have_kodi = os.environ.get("HAVE_KODI") == "1"

units = []
if dm:
    units.append({"name": "%s.service" % dm, "scope": "system"})
units.append({"name": "couchside.service", "scope": "system"})

actions, order = {}, []
if dm:
    actions["restart-session"] = {
        "label": "Restart Session",
        "description": "Restart the display session (%s), fixes a wedged/black screen" % dm,
        "danger": "high",
        "cmd": ["sudo", "systemctl", "restart", dm],
        "user_env": False, "detached": False,
    }
    order.append("restart-session")
if have_kodi:
    actions["stop-kodi"] = {
        "label": "Stop Kodi",
        "description": "Stop the Kodi flatpak, relaunch it from Game Mode",
        "danger": "medium",
        "cmd": ["flatpak", "kill", "tv.kodi.Kodi"],
        "user_env": True, "detached": False,
    }
    order.append("stop-kodi")
actions["reboot"] = {
    "label": "Reboot", "description": "Reboot the box", "danger": "high",
    "cmd": ["sudo", "systemctl", "reboot"], "user_env": False, "detached": True,
}
actions["poweroff"] = {
    "label": "Power Off", "description": "Power off the box", "danger": "high",
    "cmd": ["sudo", "systemctl", "poweroff"], "user_env": False, "detached": True,
}
order += ["reboot", "poweroff"]

print(json.dumps({"units": units, "actions": actions, "action_order": order}, indent=2))
PYEOF
    # User-owned so the agent (running as the desktop user) can rewrite it on
    # every TV pairing / launcher edit. 0600 — it holds TV client certs/keys.
    ( umask 077; t="$STATE_DIR/.config.$$"; cp -- "$WORK_DIR/config.json" "$t" && mv -f -- "$t" "$CONFIG_FILE" )
fi

# ---------------------------------------------------------------------------
# (f) Sudoers rule: security-sensitive, so here is exactly what gets written
# ---------------------------------------------------------------------------
if [ "$NO_SUDOERS" -eq 1 ]; then
    say "Skipping sudoers rule (--no-sudoers)"
    note "WARNING: without $SUDOERS_FILE, high-danger actions"
    note "(restart-session / reboot / poweroff) and system-journal reads WILL FAIL:"
    note "the daemon has no TTY, so sudo cannot prompt for a password."
else
    say "Installing sudoers rule at $SUDOERS_FILE"
    note "This grants user '$USER_NAME' passwordless sudo for EXACTLY these commands"
    note "(and nothing else). The daemon needs them because it runs with no TTY:"
    # Install the fixed-arg journal wrapper that the sudoers rule below grants.
    # Root-owned, in the root-owned ETC_DIR, so the desktop user can execute but
    # never modify it (modifiable => root-code injection via the sudo grant).
    cat > "$WORK_DIR/couchside-journal" <<'JWRAP'
#!/usr/bin/env bash
# couchside-journal <unit> <lines>: read ONE system unit's journal, safely.
# The Couchside sudoers rule grants ONLY this script. It validates its inputs
# and calls journalctl with a fixed option set, so --file/--directory can never
# be injected (arbitrary-file read as root) the way a wildcard rule on
# journalctl itself would allow.
set -euo pipefail
unit="${1:-}"
lines="${2:-200}"
# Unit: a strict systemd unit name — no leading dash, slash, space, or option.
case "$unit" in
    ''|-*|*/*|*[[:space:]]*) echo "couchside-journal: invalid unit" >&2; exit 2 ;;
esac
case "$unit" in
    *.service|*.socket|*.target|*.timer|*.mount|*.scope|*.slice|*.path|*.device|*.swap|*.automount) : ;;
    *) echo "couchside-journal: invalid unit" >&2; exit 2 ;;
esac
# Lines: positive integer, clamped to 1..2000.
case "$lines" in ''|*[!0-9]*) lines=200 ;; esac
if [ "$lines" -lt 1 ]; then lines=1; fi
if [ "$lines" -gt 2000 ]; then lines=2000; fi
exec journalctl -u "$unit" -n "$lines" --no-pager -o short-iso
JWRAP
    sudo install -m 0755 -o root -g root "$WORK_DIR/couchside-journal" "$JOURNAL_WRAPPER"

    cat > "$WORK_DIR/couchside-sudoers" <<SUDOERS
# couchside: allow the Couchside agent (running as $USER_NAME, no TTY) to run
# exactly the privileged commands it needs, without a password.
SUDOERS
    # Display-manager grants: written ONLY for the manager this box actually
    # enables ($DM_NAME, allowlisted above). Through agent 2.9.65 the sddm
    # grants were written unconditionally, and the agent treated their mere
    # presence as proof SDDM was in charge — on a plasmalogin box it then
    # advertised a working boot-session backend that wrote into a directory
    # the box does not have. The grant now names the detected manager, and a
    # box with no supported manager gets NO grant: the agent degrades closed
    # and the card/button never render.
    if [ -n "$DM_NAME" ]; then
        cat >> "$WORK_DIR/couchside-sudoers" <<SUDOERS
# Restart the enabled display manager ($DM_NAME) — the fix-a-black-screen
# rescue action. Fixed unit, detected at install time, never client input.
$USER_NAME ALL=(root) NOPASSWD: /usr/bin/systemctl restart $DM_NAME
# Boot session default (game / desktop / last). The PATH IS FIXED IN THE RULE,
# so this grants writing exactly one file and nothing else -- not tee in
# general. The agent composes the whole body from its own frozen table; the
# phone only ever selects a mode from a closed set. Our own drop-in sorts after
# the distro's own *.conf files, so removing this one file restores the box's
# original boot behaviour exactly, with nothing of theirs edited.
#
# zzz- is load-bearing: SDDM and plasmalogin read <confdir>/*.conf
# alphabetically and the LAST file wins, and steamos-session-select owns
# zz-steamos-autologin.conf -- so "zz-couchside" sorted BEFORE it and was
# silently overridden every time that script ran, which is on every Couch Mode
# switch. zzz- sorts after it and therefore actually applies.
$USER_NAME ALL=(root) NOPASSWD: /usr/bin/tee /etc/$DM_NAME.conf.d/zzz-couchside-session.conf
SUDOERS
    fi
    if [ "$DM_NAME" = "sddm" ]; then
        cat >> "$WORK_DIR/couchside-sudoers" <<SUDOERS
# The old zz- path stays granted so an updating SDDM box can BLANK its stale
# pre-2.9.64 file; without the grant that orphaned [Autologin] stanza would
# linger forever. Each grant is one exact path -- never a directory, never a
# glob. (Only SDDM boxes ever had the legacy file.)
$USER_NAME ALL=(root) NOPASSWD: /usr/bin/tee /etc/sddm.conf.d/zz-couchside-session.conf
SUDOERS
    fi
    cat >> "$WORK_DIR/couchside-sudoers" <<SUDOERS
$USER_NAME ALL=(root) NOPASSWD: /usr/bin/systemctl reboot
$USER_NAME ALL=(root) NOPASSWD: /usr/bin/systemctl poweroff
$USER_NAME ALL=(root) NOPASSWD: /usr/bin/systemctl suspend
# Decky Loader's plugin_loader.service dies whenever Steam's CEF restarts and
# exits cleanly, so systemd never revives it — the Decky panel silently
# vanishes until reboot. This fixed-argument grant lets the app's "Restart
# Decky" action recover it. Granted even when Decky isn't installed yet: the
# agent only OFFERS the action when the unit file exists, and a restart of a
# nonexistent unit is a no-op — while a box that gains Decky later would
# otherwise need install.sh re-run before the recovery action could appear.
$USER_NAME ALL=(root) NOPASSWD: /usr/bin/systemctl restart plugin_loader
# App-triggered updates: the phone can fire the signed installer to update the
# box. On a system-service install that update must RESTART couchside.service to
# load the new agent, but it runs DETACHED with no terminal to type a sudo
# password into -- so without this it downloads the new agent and never reloads
# it (the box keeps running the old version, its update screen spins forever).
# This grant is EXACTLY-argument (fixed unit, fixed --no-block) and adds NO
# privilege: couchside.service already runs $USER_NAME's OWN code as $USER_NAME,
# so restarting it only reloads code the user already fully controls -- never
# anything as root. --no-block is load-bearing: the detached updater lives inside
# this very unit's cgroup, so a blocking restart would SIGTERM the updater
# mid-wait; --no-block enqueues the job and returns before the stop begins.
$USER_NAME ALL=(root) NOPASSWD: /usr/bin/systemctl restart --no-block couchside.service
# System-journal reads go through a fixed-argument, root-owned wrapper that
# validates the unit + line count and calls journalctl with a locked-down
# option set. Granting the wrapper (never journalctl itself) is the only way to
# block --file/--directory injection, which ANY wildcard rule on journalctl
# would permit (arbitrary-file read as root).
$USER_NAME ALL=(root) NOPASSWD: $JOURNAL_WRAPPER
SUDOERS
    echo "------------------------------------------------------------------"
    cat "$WORK_DIR/couchside-sudoers"
    echo "------------------------------------------------------------------"
    sudo visudo -cf "$WORK_DIR/couchside-sudoers"
    sudo install -m 0440 -o root -g root "$WORK_DIR/couchside-sudoers" "$SUDOERS_FILE"
    # Retire the pre-rename file: leaving it costs nothing functionally (the
    # zz- copy wins), but two files with overlapping rules is a debugging trap.
    sudo rm -f "$SUDOERS_FILE_LEGACY"
fi

# ---------------------------------------------------------------------------
# (f1b) Flatpak update wrapper (inert until the owner opts in)
# ---------------------------------------------------------------------------
# Installed ALWAYS, even with --no-sudoers: it is just a script and does nothing
# on its own. It becomes usable only when `couchside allow-system-updates on`
# adds the NOPASSWD grant naming EXACTLY this path (never `flatpak` itself), so a
# grant holder can run this one fixed update and no other flatpak operation.
if command -v flatpak >/dev/null 2>&1; then
    say "Installing the flatpak update wrapper ($FLATPAK_UPDATE_WRAPPER)"
    note "Inert until you run: couchside allow-system-updates on"
    cat > "$WORK_DIR/couchside-flatpak-update" <<'FPWRAP'
#!/usr/bin/env bash
# couchside-flatpak-update: update SYSTEM flatpaks, as root, with a FIXED command
# and NO accepted arguments. The Couchside opt-in sudoers grant names ONLY this
# script, so a grant holder can run this exact update and nothing else — never
# `flatpak install`, `run`, `override`, or a remote-add. Ignoring "$@" is
# load-bearing: it is what keeps the grant airtight (a wrapper that forwarded
# args would let the grant run any flatpak subcommand as root).
#
# Root bypasses the flatpak system-helper polkit check that denies the agent's
# own (sessionless) user — MEASURED on a real box 2026-07-22.
set -euo pipefail
exec flatpak update --system -y --noninteractive
FPWRAP
    sudo install -m 0755 -o root -g root \
        "$WORK_DIR/couchside-flatpak-update" "$FLATPAK_UPDATE_WRAPPER"
fi

# Atomic-OS update wrapper (inert until the owner opts in), same rules as the
# flatpak one: fixed, root-owned, its mode validated to check|apply and never
# forwarded, so the grant on it can't reach another rpm-ostree/steamos-update
# subcommand (rpm-ostree can layer packages, override, rebase).
#
# DELIBERATELY no pacman path here. Rolling-release full-upgrades are a
# different risk profile than atomic image swaps (partial upgrades can leave an
# Arch box unbootable, and there is no rollback), so on CachyOS/Arch the
# app's OS-update button is honestly absent rather than dangerously present —
# the agent's os_updater_kind() already degrades closed when neither
# rpm-ostree nor steamos-update exists (verified live on CachyOS, 2026-07-30).
if command -v rpm-ostree >/dev/null 2>&1 || command -v steamos-update >/dev/null 2>&1; then
    say "Installing the OS update wrapper ($OS_UPDATE_WRAPPER)"
    note "Inert until you run: couchside allow-system-updates on"
    cat > "$WORK_DIR/couchside-os-update" <<'OSWRAP'
#!/usr/bin/env bash
# couchside-os-update [check|apply]: update the atomic OS image, as root.
# `apply` STAGES a new deployment for the NEXT BOOT — it does not reboot. The
# mode is validated to exactly check|apply and NEVER forwarded, so the sudoers
# grant on this script cannot be steered into another rpm-ostree/steamos-update
# subcommand. Root bypasses the polkit check that denies the sessionless agent.
set -euo pipefail
mode="${1:-apply}"
case "$mode" in
    check) rpm=(upgrade --check); steamos=(check) ;;
    apply) rpm=(upgrade);         steamos=() ;;
    *) echo "couchside-os-update: mode must be check or apply" >&2; exit 2 ;;
esac
if command -v rpm-ostree >/dev/null 2>&1; then
    exec rpm-ostree "${rpm[@]}"
elif command -v steamos-update >/dev/null 2>&1; then
    exec steamos-update "${steamos[@]}"
else
    echo "couchside-os-update: no supported OS updater" >&2; exit 3
fi
OSWRAP
    sudo install -m 0755 -o root -g root \
        "$WORK_DIR/couchside-os-update" "$OS_UPDATE_WRAPPER"
fi

# ---------------------------------------------------------------------------
# (f1c) Decky Loader manager: root wrapper + oneshot unit template
#       (inert until the owner opts in with `couchside allow-decky on`)
# ---------------------------------------------------------------------------
# Installed ALWAYS, even with --no-sudoers, like the two wrappers above: the
# wrapper is a script that refuses to do anything until /etc/couchside/
# allow-decky exists, and the unit template carries the same path as a
# ConditionPathExists=. Two gates, two callers (the helper's decky.loader verb
# and the opt-in sudoers grant) that both start the SAME unit, one procedure.
#
# Why the target user and home are BAKED IN rather than read at run time:
# upstream's installer resolves the user from $SUDO_USER and falls back to
# `/homebrew` when it is unset (decky-installer cli/install_release.sh :29-36,
# read 2026-09-06) — under a systemd unit there IS no SUDO_USER, and a root
# script that trusts its environment for a path under a home directory is a
# root script the desktop user can steer. Baking means the only run-time input
# is the mode word, validated to exactly install|uninstall.
#
# Why the bake REFUSES odd characters instead of escaping them: the bake is a
# `sed` substitution, and `&`, `|` and `\` each mean something to sed — a home
# containing one would silently corrupt every substituted line of the wrapper
# (the unit body is substituted by Python str.replace, which has no such trap,
# but the wrapper's own U=/H= lines go through sed). Reject, never sanitise
# (CLAUDE.md §3.6): a box whose home path is exotic simply does not get the
# feature, and the app reports the installer as not ready.
decky_bake_safe() {
    case "${1:-}" in
        ''|*[!A-Za-z0-9/._-]*) return 1 ;;
    esac
    return 0
}
# Where install.sh (g2) puts the helper, first choice first. A box that took
# the SteamOS fallback has it under /var/lib/couchside-root (KI-092). The old
# /var/lib/couchside/libexec location stays LAST, read-only: this list only
# feeds the version probe below, and a box that has not re-run the installer
# since KI-092 still has its helper there. Nothing here executes a candidate.
DECKY_HELPER_CANDIDATES="/usr/local/libexec/couchside-helper.py /var/lib/couchside-root/libexec/couchside-helper.py /var/lib/couchside/libexec/couchside-helper.py"
DECKY_OLD_HELPER=""
decky_helper_too_old() {
    # True (0) when the helper this box will END UP WITH predates the
    # decky.loader verb (< 1.1.0). Reachable for real: the helper assets are
    # fetched `|| true` and dropped when SHA256SUMS lacks them, while this
    # heredoc always lands — so without this check a release cut before
    # release-agent.sh published 1.1.0 would leave a wrapper the helper can
    # never start (the agent shows "helper outdated" forever). Refusing here
    # keeps the two in step: no wrapper -> the app says "re-run the installer"
    # once the assets exist. An unreadable VERSION counts as old (degrade
    # closed).
    #
    # The helper that LANDED THIS RUN is judged by ITS OWN VERSION line, not by
    # its mere presence: AGENT_BASE is releases/latest, so in the window
    # between this install.sh merging and release-agent.sh publishing 1.1.0
    # the fetched helper is still 1.0.0 (and still in the signed SHA256SUMS).
    # "Any helper landed -> not old" let exactly that case through (found in
    # review 2026-09-06): new wrapper + helper 1.0.0 = the state this guard
    # exists to prevent. Only a fetched helper >= 1.1.0 short-circuits.
    local p v
    _decky_helper_ver_ok() { python3 -c 'import sys
v = tuple(int(x) for x in sys.argv[1].split("."))
sys.exit(0 if v >= (1, 1, 0) else 1)' "${1:-0}" 2>/dev/null; }
    if [ -f "$WORK_DIR/couchside-helper.py" ]; then
        v="$(sed -n 's/^VERSION *= *"\([0-9][0-9.]*\)".*/\1/p' \
             "$WORK_DIR/couchside-helper.py" 2>/dev/null | head -n 1)"
        if _decky_helper_ver_ok "$v"; then return 1; fi
        DECKY_OLD_HELPER="$WORK_DIR/couchside-helper.py (fetched this run, VERSION ${v:-unreadable})"
        return 0
    fi
    for p in $DECKY_HELPER_CANDIDATES; do
        sudo test -f "$p" 2>/dev/null || continue
        v="$(sudo grep -m1 '^VERSION' "$p" 2>/dev/null \
             | sed -n 's/^VERSION *= *"\([0-9][0-9.]*\)".*/\1/p' || true)"
        if ! _decky_helper_ver_ok "$v"; then
            DECKY_OLD_HELPER="$p (VERSION ${v:-unreadable})"
            return 0
        fi
    done
    return 1
}
if ! decky_bake_safe "$HOME" || ! decky_bake_safe "$USER_NAME"; then
    note "SKIPPING the Decky Loader manager: your home path or user name contains a"
    note "character outside [A-Za-z0-9/._-], which the root wrapper cannot bake safely."
    note "(The app will report its installer as not ready; everything else works.)"
elif decky_helper_too_old; then
    note "SKIPPING the Decky Loader manager: the installed privileged helper"
    note "$DECKY_OLD_HELPER predates it (needs 1.1.0) and this run fetched no newer"
    note "helper — re-run the installer once the release assets are published."
else
    say "Installing the Decky Loader manager wrapper ($DECKY_WRAP)"
    note "Inert until you run: couchside allow-decky on"
    cat > "$WORK_DIR/couchside-decky-loader.tmpl" <<'DECKYWRAP'
#!/usr/bin/env bash
# couchside-decky-loader install|uninstall — FIXED procedure run as root by
# couchside-decky-loader@.service. The mode is the only input, validated to
# exactly install|uninstall and never forwarded. Target user/home are BAKED.
# RULE: root never follows a path under the user's home. Every write under $H
# is done AS THE USER (runuser) or into the root-owned services/ dir via
# install(1) (which unlinks its destination first); nothing is chown'ed to $U.
# The ownership/symlink check of ~/homebrew is minutes away from the writes
# (the download sits between them), so the check alone is not the invariant:
# pin_hb `cd -P`s INTO ~/homebrew and re-checks the directory it is actually
# inside, and every later mv/mkdir/install/rm is RELATIVE to that cwd — a
# rename+symlink of the path after the check (needs only write on $H) cannot
# redirect a relative write, because the cwd is the inode, not the name. The
# aside copy of services/ is staged in the root-only $TMP (never a predictable
# name under the user tree that could be pre-created as a symlink or a decoy
# directory to nest into / roll back from), and `mv -T` refuses to descend
# into an existing destination. Residual, stated: ~/homebrew must stay
# user-owned (plugins write there), so the user can still rename root's
# services/ between runs — Decky's design, not something this closes.
# Exit codes: 2 usage, 4 download/shape, 5 loader did not come up,
# 6 symlink/ownership refusal, 75 busy, 77 not opted in.
set -euo pipefail
U="__USER__"; H="__HOME__"; HB="$H/homebrew"
UNIT=/etc/systemd/system/plugin_loader.service; MARK=/etc/couchside/allow-decky
RUN=/run/couchside; LOCK=$RUN/decky-loader.lock; LOG=$RUN/decky-loader.log; RES=$RUN/decky-loader.result
# Every fetch is bounded: https only (a redirect to http:// is refused), connect
# and total timeouts, two retries. A stalled transfer can never hold the lock
# past the unit's TimeoutStartSec=900.
CURL=(curl -fsS --proto '=https' --proto-redir '=https' --connect-timeout 20 --max-time 300 --retry 2 -A couchside-decky-loader)
[ "$#" -eq 1 ] || { echo "usage: couchside-decky-loader install|uninstall" >&2; exit 2; }
case "$1" in install|uninstall) mode=$1 ;; *) echo "mode must be install or uninstall" >&2; exit 2 ;; esac
[ "$(id -u)" -eq 0 ] || { echo "must run as root" >&2; exit 2; }
install -d -m 0755 "$RUN"; exec 9>>"$LOCK"; chmod 0644 "$LOCK"
flock -w 15 9 || exit 75                    # bounded wait: a poll's LOCK_SH can no longer fail an op; a REAL holder -> touch NOTHING (its result is theirs)
TAG=""; TMP=""; PREV=""
res(){ printf '{"mode":"%s","state":"%s","ok":%s,"tag":"%s","at":%s}\n' "$mode" "$1" "$2" "$TAG" "$(date +%s)" >"$RES.tmp"; chmod 0644 "$RES.tmp"; mv -f "$RES.tmp" "$RES"; }
[ -f "$MARK" ] || { res refused false; echo "decky management not enabled (couchside allow-decky on)" >&2; exit 77; }
res running false                           # FIRST act under the lock, before any redirect or work
exec >"$LOG" 2>&1
# rollback runs from the EXIT trap with the cwd still pinned by pin_hb, so it
# is relative too: `rm -rf` of a planted symlink removes the LINK (never its
# target) and `mv -T` restores by rename(2), never nesting into a decoy dir.
rollback(){ if [ -n "$PREV" ] && [ -d "$PREV" ]; then rm -rf ./services; mv -T "$PREV" ./services; systemctl daemon-reload; systemctl enable --now plugin_loader 2>/dev/null || true; echo "rolled back to previous services/"; fi; }
# pin_hb: cd -P into ~/homebrew (the cwd becomes the INODE) and re-check the
# directory we are now inside — real, owned by $U. A swap that pointed the
# name at a root-owned tree lands here as exit 6, not as a root write there.
pin_hb(){ [ -d "$HB" ] && [ ! -L "$HB" ] || { echo "$HB missing or a symlink — refusing"; exit 6; }; cd -P "$HB" || exit 6; [ "$(stat -c %u .)" = "$(id -u "$U")" ] || { echo "$HB is not owned by $U — refusing"; exit 6; }; }
trap 'rc=$?; if [ $rc -eq 0 ]; then res done true; else rollback; journalctl -u plugin_loader -n 30 --no-pager 2>/dev/null || true; res failed false; fi; [ -n "$TMP" ] && rm -rf "$TMP"; exit $rc' EXIT
# Symlink refusal: every component root will write under must be a real directory owned by $U.
G="$(id -gn "$U")"                          # also proves the baked user still exists (set -e aborts otherwise)
[ -d "$H" ] && [ ! -L "$H" ] || { echo "home $H missing or a symlink"; exit 6; }
if [ -e "$HB" ]; then
  [ -d "$HB" ] && [ ! -L "$HB" ] && [ "$(stat -c %u "$HB")" = "$(id -u "$U")" ] || { echo "$HB is a symlink or not owned by $U — refusing"; exit 6; }
fi
if [ "$mode" = uninstall ]; then          # mirrors decky-installer cli/uninstall.sh + the daemon-reload it forgets; NO rm -rf /tmp/plugin_loader (user-controllable name, no product benefit)
  systemctl disable --now plugin_loader.service 2>/dev/null || true
  rm -f "$UNIT"
  if [ -d "$HB" ]; then pin_hb; if [ -d ./services ] && [ ! -L ./services ]; then rm -rf ./services; fi; fi
  for d in "$H/.steam/steam" "$H/.local/share/Steam" "$H/.var/app/com.valvesoftware.Steam/data/Steam"; do
    [ -d "$d" ] && [ ! -L "$d" ] && runuser -u "$U" -- rm -f "$d/.cef-enable-remote-debugging" || true
  done
  systemctl daemon-reload; echo "removed; $HB/plugins and settings kept"; exit 0
fi
TMP="$(mktemp -d)"
# Resolve the stable tag WITHOUT the rate-limited API: one un-followed hop of releases/latest/download
# (observed 2026-09-06 from a Mac: 302 -> .../releases/download/v3.2.8/PluginLoader). Host+shape pinned.
LATEST="https://github.com/SteamDeckHomebrew/decky-loader/releases/latest/download/PluginLoader"
if ! NEXT="$("${CURL[@]}" -o /dev/null -w '%{redirect_url}' "$LATEST")"; then NEXT=""; fi   # a curl FAILURE (not just a mis-shape) also reaches the fallback
if [[ ! "$NEXT" =~ ^https://github\.com/SteamDeckHomebrew/decky-loader/releases/download/(v[0-9]+(\.[0-9]+){1,3})/PluginLoader$ ]]; then
  if ! API="$("${CURL[@]}" -L -H 'Accept: application/vnd.github+json' https://api.github.com/repos/SteamDeckHomebrew/decky-loader/releases/latest)"; then echo "tag resolution failed"; exit 4; fi
  NEXT="$(printf '%s' "$API" | python3 -c 'import json,sys;m=json.load(sys.stdin);print([a["browser_download_url"] for a in m["assets"] if a["name"]=="PluginLoader"][0])')" || { echo "unexpected release json"; exit 4; }
  [[ "$NEXT" =~ ^https://github\.com/SteamDeckHomebrew/decky-loader/releases/download/(v[0-9]+(\.[0-9]+){1,3})/PluginLoader$ ]] || { echo "unexpected asset url: $NEXT"; exit 4; }
fi
TAG="${BASH_REMATCH[1]}"
"${CURL[@]}" -L --max-filesize 209715200 -o "$TMP/PluginLoader" "$NEXT" || { echo "download failed"; exit 4; }
python3 -c 'import os,sys;p=sys.argv[1];sys.exit(0 if os.path.getsize(p)>=5000000 and open(p,"rb").read(4)==b"\x7fELF" else 1)' "$TMP/PluginLoader" || { echo "download is not a plausible PluginLoader"; exit 4; }
# Unit: the tag-pinned upstream file if its shape checks out, else the embedded v3.2.8 copy (byte-identical to main at design time).
if ! "${CURL[@]}" -L -o "$TMP/unit" "https://raw.githubusercontent.com/SteamDeckHomebrew/decky-loader/$TAG/dist/plugin_loader-release.service" \
   || ! grep -q '^ExecStart=\${HOMEBREW_FOLDER}/services/PluginLoader$' "$TMP/unit" || ! grep -q '^User=root$' "$TMP/unit"; then
  cat >"$TMP/unit" <<'U'
[Unit]
Description=SteamDeck Plugin Loader
After=network.target
[Service]
Type=simple
User=root
Restart=always
KillMode=process
TimeoutStopSec=15
ExecStart=${HOMEBREW_FOLDER}/services/PluginLoader
WorkingDirectory=${HOMEBREW_FOLDER}/services
Environment=UNPRIVILEGED_PATH=${HOMEBREW_FOLDER}
Environment=PRIVILEGED_PATH=${HOMEBREW_FOLDER}
Environment=LOG_LEVEL=INFO
[Install]
WantedBy=multi-user.target
U
fi
python3 - "$TMP/unit" "$TMP/unit.r" "$HB" <<'PY'
import sys; src,dst,hb=sys.argv[1:4]; open(dst,"w").write(open(src).read().replace("${HOMEBREW_FOLDER}",hb))
PY
printf '%s\n' "$TAG" >"$TMP/loader.version"
# Everything fetched and verified: now (and only now) touch the box. User-tree dirs are made AS THE USER (no chown ever).
runuser -u "$U" -- mkdir -p "$HB" "$HB/plugins" "$HB/settings"       # existing dirs untouched (Decky roots plugins/ itself); as the USER, so a swapped path is followed only with the user's own rights
pin_hb                                                                # cwd = the real ~/homebrew inode; every write below is RELATIVE to it
systemctl disable --now plugin_loader 2>/dev/null || true
if [ -e ./services ]; then
  [ -d ./services ] && [ ! -L ./services ] || { echo "services/ is a symlink or not a directory — refusing"; exit 6; }
  PREV="$TMP/services.prev"; mv -T ./services "$PREV"                 # aside copy OUTSIDE the user tree (root 0700 mktemp): nothing can pre-create it
fi
mkdir -m 0755 ./services; mkdir -m 0755 ./services/.systemd           # ROOT-owned from here on; no -p: a planted entry is EEXIST (exit), never followed
install -m 0755 -o root -g root "$TMP/PluginLoader" ./services/PluginLoader
install -m 0644 -o root -g root "$TMP/loader.version" ./services/.loader.version   # nothing in Decky reads it; world-readable for the agent
install -m 0644 -o root -g root "$TMP/unit.r" ./services/.systemd/plugin_loader-release.service
if command -v getenforce >/dev/null 2>&1 && [ "$(getenforce 2>/dev/null)" = Enforcing ]; then chcon -t bin_t ./services/PluginLoader || echo "chcon failed (will be caught by the liveness check)"; fi
install -m 0644 -o root -g root "$TMP/unit.r" "$UNIT"
for d in "$H/.steam/steam" "$H/.local/share/Steam" "$H/.var/app/com.valvesoftware.Steam/data/Steam"; do
  if [ -d "$d" ] && [ ! -L "$d" ]; then runuser -u "$U" -- touch "$d/.cef-enable-remote-debugging"; fi   # as the user: a planted symlink is followed only with the user's own rights
done
systemctl daemon-reload; systemctl enable --now plugin_loader
# Verify the thing the user needs, not the unit state: Restart=always makes is-active TRUE between crashes.
sleep 2
ok=0
for _ in $(seq 1 15); do
  if [ "$(systemctl show -p NRestarts --value plugin_loader)" = 0 ] && curl -fsS --max-time 2 -o /dev/null http://127.0.0.1:1337/auth/token; then ok=1; break; fi
  sleep 1
done
[ "$ok" = 1 ] || { echo "plugin_loader did not come up cleanly (NRestarts=$(systemctl show -p NRestarts --value plugin_loader))"; exit 5; }
[ -n "$PREV" ] && rm -rf "$PREV"; PREV=""
echo "installed $TAG"; exit 0
DECKYWRAP
    # Bake, then PARSE the baked script before it can land as root code: a
    # substitution that broke the syntax must fail here, not at first use.
    sed -e "s|__USER__|$USER_NAME|g" -e "s|__HOME__|$HOME|g" \
        "$WORK_DIR/couchside-decky-loader.tmpl" > "$WORK_DIR/couchside-decky-loader"
    bash -n "$WORK_DIR/couchside-decky-loader"
    sudo install -m 0755 -o root -g root \
        "$WORK_DIR/couchside-decky-loader" "$DECKY_WRAP"
    # The unit template. %i reaches only the wrapper's mode validator; both
    # callers name the instance from a frozen dict. ConditionPathExists= is the
    # second opt-in gate (a condition-skipped start still exits 0, which is why
    # the agent never trusts "started" from the exit code alone).
    # TimeoutStartSec=900: oneshot's default is INFINITE, so without it a hung
    # download would hold the lock forever; PID 1 SIGTERMs the run, the
    # wrapper's EXIT trap rolls back and records `failed`. No [Install]: never
    # enabled, only started.
    cat > "$WORK_DIR/couchside-decky-loader@.service" <<'DECKYUNIT'
[Unit]
Description=Couchside: Decky Loader %i (phone-triggered, fixed procedure)
ConditionPathExists=/etc/couchside/allow-decky
[Service]
Type=oneshot
TimeoutStartSec=900
ExecStart=/etc/couchside/couchside-decky-loader %i
DECKYUNIT
    sudo install -m 0644 -o root -g root \
        "$WORK_DIR/couchside-decky-loader@.service" "$DECKY_UNIT_TMPL"
    sudo systemctl daemon-reload
fi

# ---------------------------------------------------------------------------
# (f1d) Virtual Controller on stock Bazzite (optional)
# ---------------------------------------------------------------------------
_cs_bazzite_uhid install

# ---------------------------------------------------------------------------
# (f2) Virtual-gamepad device access (/dev/uinput)
# ---------------------------------------------------------------------------
# The gamepad needs the daemon to write /dev/uinput. On seat-based desktops
# (Bazzite in Game Mode) udev's uaccess tag grants the active user; on a
# headless box there is no seat, so grant access explicitly: a udev rule puts
# the node in group "input" mode 0660 (+autoload the module), and the agent
# user joins that group (the unit also sets SupplementaryGroups=input).
say "Granting the agent access to /dev/uinput (virtual gamepad)"
sudo install -d /etc/udev/rules.d
printf '%s\n' 'KERNEL=="uinput", SUBSYSTEM=="misc", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' \
    | sudo tee /etc/udev/rules.d/99-couchside-uinput.rules >/dev/null
printf '%s\n' 'uinput' | sudo tee /etc/modules-load.d/couchside-uinput.conf >/dev/null
sudo modprobe uinput 2>/dev/null || note "uinput module not loadable now (loads on next boot)"
if getent group input >/dev/null 2>&1; then
    sudo usermod -aG input "$USER_NAME"
fi

# Scheduled-wake RTC access: the agent sets an RTC alarm via ioctl on /dev/rtc0,
# which is root:clock by default. Add it to group input (which the agent is
# already in) — no sudoers needed. Kernel-verified: RTC_WKALM_SET carries no
# capability check; only RTC_SET_TIME needs CAP_SYS_TIME, so this grants
# scheduling a wake, NOT skewing the clock.
say "Granting the agent access to /dev/rtc0 (scheduled wake)"
printf '%s\n' 'KERNEL=="rtc0", SUBSYSTEM=="rtc", GROUP="input", MODE="0660"' \
    | sudo tee /etc/udev/rules.d/99-couchside-rtc.rules >/dev/null

# HDMI-CEC device access (/dev/cec*): so the Utilities "TV control over HDMI-CEC"
# helper can actually open the node. Same regroup-to-"input" trick as uinput/rtc0
# (the agent already holds that group) — applied live, so no re-login or service
# restart. This is why the agent's CEC state gates "enabled" on real openability:
# before this rule the node is not openable (needs_enable); after it, enabled.
say "Granting the agent access to /dev/cec* (HDMI-CEC TV control)"
printf '%s\n' 'KERNEL=="cec[0-9]", SUBSYSTEM=="cec", GROUP="input", MODE="0660"' \
    | sudo tee /etc/udev/rules.d/99-couchside-cec.rules >/dev/null

# OpenPuck WebUSB access (vendor 28de): the OpenPuck configurator is a WebUSB page
# opened in the box's browser (that is where the puck is plugged), and by default
# a desktop user can't open raw USB devices, so the config page shows
# "disconnected". uaccess grants the ACTIVE SEAT's user (the one the browser runs
# as) — the same seat mechanism uinput relies on in Game Mode — no group juggling
# or re-login. This is the ONLY thing the OpenPuck configurator button needs
# box-side; the rest is the existing "open a web page on the box" path.
say "Granting the browser WebUSB access to OpenPuck / Valve devices (vendor 28de)"
printf '%s\n' 'SUBSYSTEM=="usb", ATTR{idVendor}=="28de", TAG+="uaccess", MODE="0664"' \
    | sudo tee /etc/udev/rules.d/99-couchside-openpuck.rules >/dev/null

# Apply the rules to the already-present nodes so no reboot is needed.
sudo udevadm control --reload-rules 2>/dev/null || true
sudo udevadm trigger --name-match=uinput 2>/dev/null || true
sudo udevadm trigger --subsystem-match=rtc --action=change 2>/dev/null || true
sudo udevadm trigger --subsystem-match=cec --action=change 2>/dev/null || true

# ---------------------------------------------------------------------------
# (f3) Wake-on-LAN: arm the wired NIC so the phone can wake the box from suspend
# ---------------------------------------------------------------------------
# The app's power control suspends the box over the LAN and wakes it with a
# Wake-on-LAN magic packet. That works only on wired Ethernet with WoL armed, so
# arm it here on the wired default-route interface: a systemd .link file makes it
# persist (udev applies it every boot, no ethtool needed) and ethtool arms it now
# if present. WoL must also be enabled in the box's BIOS/firmware, which software
# cannot set. WiFi boxes are skipped (WoL over WiFi is unreliable).
WOL_IFACE="$(python3 - <<'PYEOF' 2>/dev/null || true
import os
def default_iface():
    try:
        with open("/proc/net/route") as f:
            next(f)
            for line in f:
                c = line.split()
                if len(c) > 1 and c[1] == "00000000":
                    return c[0]
    except Exception:
        return ""
    return ""
i = default_iface()
# Wired only: a wireless NIC has a /sys/class/net/<if>/wireless directory.
if i and not os.path.isdir("/sys/class/net/%s/wireless" % i):
    print(i)
PYEOF
)"
if [ -n "$WOL_IFACE" ]; then
    WOL_MAC="$(cat "/sys/class/net/$WOL_IFACE/address" 2>/dev/null || true)"
    if [ -n "$WOL_MAC" ]; then
        say "Arming Wake-on-LAN on $WOL_IFACE ($WOL_MAC)"
        sudo install -d /etc/systemd/network
        printf '[Match]\nMACAddress=%s\n\n[Link]\nWakeOnLan=magic\n' "$WOL_MAC" \
            | sudo tee /etc/systemd/network/50-couchside-wol.link >/dev/null
        if command -v ethtool >/dev/null 2>&1; then
            sudo ethtool -s "$WOL_IFACE" wol g 2>/dev/null \
                || note "ethtool could not arm WoL now; it applies on the next boot"
        else
            note "ethtool not installed; WoL arms on the next boot via the .link file"
        fi
        note "Enable Wake-on-LAN in the box's BIOS/firmware too if it isn't already."
    fi
else
    note "No wired interface found; skipping Wake-on-LAN arming (WiFi cannot wake)."
fi

# ---------------------------------------------------------------------------
# (f4) SteamOS: ask the OS to KEEP our /etc files across image updates
# ---------------------------------------------------------------------------
# A SteamOS atomic update throws away every /etc change EXCEPT the paths on a
# keep-list (Valve steamos-customizations, read 2026-09-26 at tag
# jupiter-20260916.1 -- full citations in docs/memory/steamos-etc-persistence.md):
#   atomic-update/rauc/atomic-update-keep.conf.in:1-2  "When an atomic update is
#     applied, all changes made in /etc will be lost. The only exceptions are the
#     files and directories listed below."
#   ...:14  it also reads every drop-in "/etc/atomic-update.conf.d/*.conf"
#   ...:38  "/etc/systemd/system/*.service" -- why couchside.service survived
#   misc/libexec/holo-sync-var.in:332-340 builds the rsync include list from both,
#     :389-390 `--include-from=<list> --exclude="*"` drops everything else.
# CONFIRMED on the Deck OLED itself (SteamOS 3.9.2, read-only): its installed
# /usr/lib/rauc/atomic-update-keep.conf is that same list, and
# /usr/lib/holo/holo-sync-var:233-240,286-288 is that same filter. The Deck's
# /etc overlay upper held couchside.service and nothing else of ours -- exactly
# the damage observed: the unit (listed) and /var survived; /etc/couchside, the
# udev rules, modules-load and the sudoers grant (not listed) were dropped.
#
# The drop-in is the OS's own supported mechanism (Tailscale's and the Nix
# installer's SteamOS paths use the same directory). It names ONLY files this
# installer owns -- never a distro file, which would shadow Valve's future edits
# (the warning in example-additional-keep-list.conf.in) -- and it widens nothing:
# it keeps the grants and files the owner already installed from being silently
# revoked by an update. Written only where the drop-in dir exists (SteamOS); a
# Bazzite/ostree box keeps /etc on its own (hash-verified across 43 -> 44). The
# units (*.service/*.socket) and the SDDM drop-in are already on Valve's list.
if [ -d /etc/atomic-update.conf.d ]; then
    say "SteamOS: keeping Couchside's /etc files across OS updates (/etc/atomic-update.conf.d/couchside.conf)"
    cat > "$WORK_DIR/couchside-keep.conf" <<'KEEPCONF'
# Couchside: keep the installer's own /etc files across SteamOS updates.
# Written by the Couchside installer; removed by `install.sh --uninstall`.
# '*' matches within one path segment, '**' across segments (SteamOS keep-list
# syntax). Only Couchside-owned paths -- never a file the OS ships.
/etc/couchside/**
/etc/sudoers.d/zz-couchside
/etc/sudoers.d/zz-couchside-updates
/etc/sudoers.d/zz-couchside-decky
/etc/udev/rules.d/99-couchside-uinput.rules
/etc/udev/rules.d/99-couchside-rtc.rules
/etc/udev/rules.d/99-couchside-cec.rules
/etc/udev/rules.d/99-couchside-openpuck.rules
/etc/udev/rules.d/99-couchside-usb-wake-*.rules
/etc/modules-load.d/couchside-uinput.conf
/etc/systemd/network/50-couchside-wol.link
KEEPCONF
    sudo install -m 0644 -o root -g root "$WORK_DIR/couchside-keep.conf" \
        /etc/atomic-update.conf.d/couchside.conf
fi

# ---------------------------------------------------------------------------
# (g) systemd unit
# ---------------------------------------------------------------------------
say "Installing systemd unit $UNIT_DST"
# Inject the RESOLVED daemon path (never a hardcoded /home): $HOME may be
# /var/home on Bazzite/ostree, a systemd-homed image, or an LDAP path, so a
# literal /home/$USER ExecStart would silently never start there. Substitute the
# __EXEC__ placeholder (current template) AND rewrite the old hardcoded
# /home/__USER__/.local/opt/couchside/couchsided.py path so a raw-fetched older
# unit is healed the same way.
DAEMON_PATH="$INSTALL_DIR/couchsided.py"
sed -e "s|/home/__USER__/.local/opt/couchside/couchsided.py|__EXEC__|g" \
    -e "s|__EXEC__|$DAEMON_PATH|g" \
    -e "s|__CONFIG__|$CONFIG_FILE|g" \
    -e "s|__USER__|$USER_NAME|g" -e "s|__UID__|$USER_UID|g" \
    "$WORK_DIR/couchside.service" > "$WORK_DIR/couchside.service.rendered"
# Heal an older template whose ExecStart predates the user-owned config path:
# without --config the agent would read the default /etc path where config no
# longer lives (it moved to STATE_DIR), so append it.
if ! grep -q -- '--config' "$WORK_DIR/couchside.service.rendered"; then
    sed -i "s|^\(ExecStart=.*couchsided\.py\)[[:space:]]*\$|\1 --config $CONFIG_FILE|" \
        "$WORK_DIR/couchside.service.rendered"
fi
sudo install -m 0644 -o root -g root "$WORK_DIR/couchside.service.rendered" "$UNIT_DST"

# ---------------------------------------------------------------------------
# (g1) Install manifest: which root-owned pieces THIS run laid down
# ---------------------------------------------------------------------------
# Every piece in /etc above is (re)written UNCONDITIONALLY on a full run --
# nothing is skipped as "already installed" -- so re-running this installer is
# THE repair for a box whose OS update took part of /etc away (SteamOS drops
# /etc/couchside, the udev rules and modules-load; see
# docs/memory/steamos-etc-persistence.md). The token is the one piece that is
# kept rather than rewritten, and (d) restores it from the STATE_DIR mirror.
#
# The agent reports a piece listed here that has gone missing as
# `install_health` on /api/status, and the app tells the owner to re-run this.
# The list is what separates LOST from NEVER INSTALLED (a box set up before a
# rule existed must not read as damaged), so it names exactly what this run
# wrote: with --no-sudoers there is no grant and no journal wrapper to lose.
# Ids only -- never paths; the agent maps them through its own frozen table and
# ignores anything it does not know. Lives in STATE_DIR because that survives
# the SteamOS update that takes /etc. Written BEFORE the restart below, so the
# restarted agent reads it.
INSTALL_MANIFEST="$STATE_DIR/install-manifest"
{
    echo "# Couchside install manifest -- written by install.sh on every full run."
    echo "# One piece id per line; the agent reports any of these that go missing."
    echo "token_canonical"
    if [ "$NO_SUDOERS" -eq 0 ]; then
        echo "sudoers_grant"
        echo "journal_wrapper"
    fi
    echo "udev_uinput"
    echo "modules_uinput"
    echo "udev_rtc"
    echo "udev_cec"
    echo "udev_openpuck"
    echo "systemd_unit"
} > "$WORK_DIR/install-manifest"
# As THIS user, no sudo: the manifest lives in the user-owned STATE_DIR (KI-093
# rule), and install.sh already runs as $USER_NAME.
install -m 0644 "$WORK_DIR/install-manifest" "$INSTALL_MANIFEST"

# ---------------------------------------------------------------------------
# (g2) privileged helper — replaces the sudoers surface, one verb at a time
# ---------------------------------------------------------------------------
# The helper is the ONLY root process in the product: nine frozen verbs behind
# a 0660 unix socket + SO_PEERCRED uid check (agent/couchside-helper.py has the
# full rules; the ninth, decky.loader, only starts the (f1c) oneshot unit). The agent DETECTS it and falls back to sudo when absent, so this
# block is additive: nothing else in this installer changes behaviour because
# of it, and the sudoers file keeps being written until the fallback is retired
# (project_privileged-helper.md, phase 2). Fetched alongside the agent and
# subject to the same signature verification upstream of here.
if [ -f "$WORK_DIR/couchside-helper.py" ] && \
   [ -f "$WORK_DIR/couchside-helper.socket" ] && \
   [ -f "$WORK_DIR/couchside-helper.service" ]; then
    say "Installing privileged helper (socket-gated, replaces sudo one verb at a time)"
    # ROOT-OWNED PATH, deliberately NOT $INSTALL_DIR: the helper runs as root,
    # and root code in a user-writable directory is a privilege escalation (the
    # user swaps the file, the root service runs it). Same home as the other
    # root-run wrappers. The service unit's ProtectHome=yes enforces this — a
    # helper left in $HOME is unreadable to its own service, measured live.
    # /usr/local/libexec is preferred, but on SteamOS (Steam Deck) / and /usr are
    # a READ-ONLY image, so it cannot be created — measured on a fresh Deck:
    #   install: cannot change owner and permissions of '/usr/local/libexec':
    #   No such file or directory
    # and the installer exited 1 before the helper, socket or unit landed.
    #
    # The SteamOS fallback goes UNDER /var (writable, and copied whole across
    # image updates, so it persists -- docs/memory/steamos-etc-persistence.md),
    # but in its OWN root-owned tree, NEVER inside $STATE_DIR. What matters is
    # that EVERY ANCESTOR of the helper is root-owned, not just the helper file.
    # The earlier fallback was /var/lib/couchside/libexec, reasoning "/var/lib is
    # root-owned" -- but /var/lib/couchside itself is chowned to the desktop user
    # in (e0), so the helper dir had a user-writable PARENT. With no sticky bit,
    # the user (or anything running as them, e.g. a compromised agent) can rename
    # our root-owned libexec aside, mkdir their own, and drop code that this root
    # unit runs at its next restart: user-to-root (KI-092, reproduced in a
    # container). So the fallback is /var/lib/couchside-root/libexec, where
    # /var/lib (OS-owned), /var/lib/couchside-root and libexec are ALL
    # root:root 0755 and none is $STATE_DIR. tests/test_helper_root_parent.py
    # pins this.
    HELPER_DIR="/usr/local/libexec"
    if ! sudo install -d -m 0755 -o root -g root "$HELPER_DIR" 2>/dev/null; then
        HELPER_DIR="/var/lib/couchside-root/libexec"
        say "  /usr/local is read-only (SteamOS?) — installing the helper to $HELPER_DIR"
        # Create each level explicitly as root:root 0755, so no ancestor can ever
        # be the user-owned $STATE_DIR (do NOT nest this under /var/lib/couchside).
        sudo install -d -m 0755 -o root -g root /var/lib/couchside-root
        sudo install -d -m 0755 -o root -g root "$HELPER_DIR"
    fi
    HELPER_PATH="$HELPER_DIR/couchside-helper.py"
    sudo install -m 0755 -o root -g root "$WORK_DIR/couchside-helper.py" "$HELPER_PATH"
    sed -e "s|__USER__|$USER_NAME|g" \
        "$WORK_DIR/couchside-helper.socket" > "$WORK_DIR/couchside-helper.socket.rendered"
    sed -e "s|__HELPER__|$HELPER_PATH|g" -e "s|__USER__|$USER_NAME|g" \
        "$WORK_DIR/couchside-helper.service" > "$WORK_DIR/couchside-helper.service.rendered"
    sudo install -m 0644 -o root -g root \
        "$WORK_DIR/couchside-helper.socket.rendered" \
        /etc/systemd/system/couchside-helper.socket
    sudo install -m 0644 -o root -g root \
        "$WORK_DIR/couchside-helper.service.rendered" \
        /etc/systemd/system/couchside-helper.service
    sudo systemctl daemon-reload
    # Migrate a box that took the OLD, vulnerable SteamOS fallback
    # (/var/lib/couchside/libexec, KI-092). Done only AFTER the unit above was
    # re-rendered + reloaded with the new $HELPER_PATH: from here nothing runs
    # the old copy, so removing it can't race a helper restart into code the
    # user re-planted there (removing it first would open that window).
    # Unconditional -- whichever HELPER_DIR this run chose, that path is never a
    # valid helper location any more. rm -rf on the literal path removes a
    # planted symlink itself rather than following it. No-op if absent.
    if sudo test -e /var/lib/couchside/libexec; then
        sudo rm -rf /var/lib/couchside/libexec
        note "  removed the old helper copy from the user-owned state dir (/var/lib/couchside/libexec; KI-092)"
    fi
    sudo systemctl enable --now couchside-helper.socket >/dev/null 2>&1 || true
    # Load the NEW helper code. The helper is socket-activated with Accept=no —
    # ONE long-lived process, Restart=always — so replacing the .py above does
    # NOT change the running process: it keeps executing the OLD version from
    # memory until it restarts. `enable --now` on the SOCKET does not restart an
    # already-running SERVICE. Without this, a helper UPGRADE (e.g. 1.0.0 -> the
    # decky.loader verb in 1.1.0) never takes effect until reboot, and the agent
    # correctly reports `helper: outdated` forever. HARDWARE-CONFIRMED on the
    # SteamOS Steam Machine 2026-09-06: file 1.1.0, live process still 1.0.0
    # answering "unknown verb". try-restart reloads it when running; when idle
    # (socket-activated, not yet connected) it is a no-op and the next
    # connection starts fresh from the new file — either way the next call runs
    # the new code.
    sudo systemctl try-restart couchside-helper.service >/dev/null 2>&1 || true
else
    # A quick update fetched only the agent binary: no helper files, no change.
    # The agent's sudo fallback keeps working exactly as before.
    :
fi
sudo systemctl daemon-reload
# Decky co-existence: when Decky Loader is present, the Couchside Decky plugin
# owns the agent — it installs its own (no-downgrade) bundle to the SAME run
# location and activates the service. Leave the standalone service DORMANT here
# so the two installs don't fight over the file + port; the plugin block below
# (or the plugin itself) activates it. Without Decky, this service is the sole
# supervisor and is enabled + started normally.
#
# UNLESS the owner has turned the panel off (decky_panel_resolve: --no-decky, or
# the panel we installed has since been removed in Decky itself; persisted in
# DECKY_PANEL_OFF). Then there is no plugin to hand the agent to, so this is a
# plain box: enabled + restarted right here. No dormant gap, no h3 poll, no
# exit-trap re-arm -- all three key off DECKY_OWNS_AGENT, which stays 0.
decky_panel_resolve
if [ "$DECKY_PANEL" -eq 1 ] && decky_installed; then
    DECKY_OWNS_AGENT=1
    sudo systemctl disable --now couchside.service 2>/dev/null || true
    note "Decky Loader detected → standalone couchside.service left DORMANT (the Couchside plugin manages the agent)."
else
    DECKY_OWNS_AGENT=0
    sudo systemctl enable couchside.service
    # restart (not `enable --now`) so re-installs replace the running process too
    sudo systemctl restart couchside.service
fi

# ---------------------------------------------------------------------------
# (h) Firewall (Bazzite/Fedora ships firewalld; SteamOS generally has none)
# ---------------------------------------------------------------------------
PORT="$(cat "$CONFIG_FILE" 2>/dev/null | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("port") or '"$PORT_DEFAULT"')
except Exception: print('"$PORT_DEFAULT"')' 2>/dev/null || echo "$PORT_DEFAULT")"

# The HTTPS listener's port (agent >= 2.9.88 serves TLS by default, dual-listen
# beside plaintext). Empty when the owner explicitly opted out with
# "tls": {"enabled": false} — no hole is opened for a listener that will never
# start. Opening it when the agent later degrades to plaintext-only (no
# openssl) is harmless: nothing listens there. Without this, a firewalled box
# (ufw default-deny, strict firewalld zones) advertises a TLS port the phone
# can't reach — and a pinned app FAILS CLOSED rather than downgrading, so the
# box would read as offline.
TLS_PORT="$(cat "$CONFIG_FILE" 2>/dev/null | python3 -c 'import json,sys
try:
    tls = json.load(sys.stdin).get("tls")
    if isinstance(tls, dict) and not tls.get("enabled", True):
        print("")
    else:
        p = tls.get("port", 8788) if isinstance(tls, dict) else 8788
        print(p if isinstance(p, int) and 1 <= p <= 65535 else 8788)
except Exception:
    print(8788)' 2>/dev/null || echo 8788)"

# Only a RUNNING firewall is touched — an installed-but-disabled one is the
# owner's choice, and enabling or configuring it on their behalf is not this
# installer's job. Same principle for both backends:
#   firewalld — Bazzite/Fedora/Nobara. `--state` gates on it actually running.
#   ufw       — the common Arch/Ubuntu choice. `ufw status` needs root and
#               prints "Status: active" only when enabled.
# CachyOS and SteamOS ship neither by default (MEASURED on the CachyOS box
# 2026-07-30: no firewalld, no ufw), so the skip message names what was
# checked instead of assuming everyone is SteamOS.
if command -v firewall-cmd >/dev/null 2>&1 && sudo firewall-cmd --state >/dev/null 2>&1; then
    say "Opening ${PORT}/tcp in firewalld"
    sudo firewall-cmd --add-port="${PORT}/tcp" --permanent
    if [ -n "$TLS_PORT" ]; then
        say "Opening ${TLS_PORT}/tcp in firewalld (HTTPS listener)"
        sudo firewall-cmd --add-port="${TLS_PORT}/tcp" --permanent
    fi
    sudo firewall-cmd --reload
elif command -v ufw >/dev/null 2>&1 && sudo ufw status 2>/dev/null | grep -q "^Status: active"; then
    say "Opening ${PORT}/tcp in ufw"
    sudo ufw allow "${PORT}/tcp"
    if [ -n "$TLS_PORT" ]; then
        say "Opening ${TLS_PORT}/tcp in ufw (HTTPS listener)"
        sudo ufw allow "${TLS_PORT}/tcp"
    fi
else
    say "No running firewall (firewalld/ufw) detected, skipping firewall step"
    note "(SteamOS, CachyOS and most Arch installs ship none; nothing to open.)"
fi

# ---------------------------------------------------------------------------
# (h2) Pairing-QR launcher: browser opener script + Steam/Game-Mode .desktop
# ---------------------------------------------------------------------------
# These let the user re-show the pairing QR full-screen on the TV with no
# terminal: add the .desktop once via Steam > Add a Non-Steam Game, then launch
# the "Pair Phone" tile in Game Mode. The script opens http://localhost:PORT/pair
# full-screen, preferring a Flatpak Chrome/Chromium app-window, then xdg-open.
say "Installing the pairing-QR launcher ($PAIR_SCRIPT)"
mkdir -p "$INSTALL_DIR"
cat > "$PAIR_SCRIPT" <<'PAIREOF'
#!/usr/bin/env bash
# couchside-pair: open the Couchside pairing QR full-screen on this box.
# The /pair page is served LOCALHOST-ONLY by the agent, so it must be opened
# here on the box (never over the network). Reads PORT from the agent config.
set -u
CONFIG_FILE="/var/lib/couchside/config.json"
PORT_DEFAULT=8787
PORT="$(python3 - "$CONFIG_FILE" "$PORT_DEFAULT" <<'PYEOF' 2>/dev/null || echo "$PORT_DEFAULT"
import json, sys
try:
    with open(sys.argv[1]) as f:
        print(json.load(f).get("port") or int(sys.argv[2]))
except Exception:
    print(int(sys.argv[2]))
PYEOF
)"
URL="http://localhost:${PORT}/pair"
echo "Opening ${URL} full-screen…"

# Pull the pairing window in front of the terminal the install ran in. When the
# installer launches this script detached on a fresh desktop box, KDE's KWin
# applies focus-stealing prevention and drops the new full-screen browser to the
# BOTTOM of the stack -- behind (even below) the Konsole that's still focused.
# On Wayland a client cannot reorder itself; only the compositor can, so we ask
# KWin over its scripting DBus to raise our own page. Runs in the background
# alongside the browser, retrying while it cold-starts. Best-effort and
# KDE-only: no KWin (Game Mode, another WM, or an SSH install with no display)
# means every step below no-ops and the browser is left exactly as it was.
_raise_pair_window_bg() {
    local qd
    qd="$(command -v qdbus || command -v qdbus6 || command -v qdbus-qt6 || true)"
    [ -n "$qd" ] || return 0
    "$qd" org.kde.KWin /Scripting >/dev/null 2>&1 || return 0   # no KWin session

    local js
    js="$(mktemp)" || return 0
    # Match our OWN pairing page by its window title -- never by browser name, so
    # an unrelated browser window the user has open is left alone. min->unmin
    # forces a restack even where keepAbove alone won't; keepAbove + activeWindow
    # then hold it in front. Works across KWin versions (Plasma 6 windowList /
    # activeWindow, Plasma 5 clientList / activeClient -- the Steam Deck desktop).
    cat > "$js" <<'KWINJS'
var W = (typeof workspace.windowList === "function") ? workspace.windowList()
      : (typeof workspace.clientList === "function") ? workspace.clientList()
      : (workspace.stackingOrder || []);
for (var i = 0; i < (W ? W.length : 0); i++) {
    var w = W[i];
    if (!w || !w.normalWindow) continue;
    // Both states of our page carry BOTH tokens -- "Pair Couchside" (idle
    // tutorial) and "Couchside pairing" (live PIN). Requiring both avoids
    // grabbing an unrelated tab that merely has couchside.tv or the repo open.
    var cap = ((w.caption || "") + "").toLowerCase();
    if (cap.indexOf("couchside") === -1 || cap.indexOf("pair") === -1) continue;
    w.minimized = true;
    w.minimized = false;
    w.keepAbove = true;
    if ("activeWindow" in workspace) { workspace.activeWindow = w; }
    else { workspace.activeClient = w; }
}
KWINJS
    # The browser cold-starts and its title lands a moment later, so retry for
    # ~18s until the window exists to be raised. Each pass loads, runs, and
    # unloads a uniquely-named script so nothing accumulates in KWin.
    local k id
    for k in 1 2 3 4 5 6 7 8 9 10 11 12; do
        sleep 1.5
        id="$("$qd" org.kde.KWin /Scripting org.kde.kwin.Scripting.loadScript \
              "$js" "couchsidepair$k" 2>/dev/null)"
        [ -n "$id" ] || continue
        "$qd" org.kde.KWin "/Scripting/Script${id}" org.kde.kwin.Script.run \
              >/dev/null 2>&1
        sleep 0.4
        "$qd" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript \
              "couchsidepair$k" >/dev/null 2>&1
    done
    rm -f "$js"
}

# Game Mode (gamescope session): there's no desktop browser, but Steam's own
# built-in browser renders the page: steam://openurl works from a non-Steam
# shortcut tile. This is what makes the "Pair Phone" tile work on stock
# SteamOS with no Chrome/Chromium installed. Steam's overlay owns the screen
# here, so no window-raising is needed (or possible) -- skip straight to it.
if [ "${XDG_CURRENT_DESKTOP:-}" = "gamescope" ] \
   || pgrep -x gamescope-session >/dev/null 2>&1 \
   || pgrep -x gamescope >/dev/null 2>&1; then
    exec steam -ifrunning "steam://openurl/${URL}"
fi

# Desktop mode: raise our window once it maps (background), then launch the
# browser. The raiser outlives this shell's exec into the browser.
_raise_pair_window_bg &

# Desktop mode: open a real browser DIRECTLY, full-screen. We deliberately do
# NOT lean on xdg-open here — on SteamOS/KDE it routes through kfmclient, which
# is not installed, so it fails silently and the pairing page never appears.
# Each browser gets its own full-screen flag: Chrome/Chromium/Brave/Edge take
# --app + --start-fullscreen; Firefox takes --kiosk. Flatpak first (SteamOS
# ships Flatpak and that's where its browsers live), then native binaries.
if command -v flatpak >/dev/null 2>&1; then
    if   flatpak info com.google.Chrome      >/dev/null 2>&1; then exec flatpak run com.google.Chrome      --app="$URL" --start-fullscreen
    elif flatpak info org.chromium.Chromium  >/dev/null 2>&1; then exec flatpak run org.chromium.Chromium  --app="$URL" --start-fullscreen
    elif flatpak info com.brave.Browser      >/dev/null 2>&1; then exec flatpak run com.brave.Browser      --app="$URL" --start-fullscreen
    elif flatpak info com.microsoft.Edge     >/dev/null 2>&1; then exec flatpak run com.microsoft.Edge     --app="$URL" --start-fullscreen
    elif flatpak info org.mozilla.firefox    >/dev/null 2>&1; then exec flatpak run org.mozilla.firefox    --kiosk "$URL"
    fi
fi
for b in google-chrome-stable google-chrome chromium chromium-browser brave-browser microsoft-edge; do
    if command -v "$b" >/dev/null 2>&1; then exec "$b" --app="$URL" --start-fullscreen; fi
done
if command -v firefox >/dev/null 2>&1; then exec firefox --kiosk "$URL"; fi

# No fullscreen-capable browser found. A plain window beats nothing — but pick a
# working opener: kde-open5 / gio, then xdg-open LAST (it's the one that breaks
# on KDE). Steam's built-in browser is the final fallback.
for opener in kde-open5 gio xdg-open; do
    if command -v "$opener" >/dev/null 2>&1; then
        if [ "$opener" = "gio" ]; then exec gio open "$URL"; else exec "$opener" "$URL"; fi
    fi
done
if command -v steam >/dev/null 2>&1; then
    exec steam -ifrunning "steam://openurl/${URL}"
fi
echo "No browser launcher found. Open this URL on the box:"
echo "  $URL"
PAIREOF
chmod +x "$PAIR_SCRIPT"
note "wrote $PAIR_SCRIPT"

# Ensure ~/.local/bin is on PATH so `couchside` runs by name. Bazzite already
# has it; SteamOS's `deck` user often doesn't — append to ~/.bashrc once so a
# new terminal (or SSH) session picks it up. Idempotent.
case ":$PATH:" in
    *":$CLI_DIR:"*)
        note "update anytime with:  couchside update" ;;
    *)
        if ! grep -qs '\.local/bin' "${HOME}/.bashrc" 2>/dev/null; then
            printf '\n# Added by the Couchside installer: put ~/.local/bin on PATH\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "${HOME}/.bashrc"
        fi
        note "added ~/.local/bin to PATH — open a new terminal (or: source ~/.bashrc), then:  couchside update" ;;
esac

say "Installing the Game-Mode launcher entry ($PAIR_DESKTOP)"
mkdir -p "$(dirname "$PAIR_DESKTOP")"
cat > "$PAIR_DESKTOP" <<DESKTOPEOF
[Desktop Entry]
Type=Application
Name=Couchside — Pair Phone
Comment=Show the Couchside pairing QR full-screen on this TV
Exec=${PAIR_SCRIPT}
Terminal=false
Categories=Utility;
DESKTOPEOF
note "wrote $PAIR_DESKTOP"

# ---------------------------------------------------------------------------
# (h3) Register "Couchside — Pair Phone" as a Steam (non-Steam) shortcut
# ---------------------------------------------------------------------------
# Appends an entry to every Steam account's shortcuts.vdf so the pairing tile
# shows up in Game Mode with no manual "Add a Non-Steam Game" step. Steam only
# reads shortcuts.vdf at startup and REWRITES it on exit, so edits made while
# Steam runs are lost. If it's running we offer to shut it down first.
register_steam_shortcut() {
    local steamroot=""
    for d in "$HOME/.local/share/Steam" "$HOME/.steam/steam" \
             "$HOME/.var/app/com.valvesoftware.Steam/data/Steam"; do
        [ -d "$d/userdata" ] && { steamroot="$(cd "$d" && pwd -P)"; break; }
    done
    if [ -z "$steamroot" ]; then
        note "no Steam userdata found, skipping the Game Mode tile"
        return 0
    fi

    if pgrep -x steam >/dev/null 2>&1; then
        note "Steam is running. It rewrites its shortcut list on exit, so the"
        note "tile can only be added while Steam is closed."
        if ask_yn "Close Steam now to add the 'Couchside — Pair Phone' tile (it will need relaunching)?"; then
            steam -shutdown >/dev/null 2>&1 || true
            local waited=0
            while pgrep -x steam >/dev/null 2>&1 && [ "$waited" -lt 30 ]; do
                sleep 1; waited=$((waited + 1))
            done
            if pgrep -x steam >/dev/null 2>&1; then
                note "Steam didn't exit in time. Skipping. Re-run the installer"
                note "with Steam closed, or add $PAIR_SCRIPT via"
                note "Steam > Add a Non-Steam Game."
                return 0
            fi
        else
            note "skipped. Re-run the installer with Steam closed, or add"
            note "$PAIR_SCRIPT via Steam > Add a Non-Steam Game."
            return 0
        fi
    fi

    PAIR_SCRIPT="$PAIR_SCRIPT" STEAMROOT="$steamroot" python3 - <<'PYVDF'
# Append a non-Steam shortcut to shortcuts.vdf (binary VDF, pure stdlib).
# Idempotent: an existing "Couchside - Pair Phone" entry is updated in place.
# Writes a .couchside-bak backup and replaces the file atomically.
import os, struct, sys, zlib

APPNAME = "Couchside — Pair Phone"
EXE = os.environ["PAIR_SCRIPT"]
STEAMROOT = os.environ["STEAMROOT"]


def parse_map(buf, pos):
    out = {}
    while True:
        t = buf[pos]; pos += 1
        if t == 0x08:
            return out, pos
        end = buf.index(b"\x00", pos)
        key = buf[pos:end].decode("utf-8", "replace"); pos = end + 1
        if t == 0x00:
            val, pos = parse_map(buf, pos)
        elif t == 0x01:
            end = buf.index(b"\x00", pos)
            val = buf[pos:end].decode("utf-8", "replace"); pos = end + 1
        elif t == 0x02:
            val = struct.unpack_from("<i", buf, pos)[0]; pos += 4
        else:
            raise ValueError("unknown VDF field type 0x%02x" % t)
        out[key] = val


def ser_map(m):
    out = bytearray()
    for k, v in m.items():
        kb = k.encode("utf-8")
        if isinstance(v, dict):
            out += b"\x00" + kb + b"\x00" + ser_map(v)
        elif isinstance(v, int):
            out += b"\x02" + kb + b"\x00" + struct.pack("<i", v)
        else:
            out += b"\x01" + kb + b"\x00" + str(v).encode("utf-8") + b"\x00"
    out += b"\x08"
    return bytes(out)


def new_entry():
    # Signed view of crc32(exe+name)|0x80000000: the appid scheme Steam uses.
    appid_u = (zlib.crc32((EXE + APPNAME).encode("utf-8")) & 0xFFFFFFFF) | 0x80000000
    appid = struct.unpack("<i", struct.pack("<I", appid_u))[0]
    return {
        "appid": appid,
        "AppName": APPNAME,
        "Exe": '"%s"' % EXE,
        "StartDir": '"%s"' % os.path.dirname(EXE),
        "icon": "",
        "ShortcutPath": "",
        "LaunchOptions": "",
        "IsHidden": 0,
        "AllowDesktopConfig": 1,
        "AllowOverlay": 1,
        "OpenVR": 0,
        "Devkit": 0,
        "DevkitGameID": "",
        "DevkitOverrideAppID": 0,
        "LastPlayTime": 0,
        "FlatpakAppID": "",
        "tags": {},
    }


def is_ours(entry):
    if not isinstance(entry, dict):
        return False
    name = entry.get("AppName", entry.get("appname", ""))
    return isinstance(name, str) and name.strip().lower() == APPNAME.strip().lower()


added = 0
for acct in sorted(os.listdir(os.path.join(STEAMROOT, "userdata"))):
    if not acct.isdigit() or acct == "0":
        continue
    cfg = os.path.join(STEAMROOT, "userdata", acct, "config")
    if not os.path.isdir(cfg):
        continue
    path = os.path.join(cfg, "shortcuts.vdf")
    root = {"shortcuts": {}}
    if os.path.exists(path):
        with open(path, "rb") as f:
            buf = f.read()
        try:
            root, _ = parse_map(buf, 0)
        except Exception as e:
            print("    ! %s: could not parse (%s), leaving it alone" % (path, e))
            continue
        if not isinstance(root.get("shortcuts"), dict):
            root["shortcuts"] = {}
        # Round-trip guard: never touch a file we can't reproduce byte-for-byte.
        if ser_map(root) != buf:
            print("    ! %s: reserialization mismatch, leaving it alone" % path)
            continue
    shortcuts = root["shortcuts"]

    existing = [k for k, v in shortcuts.items() if is_ours(v)]
    if existing:
        for k in existing:  # heal the path if the install dir moved
            shortcuts[k]["Exe"] = '"%s"' % EXE
            shortcuts[k]["StartDir"] = '"%s"' % os.path.dirname(EXE)
        print("    = account %s: tile already present (path refreshed)" % acct)
    else:
        idx = 0
        while str(idx) in shortcuts:
            idx += 1
        shortcuts[str(idx)] = new_entry()
        print("    + account %s: tile added" % acct)
        added += 1

    data = ser_map(root)
    # Back up ONCE: the pristine pre-Couchside file. On a re-run the on-disk
    # file already contains our entry, so re-copying it would clobber the only
    # good backup; the existence check preserves the original.
    bak = path + ".couchside-bak"
    if os.path.exists(path) and not os.path.exists(bak):
        with open(bak, "wb") as f:
            with open(path, "rb") as orig:
                f.write(orig.read())
    tmp = path + ".couchside-tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)

print("    done (%d added). The tile appears next time Steam starts." % added)
PYVDF
}

say "Registering the 'Couchside — Pair Phone' tile in Steam (Game Mode)"
register_steam_shortcut || note "shortcut registration failed. Add $PAIR_SCRIPT via Steam > Add a Non-Steam Game"

# One-time migration: pre-2.9.20 boxes registered the screensaver tile as the
# ugly "couchside-screensaver.sh". Remove that legacy tile so the box doesn't
# show TWO tiles after the rename, and delete the old player file — but ONLY
# once the tile is confirmed gone, so we never leave a dead tile pointing at a
# deleted file. Coupled via the migrator's exit code. Never touches the pair
# tile or its backup.
migrate_legacy_screensaver_tile() {
    local steamroot=""
    for d in "$HOME/.local/share/Steam" "$HOME/.steam/steam" \
             "$HOME/.var/app/com.valvesoftware.Steam/data/Steam"; do
        [ -d "$d/userdata" ] && { steamroot="$(cd "$d" && pwd -P)"; break; }
    done
    # No Steam at all: nothing can reference the old file — safe to delete it.
    [ -z "$steamroot" ] && return 0
    # Steam running: it rewrites shortcuts.vdf on exit and would clobber our
    # edit. Keep BOTH the old tile and old file; the agent's dual-match keeps
    # the old tile working until the next Steam-closed install cleans it up.
    if pgrep -x steam >/dev/null 2>&1; then
        note "Steam is running; the old screensaver tile will be cleaned on the"
        note "next install with Steam closed. (The new tile still works now.)"
        return 1
    fi
    STEAMROOT="$steamroot" python3 - <<'PYVDF'
# Remove ONLY the legacy "couchside-screensaver.sh" tile. Exit 0 iff every
# account is clean (removed or never had it) so bash may delete the old file;
# exit 1 if any account couldn't be cleaned (keep the old file as a fallback).
import os, struct

LEGACY = "couchside-screensaver.sh"
STEAMROOT = os.environ["STEAMROOT"]


def parse_map(buf, pos):
    out = {}
    while True:
        t = buf[pos]; pos += 1
        if t == 0x08:
            return out, pos
        end = buf.index(b"\x00", pos)
        key = buf[pos:end].decode("utf-8", "replace"); pos = end + 1
        if t == 0x00:
            val, pos = parse_map(buf, pos)
        elif t == 0x01:
            end = buf.index(b"\x00", pos)
            val = buf[pos:end].decode("utf-8", "replace"); pos = end + 1
        elif t == 0x02:
            val = struct.unpack_from("<i", buf, pos)[0]; pos += 4
        else:
            raise ValueError("unknown VDF field type 0x%02x" % t)
        out[key] = val


def ser_map(m):
    out = bytearray()
    for k, v in m.items():
        kb = k.encode("utf-8")
        if isinstance(v, dict):
            out += b"\x00" + kb + b"\x00" + ser_map(v)
        elif isinstance(v, int):
            out += b"\x02" + kb + b"\x00" + struct.pack("<i", v)
        else:
            out += b"\x01" + kb + b"\x00" + str(v).encode("utf-8") + b"\x00"
    out += b"\x08"
    return bytes(out)


def is_legacy(entry):
    if not isinstance(entry, dict):
        return False
    name = entry.get("AppName", entry.get("appname", ""))
    if isinstance(name, str) and name.strip() == LEGACY:
        return True
    # Belt-and-suspenders: also match by the old exe basename in case a rename
    # left the AppName intact but the exe changed.
    exe = entry.get("Exe", entry.get("exe", ""))
    return isinstance(exe, str) and LEGACY in exe


udir = os.path.join(STEAMROOT, "userdata")
if not os.path.isdir(udir):
    raise SystemExit(0)

all_clean = True
for acct in sorted(os.listdir(udir)):
    if not acct.isdigit() or acct == "0":
        continue
    path = os.path.join(udir, acct, "config", "shortcuts.vdf")
    if not os.path.exists(path):
        continue
    with open(path, "rb") as f:
        buf = f.read()
    try:
        root, _ = parse_map(buf, 0)
    except Exception as e:
        print("    ! %s: could not parse (%s)" % (path, e))
        all_clean = False
        continue
    # Edit only if we can reproduce the file byte-for-byte (proves our
    # serializer round-trips this file) — otherwise leave it untouched.
    if not (isinstance(root.get("shortcuts"), dict) and ser_map(root) == buf):
        # No legacy tile present -> nothing to do, still "clean". Otherwise we
        # can't safely edit -> not clean.
        sc = root.get("shortcuts", {})
        if isinstance(sc, dict) and any(is_legacy(v) for v in sc.values()):
            print("    ! %s: can't reproduce; leaving legacy tile in place" % path)
            all_clean = False
        continue
    shortcuts = root["shortcuts"]
    legacy = [k for k, v in shortcuts.items() if is_legacy(v)]
    if not legacy:
        continue
    for k in legacy:
        del shortcuts[k]
    kept = [shortcuts[k] for k in sorted(shortcuts, key=lambda x: int(x)
                                         if x.isdigit() else 1 << 30)]
    root["shortcuts"] = {str(i): v for i, v in enumerate(kept)}
    tmp = path + ".couchside-tmp"
    with open(tmp, "wb") as f:
        f.write(ser_map(root))
    os.replace(tmp, path)
    print("    - account %s: removed the legacy screensaver tile" % acct)

raise SystemExit(0 if all_clean else 1)
PYVDF
}

if migrate_legacy_screensaver_tile; then
    rm -f "$INSTALL_DIR/$SCREENSAVER_DEST_LEGACY"
else
    note "legacy screensaver tile cleanup skipped"
fi

# ---------------------------------------------------------------------------
# (h2) Optional: Decky Loader Game Mode panel
# ---------------------------------------------------------------------------
# If Decky Loader is installed, drop in the Couchside plugin so it appears in
# the Quick Access Menu without the plugin store. The panel is a convenience on
# top of the agent, not the agent itself, so nothing here is allowed to abort
# the install: the whole thing runs inside an `if` condition (set -e is
# suspended there) and any failure just prints a note and moves on. A panel the
# owner turned off (DECKY_PANEL=0: --no-decky, or removed in Decky; see
# decky_panel_resolve) skips it entirely -- not installed, not updated, and an
# existing copy is not touched.
if [ "$DECKY_PANEL" -eq 1 ] && decky_installed; then
    say "Decky Loader detected: installing the Couchside Game Mode panel"
    decky_tmp="$(mktemp -d)"
    # Decky's plugin dir is root-owned (same as a store install), so place the
    # files with sudo and let plugin_loader load them on restart.
    #
    # Supply-chain gate: verify the release is (1) SIGNED by the maintainer's
    # offline Ed25519 key and (2) matches its SHA256SUMS, before extracting. The
    # signature proves authenticity even against a repo/CI/account compromise (the
    # secret key is never in CI); the checksum catches corruption/transport
    # tampering. A present-but-invalid signature or a checksum mismatch aborts the
    # panel install (non-fatal: the agent is already installed above). An older,
    # UNSIGNED release, or a box whose openssl lacks Ed25519, falls back to
    # checksum-only with a warning rather than breaking the install.
    decky_verify_ok() {
        curl -fsSL "$PLUGIN_URL" -o "${decky_tmp}/Couchside.tar.gz" || {
            note "couldn't download the panel tarball (skipping)."
            return 1
        }
        curl -fsSL "$PLUGIN_SUMS_URL" -o "${decky_tmp}/SHA256SUMS" || {
            note "couldn't download SHA256SUMS for the panel; refusing to install unverified (skipping)."
            return 1
        }
        # (1) Authenticity: verify SHA256SUMS.sig against EITHER embedded key.
        if curl -fsSL "$PLUGIN_SIG_URL" -o "${decky_tmp}/SHA256SUMS.sig" 2>/dev/null; then
            verify_release_sig "${decky_tmp}/SHA256SUMS" "${decky_tmp}/SHA256SUMS.sig"
            case "$?" in
                0) note "release signature: verified (maintainer offline key)." ;;
                1) note "release signature INVALID — refusing to install the panel (skipping)."
                   return 1 ;;
                *) note "can't verify release signature (openssl lacks Ed25519); checksum only." ;;
            esac
        else
            note "no release signature found (older/unsigned release); checksum only."
        fi
        # Verify only our tarball's line. `-c` checks entries whose filename
        # exists in the cwd, so run it from the temp dir. Prefer sha256sum, fall
        # back to `shasum -a 256` (present on Bazzite / most distros).
        (
            cd "$decky_tmp" || exit 1
            grep -F ' Couchside.tar.gz' SHA256SUMS > SHA256SUMS.tarball || exit 1
            if command -v sha256sum >/dev/null 2>&1; then
                sha256sum -c SHA256SUMS.tarball >/dev/null 2>&1
            elif command -v shasum >/dev/null 2>&1; then
                shasum -a 256 -c SHA256SUMS.tarball >/dev/null 2>&1
            else
                exit 1
            fi
        ) || {
            note "panel checksum verification FAILED (corrupt/tampered/missing entry); refusing to install (skipping)."
            return 1
        }
        return 0
    }
    # The gate above is now "Decky is installed" (unit / loader binary), which no
    # longer implies the plugins DIR exists — it did back when the gate was
    # `[ -d "$DECKY_PLUGINS" ]`. tar -C would fail on a Decky install that has
    # never had a plugin. Root-owned to match a store install.
    sudo mkdir -p "$DECKY_PLUGINS"

    # SKIP THE WHOLE THING WHEN OUR PLUGIN IS ALREADY THIS EXACT BUILD (KI-037).
    #
    # Restarting plugin_loader.service restarts DECKY LOADER, which reloads every
    # OTHER plugin the user has — SteamGridDB, ProtonDB, LSFG-VK, whatever. This
    # block used to rm/extract/restart unconditionally, so every agent update
    # (including the one the phone's "update the box" button fires) yanked and
    # reloaded third-party software we do not own and were not asked about.
    #
    # It surfaced as a support report: a user saw an unrelated plugin at 27 GiB
    # "right after updating your app". The leak was not ours, but our restart
    # reset every plugin's memory to zero and re-seeded it, which made another
    # plugin's growth look like it began at our update. The correlation was real;
    # the causation was not. Restarting a third-party service needs a reason, and
    # "an unrelated update ran" is not one.
    #
    # The stamp is the VERIFIED TARBALL's checksum rather than a version string:
    # it needs no parsing, and it also catches a republished same-version build.
    # Guarded on the plugin dir still existing: a matching stamp with no panel on
    # disk is never "up to date". A panel the OWNER removed in Decky no longer
    # gets reinstalled through this: decky_panel_resolve sees stamp-without-panel
    # first, records the opt-out and turns this whole block off. (--decky, the one
    # way back in, drops such a stale stamp before we get here.)
    decky_stamp_of() {
        # The hash line for our tarball, as already verified above.
        awk '$2 == "Couchside.tar.gz" || $2 == "*Couchside.tar.gz" {print $1}' \
            "${decky_tmp}/SHA256SUMS" 2>/dev/null | head -1
    }
    decky_up_to_date() {
        local want have
        want="$(decky_stamp_of)"
        [ -n "$want" ] || return 1
        have="$(sudo cat "$DECKY_STAMP" 2>/dev/null)" || return 1
        [ "$want" = "$have" ] || return 1
        # Stamp matches but the plugin dir is gone -> not up to date. (An owner
        # removal never reaches here; decky_panel_resolve caught it above.)
        sudo test -d "$DECKY_PLUGIN_DIR" || return 1
        return 0
    }

    # Verification runs ONCE (it downloads), and its result gates BOTH branches.
    # Never fall back to "the tarball file exists" — an unverified tarball must
    # never be extracted, which is the whole point of the gate above.
    decky_ok=0
    decky_verify_ok && decky_ok=1

    if [ "$decky_ok" -eq 1 ] && decky_up_to_date; then
        note "panel already up to date; leaving Decky Loader alone (not restarting other plugins)."
    elif [ "$decky_ok" -eq 1 ] \
        && sudo rm -rf "$DECKY_PLUGIN_DIR" \
        && sudo tar -xzf "${decky_tmp}/Couchside.tar.gz" -C "$DECKY_PLUGINS"; then
        # Force root ownership: a release archive built in CI can carry the
        # runner's UID/GID, and `sudo tar -x` preserves it — Decky Loader then
        # skips a plugin it doesn't see as root-owned (no error, just missing
        # from the menu). Store installs are root-owned; match that.
        sudo chown -R root:root "$DECKY_PLUGIN_DIR" 2>/dev/null || true
        # Record WHAT we installed, so the next run can skip all of this (and
        # skip restarting everyone else's plugins). Written only after the
        # extract succeeded — a stamp for a build that is not actually on disk
        # would suppress a needed reinstall. Best-effort: a failed stamp write
        # costs an unnecessary restart next time, never a missed update.
        decky_stamp_of | sudo tee "$DECKY_STAMP" >/dev/null 2>&1 || true
        sudo systemctl restart plugin_loader.service 2>/dev/null || true
        # VERIFY, don't assume. The restart status used to be discarded
        # (`|| true`) and the success note printed unconditionally, so a box
        # whose loader would not start was still told the panel was ready and
        # to "open the Decky menu" — advice that could never work. That is
        # exactly the state a user hit. Poll briefly: `systemctl restart`
        # returns once the job is done, but a loader that starts and then dies
        # should be reported as down, not up.
        _decky_up=0
        for _ in 1 2 3; do
            if systemctl is-active --quiet plugin_loader.service; then _decky_up=1; break; fi
            sleep 1
        done
        if [ "$_decky_up" -eq 1 ]; then
            note "panel installed. Open the Decky menu in Game Mode to see it."
        else
            note "panel files installed, but plugin_loader.service is NOT running — the panel will not appear until it is. Recover with: sudo systemctl restart plugin_loader   (diagnose with: systemctl status plugin_loader)"
        fi
    else
        note "couldn't install the panel (skipping); the agent still works."
    fi
    rm -rf "$decky_tmp"
fi

# ---------------------------------------------------------------------------
# (h3) Decky hand-off safety net
# ---------------------------------------------------------------------------
# With Decky present we left couchside.service DORMANT for the plugin to own.
# A current plugin activates the service from its on-load install hook (async,
# after plugin_loader restarts above). Give it a moment; if the service is still
# not up (an older plugin without the take-over step), enable it ourselves so the
# box is never left without a running agent.
if [ "${DECKY_OWNS_AGENT:-0}" -eq 1 ]; then
    _armed=0
    for _ in $(seq 1 20); do
        if systemctl is-active --quiet couchside.service; then _armed=1; break; fi
        sleep 1
    done
    if [ "$_armed" -eq 0 ]; then
        sudo systemctl enable --now couchside.service
        note "the Couchside plugin didn't activate the agent — enabled couchside.service as a fallback (update the plugin in Decky for it to take over)."
    else
        note "the Couchside plugin is running the agent."
    fi
fi

# ---------------------------------------------------------------------------
# (i) Migration: retire every pre-rename install (rescue-agent, couchpilot)
# ---------------------------------------------------------------------------
# The token was already inherited above (section d). Here we disable+remove the
# old units and sudoers rules for BOTH prior names so they don't linger or fight
# the new couchside.service for /dev/uinput or the listen port.
for entry in "${OLD_INSTALLS[@]}"; do
    old_etc="${entry%%|*}"
    rest="${entry#*|}"
    old_unit="${rest%%|*}"
    old_sudoers="${rest##*|}"
    old_token="${old_etc}/token"
    if sudo test -e "$old_token" || [ -f "/etc/systemd/system/$old_unit" ] \
       || sudo test -e "$old_sudoers"; then
        say "Retiring old install: $old_unit"
        if [ -f "/etc/systemd/system/$old_unit" ]; then
            sudo systemctl disable --now "$old_unit" 2>/dev/null || true
            sudo rm -f "/etc/systemd/system/$old_unit"
            sudo systemctl daemon-reload
            note "removed old $old_unit (replaced by couchside.service)"
        fi
        if sudo test -e "$old_sudoers"; then
            sudo rm -f "$old_sudoers"
            note "removed old $old_sudoers (replaced by $SUDOERS_FILE)"
        fi
        note "($old_etc left in place, its token was already migrated;"
        note " remove it manually when you're satisfied paired phones still work)"
    fi
done

# ---------------------------------------------------------------------------
# On a fresh interactive handheld installation offer a Steam tile before
# opening the phone tutorial. Defer launch until all terminal questions finish.
# Never launch, download or replace controller files on an unattended update.
HANDHELD_LAUNCHER=""
offer_handheld_launcher() {
    [ "$FRESH_TOKEN" = 1 ] || [ "${OFFER_CONTROLLER:-0}" = 1 ] || return 0
    { true </dev/tty; } 2>/dev/null || return 0
    python3 -IB "$DAEMON_PATH" --handheld-launcher check 2>/dev/null || return 0
    say "Optional Couchside Virtual Controller (Beta)"
    note "Use this handheld to play on another Couchside PC over your home network."
    note "You can pair from the handheld without a phone. Start Steam and sign in first."
    if ask_yn "Add Couchside Virtual Controller to Steam?"; then
        if [ "$NO_OPEN" = 1 ]; then HANDHELD_LAUNCHER=install; else HANDHELD_LAUNCHER=open; fi
        NO_OPEN=1  # Leave the terminal QR available without launching two windows.
    else
        note "To add it later, run couchside virtual-controller --handheld"
    fi
}
offer_handheld_launcher

# ---------------------------------------------------------------------------
# (j) Verify + pairing info
# ---------------------------------------------------------------------------
say "Checking the local Couchside service before showing a pairing code"
# This probe is also sent over SSH by agent/show-qr.sh. Never pass the token to
# curl, a proxy, a redirect target, or a QR renderer on the command line.
PAIR_URL="$(python3 -I - "$CONFIG_FILE" "$TOKEN_FILE" <<'PYPAIR' 2>/dev/null || true
# BEGIN LOCAL PAIRING PROBE
import hashlib, http.client, json, re, signal, socket, ssl, sys, time
from urllib.parse import quote


def valid_port(port):
    return type(port) is int and 1 <= port <= 65535


def local_pair_url(config_file, token_file):
    with open(config_file) as f:
        config = json.load(f)
    port = config.get("port")
    if port is None:
        port = 8787
    if not valid_port(port):
        raise ValueError("Invalid service port")
    tls = config.get("tls")
    opted_out = isinstance(tls, dict) and tls.get("enabled") is False
    # HTTPConnection uses a literal loopback socket, ignores proxy settings
    # and never follows redirects. Only public information crosses the socket.
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
    try:
        conn.request("GET", "/api/ping")
        reply = conn.getresponse()
        if reply.status != 200:
            raise ValueError("Unexpected status")
        body = reply.read(8193)
        if len(body) > 8192:
            raise ValueError("Oversized service response")
        ping = json.loads(body)
    finally:
        conn.close()
    if (ping.get("app") != "couchside-agent" or ping.get("ok") is not True
            or ping.get("config_ok", True) is not True):
        raise ValueError("Agent is not ready")

    secure = ""
    if not opted_out or any(k.startswith("tls_") for k in ping):
        tls_port, fp = ping.get("tls_port"), ping.get("tls_fp")
        if not valid_port(tls_port) or not isinstance(fp, str) or not re.fullmatch("[0-9a-fA-F]{64}", fp):
            raise ValueError("Incomplete HTTPS details")
        # The agent mints its own certificate. Compare the actual listener to
        # its local fingerprint without sending an HTTP request or credential.
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        with socket.create_connection(("127.0.0.1", tls_port), timeout=1) as raw:
            with ctx.wrap_socket(raw) as peer:
                if hashlib.sha256(peer.getpeercert(True)).hexdigest() != fp.lower():
                    raise ValueError("HTTPS certificate changed")
        secure = "&tlsport=%d&fp=%s" % (tls_port, fp.lower())

    host = (socket.gethostname().split(".")[0] or "localhost") + ".local"
    with open(token_file) as f:
        token = f.read().strip()
    if not re.fullmatch(r"[!-~]{8,256}", token):
        raise ValueError("Invalid pairing token")
    url = "https://couchside.tv/pair#host=%s&port=%d&token=%s" % (
        quote(host, safe=""), port, quote(token, safe=""))
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))  # route selection only, no data sent
            ip = s.getsockname()[0]
            if not ip.startswith("127."):
                url += "&ip=" + ip
    except OSError:
        pass
    return url + secure


def ready_pair_url(config_file, token_file):
    # Also bound a listener that trickles bytes without ever going idle.
    signal.signal(signal.SIGALRM, lambda *_: sys.exit("Pairing timed out. Check couchside tls status and retry."))
    signal.alarm(10)
    for attempt in range(5):
        try:
            url = local_pair_url(config_file, token_file)
            signal.alarm(0)
            return url
        except (OSError, ValueError, AttributeError, RecursionError, http.client.HTTPException):
            if attempt == 4:
                sys.exit("Pairing unavailable. Check couchside tls status and retry when the service is ready.")
            time.sleep(1)
# END LOCAL PAIRING PROBE
print(ready_pair_url(sys.argv[1], sys.argv[2]))
PYPAIR
)"

echo
echo "=================================================================="
if [ -n "$PAIR_URL" ]; then
    # Match Setup's success prompt using the verified address, without the token.
    pair_host="${PAIR_URL#*#host=}"
    pair_port="${PAIR_URL#*&port=}"
    echo " Couchside agent is running on ${pair_host%%&*}:${pair_port%%&*}"
    if [ -n "${HANDHELD_LAUNCHER:-}" ]; then
        echo " Phone pairing is optional. You can skip the QR to use Virtual Controller."
    else
        echo " Pair Couchside by scanning the QR below with your phone camera."
    fi
    echo " The code contains your pairing token. Keep it private."
else
    note "Pairing QR unavailable. Check 'couchside tls status' and the service log."
    note "Once the service is ready, run 'couchside pair' on this computer."
fi
# KI-022: plain text only when explicitly requested, even if no renderer works.
if [ "$SHOW_TOKEN" = "1" ]; then
    TOKEN="$(cat "$TOKEN_FILE" 2>/dev/null || true)"
    echo " TOKEN: ${TOKEN}"
    if [ -n "$PAIR_URL" ]; then
        echo " You can also pair by copying this link:"
        echo " ${PAIR_URL}"
    fi
fi
echo "=================================================================="
echo
if [ -n "$PAIR_URL" ]; then
    if command -v qrencode >/dev/null 2>&1 && printf '%s' "$PAIR_URL" | qrencode -t ansiutf8; then
        :
    elif [ -f "$INSTALL_DIR/qr.py" ] && printf '%s' "$PAIR_URL" | python3 -I -c '
import runpy, sys
qr = runpy.run_path(sys.argv[1])
print(qr["render_terminal"](qr["build_qr"](sys.stdin.read())))' "$INSTALL_DIR/qr.py" 2>/dev/null; then
        :
    else
        note "No terminal QR renderer. Run 'couchside pair' or use --show-token to copy the link."
    fi
fi

echo
if [ -n "${HANDHELD_LAUNCHER:-}" ]; then
    echo "To pair a controller, open Virtual Controller in Steam on the handheld."
    echo "Select a PC and enter the six-digit PIN shown on its screen."
else
    echo "On your phone, open Couchside and choose Scan for boxes in Setup."
    echo "Enter the six-digit PIN shown on your computer to pair."
fi
echo
echo "To re-show this later without a terminal: launch the 'Couchside — Pair"
echo "Phone' tile from your Steam library (Game Mode included, it opens in Steam's"
echo "built-in browser). If the tile isn't there yet, restart Steam once, or add"
echo "$PAIR_SCRIPT via Steam > Add a Non-Steam Game."

# FRESH INSTALL ONLY: put the animated pairing tutorial on the box's own screen,
# so a stranger standing at a finished terminal isn't left guessing what to do
# next. Best-effort and DETACHED — never block the install, never fail it. The
# launcher itself picks the right surface (Game Mode -> Steam's browser; desktop
# -> a browser; else it just prints the URL), and an SSH install with no DISPLAY
# simply no-ops while the terminal QR above still stands. Only on a fresh token
# (FRESH_TOKEN) and only unless the caller passed --no-open.
if [ -n "$PAIR_URL" ] && [ "$FRESH_TOKEN" = "1" ] && [ "$NO_OPEN" != "1" ] && [ -x "$PAIR_SCRIPT" ]; then
    ( setsid "$PAIR_SCRIPT" >/dev/null 2>&1 & ) 2>/dev/null || true
    note "opened the pairing tutorial on this box's screen (--no-open to skip)"
fi

# ---------------------------------------------------------------------------
# (k) Decky Loader manager: offer the opt-in ONCE, and only to a person
# ---------------------------------------------------------------------------
# "Install Decky directly from the app" is honoured by OFFERING the opt-in
# here, so a fresh box needs no second trip to a terminal — but the answer is
# always a human's. Four gates, each a real case:
#   * the (f1c) pieces landed (else `allow-decky on` would just say re-run);
#   * a Steam root exists (no Steam, no Decky — same gate the agent uses to
#     hide the whole surface);
#   * neither the marker (already on) nor the declined stamp (already asked)
#     exists — "n" writes the stamp so a re-run never nags;
#   * a controlling terminal can actually be OPENED. `[ -r /dev/tty ]` is
#     true for a detached process too (the node is 0666 — access() says yes,
#     open() says ENXIO), so the app-driven update (update_apply, no tty)
#     would otherwise "decline" on the owner's behalf and stamp the box.
#     Opening it is the test; no tty means no offer AND no stamp.
# "y" hands off to the CLI, which prints the full grant text and asks again on
# the tty: the grant wording lives in exactly one place and the informed
# consent is the CLI's, not a paraphrase here.
decky_steam_root_present() {
    local d
    for d in "$HOME/.steam/steam" "$HOME/.local/share/Steam" \
             "$HOME/.var/app/com.valvesoftware.Steam/data/Steam"; do
        [ -d "$d/steamapps" ] && return 0
    done
    return 1
}
decky_have_tty() {
    { true </dev/tty; } 2>/dev/null
}
offer_decky_optin() {
    [ -x "$DECKY_WRAP" ] && [ -f "$DECKY_UNIT_TMPL" ] || return 0
    decky_steam_root_present || return 0
    if sudo test -e "$DECKY_MARKER" 2>/dev/null || sudo test -e "$DECKY_DECLINED" 2>/dev/null; then
        return 0
    fi
    decky_have_tty || return 0
    echo
    say "Optional: manage Decky Loader from the app"
    note "Decky Loader runs as root from your home directory. Enabling this lets the"
    note "phone install, repair or remove it and install store plugins. You will see"
    note "exactly what it grants and confirm again before anything is written."
    if ask_yn "Let the app install and manage Decky Loader and its plugins?"; then
        "$CLI" allow-decky on || note "not enabled — run 'couchside allow-decky on' later to try again"
    else
        local tmpf
        tmpf="$(mktemp)"
        printf '# Written by install.sh: the owner declined the Decky Loader opt-in, so the\n# installer will not ask again. Enable later with: couchside allow-decky on\n' > "$tmpf"
        sudo install -m 0644 -o root -g root "$tmpf" "$DECKY_DECLINED"
        rm -f "$tmpf"
        note "OK — not enabled. Later, if you change your mind:  couchside allow-decky on"
    fi
}
offer_decky_optin

# Theme choice is independent of the service and remembered across upgrades.
# Non-interactive runs never opt in. No Steam files or rootfs are patched here.
offer_steam_themes() {
    local choice="${COUCHSIDE_THEMES:-}" state="${STATE_DIR}/steam-themes.json"
    if [ -z "$choice" ]; then
        [ -e "$state" ] && return 0
        decky_steam_root_present || return 0
        decky_have_tty || return 0
        say "Optional: Couchside themes for SteamOS (Beta)"
        note "Choose dashboard, carousel or grid layouts from your phone."
        note "Requires Decky Loader and a compatible Couchside companion."
        if ask_yn "Add Couchside themes (Beta)?"; then choice=1; else choice=0; fi
    fi
    case "$choice" in 0|1) ;; *) note "COUCHSIDE_THEMES must be 0 or 1; keeping the existing choice."; return 0 ;; esac
    # Write as the desktop user, not root. Validation and atomic replace also
    # preserve a previously selected layout when the add-on is disabled.
    if ! COUCHSIDE_THEMES_CHOICE="$choice" COUCHSIDE_THEMES_STATE="$state" python3 - <<'PYTHEMES'
import json, os, tempfile
path = os.environ["COUCHSIDE_THEMES_STATE"]
data = {"version": 1, "installed": False, "enabled": False,
        "theme": "couchside", "accent": "teal", "motion": True}
previously_enabled = False
try:
    with open(path) as f:
        old = json.loads(f.read(4096))
    previously_enabled = old.get("installed") is True and old.get("enabled") is True
    for key, values in {"theme": ("couchside", "orbit", "shelf", "wave", "channels", "crossbar", "horizon"),
                        "accent": ("teal", "blue", "violet", "amber"),
                        "motion": (True, False)}.items():
        if old.get(key) in values and type(old.get(key)) is type(data[key]):
            data[key] = old[key]
    # Preserve the user document across opt-in changes. The agent validates the
    # bounded JSON document before rendering; the installer never executes it.
    if isinstance(old.get("studio"), dict):
        data["studio"] = old["studio"]
except (OSError, ValueError, AttributeError):
    pass
data["installed"] = os.environ["COUCHSIDE_THEMES_CHOICE"] == "1"
data["enabled"] = data["installed"] and previously_enabled
# First installation opts into the add-on without replacing the home screen.
fd, tmp = tempfile.mkstemp(prefix=".steam-themes-", dir=os.path.dirname(path))
try:
    with os.fdopen(fd, "w") as f:
        json.dump(data, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
finally:
    if os.path.exists(tmp): os.unlink(tmp)
PYTHEMES
    then
        note "Could not save themes choice; the Couchside service is unaffected."
        return 0
    fi
    if [ "$choice" = 1 ]; then
        note "Themes enabled. Choose a layout in the app under Settings > Boxes > Steam appearance (Beta)."
        decky_installed || note "Install Decky Loader from the app before applying a theme."
    else
        note "Themes disabled. The companion will restore Steam's normal home screen."
    fi
}
offer_steam_themes

if [ -n "$HANDHELD_LAUNCHER" ]; then
    python3 -IB "$DAEMON_PATH" --handheld-launcher "$HANDHELD_LAUNCHER" ||
        note "Couchside is installed. To retry with Steam running, run couchside virtual-controller --handheld"
fi

} # end partial-download guard — see the matching `{` near the top
