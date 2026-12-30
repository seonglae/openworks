import Foundation

struct Ingest {
    enum Failure: Error {
        case notConfigured, rejected(Int), missingReceipt
    }

    let site: URL
    let secret: String

    static let defaults: UserDefaults? = {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "OPENWORKS_APP_GROUP") as? String,
              group.hasPrefix("group."), FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil
        else { return nil }
        return UserDefaults(suiteName: group)
    }()

    init?(site: String, secret: String) {
        let token = secret.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty, !token.contains(where: \.isNewline),
              let base = URL(string: site.trimmingCharacters(in: .whitespacesAndNewlines)),
              base.scheme?.lowercased() == "https", let host = base.host, !host.isEmpty,
              !host.hasSuffix(".convex.cloud"), base.user == nil, base.password == nil,
              base.query == nil, base.fragment == nil else { return nil }
        self.site = base
        self.secret = token
    }

    static func suggestedSite(for cloud: String) -> String {
        guard var parts = URLComponents(string: cloud), let host = parts.host,
              host.hasSuffix(".convex.cloud"), host != "your-deployment.convex.cloud" else { return "" }
        parts.host = String(host.dropLast("cloud".count)) + "site"
        return parts.string ?? ""
    }

    static func usesEnglish(in store: UserDefaults?, preferred: String? = Locale.preferredLanguages.first) -> Bool {
        let language = store?.string(forKey: "uiLanguage") ?? preferred
        return language?.split(separator: "-").first != "ko"
    }

    static func load(from store: UserDefaults?) -> Ingest? {
        guard let settings = store?.dictionary(forKey: "shareConnection"),
              let site = settings["site"] as? String, let secret = settings["secret"] as? String else { return nil }
        return Ingest(site: site, secret: secret)
    }

    // Keep the destination and token together even if the sheet opens during a save.
    static func save(_ connection: Ingest?, in store: UserDefaults) {
        store.set(connection.map { ["site": $0.site.absoluteString, "secret": $0.secret] }, forKey: "shareConnection")
    }

    func request(for input: ShareInput) async throws -> URLRequest {
        let kind = input.kind.rawValue
        var request = URLRequest(url: site.appendingPathComponent(input.isImage ? "screenshot" : "share"))
        request.httpMethod = "POST"
        request.timeoutInterval = 60
        request.setValue("Bearer \(secret)", forHTTPHeaderField: "Authorization")
        if input.isImage {
            let (data, mime) = try await input.imageData()
            request.setValue(input.id.uuidString, forHTTPHeaderField: "X-Screenshot-Id")
            request.setValue(kind, forHTTPHeaderField: "X-Openworks-Kind")
            request.setValue(mime, forHTTPHeaderField: "Content-Type")
            request.httpBody = data
        } else {
            request.setValue(input.id.uuidString, forHTTPHeaderField: "X-Share-Id")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(["url": input.url, "content": input.content, "type": kind])
        }
        return request
    }

    func send(_ input: ShareInput) async throws {
        let request = try await request(for: input)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw Failure.missingReceipt }
        try Self.check(data, status: http.statusCode)
    }

    static func check(_ data: Data, status: Int) throws {
        guard (200..<300).contains(status) else { throw Failure.rejected(status) }
        guard let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (result["jobId"] as? String)?.isEmpty == false ||
              (result["insightId"] as? String)?.isEmpty == false ||
              (result["added"] as? Int ?? 0) > 0 else { throw Failure.missingReceipt }
    }
}
