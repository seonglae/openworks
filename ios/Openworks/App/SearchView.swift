import SwiftUI

struct SearchView: View {
    @Environment(\.appearanceTokens) private var theme
    @EnvironmentObject private var shell: Shell
    @State private var query = ""
    @State private var rows: [[String: Any]] = []
    @State private var elsewhere: [[String: Any]] = []
    @State private var loading = false
    @State private var searched = false
    @State private var error: String?
    @State private var opened: String?

    var body: some View {
        TabNavigationStack {
            List {
                LiquidRefreshHeader()
                if loading {
                    ForEach((0..<5).map { "skeleton-\($0)" }, id: \.self) { _ in ContentRowSkeleton(chevron: true).glassRow().glassRowLayout() }
                        .loadingAccessibility("search.loading", label: UIText.t("검색 중", "Searching"))
                } else if let error {
                    LoadFailure(message: error) { Task { await search() } }.glassRow().glassRowLayout()
                } else if rows.isEmpty && elsewhere.isEmpty {
                    Text(searched ? UIText.t("검색 결과가 없어요.", "No results.") : UIText.t("읽을거리, 인사이트, 계획, 연구를 검색하세요.", "Search your reading, insights, plans and research."))
                        .themeText(.body).glassRow().glassRowLayout()
                }
                // A few matches by name would be lost below a long list of papers.
                ForEach(Array(elsewhere.enumerated()), id: \.offset) { _, row in
                    let tab = row["kind"] as? String ?? ""
                    result(row["id"] as? String ?? "", title: row["title"] as? String ?? "",
                           detail: [UIText.tab(tab), row["hint"] as? String].compactMap { $0 }.joined(separator: " · ")) {
                        ListIcon(systemName: theme.icon("kind", tab == "insights" ? "insight" : tab)).foregroundStyle(Theme.secondary)
                    } open: { shell.tab = tab }
                }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    result(row["_id"] as? String ?? "", title: jobHeadline(row), detail: UIText.tab(row["type"] as? String ?? "article")) {
                        JobSourceMark(source: row)
                    } open: { opened = row["_id"] as? String }
                }
            }
            .liquidList().inlineNavigationTitle()
            .navigationTitle(UIText.t("검색", "Search"))
            .accessibilityIdentifier("search.scroll")
            .searchable(text: $query, prompt: UIText.t("제목과 내용", "Titles and content"))
            .task(id: query) {
                guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { rows = []; elsewhere = []; searched = false; loading = false; error = nil; return }
                do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                await search()
            }
            .liquidRefreshable { await search() }
            .navigationDestination(item: $opened) { JobDetailView(jobId: $0) }
        }
    }

    private func result(_ id: String, title: String, detail: String, @ViewBuilder mark: () -> some View, open: @escaping () -> Void) -> some View {
        Button(action: open) {
            HStack(alignment: .firstTextBaseline, spacing: theme.value("rowGap")) {
                mark()
                VStack(alignment: .leading, spacing: theme.value("rowTextGap")) {
                    Text(title).themeText(.title).lineLimit(2)
                    Text(detail).themeText(.meta).foregroundStyle(Theme.secondary).lineLimit(1)
                }
                Spacer()
                ListIcon(systemName: "chevron.right")
            }.glassRow()
        }.buttonStyle(.plain).glassRowLayout()
        .accessibilityIdentifier("search.result.\(id)")
    }

    private func search() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        loading = true
        defer { if query.trimmingCharacters(in: .whitespacesAndNewlines) == text { loading = false } }
        do {
            var found: [[String: Any]] = []
            for type in ["newsletter", "paper", "article"] {
                for archived in [false, true] {
                    found += try await ConvexHTTP.search(type: type, archived: archived, query: text)
                }
            }
            // An older deployment does not have this search. The reading lists still answer.
            let others = (try? await ConvexHTTP.query("search:elsewhere", args: ["query": text])) as? [[String: Any]] ?? []
            guard !Task.isCancelled, query.trimmingCharacters(in: .whitespacesAndNewlines) == text else { return }
            rows = found
            elsewhere = others
            searched = true
            error = nil
        } catch {
            guard !Task.isCancelled else { return }
            self.error = UIText.failure(error)
        }
    }
}
