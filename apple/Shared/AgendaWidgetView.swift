import SwiftUI
import WidgetKit

enum WidgetGallerySample {
    static func date(in timeZone: TimeZone) -> Date {
        var calendar = Calendar(identifier:.gregorian)
        calendar.timeZone = timeZone
        return calendar.date(bySettingHour:10,minute:45,second:0,of:.now) ?? .now
    }
    static func feed(at date: Date, timeZone: TimeZone) -> PlannerFeed {
        PlannerAgenda.example(reference: date, timeZone: timeZone)
    }
}

private struct PaperPalette {
    let dark: Bool
    private func color(_ light: (Double, Double, Double), _ night: (Double, Double, Double)) -> Color {
        let value = dark ? night : light
        return Color(red: value.0 / 255, green: value.1 / 255, blue: value.2 / 255)
    }
    var paper: Color { color((250,247,238), (27,41,36)) }
    var ink: Color { color((25,62,53), (242,241,222)) }
    var green: Color { color((23,103,81), (157,216,181)) }
    var muted: Color { color((86,104,93), (186,198,184)) }
    var clay: Color { color((153,74,52), (246,164,133)) }
    var rule: Color { color((214,217,202), (70,89,76)) }
    var inverse: Color { color((255,255,248), (18,53,36)) }
}

struct AgendaWidgetView: View {
    let feed: PlannerFeed
    let now: Date
    let selectedDate: Date
    let family: WidgetFamily
    let deadline: Bool
    let live: Bool
    private let agenda: PlannerAgenda
    @Environment(\.colorScheme) private var scheme

    init(feed: PlannerFeed, now: Date, selectedDate: Date, family: WidgetFamily, deadline: Bool, live: Bool = false) {
        self.feed = feed
        self.now = now
        self.selectedDate = selectedDate
        self.family = family
        self.deadline = deadline
        self.live = live
        self.agenda = PlannerAgenda(feed: feed, now: now)
    }
    private var colors: PaperPalette { PaperPalette(dark: scheme == .dark) }
    private var calendar: Calendar { agenda.calendar }
    private var small: Bool { family == .systemSmall }
    private var large: Bool { family == .systemLarge || family == .systemExtraLarge }
    private func number(_ component: Calendar.Component, _ date: Date) -> Int { calendar.component(component, from: date) }
    private func key(_ date: Date) -> String {
        String(format: "%04d-%02d-%02d", number(.year,date), number(.month,date), number(.day,date))
    }
    private func weekday(_ date: Date) -> String {
        ["周日","周一","周二","周三","周四","周五","周六"][number(.weekday,date)-1]
    }
    private func monthDay(_ date: Date) -> String { "\(number(.month,date))月\(number(.day,date))日" }
    private func clock(_ date: Date) -> String {
        String(format:"%02d:%02d",number(.hour,date),number(.minute,date))
    }
    private func isToday(_ date: Date) -> Bool { calendar.isDate(date, inSameDayAs: now) }

    var body: some View {
        Group {
            if deadline { deadlineBody }
            else if small { smallAgenda }
            else { wideAgenda }
        }
        .font(.system(size:12))
        .foregroundStyle(colors.ink)
        .padding(.horizontal, small ? 12 : 14)
        .padding(.vertical, small ? 10 : 11)
        .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
        .background(colors.paper)
        .environment(\.timeZone,feed.timeZone)
        .environment(\.locale,Locale(identifier:"zh_CN"))
    }

    private func todayButton() -> some View {
        PlannerDayControl(dateKey:"today") {
            Text("今天").font(.system(size:10,weight:.semibold)).foregroundStyle(colors.green)
                .padding(.horizontal,6).padding(.vertical,2)
                .overlay(Capsule().strokeBorder(colors.green.opacity(0.45),lineWidth:0.7))
        }.accessibilityLabel("回到今天")
    }

    private func itemsForDisplay(_ day: Date, limit: Int) -> [AgendaItem] {
        let items = agenda.items(on:day).sorted {
            ($0.start ?? .distantFuture, $0.id) < ($1.start ?? .distantFuture, $1.id)
        }
        guard isToday(day), items.count > limit else { return Array(items.prefix(limit)) }
        let events = items.filter { $0.kind == .event && !$0.isEnded }
        let tasks = items.filter { $0.kind == .task }
        // Reserve one row for an actual task when the remaining schedule fills the card.
        let visible = Array(events.prefix(tasks.isEmpty ? limit : max(0,limit-1)))
        let older = items.filter { $0.kind == .event && $0.isEnded }
        let chosen = Set((visible + tasks + Array(events.dropFirst(visible.count)) + older.reversed()).prefix(limit).map(\.id))
        return items.filter { chosen.contains($0.id) }
    }

