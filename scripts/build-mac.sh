#!/usr/bin/env bash
# Builds apps/mac into a sandboxed, hardened-runtime Clicksy.app (no Xcode needed).
# Signs ad hoc unless CLICKSY_SIGN_IDENTITY names a certificate (use a stable one for dev builds, or Keychain items
# written by one build prompt or fail in the next). Public config, none of it secret, is read from:
#   CLICKSY_TOOLS_URL, CLICKSY_GOOGLE_CLIENT_ID, CLICKSY_PICKER_API_KEY, CLICKSY_PICKER_APP_ID
# Without the first two the app runs but shows Google Drive as not available. Usage: scripts/build-mac.sh [debug|release]
set -euo pipefail
cd "$(dirname "$0")/../apps/mac"

config="${1:-release}"
identity="${CLICKSY_SIGN_IDENTITY:--}"
app="build/Clicksy.app"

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
