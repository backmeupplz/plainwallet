import UIKit
import XCTest
@testable import Plain_Wallet

/*
 Send feedback (lib/feedback.ts): from the first-run screen and the home screen's header, the app hands the email to the
 mail app. A simulator has none, so each tap ends where a device without Mail would: the email on the clipboard and a
 toast on the page saying so.
 */
@MainActor
final class FeedbackTests: WalletPageTestCase {
    func testFeedbackWithoutAMailAppCopiesTheEmail() async throws {
        let platform = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        try await send("[...document.querySelectorAll('#app button')].find((b) => b.textContent === 'Send feedback…').click()")
        try snapshot("feedback-first-run")

        // A watch-only wallet (no keys at all), then the header's Feedback.
        try await js("""
            const type = (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })) }
            ;(await until(() => document.querySelectorAll('#app > button')[2])).click() // Watch an address
            const inputs = await until(() => document.querySelectorAll('#app input').length === 3 && document.querySelectorAll('#app input'))
            type(inputs[0], '0x000000000000000000000000000000000000dEaD')
            type(inputs[1], 'feedback test password'); type(inputs[2], 'feedback test password')
            document.querySelector('#app button.primary').click()
            await until(() => document.querySelector('#app > .wallet'))
            """)
        try await send("document.querySelector('header button.feedback').click()")
        try snapshot("feedback-home")
        let copied = try XCTUnwrap(UIPasteboard.general.string)
        XCTAssert(copied.hasPrefix("To: plainwallet@borodutch.com\nSubject: Plain Wallet feedback (\(platform) "), copied)
        XCTAssert(copied.contains("\nSystem: \(UIDevice.current.systemName) \(UIDevice.current.systemVersion)\n"), copied)
        XCTAssertFalse(copied.contains("dEaD"), "the email names the wallet's address")
    }

    /** Taps through `click`, then waits for the page's toast and the copied email. */
    func send(_ click: String) async throws {
        UIPasteboard.general.string = ""
        try await js("document.querySelector('.toast')?.remove(); \(click)")
        try await until("the email is copied") { UIPasteboard.general.string?.hasPrefix("To: ") == true }
        let toast = try await js("return (await until(() => document.querySelector('.toast:popover-open'))).textContent")
        XCTAssert(toast.contains("plainwallet@borodutch.com"), toast)
    }
}
