import XCTest
import SwiftUI
import UIKit
@testable import Openworks

@MainActor
final class DesignAndDemoTests: XCTestCase {
    func testDuplicateApprovalOffersTheExistingPageWhenTheServerMessageIsHidden() throws {
        let url = "https://www.notion.so/notes"
        let details = ["code": "duplicatePage", "message": "This page already exists.", "url": url]
        let response: [String: Any] = [
            "status": "error", "errorMessage": "Server Error", "errorData": details
        ]
        let data = try JSONSerialization.data(withJSONObject: response)
        for status in [200, 560] {
            XCTAssertThrowsError(try ConvexHTTP.responseValue(data, statusCode: status, path: "notion:approveAndExecute")) { error in
                let notice = suggestionNotice(error, fallback: "Could not apply this edit.")
                XCTAssertTrue(String(notice.characters).contains("already exists"))
                XCTAssertTrue(notice.runs.contains { $0.link?.absoluteString == url })
            }
        }
    }

    func testTextColorsMeetContrastOnBothSurfaces() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            let traits = UITraitCollection(userInterfaceStyle: style)
            for background in [Theme.paper, Theme.card] {
                let bg = components(UIColor(background).resolvedColor(with: traits))
                for foreground in [Theme.ink, Theme.secondary, Theme.link, Theme.success, Theme.warning, Theme.failure] {
                    let fg = components(UIColor(foreground).resolvedColor(with: traits))
                    XCTAssertGreaterThanOrEqual(contrast(fg, bg), 4.5)
                    let badge = zip(fg, bg).map { $0 * 0.15 + $1 * 0.85 }
                    XCTAssertGreaterThanOrEqual(contrast(fg, badge), 4.5, "Badge text also needs contrast")
                }
            }
        }
    }

    func testBundledFontsAndAllEditableDefaultsAreValid() throws {
        for weight in ["Thin", "ExtraLight", "Light", "Regular", "Medium", "SemiBold", "Bold", "ExtraBold", "Black"] {
            XCTAssertNotNil(UIFont(name: "Pretendard-\(weight)", size: 17), weight)
            XCTAssertNotNil(Bundle.main.url(forResource: "Pretendard-\(weight)", withExtension: "ttf"))
        }
        for group in AppearanceEditorSpec.shared.groups {
            for key in group.tokens {
                let value = try XCTUnwrap(AppearanceTokens.defaults[key], key)
                if let icon = value as? String { XCTAssertNotNil(AppearanceTokens.symbols[icon], key) }
                else { XCTAssertTrue(AppearanceEditorSpec.shared.limits(key).contains((value as! NSNumber).doubleValue), key) }
            }
        }
        let invalid = AppearanceTokens(["textTitleSize": Double.nan, "iconBox": true, "kindPaperIcon": "invalid"])
        let defaults = AppearanceTokens()
        XCTAssertEqual(invalid.value("textTitleSize"), defaults.value("textTitleSize"))
        XCTAssertEqual(invalid.value("iconBox"), defaults.value("iconBox"))
        XCTAssertEqual(invalid.icon("kind", "paper"), defaults.icon("kind", "paper"))
    }

    func testMixedKoreanAndMathKeepsBothKindsOfContent() {
        XCTAssertEqual(parseRich("변화량은 $x_2-x_1$입니다. $$y=x^2$$"), [
            .text("변화량은 "), .math("x_2-x_1", display: false), .text("입니다. "), .math("y=x^2", display: true)
        ])
        XCTAssertEqual(parseRich(#"Price \$5 and an unfinished $formula"#), [.text("Price $5 and an unfinished $formula")])
    }

    func testParagraphsKeepInlineFormulasAndDisplayMathTogether() {
        XCTAssertEqual(richBlocks("## Change\n1. Use $x$ here.\n- Next\n$$\ny =\nx+1\n$$  "), [
            .heading([.text("Change")]), .item("1.", [.text("Use "), .math("x", display: false), .text(" here.")]),
            .item("•", [.text("Next")]), .equation("y =\nx+1")
        ])
        XCTAssertEqual(richBlocks(#"Compare \(x\) with $$y$$."#), [
            .paragraph([.text("Compare "), .math("x", display: false), .text(" with "), .math("y", display: true), .text(".")])
        ])
        XCTAssertEqual(richBlocks(#"\[x+y\]."#), [.equation("x+y")])
        let prices = "Pay $5 to $10 for `$x$`."
        XCTAssertEqual(parseRich(prices), [.text(prices)])
        XCTAssertEqual(parseRich("$5-$10 and $x$"), [.text("$5-$10 and "), .math("x", display: false)])
    }

    func testWordBoundariesPreserveLinksAndKoreanParticles() {
        let words = richWords("은 [GPT](https://example.com)가 쓴 글", afterFormula: true)
        XCTAssertEqual(String(words.characters), "\u{2060}은 GPT\u{2060}가 쓴 글")
        XCTAssertTrue(words.runs.contains { $0.link?.host == "example.com" })
        XCTAssertEqual(String(richWords("two words ", afterFormula: false).characters), "two words ")
    }

    func testSourceNamesDoNotHideOtherStoriesOnTheSameSite() {
        let pdf = URL(string: "https://arxiv.org/pdf/2401.12345v3.pdf")!
        XCTAssertEqual(sourceName(pdf), "arXiv 2401.12345")
        XCTAssertTrue(sameSource(pdf, URL(string: "https://arxiv.org/abs/2401.12345")))
        let story = URL(string: "https://www.example.com/news/one")!
        XCTAssertEqual(sourceName(story), "example.com")
        XCTAssertTrue(sameSource(story, story))
        XCTAssertFalse(sameSource(story, URL(string: "https://www.example.com/news/two")))
        XCTAssertEqual(sourceName(URL(string: "https://github.com/example/garden/issues/7")!), "GitHub example/garden")
    }

    func testStoryPicturesKeepCaptionsAndOnlyRetryCancelledLoads() {
        let pictures = StoryPicture.pictures(in: ["figures": [
            ["url": "https://example.com/plot%201.png", "caption": " Garden ", "width": 600, "height": 300],
            ["url": "https://example.com/tree.png", "caption": ""], ["url": "relative"]
        ]])
        XCTAssertEqual(pictures.count, 2)
        XCTAssertEqual(pictures.first?.url.absoluteString, "https://example.com/plot%201.png")
        XCTAssertEqual(pictures.first?.caption, "Garden")
        XCTAssertEqual(pictures.first?.ratio, 2)
        XCTAssertNil(pictures.last?.caption)
        XCTAssertNil(pictures.last?.ratio)
        XCTAssertTrue(StoryPictureView.shouldRetry(URLError(.cancelled), attempt: 0))
        XCTAssertFalse(StoryPictureView.shouldRetry(URLError(.cancelled), attempt: 2))
        XCTAssertFalse(StoryPictureView.shouldRetry(URLError(.fileDoesNotExist), attempt: 0))
    }

    func testScoreBandUsesReturnedSummaryScoresAndKeepsTheTopBoundary() {
        XCTAssertTrue(jobMatchesScoreBand([:], band: nil))
        XCTAssertFalse(jobMatchesScoreBand([:], band: 7...8))
        XCTAssertTrue(jobMatchesScoreBand(["summaryScores": [7.0, 8.5]], band: 7...8))
        XCTAssertFalse(jobMatchesScoreBand(["summaryScores": [8.0]], band: 7...8))
        XCTAssertTrue(jobMatchesScoreBand(["summaryScores": [10.0]], band: 9...10))
    }

    func testReadingTopicKeepsItsPlaceAcrossSearchAndArchiveButRevealsOutsideItems() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = JobsModel(type: "paper")
        let topics = try await ConvexHTTP.topics(kind: "paper", archived: false)
        XCTAssertEqual(topics.map(\.count), [4, 3])
        let topic = try XCTUnwrap(topics.first)
        await model.pick(topic)
        XCTAssertEqual(model.jobs.count, 4)
        XCTAssertEqual(model.total, 4)
        await model.loadMoreIfNeeded(currentIndex: 3)
        XCTAssertEqual(model.jobs.count, 4)
        model.searching = true
        model.searchText = "garden"
        await model.runSearch()
        XCTAssertEqual(model.jobs.count, 7)
        XCTAssertEqual(model.total, 7)
        model.searchTopic = true
        await model.runSearch()
        XCTAssertEqual(model.jobs.count, 4)
        XCTAssertEqual(model.total, 4)
        model.searchText = "garden · 3"
        await model.runSearch()
        XCTAssertEqual(model.jobs.compactMap { $0["_id"] as? String }, ["sample-paper-2"])
        XCTAssertEqual(model.total, 1)
        await model.clearSearch()
        XCTAssertFalse(model.searchTopic)
        XCTAssertEqual(model.jobs.count, 4)
        await model.loadIfNeeded(band: 7.5...8)
        XCTAssertEqual(model.jobs.compactMap { $0["_id"] as? String }, ["sample-paper-0"])
        XCTAssertEqual(model.total, 1)
        await model.loadIfNeeded(band: 9...10)
        XCTAssertTrue(model.jobs.isEmpty)
        XCTAssertEqual(model.total, 0)
        await model.loadIfNeeded()
        XCTAssertEqual(model.total, 4)
        await model.archive(id: "sample-paper-0")
        XCTAssertEqual(model.jobs.count, 3)
        XCTAssertEqual(model.total, 3)
        await model.toggleArchived()
        XCTAssertEqual(model.total, 1)
        XCTAssertEqual(model.jobs.compactMap { $0["_id"] as? String }, ["sample-paper-0"])
        let archived = try await ConvexHTTP.topics(kind: "paper", archived: true)
        XCTAssertEqual(archived.map(\.count), [1, 1])
        await model.unarchive(id: "sample-paper-0")
        XCTAssertTrue(model.jobs.isEmpty)
        XCTAssertEqual(model.total, 0)
        let revealed = await model.reveal(.init(id: "sample-paper-1", type: "paper", archived: false))
        XCTAssertTrue(revealed)
        XCTAssertNil(model.topic)
    }

    func testPushReadsTheBackendWebPath() {
        XCTAssertEqual(pushDestination(["url": "/?item=sample-paper-0"]).item, "sample-paper-0")
        XCTAssertEqual(pushDestination(["url": "/?tab=research"]).tab, "research")
        XCTAssertNil(pushDestination(["url": "/?tab=unsupported"]).tab)
        XCTAssertNil(pushDestination(["url": "/?item="]).item)
    }

    func testGroupNotificationKeepsTheCurrentTab() {
        let shell = Shell()
        shell.tab = "paper"
        shell.hiddenTabs = ["newsletter"]
        shell.openPush(pushDestination(["url": "/"]))
        XCTAssertEqual(shell.tab, "paper")
        XCTAssertEqual(shell.hiddenTabs, ["newsletter"])
        XCTAssertNil(shell.pendingJob)
    }

    func testPushFollowsAnExplicitTabOrItem() {
        let shell = Shell()
        shell.openPush(pushDestination(["url": "/?tab=research"]))
        XCTAssertEqual(shell.tab, "research")
        shell.openPush(pushDestination(["url": "/?item=sample-issue&step=suggestion"]))
        XCTAssertEqual(shell.pendingJob, "sample-issue")
    }

    func testReviewSwipeRequiresHorizontalIntentAndEnoughTravel() {
        var scroll = UploadSwipe()
        scroll.track(CGSize(width: 8, height: 25))
        scroll.track(CGSize(width: 170, height: 35))
        XCTAssertNil(scroll.approval(width: 300))
        var swipe = UploadSwipe()
        swipe.track(CGSize(width: 60, height: 2))
        XCTAssertNil(swipe.approval(width: 300))
        swipe.track(CGSize(width: 100, height: 2))
        XCTAssertEqual(swipe.approval(width: 300), true)
        swipe.track(CGSize(width: -100, height: 2))
        XCTAssertEqual(swipe.approval(width: 300), false)
    }

    func testUploadReviewStartsAtTheSelectedPictureAndWaitsForDeclineBeforeUndo() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = UploadsModel()
        await model.load(startingAt: "sample-upload-1")
        let upload = try XCTUnwrap(model.pending.first)
        XCTAssertEqual(upload.id, "sample-upload-1")
        XCTAssertNotNil(upload.picture)
        let count = model.pending.count
        model.decline(upload)
        XCTAssertEqual(model.pending.count, count - 1)
        XCTAssertEqual(model.declined?.upload.id, upload.id)
        await model.undo()
        XCTAssertNil(model.declined)
        XCTAssertEqual(model.pending.first?.id, upload.id)
        let restored = try await ConvexHTTP.job(id: upload.id)
        XCTAssertEqual(restored?["archived"] as? Bool, false)
        XCTAssertEqual(restored?["status"] as? String, "awaiting")
        let shell = Shell()
        XCTAssertFalse(shell.reveal(job: try XCTUnwrap(restored)))
        XCTAssertNil(shell.listTarget)
        let articles = JobsModel(type: "article")
        await articles.reload()
        XCTAssertTrue(articles.jobs.contains { $0["_id"] as? String == upload.id })
        XCTAssertEqual(articles.total, articles.jobs.count)
        let legacy = try await ConvexHTTP.query("flow:counts", args: ["kind": "article"]) as? [String: Any]
        XCTAssertEqual(legacy?["total"] as? Int, articles.jobs.count - count)

        await DemoMode.$failures.withValue(["jobs:decideIntake": URLError(.timedOut)]) {
            model.decline(upload)
            await model.undo()
            XCTAssertNotNil(model.error)
            XCTAssertNil(model.declined)
            XCTAssertEqual(model.pending.count, count)
            await model.decide(upload, .approve("paper"))
            XCTAssertEqual(model.pending.first?.id, upload.id)
            XCTAssertFalse(model.busy)
        }
        await model.decide(upload, .approve("paper"))
        let queued = try await ConvexHTTP.job(id: upload.id)
        XCTAssertEqual(queued?["type"] as? String, "paper")
        XCTAssertEqual(queued?["status"] as? String, "pending")
        let next = try XCTUnwrap(model.pending.first)
        await model.decide(next, .delete)
        let removed = try await ConvexHTTP.job(id: next.id)
        XCTAssertNil(removed)
        XCTAssertTrue(model.pending.isEmpty)
    }

    func testFirstLaunchFollowsThePhoneWithoutSavingALanguage() {
        XCTAssertEqual(UIText.phoneLanguage("ko-KR"), "ko")
        XCTAssertEqual(UIText.phoneLanguage("ko"), "ko")
        XCTAssertEqual(UIText.phoneLanguage("en-GB"), "en")
        XCTAssertEqual(UIText.phoneLanguage("fr-FR"), "en")
        XCTAssertEqual(UIText.phoneLanguage(nil), "en")

        let defaults = UserDefaults.standard
        let before = defaults.string(forKey: UIText.storageKey)
        defer { defaults.set(before, forKey: UIText.storageKey) }
        defaults.removeObject(forKey: UIText.storageKey)
        let phone = UIText.phoneLanguage(Locale.preferredLanguages.first)
        XCTAssertEqual(UIText.lang, phone)
        XCTAssertNil(defaults.string(forKey: UIText.storageKey))
        let choice = phone == "en" ? "ko" : "en"
        defaults.set(choice, forKey: UIText.storageKey)
        XCTAssertEqual(UIText.lang, choice)
    }

    func testLoadingSettingsAppliesTheDisplayLanguageAfterConnecting() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let defaults = UserDefaults.standard
        let before = defaults.string(forKey: UIText.storageKey)
        defer { defaults.set(before, forKey: UIText.storageKey) }
        let settings = try await ConvexHTTP.query("settings:get") as! [String: Any]
        let display = try XCTUnwrap(settings["uiLanguage"] as? String)
        let local = display == "en" ? "ko" : "en"
        defaults.set(local, forKey: UIText.storageKey)

        await DemoMode.$failures.withValue(["settings:get": URLError(.notConnectedToInternet)]) {
            let failed = try? await UIText.loadSettings()
            XCTAssertNil(failed)
            XCTAssertEqual(UIText.lang, local)
        }

        _ = try await UIText.loadSettings()
        XCTAssertEqual(UIText.lang, display)
        XCTAssertEqual(defaults.string(forKey: UIText.storageKey), display)
        XCTAssertEqual(UIText.failure(URLError(.timedOut)), display == "en"
                       ? "Check your internet connection and try again." : "인터넷 연결을 확인하고 다시 시도해 주세요.")

        // The new tabs can request settings while the server still has the old language.
        try await DemoMode.$failures.withValue(["settings:setUiLanguage": URLError(.timedOut)]) {
            UIText.push(local)
            let stale = try await UIText.loadSettings()
            XCTAssertEqual(stale["uiLanguage"] as? String, display)
            XCTAssertEqual(UIText.lang, local)
        }
    }

    func testClosingAWindowDoesNotReportAnError() {
        let push = Push()
        let cancellations: [Error] = [CancellationError(), URLError(.cancelled), URLError(.userCancelledAuthentication),
                                      CocoaError(.userCancelled), NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)]
        for error in cancellations {
            XCTAssertNil(UIText.failure(error))
            push.failed(error)
            XCTAssertEqual(push.state, .unknown)
        }
    }

    func testCancelledReadingListLeavesNoCountWarning() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = JobsModel(type: "newsletter")
        let task = Task { await model.reload() }
        task.cancel()
        await task.value
        XCTAssertFalse(model.loading)
        XCTAssertFalse(model.countError)
        XCTAssertNil(model.error)
    }

    func testReadingListRetriesOnlyTheMissingCountOnReturn() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        for failure in [URLError(.cancelled), URLError(.timedOut)] {
            let model = JobsModel(type: "paper")
            await DemoMode.$failures.withValue(["flow:counts": failure]) {
                await model.loadIfNeeded()
            }
            let ids = model.jobs.compactMap { $0["_id"] as? String }
            XCTAssertFalse(ids.isEmpty)
            XCTAssertNil(model.total)
            XCTAssertEqual(model.countError, failure.code == .timedOut)
            XCTAssertNil(model.error)

            await DemoMode.$failures.withValue(["jobs:listOffset": ConvexError.shape]) {
                await model.loadIfNeeded()
            }
            XCTAssertEqual(model.total, ids.count)
            XCTAssertEqual(model.jobs.compactMap { $0["_id"] as? String }, ids)
            XCTAssertFalse(model.countError)
            XCTAssertNil(model.error)
        }
    }

    func testReadingListRetriesAnInterruptedScoreFilterOnReturn() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        for failure in [URLError(.cancelled), URLError(.timedOut)] {
            let model = JobsModel(type: "paper")
            await model.loadIfNeeded()
            XCTAssertFalse(model.jobs.isEmpty)
            await DemoMode.$failures.withValue(["jobs:listByScore": failure]) {
                await model.loadIfNeeded(band: 7.5...8)
            }
            XCTAssertNil(model.total)
            XCTAssertEqual(model.error, UIText.failure(failure))
            XCTAssertEqual(model.countError, failure.code == .timedOut)

            await DemoMode.$failures.withValue(["flow:counts": ConvexError.shape]) {
                await model.loadIfNeeded(band: 7.5...8)
            }
            XCTAssertEqual(model.total, 2)
            XCTAssertEqual(model.total, model.jobs.count)
            XCTAssertFalse(model.countError)
            XCTAssertNil(model.error)
        }
    }

    func testTopicRetriesItsMembersForAMissingTotalAndIgnoresCancellation() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = JobsModel(type: "article")
        let topics = try await ConvexHTTP.topics(kind: "article", archived: false)
        let topic = try XCTUnwrap(topics.first)
        await model.pick(topic)
        let id = try XCTUnwrap(model.jobs.first?["_id"] as? String)

        for failure in [URLError(.timedOut), URLError(.cancelled)] {
            await DemoMode.$failures.withValue(["topics:members": failure]) { await model.reload() }
            XCTAssertNil(model.total)
            XCTAssertEqual(model.error, UIText.failure(failure))
            XCTAssertEqual(model.countError, failure.code == .timedOut)

            await model.loadIfNeeded()
            XCTAssertEqual(model.total, topic.count)
            XCTAssertFalse(model.countError)
            XCTAssertNil(model.error)

            await DemoMode.$failures.withValue(["jobs:archive": failure]) { await model.archive(id: id) }
            XCTAssertEqual(model.error, UIText.failure(failure))
            XCTAssertEqual(model.jobs.count, topic.count)
            XCTAssertEqual(model.total, topic.count)
        }
    }

    func testClearingTopicAndScoreRetriesTheWholeListAfterCancellation() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = JobsModel(type: "paper")
        let topics = try await ConvexHTTP.topics(kind: "paper", archived: false)
        let topic = try XCTUnwrap(topics.first)
        await model.loadIfNeeded(band: 7.5...8)
        await model.pick(topic)
        XCTAssertEqual(model.total, 1)

        model.resetFilters()
        await DemoMode.$failures.withValue(["jobs:listOffset": URLError(.cancelled)]) { await model.reload() }
        XCTAssertNil(model.error)
        await model.loadIfNeeded()
        XCTAssertNil(model.topic)
        XCTAssertNil(model.band)
        XCTAssertEqual(model.jobs.count, 7)
        XCTAssertEqual(model.total, model.jobs.count)
    }

    func testCancelledOnboardingLoadReturnsNoSettingsToApply() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = ConnectionsModel()
        for path in ["settings:get", "setup:latestByKind"] {
            let settings = await DemoMode.$failures.withValue([path: URLError(.cancelled)]) {
                await model.load()
            }
            XCTAssertNil(settings, path)
            XCTAssertNil(model.error, path)
        }

        let settings = await model.load()
        XCTAssertNotNil(settings?["iphoneHiddenTabs"])
        let task = Task { await model.load() == nil }
        task.cancel()
        let cancelled = await task.value
        XCTAssertTrue(cancelled)
        XCTAssertNil(model.error)
    }

    func testCancelledFirstPRLoadCanRetryOnReturn() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = PRModel()
        let task = Task { await model.load() }
        task.cancel()
        await task.value
        XCTAssertNil(model.error)
        XCTAssertFalse(model.loaded)
        XCTAssertEqual(model.refreshID, 0)

        await model.load()
        XCTAssertTrue(model.loaded)
        XCTAssertNil(model.error)
        XCTAssertFalse(model.repos.isEmpty)
    }

    func testCancelledPRLoadCanRetryAfterTheListArrives() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = PRModel()
        for path in ["github:listPRDetails", "jobs:listOffset"] {
            let previousRefresh = model.refreshID
            await DemoMode.$failures.withValue([path: URLError(.cancelled)]) {
                await model.load()
            }
            let pending = try XCTUnwrap(model.repos.first?.prs.first)
            XCTAssertNil(pending.mergeable, path)
            XCTAssertEqual(pending.behindBy, 0, path)
            XCTAssertNil(model.error, path)
            XCTAssertFalse(model.loaded, path)
            XCTAssertEqual(model.refreshID, previousRefresh, path)

            await model.load()
            let ready = try XCTUnwrap(model.repos.first?.prs.first)
            XCTAssertTrue(model.loaded, path)
            XCTAssertNil(model.error, path)
            XCTAssertEqual(ready.mergeable, true, path)
            XCTAssertEqual(ready.behindBy, 1, path)
            XCTAssertEqual(ready.additions, 24, path)
            XCTAssertEqual(ready.deletions, 8, path)
            XCTAssertEqual(ready.changedFiles, 3, path)
        }
    }

    func testCancelledPRDetailsAndChecksKeepTheListFailureVisible() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = PRModel()
        await model.load()
        let repo = try XCTUnwrap(model.repos.first?.repo)
        await DemoMode.$failures.withValue([
            "github:listOpenPRs": ConvexError.shape, "github:listPRDetails": CancellationError(),
            "github:getChecks": URLError(.cancelled)
        ]) {
            await model.load()
            XCTAssertEqual(model.error, ConvexError.shape.message)
            await model.loadChecks(repo)
        }
        XCTAssertEqual(model.error, ConvexError.shape.message)
    }

    func testCancelledPRJobCheckKeepsTheListFailureVisible() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = PRModel()
        let failure = ConvexError.shape.message
        model.loaded = true
        model.error = failure
        let task = Task { await model.loadWorking() }
        task.cancel()
        let completed = await task.value
        XCTAssertFalse(completed)
        XCTAssertEqual(model.error, failure)
    }

    func testCancelledFirstResearchLoadCanRetryOnReturn() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = ResearchModel()
        let task = Task { await model.load() }
        task.cancel()
        await task.value
        XCTAssertNil(model.error)
        XCTAssertFalse(model.loaded)

        await model.load()
        XCTAssertTrue(model.loaded)
        XCTAssertNil(model.error)
        XCTAssertFalse(model.projects.isEmpty)
    }

    func testCancelledFirstVocabLoadDoesNotShowAnEmptyList() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        for path in ["expressions:due", "expressions:list", "connectors:list"] {
            let model = VocabModel()
            await DemoMode.$failures.withValue([path: URLError(.cancelled)]) {
                await model.load()
            }
            XCTAssertNil(model.error, path)
            XCTAssertFalse(model.loaded, path)

            await model.load()
            XCTAssertTrue(model.loaded, path)
            XCTAssertNil(model.error, path)
            XCTAssertFalse(model.entries.isEmpty, path)
            XCTAssertEqual(model.total, model.entries.count, path)
        }
    }

    func testCancelledConnectorLookupKeepsTheVocabFailureVisible() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = VocabModel()
        await DemoMode.$failures.withValue([
            "expressions:list": ConvexError.shape, "connectors:list": CancellationError()
        ]) {
            await model.load()
        }
        XCTAssertEqual(model.error, ConvexError.shape.message)
    }

    func testCancelledApprovalDoesNotReportCachedEditsAsFailures() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = JobDetailModel()
        model.suggestions = [["_id": "cached", "status": "approved"]]
        let task = Task { await model.approveAll(jobId: "sample") }
        task.cancel()
        await task.value
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.suggestionError)
    }

    func testFailuresGiveAdviceInTheDisplayLanguage() {
        let defaults = UserDefaults.standard
        let before = defaults.string(forKey: UIText.storageKey)
        defer { defaults.set(before, forKey: UIText.storageKey) }
        defaults.set("en", forKey: UIText.storageKey)
        let system = NSError(domain: "TestDomain", code: 42, userInfo: [NSLocalizedDescriptionKey: "Private diagnostic"])
        XCTAssertEqual(UIText.failure(system), "Something went wrong. Please try again.")
        XCTAssertEqual(UIText.failure(ConvexError.notConfigured), "Save a server connection in Settings.")
        XCTAssertEqual(UIText.failure(ConvexError.badURL), "Check the server address.")
        XCTAssertEqual(UIText.failure(ConvexError.shape), "Could not read the server response. Please try again.")
        XCTAssertEqual(UIText.failure(ConvexError.server("Choose another name.")), "Choose another name.")

        let push = Push()
        push.failed(URLError(.notConnectedToInternet))
        guard case .failed(let failure) = push.state else { return XCTFail("Missing connection advice") }
        XCTAssertEqual(failure.message, "Check your internet connection and try again.")

        defaults.set("ko", forKey: UIText.storageKey)
        XCTAssertEqual(failure.message, "인터넷 연결을 확인하고 다시 시도해 주세요.")
        XCTAssertEqual(UIText.failure(URLError(.timedOut)), failure.message)
        XCTAssertEqual(UIText.failure(system), "문제가 생겼어요. 다시 시도해 주세요.")
        XCTAssertEqual(UIText.failure(ConvexError.notConfigured), "설정에서 서버 연결을 저장하세요.")
    }

    func testFunctionFailuresGiveAdviceForTheActionInBothLanguages() {
        let defaults = UserDefaults.standard
        let before = defaults.string(forKey: UIText.storageKey)
        defer { defaults.set(before, forKey: UIText.storageKey) }
        let data = Data(#"{"status":"error","errorMessage":"Uncaught Error: Private diagnostic\n    at handler (example.ts:42)"}"#.utf8)
        let cases = [
            ("connectors:connectNotionToken", "Check your Notion integration token and try again.",
             "Notion 통합 토큰을 확인하고 다시 시도해 주세요."),
            ("connectors:setNotionConfig", "Connect Notion in Settings, then try again.",
             "설정에서 Notion을 연결한 후 다시 시도해 주세요."),
            ("github:mergePR", "Open the pull request on GitHub and check for conflicts or required reviews.",
             "GitHub에서 PR을 열어 충돌이 있는지, 필요한 리뷰를 받았는지 확인하세요."),
            ("research:upsert", "Could not complete the request. Please try again in a moment.",
             "요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.")
        ]
        for (path, en, ko) in cases {
            for code in [200, 560] {
                XCTAssertThrowsError(try ConvexHTTP.responseValue(data, statusCode: code, path: path)) { error in
                    defaults.set("en", forKey: UIText.storageKey)
                    XCTAssertEqual(UIText.failure(error), en, path)
                    defaults.set("ko", forKey: UIText.storageKey)
                    XCTAssertEqual(UIText.failure(error), ko, path)
                }
            }
        }
    }

    func testServerDiagnosticsStayOutOfConnectionAdvice() {
        let data = Data(#"{"status":"error","errorMessage":"Private diagnostic"}"#.utf8)
        for (code, path) in [(403, "github:mergePR"), (560, "jobs:count")] {
            XCTAssertThrowsError(try ConvexHTTP.responseValue(data, statusCode: code, path: path)) { error in
                XCTAssertEqual(UIText.failure(error), UIText.t(
                    "다시 시도해 주세요. 계속 실패하면 설정에서 서버 주소와 서비스 키를 확인하세요.",
                    "Try again. If the request still fails, check the server URL and service key in Settings."
                ))
            }
        }
    }

    func testConnectionTestAcceptsZeroButRequiresASuccessStatus() throws {
        let empty = Data(#"{"status":"success","value":0}"#.utf8)
        XCTAssertEqual(try ConvexHTTP.responseValue(empty, statusCode: 200, path: "jobs:count") as? Int, 0)
        let incomplete = Data(#"{"value":0}"#.utf8)
        XCTAssertThrowsError(try ConvexHTTP.responseValue(incomplete, statusCode: 200, path: "jobs:count")) { error in
            XCTAssertEqual(error as? ConvexError, .shape)
        }
    }

    func testNewsletterSendersInGmailSettings() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = ConnectionsModel()
        await model.load()
        XCTAssertTrue(model.newsletterSenders.isEmpty)
        try await model.setNewsletterSender("Daily@example.org", enabled: true)
        XCTAssertEqual(model.newsletterSenders, ["daily@example.org"])
        try await model.setNewsletterSender("daily@example.org", enabled: false)
        XCTAssertTrue(model.newsletterSenders.isEmpty)
    }

    func testPhoneTabSwitchesSurviveReloadAndLeaveWebTabsAlone() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let shell = Shell()
        let before = try await ConvexHTTP.query("settings:get") as! [String: Any]
        let webTabs = try XCTUnwrap(before["tabs"] as? NSArray)
        try await shell.setTab("usage", enabled: false)
        try await shell.setTab("feed", enabled: false)
        XCTAssertEqual(shell.hiddenTabs, ["feed", "usage"])
        let reloaded = await UIText.shellState()
        XCTAssertEqual(reloaded?.hidden, shell.hiddenTabs)
        let after = try await ConvexHTTP.query("settings:get") as! [String: Any]
        XCTAssertEqual(after["tabs"] as? NSArray, webTabs)

        try await shell.setTab("feed", enabled: true)
        let restored = await UIText.shellState()
        XCTAssertEqual(restored?.hidden, ["usage"])
        try await shell.setTab("usage", enabled: true)
        XCTAssertTrue(shell.hiddenTabs.isEmpty)
    }

    func testFailedTabSaveRestoresTheSwitch() async {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let shell = Shell()
        do {
            try await shell.setTab("unknown", enabled: false)
            XCTFail("Unexpected tab accepted")
        } catch {
            XCTAssertTrue(shell.hiddenTabs.isEmpty)
            XCTAssertTrue(shell.savingTabs.isEmpty)
        }
    }

    func testNotificationRevealClearsStaleFilterAndUnhidesList() {
        let shell = Shell()
        shell.apply(kind: "paper", band: 8...10)
        shell.hiddenTabs = ["paper"]
        XCTAssertTrue(shell.reveal(job: ["_id": "sample-test", "type": "paper", "archived": true, "status": "done"]))
        XCTAssertEqual(shell.tab, "paper")
        XCTAssertNil(shell.band("paper"))
        XCTAssertFalse(shell.hiddenTabs.contains("paper"))
        XCTAssertEqual(shell.listTarget?.archived, true)
        XCTAssertFalse(shell.reveal(job: ["_id": "other", "type": "unsupported"]))
    }

    func testFeedKeepsTheItemWhenEditsFailToReload() {
        let cached = [["_id": "first"], ["_id": "second"]]
        let first = feedEditUpdate(loaded: nil, cached: cached, decidedID: "first")
        XCTAssertEqual(first.rows?.compactMap { $0["_id"] as? String }, ["second"])
        XCTAssertFalse(first.shouldArchive)

        let last = feedEditUpdate(loaded: nil, cached: first.rows, decidedID: "second")
        XCTAssertEqual(last.rows?.count, 0)
        XCTAssertFalse(last.shouldArchive)
    }

    func testFailedLoadPreservesUndecidedEditsOrLeavesThePageReadyToRetry() {
        let failed = feedEditUpdate(loaded: nil, cached: [["_id": "first"]], decidedID: nil)
        XCTAssertEqual(failed.rows?.first?["_id"] as? String, "first")
        XCTAssertFalse(failed.shouldArchive)
        XCTAssertNil(feedEditUpdate(loaded: nil, cached: nil, decidedID: nil).rows)
    }

    func testFeedArchiveRequiresSuccessAndNoOpenEdits() {
        let closed = [["status": "executed"], ["status": "rejected"]]
        let open = [["status": "pending"], ["status": "approved"]]
        let more = feedEditUpdate(loaded: closed + open, cached: nil, decidedID: "first")
        XCTAssertEqual(more.rows?.compactMap { $0["status"] as? String }, ["pending", "approved"])
        XCTAssertFalse(more.shouldArchive)
        XCTAssertFalse(feedEditUpdate(loaded: closed, cached: nil, decidedID: nil).shouldArchive)
        XCTAssertTrue(feedEditUpdate(loaded: closed, cached: open, decidedID: "last").shouldArchive)
        XCTAssertTrue(feedEditUpdate(loaded: [], cached: open, decidedID: "last").shouldArchive)
    }

    func testReadingListCountsMatchScoreBucketsAndPersonalInsights() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires demo mode") }
        let model = JobsModel(type: "paper")
        await model.reload()
        XCTAssertEqual(model.total, model.jobs.count)
        XCTAssertFalse(model.jobs.isEmpty)
        let stats = try await ConvexHTTP.scoreStats(archived: false)
        let paper = try XCTUnwrap(stats["paper"] as? [String: Any])
        let buckets = try XCTUnwrap(paper["buckets"] as? [String: Int])
        XCTAssertEqual(model.total, paper["count"] as? Int)
        await model.loadIfNeeded(band: 7...7.5)
        XCTAssertEqual(model.total, 0)
        XCTAssertTrue(model.jobs.isEmpty)
        await model.loadIfNeeded(band: 7.5...8)
        XCTAssertFalse(model.jobs.isEmpty)
        XCTAssertEqual(model.total, buckets["7.5"])
        XCTAssertEqual(model.total, model.jobs.count)
        model.searching = true
        model.searchText = "garden"
        await model.runSearch()
        XCTAssertTrue(model.showingResults)
        XCTAssertEqual(model.total, paper["count"] as? Int)
        await model.clearSearch()
        XCTAssertEqual(model.total, buckets["7.5"])

        let before = model.jobs.count
        let id = try XCTUnwrap(model.jobs.first?["_id"] as? String)
        await model.archive(id: id)
        XCTAssertEqual(model.total, before - 1)
        XCTAssertEqual(model.total, model.jobs.count)
        try await ConvexHTTP.unarchive(jobId: id)

        await DemoMode.$failures.withValue(["jobs:listOffset": URLError(.cancelled)]) {
            await model.loadIfNeeded()
        }
        XCTAssertNil(model.error)
        await model.loadIfNeeded()
        XCTAssertEqual(model.total, paper["count"] as? Int)
        XCTAssertEqual(model.total, model.jobs.count)

        let args: [String: Any] = ["kind": "insight", "personal": true, "providers": ["codex"]]
        let tally = try await DemoMode.response(kind: "query", path: "flow:counts", args: args) as! [String: Any]
        XCTAssertEqual(tally["total"] as? Int, 2)
        let page = try await DemoMode.response(kind: "query", path: "insights:listPaged",
                                               args: ["personal": true, "status": "suggested"]) as! [String: Any]
        let rows = try XCTUnwrap(page["page"] as? [[String: Any]])
        XCTAssertEqual(rows.compactMap { $0["_id"] as? String }, ["sample-insight-0"])
    }

    func testDemoArchiveCountAndAppliedSuggestionStayConsistent() async throws {
        let args: [String: Any] = ["type": "newsletter", "archived": false]
        let before = try await DemoMode.response(kind: "query", path: "jobs:count", args: args) as! Int
        _ = try await DemoMode.response(kind: "mutation", path: "jobs:archive", args: ["jobId": "sample-newsletter-0"])
        let after = try await DemoMode.response(kind: "query", path: "jobs:count", args: args) as! Int
        XCTAssertEqual(after, before - 1)
        _ = try await DemoMode.response(kind: "mutation", path: "jobs:unarchive", args: ["jobId": "sample-newsletter-0"])
        _ = try await DemoMode.response(kind: "action", path: "notion:approveAndExecute", args: ["suggestionId": "suggestion-sample-newsletter-0"])
        let suggestions = try await DemoMode.response(kind: "query", path: "suggestions:listByJob", args: ["jobId": "sample-newsletter-0"]) as! [[String: Any]]
        XCTAssertEqual(suggestions.first?["status"] as? String, "executed")
        XCTAssertNotNil(suggestions.first?["pageUrl"] as? String)
        do {
            _ = try await DemoMode.response(kind: "query", path: "missing:operation", args: [:])
            XCTFail("An unknown operation must fail instead of pretending to return an empty list")
        } catch {
            XCTAssertTrue(error.localizedDescription.contains("missing:operation"))
            XCTAssertEqual(UIText.failure(error), UIText.t("문제가 생겼어요. 다시 시도해 주세요.", "Something went wrong. Please try again."))
        }
    }

    func testDemoDrawingsFinishLoadingWithContent() async throws {
        guard DemoMode.isEnabled else { return XCTFail("This test requires the scheme's OPENWORKS_DEMO=1 environment") }
        let model = DrawingsModel()
        XCTAssertFalse(model.loaded)
        await model.load()
        XCTAssertTrue(model.loaded)
        XCTAssertNil(model.error)
        let drawing = try XCTUnwrap(model.rows.first { $0["_id"] as? String == "sample-drawing" })
        XCTAssertFalse(try XCTUnwrap(drawing["title"] as? String).isEmpty)
        let thumbnail = try XCTUnwrap(drawing["thumbnail"] as? String)
        let encoded = try XCTUnwrap(thumbnail.split(separator: ",").last)
        let data = try XCTUnwrap(Data(base64Encoded: String(encoded)))
        XCTAssertNotNil(UIImage(data: data))
    }

    func testDemoUsageRangesHaveDistinctConsistentHistories() async throws {
        var previousVisits = 0
        var previousActiveMs = 0
        var previousFirstDay: String?
        for range in [7, 30, 90] {
            let response = try await DemoMode.response(kind: "query", path: "usage:overview", args: ["days": range])
            let overview = try XCTUnwrap(response as? [String: Any])
            let days = try XCTUnwrap(overview["days"] as? [[String: Any]])
            let tabs = try XCTUnwrap(overview["tabs"] as? [[String: Any]])
            let totals = try XCTUnwrap(overview["totals"] as? [String: Int])
            let dates = try days.map { try XCTUnwrap($0["day"] as? String) }
            let visits = try days.map { try XCTUnwrap($0["visits"] as? Int) }
            let activeMs = try days.map { try XCTUnwrap($0["activeMs"] as? Int) }
            XCTAssertEqual(days.count, range)
            XCTAssertEqual(Set(dates).count, range)
            XCTAssertEqual(dates, dates.sorted())
            XCTAssertGreaterThan(Set(activeMs).count, 1)
            XCTAssertEqual(totals["visits"], visits.reduce(0, +))
            XCTAssertEqual(totals["activeMs"], activeMs.reduce(0, +))
            XCTAssertEqual(totals["visits"], try tabs.map { try XCTUnwrap($0["visits"] as? Int) }.reduce(0, +))
            XCTAssertEqual(totals["activeMs"], try tabs.map { try XCTUnwrap($0["activeMs"] as? Int) }.reduce(0, +))
            let totalVisits = try XCTUnwrap(totals["visits"])
            let totalMs = try XCTUnwrap(totals["activeMs"])
            XCTAssertGreaterThan(totalVisits, previousVisits)
            XCTAssertGreaterThan(totalMs, previousActiveMs)
            let firstDay = try XCTUnwrap(dates.first)
            if let previousFirstDay { XCTAssertLessThan(firstDay, previousFirstDay) }
            previousVisits = totalVisits
            previousActiveMs = totalMs
            previousFirstDay = firstDay
        }
    }

    func testDemoDietHasFourteenVaryingDaysAndRespectsDates() async throws {
        let response = try await DemoMode.response(kind: "query", path: "diet:dailyTotals", args: [:])
        let days = try XCTUnwrap(response as? [[String: Any]])
        XCTAssertEqual(days.count, 14)
        let dates = try days.map { try XCTUnwrap($0["date"] as? String) }
        let calories = try days.map { try XCTUnwrap(($0["kcal"] as? NSNumber)?.doubleValue) }
        XCTAssertEqual(Set(dates).count, 14)
        XCTAssertEqual(dates, dates.sorted())
        XCTAssertGreaterThan(Set(calories).count, 1)
        let date = try XCTUnwrap(dates.first)
        let filtered = try await DemoMode.response(kind: "query", path: "diet:dailyTotals", args: ["from": date, "to": date])
        let oneDay = try XCTUnwrap(filtered as? [[String: Any]])
        XCTAssertEqual(oneDay.count, 1)
        XCTAssertEqual(oneDay.first?["date"] as? String, date)
        let dailyResponse = try await DemoMode.response(kind: "query", path: "diet:listByDate", args: ["date": date])
        let daily = try XCTUnwrap(dailyResponse as? [String: Any])
        let entries = try XCTUnwrap(daily["entries"] as? [[String: Any]])
        XCTAssertFalse(entries.isEmpty)
        XCTAssertTrue(entries.allSatisfy { $0["date"] as? String == date })
        let totals = try XCTUnwrap(daily["totals"] as? [String: Double])
        XCTAssertEqual(totals["kcal"], calories.first)
    }

    private func components(_ color: UIColor) -> [Double] {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        XCTAssertTrue(color.getRed(&r, green: &g, blue: &b, alpha: &a))
        return [Double(r), Double(g), Double(b)]
    }
    private func luminance(_ rgb: [Double]) -> Double {
        let linear = rgb.map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
        return zip(linear, [0.2126, 0.7152, 0.0722]).map(*).reduce(0, +)
    }
    private func contrast(_ a: [Double], _ b: [Double]) -> Double {
        let x = luminance(a), y = luminance(b)
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }
}
