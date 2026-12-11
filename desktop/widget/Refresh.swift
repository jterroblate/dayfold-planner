import WidgetKit

@_cdecl("DayfoldReloadWidgets")
public func dayfoldReloadWidgets() {
    WidgetCenter.shared.reloadTimelines(ofKind: "DayfoldMacToday")
    WidgetCenter.shared.reloadTimelines(ofKind: "DayfoldMacDeadlines")
}
