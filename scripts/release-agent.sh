#!/usr/bin/env bash
# release-agent.sh <tag> [secret-key]
#
# Publish the raw agent files as SIGNED assets on the couchside GitHub release
# <tag>, so install.sh (and `couchside update`) can fetch a PINNED, MAINTAINER-
# SIGNED agent instead of mutable `main`. Mirrors scripts/sign-release.sh (which
# does the same for the Decky plugin's release), reusing the same offline
# Ed25519 key and the public half embedded in install.sh.
#
# Run LOCALLY after tagging a release — the secret key never touches CI, so a
# compromised repo/CI/account cannot forge a release.
#
#   scripts/release-agent.sh v2.8.6
#   COUCHSIDE_PORTAL_ASSETS=/path/to/clean-assets scripts/release-agent.sh <tag>
#   Optional COUCHSIDE_PORTAL_GAMESCOPE points to the matching reviewed build
#   tree. Rehearse with COUCHSIDE_STAGE_DIR first and publish the separate
#   source before including this component in a live release.
#
# Portal is optional. Only a portable bundle signed with this release key can
# join a release. Never pass a lab registration or an installed device folder.
#
# Uploads to the release: couchsided.py, couchside.service, controller_menu.py, qr.py,
# couchside-screensaver.sh, couchside-player.sh, the optional controller
# source archive, SHA256SUMS, SHA256SUMS.sig and the other assets below.
set -euo pipefail

REPO="emerytech/couchside"
tag="${1:-}"
key="${2:-$HOME/couchside-release.key}"

[ -n "$tag" ] || { echo "usage: $0 <tag> [secret-key]   e.g. $0 v2.8.6" >&2; exit 2; }
[ -f "$key" ] || { echo "error: secret key not found: $key" >&2; exit 2; }
command -v gh >/dev/null 2>&1 || { echo "error: gh (GitHub CLI) not found / not authenticated" >&2; exit 2; }

# Repo root = parent of this script's dir.
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
agent="$root/agent"

# The exact files install.sh fetches. couchsided.py + couchside.service and
# controller_menu.py (when listed) are required. qr.py and the add-on scripts
# are optional at install time but always shipped + signed here.
#
# The three couchside-helper files ship as a SET (agent >= 2.9.69): the helper
# is ROOT code, so install.sh refuses one that is present but not listed in the
# signed SHA256SUMS, and drops the set if any of the three failed to fetch.
# Publishing them here is what lets a fetch-mode install gain the helper at
# all — a release without them simply installs the sudo-only agent, which
# keeps working (the shim detects absence and falls back).
#
# couchside-portal.{py,service} are the OPT-IN remote-desktop module (agent >=
# 2.9.77): shipped + signed here so scripts/portal-module.sh can install them,
# but NEVER enabled by base install.sh. A release without them just means no
# fluid /ws/screen + tap-to-point; the agent's screenstream cap probes the
# helper socket and degrades to the still-frame poller when absent.
files=(couchsided.py couchside.service controller_menu.py qr.py couchside-screensaver.sh \
       couchside-player.sh couchside-helper.py couchside-helper.socket \
       couchside-helper.service couchside-portal.py couchside-portal.service)
for f in "${files[@]}"; do
    [ -f "$agent/$f" ] || { echo "error: missing agent/$f" >&2; exit 2; }
done

# ---- Say what this run will DO before doing any of it. The <tag> argument is
# the APP release the assets ride on; the AGENT version lives inside the files.
# That mismatch reads as "releasing 2.9.29" when it means "publishing agent
# 2.9.58 onto release v2.9.29", and it confused a real release — so the script
# now states both, shows what the tag currently serves, and asks.
agent_ver_preview="$(grep -m1 '^VERSION' "$agent/couchsided.py" | cut -d'"' -f2)"
win_ver_preview="$(grep -m1 '^VERSION' "$agent/win/couchsided-win.py" | cut -d'"' -f2)"
if [ -z "${COUCHSIDE_STAGE_DIR:-}" ]; then
published="$(curl -fsSL --max-time 10 "https://github.com/$REPO/releases/download/$tag/agent-version.txt" 2>/dev/null | head -1 || true)"
echo "==> this will publish agent $agent_ver_preview (windows $win_ver_preview) onto release $tag"
echo "==> release $tag currently serves agent: ${published:-<none/unreadable>}"
if [ -n "${COUCHSIDE_PORTAL_ASSETS:-}" ]; then
    echo "==> includes the optional Couchside Portal metadata and setup helpers"
    if [ -n "${COUCHSIDE_PORTAL_GAMESCOPE:-}" ]; then
        echo "==> also includes the pinned Steam Machine compositor and its notices"
    fi
