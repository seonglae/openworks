import XCTest
import UIKit
import UniformTypeIdentifiers
@testable import Openworks

@MainActor
final class ShareTests: XCTestCase {
    func testAppEmbedsAShareExtensionWithOnlyTheGroupSetting() throws {
        let plugins = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let bundle = try XCTUnwrap(Bundle(url: plugins.appendingPathComponent("OpenworksShare.appex")))
        let info = try XCTUnwrap(bundle.infoDictionary)
        let group = try XCTUnwrap(Bundle.main.object(forInfoDictionaryKey: "OPENWORKS_APP_GROUP") as? String)
        XCTAssertTrue(group.hasPrefix("group."))
        XCTAssertEqual(info["OPENWORKS_APP_GROUP"] as? String, group)
        XCTAssertNil(info["OPENWORKS_SERVICE_KEY"])
        let config = try XCTUnwrap(info["NSExtension"] as? [String: Any])
        XCTAssertEqual(config["NSExtensionPointIdentifier"] as? String, "com.apple.share-services")
        XCTAssertEqual(config["NSExtensionPrincipalClass"] as? String, "OpenworksShare.ShareViewController")
        let attributes = try XCTUnwrap(config["NSExtensionAttributes"] as? [String: Any])
        let rule = try XCTUnwrap(attributes["NSExtensionActivationRule"] as? [String: Any])
        XCTAssertEqual(rule["NSExtensionActivationSupportsWebURLWithMaxCount"] as? Int, 10)
        XCTAssertEqual(rule["NSExtensionActivationSupportsImageWithMaxCount"] as? Int, 10)
        XCTAssertEqual(rule["NSExtensionActivationSupportsText"] as? Bool, true)
    }

    func testOneChoicePerItemWithPaperAndTextSuggestions() async throws {
        let item = NSExtensionItem()
        item.attributedContentText = NSAttributedString(string: " https://example.org/post\nhttps://www.doi.org/10.1/test ")
        let quote = NSExtensionItem()
        quote.attachments = [NSItemProvider(item: " A short quote " as NSString, typeIdentifier: UTType.plainText.identifier)]
        var inputs = try await ShareInput.load([item, quote])
        XCTAssertEqual(inputs.map(\.kind), [.article, .paper, .insight])
        inputs[0].kind = .newsletter
        XCTAssertEqual(inputs.map(\.kind), [.newsletter, .paper, .insight])
        XCTAssertEqual(inputs[2].content, "A short quote")
        for host in ["arxiv.org", "openreview.net", "aclanthology.org", "proceedings.mlr.press", "proceedings.neurips.cc"] {
            XCTAssertEqual(ShareInput(url: "https://\(host)/paper").kind, .paper)
        }
        XCTAssertEqual(ShareInput(url: "https://arxiv.org.example.com/paper").kind, .article)
    }

