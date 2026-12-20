import XCTest

// The installed Plain Wallet in one language, from a fresh install, for the store screenshots: scripts/shots/ios.sh
// runs it once per language. SHOTS_LANG is the app's language, SHOTS_DIR where the PNGs go:
// 1 the wallet with favorite sites, 2 a site's permit approval, 3 a site in the browser, 4 sending, 5 the password that
// keeps the keys on the device. SHOTS_ONLY=3 takes just shot 3, starring only its site. SHOTS_UNFOLD=1 takes an iPhone
// Duo's inner display: the test runner won't launch on an unfolded Duo, so ios.sh unfolds it once the app is up.
final class Shots: XCTestCase {
    let env = ProcessInfo.processInfo.environment
    lazy var dir = URL(fileURLWithPath: env["SHOTS_DIR"]!)
    let app = XCUIApplication(bundleIdentifier: "com.borodutch.plainwallet")
    let sites = ["app.uniswap.org", "app.aave.com", "veydrift.com", "metamask.github.io/test-dapp/"]

    /// The wallet's page: the app adds it after the browser's, which lies under it while it shows, and VoiceOver skips
    /// whichever is hidden
    var web: XCUIElement { app.webViews.element(boundBy: max(app.webViews.count - 1, 0)) }

    lazy var unfolded = env["SHOTS_UNFOLD"] == "1"

    func save(_ name: String) {
        sleep(2)
        var png = XCUIScreen.main.screenshot().pngRepresentation
        if unfolded {
            // XCUIScreen.main is always the Duo's cover display; the inner one is the larger screen. Its PNG holds the
            // panel's pixels on their side with an EXIF orientation, which not every viewer applies: drawn upright here.
            let image = XCUIScreen.screens.map { $0.screenshot().image }.max { $0.size.width < $1.size.width }!
            let format = UIGraphicsImageRendererFormat()
            format.scale = image.scale
            png = UIGraphicsImageRenderer(size: image.size, format: format).pngData { _ in image.draw(at: .zero) }
        }
        try! png.write(to: dir.appendingPathComponent(name + ".png"))
        try! app.debugDescription.write(to: dir.appendingPathComponent(name + ".txt"), atomically: true, encoding: .utf8)
    }

    func wait(_ e: XCUIElement, _ what: String, _ timeout: TimeInterval = 20) -> XCUIElement {
        XCTAssert(e.waitForExistence(timeout: timeout), what)
        return e
    }

    /// Loads a site from the address bar, typing it again while the bar shows another one: on a busy machine the typing
    /// can miss the field and leave the last site loaded
    func open(_ site: String) {
        let host = String(site.split(separator: "/")[0])
        for _ in 0..<3 {
            let field = wait(app.textFields.firstMatch, "address bar")
            field.tap()
            if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { field.tap() } // the first tap can land while the wallet still has it
            type(field, site + "\n")
            sleep(10)
            if ((app.textFields.firstMatch.value as? String) ?? "").contains(host) { return }
        }
    }

    /// Types a key at a time: in Arabic one fast typeText only gets its first few characters into the field
    func type(_ field: XCUIElement, _ text: String) {
        for c in text { field.typeText(String(c)) }
    }

    /// Taps the address bar's star (just past the address's end) or wallet button (past the star: 44 pt, a 4 pt gap and
    /// half its 48; so only on a site, since the wallet hides the star), mirrored right to left. By position: listing a
    /// busy site's elements to find them takes minutes. Not by the screen's edge: an unfolded Duo keeps a strip at it
    /// clear for its status pill. Relative to the field, as a fraction of it: a point offset from the app's corner misses
    /// on the Duo's inner display, which is on its side.
    func tapBar(star: Bool) {
        let field = app.textFields.firstMatch, d = (star ? 22 : 72) / field.frame.width
        field.coordinate(withNormalizedOffset: CGVector(dx: rtl ? -d : 1 + d, dy: 0.5)).tap()
    }

