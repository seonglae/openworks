import AuthenticationServices
import SwiftUI

struct ConnectorType: Identifiable {
    let key: String
    let label: String
    let directions: [String]
    let auth: [String]
    let connectOnly: Bool
    let blurb: (ko: String, en: String)
    var id: String { key }

    init?(_ json: [String: Any]) {
        guard let key = json["key"] as? String, let label = json["label"] as? String else { return nil }
        self.key = key
        self.label = label
        directions = json["directions"] as? [String] ?? []
        auth = json["auth"] as? [String] ?? []
        connectOnly = json["connectOnly"] as? Bool ?? false
        let blurb = json["blurb"] as? [String: String] ?? [:]
        self.blurb = (blurb["ko"] ?? "", blurb["en"] ?? "")
    }
}

@MainActor
final class ConnectionsModel: ObservableObject {
    @Published var types: [ConnectorType] = []
    @Published var rows: [[String: Any]] = []
    @Published private var settings: [String: Any] = [:]
    @Published var checks: [String: [String: Any]] = [:]
    @Published var loaded = false
    @Published var error: String?

    @discardableResult
    func load() async -> [String: Any]? {
        types = ConnectorCatalog.types
        defer { loaded = true }
        do {
            async let rows = ConvexHTTP.query("connectors:list")
            async let settings = ConvexHTTP.query("settings:get")
            async let gh = ConvexHTTP.query("setup:latestByKind", args: ["kind": "verify_gh"])
            async let gws = ConvexHTTP.query("setup:latestByKind", args: ["kind": "verify_gws"])
            async let oauth = ConvexHTTP.query("setup:latestByKind", args: ["kind": "oauth_gh"])
            guard let loadedRows = try await rows as? [[String: Any]],
                  let loadedSettings = try await settings as? [String: Any], !loadedSettings.isEmpty else { throw ConvexError.shape }
            self.rows = loadedRows
            self.settings = loadedSettings
            let githubChecks = try await [gh, oauth].compactMap { $0 as? [String: Any] }
            checks["gh"] = githubChecks.max { ($0["createdAt"] as? Double ?? 0) < ($1["createdAt"] as? Double ?? 0) }
            checks["gws"] = try await gws as? [String: Any]
            try Task.checkCancellation()
            error = nil
            return loadedSettings
        } catch {
            self.error = UIText.failure(error)
            return nil
        }
    }

    func of(_ key: String) -> [[String: Any]] { rows.filter { ($0["type"] as? String) == key } }

    var newsletterSenders: [String] {
        (settings["newsletterIntake"] as? [[String: Any]] ?? []).compactMap { $0["sender"] as? String }
    }

    func setNewsletterSender(_ sender: String, enabled: Bool) async throws {
        try await ConvexHTTP.mutation("settings:setNewsletterSender", args: ["sender": sender, "enabled": enabled])
        await load()
    }

    func state(_ type: ConnectorType) -> (label: String, color: Color) {
        let on = Theme.success, off = Theme.secondary
        if type.auth.contains("none") { return (UIText.t("항상 켜짐", "Always on"), on) }
        if type.key == "iphone" { return (UIText.t("이 기기 연결됨", "This phone"), on) }
        if type.key == "gmail" || type.key == "github" {
            let cli = settings[type.key == "gmail" ? "google" : "github"] as? [String: Any]
            return (cli?["loggedIn"] as? Bool) == true ? (UIText.t("연결됨", "Connected"), on) : (UIText.t("연결 안 됨", "Not connected"), off)
        }
        let statuses = of(type.key).compactMap { $0["status"] as? String }
        if statuses.contains("connected") {
            return (UIText.t("연결됨", "Connected"), on)
        }
        if statuses.contains("checking") { return (UIText.t("확인 중", "Checking"), Theme.link) }
        if statuses.contains("error") { return (UIText.t("확인 실패", "Check failed"), Theme.failure) }
        return (UIText.t("연결 안 됨", "Not connected"), off)
    }
}

struct ConnectorBadge: View {
    @Environment(\.appearanceTokens) private var theme
    let type: String

