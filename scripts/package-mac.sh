#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
project_dir="$(pwd)"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
app_name="个人日程助手"
bundle="$work_dir/$app_name.app"
contents="$bundle/Contents"
resources="$contents/Resources"
runtime="$resources/runtime"
mkdir -p "$runtime/bin" "$contents/MacOS" "$work_dir/Planner.iconset" release
npm run build
cp desktop/Info.plist "$contents/Info.plist"
clang -fobjc-arc -mmacosx-version-min=13.5 -c desktop/Launcher.m -o "$work_dir/Launcher.o"
clang -fobjc-arc -mmacosx-version-min=13.5 -c desktop/WidgetMenu.m -o "$work_dir/WidgetMenu.o"
swiftc -parse-as-library -target "$(uname -m)-apple-macosx13.5" desktop/widget/Refresh.swift "$work_dir/Launcher.o" "$work_dir/WidgetMenu.o" -framework Cocoa -o "$contents/MacOS/Planner"
bash desktop/widget/build.sh "$bundle"
mkdir -p "$runtime/desktop/widget" "$runtime/apple"
cp desktop/widget/grant.mjs "$runtime/desktop/widget/"
mkdir -p "$runtime/apple/scriptable" "$runtime/lan"
mkdir -p "$runtime/scripts"
cp scripts/backup.mjs "$runtime/scripts/"
cp apple/scriptable/bridge.mjs apple/scriptable/Dayfold.js "$runtime/apple/scriptable/"
cp -R phone-web "$runtime/"
cp apple/lan/bridge.mjs apple/lan/serve.mjs "$runtime/lan/"
cp -R server mcp planning deployment dist package.json package-lock.json desktop/connect.mjs desktop/desktop-mcp "$runtime/"
node_binary="$(node -p 'process.execPath')"
cp "$node_binary" "$runtime/bin/node"
node_license="$(dirname "$(dirname "$node_binary")")/LICENSE"
cp "$node_license" "$runtime/bin/NODE-LICENSE.txt"
(cd "$runtime" && npm ci --omit=dev --ignore-scripts --no-fund --no-audit)
# Rasterize the project mark for Finder's standard icon sizes.
sed 's/<svg /<svg width="1024" height="1024" /' public/mark.svg > "$work_dir/mark.svg"
sips -s format png "$work_dir/mark.svg" --out "$work_dir/mark.png" >/dev/null
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$work_dir/mark.png" --out "$work_dir/Planner.iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$work_dir/mark.png" --out "$work_dir/Planner.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$work_dir/Planner.iconset" -o "$resources/Planner.icns"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
# Only replace generated release artifacts with a fully built, verified bundle.
ditto --norsrc --noextattr -c -k --keepParent "$bundle" "$work_dir/$app_name-Mac.zip"
rm -rf "$project_dir/release/$app_name.app"
ditto --norsrc --noextattr "$bundle" "$project_dir/release/$app_name.app"
mv -f "$work_dir/$app_name-Mac.zip" "$project_dir/release/$app_name-Mac.zip"
codesign --verify --strict "$project_dir/release/$app_name.app"
