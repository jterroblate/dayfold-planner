import SwiftUI
import WidgetKit

@main
struct PlannerApp: App {
    var body: some Scene { WindowGroup { HomeView() } }
}

private struct HomeView: View {
    @State private var address = Connection.saved()?.url.absoluteString ?? ""
    @State private var token = Connection.saved()?.pinSHA256 == nil ? (Connection.saved()?.token ?? "") : ""
    @State private var useLAN = Connection.saved().map { $0.pinSHA256 != nil } ?? true
    @State private var code = ""
    @State private var feed = PlannerFeed.empty
    @State private var message = ""
    @State private var loading = false
    @State private var settings = Connection.saved() == nil
    var body: some View {
        NavigationStack {
            List {
                if !message.isEmpty { Text(message).foregroundStyle(.secondary) }
                if settings {
                    Section("连接日程服务") {
                        Picker("连接方式", selection: $useLAN) {
                            Text("同一 Wi-Fi").tag(true)
                            Text("HTTPS 服务").tag(false)
                        }.pickerStyle(.segmented)
                        if useLAN {
                            SecureField("粘贴 Mac 配对码", text: $code)
                                .autocorrectionDisabled()
                            Text("在 Mac 日程助手菜单中开启 iPhone 连接并复制配对码。").font(.footnote)
                        } else {
                        TextField("HTTPS 服务地址", text: $address)
                            #if os(iOS)
                            .keyboardType(.URL).textInputAutocapitalization(.never)
                            #endif
                            .autocorrectionDisabled()
                        SecureField("小组件只读密钥", text: $token)
                        }
                        Button("验证并保存") { Task { await refresh(save: true) } }.disabled(loading)
                    }
                } else {
                    Section("今日日程") {
                        if feed.today(at: Date()).isEmpty { Text("今天暂无安排").foregroundStyle(.secondary) }
                        ForEach(feed.today(at: Date())) { event in
                            HStack { if let time = event.start { Text(time, style: .time).monospacedDigit() }; Text(event.title) }
                        }
                    }
                    Section("待办与截止") {
                        ForEach(feed.tasks.filter(\.active).sorted { ($0.due ?? .distantFuture) < ($1.due ?? .distantFuture) }) { task in
                            VStack(alignment: .leading) { Text(task.title); if let due = task.due { Text(due, style: .date).font(.caption) } }
                        }
                    }
                    if let saved = Connection.saved(), saved.pinSHA256 == nil { Link("打开网页编辑", destination: saved.url) }
                }
            }
            .environment(\.timeZone,feed.timeZone)
            .navigationTitle("个人日程")
            .toolbar { Button(settings ? "收起设置" : "连接设置") { settings.toggle() } }
            .task { if Connection.saved() != nil { await refresh(save: false) } }
            .refreshable { await refresh(save: false) }
        }
    }
    @MainActor private func refresh(save: Bool) async {
        guard !loading else { return }; loading = true; defer { loading = false }
        do {
            let connection: Connection
            if save {
                if useLAN {
                    if code.isEmpty, let saved = Connection.saved(), saved.pinSHA256 != nil { connection = saved }
                    else { connection = try Connection.paired(code: code) }
                } else { connection = try Connection.make(url:address,token:token) }
            } else {
                guard let saved = Connection.saved() else { throw ConnectionError.configuration }
                connection = saved
            }
            let fetched = try await connection.load()
            if save { try connection.save(); settings = false; code = "" }
            feed = fetched; message = ""; WidgetCenter.shared.reloadAllTimelines()
        } catch { message = error.localizedDescription }
    }
}
