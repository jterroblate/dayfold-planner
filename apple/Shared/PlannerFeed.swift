import Foundation
import Security
import CryptoKit

struct PlannerTask: Decodable, Identifiable {
    let id: String
    let title: String
    let status: String
    let dueAt: String?
    let startAt: String?
    let createdAt: String
    let progress: Int
    let tags: [String]

    init(id: String, title: String, status: String, dueAt: String?, startAt: String?,
         createdAt: String, progress: Int, tags: [String] = []) {
        self.id = id
        self.title = title
        self.status = status
        self.dueAt = dueAt
        self.startAt = startAt
        self.createdAt = createdAt
        self.progress = progress
        self.tags = tags
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, status, dueAt, startAt, createdAt, progress, tags
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: try fields.decode(String.self, forKey: .id),
                  title: try fields.decode(String.self, forKey: .title),
                  status: try fields.decode(String.self, forKey: .status),
                  dueAt: try fields.decodeIfPresent(String.self, forKey: .dueAt),
                  startAt: try fields.decodeIfPresent(String.self, forKey: .startAt),
                  createdAt: try fields.decode(String.self, forKey: .createdAt),
                  progress: try fields.decode(Int.self, forKey: .progress),
                  tags: try fields.decodeIfPresent([String].self, forKey: .tags) ?? [])
    }

    var due: Date? { PlannerFeed.date(dueAt) }
    var active: Bool { status != "completed" && status != "cancelled" }
    var isTentative: Bool { active && (tags.contains("待确认约课") || tags.contains("可约时间")) }
    var activityLabel: String { status == "in_progress" ? "进行中" : "待办" }
}

struct PlannerEvent: Decodable, Identifiable {
    let id: String
    let taskId: String?
    let title: String
    let startAt: String
    let endAt: String
    var start: Date? { PlannerFeed.date(startAt) }
}

struct WidgetDayChoice: Codable {
    let day: String
    let selectedAt: Double

    func resolved(at now: Date, timeZone: TimeZone) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        guard calendar.isDate(Date(timeIntervalSince1970: selectedAt), inSameDayAs: now) else { return now }
        let parser = DateFormatter()
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.calendar = calendar
        parser.timeZone = timeZone
        parser.dateFormat = "yyyy-MM-dd HH:mm"
        let midday = day + " 12:00"
        guard let parsed = parser.date(from: midday), parser.string(from: parsed) == midday else { return now }
        return parsed
    }
}

private struct WorkspaceSettings: Decodable {
    let timezone: String
    let widgetDay: WidgetDayChoice?
}

struct PlannerFeed {
    let tasks: [PlannerTask]
    let events: [PlannerEvent]
    var timeZone: TimeZone = .current
    var widgetDay: WidgetDayChoice? = nil
    func widgetSelectedDate(at now: Date) -> Date {
        widgetDay?.resolved(at: now, timeZone: timeZone) ?? now
    }
    static let empty = PlannerFeed(tasks: [], events: [])
    var upcoming: [PlannerTask] {
        tasks.filter { $0.active && $0.due != nil }.sorted { $0.due! < $1.due! }
    }
    private func day(at now: Date) -> DateInterval {
        var calendar = Calendar.current
        calendar.timeZone = timeZone
        return calendar.dateInterval(of: .day, for: now)!
    }
    func today(at now: Date) -> [PlannerEvent] {
        let day = day(at: now)
        return events.filter { ($0.start ?? .distantFuture) < day.end && (Self.date($0.endAt) ?? .distantPast) > day.start }
            .sorted { ($0.start ?? .distantFuture) < ($1.start ?? .distantFuture) }
    }
    func todayTasks(at now: Date) -> [PlannerTask] {
        let end = day(at: now).end
        let scheduled = Set(today(at: now).compactMap(\.taskId))
        return tasks.filter { task in
            guard task.active else { return false }
            if scheduled.contains(task.id) { return true }
            if let start = Self.date(task.startAt) { return start < end }
            return task.status == "in_progress" || (task.due ?? .distantFuture) < end
        }
    }
    func timelineChanges(after now: Date, before next: Date) -> [Date] {
        let times = today(at: now).flatMap { [$0.start, Self.date($0.endAt)].compactMap { $0 } }
            + [upcoming.first?.due, day(at: now).end].compactMap { $0 }
        return Set(times).filter { $0 > now && $0 < next }.sorted()
    }
    static func date(_ raw: String?) -> Date? {
        guard let raw else { return nil }
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let value = format.date(from: raw) { return value }
        format.formatOptions = [.withInternetDateTime]
        return format.date(from: raw)
    }
}

