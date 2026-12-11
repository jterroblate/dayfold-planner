import SwiftUI
import WidgetKit

enum WidgetState {
    case ready(PlannerFeed), pair(String), offline, preview
}

struct MacEntry: TimelineEntry {
    let date: Date
    let state: WidgetState
}

struct MacTimeline: TimelineProvider {
    func placeholder(in context: Context) -> MacEntry { .init(date: WidgetGallerySample.date(in:.current), state: .preview) }

    func getSnapshot(in context: Context, completion: @escaping (MacEntry) -> Void) {
        if context.isPreview { completion(placeholder(in: context)); return }
        Task { completion(await current()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<MacEntry>) -> Void) {
        Task {
            let entry = await current()
            let next = entry.date.addingTimeInterval(15 * 60)
            var entries = [entry]
            if case .ready(let feed) = entry.state {
                entries += feed.timelineChanges(after: entry.date, before: next)
                    .map { MacEntry(date: $0, state: entry.state) }
            }
            completion(Timeline(entries: entries, policy: .after(next)))
        }
    }

    private func current() async -> MacEntry {
        do { return MacEntry(date: .now, state: .ready(try await LocalFeed.shared.load())) }
        catch LocalFeedError.pairing(let hash) { return MacEntry(date: .now, state: .pair(hash)) }
        catch { return MacEntry(date: .now, state: .offline) }
    }
}

struct MacFace: View {
    @Environment(\.widgetFamily) var family
    let entry: MacEntry
    let deadline: Bool

    private var action: URL? {
        if case .pair(let hash) = entry.state {
            return URL(string: "dayfold-planner://pair-widget?fingerprint=" + hash)
        }
        return URL(string: "dayfold-planner://open")
    }

    var body: some View {
        Group {
            switch entry.state {
            case .ready(let feed):
                AgendaWidgetView(feed:feed,now:entry.date,selectedDate:feed.widgetSelectedDate(at:entry.date),family:family,deadline:deadline,live:true)
            case .preview:
                AgendaWidgetView(feed:WidgetGallerySample.feed(at:entry.date,timeZone:.current),now:entry.date,
                                 selectedDate:entry.date,family:family,deadline:deadline)
            case .pair(let hash):
                AgendaWidgetNotice(title:"连接日程工作台",detail:"点按并核对配对码 " + String(hash.prefix(8)).uppercased())
            case .offline:
                AgendaWidgetNotice(title:"暂时无法读取日程",detail:"点按打开个人日程助手")
            }
        }
        .containerBackground(.background,for:.widget)
        .widgetURL(action)
    }
}

private func configuration(deadline: Bool) -> some WidgetConfiguration {
    StaticConfiguration(kind: deadline ? "DayfoldMacDeadlines" : "DayfoldMacToday", provider: MacTimeline()) {
        MacFace(entry: $0, deadline: deadline)
    }
    .configurationDisplayName(deadline ? "近期截止" : "今日安排")
    .description(deadline ? "查看截止倒计时、时间剩余和任务完成度。" : "中号和大号平铺未来五天，保留空白日期，区分已排定日程与待确认事项。可前后翻阅并回到今天。")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    .contentMarginsDisabled()
}

struct MacToday: Widget { var body: some WidgetConfiguration { configuration(deadline: false) } }
struct MacDeadlines: Widget { var body: some WidgetConfiguration { configuration(deadline: true) } }

@main struct MacPlannerWidgets: WidgetBundle {
    var body: some Widget { MacToday(); MacDeadlines() }
}
