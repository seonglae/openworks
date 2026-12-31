import Foundation

enum UIText {
    static let storageKey = "uiLanguage"

    static var lang: String {
        UserDefaults.standard.string(forKey: storageKey) ?? phoneLanguage(Locale.preferredLanguages.first)
    }

    static func phoneLanguage(_ preferred: String?) -> String {
        preferred?.split(separator: "-").first == "ko" ? "ko" : "en"
    }

    static func t(_ ko: String, _ en: String) -> String { lang == "en" ? en : ko }

    static func isCancellation(_ error: Error) -> Bool {
        if Task.isCancelled || error is CancellationError || (error as? CocoaError)?.code == .userCancelled { return true }
        let code = (error as? URLError)?.code
        return code == .cancelled || code == .userCancelledAuthentication
    }

    // Push can fail before the workspace language arrives. Keep the reason so Settings can translate it later.
    enum Failure: Equatable {
        case request(ConvexError), connection, other

        init?(_ error: Error) {
            guard !UIText.isCancellation(error) else { return nil }
            if let request = error as? ConvexError { self = .request(request) }
            else if error is URLError { self = .connection }
            else { self = .other }
        }

        var message: String {
            switch self {
            case .request(let error): return error.message
            case .connection: return UIText.t("인터넷 연결을 확인하고 다시 시도해 주세요.", "Check your internet connection and try again.")
            case .other: return UIText.t("문제가 생겼어요. 다시 시도해 주세요.", "Something went wrong. Please try again.")
            }
        }
    }

    static func failure(_ error: Error) -> String? { Failure(error)?.message }

    typealias Resource = LocalizedStringResource
    static var locale: Locale { Locale(identifier: lang) }

    static func dateTime(_ ms: Double) -> String {
        Date(timeIntervalSince1970: ms / 1000).formatted(
            Date.FormatStyle(date: .abbreviated, time: .shortened).locale(locale)
        )
    }

    static func relativeTime(_ ms: Double, now: Date = Date()) -> String {
        let minutes = Int((now.timeIntervalSince1970 * 1000 - ms) / 60_000)
        if minutes < 1 { return t("방금", "just now") }
        if minutes < 60 { return t("\(minutes)분 전", "\(minutes)m ago") }
        let hours = minutes / 60
        if hours < 24 { return t("\(hours)시간 전", "\(hours)h ago") }
        let days = hours / 24
        if days < 7 { return t("\(days)일 전", "\(days)d ago") }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.setLocalizedDateFormatFromTemplate("MMMd")
        return formatter.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    static func settings(_ key: String, values: [String: String] = [:]) -> String {
        let template = AppearanceEditorSpec.shared.text[key]?[lang] ?? key
        let pattern = try! NSRegularExpression(pattern: #"\{(\w+)\}"#)
        var result = template
        for match in pattern.matches(in: template, range: NSRange(template.startIndex..., in: template)).reversed() {
            guard let nameRange = Range(match.range(at: 1), in: template),
                  let range = Range(match.range, in: result), let value = values[String(template[nameRange])] else { continue }
            result.replaceSubrange(range, with: value)
        }
        return result
    }

    static func tab(_ key: String) -> String {
        let names: [String: (String, String)] = [
            "feed": ("피드", "Feed"), "newsletter": ("뉴스레터", "Newsletters"), "paper": ("논문", "Papers"), "article": ("아티클", "Articles"),
            "pr": ("PR", "PRs"), "plan": ("계획", "Plans"), "research": ("연구", "Research"), "diet": ("식단", "Diet"),
            "vocab": ("단어", "Vocab"), "insights": ("인사이트", "Insights"), 
            "usage": ("사용량", "Usage"), "search": ("검색", "Search"), "settings": ("설정", "Settings"),
            "uploads": ("업로드", "Uploads"),
            "dashboard": ("대시보드", "Dashboard"), "authors": ("저자", "Authors"), "mailbox": ("메일함", "Mailbox"), "drawings": ("그림", "Drawings"),
        ]
        return names[key].map { t($0.0, $0.1) } ?? key
    }

    @MainActor private static var pendingLanguageSaves = 0

    @MainActor
    static func loadSettings() async throws -> [String: Any] {
        // Changing the language rebuilds the tabs before the server has saved the choice.
        let previous = pendingLanguageSaves == 0 ? lang : nil
        guard let settings = try await ConvexHTTP.query("settings:get") as? [String: Any] else { throw ConvexError.shape }
        try Task.checkCancellation()
        if previous == lang, let language = settings["uiLanguage"] as? String {
            UserDefaults.standard.set(language, forKey: storageKey)
        }
        return settings
    }

    static func hiddenTabs(in settings: [String: Any]) -> Set<String> {
        Set(settings["iphoneHiddenTabs"] as? [String] ?? [])
    }

    @MainActor
    static func shellState() async -> (hidden: Set<String>, onboarding: Bool)? {
        guard let s = try? await loadSettings() else { return nil }
        let open = (s["onboarding"] as? [String: Any])?["doneAt"] == nil
        return (hiddenTabs(in: s), open)
    }

    @MainActor
    static func push(_ lang: String) {
        pendingLanguageSaves += 1
        UserDefaults.standard.set(lang, forKey: storageKey)
        Task {
            defer { pendingLanguageSaves -= 1 }
            _ = try? await ConvexHTTP.mutation("settings:setUiLanguage", args: ["uiLanguage": lang])
        }
    }
}
