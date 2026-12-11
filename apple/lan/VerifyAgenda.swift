import Foundation

@main struct VerifyAgenda {
    static func main() throws {
        let zone = TimeZone(identifier: "America/New_York")!
        func date(_ raw: String) -> Date { PlannerFeed.date(raw)! }
        let now = date("2026-03-08T12:00:00-04:00")
        func task(_ id: String, _ state: String = "todo", start: String? = nil, due: String? = nil) -> PlannerTask {
            PlannerTask(id: id, title: id, status: state, dueAt: due, startAt: start,
                        createdAt: "2025-01-01T00:00:00Z", progress: 30)
        }
        func event(_ id: String, _ start: String, _ end: String, _ task: String? = nil) -> PlannerEvent {
            PlannerEvent(id: id, taskId: task, title: id, startAt: start, endAt: end)
        }
        let tasks = [
            task("审稿", "in_progress", start: "2026-03-08T09:00:00-04:00", due: "2026-03-10T12:00:00-04:00"),
            task("同日开始截止", start: "2026-03-08T07:00:00-04:00", due: "2026-03-08T18:00:00-04:00"),
            task("已结束任务", "completed", due: "2026-03-08T11:00:00-04:00"),
            task("历史", "cancelled", start: "2020-06-01T07:00:00Z"),
            task("逾期", due: "2026-02-28T23:00:00-05:00"),
            task("未指定日期进行中", "in_progress"), task("收件箱"),
            task("有期限进行中", "in_progress", due: "2026-05-04T15:00:00Z"),
            task("已开始未完成", start: "2025-05-04T15:00:00Z"),
            task("未来才开始", "in_progress", start: "2035-05-04T15:00:00Z"),
            task("远期计划", start: "2032-05-17T08:30:00-04:00")
        ]
        let events = [
            event("跨午夜", "2026-03-07T23:00:00-05:00", "2026-03-08T03:30:00-04:00"),
            event("正好午夜结束", "2026-03-07T22:00:00-05:00", "2026-03-08T00:00:00-05:00"),
            event("审稿时段", "2026-03-08T11:30:00-04:00", "2026-03-08T12:30:00-04:00", "审稿"),
            event("夜班", "2026-03-08T23:00:00-04:00", "2026-03-09T23:59:00-04:00"),
            event("本月最后一天", "2026-03-31T23:00:00-04:00", "2026-04-01T00:30:00-04:00")
        ]
        let feed = PlannerFeed(tasks: tasks, events: events, timeZone: zone)
        let agenda = PlannerAgenda(feed: feed, now: now)
        let grid = agenda.month(containing: now)
        precondition(grid.count == 42 && agenda.calendar.component(.weekday, from: grid.first!.date) == 2)
        precondition(grid.first!.date == date("2026-02-23T00:00:00-05:00"))
        precondition(grid.last!.date == date("2026-04-05T00:00:00-04:00"))
        precondition(grid.filter(\.inMonth).count == 31 && grid.filter(\.isToday).count == 1)
        precondition(grid.filter(\.isSelected).map(\.number) == [8])
        precondition(grid.filter { $0.inMonth && $0.hasItems }.map(\.number) == [7, 8, 9, 10, 31])
        precondition(grid.contains { !$0.inMonth && $0.number == 1 && $0.hasItems })
        let yesterday = agenda.items(on: date("2026-03-07T17:00:00-05:00"))
        precondition(yesterday.map(\.id) == ["event/正好午夜结束", "event/跨午夜"])
        let today = agenda.items(on: now)
        precondition(today.prefix(5).map(\.id) == ["event/跨午夜", "event/审稿时段", "event/夜班", "task/已结束任务", "task/同日开始截止"])
        let carried = today.suffix(from: 5)
        precondition(carried.allSatisfy { $0.start == nil })
        precondition(Dictionary(uniqueKeysWithValues: carried.map { ($0.id, $0.dateLabel!) }) ==
                     ["task/逾期":"逾期", "task/未指定日期进行中":"进行中", "task/有期限进行中":"进行中", "task/已开始未完成":"已开始"])
        precondition(today[0].isEnded && today[0].statusLabel == "已结束")
        precondition(today[1].statusLabel == "进行中" && today[1].taskStatusLabel == "进行中")
        precondition(today[2].statusLabel == "待开始" && today[3].statusLabel == "已完成")
        precondition(today[4].dateLabel == "开始并截止")
        precondition(!today.contains { $0.id == "task/审稿" })
        let atFinish = PlannerAgenda(feed: feed, now: date("2026-03-08T12:30:00-04:00"))
        precondition(atFinish.items(on: now)[1].isEnded)
        let groups = agenda.groups(from: now, limit: 5)
        precondition(groups.map(\.date) == [
            date("2026-03-08T00:00:00-05:00"), date("2026-03-09T00:00:00-04:00"),
            date("2026-03-10T00:00:00-04:00"), date("2026-03-31T00:00:00-04:00"),
            date("2026-04-01T00:00:00-04:00")])
        precondition(groups[1].items.map(\.id) == ["event/夜班"])
        precondition(groups[2].items.map(\.dateLabel) == ["截止"])
        precondition(agenda.groups(from: date("2026-05-05T00:00:00-04:00"), limit: 2).map { $0.items[0].id } == ["task/远期计划", "task/未来才开始"])
        precondition(agenda.deadlines.map(\.id) == ["逾期", "同日开始截止", "审稿", "有期限进行中"])
        let five = agenda.consecutiveDays(from: now, count: 5)
        precondition(five.map(\.date) == [
            date("2026-03-08T00:00:00-05:00"), date("2026-03-09T00:00:00-04:00"),
            date("2026-03-10T00:00:00-04:00"), date("2026-03-11T00:00:00-04:00"),
            date("2026-03-12T00:00:00-04:00")])
        precondition(five[3].items.isEmpty && five[4].items.isEmpty)
        precondition(five.dropFirst().allSatisfy { !$0.items.contains { $0.id == "task/逾期" } })
        precondition(five[0].items.contains { $0.id == "event/夜班" })
        precondition(five[1].items.map(\.id) == ["event/夜班"])

        let fourWeeks = agenda.month(containing: date("2027-02-08T12:00:00-05:00"))
        precondition(fourWeeks.count == 28 && fourWeeks.allSatisfy(\.inMonth))
        precondition(fourWeeks.filter(\.isSelected).map(\.number) == [8] && !fourWeeks.contains(where: \.isToday))

        // A midnight daylight-saving jump makes the civil day begin at 01:00 in this zone.
        let saoPaulo = TimeZone(identifier: "America/Sao_Paulo")!
        let shortened = date("2018-11-04T12:00:00-02:00")
        let midnightFeed = PlannerFeed(tasks: [], events: [
            event("午夜跳时", "2018-11-04T23:30:00-02:00", "2018-11-05T00:15:00-02:00")
        ], timeZone: saoPaulo)
        let november = PlannerAgenda(feed: midnightFeed, now: shortened)
        precondition(november.groups(from: shortened, limit: 5).map(\.date) ==
                     [date("2018-11-04T01:00:00-02:00"), date("2018-11-05T00:00:00-02:00")])
        precondition(november.month(containing: shortened).filter(\.hasItems).map(\.number) == [4, 5])
        let midnightDays = november.consecutiveDays(from: shortened, count: 5)
        precondition(midnightDays.count == 5 && midnightDays[1].date == date("2018-11-05T00:00:00-02:00"))
        precondition(midnightDays.last!.date == date("2018-11-08T00:00:00-02:00"))

        let fall = date("2026-11-01T01:45:00-05:00")
        let repeated = event("秋季重叠钟点", "2026-11-01T01:30:00-04:00", "2026-11-01T01:30:00-05:00")
        let autumn = PlannerAgenda(feed: PlannerFeed(tasks: [], events: [repeated], timeZone: zone), now: fall)
        precondition(autumn.items(on: fall).first?.isEnded == true)
        precondition(autumn.calendar.dateInterval(of: .day, for: fall)?.duration == 25 * 3_600)
        let fallDays = autumn.consecutiveDays(from: fall, count: 7)
        precondition(fallDays.count == 7 && fallDays[1].date == date("2026-11-02T00:00:00-05:00"))
        precondition(fallDays[1].date.timeIntervalSince(fallDays[0].date) == 25 * 3_600)

        let empty = PlannerAgenda(feed: PlannerFeed(tasks: [], events: [], timeZone: zone), now: now)
        precondition(empty.groups(from: now, limit: 5).isEmpty && empty.items(on: now).isEmpty && empty.deadlines.isEmpty)
        precondition(!empty.month(containing: now).contains(where: \.hasItems))
        let emptyDays = empty.consecutiveDays(from: now, count: 5)
        precondition(emptyDays.count == 5 && emptyDays.allSatisfy { $0.items.isEmpty })
        precondition(empty.consecutiveDays(from: now, count: 0).isEmpty)
        let sample = PlannerAgenda.sampleReference(timeZone: zone)
        let preview = PlannerAgenda(feed: PlannerAgenda.example(reference: sample, timeZone: zone), now: sample)
        precondition(preview.calendar.component(.weekday, from: sample) == 4)
        precondition(preview.items(on: sample).map(\.title) == ["项目周会", "审阅课程讲义", "整理访谈反馈"])
        precondition(preview.groups(from: sample, limit: 3).count == 3 && preview.deadlines.count == 3)
        try verifyTentativeRows()
        print("通过月历周一首列、邻月和日期标记、分组日期归属、去重与状态、午夜和两种 DST 边界、截止列表、真实空库和独立图库示例。")
        print("通过连续五/七日保留空日、跨年与 DST、旧数据兼容、待确认标签和时长边界、已关联日程去重及今日逾期延续。")
    }