    private var mark: (asset: String, tint: Color?)? {
        switch type {
        case "notion": ("connector-notion", nil)
        case "obsidian": ("connector-obsidian", Color(hex: "#7C3AED"))
        case "gmail": ("connector-gmail", Color(hex: "#EA4335"))
        case "github": ("connector-github", nil)
        case "iphone": ("connector-apple", nil)
        default: nil
        }
    }

    var body: some View {
        Group {
            if let mark {
                Image(mark.asset).resizable().scaledToFit().frame(width: theme.value("iconSymbolSize") * theme.scale, height: theme.value("iconSymbolSize") * theme.scale)
                    .foregroundStyle(mark.tint ?? Theme.ink)
            } else {
                ListIcon(systemName: "link").foregroundStyle(Theme.ink)
            }
        }
        .frame(width: theme.value("iconBox") * theme.scale, height: theme.value("iconBox") * theme.scale)
        .alignmentGuide(.firstTextBaseline) { $0.height / 2 + theme.iconBaselineOffset }
        .background(Theme.paper, in: RoundedRectangle(cornerRadius: theme.value("radiusControl"), style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: theme.value("radiusControl"), style: .continuous).stroke(Color.primary.opacity(0.1)))
    }
}

struct ConnectionsView: View {
    @Environment(\.appearanceTokens) private var theme
    @StateObject private var model = ConnectionsModel()

    private struct Row: Identifiable {
        let direction: String
        let type: ConnectorType
        var id: String { "\(direction).\(type.key)" }
    }

    var body: some View {
        List {
                LiquidRefreshHeader()
            if let error = model.error { LoadFailure(message: error) { Task { await model.load() } }.glassRow().glassRowLayout() }
            ForEach([("input", "Input · 들어오는 것", "Input"), ("output", "Output · 나가는 것", "Output")], id: \.0) { direction, ko, en in
                ScrollingSection {
                    ForEach(model.types.filter { $0.directions.contains(direction) }.map { Row(direction: direction, type: $0) }) { row in
                        ConnectorCard(type: row.type, model: model, accessibilityScope: row.direction).loadingPlaceholder(!model.loaded).glassRowLayout()
                    }
                } header: {
                    Text(UIText.t(ko, en)).themeText(.meta, design: .monospaced).foregroundStyle(Theme.secondary).textCase(nil)
                }
            }
        }
        .liquidList()
        .accessibilityIdentifier("connections.scroll")
        .navigationTitle(UIText.t("연결", "Connections"))
        .inlineNavigationTitle()
        .liquidRefreshable { await model.load() }
        .task { await model.load() }
    }
}

struct ConnectorCard: View {
    @Environment(\.appearanceTokens) private var theme
    let type: ConnectorType
    @ObservedObject var model: ConnectionsModel
    var startOpen = false
    var accessibilityScope: String? = nil
    @State private var open: Bool?

    private var accessibilityKey: String {
        accessibilityScope.map { "\($0).\(type.key)" } ?? type.key
    }

