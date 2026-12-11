import Foundation

struct AgendaDay: Identifiable {
    let date: Date
    let number: Int
    let inMonth: Bool
    let isSelected: Bool
    let isToday: Bool
    let hasItems: Bool
    var id: Date { date }
}

struct AgendaGroup: Identifiable {
    let date: Date
    let items: [AgendaItem]
    var id: Date { date }
}

struct AgendaItem: Identifiable {
    enum Kind { case event, task }

    let id: String
    let title: String
    let kind: Kind
    let start: Date?
    let end: Date?
    let isEnded: Bool
    let statusLabel: String
    let taskStatus: String?
    let dateLabel: String?
    let isTentative: Bool

    var taskStatusLabel: String? { taskStatus.map(Self.label(for:)) }

    static func label(for status: String) -> String {
        switch status {
        case "completed": return "已完成"
        case "cancelled": return "已取消"
        case "in_progress": return "进行中"
        default: return "待办"
        }
    }
}

/// Calendar and agenda for a single feed snapshot, in the workspace time zone.
struct PlannerAgenda {
    let calendar: Calendar
    let now: Date
    let deadlines: [PlannerTask]

    private struct TimedEvent {
        let event: PlannerEvent
        let start: Date
        let end: Date
    }

    private let events: [TimedEvent]
    private let statusByID: [String: String]
    private let tasksByDay: [Date: [AgendaItem]]
    private let taskDays: [Date]

    init(feed: PlannerFeed, now: Date) {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = feed.timeZone
        cal.firstWeekday = 2
        self.calendar = cal
        self.now = now

        let whole = ISO8601DateFormatter()
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        func parse(_ text: String?) -> Date? {
            guard let text else { return nil }
            return fractional.date(from: text) ?? whole.date(from: text)
        }

        events = feed.events.compactMap { event in
            guard let start = parse(event.startAt), let end = parse(event.endAt), start < end else { return nil }
            return TimedEvent(event: event, start: start, end: end)
        }.sorted { ($0.start, $0.event.id) < ($1.start, $1.event.id) }

        let today = cal.startOfDay(for: now)
        var statuses: [String: String] = [:]
        var byDay: [Date: [AgendaItem]] = [:]
        var dated: [(PlannerTask, Date)] = []
        for task in feed.tasks {
            statuses[task.id] = task.status
            let start = parse(task.startAt)
            let due = parse(task.dueAt)
            let firstDay = start.map(cal.startOfDay(for:))
            let lastDay = due.map(cal.startOfDay(for:))

            func insert(day: Date, at: Date?, label: String) {
                let state = task.isTentative
                    ? (task.tags.contains("待确认约课") ? "待确认" : "可约时间")
                    : AgendaItem.label(for: task.status)
                let row = AgendaItem(id: "task/" + task.id, title: task.title, kind: .task, start: at, end: nil,
                                     isEnded: false, statusLabel: state,
                                     taskStatus: task.status, dateLabel: label, isTentative: task.isTentative)
                byDay[day, default: []].append(row)
            }
            if let firstDay, firstDay != lastDay { insert(day: firstDay, at: start, label: "计划开始") }
            if let lastDay { insert(day: lastDay, at: due, label: firstDay == lastDay ? "开始并截止" : "截止") }
            // Carry active work into today, without inventing a clock time or repeating it on future days.
            if task.active, firstDay != today, lastDay != today, (firstDay ?? .distantPast) < today {
                if let lastDay, lastDay < today {
                    insert(day: today, at: nil, label: "逾期")
                } else if task.status == "in_progress" {
                    insert(day: today, at: nil, label: "进行中")
                } else if firstDay != nil {
                    insert(day: today, at: nil, label: "已开始")
                }
            }
            if task.active, let due { dated.append((task, due)) }
        }

        statusByID = statuses
        tasksByDay = byDay.mapValues { rows in
            rows.sorted { ($0.start ?? .distantFuture, $0.title, $0.id) < ($1.start ?? .distantFuture, $1.title, $1.id) }
        }
        taskDays = byDay.keys.sorted()
        deadlines = dated.sorted { ($0.1, $0.0.id) < ($1.1, $1.0.id) }.map { $0.0 }
    }

    func month(containing selected: Date) -> [AgendaDay] {
        guard let month = calendar.dateInterval(of: .month, for: selected) else { return [] }
        let sundayBasedWeekday = calendar.component(.weekday, from: month.start)
        let offset = (sundayBasedWeekday + 5) % 7
        let count = calendar.range(of: .day, in: .month, for: selected)!.count
        let cells = ((offset + count + 6) / 7) * 7
        let first = calendar.date(byAdding: .day, value: -offset, to: month.start)!
        let today = calendar.startOfDay(for: now)
        let chosen = calendar.startOfDay(for: selected)
        return (0..<cells).map { index in
            let day = calendar.startOfDay(for: calendar.date(byAdding: .day, value: index, to: first)!)
            let next = calendar.dateInterval(of: .day, for: day)!.end
            let occupied = tasksByDay[day] != nil || events.contains { $0.start < next && $0.end > day }
            return AgendaDay(date: day, number: calendar.component(.day, from: day),
                             inMonth: day >= month.start && day < month.end, isSelected: day == chosen,
                             isToday: day == today, hasItems: occupied)
        }
    }

