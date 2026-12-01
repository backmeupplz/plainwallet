// plainwallet.app/privacy (docs/privacy.html), the URL every store listing links, says what PRIVACY.md says, word for word,
// and links the addresses it names.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const words = (s) => s.split(/\s+/).filter(Boolean).join(' ')
const source = readFileSync('PRIVACY.md', 'utf8')
const md = words(source.replace(/^#+ |^\s*- |\*\*|`/gm, ''))
const main = readFileSync('docs/privacy.html', 'utf8').match(/<main>([\s\S]*)<p><a href="\/">Plain Wallet home page<\/a><\/p>\s*<\/main>/)[1]
const page = words(main.replace(/<[^>]+>/g, ' ').replaceAll('&amp;', '&')).replace(/ ([.,:;])/g, '$1')
assert.equal(page, md)
const links = [...source.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|https?:\/\/\S*[^\s.,;:)]/g)].map(([s]) => (s.includes('@') ? 'mailto:' : '') + s)
assert.deepEqual([...main.matchAll(/href="([^"]*)"/g)].map(([, href]) => href), links)
console.log('privacy page matches PRIVACY.md')