fi
if [ "${published:-}" = "$agent_ver_preview" ]; then
    echo "==> NOTE: that is the SAME version — this run would republish identical-version assets."
fi
# Prompt only when interactive; automation (non-TTY) proceeds, same as before.
if [ -t 0 ]; then
    printf '==> continue? [y/N] '
    read -r _ans
    case "$_ans" in y|Y|yes|YES) ;; *) echo "aborted (nothing uploaded)"; exit 1 ;; esac
fi

else
    echo "==> local staging only, no GitHub changes"
fi

# Pick an openssl that supports Ed25519 one-shot signing (-rawin).
ossl="openssl"
if ! "$ossl" pkeyutl -help 2>&1 | grep -q -- '-rawin'; then
    if command -v brew >/dev/null 2>&1; then
        cand="$(brew --prefix openssl@3 2>/dev/null)/bin/openssl"
        [ -x "$cand" ] && ossl="$cand"
    fi
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
for f in "${files[@]}"; do cp "$agent/$f" "$tmp/$f"; done

# Separate opt-in source distribution for phone and command-line setup.
# Sign it with the same manifest as the installer.
python3 -I "$here/package-virtual-controller.py" "$tmp/Couchside-Virtual-Controller.tar.gz"
files+=(Couchside-Virtual-Controller.tar.gz)

# Portal add-on (distinct from the older remote desktop socket module).
# Sign only the helpers and catalog. The package and corresponding source
# stay on the download origin. Refuse a live release until both are verified.
if [ -n "${COUCHSIDE_PORTAL_ASSETS:-}" ]; then
    for f in portal_addon.py portal_shortcut.py portal_display.py portal_startup.py; do
        [ -f "$agent/$f" ] && [ ! -L "$agent/$f" ] || { echo "error: invalid agent/$f" >&2; exit 2; }
        cp "$agent/$f" "$tmp/$f"
        python3 -I -m py_compile "$tmp/$f"
    done
    grep -Eq '^PINNED = \{\}([[:blank:]]+#.*)?$' "$tmp/portal_addon.py" ||
        { echo "error: expected a portable Portal helper without a device registration" >&2; exit 2; }
    verify_flags=(--offline)
    if [ -z "${COUCHSIDE_STAGE_DIR:-}" ]; then verify_flags=(--live); fi
    . "$here/release-keys.sh"
    release_pubkeys "$root/install.sh" > "$tmp/installer-keys"
    PORTAL_OPENSSL="$ossl" python3 -IBS "$here/verify-portal-release.py" \
        "$COUCHSIDE_PORTAL_ASSETS" "$tmp" "${verify_flags[@]}"
    files+=(portal_addon.py portal_shortcut.py portal_display.py portal_startup.py portal-release.json)
    if [ -n "${COUCHSIDE_PORTAL_GAMESCOPE:-}" ]; then
        python3 -IBS "$here/stage-portal-gamescope.py" \
            "$COUCHSIDE_PORTAL_GAMESCOPE" "$tmp" "${verify_flags[@]}"
        files+=(portal-gamescope PORTAL-GAMESCOPE-NOTICE.txt)
    fi
elif [ -n "${COUCHSIDE_PORTAL_GAMESCOPE:-}" ]; then
    echo "The optional Gamescope component requires COUCHSIDE_PORTAL_ASSETS." >&2
    exit 2