    func testBareDomainsStayInTheSelectedText() async throws {
        let connection = try XCTUnwrap(Ingest(site: "https://example.org", secret: "test"))
        for text in ["We compared prices on Booking.com before leaving.", "example.com"] {
            let item = NSExtensionItem()
            item.attributedContentText = NSAttributedString(string: text)
            let inputs = try await ShareInput.load([item])
            XCTAssertEqual(inputs.map(\.kind), [.insight])
            var input = try XCTUnwrap(inputs.first)
            for kind in [ShareKind.insight, .article] {
                input.kind = kind
                let request = try await connection.request(for: input)
                let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(request.httpBody))
                XCTAssertEqual(body, ["type": kind.rawValue, "url": "", "content": text])
            }
        }
    }

    func testCaptionSkipsBareDomainsBeforeAnExplicitWebLink() throws {
        for link in ["http://example.org/post", "https://example.org/post"] {
            let text = "📖 Compare example.com with \(link) for details."
            let inputs = try ShareInput.split(text)
            XCTAssertEqual(inputs.map(\.url), [link])
            XCTAssertEqual(inputs.map(\.content), [text])
        }
    }

    func testLinkBeatsPreviewAndKeepsTheCaptionOnlyOnce() async throws {
        let link = "https://example.org/post"
        let provider = NSItemProvider(item: NSURL(string: link), typeIdentifier: UTType.url.identifier)
        provider.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { done in
            done(Data(), nil)
            return nil
        }
        let item = NSExtensionItem()
        item.attachments = [provider]
        let caption = NSExtensionItem()
        caption.attributedContentText = NSAttributedString(string: "Read this \(link)")
        let inputs = try await ShareInput.load([item, caption])
        XCTAssertEqual(inputs.map(\.url), [link])
        XCTAssertEqual(inputs.first?.content, "Read this \(link)")
        XCTAssertThrowsError(try ShareInput.split("file:///tmp/picture.jpg"))
        XCTAssertThrowsError(try ShareInput.split("https://name:pass@example.org"))
        let second = NSExtensionItem()
        second.attributedContentText = NSAttributedString(string: "Another thought on \(link)")
        let both = try await ShareInput.load([caption, second])
        XCTAssertEqual(both.map(\.content), ["Read this \(link)", "Another thought on \(link)"])
    }

    func testAttachedLinkAndItemTextTravelTogetherAsAnInsight() async throws {
        let link = "https://example.org/post"
        let connection = try XCTUnwrap(Ingest(site: "https://example.org", secret: "test"))
        for caption in ["See the chart", "See the chart in \(link)"] {
            let item = NSExtensionItem()
            item.attachments = [NSItemProvider(item: NSURL(string: link), typeIdentifier: UTType.url.identifier)]
            item.attributedContentText = NSAttributedString(string: " \(caption)\n")
            let inputs = try await ShareInput.load([item])
            XCTAssertEqual(inputs.map(\.url), [link])
            var input = try XCTUnwrap(inputs.first)
            XCTAssertEqual(input.content, caption)
            XCTAssertEqual(input.kind, .article)
            input.kind = .insight
            let request = try await connection.request(for: input)
            let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(request.httpBody))
            XCTAssertEqual(body, ["type": "insight", "url": link, "content": caption])
        }
    }

    func testCaptionsStayWithTheirOwnLinksWhenAnAppAlsoSuppliesPlainText() async throws {
        let items = ["one", "two"].map { name in
            let item = NSExtensionItem()
            item.attachments = [
                NSItemProvider(item: NSURL(string: "https://example.org/\(name)"), typeIdentifier: UTType.url.identifier),
                NSItemProvider(item: name as NSString, typeIdentifier: UTType.plainText.identifier)
            ]
            item.attributedContentText = NSAttributedString(string: name)
            return item
        }
        let inputs = try await ShareInput.load(items)
        XCTAssertEqual(inputs.map(\.url), ["https://example.org/one", "https://example.org/two"])
        XCTAssertEqual(inputs.map(\.content), ["one", "two"])
    }

    func testSeparateTextAttachmentTravelsWithTheLinkWithoutItemText() async throws {
        let connection = try XCTUnwrap(Ingest(site: "https://example.org", secret: "test"))
        let cases: [(String, ShareKind, NSAttributedString?)] = [
            ("https://example.org/post", .article, nil),
            ("https://arxiv.org/abs/2301.12345", .paper, NSAttributedString(string: ""))
        ]
        for (link, kind, itemText) in cases {
            let item = NSExtensionItem()
            let url = NSItemProvider(item: NSURL(string: link), typeIdentifier: UTType.url.identifier)
            let text = NSItemProvider(item: " See the chart " as NSString, typeIdentifier: UTType.plainText.identifier)
            item.attachments = itemText == nil ? [url, text] : [text, url]
            item.attributedContentText = itemText

            let inputs = try await ShareInput.load([item])
            XCTAssertEqual(inputs.map(\.kind), [kind])
            let input = try XCTUnwrap(inputs.first)
            let request = try await connection.request(for: input)
            let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(request.httpBody))
            XCTAssertEqual(body, ["type": kind.rawValue, "url": link, "content": "See the chart"])
        }
    }

    func testOnlyPairsAttachmentsWhenTheSameItemHasOneLinkAndOneCaption() async throws {
        func link(_ path: String) -> NSItemProvider {
            NSItemProvider(item: NSURL(string: "https://example.org/\(path)"), typeIdentifier: UTType.url.identifier)
        }
        func text(_ value: String) -> NSItemProvider {
            NSItemProvider(item: value as NSString, typeIdentifier: UTType.plainText.identifier)
        }
        let links = NSExtensionItem()
        links.attachments = [link("one"), link("two"), text("Which one?")]
        let pair = NSExtensionItem()
        pair.attachments = [link("three"), text("Caption")]
        let notes = NSExtensionItem()
        notes.attachments = [link("four"), text("First note"), text("Second note")]

        let inputs = try await ShareInput.load([links, pair, notes])
        XCTAssertEqual(inputs.map(\.kind), [.article, .article, .insight, .article, .article, .insight, .insight])
        XCTAssertEqual(inputs.map(\.content), ["", "", "Which one?", "Caption", "", "First note", "Second note"])
    }

    func testImageLimitAndEmptyShares() async throws {
        let item = NSExtensionItem()
        item.attachments = (1...10).map { _ in NSItemProvider(item: UIImage(), typeIdentifier: UTType.image.identifier) }
        let images = try await ShareInput.load([item])
        XCTAssertEqual(images.map(\.kind), Array(repeating: .screenshot, count: 10))
        XCTAssertEqual(Set(images.map(\.id)).count, 10)
        do {
            _ = try await ShareInput.load([item, item])
            XCTFail("Too many images")
        } catch ShareInput.Failure.tooMany {}
        do {
            _ = try await ShareInput.load([NSExtensionItem()])
            XCTFail("Empty share")
        } catch ShareInput.Failure.unreadable {}
    }

    func testShareSheetFollowsTheAppLanguageEvenBeforeSetup() throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        for preferred in ["ko-KR", "fr-FR", "en-GB"] {
            XCTAssertEqual(Ingest.usesEnglish(in: nil, preferred: preferred), UIText.phoneLanguage(preferred) == "en")
        }
        store.set("ko", forKey: UIText.storageKey)
        XCTAssertFalse(Ingest.usesEnglish(in: store, preferred: "en-GB"))
        store.set("en", forKey: UIText.storageKey)
        XCTAssertTrue(Ingest.usesEnglish(in: store, preferred: "ko-KR"))
    }

    func testConnectionRequiresAnIngestSecretAndKeepsTheSitePrefix() async throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let site = Ingest.suggestedSite(for: "https://example.convex.cloud")
        XCTAssertEqual(site, "https://example.convex.site")
        XCTAssertEqual(Ingest.suggestedSite(for: "https://your-deployment.convex.cloud"), "")
        XCTAssertEqual(Ingest.suggestedSite(for: "https://example.org"), "")
        XCTAssertNil(Ingest(site: site, secret: " "))
        XCTAssertNil(Ingest(site: "https://example.convex.cloud", secret: "test"))
        XCTAssertNil(Ingest(site: "https://name:pass@example.org", secret: "test"))
        XCTAssertNil(Ingest(site: "http://example.org", secret: "test"))
        XCTAssertNil(Ingest.load(from: store))
        Ingest.save(Ingest(site: "https://example.org/prefix/", secret: "test"), in: store)
        let connection = try XCTUnwrap(Ingest.load(from: store))
        var input = ShareInput(url: "https://example.org/story", content: "Caption")
        input.kind = .newsletter
        let request = try await connection.request(for: input)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "https://example.org/prefix/share")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer test")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Share-Id"), input.id.uuidString)
        let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(request.httpBody))
        XCTAssertEqual(body, ["type": "newsletter", "content": input.content, "url": input.url])
        Ingest.save(nil, in: store)
        XCTAssertNil(Ingest.load(from: store))
    }

    func testImageRequestCarriesTheChosenKindAndOriginalBytes() async throws {
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).pngData { context in
            context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
        }
        let provider = NSItemProvider()
        provider.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { done in
            done(picture, nil)
            return nil
        }
        var input = ShareInput(image: provider)
        input.kind = .insight
        let connection = try XCTUnwrap(Ingest(site: "https://example.org/base", secret: "test"))
        let request = try await connection.request(for: input)
        XCTAssertEqual(request.url?.path, "/base/screenshot")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "image/png")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Openworks-Kind"), "insight")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Screenshot-Id"), input.id.uuidString)
        XCTAssertEqual(request.httpBody, picture)
    }

    func testRetryResumesWithTheSameUnconfirmedItem() async throws {
        let batch = ShareBatch()
        batch.inputs = [ShareInput(content: "First"), ShareInput(content: "Second")]
        let ids = batch.inputs.map(\.id)
        var attempts: [UUID] = []
        do {
            try await batch.sendRemaining { input in
                attempts.append(input.id)
                if attempts.count == 2 { try Ingest.check(Data("{}".utf8), status: 200) }
            }
            XCTFail("An empty response is not a receipt")
        } catch Ingest.Failure.missingReceipt {}
        XCTAssertEqual(batch.sent, 1)
        XCTAssertFalse(batch.sending)
        try await batch.sendRemaining { attempts.append($0.id) }
        XCTAssertEqual(attempts, [ids[0], ids[1], ids[1]])
        XCTAssertEqual(batch.sent, 2)
        for json in [#"{"added":2}"#, #"{"insightId":"note"}"#, #"{"jobId":"job"}"#] {
            try Ingest.check(Data(json.utf8), status: 200)
            XCTAssertThrowsError(try Ingest.check(Data(json.utf8), status: 401))
        }
        XCTAssertThrowsError(try Ingest.check(Data(#"{"added":0}"#.utf8), status: 200))
    }
}