    private func caption(_ item: AgendaItem, on date: Date) -> String {
        guard let start = item.start else { return item.dateLabel == "逾期" ? "逾期" : item.statusLabel }
        return calendar.isDate(start,inSameDayAs:date) ? clock(start) : "跨日"
    }

    private func badge(_ item: AgendaItem) -> String? {
        if item.isTentative { return item.statusLabel }
        if item.kind == .event {
            if item.isEnded { return "已结束" }
            return item.statusLabel == "进行中" ? "进行中" : "日程"
        }
        if item.start == nil { return nil }
        switch item.dateLabel {
        case "开始并截止", "截止": return "截止"
        case "计划开始": return "开始"
        default: return item.statusLabel
        }
    }

    private func row(_ item: AgendaItem, on date: Date, compact: Bool = false) -> some View {
        let tag = badge(item)
        return HStack(alignment:.firstTextBaseline,spacing:compact ? 4 : 5) {
            Text(caption(item,on:date)).font(.system(size:compact ? 10 : 11,weight:.medium))
                .monospacedDigit().foregroundStyle(item.dateLabel == "逾期" ? colors.clay : item.isEnded ? colors.muted : colors.green)
                .frame(width:compact ? 32 : 36,alignment:.leading)
            if item.isTentative { tentativeTag(item,compact:compact) }
            else if let tag {
                Text(tag).font(.system(size:compact ? 8.5 : 9,weight:.medium))
                    .foregroundStyle(tag == "截止" ? colors.clay : colors.muted).fixedSize()
            }
            Text(item.title).font(.system(size:compact ? 12 : 13,weight:.medium)).lineLimit(1)
                .minimumScaleFactor(0.86).foregroundStyle(item.isEnded ? colors.muted : colors.ink).privacySensitive()
        }.frame(maxWidth:.infinity,alignment:.leading)
        .accessibilityElement(children:.ignore)
        .accessibilityLabel([caption(item,on:date),item.dateLabel,item.title,item.statusLabel,
                             item.kind == .event ? item.taskStatusLabel : nil].compactMap { $0 }.joined(separator:"，"))
    }

    @ViewBuilder private func itemList(_ day: Date, limit: Int, compact: Bool = false) -> some View {
        let items = itemsForDisplay(day,limit:limit)
        if items.isEmpty {
            Text("这天没有安排").font(.system(size:compact ? 11 : 13)).foregroundStyle(colors.muted)
                .frame(maxWidth:.infinity,alignment:.leading)
        } else {
            VStack(alignment:.leading,spacing:compact ? 4 : 6) {
                ForEach(items) { item in row(item,on:day,compact:compact) }
            }
        }
    }

    private func dayCell(_ day: AgendaDay, dense: Bool) -> some View {
        let diameter: CGFloat = dense ? 14 : 18
        return PlannerDayControl(dateKey:key(day.date)) {
            VStack(spacing:0) {
                Text(String(day.number)).font(.system(size:dense ? 9.5 : 10.5,weight:day.isSelected || day.isToday ? .bold : .regular))
                    .monospacedDigit().foregroundStyle(day.isSelected ? colors.inverse :
                            day.isToday ? colors.green : day.inMonth ? colors.ink : colors.muted.opacity(0.65))
                    .frame(width:diameter,height:diameter)
                    .background(Circle().fill(day.isSelected ? colors.green : Color.clear))
                    .overlay(Circle().strokeBorder(day.isToday && !day.isSelected ? colors.green : .clear,lineWidth:0.7))
                Circle().fill(day.hasItems ? colors.green : Color.clear).frame(width:2.3,height:2.3)
            }.frame(maxWidth:.infinity).contentShape(Rectangle())
        }.accessibilityLabel("\(monthDay(day.date))\(weekday(day.date))\(day.hasItems ? "，有安排" : "")")
    }

