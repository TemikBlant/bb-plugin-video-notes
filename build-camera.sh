#!/bin/sh
set -eu
[ "$(uname -s)" = Darwin ] || exit 0
bundle="BBCircles.app"
binary="$bundle/Contents/MacOS/BBCircles"
if [ -x "$binary" ] && [ "$binary" -nt Camera.swift ] && [ "$binary" -nt "$0" ] && codesign --verify --strict "$bundle"; then
  exit 0
fi
mkdir -p "$bundle/Contents/MacOS"
cat > "$bundle/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>BBCircles</string>
  <key>CFBundleIdentifier</key><string>local.bb.video-notes.camera</string>
  <key>CFBundleName</key><string>Кружочки bb</string>
  <key>CFBundleDisplayName</key><string>Кружочки bb</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>NSCameraUsageDescription</key><string>Камера нужна для записи круглого видеосообщения в редакторе bb.</string>
</dict></plist>
PLIST
cache=$(mktemp -d)
trap 'rm -rf "$cache"' EXIT
cat > "$cache/entitlements.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>com.apple.security.device.camera</key><true/>
</dict></plist>
PLIST
xcrun swiftc -O -module-cache-path node_modules/.cache/swift Camera.swift -o "$binary"
codesign --force --sign - --options runtime --entitlements "$cache/entitlements.plist" "$bundle"
codesign --verify --strict "$bundle"
