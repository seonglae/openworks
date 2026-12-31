import SwiftUI

extension Notification.Name { static let uploadsChanged = Notification.Name("openworks.uploadsChanged") }

@MainActor
final class UploadsModel: ObservableObject {
    struct Upload: Identifiable {
        let id: String
        let title: String
        let date: Double
        let picture: URL?

        init(_ row: [String: Any]) throws {
            guard let id = row["_id"] as? String, let date = row["createdAt"] as? Double else { throw ConvexError.shape }
            self.id = id
            title = jobHeadline(row)
            self.date = date
            picture = (row["imageUrl"] as? String).flatMap(URL.init(string:))
        }
    }

    enum Decision { case approve(String), delete }
    @Published private(set) var pending: [Upload] = []
    @Published private(set) var declined: (upload: Upload, saved: Task<Bool, Never>)?
    @Published private(set) var busy = false
    @Published private(set) var loaded = false
    @Published private(set) var error: String?
    private var declining = Set<String>()

    func load(startingAt id: String? = nil) async {
        guard !busy, declining.isEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            guard let rows = try await ConvexHTTP.query("jobs:awaiting") as? [[String: Any]] else { throw ConvexError.shape }
            var uploads = try rows.map(Upload.init)
            if let index = uploads.firstIndex(where: { $0.id == id }) {
                let selected = uploads.remove(at: index)
                uploads.insert(selected, at: 0)
            }
            pending = uploads
            loaded = true
            error = nil
        } catch { self.error = UIText.failure(error) }
    }

    func decide(_ upload: Upload, _ decision: Decision) async {
        guard !busy, pending.first?.id == upload.id else { return }
        busy = true
        defer { busy = false }
        do {
            switch decision {
            case .approve(let type):
                try await ConvexHTTP.mutation("jobs:decideIntake", args: ["jobId": upload.id, "approve": true, "type": type])
            case .delete:
                try await ConvexHTTP.mutation("jobs:discardIntake", args: ["jobId": upload.id])
            }
            pending.removeAll { $0.id == upload.id }
            error = nil
            NotificationCenter.default.post(name: .uploadsChanged, object: nil)
        } catch { self.error = UIText.failure(error) }
    }

    func decline(_ upload: Upload) {
        guard !busy, pending.first?.id == upload.id else { return }
        pending.removeFirst()
        declining.insert(upload.id)
        error = nil
        let saved = Task {
            defer { self.declining.remove(upload.id) }
            do {
                let result = try await ConvexHTTP.mutation("jobs:decideIntake", args: ["jobId": upload.id, "approve": false])
                NotificationCenter.default.post(name: .uploadsChanged, object: nil)
                if result as? String == "declined" { return true }
            } catch {
                self.pending.insert(upload, at: 0)
                self.error = UIText.failure(error)
            }
            if self.declined?.upload.id == upload.id { self.declined = nil }
            return false
        }
        declined = (upload, saved)
    }

    func undo() async {
        guard !busy, let entry = declined else { return }
        busy = true
        defer { busy = false }
        // The archive may still be in flight when the reader taps Undo.
        guard await entry.saved.value else { return }
        do {
            try await ConvexHTTP.unarchive(jobId: entry.upload.id)
            pending.removeAll { $0.id == entry.upload.id }
            pending.insert(entry.upload, at: 0)
            declined = nil
            error = nil
            NotificationCenter.default.post(name: .uploadsChanged, object: nil)
        } catch { self.error = UIText.failure(error) }
    }
}

struct UploadsView: View {
    @Environment(\.appearanceTokens) private var theme
    @StateObject private var model = UploadsModel()
    var startingAt: String? = nil

    var body: some View {
        GeometryReader { viewport in
            List {
                LiquidRefreshHeader()
                VStack(spacing: theme.space(2)) {
                    if let error = model.error {
                        LoadFailure(message: error) { Task { await model.load(startingAt: startingAt) } }.glassRow()
                    }
                    if let entry = model.declined {
                        HStack {
                            Text(UIText.t("\(entry.upload.title) 거절됨", "Declined · \(entry.upload.title)"))
                                .themeText(.meta).lineLimit(1)
                            Spacer()
                            Button(UIText.t("되돌리기", "Undo")) { Task { await model.undo() } }
                                .buttonStyle(ThemeActionStyle()).disabled(model.busy)
                                .accessibilityIdentifier("uploads.undo")
                        }.glassRow()
                    }
                    if let first = model.pending.first {
                        HStack {
                            Text(UIText.t("검토 대기 · \(model.pending.count)", "Waiting for you · \(model.pending.count)"))
                            Spacer()
                            if model.busy { ProgressView().controlSize(.small) }
                            Text(UIText.relativeTime(first.date))
                        }.themeText(.meta).foregroundStyle(Theme.secondary)
                        UploadCard(upload: first, model: model)
                            .id(first.id)
                            .background {
                                if let next = model.pending.dropFirst().first {
                                    GeometryReader { bounds in
                                        HeldImage(url: next.picture, height: bounds.size.height, top: true)
                                            .accessibilityHidden(true).allowsHitTesting(false)
                                    }
                                }
                            }
                    } else if model.error == nil {
                        if model.loaded {
                            LoadEmpty(message: UIText.t("검토할 업로드가 없어요.", "No uploads to review.")).glassRow()
                        } else {
                            Skeleton().loadingAccessibility("uploads.loading", label: UIText.t("업로드 불러오는 중", "Loading uploads"))
                        }
                    }
                }
                .frame(idealHeight: max(0, viewport.size.height - 2 * theme.value("cardGap")), alignment: .top)
                .glassRowLayout()
            }
            .liquidList()
            .accessibilityIdentifier("uploads.scroll")
        }
        .navigationTitle(UIText.tab("uploads"))
        .inlineNavigationTitle()
        .task { await model.load(startingAt: startingAt) }
        .liquidRefreshable { await model.load() }
    }
}

