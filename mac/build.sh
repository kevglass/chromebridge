#!/bin/zsh
# Builds "Chrome Bridge.app" in the project folder. Needs Xcode's command line tools.
set -e
ROOT=${0:A:h:h}; B=$ROOT/mac/build; APP="$ROOT/Chrome Bridge.app"
rm -rf $B; mkdir -p $B/icon.iconset $B/app/Contents/{MacOS,Resources}
swiftc -O $ROOT/mac/main.swift $ROOT/mac/allow.swift -o $B/app/Contents/MacOS/ChromeBridge & main=$!
{ swiftc $ROOT/mac/icon.swift -o $B/icon && $B/icon $B/icon.iconset && iconutil -c icns $B/icon.iconset -o $B/app/Contents/Resources/icon.icns; } & icon=$!
wait $main; wait $icon
P=$B/app/Contents/Info.plist
for kv in "CFBundleName:Chrome Bridge" CFBundleIdentifier:com.cokeandcode.chromebridge CFBundleExecutable:ChromeBridge CFBundleIconFile:icon CFBundlePackageType:APPL CFBundleShortVersionString:1.0.0 LSMinimumSystemVersion:13.0 "CBProjectDir:$ROOT"; do
  /usr/libexec/PlistBuddy -c "Add :${kv%%:*} string ${kv#*:}" $P >/dev/null
done
/usr/libexec/PlistBuddy -c "Add :NSHighResolutionCapable bool true" -c "Add :NSAppTransportSecurity dict" -c "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true" $P
# A real signing identity keeps the app's Accessibility access (used to click Allow in Chrome) across rebuilds.
# Signed ad hoc, macOS sees every build as a new app, and the access has to be removed and given again.
ID=${CHROMEBRIDGE_SIGN:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application[^"]*\)".*/\1/p' | head -1)}
codesign --force --sign "${ID:--}" $B/app 2>/dev/null || { ID=; codesign --force --sign - $B/app; }
echo "Signed: ${ID:-ad hoc (Accessibility access will need giving again after each build)}"
rm -rf "$APP"; mv $B/app "$APP"; echo "Built $APP"
