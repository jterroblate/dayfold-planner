import SwiftUI
import WidgetKit

struct Entry: TimelineEntry {
    let date: Date
    let feed: PlannerFeed
    var message: String? = nil
    var preview = false
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry {
        let date = WidgetGallerySample.date(in:.current)
        return Entry(date:date,feed:WidgetGallerySample.feed(at:date,timeZone:.current),preview:true)
    }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        if context.isPreview { completion(placeholder(in:context)); return }
        Task { completion(await load()) }
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        Task { let entry = await load()
            let next = entry.date.addingTimeInterval(900)
            let changes = entry.message == nil ? entry.feed.timelineChanges(after: entry.date, before: next) : []
            completion(Timeline(entries:[entry] + changes.map { Entry(date:$0,feed:entry.feed) },policy:.after(next)))
        }
    }
    private func load() async -> Entry {
        do {
            guard let conn = Connection.saved() else { throw ConnectionError.configuration }
            return Entry(date:.now,feed:try await conn.load())
        } catch { return Entry(date:.now,feed:.empty,message:error.localizedDescription) }
    }
}

struct WidgetFace: View {
    @Environment(\.widgetFamily) var family
    let entry: Entry
    let deadline: Bool
    var body: some View {
        Group {
            if let message = entry.message {
                AgendaWidgetNotice(title:"连接日程助手",detail:message)
            } else {
                let selected = entry.preview ? entry.date : PlannerWidgetSelection.selectedDate(at:entry.date,timeZone:entry.feed.timeZone)
                AgendaWidgetView(feed:entry.feed,now:entry.date,selectedDate:selected,family:family,deadline:deadline,live:!entry.preview)
            }
        }.containerBackground(.background,for:.widget)
    }
}

private func configuration(deadline: Bool) -> some WidgetConfiguration {
        StaticConfiguration(kind:deadline ? "PlannerDeadlines" : "PlannerToday",provider:Provider()) {
            WidgetFace(entry:$0,deadline:deadline)
        }.configurationDisplayName(deadline ? "近期截止" : "今日安排")
         .description(deadline ? "查看截止倒计时、时间剩余和任务完成度。" : "中号和大号平铺未来五天，保留空白日期，区分已排定日程与待确认事项。可前后翻阅并回到今天。")
         .supportedFamilies([.systemSmall,.systemMedium,.systemLarge])
         .contentMarginsDisabled()
}
struct TodayWidget: Widget {
    var body: some WidgetConfiguration { configuration(deadline:false) }
}
struct DeadlineWidget: Widget {
    var body: some WidgetConfiguration { configuration(deadline:true) }
}

@main struct PlannerWidgetBundle: WidgetBundle {
    var body: some Widget { TodayWidget(); DeadlineWidget() }
}
