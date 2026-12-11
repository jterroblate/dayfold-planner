import Foundation

@main
struct VerifyWidgetFeed {
    static func main() async throws {
        let env = ProcessInfo.processInfo.environment
        let token = env["PHONE_TEST_TOKEN"]!, pin = env["PHONE_TEST_PIN"]!
        let url = URL(string: env["PHONE_TEST_URL"]!)!
        let code = "dayfold-pair://203.0.113.21:4174#" + pin + "." + token
        let paired = try Connection.paired(code: code)
        precondition(paired.pinSHA256 == pin)
        let feed = try await Connection(url: url, token: token, pinSHA256: pin).load()
        precondition(feed.timeZone.identifier == "Asia/Shanghai")
        do {
            _ = try await Connection(url: url, token: token, pinSHA256: String(repeating: "0", count: 64)).load()
            fatalError("证书指纹不匹配仍然成功")
        } catch {}

        // On this date 15:00 UTC is 23:00 in Shanghai, and 16:00 UTC starts a new day.
        let now = PlannerFeed.date("2030-01-09T15:00:00Z")!
        let midnight = PlannerFeed.date("2030-01-09T16:00:00Z")!
        let chosen = WidgetDayChoice(day: "2030-01-11", selectedAt: now.timeIntervalSince1970)
        precondition(chosen.resolved(at: now, timeZone: feed.timeZone) == PlannerFeed.date("2030-01-11T04:00:00Z"))
        precondition(chosen.resolved(at: midnight, timeZone: feed.timeZone) == midnight)
        let invalid = WidgetDayChoice(day: "2030-02-30", selectedAt: now.timeIntervalSince1970)
        precondition(invalid.resolved(at: now, timeZone: feed.timeZone) == now)
        let today = feed.todayTasks(at: now)
        precondition(today.map(\.id) == ["进行中的课题", "今日截止", "逾期", "关联跨日", "今日启用"], "今日任务范围不正确")
        precondition(today.first?.activityLabel == "进行中" && today[1].activityLabel == "待办")
        precondition(feed.todayTasks(at: midnight).contains { $0.id == "明天启动" }, "未切换到新的一天")

        func nextEvent(at time: Date) -> PlannerEvent? {
            feed.today(at: time).first { (PlannerFeed.date($0.endAt) ?? .distantPast) > time }
        }
        precondition(nextEvent(at: now)?.id == "ongoing")
        let finish = PlannerFeed.date("2030-01-09T15:05:00Z")!
        let begin = PlannerFeed.date("2030-01-09T15:10:00Z")!
        precondition(nextEvent(at: finish)?.id == "night")
        precondition(nextEvent(at: midnight)?.id == "night")
        precondition(feed.timelineChanges(after: now, before: midnight.addingTimeInterval(60)) == [finish, begin, midnight])

        let closest = feed.upcoming.first!
        precondition(closest.id == "逾期" && closest.progress == 40 && closest.due! < now)
        precondition(PlannerFeed.date(closest.startAt ?? closest.createdAt)! < closest.due!)
        print("通过固定证书读取三个只读端点，并拒绝不同指纹")
        print("原生小组件的今日任务、任务状态、下一项日程、跨午夜时间线、截止顺序和进度数据均通过")
    }
}
