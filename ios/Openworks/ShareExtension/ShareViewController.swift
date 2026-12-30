import SwiftUI
import UIKit

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let sheet = ShareSheet(items: items) { [weak self] completed in
            if completed {
                self?.extensionContext?.completeRequest(returningItems: nil)
            } else {
                self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
            }
        }
        let host = UIHostingController(rootView: sheet)
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.view.backgroundColor = .clear
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

private struct ShareSheet: View {
    let items: [NSExtensionItem]
    let finish: (Bool) -> Void
    @StateObject private var batch = ShareBatch()
    @State private var thumbnails: [UUID: UIImage] = [:]
    @State private var error: String?
    @State private var success = false
    private let english = Ingest.usesEnglish(in: Ingest.defaults)

    private func t(_ ko: String, _ en: String) -> String { english ? en : ko }

    var body: some View {
        ZStack {
            Color.black.opacity(0.25).ignoresSafeArea()
            VStack(spacing: 16) {
                if success {
                    Label(t("Openworks에 보냈어요", "Sent to Openworks"), systemImage: "checkmark.circle.fill")
                        .font(.headline).foregroundStyle(.green)
                } else if batch.sending {
                    ProgressView(t("보내는 중", "Sending"))
                    Text("\(batch.sent) / \(batch.inputs.count)").monospacedDigit()
                } else {
                    HStack {
                        Text(t("Openworks에 보내기", "Send to Openworks")).font(.headline)
                        Spacer()
                        Button(t("취소", "Cancel")) { finish(false) }
                    }
                    if batch.inputs.isEmpty {
                        if error == nil { ProgressView(t("공유 항목 읽는 중", "Reading shared items")) }
                    } else if batch.inputs.count == 1 {
                        row(0)
                    } else {
                        ScrollView {
                            VStack(spacing: 14) {
                                ForEach(batch.inputs.indices, id: \.self) { index in
                                    row(index)
                                    if index + 1 < batch.inputs.count { Divider() }
                                }
                            }
                        }
                        .frame(maxHeight: 380)
                        .scrollBounceBehavior(.basedOnSize)
                    }
                    if let error {
                        Text(error).font(.callout).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                    }
                    if !batch.inputs.isEmpty {
                        Button { Task { await submit() } } label: {
                            Text(error == nil ? t("보내기", "Send") : t("다시 보내기", "Retry"))
                                .font(.headline).frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent).controlSize(.large)
                    }
                }
            }
            .padding(22)
            .frame(maxWidth: 440)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
            .padding()
        }
        .task {
            guard batch.inputs.isEmpty else { return }
            do {
                batch.inputs = try await ShareInput.load(items)
                for input in batch.inputs where input.isImage {
                    guard !batch.sending, !Task.isCancelled else { break }
                    thumbnails[input.id] = await input.thumbnail()
                }
            } catch {
                self.error = message(error)
            }
        }
    }

    private func row(_ index: Int) -> some View {
        let input = batch.inputs[index]
        return VStack(alignment: .leading, spacing: 8) {
            if let image = input.image {
                HStack {
                    if let thumbnail = thumbnails[input.id] {
                        Image(uiImage: thumbnail).resizable().scaledToFit().frame(width: 60, height: 60)
                    } else {
                        Image(systemName: "photo")
                    }
                    Text(image.suggestedName ?? t("이미지 \(index + 1)", "Image \(index + 1)")).lineLimit(2)
                }
            } else {
                if !input.content.isEmpty { Text(input.content).lineLimit(4) }
                if !input.url.isEmpty { Text(input.url).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
            }
            HStack {
                Picker(t("종류", "Type"), selection: $batch.inputs[index].kind) {
                    ForEach(ShareKind.allCases, id: \.self) { kind in
                        Text(title(kind)).tag(kind)
                    }
                }
                .pickerStyle(.menu)
                .disabled(batch.sent > 0)
                Spacer()
                if index < batch.sent {
                    Label(t("보냄", "Sent"), systemImage: "checkmark").foregroundStyle(.green)
                } else if input.suggestion == input.kind {
                    Text(t("추천", "Suggested")).font(.caption).foregroundStyle(.secondary)
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func title(_ kind: ShareKind) -> String {
        switch kind {
        case .article: return t("아티클", "Article")
        case .newsletter: return t("뉴스레터", "Newsletter")
        case .paper: return t("논문", "Paper")
        case .screenshot: return t("스크린샷", "Screenshot")
        case .insight: return t("인사이트", "Insight")
        }
    }

    private func submit() async {
        guard !batch.sending, !success else { return }
        do {
            guard let connection = Ingest.load(from: Ingest.defaults) else { throw Ingest.Failure.notConfigured }
            try await batch.sendRemaining(connection.send)
            success = true
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            try? await Task.sleep(for: .milliseconds(750))
            finish(true)
        } catch {
            self.error = message(error)
            UINotificationFeedbackGenerator().notificationOccurred(.error)
        }
    }

    private func message(_ error: Error) -> String {
        switch error {
        case ShareInput.Failure.tooMany:
            return t("링크와 이미지는 각각 10개까지 공유할 수 있어요.", "Share up to 10 links and 10 images at a time.")
        case ShareInput.Failure.unreadable:
            return t("항목을 읽을 수 없어요. 링크, 텍스트 또는 이미지를 공유하세요.", "Could not read this item. Share a web link, text or an image.")
        case Ingest.Failure.notConfigured, Ingest.Failure.rejected(401), Ingest.Failure.rejected(404), Ingest.Failure.rejected(503):
            return t("Openworks 설정의 서버 연결에서 공유 시트를 확인하세요.", "Check Share sheet under Server connection in Openworks Settings.")
        default:
            if batch.inputs.isEmpty { return t("공유 항목을 읽을 수 없어요.", "Could not read the shared items.") }
            return t("\(batch.inputs.count)개 중 \(batch.sent)개 보냄. 연결을 확인하고 나머지를 다시 보내세요.",
                     "Sent \(batch.sent) of \(batch.inputs.count). Check your connection and retry the rest.")
        }
    }
}