    private var smallAgenda: some View {
        let cells = agenda.month(containing:selectedDate)
        let index = cells.firstIndex(where: \.isSelected) ?? 0
        let start = index / 7 * 7
        return VStack(alignment:.leading,spacing:5) {
            HStack(alignment:.firstTextBaseline,spacing:5) {
                Text("\(number(.month,selectedDate))月").font(.system(size:12,weight:.bold)).foregroundStyle(colors.green)
                Spacer(minLength:0); todayButton()
            }
            HStack(alignment:.lastTextBaseline,spacing:6) {
                Text(String(number(.day,selectedDate))).font(.system(size:37,weight:.medium,design:.serif))
                    .monospacedDigit().lineLimit(1)
                Text(weekday(selectedDate)).font(.system(size:11,weight:.medium)).foregroundStyle(colors.muted)
            }
            HStack(spacing:0) {
                ForEach(Array(cells.dropFirst(start).prefix(7))) { day in dayCell(day,dense:true) }
            }
            Rectangle().fill(colors.rule).frame(height:0.7)
            itemList(selectedDate,limit:2,compact:true)
        }
    }

    private func fiveDayArrow(_ delta: Int) -> some View {
        let next = calendar.date(byAdding:.day,value:delta,to:selectedDate) ?? selectedDate
        return PlannerDayControl(dateKey:key(next)) {
            Image(systemName:delta < 0 ? "chevron.left" : "chevron.right")
                .font(.system(size:9,weight:.semibold)).foregroundStyle(colors.green)
                .frame(width:17,height:20).contentShape(Rectangle())
        }.accessibilityLabel(delta < 0 ? "查看前五天" : "查看后五天")
    }

    /// Confirmed time blocks stay visible before tasks and tentative requests.
    private func rankedItems(_ items: [AgendaItem]) -> [AgendaItem] {
        func rank(_ item: AgendaItem) -> Int {
            if item.isTentative { return 3 }
            if item.kind == .event { return 0 }
            return item.taskStatus == "completed" || item.taskStatus == "cancelled" ? 2 : 1
        }
        return items.sorted {
            (rank($0), $0.start ?? .distantFuture, $0.id) < (rank($1), $1.start ?? .distantFuture, $1.id)
        }
    }

    private func timeRange(_ item: AgendaItem, on day: Date) -> String {
        guard let start = item.start else { return item.dateLabel ?? item.statusLabel }
        guard item.kind == .event, let end = item.end else { return clock(start) }
        guard let interval = calendar.dateInterval(of:.day,for:day) else { return clock(start) + "–" + clock(end) }
        let first = start < interval.start ? "00:00" : clock(start)
        let last = end >= interval.end ? "24:00" : clock(end)
        return first + "–" + last
    }

    private func fullItemLabel(_ item: AgendaItem, on day: Date) -> String {
        let interval: String?
        if item.kind == .event, let start = item.start, let end = item.end {
            interval = "完整日程：" + key(start) + " " + clock(start) + "至" + key(end) + " " + clock(end)
        } else { interval = nil }
        return [monthDay(day), weekday(day), timeRange(item,on:day), interval, item.title,
         item.isTentative ? item.statusLabel : item.kind == .event ? "已排定日程" : (item.dateLabel ?? item.statusLabel),
         item.statusLabel, item.taskStatusLabel].compactMap { $0 }.joined(separator:"，")
    }

    private func overflowLabel(_ items: [AgendaItem]) -> String {
        let tentative = items.filter(\.isTentative).count
        let ordinary = items.count - tentative
        var labels: [String] = []
        if ordinary > 0 { labels.append("+\(ordinary)项") }
        if tentative > 0 {
            let onlyAvailable = items.filter(\.isTentative).allSatisfy { $0.statusLabel == "可约时间" }
            labels.append("+\(tentative)" + (onlyAvailable ? "可约" : "待确认"))
        }
        return labels.joined(separator:" · ")
    }

    private func tentativeTag(_ item: AgendaItem, compact: Bool) -> some View {
        Text(item.statusLabel == "可约时间" ? "可约" : "待确认")
            .font(.system(size:compact ? 7.5 : 8,weight:.medium)).foregroundStyle(colors.clay)
            .padding(.horizontal,3).padding(.vertical,1)
            .overlay(RoundedRectangle(cornerRadius:3).strokeBorder(colors.clay.opacity(0.8),style:StrokeStyle(lineWidth:0.7,dash:[2,1.5])))
            .fixedSize()
    }

