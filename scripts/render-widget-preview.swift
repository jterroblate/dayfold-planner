import AppKit
import SwiftUI
import WidgetKit

// Render the shipping view using a sample feed or an explicitly requested local read-only feed.
@main
struct RenderWidgetPreview {
    @MainActor static func main() async throws {
        let zone = TimeZone(identifier: "Asia/Shanghai")!
        let environment = ProcessInfo.processInfo.environment
        let live = environment["PLANNER_PREVIEW_LIVE"] == "1"
        let now = live ? Date.now : PlannerAgenda.sampleReference(timeZone: zone)
        let feed: PlannerFeed
        if live {
            guard let token = environment["PLANNER_WIDGET_TOKEN"], !token.isEmpty else {
                throw ConnectionError.configuration
            }
            feed = try await Connection(url: URL(string: "http://127.0.0.1:4173")!,
                                        token: token, pinSHA256: nil).load()
        } else {
            feed = PlannerAgenda.example(reference: now, timeZone: zone)
        }
        func card(_ size: WidgetFamily, deadline: Bool = false, dark: Bool = false) -> some View {
            AgendaWidgetView(feed: feed, now: now, selectedDate: now, family: size, deadline: deadline)
                .environment(\.colorScheme, dark ? .dark : .light)
                .environment(\.timeZone, zone)
                .environment(\.locale, Locale(identifier: "zh_CN"))
                .frame(width: size == .systemSmall ? 158 : 338, height: size == .systemLarge ? 338 : 158)
                .clipShape(RoundedRectangle(cornerRadius: 21, style: .continuous))
                .compositingGroup()
                .shadow(color: .black.opacity(0.12), radius: 5, x: 0, y: 2)
        }
        let board = HStack(spacing: 22) {
            card(.systemLarge)
            VStack(spacing: 22) {
                card(.systemMedium)
                HStack(spacing: 22) {
                    card(.systemSmall)
                    card(.systemSmall, deadline: true, dark: true)
                }
            }
        }.padding(20).background(Color(red: 0.86, green: 0.87, blue: 0.84))
        let renderer = ImageRenderer(content: board)
        renderer.scale = 2
        guard let image = renderer.cgImage,
              let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let file = CommandLine.arguments.dropFirst().first ?? "docs/previews/widget-agenda.png"
        try data.write(to: URL(fileURLWithPath: file), options: .atomic)
    }
}