elif [[ "$tag" == agent-v* || "$tag" == v[0-9]* ]]; then
    echo "Set COUCHSIDE_PORTAL_ASSETS to a verified portable release directory." >&2
    exit 2
fi

for cue in ignition deactivation deactivation-menu; do
    cp "$agent/crimson-saber/$cue.wav" "$tmp/$cue.wav"
    files+=("$cue.wav")
done

# Windows agent files, flattened into the same signed set so install.ps1 can
# fetch a PINNED, MAINTAINER-SIGNED agent from the release instead of raw main.
# (Live on couchside.tv/install.ps1's download base = releases/latest/download.)
for wf in couchsided-win.py couchside-tray.pyw; do
    [ -f "$agent/win/$wf" ] || { echo "error: missing agent/win/$wf" >&2; exit 2; }
    cp "$agent/win/$wf" "$tmp/$wf"
    files+=("$wf")
done

# Branded Steam capsule art for the screensaver tile. Published under their
# basenames (screensaver-portrait/landscape/logo.png) so install.sh + the Decky
# sync fetch them from releases/latest/download. Signed alongside everything
# else (covered by SHA256SUMS); install.sh treats them as optional plain PNGs.
for art in screensaver-portrait.png screensaver-landscape.png screensaver-logo.png \
           player-portrait.png player-landscape.png player-logo.png; do
    [ -f "$agent/steam-grid/$art" ] || { echo "error: missing agent/steam-grid/$art" >&2; exit 2; }
    cp "$agent/steam-grid/$art" "$tmp/$art"
    files+=("$art")
done

# The installers themselves, signed. This makes CANONICAL install.sh/install.ps1
# (repo root) the single source of truth: couchside.tv no longer hand-copies
# them — its build fetches these signed assets, verifies the sig, and serves the
# result (see ets3d scripts/sync-installer.mjs), so the served installer can
# never silently drift from canonical. The RUNTIME path is unchanged (a static
# file is still served + piped to bash); only its provenance is now verified.
for inst in install.sh install.ps1; do
    [ -f "$root/$inst" ] || { echo "error: missing $inst" >&2; exit 2; }
    cp "$root/$inst" "$tmp/$inst"
    files+=("$inst")
done

# A desktop shortcut must authenticate its bootstrap script before Bash sees it.
# Download only by HTTPS and fail closed when this shortcut becomes stale.
installer_digest="$("$ossl" dgst -sha256 "$tmp/install.sh" | awk '{print $NF}')"
[[ $installer_digest =~ ^[0-9a-f]{64}$ ]] || exit 2
cat >"$tmp/Install-Couchside.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Install Couchside
Comment=Install or update Couchside and optionally add Virtual Controller to Steam
Icon=applications-games
Terminal=true
Categories=Game;
Exec=/usr/bin/python3 -I -c "import hashlib,subprocess as s,sys; ok=input('Install or update Couchside on this device? [y/N] ').strip().lower() in ('yes','y'); ok or sys.exit(0); r=s.run(['/usr/bin/curl','-q','-fsSL','--proto','=https','--proto-redir','=https','--max-time','60','--max-filesize','1048576','https://github.com/emerytech/couchside/releases/latest/download/install.sh'],stdout=s.PIPE); verified=r.returncode==0 and hashlib.sha256(r.stdout).hexdigest()=='$installer_digest'; status=s.run(['/usr/bin/bash','-s','--','--offer-controller'],input=r.stdout).returncode if verified else 1; print('Couchside setup finished.' if status==0 else 'Setup stopped. Check the network and download a fresh installer from couchside.tv/setup/.'); input('Press Enter to close.'); sys.exit(status)"
DESKTOP
files+=(Install-Couchside.desktop)

# agent-version.txt: the agent VERSION string, so the box-side update check
# (/api/update/check) can compare cheaply without downloading the whole daemon.
# Signed alongside everything else (it's covered by SHA256SUMS below).
agent_ver="$(grep -m1 '^VERSION' "$agent/couchsided.py" | cut -d'"' -f2)"
[ -n "$agent_ver" ] || { echo "error: couldn't read agent VERSION" >&2; exit 2; }
printf '%s\n' "$agent_ver" > "$tmp/agent-version.txt"
files+=(agent-version.txt)
echo "==> agent version: $agent_ver"