    /// A tentative title may carry the explicitly stated availability window after ｜.
    /// This only separates display text; it never invents an end date or modifies the feed.
    private func tentativeDisplay(_ item: AgendaItem) -> (title: String, time: String)? {
        guard item.isTentative, let separator = item.title.range(of:"｜") else { return nil }
        var title = String(item.title[..<separator.lowerBound]).trimmingCharacters(in:.whitespacesAndNewlines)
        var time = String(item.title[separator.upperBound...])
        if let note = time.range(of:"（原") { time = String(time[..<note.lowerBound]) }
        time = time.trimmingCharacters(in:.whitespacesAndNewlines)
            .replacingOccurrences(of:"-",with:"–")
        if title.hasSuffix("可约") { title = String(title.dropLast(2)).trimmingCharacters(in:.whitespacesAndNewlines) }
        guard !title.isEmpty, !time.isEmpty else { return nil }
        return (title,time)
    }

    private func fiveDayItem(_ item: AgendaItem, on day: Date, compact: Bool, overflow: String = "") -> some View {
        let display = tentativeDisplay(item)
        return HStack(alignment:.firstTextBaseline,spacing:compact ? 4 : 6) {
            Text(display?.time ?? timeRange(item,on:day))
                .font(.system(size:compact ? 9 : 10,weight:.medium)).monospacedDigit()
                .foregroundStyle(item.isTentative || item.dateLabel == "逾期" ? colors.clay : colors.green)
                .frame(width:compact ? 70 : 85,alignment:.leading)
                .lineLimit(1).minimumScaleFactor(0.8)
            if item.isTentative { tentativeTag(item,compact:compact) }
            else if item.kind == .task {
                Text(badge(item) ?? item.statusLabel)
                    .font(.system(size:compact ? 8 : 9,weight:.medium))
                    .foregroundStyle(item.dateLabel == "截止" || item.dateLabel == "开始并截止" ? colors.clay : colors.muted)
                    .fixedSize()
            }
            Text(display?.title ?? item.title).font(.system(size:compact ? 10 : 12,weight:.medium))
                .lineLimit(1).foregroundStyle(item.isTentative ? colors.clay : colors.ink)
                .frame(maxWidth:.infinity,alignment:.leading).privacySensitive()
            if !overflow.isEmpty {
                Text(overflow).font(.system(size:8,weight:.medium))
                    .foregroundStyle(overflow.contains("待确认") || overflow.contains("可约") ? colors.clay : colors.muted)
                    .fixedSize()
            }
        }
        .accessibilityElement(children:.ignore)
        .accessibilityLabel(fullItemLabel(item,on:day) + (overflow.isEmpty ? "" : "，另有" + overflow))
    }

    private func fiveDayDate(_ date: Date) -> some View {
        PlannerDayControl(dateKey:key(date)) {
            Group {
                if large {
                    VStack(alignment:.leading,spacing:0) {
                        Text(String(number(.day,date))).font(.system(size:25,weight:.medium,design:.serif))
                            .monospacedDigit()
                        Text(isToday(date) ? "今 · " + weekday(date) : weekday(date)).font(.system(size:8.5,weight:.medium))
                    }
                } else {
                    HStack(alignment:.firstTextBaseline,spacing:4) {
                        Text(String(number(.day,date))).font(.system(size:15,weight:.semibold,design:.serif))
                            .monospacedDigit()
                        Text(isToday(date) ? "今" : String(weekday(date).suffix(1)))
                            .font(.system(size:9,weight:.medium))
                    }
                }
            }
            .foregroundStyle(isToday(date) ? colors.green : colors.ink)
            .frame(width:large ? 40 : 39,alignment:.leading)
            .contentShape(Rectangle())
        }.accessibilityLabel("\(monthDay(date))\(weekday(date))，从这天查看五天")
    }