enum ConnectionError: LocalizedError {
    case configuration, pairing, denied, offline, storage
    var errorDescription: String? {
        switch self {
        case .configuration: return "请在日程助手中设置 HTTPS 服务地址和小组件只读密钥。"
        case .pairing: return "配对码无效。请从 Mac 日程助手复制完整配对码。"
        case .denied: return "密钥无效，请更新小组件只读密钥。"
        case .offline: return "暂时无法读取日程，请检查服务和网络。"
        case .storage: return "无法保存连接信息，请检查两个 target 的共享钥匙串签名配置。"
        }
    }
}

struct Connection: Codable {
    let url: URL
    let token: String
    let pinSHA256: String?

    // The address, certificate pin, and dedicated read token arrive together via the Mac.
    static func paired(code: String) throws -> Self {
        let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let info = URLComponents(string: trimmed), info.scheme == "dayfold-pair",
              info.user == nil, info.password == nil, info.query == nil, info.path.isEmpty,
              let host = info.host, info.port == 4174, let fragment = info.fragment else {
            throw ConnectionError.pairing
        }
        let pieces = fragment.split(separator: ".", omittingEmptySubsequences: false)
        let octets = host.split(separator: ".", omittingEmptySubsequences: false).compactMap { item -> Int? in
            guard let n = Int(item), (0...255).contains(n), String(n) == item else { return nil }
            return n
        }
        guard host.split(separator: ".", omittingEmptySubsequences: false).count == 4, octets.count == 4,
              octets[0] == 10 || (octets[0] == 172 && (16...31).contains(octets[1])) || (octets[0] == 192 && octets[1] == 168),
              pieces.count == 2, String(pieces[0]).range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              String(pieces[1]).range(of: "^[a-zA-Z0-9_-]{43}$", options: .regularExpression) != nil,
              let address = URL(string: "https://"+host+":4174") else { throw ConnectionError.pairing }
        return Self(url: address, token: String(pieces[1]), pinSHA256: String(pieces[0]))
    }

    static func make(url raw: String, token rawToken: String) throws -> Self {
        let token = rawToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "https", url.host != nil, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, !token.isEmpty else { throw ConnectionError.configuration }
        return Self(url: url, token: token, pinSHA256: nil)
    }
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "planner.widget.connection",
         kSecAttrAccount as String: "personal",
         kSecAttrAccessGroup as String: Bundle.main.object(forInfoDictionaryKey: "PlannerKeychainGroup") as? String ?? ""]
    }
    static func saved() -> Self? {
        var query = Self.query
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }
    func save() throws {
        let attributes: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(self),
                                         kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let query = Self.query
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            guard SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil) == errSecSuccess else { throw ConnectionError.storage }
        } else if status != errSecSuccess { throw ConnectionError.storage }
    }
    func load() async throws -> PlannerFeed {
        let delegate = FeedTransport(host: url.host ?? "", pin: pinSHA256)
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        async let tasks: [PlannerTask] = get("tasks", session: session)
        async let events: [PlannerEvent] = get("events", session: session)
        async let settings: WorkspaceSettings = get("settings", session: session)
        let workspace = try await settings
        return try await PlannerFeed(tasks: tasks, events: events, timeZone: TimeZone(identifier: workspace.timezone) ?? .current, widgetDay: workspace.widgetDay)
    }
    private func get<T: Decodable>(_ path: String, session: URLSession) async throws -> T {
        var request = URLRequest(url: url.appendingPathComponent("api/v1/" + path))
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 10
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 401 || status == 403 { throw ConnectionError.denied }
        guard status == 200 else { throw ConnectionError.offline }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

private final class FeedTransport: NSObject, URLSessionDelegate, URLSessionTaskDelegate, @unchecked Sendable {
    private let host: String
    private let pin: String?
    init(host: String, pin: String?) { self.host = host; self.pin = pin }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard let pin else { completionHandler(.performDefaultHandling, nil); return }
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, space.host == host,
              let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else { completionHandler(.cancelAuthenticationChallenge, nil); return }
        let fingerprint = SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map { String(format: "%02x", $0) }.joined()
        // Anchor only this exact leaf for this session, with Apple's SSL hostname, date, and key checks.
        guard fingerprint == pin, SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, host as CFString)) == errSecSuccess,
              SecTrustEvaluateWithError(trust,nil) else { completionHandler(.cancelAuthenticationChallenge, nil); return }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
