import Foundation

enum ConvexError: LocalizedError, Equatable {
    case notConfigured, badURL, shape, requestFailed, functionFailed(String), server(String), duplicatePage(String, URL)
    var errorDescription: String? { message }
    var message: String {
        switch self {
        case .notConfigured: return UIText.t("설정에서 서버 연결을 저장하세요.", "Save a server connection in Settings.")
        case .badURL: return UIText.t("서버 주소를 확인하세요.", "Check the server address.")
        case .shape: return UIText.t("서버 응답을 읽지 못했어요. 다시 시도해 주세요.", "Could not read the server response. Please try again.")
        // Settings tests the server URL and service key by counting newsletters.
        case .requestFailed, .functionFailed("jobs:count"):
            return UIText.t("다시 시도해 주세요. 계속 실패하면 설정에서 서버 주소와 서비스 키를 확인하세요.",
                            "Try again. If the request still fails, check the server URL and service key in Settings.")
        case .functionFailed("connectors:connectNotionToken"):
            return UIText.t("Notion 통합 토큰을 확인하고 다시 시도해 주세요.", "Check your Notion integration token and try again.")
        case .functionFailed("connectors:setNotionConfig"), .functionFailed("connectors:setNotionExclusion"):
            return UIText.t("설정에서 Notion을 연결한 후 다시 시도해 주세요.", "Connect Notion in Settings, then try again.")
        case .functionFailed("github:mergePR"):
            return UIText.t("GitHub에서 PR을 열어 충돌이 있는지, 필요한 리뷰를 받았는지 확인하세요.",
                            "Open the pull request on GitHub and check for conflicts or required reviews.")
        case .functionFailed:
            return UIText.t("요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.", "Could not complete the request. Please try again in a moment.")
        case .server(let message), .duplicatePage(let message, _): return message
        }
    }
}

func suggestionNotice(_ error: Error, fallback: String) -> AttributedString {
    guard let failure = error as? ConvexError, case let .duplicatePage(message, url) = failure else {
        return AttributedString(fallback)
    }
    var link = AttributedString(UIText.t("Notion에서 열기", "Open in Notion"))
    link.link = url
    return AttributedString(message + " ") + link
}

struct ConvexHTTP {
    static let urlKey = "convexUrl"
    static let serviceKeyKey = "serviceKey"

    private static func plist(_ key: String) -> String {
        let v = Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
        if v.hasPrefix("$(") { return "" }
        return v
    }

    private static func setting(_ defaultsKey: String, _ plistKey: String) -> String {
        let saved = UserDefaults.standard.string(forKey: defaultsKey) ?? ""
        if !saved.isEmpty { return saved }
        return plist(plistKey)
    }

    static var cloudURL: String { setting(urlKey, "OPENWORKS_CONVEX_URL") }
    static var serviceKey: String { setting(serviceKeyKey, "OPENWORKS_SERVICE_KEY") }
    static var configured: Bool { !cloudURL.isEmpty && !serviceKey.isEmpty }

    static func setURL(_ v: String) { UserDefaults.standard.set(v, forKey: urlKey) }
    static func setServiceKey(_ v: String) { UserDefaults.standard.set(v, forKey: serviceKeyKey) }