    private func fiveDayGroup(_ group: AgendaGroup) -> some View {
        let all = rankedItems(group.items)
        // A compact row can fit two confirmed lessons; other days show one clear primary item.
        let confirmedCount = all.filter { $0.kind == .event && !$0.isTentative }.count
        let limit = large ? 2 : confirmedCount >= 2 ? 2 : 1
        let visible = Array(all.prefix(limit))
        let hidden = Array(all.dropFirst(visible.count))
        let overflow = overflowLabel(hidden)
        return HStack(alignment:.center,spacing:large ? 10 : 7) {
            fiveDayDate(group.date)
            Rectangle().fill(isToday(group.date) ? colors.green.opacity(0.65) : colors.rule)
                .frame(width:isToday(group.date) ? 2 : 0.7)
                .padding(.vertical,large ? 9 : 4)
            VStack(alignment:.leading,spacing:large ? 4 : 0) {
                if visible.isEmpty {
                    Text("暂无安排").font(.system(size:large ? 12 : 10))
                        .foregroundStyle(colors.muted).frame(maxWidth:.infinity,alignment:.leading)
                        .accessibilityLabel("\(monthDay(group.date))\(weekday(group.date))，暂无安排")
                } else {
                    ForEach(Array(visible.enumerated()),id:\.element.id) { index, item in
                        fiveDayItem(item,on:group.date,compact:!large,
                                    overflow:!large && index == visible.count-1 ? overflow : "")
                    }
                    if large && !overflow.isEmpty {
                        Text(overflow).font(.system(size:9,weight:.medium))
                            .foregroundStyle(hidden.contains(where: \.isTentative) ? colors.clay : colors.muted)
                            .accessibilityLabel(hidden.map { fullItemLabel($0,on:group.date) }.joined(separator:"；"))
                    }
                }
            }.frame(maxWidth:.infinity,alignment:.leading)
        }
        .accessibilityElement(children:.contain)
        .accessibilityLabel(monthDay(group.date) + weekday(group.date))
        .accessibilityValue(hidden.isEmpty ? "" : "其他事项：" + hidden.map { fullItemLabel($0,on:group.date) }.joined(separator:"；"))
    }

    private var wideAgenda: some View {
        let groups = agenda.consecutiveDays(from:selectedDate,count:5)
        let last = groups.last?.date ?? selectedDate
        let dateRange = "\(number(.month,selectedDate))/\(number(.day,selectedDate))–\(number(.month,last))/\(number(.day,last))"
        return GeometryReader { geometry in
            VStack(alignment:.leading,spacing:0) {
                HStack(spacing:5) {
                    Text("未来5天").font(.system(size:large ? 15 : 13,weight:.semibold))
                    Text(dateRange).font(.system(size:10,weight:.medium)).monospacedDigit().foregroundStyle(colors.muted)
                        .accessibilityLabel("\(monthDay(selectedDate))至\(monthDay(last))")
                    Spacer(minLength:0)
                    fiveDayArrow(-5); todayButton(); fiveDayArrow(5)
                }.frame(height:large ? 26 : 21,alignment:.top)
                ForEach(Array(groups.enumerated()),id:\.element.id) { index, group in
                    fiveDayGroup(group)
                        .frame(height:max(0,(geometry.size.height - (large ? 26 : 21))/5))
                        .overlay(alignment:.bottom) {
                            if index < 4 { Rectangle().fill(colors.rule.opacity(0.65)).frame(height:0.5) }
                        }
                }
            }
        }
    }

    private func duration(_ delta: TimeInterval) -> String {
        let minutes = max(0,Int(abs(delta)/60))
        if minutes < 1 { return "不足1分钟" }
        if minutes < 60 { return "\(minutes)分钟" }
        let hours = minutes / 60
        if hours < 24 { return "\(hours)小时" + (minutes % 60 >= 1 ? "\(minutes%60)分" : "") }
        return "\(hours/24)天" + (hours % 24 > 0 ? "\(hours%24)小时" : "")
    }

    private func progressLine(_ title: String, percent: Int, color: Color, interval: ClosedRange<Date>? = nil) -> some View {
        HStack(spacing:5) {
            Text(title).font(.system(size:small ? 9 : 10,weight:.medium)).foregroundStyle(colors.muted)
            if live, let interval {
                ProgressView(timerInterval:interval,countsDown:true) { EmptyView() } currentValueLabel: { EmptyView() }
                    .progressViewStyle(.linear).tint(color).frame(maxWidth:.infinity).controlSize(.small)
            } else {
                GeometryReader { geo in
                    ZStack(alignment:.leading) {
                        Capsule().fill(colors.rule)
                        Capsule().fill(color).frame(width:geo.size.width * CGFloat(percent)/100)
                    }
                }.frame(height:4)
            }
            Text("\(percent)%").font(.system(size:small ? 9 : 10,weight:.semibold)).monospacedDigit()
                .frame(width:26,alignment:.trailing)
        }.accessibilityElement(children:.ignore).accessibilityLabel("\(title)，百分之\(percent)")
    }

