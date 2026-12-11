#!/bin/bash
set -euo pipefail
source_dir="$(cd "$(dirname "$0")" && pwd)"
app="${1:?pass the absolute path of the unsigned macOS host app}"
ext="$app/Contents/PlugIns/DayfoldWidgets.appex"
mkdir -p "$ext/Contents/MacOS"
cp "$source_dir/Info.plist" "$ext/Contents/Info.plist"
# Foundation starts the extension session before calling the Swift WidgetBundle main.
xcrun swiftc -parse-as-library -O -application-extension \
  -Xlinker -e -Xlinker _NSExtensionMain -Xlinker -u -Xlinker _main \
  -target "$(uname -m)-apple-macosx14.0" \
  "$source_dir/../../apple/Shared/PlannerFeed.swift" "$source_dir/../../apple/Shared/PlannerAgenda.swift" \
  "$source_dir/../../apple/Shared/PlannerDayControl.swift" "$source_dir/../../apple/Shared/AgendaWidgetView.swift" \
  "$source_dir/LocalFeed.swift" "$source_dir/Widget.swift" \
  -o "$ext/Contents/MacOS/DayfoldWidgets"
codesign --force --sign "${DAYFOLD_SIGN_IDENTITY:--}" --entitlements "$source_dir/Widget.entitlements" "$ext"
codesign --verify --strict "$ext"