    /// Leaves an unfold file for ios.sh, which unfolds the Duo and removes it
    func unfold() {
        let flag = dir.appendingPathComponent("unfold").path
        FileManager.default.createFile(atPath: flag, contents: nil)
        for _ in 0..<60 where FileManager.default.fileExists(atPath: flag) { sleep(1) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: flag), "ios.sh didn't unfold the Duo")
        sleep(3) // the move to the inner display is animated
        XCTAssertGreaterThan(app.windows.firstMatch.frame.width, 600, "not on the inner display")
    }

    var rtl: Bool { env["SHOTS_LANG"] == "ar" }

    /// veydrift.com's strip about its token sale, which ends November 5, 2026: dated, and in English on every locale
    static let siteCSS = ".auction-banner { display: none !important } :root { --auction-banner-h: 0px !important }"

    func testShots() throws {
        continueAfterFailure = false // a failed step (the unfold, say) ends the attempt rather than shooting the wrong screen
        let lang = env["SHOTS_LANG"] ?? "en"
        // an English keyboard: the language's own one (Arabic's) can't type the password and addresses
        app.launchArguments = ["-AppleLanguages", "(\(lang))", "-AppleLocale", lang.replacingOccurrences(of: "-", with: "_"),
                               "-AppleKeyboards", "(en_US@sw=QWERTY;hw=Automatic)", "-AppleKeyboardsExpanded", "1"]
        app.launchEnvironment["SHOTS_SITE_CSS"] = Self.siteCSS // ios.sh's build puts it on every site (PlainWallet.swift)
        app.launch()
        if unfolded { unfold() }
        let only3 = env["SHOTS_ONLY"] == "3"
        let starred = only3 ? [sites[2]] : Array(sites.prefix(3))
        wait(web.buttons.firstMatch, "start", 90).tap() // a new wallet (the first launch is slow while other simulators run)
        for i in 0..<2 {
            let field = wait(web.secureTextFields.element(boundBy: i), "password \(i)")
            field.tap()
            type(field, "correct horse battery staple")
            XCTAssertEqual((field.value as? String)?.count, 28, "password \(i) typed")
        }
        // put the keyboard away (its bar's last button) and scroll back to the top
        if let done = app.toolbars.firstMatch.buttons.allElementsBoundByIndex.last { done.tap() }
        sleep(1)
        web.swipeDown()
        save("5")
        web.buttons.element(boundBy: web.buttons.count - 1).tap() // the seed phrase
        sleep(2)
        web.buttons.element(boundBy: web.buttons.count - 2).tap() // saved it: create the wallet
        sleep(3)

        // Favorite sites, starred in the browser
        for site in starred {
            open(site)
            tapBar(star: true)
            sleep(1)
        }
        // the wallet with the three favorites: a star tapped while a site still settles can go unheard, so the missing
        // ones are starred again. A favorite is a tile: a button labeled with just the site (any text containing it, as
        // before, passed with a tile missing and starred a found one off again)
        let favorite = { (site: String) in self.web.buttons.matching(NSPredicate(format: "label == %@", site)).firstMatch.exists }
        for _ in 0..<3 {
            tapBar(star: false)
            sleep(3)
            let missing = starred.filter { !favorite($0) }
            if missing.isEmpty { break }
            for site in missing { // open() works from the wallet too, as the first starring does
                open(site)
                tapBar(star: true)
                sleep(2)
            }
        }
        XCTAssert(starred.allSatisfy(favorite), "favorites")
        // the last favorite, loaded, with its star filled (taken before the check, it could catch the site mid-load
        // with a star that hadn't registered yet)
        open(sites[2])
        sleep(8)
        save("3")
        if only3 { return }
        tapBar(star: false)
        sleep(3)
        XCTAssert(starred.allSatisfy(favorite), "favorites")
        save("1")

        // Sending (Send and Close by their labels in this language, from ios.sh)
        wait(web.buttons[env["SHOTS_SEND"]!].firstMatch, "Send").tap()
        sleep(2)
        save("4-empty")
        let fields = web.textFields
        if fields.count >= 2 {
            fields.element(boundBy: 0).tap()
            type(fields.element(boundBy: 0), "0x8ba1f109551bD432803012645Ac136ddd64DBA72")
            fields.element(boundBy: 1).tap()
            type(fields.element(boundBy: 1), "0.25")
            web.staticTexts.firstMatch.tap() // puts the keyboard away, though now and then it stays up (an unfolded Duo's floating one)
            for _ in 0..<3 {
                guard app.keyboards.firstMatch.waitForExistence(timeout: 2) else { break }
                web.staticTexts.firstMatch.tap()
                sleep(1)
            }
            XCTAssertFalse(app.keyboards.firstMatch.exists, "the keyboard is still up")
        }
        save("4")
        wait(web.buttons[env["SHOTS_CLOSE"]!].firstMatch, "Close").tap()
        sleep(1)

        // A permit a site asks for
        open(sites[3])
        save("2-site")
        wait(app.buttons.matching(NSPredicate(format: "label ==[c] 'connect'")).firstMatch, "Connect").tap()
        sleep(3)
        save("2-connect")
        web.buttons.element(boundBy: web.buttons.count - 1).tap() // approve the connection
        sleep(3)
        // the Sign button under the dapp's "Sign Permit" heading
        let heading = wait(app.staticTexts["Sign Permit"], "Sign Permit").frame.minY
        app.buttons.matching(NSPredicate(format: "label ==[c] 'sign'")).allElementsBoundByIndex
            .filter { $0.frame.minY > heading }.min { $0.frame.minY < $1.frame.minY }!.tap()
        sleep(4)
        save("2")
    }
}