    var body: some View {
        let state = model.state(type)
        VStack(alignment: .leading, spacing: theme.space(2.5)) {
            Button { open = !(open ?? startOpen) } label: {
                VStack(alignment: .leading, spacing: theme.value("rowTextGap")) {
                    HStack(alignment: .firstTextBaseline, spacing: theme.value("rowGap")) {
                        ConnectorBadge(type: type.key)
                        Text(type.label).themeText(.title)
                        Spacer(minLength: theme.space(2))
                        Text(state.label)
                            .themeText(.badge, design: .monospaced)
                            .lineLimit(1)
                            .padding(.horizontal, theme.value("badgePaddingX")).padding(.vertical, theme.value("badgePaddingY"))
                            .background(state.color.opacity(0.14), in: RoundedRectangle(cornerRadius: theme.value("radiusPill")))
                            .foregroundStyle(state.color)
                    }
                    Text(UIText.t(type.blurb.ko, type.blurb.en)).themeText(.meta).foregroundStyle(Theme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if type.connectOnly {
                        Text(UIText.t("읽기/쓰기는 준비 중이에요.", "Read and write support is coming."))
                            .themeText(.meta).foregroundStyle(Theme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("connection.\(accessibilityKey)")
            .accessibilityValue((open ?? startOpen) ? UIText.t("펼침", "Expanded") : UIText.t("접힘", "Collapsed"))
            if open ?? startOpen {
                VStack(alignment: .leading, spacing: theme.space(2)) {
                    // The card is one list row, so a plain button in it would answer a tap anywhere.
                    detail
                        .buttonStyle(.borderless)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, theme.space(0.5))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("connection.details.\(accessibilityKey)")
            }
        }
        .glassRow()
    }

    @ViewBuilder
    private var detail: some View {
        switch type.key {
        case "notion": NotionConnect(model: model, state: model.state(type))
        case "obsidian": ObsidianConnect(model: model)
        case "gmail":
            CliConnect(cli: "gws", model: model)
            if accessibilityScope != "output" {
                Text(UIText.t("뉴스레터 발신자", "Newsletter sender")).themeText(.meta, design: .monospaced)
                Field(placeholder: "editor@example.org", action: UIText.t("발신자 추가", "Add sender")) { sender in
                    try await model.setNewsletterSender(sender, enabled: true)
                }
                Text(UIText.t("추가한 발신자의 새 메일 중 읽지 않은 뉴스레터만 자동으로 목록에 추가하고 읽음으로 표시해요.",
                              "An agent checks new unread mail from each address you add. Only newsletter editions join the queue and get marked as read."))
                    .themeText(.meta).foregroundStyle(Theme.secondary)
                ForEach(model.newsletterSenders, id: \.self) { sender in
                    HStack {
                        Text(sender).themeText(.meta, design: .monospaced)
                        Spacer()
                        Button(UIText.t("삭제", "Remove"), role: .destructive) {
                            Task {
                                do { try await model.setNewsletterSender(sender, enabled: false) }
                                catch { model.error = UIText.failure(error) }
                            }
                        }.buttonStyle(.plain)
                    }
                }
            }
        case "github": CliConnect(cli: "gh", model: model)
        case "iphone":
            Text(UIText.t("이 iPhone의 서비스 키로 연결합니다.",
                          "This iPhone connects using its service key."))
                .themeText(.meta).foregroundStyle(Theme.secondary)
        case "links":
            Text(UIText.t("읽기 목록의 + 버튼으로 링크나 글을 추가하세요. 별도 연결이 필요 없어요.",
                          "Use + in a reading list to add a link or text. No connection is needed."))
                .themeText(.meta).foregroundStyle(Theme.secondary)
        default:
            Text(UIText.t("웹 앱의 설정 → 연결에서 연결을 관리하세요.",
                          "Manage this connection in the web app under Settings → Connections."))
                .themeText(.meta).foregroundStyle(Theme.secondary)
        }
    }
}

private struct Field: View {
    @Environment(\.appearanceTokens) private var theme
    let placeholder: String
    let action: String
    var secret = false
    let submit: (String) async throws -> Void
    @State private var value = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: theme.space(1)) {
            HStack(spacing: theme.space(2)) {
                Group {
                    if secret { SecureField(placeholder, text: $value) } else { TextField(placeholder, text: $value) }
                }
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .themeText(.meta, design: .monospaced)
                .padding(.horizontal, theme.space(2.5)).padding(.vertical, theme.space(1.75))
                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: theme.value("radiusControl")))
                Button {
                    busy = true
                    error = nil
                    Task {
                        do {
                            try await submit(value.trimmingCharacters(in: .whitespaces))
                            value = ""
                        } catch {
                            self.error = UIText.failure(error)
                        }
                        busy = false
                    }
                } label: {
                    if busy { ProgressView() } else { Text(action).themeText(.meta) }
                }
                .buttonStyle(ThemeActionStyle())
                .disabled(busy || value.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            if let error { LoadFailure(message: error) }
        }
    }
}

private struct NotionConnect: View {
    @Environment(\.appearanceTokens) private var theme
    @Environment(\.webAuthenticationSession) private var webAuth
    @ObservedObject var model: ConnectionsModel
    @State private var signingIn = false
    @State private var signInNote: String?
    @State private var connectingAnotherWay = false
    let state: (label: String, color: Color)
    private var row: [String: Any]? {
        let rows = model.of("notion")
        return rows.first { $0["status"] as? String == "connected" } ?? rows.first
    }

    var body: some View {
        VStack(alignment: .leading, spacing: theme.space(2.5)) {
            let connected = row?["status"] as? String == "connected"
            Label("Notion · \(state.label)",
                  systemImage: connected ? "checkmark.circle" : "link")
                .themeText(.meta)
                .foregroundStyle(state.color)
            Text(UIText.t("쓸 페이지에 Notion 연결 권한을 주고 루트 페이지를 정하세요. 웹 앱에서 바꾼 설정은 새로고침하면 보여요.",
                          "Give Notion access to the pages you want to use, then set a root page. Refresh to see changes made in the web app."))
                .themeText(.meta).foregroundStyle(Theme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let row {
                HStack {
                    if connected { ListIcon(systemName: "checkmark").foregroundStyle(Theme.success) }
                    Text((row["name"] as? String) ?? "Notion").themeText(.meta)
                    Text(authLabel(row["auth"] as? String)).themeText(.meta, design: .monospaced).foregroundStyle(Theme.secondary)
                    Spacer()
                    if let id = row["_id"] as? String {
                        Button(UIText.t("연결 해제", "Disconnect"), role: .destructive) {
                            Task {
                                do {
                                    _ = try await ConvexHTTP.mutation("connectors:remove", args: ["id": id])
                                    await model.load()
                                } catch { model.error = UIText.failure(error) }
                            }
                        }
                        .themeText(.meta)
                        .accessibilityIdentifier("notion.disconnect")
                    }
                }
            }
            if let row, connected {
                let root = (row["config"] as? [String: Any])?["rootPageId"] as? String
                Text(UIText.t("루트 페이지 ID", "Root page ID") + (root.map { " · \($0)" } ?? "")).themeText(.meta, design: .monospaced).foregroundStyle(Theme.secondary)
                Field(placeholder: UIText.t("페이지 ID", "Page ID"), action: UIText.t("저장", "Save")) { value in
                    _ = try await ConvexHTTP.mutation("connectors:setNotionConfig", args: ["rootPageId": value])
                    await model.load()
                }
                NotionSuggestions(model: model, config: row["config"] as? [String: Any] ?? [:])
                if (row["auth"] as? String) == "env" {
                    Button { connectingAnotherWay.toggle() } label: {
                        HStack {
                            Text(UIText.t("다른 방법으로 연결", "Connect another way")).themeText(.meta)
                            Spacer()
                            ListIcon(systemName: connectingAnotherWay ? "chevron.down" : "chevron.right")
                        }.contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("notion.another")
                    if connectingAnotherWay { connect }
                }
            } else {
                connect
            }
        }
    }

    private var connect: some View {
        VStack(alignment: .leading, spacing: theme.space(2)) {
            Button(UIText.t("Notion으로 로그인", "Sign in with Notion")) { Task { await signIn() } }
                .buttonStyle(ThemeActionStyle(prominent: true))
                .disabled(signingIn)
                .accessibilityIdentifier("notion.signIn")
            if let signInNote {
                Text(signInNote).themeText(.meta).foregroundStyle(Theme.failure).fixedSize(horizontal: false, vertical: true)
            }
            Text(UIText.t("또는 통합 토큰", "Or an integration token")).themeText(.meta).foregroundStyle(Theme.secondary)
            Field(placeholder: "ntn_…", action: UIText.t("연결", "Connect"), secret: true) { token in
                _ = try await ConvexHTTP.action("connectors:connectNotionToken", args: ["token": token])
                await model.load()
            }
            Text(UIText.t("Notion Developer portal에서 internal connection을 만들고, 쓸 페이지에 추가하세요",
                          "Make an internal connection in Notion's Developer portal and add it to the pages it should write to"))
                .themeText(.meta).foregroundStyle(Theme.secondary)
        }
    }

    private func signIn() async {
        signingIn = true
        defer { signingIn = false }
        do {
            let started = try await ConvexHTTP.action("connectors:beginNotionOAuth", args: ["returnTo": "openworks://connected"])
            guard let url = ((started as? [String: Any])?["url"] as? String).flatMap(URL.init(string:)) else {
                signInNote = UIText.t("이 배포에는 Notion 로그인이 준비되지 않았어요. 통합 토큰으로 연결하세요.",
                                      "Notion sign-in is not set up on this deployment. Connect with an integration token.")
                return
            }
            let back = try await webAuth.authenticate(using: url, callbackURLScheme: "openworks")
            let outcome = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "connector" }?.value
            signInNote = outcome == "notion" ? nil : UIText.t("Notion 연결이 끝나지 않았어요. 다시 시도해 주세요.", "Notion did not finish connecting. Please try again.")
            await model.load()
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            signInNote = nil
        } catch { signInNote = UIText.failure(error) }
    }

    private func authLabel(_ auth: String?) -> String {
        switch auth {
        case "oauth": "OAuth"
        case "env": UIText.t("배포 토큰", "Deployment token")
        default: UIText.t("통합 토큰", "Integration token")
        }
    }

}

private struct NotionSuggestions: View {
    @ObservedObject var model: ConnectionsModel
    let config: [String: Any]
    @State private var matches: [[String: String]]?
    @State private var saving = false
    private var excluded: [[String: String]] { config["excludePages"] as? [[String: String]] ?? [] }

    var body: some View {
        Group {
            if let root = config["rootPageId"] as? String, !root.isEmpty {
                Button(UIText.t("루트 해제", "Clear root")) { save(["rootPageId": ""]) }
            }
            Text(UIText.t("제안 언어", "Suggestion language")).themeText(.meta).foregroundStyle(Theme.secondary)
            SegmentedButtons(title: UIText.t("제안 언어", "Suggestion language"), selection: Binding(
                get: { config["language"] as? String ?? "en" },
                set: { save(["language": $0]) }
            ), options: [("en", "English"), ("ko", "한국어"), ("ja", "日本語"), ("zh", "中文")].map { code, name in
                .init(id: "notion.language.\(code)", value: code, title: name)
            })
            Text(UIText.t("제외할 페이지", "Excluded pages")).themeText(.meta).foregroundStyle(Theme.secondary)
            ForEach(excluded, id: \.self) { page in
                Button(UIText.t("허용 ", "Allow ") + (page["name"] ?? "")) {
                    if let id = page["id"] { save(["page": id, "excluded": false], path: "connectors:setNotionExclusion") }
                }
            }
            Field(placeholder: UIText.t("페이지 이름", "Page name"), action: UIText.t("검색", "Search")) { query in
                let result = try await ConvexHTTP.action("notion:searchPages", args: ["query": query])
                guard let pages = result as? [[String: Any]] else { throw ConvexError.shape }
                matches = pages.compactMap { row in
                    guard let id = row["id"] as? String, let name = row["title"] as? String else { return nil }
                    let key = id.replacingOccurrences(of: "-", with: "").lowercased()
                    guard !excluded.contains(where: { $0["id"]?.replacingOccurrences(of: "-", with: "").lowercased() == key }) else { return nil }
                    return ["id": id, "name": name]
                }
            }
            if matches?.isEmpty == true { Text(UIText.t("검색 결과가 없어요.", "No pages found.")) }
            ForEach(matches ?? [], id: \.self) { page in
                Button(UIText.t("제외 ", "Exclude ") + (page["name"] ?? "")) {
                    if let id = page["id"], let name = page["name"] {
                        save(["page": id, "name": name, "excluded": true], path: "connectors:setNotionExclusion")
                    }
                }
            }
        }
        .buttonStyle(.borderless)
        .disabled(saving)
    }

    private func save(_ changes: [String: Any], path: String = "connectors:setNotionConfig") {
        saving = true
        Task {
            defer { saving = false }
            do {
                _ = try await ConvexHTTP.mutation(path, args: changes)
                matches = nil
                await model.load()
            } catch { model.error = UIText.failure(error) }
        }
    }
}

private struct ObsidianConnect: View {
    @Environment(\.appearanceTokens) private var theme
    @ObservedObject var model: ConnectionsModel

    var body: some View {
        VStack(alignment: .leading, spacing: theme.space(2)) {
            ForEach(Array(model.of("obsidian").enumerated()), id: \.offset) { _, vault in
                HStack(spacing: theme.space(2)) {
                    switch vault["status"] as? String {
                    case "connected": ListIcon(systemName: "checkmark").foregroundStyle(Theme.success)
                    case "checking": ProgressView()
                    default: ListIcon(systemName: "exclamationmark.triangle").foregroundStyle(Theme.failure)
                    }
                    VStack(alignment: .leading, spacing: theme.space(0.25)) {
                        Text(((vault["config"] as? [String: Any])?["vaultPath"] as? String) ?? "").themeText(.meta, design: .monospaced).lineLimit(1)
                        if vault["status"] as? String == "error" {
                            LoadFailure(message: UIText.t("컴퓨터에서 보관함 폴더 경로를 확인하고 다시 연결하세요.",
                                                          "Check the vault folder path on your computer and reconnect."))
                        }
                    }
                    Spacer()
                    if let id = vault["_id"] as? String {
                        Button(role: .destructive) {
                            Task {
                                do {
                                    _ = try await ConvexHTTP.mutation("connectors:remove", args: ["id": id])
                                    await model.load()
                                } catch { model.error = UIText.failure(error) }
                            }
                        } label: { ListIcon(systemName: "trash") }
                        .buttonStyle(.plain)
                    }
                }
            }
            Text(UIText.t("보관함 폴더", "Vault folder")).themeText(.meta, design: .monospaced).foregroundStyle(Theme.secondary)
            Field(placeholder: "~/Documents/Vault", action: UIText.t("연결", "Connect")) { path in
                _ = try await ConvexHTTP.mutation("connectors:addObsidian", args: ["vaultPath": path])
                await model.load()
            }
            Text(UIText.t("Openworks가 컴퓨터에서 vault 폴더를 확인합니다", "Openworks checks the vault folder on your computer"))
                .themeText(.meta).foregroundStyle(Theme.secondary)
        }
    }
}

private struct CliConnect: View {
    @Environment(\.appearanceTokens) private var theme
    let cli: String
    @ObservedObject var model: ConnectionsModel
    @State private var requesting = false

    private var latest: [String: Any]? { model.checks[cli] }
    private var running: Bool { ["pending", "running"].contains((latest?["status"] as? String) ?? "") }

    var body: some View {
        VStack(alignment: .leading, spacing: theme.space(2)) {
            HStack(spacing: theme.space(2)) {
                Button { request(cli == "gh" ? "verify_gh" : "verify_gws") } label: {
                    if running { ProgressView() } else { Label(UIText.t("확인", "Check"), systemImage: "arrow.clockwise") }
                }
                if cli == "gh" {
                    Button(UIText.t("GitHub 로그인", "Sign in to GitHub")) { request("oauth_gh") }
                }
            }
            .buttonStyle(ThemeActionStyle())
            .themeText(.meta)
            .disabled(running || requesting)
            if let device = deviceCode {
                Text(UIText.t("\(device.uri)에서 이 코드를 넣으세요", "Enter this code at \(device.uri)")).themeText(.meta)
                Text(device.code).themeText(.heading, design: .monospaced).textSelection(.enabled)
            }
            if latest?["status"] as? String == "error" {
                LoadFailure(message: UIText.t("워커가 실행 중이고 계정에 로그인되어 있는지 확인한 후 다시 시도하세요.",
                                              "Make sure the worker is running and signed in, then try again."))
            }
        }
        .task(id: running) {
            while running && !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                await model.load()
            }
        }
    }

    private var deviceCode: (code: String, uri: String)? {
        guard let raw = latest?["result"] as? String, let data = raw.data(using: .utf8),
              let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (result["stage"] as? String) == "device_code",
              let code = result["userCode"] as? String, let uri = result["verificationUri"] as? String else { return nil }
        return (code, uri)
    }

    private func request(_ kind: String) {
        requesting = true
        Task {
            defer { requesting = false }
            do {
                try await ConvexHTTP.mutation("setup:request", args: ["kind": kind])
                await model.load()
            } catch { model.error = UIText.failure(error) }
        }
    }
}