    @ViewBuilder private func gauges(_ task: PlannerTask, due: Date) -> some View {
        let start = PlannerFeed.date(task.startAt) ?? PlannerFeed.date(task.createdAt) ?? due
        let interval = due.timeIntervalSince(start)
        let remaining = due.timeIntervalSince(now)
        let fraction = interval > 0 ? max(0,min(1,remaining / interval)) : (remaining > 0 ? 1.0 : 0)
        VStack(alignment:.leading,spacing:4) {
            progressLine("时间剩余",percent:Int((fraction*100).rounded()),color:colors.clay,interval:start < due && due > now ? start...due : nil)
            progressLine("任务完成",percent:min(100,max(0,task.progress)),color:colors.green)
        }
    }

    private func countdown(to due: Date) -> some View {
        HStack(spacing:3) {
            Text(due <= now ? "已逾期" : "还剩")
            if live {
                if abs(due.timeIntervalSince(now)) < 24 * 3600 {
                    Text(due,style:.timer).monospacedDigit()
                } else {
                    Text(due,style:.relative)
                }
            } else {
                Text(duration(due.timeIntervalSince(now)))
            }
        }.font(.system(size:13,weight:.medium)).lineLimit(1).foregroundStyle(colors.clay)
    }

    @ViewBuilder private var deadlineBody: some View {
        let deadlines = agenda.deadlines
        VStack(alignment:.leading,spacing:large ? 13 : 6) {
            HStack(spacing:5) {
                Image(systemName:"hourglass").font(.system(size:10,weight:.semibold))
                Text("近期截止").font(.system(size:11,weight:.semibold))
            }.foregroundStyle(colors.clay)
            if let task = deadlines.first, let due = task.due {
                if small {
                    Text(task.title).font(.system(size:16,weight:.semibold)).lineLimit(1).privacySensitive()
                    Text(monthDay(due) + " " + clock(due)).font(.system(size:11)).monospacedDigit().foregroundStyle(colors.muted)
                    countdown(to:due)
                    Divider().overlay(colors.rule)
                } else {
                    HStack(alignment:.center,spacing:12) {
                        VStack(alignment:.leading,spacing:0) {
                            Text("\(number(.month,due))月").font(.system(size:12,weight:.medium)).foregroundStyle(colors.clay)
                            Text(String(number(.day,due))).font(.system(size:large ? 50 : 40,weight:.medium,design:.serif))
                            Text(weekday(due) + " " + clock(due)).font(.system(size:10)).monospacedDigit().foregroundStyle(colors.muted)
                        }.frame(minWidth:72,alignment:.leading)
                        Rectangle().fill(colors.rule).frame(width:0.75)
                        VStack(alignment:.leading,spacing:5) {
                            Text(task.title).font(.system(size:large ? 20 : 17,weight:.semibold)).lineLimit(2).privacySensitive()
                            countdown(to:due)
                        }.frame(maxWidth:.infinity,alignment:.leading)
                    }.fixedSize(horizontal:false,vertical:true)
                }
                gauges(task,due:due)
                if large && deadlines.count > 1 {
                    Rectangle().fill(colors.rule).frame(height:0.75)
                    ForEach(deadlines.dropFirst().prefix(3)) { item in
                        if let next = item.due {
                            HStack(alignment:.firstTextBaseline,spacing:9) {
                                Text(monthDay(next)).font(.system(size:11,weight:.medium)).foregroundStyle(colors.clay)
                                Text(item.title).font(.system(size:13,weight:.medium)).lineLimit(1).privacySensitive()
                                Spacer(minLength:1)
                                Text("\(item.progress)%").font(.system(size:10)).monospacedDigit().foregroundStyle(colors.muted)
                            }
                        }
                    }
                }
            } else {
                Spacer(minLength:0)
                Text("暂无待截止任务").font(.system(size:small ? 16 : 19,weight:.semibold))
                Spacer(minLength:0)
            }
        }
    }
}

struct AgendaWidgetNotice: View {
    let title: String
    let detail: String
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let colors = PaperPalette(dark:scheme == .dark)
        return VStack(alignment:.leading,spacing:7) {
            Image(systemName:"calendar").foregroundStyle(colors.green)
            Text(title).font(.headline).foregroundStyle(colors.ink)
            Text(detail).font(.caption).foregroundStyle(colors.muted)
        }.padding(14).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.leading).background(colors.paper)
    }
}
