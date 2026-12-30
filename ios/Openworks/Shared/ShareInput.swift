import Combine
import ImageIO
import UIKit
import UniformTypeIdentifiers

enum ShareKind: String, CaseIterable {
    case article, paper, newsletter, screenshot, insight
}

struct ShareInput: Identifiable {
    enum Failure: Error { case unreadable, tooMany }

    let id = UUID()
    var url = ""
    var content = ""
    var image: NSItemProvider?
    var selection: ShareKind?
    var isImage: Bool { image != nil }
    var kind: ShareKind {
        get { selection ?? suggestion }
        set { selection = newValue }
    }

    var suggestion: ShareKind {
        if isImage { return .screenshot }
        guard var host = URL(string: url)?.host?.lowercased() else { return .insight }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        switch host {
        case "arxiv.org", "doi.org", "openreview.net", "aclanthology.org", "proceedings.mlr.press", "proceedings.neurips.cc":
            return .paper
        default: return .article
        }
    }

    static func load(_ items: [NSExtensionItem]) async throws -> [ShareInput] {
        var inputs: [ShareInput] = []
        for item in items {
            var attached: [ShareInput] = []
            for provider in item.attachments ?? [] {
                // Browsers can offer a preview image for the same link. Photos
                // can offer a temporary file URL for the actual image.
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let value = try? await string(provider, .url), let url = webLink(value) {
                    attached.append(ShareInput(url: url))
                } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    attached.append(ShareInput(image: provider))
                } else if provider.hasItemConformingToTypeIdentifier(UTType.text.identifier) {
                    let value = try await string(provider, .text)
                    attached += try split(value)
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    throw Failure.unreadable
                }
            }
            let links = Set(attached.map(\.url).filter { !$0.isEmpty })
            var itemText: [ShareInput] = []
            if let text = item.attributedContentText?.string, !links.isEmpty || attached.allSatisfy(\.isImage) {
                itemText = try split(text)
            }
            // A caption can arrive as item text, a separate attachment or both.
            // Only infer a match within this item when there is one possible link.
            if links.count == 1, let link = links.first {
                let captions = itemText.isEmpty ? attached.filter { $0.url.isEmpty && !$0.content.isEmpty } : itemText
                if captions.count == 1, !captions[0].content.isEmpty {
                    let caption = captions[0].content
                    attached.removeAll { $0.url.isEmpty && $0.content == caption }
                    itemText = [ShareInput(url: link, content: caption)]
                }
            }
            inputs += attached
            inputs += itemText
        }

        var unique: [ShareInput] = []
        for input in inputs {
            if !input.isImage, let index = unique.firstIndex(where: { existing in
                if input.url.isEmpty { return existing.content == input.content }
                return existing.url == input.url && (existing.content.isEmpty || input.content.isEmpty || existing.content == input.content)
            }) {
                if unique[index].content.isEmpty { unique[index].content = input.content }
            } else {
                unique.append(input)
            }
        }
        guard !unique.isEmpty else { throw Failure.unreadable }
        guard unique.filter(\.isImage).count <= 10, unique.filter({ !$0.url.isEmpty }).count <= 10 else {
            throw Failure.tooMany
        }
        return unique
    }

    private static func webLink(_ value: String) -> String? {
        let lower = value.lowercased()
        guard lower.hasPrefix("https://") || lower.hasPrefix("http://"),
              !value.contains(where: \.isWhitespace), let url = URL(string: value),
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return nil }
        return url.absoluteString
    }

    static func split(_ value: String) throws -> [ShareInput] {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return [] }
        if text.lowercased().hasPrefix("file:") { throw Failure.unreadable }
        if text.lowercased().hasPrefix("http") {
            let words = text.split(whereSeparator: \.isWhitespace)
            let links = words.compactMap { webLink(String($0)) }
            if links.count == words.count { return links.map { ShareInput(url: $0) } }
            if words.count == 1, text.contains("://") { throw Failure.unreadable }
        }
        // Some apps supply only a caption with the link embedded in it.
        let detector = try NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        let matches = detector.matches(in: text, range: NSRange(text.startIndex..., in: text))
        // The detector adds a scheme to bare domains. Only a link written
        // in the selection should turn the text into a caption.
        let url = matches.lazy.compactMap { match -> String? in
            guard let range = Range(match.range, in: text) else { return nil }
            return webLink(String(text[range]))
        }.first
        return [ShareInput(url: url ?? "", content: text)]
    }

    private static func string(_ provider: NSItemProvider, _ type: UTType) async throws -> String {
        let identifier = provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: type) == true }
        let value = try await provider.loadItem(forTypeIdentifier: identifier ?? type.identifier, options: nil)
        if let url = value as? URL { return url.absoluteString }
        if let text = value as? String { return text }
        if let text = value as? NSAttributedString { return text.string }
        if let data = value as? Data, let text = String(data: data, encoding: .utf8) { return text }
        throw Failure.unreadable
    }

    private var imageType: String {
        image?.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true } ?? UTType.image.identifier
    }

    func thumbnail() async -> UIImage? {
        guard let image else { return nil }
        return await withCheckedContinuation { continuation in
            image.loadFileRepresentation(forTypeIdentifier: imageType) { file, _ in
                guard let file, let source = CGImageSourceCreateWithURL(file as CFURL, nil) else {
                    return continuation.resume(returning: nil)
                }
                let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                               kCGImageSourceCreateThumbnailWithTransform: true,
                                               kCGImageSourceThumbnailMaxPixelSize: 180]
                let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
                continuation.resume(returning: thumbnail.map { UIImage(cgImage: $0) })
            }
        }
    }

    func imageData() async throws -> (Data, String) {
        guard let image else { throw Failure.unreadable }
        let type = imageType
        let bytes: Data? = await withCheckedContinuation { continuation in
            image.loadDataRepresentation(forTypeIdentifier: type) { data, _ in continuation.resume(returning: data) }
        }
        var data = bytes
        if data?.isEmpty != false {
            data = await withCheckedContinuation { continuation in
                image.loadItem(forTypeIdentifier: type, options: nil) { item, _ in
                    // The provider can revoke file access as soon as this callback returns.
                    if let file = item as? URL, file.isFileURL {
                        continuation.resume(returning: try? Data(contentsOf: file))
                    } else if let picture = item as? UIImage {
                        continuation.resume(returning: picture.pngData())
                    } else {
                        continuation.resume(returning: item as? Data)
                    }
                }
            }
        }
        guard let data, let source = CGImageSourceCreateWithData(data as CFData, nil),
              let format = CGImageSourceGetType(source), let mime = UTType(format as String)?.preferredMIMEType,
              mime.hasPrefix("image/") else { throw Failure.unreadable }
        return (data, mime)
    }
}

@MainActor
final class ShareBatch: ObservableObject {
    @Published var inputs: [ShareInput] = []
    @Published private(set) var sent = 0
    @Published private(set) var sending = false

    func sendRemaining(_ send: (ShareInput) async throws -> Void) async throws {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        // Decode one attachment at a time and keep confirmed items out of a retry.
        while sent < inputs.count {
            try await send(inputs[sent])
            sent += 1
        }
    }
}
