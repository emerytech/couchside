#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu
[ "$#" -eq 0 ] || { echo "Usage: disable-receiver.sh" >&2; exit 1; }
setup=$(dirname -- "$0")/enable-receiver.sh
[ -f "$setup" ] && [ ! -L "$setup" ] || { echo "Missing or linked receiver setup." >&2; exit 1; }
exec "$setup" --disable
