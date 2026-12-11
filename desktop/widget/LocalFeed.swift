import CryptoKit
import Foundation
import Security

enum LocalFeedError: Error { case pairing(String), unavailable }

private extension Data {
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

// The widget owns this random bearer. The host only receives its fingerprint.
// Create with O_EXCL semantics, so parallel snapshot requests share one identity.
actor LocalFeed {
    static let shared = LocalFeed()
    private let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("DayfoldWidget", isDirectory: true)

    private func token() throws -> String {
        let fm = FileManager.default
        try fm.createDirectory(at: folder, withIntermediateDirectories: true,
                               attributes: [.posixPermissions: 0o700])
        let url = folder.appendingPathComponent("identity")
        func existing() throws -> String {
            let bytes = try Data(contentsOf: url)
            guard bytes.count == 32 else { throw LocalFeedError.unavailable }
            return "df-widget-" + bytes.hex
        }
        if fm.fileExists(atPath: url.path) { return try existing() }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw LocalFeedError.unavailable
        }
        let scratch = folder.appendingPathComponent(UUID().uuidString)
        guard fm.createFile(atPath: scratch.path, contents: Data(bytes),
                            attributes: [.posixPermissions: 0o600]) else { throw LocalFeedError.unavailable }
        defer { try? fm.removeItem(at: scratch) }
        do { try fm.linkItem(at: scratch, to: url) }
        catch { if !fm.fileExists(atPath: url.path) { throw error } }
        return try existing()
    }

    func load() async throws -> PlannerFeed {
        let credential = try token()
        let conn = Connection(url: URL(string: "http://127.0.0.1:4173")!, token: credential, pinSHA256: nil)
        do { return try await conn.load() }
        catch ConnectionError.denied {
            let hash = Data(SHA256.hash(data: Data(credential.utf8))).hex
            throw LocalFeedError.pairing(hash)
        }
    }
}
