#!/usr/bin/env bash
# Builds apps/mac into a sandboxed, hardened-runtime Clicksy.app (no Xcode needed).
# Signs ad hoc unless CLICKSY_SIGN_IDENTITY names a Developer ID certificate. Usage: scripts/build-mac.sh [debug|release]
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
cp ../../assets/widget.png "$app/Contents/Resources/widget.png"

iconset="build/AppIcon.iconset"
rm -rf "$iconset" && mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" ../../assets/widget.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) ../../assets/widget.png --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Contents/Resources/AppIcon.icns"
rm -rf "$iconset"

codesign --force --options runtime --timestamp=none \
  --entitlements Resources/Clicksy.entitlements --sign "$identity" "$app"
codesign --verify --strict "$app"
echo "built $(pwd)/$app"
