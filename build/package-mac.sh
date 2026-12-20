#!/bin/bash
set -euo pipefail
version=${1:-0.0.0}
bundle=build/bin/md-preview.app
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
CGO_ENABLED=1 go build -tags production -trimpath -ldflags "-s -w -X main.appVersion=$version" -o "$contents/MacOS/md-preview" .
arch=$(go env GOARCH)
if [[ "$arch" == amd64 ]]; then arch=x86_64; fi
lipo "$contents/MacOS/md-preview" -verify_arch "$arch"
cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>md-preview</string>
<key>CFBundleIdentifier</key><string>com.yangjh-xbmu.md-preview</string>
<key>CFBundleName</key><string>md-preview</string>
<key>CFBundleIconFile</key><string>appicon.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
icons=$(mktemp -d)/app.iconset
mkdir "$icons"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" build/appicon.png --out "$icons/icon_${size}x${size}.png" >/dev/null
  sips -z "$((2*size))" "$((2*size))" build/appicon.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$contents/Resources/appicon.icns"
rm -r "$icons"
rmdir "$(dirname "$icons")"
codesign --force --sign - "$bundle"
