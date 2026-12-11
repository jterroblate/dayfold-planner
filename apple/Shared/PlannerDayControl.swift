import SwiftUI
import WidgetKit
#if os(iOS) || VERIFY_IPHONE_WIDGET
import AppIntents

enum PlannerWidgetSelection {
    private static let key = "planner.widget.selected-day"

    static func selectedDate(at now: Date, timeZone: TimeZone) -> Date {
        guard let data = UserDefaults.standard.data(forKey: key),
              let choice = try? JSONDecoder().decode(WidgetDayChoice.self, from: data) else { return now }
        return choice.resolved(at: now, timeZone: timeZone)
    }

    static func select(_ day: String) {
        if day == "today" {
            UserDefaults.standard.removeObject(forKey: key)
        } else if let data = try? JSONEncoder().encode(WidgetDayChoice(day: day, selectedAt: Date.now.timeIntervalSince1970)) {
            UserDefaults.standard.set(data, forKey: key)
        }
    }
}

struct PlannerSelectDayIntent: AppIntent {
    static var title: LocalizedStringResource = "查看某天的安排"
    static var isDiscoverable: Bool { false }
    @Parameter(title: "日期") var dateKey: String

    init() {}
    init(dateKey: String) { self.dateKey = dateKey }
    func perform() async throws -> some IntentResult {
        PlannerWidgetSelection.select(dateKey)
        WidgetCenter.shared.reloadTimelines(ofKind: "PlannerToday")
        return .result()
    }
}
#endif

struct PlannerDayControl<Label: View>: View {
    let dateKey: String
    @ViewBuilder var label: () -> Label

    var body: some View {
        #if WIDGET_BITMAP
        // A static bitmap has no link host. Draw exactly the same visible label.
        label()
        #elseif os(macOS) && !VERIFY_IPHONE_WIDGET
        Link(destination: URL(string: "dayfold-planner://widget-day?day=" + dateKey)!) { label() }.buttonStyle(.plain)
        #else
        Button(intent: PlannerSelectDayIntent(dateKey: dateKey)) { label() }.buttonStyle(.plain)
        #endif
    }
}
