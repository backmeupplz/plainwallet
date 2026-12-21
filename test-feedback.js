// Send feedback's email (lib/feedback.ts): the address, subject and details, encoded so every mail app reads them back.
import assert from 'node:assert/strict'
import { browserName, feedbackMail } from './lib/feedback.ts'

const mail = feedbackMail({ platform: 'iPhone', version: '0.7.2', build: '702', os: 'iOS 26.1', device: 'iPhone17,1', language: 'en-US' })
assert.equal(mail.subject, 'Plain Wallet feedback (iPhone 0.7.2)')
assert.equal(mail.body, '\n\n--\nApp: Plain Wallet iPhone 0.7.2 (702)\nSystem: iOS 26.1\nDevice: iPhone17,1\nLanguage: en-US\n')
assert.equal(mail.url, 'mailto:plainwallet@borodutch.com?subject=Plain%20Wallet%20feedback%20%28iPhone%200.7.2%29'
  + '&body=%0D%0A%0D%0A--%0D%0AApp%3A%20Plain%20Wallet%20iPhone%200.7.2%20%28702%29%0D%0ASystem%3A%20iOS%2026.1%0D%0ADevice%3A%20iPhone17%2C1%0D%0ALanguage%3A%20en-US%0D%0A')
assert.equal(mail.text, 'To: plainwallet@borodutch.com\nSubject: Plain Wallet feedback (iPhone 0.7.2)\n\nApp: Plain Wallet iPhone 0.7.2 (702)\nSystem: iOS 26.1\nDevice: iPhone17,1\nLanguage: en-US\n')
// What a platform doesn't know is left out, not left empty.
assert.equal(feedbackMail({ platform: 'Extension', version: '0.7.2', os: 'Chrome 131 on macOS' }).body, '\n\n--\nApp: Plain Wallet Extension 0.7.2\nSystem: Chrome 131 on macOS\n')
assert.equal(browserName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'), 'Chrome 131 on macOS')
assert.equal(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Firefox 133 on Windows')
assert.equal(browserName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'), 'Safari 18 on macOS')
assert.equal(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'), 'Edge 131 on Windows')
console.log('feedback email ok')
