#!/bin/bash
# Builds ~/Applications/"Update hivey.app" from update-hivey.applescript with the hivey icon.
# osacompile gives the applet an Assets.car and a CFBundleIconName key, and macOS shows that default
# script icon over applet.icns, so both go before the bundle is re-signed.
# Usage: superapp/scripts/build-update-hivey.sh [output .app path]
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
app="${1:-$HOME/Applications/Update hivey.app}"
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

mkdir -p "$(dirname "$app")"
rm -rf "$app"
osacompile -o "$app" "$here/update-hivey.applescript"
cp "$here/update-hivey.icns" "$app/Contents/Resources/applet.icns"
rm -f "$app/Contents/Resources/Assets.car"
/usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$app/Contents/Info.plist" 2>/dev/null || true
codesign --force --deep -s - "$app"

# Make Finder, Launchpad and Spotlight pick up the new icon now.
touch "$app"
"$lsregister" -f "$app" || true

if [ -e "$app/Contents/Resources/Assets.car" ] || ! cmp -s "$here/update-hivey.icns" "$app/Contents/Resources/applet.icns"; then
    echo "build-update-hivey: icon not applied to $app" >&2
    exit 1
fi
echo "built $app"