    func items(on date: Date) -> [AgendaItem] {
        guard let day = calendar.dateInterval(of: .day, for: date) else { return [] }
        var linked: Set<String> = []
        var rows: [AgendaItem] = []
        for timed in events {
            if timed.start >= day.end { break }
            guard timed.end > day.start else { continue }
            let event = timed.event
            if let id = event.taskId { linked.insert("task/" + id) }
            let state = timed.end <= now ? "已结束" : (timed.start <= now ? "进行中" : "待开始")
            rows.append(AgendaItem(id: "event/" + event.id, title: event.title, kind: .event, start: timed.start,
                                   end: timed.end, isEnded: timed.end <= now, statusLabel: state,
                                   taskStatus: event.taskId.flatMap { statusByID[$0] }, dateLabel: nil, isTentative: false))
        }
        rows += (tasksByDay[day.start] ?? []).filter { !linked.contains($0.id) }
        return rows
    }

    /// Consecutive civil dates, including empty dates and local days shorter or longer than 24 hours.
    func consecutiveDays(from selected: Date, count: Int) -> [AgendaGroup] {
        guard count > 0 else { return [] }
        var day = calendar.startOfDay(for: selected)
        var result: [AgendaGroup] = []
        for _ in 0..<count {
            result.append(AgendaGroup(date: day, items: items(on: day)))
            guard let next = calendar.dateInterval(of: .day, for: day)?.end, next > day else { break }
            day = next
        }
        return result
    }

    /// Includes the selected date when occupied. Jump to sparse future records without scanning empty years.
    func groups(from selected: Date, limit: Int) -> [AgendaGroup] {
        guard limit > 0 else { return [] }
        var cursor = calendar.startOfDay(for: selected)
        var result: [AgendaGroup] = []
        while result.count < limit {
            let nextTaskDay = taskDays.first { $0 >= cursor }
            let nextEvent = events.first { $0.end > cursor }
            let eventDay = nextEvent.map { max(cursor, calendar.startOfDay(for: $0.start)) }
            guard let day = [nextTaskDay, eventDay].compactMap({ $0 }).min() else { break }
            result.append(AgendaGroup(date: day, items: items(on: day)))
            guard let next = calendar.dateInterval(of: .day, for: day)?.end, next > day else { break }
            cursor = next
        }
        return result
    }

    static func sampleReference(timeZone: TimeZone) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.date(from: DateComponents(year: 2026, month: 11, day: 18, hour: 10, minute: 45))!
    }

    /// Gallery and explicitly labeled examples only. Connected empty feeds stay empty.
    static func example(reference: Date, timeZone: TimeZone) -> PlannerFeed {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let first = cal.startOfDay(for: reference)
        let format = ISO8601DateFormatter()
        func instant(_ offset: Int, _ hour: Int, _ minute: Int = 0) -> String {
            let date = cal.date(byAdding: .day, value: offset, to: first)!
            return format.string(from: cal.date(bySettingHour: hour, minute: minute, second: 0, of: date)!)
        }
        func task(_ id: String, _ title: String, _ status: String, start: Int?, due: Int?, progress: Int) -> PlannerTask {
            PlannerTask(id: id, title: title, status: status, dueAt: due.map { instant($0, 18) },
                        startAt: start.map { instant($0, 9) }, createdAt: instant(-8, 9), progress: progress)
        }
        func event(_ id: String, _ title: String, _ day: Int, _ hour: Int, _ minute: Int,
                   _ endHour: Int, _ endMinute: Int = 0, taskID: String? = nil) -> PlannerEvent {
            PlannerEvent(id: id, taskId: taskID, title: title, startAt: instant(day, hour, minute),
                         endAt: instant(day, endHour, endMinute))
        }
        let tasks = [
            task("feedback", "整理访谈反馈", "in_progress", start: -2, due: 0, progress: 70),
            task("review", "审阅课程讲义", "in_progress", start: 0, due: 2, progress: 45),
            task("proposal", "提交项目提案", "todo", start: 1, due: 5, progress: 0),
        ]
        let events = [
            event("brief", "项目周会", 0, 9, 30, 10, 0),
            event("edit", "审阅课程讲义", 0, 11, 0, 12, taskID: "review"),
            event("interview", "用户访谈", 1, 14, 0, 15),
            event("workshop", "课程教研会", 2, 10, 0, 11, 30),
            event("retro", "上周复盘", -5, 16, 0, 17),
            event("planning", "下周计划", 6, 9, 30, 10, 30),
        ]
        return PlannerFeed(tasks: tasks, events: events, timeZone: timeZone)
    }
}