# agent-version-win.txt: same idea for the Windows agent (separate 0.3.x-win
# version track). The Windows agent's /api/update/check compares against this.
win_ver="$(grep -m1 '^VERSION' "$agent/win/couchsided-win.py" | cut -d'"' -f2)"
[ -n "$win_ver" ] || { echo "error: couldn't read Windows agent VERSION" >&2; exit 2; }
printf '%s\n' "$win_ver" > "$tmp/agent-version-win.txt"
files+=(agent-version-win.txt)
echo "==> windows agent version: $win_ver"

# OpenPuck firmware (AGPL-3.0, safijari/openpuck, EmeryTech fork) is NOT
# republished by Couchside. The box downloads it straight from the fork's GitHub
# release — pinned by tag + sha256 in the agent, re-verified before every flash —
# so Couchside only REFERENCES the firmware, never redistributes it (and never
# embeds or compiles it). install.sh seeds an offline copy the same way, direct
# from the fork. Only the AGPL notice (attribution + §6 source offer) still ships
# as a signed asset, so install.sh can drop it on the box alongside the agent.
[ -f "$agent/openpuck/OPENPUCK-NOTICE.txt" ] \
    || { echo "error: missing agent/openpuck/OPENPUCK-NOTICE.txt" >&2; exit 2; }
cp "$agent/openpuck/OPENPUCK-NOTICE.txt" "$tmp/OPENPUCK-NOTICE.txt"
files+=("OPENPUCK-NOTICE.txt")

echo "==> generating SHA256SUMS over ${#files[@]} agent files"
( cd "$tmp" && { command -v sha256sum >/dev/null 2>&1 \
    && sha256sum "${files[@]}" \
    || shasum -a 256 "${files[@]}"; } > SHA256SUMS )
cat "$tmp/SHA256SUMS"

echo "==> signing SHA256SUMS with $key (via $ossl)"
"$ossl" pkeyutl -sign -inkey "$key" -rawin -in "$tmp/SHA256SUMS" -out "$tmp/SHA256SUMS.sig"

# Verify against the keys A BOX ACTUALLY TRUSTS before uploading.
#
# This used to derive the public half from "$key" itself and verify against
# that, which succeeds by construction for ANY key — so it could never detect
# the one thing it claimed to ("never publish a signature install.sh would
# reject"). Signing with a wrong or rotated key passed, uploaded, and failed on
# every user's box after the release was public. See scripts/release-keys.sh.
. "$here/release-keys.sh"
# `|| _rc=$?` is load-bearing: both scripts run under `set -e`, so calling the
# function bare would abort the moment it returns non-zero and the case below
# would never print WHY. Measured: the first version of this exited 1 silently.
_rc=0
verify_against_installer "$root/install.sh" \
    "$tmp/SHA256SUMS" "$tmp/SHA256SUMS.sig" "$ossl" || _rc=$?
case "$_rc" in
    0) echo "    signature verifies against the key embedded in install.sh (key #$RELEASE_KEY_MATCHED)" ;;
    1) echo "error: BOTH keys embedded in install.sh reject this signature." >&2
       echo "       Every box would refuse this release. Not uploading." >&2
       exit 1 ;;
    *) echo "error: could not verify against install.sh's embedded keys." >&2
       echo "       Publishing something unverifiable is exactly the failure" >&2
       echo "       this check exists to prevent. Not uploading." >&2
       exit 1 ;;
esac

