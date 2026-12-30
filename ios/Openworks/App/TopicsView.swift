import SwiftUI

struct ReadingTopic: Identifiable {
    let id: String
    let label: String
    let count: Int
}

struct TopicsView: View {
    let kind: String
    let archived: Bool
    let selected: String?
    let pick: (ReadingTopic?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var topics: [ReadingTopic]?
    @State private var error: String?
    @State private var opened: String?

    var body: some View {
        NavigationStack {
            List {
                if selected != nil {
                    Button(UIText.t("전체 보기", "Show everything")) { pick(nil); dismiss() }
                        .glassRow().glassRowLayout()
                }
                if let error {
                    LoadFailure(message: error) { Task { await load() } }.glassRow().glassRowLayout()
                } else if let topics {
                    if topics.isEmpty {
                        LoadEmpty(message: UIText.t("요약을 처리하면 여기에 주제가 표시돼요.", "No topics here yet. Topics appear after the worker processes summaries."))
                            .glassRow().glassRowLayout()
                    }
                    ForEach(topics) { topic in
                        TopicRow(topic: topic, archived: archived, selected: topic.id == selected, opened: $opened) {
                            pick(topic)
                            dismiss()
                        }.glassRow().glassRowLayout()
                    }
                } else {
                    ContentRowSkeleton(badge: true, chevron: true).glassRow().glassRowLayout()
                }
            }
            .liquidList()
            .navigationTitle(UIText.t("주제", "Topics"))
            .inlineNavigationTitle()
            .navigationDestination(item: $opened) { JobDetailView(jobId: $0) }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(UIText.t("완료", "Done")) { dismiss() }
                }
            }
            .task { if topics == nil { await load() } }
        }
    }

    private func load() async {
        error = nil
        do { topics = try await ConvexHTTP.topics(kind: kind, archived: archived) }
        catch { self.error = UIText.failure(error) }
    }
}

private struct TopicRow: View {
    let topic: ReadingTopic
    let archived: Bool
    let selected: Bool
    @Binding var opened: String?
    let read: () -> Void
    @Environment(\.appearanceTokens) private var theme
    @State private var expanded = false
    @State private var members: [[String: Any]]?
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: theme.space(2)) {
            HStack {
                Button { expanded.toggle() } label: {
                    HStack {
                        ListIcon(systemName: expanded ? "chevron.down" : "chevron.right")
                        Text(topic.label).themeText(.title).foregroundStyle(selected ? Theme.accent : Theme.ink)
                        Text("\(topic.count)").themeText(.meta).foregroundStyle(Theme.secondary)
                        Spacer()
                    }.contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("topic.expand.\(topic.id)")
                Button(UIText.t("읽기", "Read"), action: read).buttonStyle(.bordered)
                    .accessibilityIdentifier("topic.read.\(topic.id)")
            }
            if expanded {
                if let error {
                    LoadFailure(message: error) { Task { await load() } }
                } else if let members {
                    if members.isEmpty { LoadEmpty(message: UIText.t("아직 항목이 없어요.", "No items here.")) }
                    ForEach(members.indices.prefix(20), id: \.self) { i in
                        let job = members[i]
                        if let id = job["_id"] as? String {
                            Button { opened = id } label: {
                                HStack(alignment: .firstTextBaseline) {
                                    StatusBadge(status: job["status"] as? String ?? "")
                                    VStack(alignment: .leading) {
                                        Text(jobHeadline(job)).themeText(.body).lineLimit(2)
                                        if let url = jobLink(job) {
                                            Text(sourceName(url)).themeText(.meta).foregroundStyle(Theme.secondary).lineLimit(1)
                                        }
                                    }
                                    Spacer()
                                    ListIcon(systemName: "chevron.right")
                                }.contentShape(Rectangle())
                            }.buttonStyle(.plain).accessibilityIdentifier("topic.item.\(id)")
                        }
                    }
                    if members.count > 20 {
                        Button(UIText.t("\(members.count)개 모두 읽기", "Read all \(members.count)"), action: read)
                            .buttonStyle(.borderless)
                    }
                } else {
                    SkeletonText(role: .meta).task { await load() }
                }
            }
        }
    }

    private func load() async {
        do {
            members = try await ConvexHTTP.topicMembers(topicId: topic.id, archived: archived)
            error = nil
        } catch { self.error = UIText.failure(error) }
    }
}
