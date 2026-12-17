#!/usr/bin/env bash
# Builds the phOS DMG: universal (Apple Silicon and Intel), signed with the Developer ID Application certificate in
# this Mac's keychain. Without --notarize nothing leaves this Mac, and the tester allows the app once in
# System Settings > Privacy & Security > Open Anyway (demo builds, owner decision 2026-12-17).
# With --notarize the DMG is sent to Apple's notary service and stapled, so it opens with no warning; that needs
#   xcrun notarytool store-credentials phos-notary --apple-id <Apple ID> --team-id <Team ID>
# Public build config comes from apps/mac/.env.mac exactly as for scripts/build-mac.sh.
# Usage: scripts/release-dmg.sh [--notarize]
set -euo pipefail
cd "$(dirname "$0")/.."

notary_profile="phos-notary"
should_notarize=false
[ "${1:-}" = "--notarize" ] && should_notarize=true
identity="$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*\)"/\1/p' | head -n 1)"
if [ -z "$identity" ]; then
  echo "error: no Developer ID Application certificate in the keychain; create one at developer.apple.com" >&2
  exit 1
fi

# The release is signed below with the Developer ID; the build's own signature is replaced
CLICKSY_SIGN_IDENTITY="$identity" scripts/build-mac.sh release

cd apps/mac
app="build/phOS.app"
version="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist")"
dmg="build/phOS-$version.dmg"

# Intel Macs are still common in studios, so the release carries both architectures
swift build -c release --quiet --triple x86_64-apple-macosx14.0
arm_bin="$(swift build -c release --show-bin-path)/phOS"
intel_bin="$(swift build -c release --triple x86_64-apple-macosx14.0 --show-bin-path)/phOS"
lipo -create "$arm_bin" "$intel_bin" -output "$app/Contents/MacOS/phOS"

# Notarization requires hardened runtime and a secure timestamp
codesign --force --options runtime --timestamp \
  --entitlements Resources/phOS.entitlements --sign "$identity" "$app"
codesign --verify --strict --deep "$app"

staging="build/dmg"
rm -rf "$staging" "$dmg"
mkdir -p "$staging"
cp -R "$app" "$staging/"
ln -s /Applications "$staging/Applications"
# hdiutil is deprecated on this macOS and its images fail notarytool's format check
diskutil image create from --format UDZO --volumeName phOS "$staging" "$dmg" >/dev/null
rm -rf "$staging"
codesign --force --timestamp --sign "$identity" "$dmg"

codesign --verify --strict "$dmg"

if [ "$should_notarize" = false ]; then
  echo "built $(pwd)/$dmg (not notarized: the tester allows it once in Privacy & Security)"
  exit 0
fi
echo "notarizing $dmg (usually a few minutes)"
xcrun notarytool submit "$dmg" --keychain-profile "$notary_profile" --wait
xcrun stapler staple "$dmg"
# The same check Gatekeeper makes on the owner's Mac
spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
echo "released $(pwd)/$dmg"