# Release notes = the matching section of agent/CHANGELOG.md.
#
# This used to be ONE hardcoded sentence, written only when the release had to
# be CREATED. So every agent release carried identical "What's new" text, and
# the in-app update card told users the same thing for months. The app is a
# faithful pipe — it renders the GitHub release body — so the lie originated
# exactly here.
#
# Failing loud is the point. A release-notes script that silently publishes
# something stale and exits 0 has happened in this repo before; a missing
# section must stop the release, not fall back to boilerplate.
#
# Keyed on the AGENT version, NOT on the tag. The tag is an APP version
# (v2.9.19, v2.9.20 ...) because agent assets ride the app's GitHub release, but
# these notes describe the AGENT, which moves on its own track (2.9.41 here).
# Using ${tag#v} would look up an app version in an agent changelog and exit 2
# every time -- the guard would catch it, but only after a release was already
# half cut.
ver="$agent_ver"
notes_file="$tmp/notes.md"
# Leading/trailing blank lines are dropped in the same pass -- `sed -i` differs
# between BSD and GNU and this script runs on both.
awk -v v="$ver" '
    $0 == "## " v      { grab = 1; next }
    grab && /^## /     { exit }
    grab               { buf[n++] = $0 }
    END {
        first = 0; while (first < n && buf[first] ~ /^[[:space:]]*$/) first++
        last = n - 1; while (last >= first && buf[last] ~ /^[[:space:]]*$/) last--
        for (i = first; i <= last; i++) print buf[i]
    }
' "$root/agent/CHANGELOG.md" > "$notes_file"

if [ ! -s "$notes_file" ]; then
    echo "error: agent/CHANGELOG.md has no '## $ver' section (agent VERSION)." >&2
    echo "       Add one describing what changed for the person holding the phone," >&2
    echo "       then re-run. Refusing to publish boilerplate release notes." >&2
    exit 2
fi
echo "==> release notes for $ver:"
sed 's/^/    | /' "$notes_file"

# Set COUCHSIDE_STAGE_DIR to a new directory for an offline signed rehearsal.
if [ -n "${COUCHSIDE_STAGE_DIR:-}" ]; then
    mkdir -m 0700 "$COUCHSIDE_STAGE_DIR"
    for f in "${files[@]}" SHA256SUMS SHA256SUMS.sig notes.md; do
        cp "$tmp/$f" "$COUCHSIDE_STAGE_DIR/$f"
    done
    if [ -n "${COUCHSIDE_PORTAL_GAMESCOPE:-}" ]; then
        mkdir -m 0700 "$COUCHSIDE_STAGE_DIR/source"
        cp "$tmp/source/Couchside-Portal-Gamescope-source.tar" "$COUCHSIDE_STAGE_DIR/source/"
    fi
    echo "Signed staging complete. Nothing uploaded."
    exit 0
fi

# Ensure a release exists for the tag (create from the tag if not), then set the
# body UNCONDITIONALLY — re-running after an agent bump must refresh the notes,
# which the create-only path never did.
if ! gh release view "$tag" --repo "$REPO" >/dev/null 2>&1; then
    echo "==> creating release $tag"
    gh release create "$tag" --repo "$REPO" --title "$tag" --notes-file "$notes_file"
else
    echo "==> updating release notes on $tag"
    gh release edit "$tag" --repo "$REPO" --notes-file "$notes_file"
fi

echo "==> uploading signed agent assets to $tag"
uploads=()
for f in "${files[@]}"; do uploads+=("$tmp/$f"); done
uploads+=("$tmp/SHA256SUMS" "$tmp/SHA256SUMS.sig")
gh release upload "$tag" --repo "$REPO" --clobber "${uploads[@]}"

# Read the notes BACK from GitHub. `gh release edit` exiting 0 is not evidence
# that the body changed — this repo has already shipped a release whose notes
# script reported success and published stale text. The app renders whatever is
# actually on the release, so verify what is actually on the release.
echo "==> verifying published notes"
published="$(gh release view "$tag" --repo "$REPO" --json body --jq .body)"
if [ "$(printf '%s' "$published" | tr -d '[:space:]')" \
     != "$(tr -d '[:space:]' < "$notes_file")" ]; then
    echo "error: published notes do not match agent/CHANGELOG.md '## $ver'." >&2
    echo "--- on the release ---" >&2
    printf '%s\n' "$published" >&2
    exit 1
fi
echo "    published notes match the changelog"

echo "OK: signed agent published to $REPO $tag"
echo "    install.sh fetches these from releases/latest/download/ and verifies the sig."