struct UploadSwipe {
    private var horizontal: Bool?
    private(set) var offset: CGFloat = 0

    mutating func track(_ distance: CGSize) {
        // A vertical pull to refresh must stay a scroll even if the finger drifts.
        if horizontal == nil { horizontal = abs(distance.width) > 1.5 * abs(distance.height) }
        if horizontal == true { offset = distance.width }
    }

    func approval(width: CGFloat) -> Bool? {
        guard width > 0, abs(offset) >= width * 0.28 else { return nil }
        return offset > 0
    }
}

private struct UploadCard: View {
    @Environment(\.appearanceTokens) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let upload: UploadsModel.Upload
    @ObservedObject var model: UploadsModel
    @State private var type = "article"
    @State private var deleting = false
    @State private var zoomed: ZoomTarget?
    @GestureState private var drag = UploadSwipe()

    private func openPicture() {
        if let url = upload.picture { zoomed = ZoomTarget(url: url) }
    }

    private func decide(_ approve: Bool) {
        if approve { Task { await model.decide(upload, .approve(type)) } }
        else { model.decline(upload) }
    }

    var body: some View {
        VStack(spacing: theme.space(2)) {
            GeometryReader { bounds in
                HeldImage(url: upload.picture, height: bounds.size.height, top: true, failed: upload.picture == nil)
                    .contentShape(Rectangle())
                    .onTapGesture(perform: openPicture)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(upload.picture == nil
                        ? UIText.t("이미지를 불러오지 못했어요", "Image failed to load")
                        : UIText.t("스크린샷 열기", "Open screenshot"))
                    .accessibilityAction { openPicture() }
                    .accessibilityIdentifier("uploads.picture")
                    .accessibilityHint(UIText.t("오른쪽으로 밀면 승인, 왼쪽으로 밀면 거절", "Swipe right to approve or left to decline"))
                    .simultaneousGesture(DragGesture(minimumDistance: 16)
                        .updating($drag) { value, state, _ in state.track(value.translation) }
                        .onEnded { value in
                            var final = drag
                            final.track(value.translation)
                            if let approve = final.approval(width: bounds.size.width) { decide(approve) }
                        })
            }
            .frame(minHeight: 160)
            HStack {
                Text(upload.title).themeText(.title).lineLimit(1)
                Spacer()
                Button(role: .destructive) { deleting = true } label: {
                    Label(UIText.t("삭제", "Delete"), systemImage: "trash")
                }.buttonStyle(ThemeActionStyle())
            }
            SegmentedButtons(title: UIText.t("목록", "Queue"), selection: $type, options: [
                .init(id: "uploads.article", value: "article", title: UIText.t("아티클", "Article")),
                .init(id: "uploads.paper", value: "paper", title: UIText.t("논문", "Paper"))
            ])
            HStack(spacing: theme.value("actionGap")) {
                Button { decide(false) } label: { Text(UIText.t("거절", "Decline")).frame(maxWidth: .infinity) }
                    .buttonStyle(ThemeActionStyle()).accessibilityIdentifier("uploads.decline")
                Button { decide(true) } label: { Text(UIText.t("승인", "Approve")).frame(maxWidth: .infinity) }
                    .buttonStyle(ThemeActionStyle(prominent: true)).accessibilityIdentifier("uploads.approve")
            }
        }
        .glassRow()
        .disabled(model.busy)
        .offset(x: reduceMotion ? 0 : drag.offset)
        .overlay(alignment: .top) {
            if drag.offset != 0 {
                Text(drag.offset > 0 ? UIText.t("승인", "Approve") : UIText.t("거절", "Decline"))
                    .themeText(.title).glassRow().allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .fullScreenCover(item: $zoomed) { PhotoViewer(url: $0.url) }
        .confirmationDialog(UIText.t("Openworks에서 이 스크린샷을 영구 삭제할까요?", "Permanently delete this screenshot from Openworks?"),
                            isPresented: $deleting, titleVisibility: .visible) {
            Button(UIText.t("삭제", "Delete"), role: .destructive) { Task { await model.decide(upload, .delete) } }
        } message: {
            Text(UIText.t("휴대폰의 사진은 그대로 남아요.", "The picture on your phone will stay there."))
        }
    }
}
