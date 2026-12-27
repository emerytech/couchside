#!/usr/bin/env bash
# Run from a checkout on your Mac/PC. Only the rendered QR travels back over SSH.
set -euo pipefail

if [[ $# != 1 || -z "${1:-}" || "$1" == -* ]]; then
    echo "usage: ./show-qr.sh user@host   (e.g. deck@steamdeck.local)" >&2
    exit 2
fi

# Reuse the installer's probe and bundled renderer even on machines without
# qrencode. All file reads and loopback checks run as the SSH user on the box.
here="$(cd "$(dirname "$0")" && pwd)"
probe="$(sed -n '/^# BEGIN LOCAL PAIRING PROBE$/,/^# END LOCAL PAIRING PROBE$/p' "$here/../install.sh")"
[[ "$probe" == *"# END LOCAL PAIRING PROBE" ]] || { echo "Missing installer pairing probe." >&2; exit 1; }
echo "Scan with your phone camera to configure the app:"
{
    echo '__name__ = "couchside_qr"'
    cat "$here/qr.py"
    printf '\n%s\n' "$probe"
    echo 'url = ready_pair_url("/var/lib/couchside/config.json", "/etc/couchside/token")'
    echo 'print(render_terminal(build_qr(url)))'
} | ssh -o ConnectTimeout=8 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -- "$1" python3 -I -