    static func verifyTentativeRows() throws {
        let oldJSON = #"{"id":"legacy","title":"旧任务","status":"todo","createdAt":"2026-12-01T00:00:00Z","progress":0}"#
        let decoder = JSONDecoder()
        let legacy = try decoder.decode(PlannerTask.self, from: Data(oldJSON.utf8))
        precondition(legacy.tags.isEmpty && !legacy.isTentative)
        let nullTags = oldJSON.dropLast() + #", "tags": null}"#
        let nullDecoded = try decoder.decode(PlannerTask.self, from: Data(nullTags.utf8))
        precondition(nullDecoded.tags.isEmpty)
        let tagged = oldJSON.dropLast() + #", "tags": ["待确认约课", "可约时间"]}"#
        let pending = try decoder.decode(PlannerTask.self, from: Data(tagged.utf8))
        precondition(pending.tags.count == 2 && pending.isTentative)

        func date(_ raw: String) -> Date { PlannerFeed.date(raw)! }
        func task(_ id: String, _ title: String, _ state: String = "todo", start: String? = nil,
                  due: String? = nil, tags: [String] = []) -> PlannerTask {
            PlannerTask(id: id, title: title, status: state, dueAt: due, startAt: start,
                        createdAt: "2026-12-01T00:00:00Z", progress: 0, tags: tags)
        }
        let shanghai = TimeZone(identifier: "Asia/Shanghai")!
        let now = date("2026-12-07T11:00:00+08:00")
        let tasks = [
            task("pending", "示例同学可约17:00以后（原16:00之后）", start: "2026-12-09T17:00:00+08:00", tags: ["待确认约课", "可约时间"]),
            task("range", "示例同学可约12:00–14:00", start: "2026-12-10T12:00:00+08:00", tags: ["可约时间"]),
            task("linked", "已定课程", start: "2026-12-09T15:00:00+08:00", tags: ["待确认约课"]),
            task("plan", "修改讲义", start: "2026-12-09T09:00:00+08:00", due: "2026-12-11T18:00:00+08:00"),
            task("late", "之前的未完成任务", due: "2026-12-03T10:00:00+08:00"),
            task("cancelled", "取消的约课", "cancelled", start: "2026-12-11T09:00:00+08:00", tags: ["待确认约课"])
        ]
        let booked = PlannerEvent(id: "booked", taskId: "linked", title: "已确定课程",
                                  startAt: "2026-12-09T15:00:00+08:00", endAt: "2026-12-09T17:00:00+08:00")
        let agenda = PlannerAgenda(feed: PlannerFeed(tasks: tasks, events: [booked], timeZone: shanghai), now: now)
        let days = agenda.consecutiveDays(from: now, count: 5)
        precondition(days.count == 5 && days[1].items.isEmpty)
        precondition(days[0].items.map(\.id) == ["task/late"])
        precondition(days.dropFirst().allSatisfy { !$0.items.contains { $0.id == "task/late" } })
        let ninth = days[2].items
        precondition(ninth.map(\.id) == ["event/booked", "task/plan", "task/pending"])
        precondition(!ninth[0].isTentative && ninth[0].taskStatus == "todo")
        precondition(ninth[2].isTentative && ninth[2].statusLabel == "待确认" && ninth[2].end == nil)
        precondition(ninth[2].title == tasks[0].title)
        precondition(days[3].items.first?.statusLabel == "可约时间" && days[3].items.first?.end == nil)
        precondition(!days[3].items.contains { $0.id == "task/plan" })
        precondition(days[4].items.first(where: { $0.id == "task/plan" })?.dateLabel == "截止")
        precondition(days[4].items.first(where: { $0.id == "task/cancelled" })?.isTentative == false)
        precondition(days[4].items.first(where: { $0.id == "task/cancelled" })?.statusLabel == "已取消")
        let yearEnd = agenda.consecutiveDays(from: date("2026-12-29T21:00:00+08:00"), count: 7)
        precondition(yearEnd.count == 7 && yearEnd.last!.date == date("2027-01-04T00:00:00+08:00"))
    }
}