    private static func call(_ kind: String, _ path: String, args: [String: Any]) async throws -> Any {
        if DemoMode.isEnabled { return try await DemoMode.response(kind: kind, path: path, args: args) }
        guard configured else { throw ConvexError.notConfigured }
        guard let base = URL(string: cloudURL), let scheme = base.scheme,
              ["https", "http"].contains(scheme), base.host != nil,
              base.user == nil, base.password == nil else { throw ConvexError.badURL }
        let url = base.appendingPathComponent("api").appendingPathComponent(kind)
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 25
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var keyed = args
        keyed["serviceKey"] = serviceKey
        request.httpBody = try JSONSerialization.data(withJSONObject: ["path": path, "args": keyed, "format": "json"])
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw ConvexError.requestFailed }
        return try responseValue(data, statusCode: response.statusCode, path: path)
    }

    static func responseValue(_ data: Data, statusCode: Int, path: String) throws -> Any {
        // Convex uses HTTP 560 when the function ran and threw. Its diagnostic can include a stack trace.
        guard (200..<300).contains(statusCode) || statusCode == 560 else { throw ConvexError.requestFailed }
        let result = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if statusCode == 560 || result?["status"] as? String == "error" {
            if let details = result?["errorData"] as? [String: Any], details["code"] as? String == "duplicatePage",
               let message = details["message"] as? String, let address = details["url"] as? String,
               let url = URL(string: address), url.scheme == "https", url.host != nil {
                throw ConvexError.duplicatePage(message, url)
            }
            throw ConvexError.functionFailed(path)
        }
        guard let result, result["status"] as? String == "success" else { throw ConvexError.shape }
        return result["value"] ?? NSNull()
    }

    static func query(_ path: String, args: [String: Any] = [:]) async throws -> Any {
        try await call("query", path, args: args)
    }
    @discardableResult
    static func mutation(_ path: String, args: [String: Any] = [:]) async throws -> Any {
        try await call("mutation", path, args: args)
    }
    @discardableResult
    static func action(_ path: String, args: [String: Any] = [:]) async throws -> Any {
        try await call("action", path, args: args)
    }

    static func listJobs(type: String, archived: Bool, skip: Int, limit: Int) async throws -> [[String: Any]] {
        let args: [String: Any] = ["type": type, "archived": archived, "skip": skip, "limit": limit, "includeAwaiting": true]
        let value = try await query("jobs:listOffset", args: args)
        guard let value = value as? [[String: Any]] else { throw ConvexError.shape }
        return value
    }

    static func search(type: String, archived: Bool, query text: String) async throws -> [[String: Any]] {
        let value = try await query("jobs:searchWithContent", args: [
            "type": type, "archived": archived, "query": text, "limit": 60, "includeAwaiting": true,
        ])
        guard let value = value as? [[String: Any]] else { throw ConvexError.shape }
        return value
    }

    static func topics(kind: String, archived: Bool) async throws -> [ReadingTopic] {
        let value = try await query("topics:list", args: ["kind": kind, "archived": archived])
        guard let rows = value as? [[String: Any]] else { throw ConvexError.shape }
        return try rows.compactMap { row in
            guard let id = row["_id"] as? String, let label = row["label"] as? String,
                  let count = row[archived ? "archivedCount" : "count"] as? Int else { throw ConvexError.shape }
            return count > 0 ? ReadingTopic(id: id, label: label, count: count) : nil
        }
    }

    static func topicMembers(topicId: String, archived: Bool, matching text: String = "") async throws -> [[String: Any]] {
        var args: [String: Any] = ["topicId": topicId, "archived": archived]
        if !text.isEmpty { args["query"] = text }
        let value = try await query("topics:members", args: args)
        guard let rows = value as? [[String: Any]] else { throw ConvexError.shape }
        return rows
    }

    static func job(id: String) async throws -> [String: Any]? {
        let value = try await query("jobs:getById", args: ["jobId": id, "includeAwaiting": true])
        if value is NSNull { return nil }
        guard let value = value as? [String: Any] else { throw ConvexError.shape }
        return value
    }

    static func summaries(jobId: String) async throws -> [[String: Any]] {
        let value = try await query("summaries:listByJob", args: ["jobId": jobId])
        guard let value = value as? [[String: Any]] else { throw ConvexError.shape }
        return value
    }

    static func archive(jobId: String, afterReview: Bool) async throws -> Bool {
        let result = try await mutation("jobs:archive", args: ["jobId": jobId, "afterReview": afterReview])
        return result as? Bool ?? true
    }

    static func unarchive(jobId: String) async throws {
        try await mutation("jobs:unarchive", args: ["jobId": jobId])
    }

    static func setType(jobId: String, type: String) async throws {
        try await mutation("jobs:updateType", args: ["jobId": jobId, "type": type])
    }

    @discardableResult
    static func createJob(url: String, content: String, type: String) async throws -> String? {
        var args: [String: Any] = ["url": url, "type": type]
        if !content.isEmpty { args["content"] = content }
        let value = try await mutation("jobs:create", args: args)
        return value as? String
    }

    static func imageUrls(jobId: String) async throws -> [String] {
        let value = try await query("jobs:imageUrls", args: ["jobId": jobId])
        guard let value = value as? [String] else { throw ConvexError.shape }
        return value
    }

    @discardableResult
    static func placeInsight(id: String) async throws -> URL? {
        let value = try await call("action", "notion:placeInsight", args: ["insightId": id])
        return ((value as? [String: Any])?["url"] as? String).flatMap(URL.init(string:))
    }

    static func dismissInsight(id: String) async throws {
        try await mutation("insights:setStatus", args: ["id": id, "status": "dismissed"])
    }

    static func suggestions(jobId: String) async throws -> [[String: Any]] {
        let value = try await query("suggestions:listByJob", args: ["jobId": jobId])
        guard let value = value as? [[String: Any]] else { throw ConvexError.shape }
        return value
    }

    @discardableResult
    static func approveSuggestion(id: String) async throws -> URL? {
        let value = try await call("action", "notion:approveAndExecute", args: ["suggestionId": id])
        return ((value as? [String: Any])?["url"] as? String).flatMap(URL.init(string:))
    }

    static func approveAllSuggestions(jobId: String) async throws {
        _ = try await call("action", "notion:approveAllAndExecute", args: ["jobId": jobId])
    }

    static func rejectSuggestion(id: String) async throws {
        try await mutation("suggestions:updateStatus", args: ["suggestionId": id, "status": "rejected"])
    }

    static func rejectAllSuggestions(jobId: String) async throws {
        try await mutation("suggestions:rejectAll", args: ["jobId": jobId])
    }

    // The feed, a page at a time: a page after the first is asked for by the cursor the one before it ended on.
    static func feed(today: String, island: String?, limit: Int, mix: Bool = false,
                     cursor: String? = nil) async throws -> [String: Any] {
        var args: [String: Any] = ["today": today, "limit": limit]
        if let island { args["island"] = island }
        if mix { args["mix"] = true }
        if let cursor { args["cursor"] = cursor }
        guard let value = try await query("feed:list", args: args) as? [String: Any] else { throw ConvexError.shape }
        return value
    }

    static func approveVideo(id: String) async throws {
        _ = try await mutation("videos:approve", args: ["id": id])
    }

    static func removeVideo(id: String) async throws {
        _ = try await mutation("videos:remove", args: ["id": id])
    }

    static func newsletterStats(archived: Bool) async throws -> [String: Any] {
        let value = try await query("jobs:newsletterStats", args: ["archived": archived])
        guard let value = value as? [String: Any] else { throw ConvexError.shape }
        return value
    }

    static func scoreStats(archived: Bool) async throws -> [String: Any] {
        let value = try await query("summaries:scoreStats", args: ["archived": archived])
        guard let value = value as? [String: Any] else { throw ConvexError.shape }
        return value
    }
}
