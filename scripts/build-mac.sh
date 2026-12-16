#!/usr/bin/env bash
# Builds apps/mac into a sandboxed, hardened-runtime Clicksy.app (no Xcode needed).
# Signs ad hoc unless CLICKSY_SIGN_IDENTITY names a certificate (use a stable one for dev builds, or Keychain items
# written by one build prompt or fail in the next). Public config, none of it secret, is read from apps/mac/.env.mac
# (git-ignored) or the environment: CLICKSY_TOOLS_URL, CLICKSY_GOOGLE_CLIENT_ID, CLICKSY_PICKER_API_KEY,
# CLICKSY_PICKER_APP_ID, and optionally CLICKSY_SIGN_IDENTITY. Usage: scripts/build-mac.sh [debug|release]
set -euo pipefail
cd "$(dirname "$0")/../apps/mac"

if [ -f .env.mac ]; then
  set -a
  # shellcheck source=/dev/null
  . ./.env.mac
  set +a
fi
# A build without these cannot connect to Google, so an owner would open an app with no way in; refuse to make one
for name in CLICKSY_TOOLS_URL CLICKSY_GOOGLE_CLIENT_ID CLICKSY_PICKER_API_KEY CLICKSY_PICKER_APP_ID; do
  if [ -z "${!name:-}" ]; then
    echo "error: $name is empty; set it in apps/mac/.env.mac (see the header of scripts/build-mac.sh)" >&2
    exit 1
  fi
done

config="${1:-release}"
identity="${CLICKSY_SIGN_IDENTITY:--}"
app="build/Clicksy.app"

# studio-core runs on the Mac in JavaScriptCore for the local studio copy (M10); signed with the app below
node ../../packages/studio-core/mac/build.mjs >/dev/null
swift build -c "$config" --quiet
bin="$(swift build -c "$config" --show-bin-path)"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin/Clicksy" "$app/Contents/MacOS/Clicksy"
cp Resources/Info.plist "$app/Contents/Info.plist"
plist="$app/Contents/Info.plist"
set_config() { /usr/libexec/PlistBuddy -c "Set :$1 ${2:-}" "$plist"; }
set_config ClicksyToolsURL "${CLICKSY_TOOLS_URL:-}"
set_config ClicksyGoogleClientID "${CLICKSY_GOOGLE_CLIENT_ID:-}"
set_config ClicksyPickerAPIKey "${CLICKSY_PICKER_API_KEY:-}"
set_config ClicksyPickerAppID "${CLICKSY_PICKER_APP_ID:-}"
if [ -n "${CLICKSY_GOOGLE_CLIENT_ID:-}" ]; then
  # Google's installed-app redirect is the client id reversed, registered so the sign-in sheet can return to Clicksy
  scheme="$(echo "$CLICKSY_GOOGLE_CLIENT_ID" | awk -F. '{for (i = NF; i > 0; i--) printf "%s%s", $i, (i > 1 ? "." : "")}')"
  /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" -c "Add :CFBundleURLTypes:0 dict" \
    -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string $scheme" "$plist"
fi
cp ../../assets/widget.png "$app/Contents/Resources/widget.png"
cp build/studio-core.js "$app/Contents/Resources/studio-core.js"

iconset="build/AppIcon.iconset"
rm -rf "$iconset" && mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" ../../assets/widget.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) ../../assets/widget.png --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Contents/Resources/AppIcon.icns"
rm -rf "$iconset"

[ "$identity" = "-" ] && echo "note: ad hoc signature; set CLICKSY_SIGN_IDENTITY for Keychain items that survive rebuilds" >&2
codesign --force --options runtime --timestamp=none \
  --entitlements Resources/Clicksy.entitlements --sign "$identity" "$app"
codesign --verify --strict "$app"
echo "built $(pwd)/$app"
