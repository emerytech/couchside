#!/bin/sh
# Check the selected tools before EAS installs dependencies and the actual
# compiler settings again when Xcode builds the app. Never switch system Xcode.
set -eu
case "$1" in
  eas)
    [ "${EAS_BUILD_PLATFORM:-}" = ios ] || exit 0
    case "${EAS_BUILD_PROFILE:-}" in
      personal|development|preview|device-preview|tf-dev|direct) exit 0 ;;
    esac ;;
  local) ;;
  target)
    [ "${CONFIGURATION:-}" = Release ] || exit 0 ;;
  *) exit 2 ;;
esac
required=$(cat "$(dirname "$0")/../.xcode-version")
if [ "$1" = target ]; then
  # Xcode exports 2730 for 27.3. Check the SDK used by this target, too.
  actual=${XCODE_VERSION_ACTUAL:-unknown}
  expected=$(echo "$required" | tr -d .)0
  sdk=${SDK_VERSION:-unknown}
else
  version=$(xcodebuild -version)
  actual=$(printf '%s\n' "$version" | awk '/^Xcode / {print $2}')
  expected=$required
  sdk=$(xcrun --sdk iphoneos --show-sdk-version)
fi
if [ -z "$required" ] || [ "$actual" != "$expected" ] || [ "$sdk" != "$required" ]; then
  echo "error: Couchside requires Xcode $required and iOS SDK $required. Found Xcode $actual and SDK $sdk. Check DEVELOPER_DIR or the EAS iOS image." >&2
  exit 1
fi
echo "Couchside verified Xcode $required and iOS SDK $sdk"
