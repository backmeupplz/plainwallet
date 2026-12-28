import { encodeFunctionData, erc20Abi, formatEther, formatUnits, getAddress, isAddress, keccak256, parseEther, parseTransaction, recoverTransactionAddress, serializeTransaction, zeroAddress } from 'viem'
import { balances, broadcast, feeRefusal, mined, nextNonce, prepare, refee, refusedAt, replacement, send, sendSigned, sentStatus, simulate, tokenInfo, unsigned, type Outcome, type Simulation } from '@/lib/chain'
import { describeCall, foreignSignIn, parseAddress, parseAmount, signedView, spenderOf } from '@/lib/describe'
import { analyze, type Subject, type Verdict } from '@/lib/jev'
import { lookup, type Level, type Lookup, type Party } from '@/lib/lookup'
import { checkResponse, parseRequest, requestText } from '@/lib/offline'
import { accountGroups, addDerivedAccount, addWallet, autolock, exportAccount, exported, isUnlocked, keepExported, load, lock, removeAccount, removeSeedGroup, repair, save, sentTxs, setAutolock, settleSent, signer, TAMPERED, touch, unlock, watchedAddresses, type Network, type Sent, type State, type Token } from '@/lib/store'
import { checkSecret, newMnemonic, parseSecret } from '@/lib/wallet'
import { browserName, feedbackMail, SUPPORT, type About } from '@/lib/feedback'
import { english, say, shown, t, tn, useLanguage, type Table } from '@/lib/i18n'
import type { Pending } from '../background'
import { feeValue } from './fee'
import { invalidateUnlockView, unlockForm } from './unlock'

const app = document.getElementById('app')!
// Each language's table is a chunk of its own, loaded before the first draw (render() waits for it).
const tables = import.meta.glob<Table>('/locales/*.json', { import: 'default' })
const language = useLanguage(navigator.languages, (code) => tables[`/locales/${code}.json`]!())
let renderId = 0
let viewClosed = false
addEventListener('pagehide', () => { viewClosed = true; renderId++ })
addEventListener('pageshow', () => { viewClosed = false })
let error = ''
let seed = '' // freshly generated phrase, shown once and only saved after the user confirms
let pendingPassword: string | undefined // vault password entered alongside it (first wallet only)
let walletMode: 'generate' | 'import' | 'watch' | undefined
const clearSetup = () => { seed = ''; pendingPassword = undefined; walletMode = undefined }
const view = new URLSearchParams(location.search).get('view')
document.body.classList.toggle('sidebar', view === 'sidebar')
let currentWindowId: number | undefined
// WXT's default browser types cover Chrome; Firefox exposes its native sidebar under this name.
const sidebar = (browser as typeof browser & { sidebarAction?: { open(): Promise<void> } }).sidebarAction
// The toolbar popup (no view param) has done its job once the wallet opens elsewhere; a sidebar or tab stays.
const closePopup = () => { if (!view) window.close() }
const openTab = async (url: string) => {
  await browser.tabs.create({ url })
  closePopup()
}
// Transaction history lives on DeBank: the wallet keeps none of its own.
const openDebank = (address: string) => openTab(`https://debank.com/profile/${address}/history`)
// Fetched once per network + account + token list, and again after one of our transactions is mined (see
// lib/chain.ts): redraws for anything else reuse them.
let cached: { key: string; values: Promise<(bigint | undefined)[]> } | undefined
// Unsigned, so outside the MAC: at worst a tampered key costs a Jev opinion, never a signature. Empty = no Jev at all.
let jevKey = ''
// Watch-only addresses (the vault's say, read on each unlocked redraw) and the transactions exported from them.
let watching = new Set<string>()
let waiting: string[] = []
// What the wallet finds out before asking Jev: a simulation (always) and, with a key, public lookups.
type Checks = { simulation?: Promise<Simulation>; lookup?: Promise<Lookup> }
const analyses = new Map<string, Checks & { verdict?: Promise<Verdict> }>() // per approval id: redraws don't ask (and bill) again

// Children are appended as text nodes, so dapp-supplied strings can never become markup.
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]) {
  const el = Object.assign(document.createElement(tag), props)
  el.append(...children)
  return el
}
const field = (label: string, props: Record<string, unknown> = {}) => {
  const input = h('input', props)
  return { input, el: h('label', {}, label, input) }
}
/** A box for keys, codes and signatures: no spellcheck (browsers' cloud spellcheck would upload it), autocorrect or capitals. */
function codeBox(props: Record<string, unknown> = {}) {
  const box = h('textarea', { rows: 3, spellcheck: false, autocomplete: 'off', autocapitalize: 'off', ...props })
  box.setAttribute('autocorrect', 'off') // not a property: phone keyboards read the attribute
  return box
}
/** A row of a list (accounts, networks, settings, tokens, sites): a title over a line of detail, and maybe a button of
 * its own at the end. With `onclick` the row is a button: `chosen` marks the picked one, `nav` that it opens a page. */
function item({ title, sub = [], mono = false, onclick, chosen, nav = false, end }:
  { title: string; sub?: (string | Node)[]; mono?: boolean; onclick?: () => unknown; chosen?: boolean; nav?: boolean; end?: Node }) {
  const text = h('span', { className: 'text' }, h('strong', { className: mono ? 'mono' : '' }, title), ...(sub.length ? [h('span', {}, ...sub)] : []))
  const main = onclick
    ? h('button', { className: nav ? 'main nav' : 'main', onclick, ...(chosen !== undefined && { ariaPressed: String(chosen) }) }, text, ...(chosen ? [icon(icons.check)] : []))
    : h('div', { className: 'main' }, text)
  return h('div', { className: 'item' }, main, ...(end ? [end] : []))
}
const list = (...items: Node[]) => h('div', { className: 'list' }, ...items)
/** A list of pages to open (Settings, the ways to add a wallet), each row with a chevron. */
const menu = (...entries: [label: string, open: () => unknown][]) => list(...entries.map(([title, onclick]) => item({ title, onclick, nav: true })))
/** A consent button (Approve, Send, Sign…), armed against stray taps. */
const consent = (label: string, onclick: () => unknown) => armed(h('button', { className: 'primary', onclick }, label))
/** A decision: going back (or rejecting) at the start, going ahead at the end. */
const decide = (label: string, back: () => unknown, ahead: Node) => h('div', { className: 'row' }, h('button', { onclick: back }, label), ahead)
/** Runs a UI action, surfaces its error, redraws. */
const act = (fn: () => unknown) => async () => {
  error = ''
  try {
    await fn()
  } catch (e) {
    error = shown(e)
  }
  await render()
}
/** Filled in by the apps (entrypoints/android): the phones' favorite sites above the balances, fingerprint unlock, and
 * no auto-lock switch (they lock themselves when you leave them); the Mac app's own note under that switch.
 * `files`: watch-only requests and signatures go by file too, not only by copy and paste; the apps only copy.
 * `confirmed`: you closed a confirmed transaction's success screen, when the phones may ask for a store rating.
 * `about` and `mail`: what Send feedback's email names, and how it opens; the apps hand it to their mail app. */
export const extras = { home: (): Node[] => [], unlock: (): Node[] => [], settings: (): Node[] => [], autolockSetting: true,
  autolockOff: () => t('When off, the wallet stays unlocked until you lock it or restart the browser.'), files: !import.meta.env?.SAFARI,
  confirmed: () => {},
  about: { platform: 'Extension', os: browserName(navigator.userAgent) } as Omit<About, 'version'>,
  mail: (mail: ReturnType<typeof feedbackMail>) => {
    // The popup follows the link where it is (a new tab would close it before the toast shows); a sidebar or tab opens
    // it in a new tab, so a web mail handler (Gmail) never replaces the wallet. A page can't tell whether a mail app
    // took it, so the toast offers the address and details to copy instead.
    if (view) window.open(mail.url, '_blank', 'noopener')
    else h('a', { href: mail.url }).click()
    toast(t('No email app opened? Copy the address and details, then paste them into an email.'), [t('Copy'),
      () => navigator.clipboard.writeText(mail.text).then(() => toast(t('Copied. Send them to {email}.', { email: SUPPORT })), () => toast(SUPPORT))])
  } }
/** Send feedback: an email with the app, system and language filled in, nothing from the wallet. */
const feedback = () => extras.mail(feedbackMail({ version: browser.runtime.getManifest().version, language: navigator.language, ...extras.about }))
/** A message at the bottom for a few seconds, with one action at most. */
export function toast(text: string, [label, action]: [string?, (() => unknown)?] = []) {
  document.querySelector('.toast')?.remove()
  // A popover, so it shows over everything; inside an open dialog (Settings), which leaves the rest of the page inert.
  const el = h('div', { className: 'toast', role: 'status', popover: 'manual' }, h('span', {}, text),
    ...(label ? [h('button', { className: 'quiet', onclick: () => (el.remove(), action!()) }, label)] : []))
  ;(document.querySelector('dialog[open]') ?? document.body).append(el)
  el.showPopover()
  setTimeout(() => el.remove(), 8000)
}
/** Send feedback on the screens before the wallet is open, where people get stuck; not while a site's request waits,
 *  whose window (the extension's approval window) must not follow a mail link (a web mail handler would replace it). */
let requesting = false
const feedbackLink = () => h('button', { className: 'quiet', hidden: requesting, onclick: feedback }, t('Send feedback…'))
const icons = {
  lock: 'M7 11V7a5 5 0 0 1 10 0v4 M5 11h14v10H5Z M12 15v2',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M9 3l-1 3-3 1-2 3 2 2-1 3 2 3 3-1 2 3h3l1-3 3-1 2-3-2-2 1-3-2-3-3 1-2-3Z',
  edit: 'M15 5l4 4 M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15Z',
  copy: 'M9 9h12v12H9Z M15 9V3H3v12h6',
  check: 'M5 12l4 4L19 6',
  history: 'M12 7v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  close: 'M6 6l12 12 M18 6L6 18',
  send: 'M12 19V5 M5 12l7-7 7 7',
  transactions: 'M7 20V4 M3 8l4-4 4 4 M17 4v16 M21 16l-4 4-4-4',
  feedback: 'M4 5h16v11H9l-5 4Z',
}
function icon(path: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value)
  const shape = document.createElementNS(svg.namespaceURI, 'path')
  shape.setAttribute('d', path)
  svg.append(shape)
  return svg
}
function iconButton(label: string, path: string, open: () => unknown) {
  return h('button', { className: 'icon', title: label, ariaLabel: label, onclick: async () => {
    try { await open() } catch (e) { error = shown(e); await render() }
  } }, icon(path))
}
/** The extension's other places to show the wallet: the browser's sidebar and a tab (the apps are a page already). */
const elsewhere = (): [label: string, open: () => unknown][] => document.body.classList.contains('app') ? [] : [
  ...(view !== 'sidebar' && (sidebar || browser.sidePanel?.open) ? [[t('Open in sidebar'), async () => {
    // Call directly from the click handler: opening a sidebar requires a user gesture.
    await (sidebar ? sidebar.open() : browser.sidePanel.open({ windowId: currentWindowId! }))
    closePopup()
  }] as [string, () => unknown]] : []),
  ...(view !== 'tab' ? [[t('Open in tab'), () => openTab(browser.runtime.getURL('/popup.html') + '?view=tab')] as [string, () => unknown]] : []),
]
const header = (...actions: Node[]) => h('header', {},
  h('img', { src: '/icon/32.png', width: 22, height: 22, alt: '' }), h('h1', {}, 'Plain Wallet'), ...actions)
/** The wallet's name and mark, large, over the screens before it is open. */
const brand = () => h('div', { className: 'brand' }, h('img', { src: '/icon/128.png', width: 64, height: 64, alt: '' }), h('h1', {}, 'Plain Wallet'))
/** Copies and says so on the button itself, or on `label` inside it. */
const copy = (text: string, label?: HTMLElement) => (e: Event) => {
  const said = label ?? (e.currentTarget as HTMLElement)
  const before = said.textContent
  void navigator.clipboard.writeText(text)
  said.textContent = t('Copied')
  setTimeout(() => (said.textContent = before), 1200)
}
const saveFile = (text: string, name: string) => {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}
/** Fills `box` from a file you pick. */
function loadButton(box: HTMLTextAreaElement) {
  const input = h('input', { type: 'file', accept: '.json,.txt,text/plain,application/json', hidden: true })
  input.onchange = async () => {
    const file = input.files?.[0]
    input.value = ''
    if (file) box.value = file.size > 1_000_000 ? '' : (await file.text()).trim()
  }
  return h('button', { onclick: () => input.click() }, t('Load from file'), input)
}
// Consent buttons (Approve, Send) only come on once taps have stopped for 800 ms: a window that pops up under the
// cursor, the second half of a double-click, or a site getting you to tap again and again where the button is about to
// appear must not count as a click on them. aria-disabled rather than disabled, so taps on the button itself count as
// taps too. The Android app also re-arms them whenever it brings the wallet up.
let quiet: ReturnType<typeof setTimeout> | undefined
export function rearm() {
  const buttons = document.querySelectorAll<HTMLButtonElement>('button[data-armed]')
  buttons.forEach((button) => (button.ariaDisabled = 'true'))
  clearTimeout(quiet)
  quiet = setTimeout(() => buttons.forEach((button) => (button.ariaDisabled = 'false')), 800)
}
addEventListener('pointerdown', () => { if (document.querySelector('button[data-armed][aria-disabled="true"]')) rearm() }, true)
const armed = (button: HTMLButtonElement) => {
  const click = button.onclick
  button.onclick = (e) => { if (button.ariaDisabled !== 'true') click?.call(button, e) }
  button.dataset.armed = ''
  button.ariaDisabled = 'true'
  queueMicrotask(rearm)
  return button
}

/** A seed phrase / private key box that lowercases what you type and says, as you go, what's missing or wrong. */
function secretBox(changed: () => void = () => {}) {
  const input = codeBox({ placeholder: t('Seed phrase or private key') })
  const note = h('p', { ariaLive: 'polite' })
  let ok = false
  input.oninput = () => {
    const { selectionStart, selectionEnd } = input
    if (input.value !== input.value.toLowerCase()) {
      input.value = input.value.toLowerCase()
      input.setSelectionRange(selectionStart, selectionEnd)
    }
    const check = checkSecret(input.value)
    ok = check.ok
    note.textContent = check.message
    note.className = check.ok ? 'ok' : check.bad ? 'bad' : ''
    changed()
  }
  return { input, note, ok: () => ok }
}

function walletForm(first: boolean) {
  if (!walletMode) return [
    h('p', { className: 'lead' }, first ? t('How would you like to get started?') : t('How would you like to add a wallet?')),
    h('button', { className: 'primary', onclick: act(() => (walletMode = 'generate')) }, t('Generate new wallet')),
    h('button', { onclick: act(() => (walletMode = 'import')) }, t('Enter seed phrase or private key')),
    h('button', { onclick: act(() => (walletMode = 'watch')) }, t('Watch an address, sign on another device')),
  ]
  const importing = walletMode === 'import', watchOnly = walletMode === 'watch'
  const secret = secretBox(() => update())
  const address = field(t('Address'), { placeholder: '0x…', spellcheck: false, autocomplete: 'off' })
  const pw = field(t('Password (min 12 characters)'), { type: 'password' })
  const pw2 = field(t('Repeat password'), { type: 'password' })
  // Checked as you type; the button waits until everything is right.
  const pwNote = h('p', { ariaLive: 'polite' })
  const pwOk = () => pw.input.value.length >= 12 && pw.input.value === pw2.input.value
  const update = () => {
    const [a, b] = [pw.input.value, pw2.input.value]
    const [text, className] = a.length < 12 ? [a ? tn(12 - a.length, '{n} more character', '{n} more characters') : '', '']
      : !b ? ['', ''] : a === b ? [t('Passwords match'), 'ok'] : a.startsWith(b) ? ['', ''] : [t('Passwords don’t match'), 'bad']
    Object.assign(pwNote, { textContent: text, className })
    submit.disabled = (importing && !secret.ok()) || (first && !pwOk())
  }
  pw.input.oninput = pw2.input.oninput = update
  const password = () => {
    if (!first) return undefined
    if (pw.input.value.length < 12) throw new Error(t('Password must be at least 12 characters'))
    if (pw.input.value !== pw2.input.value) throw new Error(t('Passwords do not match'))
    return pw.input.value
  }
  const generate = act(() => {
    pendingPassword = password()
    seed = newMnemonic()
  })
  const submit = h('button', { className: 'primary', onclick: importing || watchOnly ? act(async () => {
    await addWallet(watchOnly ? { watch: parseAddress(address.input.value) } : parseSecret(secret.input.value), password())
    clearSetup()
  }) : generate }, importing ? t('Import wallet') : watchOnly ? t('Watch address') : t('Generate seed phrase'))
  update()
  return [
    h('button', { className: 'quiet back', onclick: act(clearSetup) }, t('Back')),
    h('h2', {}, importing ? t('Import your wallet') : watchOnly ? t('Watch an address') : t('Create a new wallet')),
    ...(importing ? [h('label', {}, t('Seed phrase or private key'), secret.input), secret.note]
      : watchOnly ? [h('p', {}, watchNote()), address.el]
      : [h('p', {}, t('We’ll generate a new seed phrase for you to back up.'))]),
    ...(first ? [h('p', {}, t('Choose a password to protect your wallets on this device.')), pw.el, pw2.el, pwNote] : []),
    submit,
  ]
}
const watchNote = () => t('Its key stays on another device, say an offline computer with Plain Wallet. Here you see its balances, use sites and prepare transactions; you take each one to that device to sign, and bring the signature back.')
const seedScreen = () => [
  h('h1', {}, t('Your seed phrase')),
  // No copy button: the system clipboard (and clipboard history/sync) is no place for a seed.
  h('p', {}, t('Write these 12 words down on paper, in order, and keep them somewhere private. You can reveal them again in Settings with your password.')),
  h('ol', {}, ...seed.split(' ').map((word) => h('li', {}, word))),
  h('button', { className: 'primary', onclick: act(async () => (await addWallet(seed, pendingPassword), clearSetup())) }, t('I saved it, create wallet')),
  h('button', { onclick: act(clearSetup) }, t('Cancel')),
]

/** `waiting`: the site whose request opened this window, so it's clear why the password is needed. */
function unlockScreen(waiting?: Pending) {
  const { section, form } = unlockForm(unlock, async () => { error = ''; await render(() => form.isConnected) })
  return [brand(), ...(waiting ? [h('p', { className: 'lead' }, t('{site} is waiting for your approval. Unlock to review it.', { site: waiting.origin }))] : []),
    section, ...extras.unlock(),
    h('button', { className: 'quiet', onclick: resetDialog }, t('Forgot password?')), feedbackLink()]
}

function resetDialog() {
  const { content, run, dialog } = modal(t('Reset wallet?'))
  const acknowledgment = h('input', { type: 'checkbox' })
  const confirmation = field(t('Type RESET to confirm'), { autocomplete: 'off', spellcheck: false })
  const warning = h('p', { id: 'reset-warning' }, t("Your password can never be recovered. Your best option is to remember it. If you can't, you can reset the wallet."))
  const remove = h('button', { className: 'danger', disabled: true, onclick: run(async () => {
    const result = await browser.runtime.sendMessage({ type: 'reset' })
    if (result.error) throw new Error(t(result.error))
    clearSetup()
    error = ''
  }) }, t('Permanently reset wallet'))
  acknowledgment.onchange = confirmation.input.oninput = () => (remove.disabled = !acknowledgment.checked || confirmation.input.value !== 'RESET')
  dialog.setAttribute('aria-describedby', warning.id)
  content.append(warning,
    h('p', { className: 'callout stamp' }, t('Resetting permanently deletes all wallets, seed phrases and private keys stored in Plain Wallet on this device, as well as connected sites and network settings. This cannot be undone.')),
    h('p', {}, t('You can only restore your wallets with seed phrases or private keys you backed up elsewhere.')),
    h('label', { className: 'acknowledgment' }, acknowledgment, t('I understand that all stored wallets will be permanently deleted and may be lost forever without a backup.')),
    confirmation.el, remove)
}

type Row = [label: string, value: string | Node]
const rowList = (rows: Row[]) => h('dl', {}, ...rows.flatMap(([label, value]) => [h('dt', {}, label), h('dd', {}, value)]))
/** What is about to be signed or sent: a line saying what it does, then its rows, then anything more. */
const slip = (lead: string | Node | undefined, rows: Row[], ...more: Node[]) =>
  h('div', { className: 'slip' }, ...(lead ? [typeof lead === 'string' ? h('strong', {}, lead) : lead] : []), rowList(rows), ...more)
// Nested data as dotted rows. The prefix keeps dapp-chosen field names from posing as the wallet's own rows.
const flatten = (value: unknown, path: string): Row[] =>
  value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => flatten(v, `${path}.${k}`)) : [[path, String(value)]]
const percent = (n: number) => `${Math.round(n * 100)}%`
// How likely the bad thing is, as the color of its number. Jev puts ordinary requests from sites it doesn't know at
// 15-30%, so only above that is it worth a second look; red once it's more likely than not.
const WARN = 0.3
const risk = (label: string, p: number) => h('span', { className: p >= 0.5 ? 'bad' : p >= WARN ? 'warn' : 'ok' }, `${label} ${percent(p)}`)

type Fold = { summary: (Node | string)[]; rows: Row[]; note?: string }
/** One line that folds out into rows: filled in when `content` arrives, dropped if there turns out to be nothing to say. */
function foldLine(label: string, content: Promise<Fold | undefined>) {
  const result = h('span', { className: 'skeleton' })
  const more = h('div', { className: 'dialog-content' })
  const line = h('details', { className: 'fold', ariaBusy: 'true' }, h('summary', {}, t('{check}:', { check: label }), ' ', result), more)
  void content.then((c) => {
    if (!c) return line.remove()
    result.replaceWith(h('span', {}, ...c.summary))
    if (c.rows.length) more.append(rowList(c.rows))
    if (c.note) more.append(h('p', { className: 'note' }, c.note))
    line.ariaBusy = 'false'
  }, () => line.remove())
  return line
}
const simulationFold = ({ summary, details, failed }: Simulation): Fold => ({
  summary: [h('span', { className: failed ? 'bad' : '' }, summary)], rows: details,
  note: t('Run on this network’s RPC as of the latest block, fee not included. The chain can change before yours is included.'),
})
const partyRow = (label: string, p: Party): [string, Node] => [label, h('span', {}, h('span', { className: p.level }, `${say(p.name)}: ${p.about.map(say).join(', ')}`), h('br'), p.address)]
function lookupFold({ contract, spender, call }: Lookup): Fold | undefined {
  const main = contract ?? spender
  if (!main && !call) return
  const worst = [contract, spender].find((p) => p?.level === 'bad') ?? [contract, spender].find((p) => p?.level === 'warn')
  return {
    summary: [main ? say(main.name) : t('not found on Blockscout'), ...(worst ? [' · ', h('span', { className: worst.level }, worst === spender ? t('spender: {name}', { name: say(spender!.name) }) : t('check details'))] : [])],
    rows: [...(contract ? [partyRow(t('Contract'), contract)] : []), ...(call ? [[t('Function'), say(call)] as [string, string]] : []), ...(spender ? [partyRow(t('Spender'), spender)] : [])],
    note: t('From Blockscout, which knows contracts verified on it or on Sourcify; ones verified only on Etherscan show as unverified.'),
  }
}
function jevFold(v: Verdict, site: boolean): Fold {
  const others = v.ranked.slice(1, 4).filter(([, p]) => p >= 0.01).map(([k, p]) => `${t(k)} ${percent(p)}`).join(', ')
  // The summary names only the risks worth a second look; the green numbers stay in the details.
  const risks: [string, number][] = [[t('scam'), v.scam], ...(site ? [[t('fake site'), v.lookalike!] as [string, number]] : [])]
  const flagged = risks.filter(([, p]) => p >= WARN).flatMap(([label, p]) => [' · ', risk(label, p)])
  return {
    summary: [t(v.action), ...(flagged.length ? flagged : [' · ', h('span', { className: 'ok' }, t('probably ok'))])],
    rows: [[t('Action'), `${t(v.action)} (${percent(v.ranked[0]?.[1] ?? 0)})`], ...(others ? [[t('Or maybe'), others] as [string, string]] : []),
      [t('Scam risk'), risk('', v.scam)], ...(site ? [[t('Fake site'), risk('', v.lookalike!)] as [string, Node]] : [])],
    note: t('Jev (typesafe.ai) only sees the simulation, lookups and request details, and a site can word things to sway it.'),
  }
}

/** The simulation (on the network's own RPC, so always) and, with a Jev key, public lookups. */
function txChecks(network: Network, from: `0x${string}`, tx: { to?: `0x${string}` | null; data?: `0x${string}`; value?: bigint }): Checks {
  if (!tx.to) return {}
  const call = tx.data && tx.data !== '0x' ? tx.data : undefined
  return {
    simulation: simulate(network, from, { to: tx.to, data: call, value: tx.value }),
    lookup: call && jevKey ? lookup(network.id, { contract: tx.to, spender: spenderOf(call), data: call }) : undefined,
  }
}
// A slow RPC (viem retries rate limits) or lookup gets 15 seconds, then Jev goes ahead without it.
const timed = <T>(p?: Promise<T>) => p && Promise.race([p.catch(() => undefined), new Promise<undefined>((done) => setTimeout(done, 15_000))])
/** Simulation, lookups and Jev, one foldable line each, filled in as they arrive. Nothing here is awaited, and anything
 * that goes wrong only costs these lines: the approval never waits for or depends on them. */
function secondOpinion(subject: Subject, fields: Record<string, string>, checks: () => Checks, id?: string) {
  let run = id ? analyses.get(id) : undefined
  if (!run) {
    let started: Checks
    try { started = checks() } catch { started = {} }
    const key = jevKey
    const verdict = key ? Promise.all([timed(started.simulation), timed(started.lookup)]).then(([simulated, found]) => analyze(key, subject, {
      ...fields,
      ...(simulated?.text && { simulation: simulated.text }),
      ...(found?.contract && { contract: `${english(found.contract.name)}: ${found.contract.about.map(english).join(', ')}` }),
      ...(found?.call && { function: english(found.call) }),
      ...(found?.spender && { spender: `${english(found.spender.name)}: ${found.spender.about.map(english).join(', ')}` }),
    })) : undefined
    run = { ...started, verdict }
    if (id) analyses.set(id, run)
  }
  const { simulation, lookup: found, verdict } = run
  return [
    ...(simulation ? [foldLine(t('Simulation'), simulation.then(simulationFold, () => simulationFold({ summary: t('unavailable'), details: [] })))] : []),
    ...(found ? [foldLine(t('Contract'), found.then(lookupFold))] : []),
    ...(verdict ? [foldLine('Jev', verdict.then((v) => jevFold(v, !!fields.site),
      (e: Error): Fold => ({ summary: [h('span', { className: 'warn' }, t('couldn’t check'))], rows: [[t('Error'), shown(e)]] })))] : []),
  ]
}
/** The second opinion for whatever a site asks to sign. */
function sitePanel(p: Pending) {
  const d = p.detail
  const fields = { site: new URL(p.origin).hostname, ...(p.title && { page_title: p.title }), network: p.network.name }
  switch (p.method) {
    case 'eth_sendTransaction':
      return secondOpinion('transaction', {
        ...fields, to: d.to ?? '(new contract)', value: `${d.value} ${p.network.symbol}`,
        call: d.data === '0x' ? 'none' : d.to ? (p.summary ? english(p.summary) : 'contract call, not decoded') : 'deploys a new contract',
      }, () => txChecks(p.network, p.account as `0x${string}`, { to: d.to, data: d.data, value: parseEther(d.value) }), p.id)
    case 'personal_sign':
      return secondOpinion('signature', { ...fields, message: describe(p).text!.slice(0, 4000) }, () => ({}), p.id)
    case 'eth_signTypedData_v4': {
      const contract = d.domain?.verifyingContract, spender = d.message?.spender ?? d.message?.operator
      const address = (v: unknown) => typeof v === 'string' && isAddress(v) ? v : undefined
      return secondOpinion('signature', {
        ...fields, type: d.primaryType, domain: JSON.stringify(d.domain).slice(0, 1000), message: JSON.stringify(d.message).slice(0, 4000),
        ...(p.summary && { wallet_warning: english(p.summary) }),
      }, () => ({ lookup: jevKey && (address(contract) || address(spender))
        ? lookup(Number(d.domain.chainId ?? p.network.id), { contract: address(contract), spender: address(spender) }) : undefined }), p.id)
    }
  }
  return []
}

/** What the slip says: labelled rows for structured requests, free text for messages. */
/** `text`: the site's own words, shown as they are; `note`: the wallet's, about what approving means. */
function describe(p: Pending): { title: string; rows?: Row[]; text?: string; note?: string } {
  const d = p.detail
  try {
    switch (p.method) {
      case 'eth_requestAccounts':
        return { title: t('Connect this site?'), note: t('It will see this account’s address and can ask you to sign. Your other accounts stay hidden from it.') }
      case 'wallet_switchEthereumChain':
        return { title: t('Switch network?'), rows: [[t('Switch to'), networkLabel(d)]] }
      case 'wallet_addEthereumChain':
        return {
          title: t('Add and switch to this network?'),
          rows: [[t('Name'), d.name], [t('Chain ID'), String(d.id)], [t('Currency'), d.symbol], ['RPC', d.rpc]],
          note: t('The site chose this RPC: it will see your address and activity on this network, and could hide or delay your transactions.'),
        }
      case 'personal_sign':
        if (typeof d === 'string') return { title: t('Sign message'), text: d }
        try {
          const bytes = Uint8Array.from(d.raw.slice(2).match(/../g) ?? [], (b: string) => parseInt(b, 16))
          return { title: t('Sign message'), text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
        } catch {
          return { title: t('Sign message (raw bytes)'), text: d.raw }
        }
      case 'eth_signTypedData_v4': // already reduced to what is hashed
        return { title: t('Sign typed data: {type}', { type: d.primaryType }), rows: [...flatten(d.domain, 'domain'), ...flatten(d.message, 'message')] }
      case 'eth_sendTransaction':
        return {
          title: d.to ? t('Send transaction') : t('Deploy contract'),
          rows: [[t('To'), d.to ?? t('(new contract)')], [t('Value'), `${d.value} ${p.network.symbol}`], [t('Estimated max fee'), feeValue(p.network, d.fee)], [t('Data'), d.data]],
        }
    }
  } catch {}
  return { title: p.method, text: JSON.stringify(d, null, 2) }
}

function approvalScreen(p: Pending, more: number) {
  const { title, rows = [], text, note } = describe(p)
  const offline = watching.has(p.account) ? p.offline : undefined
  const tx = p.method === 'eth_sendTransaction'
  const settle = (ok: boolean) => act(async () => {
    if (!ok && offline && tx) await keepExported(offline, false) // rejected: not waiting for it on the home screen either
    await browser.runtime.sendMessage({ type: 'settle', id: p.id, ok })
  })
  const all: Row[] = [[t('Network'), networkLabel(p.network)], [t('Account'), p.account], ...rows]
  let ok: HTMLButtonElement, elsewhere: Node[] = []
  if (!offline) ok = consent(t('Approve'), settle(true))
  else {
    // Checked here so a wrong paste can be fixed in place; the background checks it again.
    const back = responseIn(), failure = h('p', { className: 'bad', role: 'alert' })
    ok = consent(tx ? t('Broadcast') : t('Submit signature'), async () => {
      try {
        const result = await checkResponse(parseRequest(offline), back.box.value)
        await browser.runtime.sendMessage({ type: 'settle', id: p.id, ok: true, result })
        await render()
      } catch (e) { failure.textContent = shown(e) }
    })
    elsewhere = [h('p', {}, offlineNote()), ...requestOut(offline, tx ? () => keepExported(offline, true) : undefined), ...back.nodes, failure,
      h('p', {}, tx ? t('Once you’ve copied it, you can also close this window: the transaction waits under “Waiting for a signature” on the wallet’s home screen, though the site won’t hear back.')
        : t('Keep this window open: the site is waiting for the signature.'))]
  }
  const bar = decide(t('Reject'), settle(false), ok)
  bar.classList.add('bar')
  // Who is asking, on top: the origin the browser reported, never the page's own title
  return [
    h('p', { className: 'site mono' }, p.origin),
    h('h1', {}, title),
    // red is reserved for requests that hand over open-ended control
    slip(p.summary && h('strong', { className: p.danger ? 'stamp' : '' }, say(p.summary)), all,
      ...(text ? [h('pre', {}, text)] : []), ...(note ? [h('p', { className: 'note' }, note)] : [])),
    ...sitePanel(p),
    ...elsewhere,
    bar,
    ...(more ? [h('p', { className: 'note' }, tn(more, '{n} more request waiting', '{n} more requests waiting'))] : []),
  ]
}

// Watch-only accounts: what goes out to the device with the key, and what comes back from it.
const offlineNote = () => t('This account is watch-only. Sign this request in Plain Wallet on the device that holds its key (Settings → Sign a request), then bring back what it gives you.')
/** The request, to copy (or save, outside the apps). `kept`: once it's out, before a toolbar popup closing on a save can lose it. */
function requestOut(text: string, kept: () => unknown = () => {}) {
  return [h('label', {}, t('Request to sign'), codeBox({ value: text, readOnly: true, rows: 4 })),
    h('div', { className: 'row' },
      h('button', { onclick: (e: Event) => { copy(text)(e); void kept() } }, t('Copy request')),
      ...(extras.files ? [h('button', { onclick: async () => { await kept(); saveFile(text, 'plainwallet-request.json') } }, t('Save to file'))] : []))]
}
function responseIn() {
  const box = codeBox({ placeholder: '0x…' })
  return { box, nodes: [h('label', {}, t('Signed by the other device'), box), ...(extras.files ? [loadButton(box)] : [])] }
}
/** A transaction as signed, read from its own bytes: nothing fetched, so the offline device shows it the same way. */
function txRows(s: State, tx: ReturnType<typeof parseTransaction>) {
  const known = s.networks.find((n) => n.id === tx.chainId)
  const network = known ?? { id: tx.chainId!, name: t('Not in this wallet'), rpc: '', symbol: t('native units') }
  const token = s.tokens[network.id]?.find((t) => t.address.toLowerCase() === tx.to?.toLowerCase())
  const fee = (tx.gas ?? 0n) * (tx.maxFeePerGas ?? tx.gasPrice ?? 0n)
  return { summary: describeCall(tx.data, token), rows: [
    [t('Network'), networkLabel(network)], [t('To'), tx.to ? getAddress(tx.to) : t('(new contract)')], [t('Value'), `${formatEther(tx.value ?? 0n)} ${network.symbol}`],
    // OP-stack chains add a fee for posting to Ethereum on top, which isn't in the transaction
    [t('Max gas fee'), known ? feeValue(known, fee) : `${formatEther(fee)} ${network.symbol}`], [t('Nonce'), String(tx.nonce ?? 0)], [t('Data'), tx.data ?? '0x'],
  ] as Row[] }
}
/** After a broadcast: the hash, then whether it made it. Waited for outside run(): the dialog stays closable. */
function submitted(content: HTMLElement, network: Network, from: string, { hash, unsure }: Outcome) {
  const status = h('strong', { className: unsure ? 'warn' : 'pending' }, unsure ? t('The network hasn’t confirmed that it got this transaction: it may or may not have been sent. Check Transactions before you send it again.') : t('Submitted, waiting for it to be included…'))
  content.replaceChildren(status, ...(unsure ? [h('p', {}, `${t('RPC error')}: ${unsure}`)] : []), h('p', { className: 'mono' }, hash), h('button', { onclick: copy(hash) }, t('Copy hash')),
    h('button', { className: 'primary', onclick: () => openDebank(from) }, t('View on DeBank')))
  void mined(network, hash).then(
    (receipt) => {
      if (receipt.transactionHash !== hash) return Object.assign(status, { className: '', textContent: t('Replaced or dropped') })
      if (receipt.status !== 'success')
        return Object.assign(status, { className: 'stamp', textContent: t('Failed. The transaction was included but reverted; only the fee was spent.') })
      Object.assign(status, { className: '', textContent: t('Confirmed. The transaction succeeded.') })
      // Closed by you, not by the wallet locking (which closes every dialog).
      content.closest('dialog')?.addEventListener('close', async () => { if (await isUnlocked()) extras.confirmed() })
    },
    () => unsure || Object.assign(status, { className: '', textContent: t('Not included after 10 minutes. Check it on DeBank.') }))
}
/** A transaction exported from a watch-only account: out to the device with the key, back in, broadcast. */
function exportedTx(s: State, content: HTMLElement, run: ReturnType<typeof modal>['run'], text: string) {
  const request = parseRequest(text) as { from: `0x${string}`; transaction: `0x${string}`; replaces?: true }
  const tx = parseTransaction(request.transaction)
  const { rows, summary } = txRows(s, tx)
  const back = responseIn()
  content.replaceChildren(
    slip(summary, [[t('From'), request.from], ...rows]),
    h('p', {}, offlineNote()), ...requestOut(text), ...back.nodes,
    h('p', {}, t('The wallet keeps it under “Waiting for a signature” on its home screen until you broadcast or discard it.')),
    decide(t('Discard'), run(() => keepExported(text, false)), consent(t('Broadcast'), run(async () => {
      const network = s.networks.find((n) => n.id === tx.chainId)
      if (!network) throw new Error(t('Add chain {id} under networks to broadcast this', { id: tx.chainId! }))
      const sent = await sendSigned(network, await checkResponse(request, back.box.value), request)
      if (!sent.unsure) await keepExported(text, false) // otherwise still there to broadcast again
      submitted(content, network, request.from, sent)
    }, false))))
}
function waitingDialog(s: State) {
  const { content, run } = modal(t('Waiting for a signature'))
  content.append(h('p', {}, t('Transactions exported from watch-only accounts. Bring one back signed to broadcast it.')),
    ...waiting.flatMap((text) => {
      try {
        const { from, transaction } = parseRequest(text) as { from: string; transaction: `0x${string}` }
        const { rows, summary } = txRows(s, parseTransaction(transaction))
        return [slip(summary, [[t('From'), from], ...rows], h('button', { className: 'primary', onclick: () => exportedTx(s, content, run, text) }, t('Continue')))]
      } catch { return [] } // only something else writing to storage gets one here: nothing to show
    }))
}
/** Every transaction this wallet sent, newest first and on whichever network, with where each stands; one still
 * waiting can be sped up or cancelled. Kept only on this device. */
function sentDialog(s: State) {
  const { content, run } = modal(t('Transactions'))
  const showList = async () => {
    const entries = (await Promise.all((await sentTxs()).map(async (e) => {
      try {
        const tx = parseTransaction(e.raw)
        return { e, tx, from: getAddress(await recoverTransactionAddress({ serializedTransaction: e.raw as any })) }
      } catch { return [] } // only something else writing to storage gets one here: nothing to show
    }))).flat().toReversed()
    // a speed-up or cancel shares its nonce with what it replaces: only the newest of them can be replaced again
    const newest = (x: (typeof entries)[number]) => entries.find((y) => y.tx.chainId === x.tx.chainId && y.from === x.from && y.tx.nonce === x.tx.nonce) === x
    content.replaceChildren(h('p', {}, entries.length ? t('Transactions this wallet sent, kept only on this device.') : t('Nothing sent from this wallet yet. Transactions it sends from now on show up here, kept only on this device.')), ...entries.map((x) => {
      const { e, tx, from } = x
      const network = s.networks.find((n) => n.id === tx.chainId)
      const { rows, summary } = txRows(s, tx)
      const status = h('strong', { className: 'skeleton' })
      const actions = h('div', { className: 'row', hidden: true },
        h('button', { onclick: run(() => replaceReview(x, true), false) }, t('Cancel transaction')),
        h('button', { className: 'primary', onclick: run(() => replaceReview(x, false), false) }, t('Speed up')))
      const label = { pending: t('Pending'), confirmed: t('Confirmed'), failed: t('Failed'), replaced: t('Replaced or dropped') }
      const show = (st: keyof typeof label) => Object.assign(status, { className: st === 'pending' ? 'pending' : st === 'failed' ? 'stamp' : '', textContent: label[st] })
      if (e.done) show(e.done)
      else if (!network) status.hidden = true
      else void sentStatus(network, e.raw).then((st) => {
        if (st !== 'pending') return void (show(st), settleSent(e.raw, st))
        if (!newest(x)) return void show('replaced') // until one of them is included; not kept, since it could still be this one
        show(st)
        const index = s.addresses.findIndex((a) => a.toLowerCase() === from.toLowerCase())
        actions.hidden = index < 0 || watching.has(s.addresses[index]!) // the key is on another device, or the account is gone
      }, () => Object.assign(status, { className: 'warn', textContent: t('Can’t reach {network}’s RPC.', { network: network.name }) }))
      const entry = slip(summary, [[t('From'), from], ...rows.filter(([k]) => k !== t('Data')).map(([k, v]): Row => (k === t('Network') && !network ? [k, `${e.network} (${tx.chainId})`] : [k, v])),
        ...(e.site ? [[t('From site'), e.site] as Row] : []), [t('Sent'), new Date(e.at).toLocaleString()]],
        h('button', { onclick: copy(keccak256(e.raw)) }, t('Copy hash')), actions)
      entry.prepend(status)
      return entry
    }), h('button', { onclick: () => openDebank(s.addresses[s.active]!) }, icon(icons.history), t('Transaction history on DeBank')))
  }
  /** What a speed-up or cancel would sign, at fees that work now; sent only once you approve it. */
  const replaceReview = async ({ e, from }: { e: Sent; from: `0x${string}` }, cancel: boolean) => {
    const network = s.networks.find((n) => n.id === parseTransaction(e.raw).chainId)!
    const { request } = await replacement(network, e.raw, cancel)
    const { rows, summary } = txRows(s, request as ReturnType<typeof parseTransaction>)
    content.replaceChildren(
      h('p', { className: 'callout warn' }, cancel
        ? t('Cancel: a transfer of nothing to yourself at the same nonce, for a higher fee. If it is included first, the original never happens.')
        : t('Speed up: the same transaction again at its nonce, for a higher fee. Whichever one is included first counts.')),
      slip(summary, [[t('From'), from], ...rows]),
      decide(t('Back'), run(showList, false), consent(t('Send'), run(async () => {
        const index = s.addresses.findIndex((a) => a.toLowerCase() === from.toLowerCase())
        const signed = await (await signer(index, s.addresses[index]!)).signTransaction(request)
        submitted(content, network, from, await broadcast(network, signed, e.site))
      }, false))))
  }
  void run(showList, false)()
}
/** The other end: this device holds the key, and signs what a watch-only one exported. Nothing is fetched. */
function signDialog(s: State) {
  const { content, run } = modal(t('Sign a request'))
  const box = codeBox({ rows: 5, placeholder: '{"plainwallet":"sign",…}' })
  const review = run(async () => {
    const r = parseRequest(box.value)
    const index = s.addresses.indexOf(r.from)
    if (index < 0 || watching.has(r.from)) throw new Error(t('This wallet doesn’t hold the key for {address}', { address: r.from }))
    const site: Row[] = r.origin ? [[t('Site'), t('{site} (as the other device saw it)', { site: r.origin })]] : []
    let shown: Node[], sign: (a: Awaited<ReturnType<typeof signer>>) => Promise<`0x${string}`>
    if ('transaction' in r) {
      const tx = parseTransaction(r.transaction)
      const { rows, summary } = txRows(s, tx)
      shown = [h('h3', {}, tx.to ? t('Sign transaction') : t('Sign contract deployment')), ...(summary ? [h('strong', {}, summary)] : []), rowList([...site, [t('Account'), r.from], ...rows])]
      sign = (a) => a.signTransaction(tx)
    } else if ('message' in r) {
      const { title, text } = describe({ method: 'personal_sign', detail: r.message } as Pending)
      // The same EIP-4361 check the other device made, should it have skipped it.
      const foreign = r.origin && foreignSignIn(text!, r.origin)
      if (foreign) throw new Error(t('Refused: this sign-in message is for {domain}, not {site}', { domain: foreign, site: r.origin! }))
      shown = [h('h3', {}, title), rowList([...site, [t('Account'), r.from]]), h('pre', {}, text!)]
      sign = (a) => a.signMessage({ message: r.message })
    } else {
      const { view, summary } = signedView(r.typedData)
      const { title, rows = [] } = describe({ method: 'eth_signTypedData_v4', detail: view } as Pending)
      shown = [h('h3', {}, title), ...(summary ? [h('strong', { className: 'stamp' }, say(summary))] : []), rowList([...site, [t('Account'), r.from], ...rows])]
      sign = (a) => a.signTypedData(r.typedData)
    }
    content.replaceChildren(h('div', { className: 'slip' }, ...shown),
      decide(t('Back'), () => content.replaceChildren(...form), consent(t('Sign'), run(async () => {
        // The check the other device will make, before you carry it back.
        const signed = await checkResponse(r, await sign(await signer(index, r.from)))
        content.replaceChildren(h('p', {}, t('Signed. Take this back to the watch-only device and paste it there.')),
          h('label', {}, t('Signed'), codeBox({ value: signed, readOnly: true, rows: 4 })),
          h('div', { className: 'row' }, h('button', { onclick: copy(signed) }, t('Copy')),
            ...(extras.files ? [h('button', { onclick: () => saveFile(signed, 'plainwallet-signed.txt') }, t('Save to file'))] : [])))
      }, false))))
  }, false)
  const form = [h('p', {}, t('For a watch-only account on another device: paste the request it gave you, check it here, and sign it with the key this wallet holds. Nothing is sent anywhere.')),
    h('label', {}, t('Request'), box), ...(extras.files ? [loadButton(box)] : []), h('button', { className: 'primary', onclick: review }, t('Review'))]
  content.append(...form)
}

/** Native dialogs keep unfinished input intact when an action fails. Actions check the vault key themselves
 * (lib/store.ts), and every dialog closes when the wallet locks. */
function modal(title: string) {
  const content = h('div', { className: 'dialog-content' })
  const failure = h('p', { className: 'error', role: 'alert', hidden: true })
  const heading = h('h2', { id: `dialog-${crypto.randomUUID()}` }, title)
  const dialog = h('dialog', { onclose: () => dialog.remove() },
    h('div', { className: 'sheet-head' }, heading, h('button', { className: 'icon', title: t('Close'), ariaLabel: t('Close'), onclick: () => dialog.close() }, icon(icons.close))),
    content, failure)
  dialog.setAttribute('aria-labelledby', heading.id)
  let busy = false
  dialog.oncancel = (e) => { if (busy) e.preventDefault() }
  // A tap on the backdrop closes it too, as Escape does (pointerdown and click both outside: not a text selection
  // dragged out of it).
  let outside = false
  const away = (e: MouseEvent) => {
    const r = dialog.getBoundingClientRect()
    return e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  }
  dialog.onpointerdown = (e) => { outside = away(e) }
  dialog.onclick = (e) => { if (outside && away(e) && !busy) dialog.close() }
  const run = (fn: () => unknown, close = true) => async () => {
    if (busy) return
    busy = true
    failure.hidden = true
    const buttons = [...dialog.querySelectorAll('button')].map((button) => [button, button.disabled] as const)
    buttons.forEach(([button]) => (button.disabled = true))
    try {
      await fn()
      if (close) dialog.close()
      await render()
    } catch (e) {
      failure.textContent = shown(e)
      failure.hidden = false
    } finally {
      busy = false
      buttons.forEach(([button, disabled]) => (button.disabled = disabled))
    }
  }
  /** Leaves this dialog for another one (`next` opens it). */
  const go = (next: () => unknown) => run(async () => { dialog.close(); await next() })
  document.body.append(dialog)
  dialog.showModal()
  return { content, run, go, dialog }
}
type Run = ReturnType<typeof modal>['run']
/** Things to take off a list one by one (tokens, connected sites), the list saying so once none are left. */
function removable(run: Run, label: string, none: string, entries: { title: string; sub?: string[]; mono?: boolean; remove: () => Promise<unknown> }[]) {
  const box = list()
  const empty = () => { if (!box.childElementCount) box.append(h('p', { className: 'note' }, none)) }
  for (const { remove, ...shown } of entries) {
    const row: HTMLElement = item({ ...shown, end: h('button', { className: 'quiet danger', onclick: run(async () => { await remove(); row.remove(); empty() }, false) }, label) })
    box.append(row)
  }
  empty()
  return box
}

const shortAddress = (address: string) => `${address.slice(0, 8)}…${address.slice(-6)}`
const networkLabel = (n: Network) => `${n.name} (${n.id})`
const option = (value: string | number, text: string, selected = false) => h('option', { value, selected }, text)
const accountName = (s: State, i: number) => s.nicknames[s.addresses[i]!] || t('Account {n}', { n: i + 1 })
/** An account by its name, wherever it is mentioned; one no longer in the wallet by its address. */
const nameOf = (s: State, address: string) => {
  const i = (s.addresses as string[]).indexOf(address)
  return i < 0 ? shortAddress(address) : accountName(s, i)
}
const accountOptions = (s: State) => s.addresses.map((a, i) => option(i, `${accountName(s, i)} — ${shortAddress(a)}${watching.has(a) ? ` ${t('(watch-only)')}` : ''}`, i === s.active))

/** The accounts, to switch between and rename; adding and removing them is in Manage accounts. */
function accountSheet(s: State) {
  const { content, run, go } = modal(t('Account'))
  content.append(list(...s.addresses.map((a, i) => item({
    title: accountName(s, i), sub: [h('span', { className: 'mono' }, shortAddress(a)), ...(watching.has(a) ? [` ${t('(watch-only)')}`] : [])],
    onclick: run(() => save({ active: i })), chosen: i === s.active,
    end: iconButton(t('Edit account nickname'), icons.edit, go(() => nicknameDialog(s, a))),
  }))), h('button', { onclick: go(() => accountDialog(s)) }, t('Manage accounts…')))
}
/** The networks, to switch between; editing and adding them is in Manage networks. */
function networkSheet(s: State) {
  const { content, run, go } = modal(t('Network'))
  content.append(list(...s.networks.map((n) => item({
    title: n.name, sub: [`${t('Chain ID')} ${n.id} · ${n.symbol}`], onclick: run(() => save({ chainId: n.id })), chosen: n.id === s.chainId,
  }))), h('div', { className: 'row' }, h('button', { onclick: go(() => networkDialog(s, true)) }, t('Add network…')),
    h('button', { onclick: go(() => networkDialog(s)) }, t('Manage networks'))))
}

async function accountDialog(s: State) {
  const { content, run, dialog } = modal(t('Manage accounts'))
  const groups = await accountGroups()
  // Loading/decrypting may finish after another view locked the wallet.
  if (!dialog.open || !(await isUnlocked())) { dialog.close(); return }
  const label = (a: { index: number; address: string }) => s.nicknames[a.address] || t('Account {n}', { n: a.index + 1 })
  let generated = ''
  const choose = () => {
    generated = ''
    let seedNumber = 0, keyNumber = 0, watchNumber = 0
    content.replaceChildren(
      h('p', {}, t('Accounts are grouped by their saved seed phrase or imported private key. Secrets are not shown here.')),
      ...groups.map((group) => {
        const source = group.accounts[0]!
        const title = group.type === 'seed' ? t('Seed phrase {n}', { n: ++seedNumber }) : group.type === 'watch' ? t('Watch-only address {n}', { n: ++watchNumber }) : t('Imported private key {n}', { n: ++keyNumber })
        // A group: its accounts as rows, each removable; a seed's own actions under them
        const isSeed = group.type === 'seed'
        return h('section', { className: 'dialog-content' }, h('h3', { className: 'label' }, title),
          list(...group.accounts.map((a) => item({
            title: label(a), sub: [h('span', { className: 'mono' }, a.address, ...(a.addressIndex !== undefined ? [h('br'), `m/44'/60'/0'/0/${a.addressIndex}`] : []))],
            end: h('button', { className: 'quiet danger', onclick: () => remove([a], false, isSeed, group.type === 'watch') }, t('Remove account')),
          })), ...(isSeed ? [item({ title: t('Generate account from this seed'), onclick: run(() => addDerivedAccount(source.index, source.address)) })] : [])),
          ...(isSeed ? [h('button', { className: 'quiet danger', onclick: () => remove(group.accounts, true, true) }, t('Remove seed phrase group'))] : []))
      }),
      menu([t('Generate new seed phrase'), generate], [t('Import private key'), () => importSecret(false)],
        [t('Import seed phrase'), () => importSecret(true)], [t('Watch an address'), watchAddress]))
  }
  const back = () => h('button', { className: 'quiet back', onclick: choose }, t('Back'))
  const generate = () => {
    generated = newMnemonic()
    const backedUp = h('input', { type: 'checkbox' })
    const create = h('button', { className: 'primary', disabled: true, onclick: run(async () => {
      if (!backedUp.checked || !generated) throw new Error(t('Back up the new seed phrase first'))
      await addWallet(generated)
      generated = ''
    }) }, t('Create wallet'))
    backedUp.onchange = () => (create.disabled = !backedUp.checked)
    content.replaceChildren(back(), h('h3', {}, t('Your new seed phrase')),
      h('p', {}, t('This creates an independent wallet, not another account from an existing seed. Write these 12 words down on paper, in order, and keep them private. Nothing is saved until you confirm.')),
      h('ol', {}, ...generated.split(' ').map((word) => h('li', {}, word))),
      h('label', { className: 'acknowledgment' }, backedUp, t('I saved this new seed phrase somewhere safe.')), create)
  }
  const remove = (accounts: { index: number; address: string }[], wholeSeed: boolean, fromSeed: boolean, watch = false) => {
    if (watch) return content.replaceChildren(back(), h('h3', {}, t('Remove watch-only address?')),
      h('strong', {}, label(accounts[0]!)), h('p', { className: 'mono' }, accounts[0]!.address),
      h('p', {}, t('This removes the address, its nickname and site connections from this wallet. Its key, on the other device, is not affected.')),
      h('button', { className: 'danger', onclick: run(() => removeAccount(accounts[0]!.index, accounts[0]!.address)) }, t('Remove this address')))
    const backedUp = h('input', { type: 'checkbox' })
    const confirm = h('button', { className: 'danger', disabled: true, onclick: run(() => {
      if (!backedUp.checked) throw new Error(t('Confirm your backup first'))
      return wholeSeed ? removeSeedGroup(accounts) : removeAccount(accounts[0]!.index, accounts[0]!.address)
    }) }, wholeSeed ? t('Remove seed phrase and all listed accounts') : t('Remove this account'))
    backedUp.onchange = () => (confirm.disabled = !backedUp.checked)
    content.replaceChildren(back(), h('h3', {}, wholeSeed ? t('Remove seed phrase group?') : t('Remove account?')),
      ...accounts.flatMap((a) => [h('strong', {}, label(a)), h('p', { className: 'mono' }, a.address)]),
      h('p', { className: 'callout stamp' }, t('This removes local wallet access, nicknames and site connections from this device. It does not delete or move on-chain funds. Without a backup, you may permanently lose access.')),
      ...(fromSeed ? [h('p', {}, wholeSeed ? t('The seed phrase and every listed account will be removed. Independently imported private keys are not part of this group.') : t('Other accounts from this seed stay available. The seed is removed only when its last account is removed; you can restore this account with your backup and the derivation path shown in Manage accounts.'))] : []),
      h('p', {}, t('To remove every account, lock the wallet and use Forgot password? → Reset wallet.')),
      h('label', { className: 'acknowledgment' }, backedUp, t('I have the seed phrase or private key for these accounts backed up elsewhere.')), confirm)
  }
  const importSecret = (mnemonic: boolean) => {
    const { input, note } = secretBox()
    input.placeholder = mnemonic ? t('Seed phrase') : t('Private key')
    content.replaceChildren(back(), h('label', {}, mnemonic ? t('Seed phrase') : t('Private key'), input), note,
      h('button', { className: 'primary', onclick: run(() => {
        const secret = parseSecret(input.value)
        if (secret.startsWith('0x') === mnemonic) throw new Error(mnemonic ? t('Enter a seed phrase, not a private key') : t('Enter a private key, not a seed phrase'))
        return addWallet(secret)
      }) }, mnemonic ? t('Import seed phrase') : t('Import private key')))
  }
  const watchAddress = () => {
    const address = h('input', { placeholder: '0x…', spellcheck: false, autocomplete: 'off' })
    content.replaceChildren(back(), h('p', {}, watchNote()), h('label', {}, t('Address'), address),
      h('button', { className: 'primary', onclick: run(() => addWallet({ watch: parseAddress(address.value) })) }, t('Watch address')))
  }
  dialog.addEventListener('close', () => { generated = ''; content.replaceChildren() })
  choose()
}
function nicknameDialog(s: State, address = s.addresses[s.active]!) {
  const { content, run } = modal(t('Account nickname'))
  const name = field(t('Nickname'), { value: s.nicknames[address] || '', maxLength: 40, placeholder: t('e.g. Savings') })
  content.append(h('p', { className: 'mono' }, address), name.el,
    h('button', { className: 'primary', onclick: run(async () => {
      const nickname = name.input.value.trim()
      await save((now) => {
        const nicknames = { ...now.nicknames }
        if (nickname) nicknames[address] = nickname
        else delete nicknames[address]
        return { nicknames }
      })
    }) }, t('Save nickname')))
}

function networkDialog(s: State, adding = false) {
  const { content, run } = modal(t('Manage networks'))
  const selected = h('select', {}, ...s.networks.map((n) => option(n.id, n.name, !adding && n.id === s.chainId)), option('add', t('Add network…'), adding))
  const name = field(t('Name')), id = field(t('Chain ID'), { type: 'number', min: 1 })
  const url = field(t('RPC URL'), { spellcheck: false }), symbol = field(t('Currency symbol'))
  const picker = h('label', {}, t('Network'), selected)
  let custom = false
  // Adding starts with a choice: chainlist.org adds through the site's wallet_addEthereumChain (and its approval slip).
  const choice = [
    h('button', { className: 'primary', onclick: () => openTab('https://chainlist.org/') }, t('Add from chainlist.org')),
    h('button', { onclick: () => { custom = true; populate() } }, t('Add custom network')),
  ]
  const populate = () => {
    const current = s.networks.find((n) => String(n.id) === selected.value)
    const choosing = !current && !custom
    content.replaceChildren(picker, ...(choosing ? choice : [name.el, id.el, url.el, symbol.el, commit, remove]))
    name.input.value = current?.name || ''
    id.input.value = current ? String(current.id) : ''
    id.input.disabled = !!current
    url.input.value = current?.rpc || ''
    symbol.input.value = current?.symbol || 'ETH'
    remove.disabled = !current || s.networks.length < 2
    commit.textContent = current ? t('Save network') : t('Add network')
  }
  const commit = h('button', { className: 'primary', onclick: run(async () => {
    const n: Network = { id: Number(id.input.value), name: name.input.value.trim(), rpc: url.input.value.trim(), symbol: symbol.input.value.trim() }
    if (!/^https?:\/\/\S+$/.test(n.rpc)) throw new Error(t('RPC must be an http(s) URL'))
    if (!Number.isSafeInteger(n.id) || n.id <= 0 || !n.name || !n.symbol) throw new Error(t('Fill in every network field'))
    const isNew = selected.value === 'add'
    await save((current) => {
      if (isNew && current.networks.some((x) => x.id === n.id)) throw new Error(t('That chain ID already exists; select it to edit'))
      if (!isNew && !current.networks.some((x) => x.id === n.id)) throw new Error(t('This network was removed; reopen the network editor'))
      return { networks: isNew ? [...current.networks, n] : current.networks.map((x) => x.id === n.id ? n : x), chainId: isNew ? n.id : current.chainId }
    })
  }) }, '')
  const remove = h('button', { className: 'danger', onclick: run(async () => {
    const removed = Number(selected.value)
    await save((current) => {
      const networks = current.networks.filter((n) => n.id !== removed)
      if (!networks.length) throw new Error(t('Keep at least one network'))
      return { networks, chainId: current.chainId === removed ? networks[0]!.id : current.chainId }
    })
  }) }, t('Delete network'))
  selected.onchange = () => { custom = false; populate() }
  populate()
}

function exportDialog(s: State) {
  const { content, run, dialog } = modal(t('Export seeds / private keys'))
  const selected = h('select', {}, ...accountOptions(s).filter((o) => !watching.has(s.addresses[Number(o.value)]!)))
  const pw = field(t('Enter your password again'), { type: 'password', autocomplete: 'off' })
  const reveal = run(async () => {
    const index = Number(selected.value)
    selected.disabled = true
    try {
      const exported = await exportAccount(index, pw.input.value)
      if (!dialog.open || !(await isUnlocked())) return
      // No copy buttons: the wallet never puts a secret on the system clipboard itself.
      const secretField = (label: string, value: string) => [h('label', {}, label, codeBox({ value, readOnly: true }))]
      content.replaceChildren(
        h('p', { className: 'mono' }, s.addresses[index]!),
        h('p', {}, t('Keep these secrets private. Anyone with them can control your funds.')),
        ...(exported.mnemonic ? [h('p', {}, t('This seed phrase restores all accounts generated from it.')), ...secretField(t('Seed phrase'), exported.mnemonic)]
          : [h('p', {}, t('This account was imported by private key; no seed phrase is stored for it.'))]),
        ...secretField(t('Private key'), exported.privateKey),
        ...(exported.path ? [h('p', { className: 'mono' }, t('Derivation path: {path}', { path: exported.path }))] : []))
    } finally {
      pw.input.value = ''
      selected.disabled = false
    }
  }, false)
  pw.input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); void reveal() } }
  dialog.addEventListener('close', () => {
    pw.input.value = ''
    content.querySelectorAll('textarea').forEach((input) => { input.value = '' })
    content.replaceChildren()
  })
  content.append(h('p', {}, t('Select an account and enter your password to reveal its stored seed phrase and private key.')),
    h('label', {}, t('Account'), selected), pw.el,
    h('button', { className: 'primary', onclick: reveal }, t('Reveal secrets')))
}

function sendDialog(s: State, network: Network, tokens: Token[]) {
  const index = s.active, from = s.addresses[index]!
  const { content, run } = modal(t('Send on {network}', { network: network.name }))
  const asset = h('select', {}, option('', network.symbol), ...tokens.map((t, i) => option(i, t.symbol)))
  const to = field(t('To address'), { placeholder: '0x…', spellcheck: false, autocomplete: 'off' })
  const amount = field(t('Amount'), { placeholder: '0.0', inputMode: 'decimal', autocomplete: 'off' })
  const review = run(async () => {
    const token = asset.value === '' ? undefined : tokens[Number(asset.value)]!
    const recipient = parseAddress(to.input.value)
    if (recipient === zeroAddress) throw new Error(t('That is the zero address: anything sent there is burned'))
    if (recipient === token?.address) throw new Error(t('That is the token’s own contract: tokens sent there are almost always lost'))
    const decimals = token?.decimals ?? 18, value = parseAmount(amount.input.value, decimals)
    show(await prepare(network, from, token
      ? { to: token.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [recipient, value] }) }
      : { to: recipient, value }))
    // `refused`: why the network turned down the last try's fee, which this one raises to what works now.
    function show(prepared: Awaited<ReturnType<typeof prepare>> & { replaces?: number }, refused?: 'replace' | 'fees') {
      const { request, fee } = prepared
      const watch = watching.has(from)
      const confirm = consent(watch ? t('Export to sign') : t('Send'), run(async () => {
        const again = async (e: unknown) => {
          const why = feeRefusal(e)
          if (!why) throw e
          return show(await refee(network, prepared, refusedAt(e)), why)
        }
        if (watch) {
          let nonce
          try { nonce = prepared.replaces ?? await nextNonce(network, from) } catch (e) { return again(e) }
          // Kept right away: a toolbar popup closes as soon as you switch to anything else.
          const text = requestText({ from, transaction: serializeTransaction(unsigned(request, nonce)), ...(prepared.replaces != null && { replaces: true as const }) })
          await keepExported(text, true)
          return exportedTx(s, content, run, text)
        }
        let sent
        try { sent = await send(network, await signer(index, from), prepared) } catch (e) { return again(e) }
        submitted(content, network, from, sent)
      }, false))
      content.replaceChildren(
        ...(refused ? [h('p', { className: 'callout warn', role: 'alert' }, refused === 'replace'
          ? t('Another transaction from this account is waiting with the same nonce. This one takes its place, for a higher fee.')
          : t('Network fees went up, and the network refused the old fee. This is what it charges now.'))] : []),
        slip(undefined, [
          [t('Network'), networkLabel(network)], [t('From'), from], [t('To'), recipient],
          [t('Amount'), `${formatUnits(value, decimals)} ${token?.symbol ?? network.symbol}`],
          ...(token ? [[t('Token contract'), token.address] as Row] : []),
          [t('Estimated max fee'), feeValue(network, fee)],
        ]),
        ...secondOpinion('transaction', {
          network: network.name, to: request.to!, value: `${formatEther(request.value ?? 0n)} ${network.symbol}`,
          call: describeCall(request.data, token, english) ?? 'none',
        }, () => txChecks(network, from, request)),
        decide(t('Back'), () => content.replaceChildren(...form), confirm))
    }
  }, false)
  const form = [h('label', {}, t('Asset'), asset), to.el, amount.el, h('button', { className: 'primary', onclick: review }, t('Review'))]
  content.append(...form)
}

function tokenDialog(network: Network, tokens: Token[]) {
  const { content, run } = modal(t('Tokens on {network}', { network: network.name }))
  const listed = removable(run, t('Remove'), t('No tokens on this network.'), tokens.map((token) => ({
    title: token.symbol, sub: [token.address],
    remove: () => save((now) => ({ tokens: { ...now.tokens, [network.id]: (now.tokens[network.id] ?? []).filter((x) => x.address !== token.address) } })),
  })))
  const address = field(t('Token contract address'), { placeholder: '0x…', spellcheck: false, autocomplete: 'off' })
  content.append(listed, address.el, h('button', { className: 'primary', onclick: run(async () => {
      const token = await tokenInfo(network, address.input.value)
      await save((now) => {
        const list = now.tokens[network.id] ?? []
        if (list.some((t) => t.address === token.address)) throw new Error(t('{token} is already listed', { token: token.symbol }))
        return { tokens: { ...now.tokens, [network.id]: [...list, token] } }
      })
    }) }, t('Add token')))
}

async function settingsDialog(s: State) {
  const { content, run, go } = modal(t('Settings'))
  const locks = h('input', { type: 'checkbox', className: 'switch', role: 'switch', checked: await autolock() })
  locks.onchange = run(() => setAutolock(locks.checked), false)
  const sites = removable(run, t('Disconnect'), t('No connected sites.'), Object.entries(s.connections).map(([site, accounts]) => ({
    title: site, mono: true, sub: [accounts.map((a) => nameOf(s, a)).join(', ')],
    remove: () => save((now) => ({ connections: Object.fromEntries(Object.entries(now.connections).filter(([o]) => o !== site)) })),
  })))
  const jev = field(t('API key'), { type: 'password', value: jevKey, autocomplete: 'off', spellcheck: false })
  const version = browser.runtime.getManifest().version
  // Opening the sidebar needs the click's user gesture, so not through run(), which awaits first.
  const places = elsewhere().map(([label, open]): [string, () => unknown] => [label, async () => { try { await open() } catch (e) { error = shown(e); await render() } }])
  content.append(
    ...(places.length ? [menu(...places)] : []),
    menu([t('Manage accounts'), go(() => accountDialog(s))], [t('Export seeds / private keys'), go(() => exportDialog(s))],
      [t('Sign a request from a watch-only device'), go(() => signDialog(s))]),
    ...(extras.autolockSetting ? [list(h('label', { className: 'item toggle' }, t('Lock after 15 minutes without use'), locks)),
      h('p', { className: 'note' }, extras.autolockOff())] : []),
    h('h3', { className: 'label' }, t('Connected sites')), sites,
    h('details', { className: 'fold' },
      h('summary', {}, t('Jev transaction check:'), ' ', h('span', {}, jevKey ? t('on') : t('off'))),
      h('div', { className: 'dialog-content' },
        h('p', {}, t('Transactions are always simulated on your network’s RPC. With a typesafe.ai API key, each transaction and signature you review is also looked up on Blockscout and described to Jev, which says what it does and how likely it is a scam. Leave empty to turn that off.')),
        jev.el, h('button', { onclick: run(() => {
          const key = jev.input.value.trim()
          return key ? browser.storage.local.set({ jevKey: key }) : browser.storage.local.remove('jevKey')
        }) }, t('Save API key')))),
    ...extras.settings(),
    h('p', { className: 'about' }, h('span', {}, `Plain Wallet ${version}`),
      h('a', { href: 'https://github.com/backmeupplz/plainwallet', target: '_blank', rel: 'noreferrer' }, t('Source code on GitHub')),
      h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), feedback()) }, t('Send feedback…'))))
}

function mainScreen(s: State) {
  const address = s.addresses[s.active]!
  const name = accountName(s, s.active)
  // The account, top left: tap for the list of accounts.
  const account = h('button', { className: 'account', title: address, ariaLabel: `${t('Account')}: ${name}`, onclick: () => accountSheet(s) },
    h('strong', {}, name), ...(watching.has(address) ? [h('span', { className: 'tag' }, t('(watch-only)'))] : []), h('span', { className: 'chevron' }))
  const network = s.networks.find((n) => n.id === s.chainId)!
  // The network, over the balance it is the balance on: tap for the list of networks.
  const networkPill = h('button', { className: 'pill', title: networkLabel(network), ariaLabel: `${t('Network')}: ${networkLabel(network)}`, onclick: () => networkSheet(s) },
    h('span', { className: 'dot' }), network.name, h('span', { className: 'chevron' }))
  // The address under the balance, the whole of it one button that copies it.
  const shortened = h('span', { className: 'mono' }, shortAddress(address))
  const copyAddress = h('button', { className: 'chip', title: address, ariaLabel: t('Copy address'), onclick: copy(address, shortened) }, shortened, icon(icons.copy))
  const tokens = s.tokens[network.id] ?? []
  const decimals = [18, ...tokens.map((t) => t.decimals)]
  // The network's own coin large on the card, the tokens in a list under it
  const amounts = decimals.map((_, i) => h(i ? 'dd' : 'span', { className: 'skeleton' }))
  const hero = h('div', { className: 'hero', ariaBusy: 'true' }, amounts[0]!, h('span', {}, network.symbol))
  const list = tokens.length ? h('dl', { className: 'balances', ariaBusy: 'true' }, ...tokens.flatMap((token, i) => [h('dt', {}, token.symbol), amounts[i + 1]!]))
    : h('p', { className: 'note' }, t('No tokens on this network.'))
  const key = [network.id, network.rpc, address, ...tokens.map((t) => t.address)].join()
  // Offline, nothing to wait for: the RPC's retries would only keep the placeholders up.
  if (cached?.key !== key) cached = { key, values: navigator.onLine ? balances(network, address, tokens) : Promise.resolve(decimals.map(() => undefined)) }
  const { values } = cached
  // An offline device (the one holding a watch-only account's key, say) still signs.
  const unreachable = h('div', { className: 'dialog-content', hidden: true })
  const showUnreachable = () => {
    unreachable.hidden = false
    unreachable.replaceChildren(h('p', { className: 'warn callout' },`${navigator.onLine ? t('Can’t reach {network}’s RPC.', { network: network.name }) : t('This device is offline.')} ${t('Balances and sending need it; signing a request from a watch-only device doesn’t.')}`),
      h('button', { onclick: () => signDialog(s) }, t('Sign a request')))
  }
  if (!navigator.onLine) showUnreachable()
  // Stale fills after a re-render land in detached nodes, which is harmless.
  void values.then((v) => {
    if (v[0] == null) showUnreachable()
    if (v[0] == null && cached?.values === values) cached = undefined // RPC unreachable: try again on the next redraw
    list.ariaBusy = hero.ariaBusy = 'false'
    v.forEach((value, i) => {
      const exact = value == null ? '' : formatUnits(value, decimals[i]!)
      amounts[i]!.className = ''
      amounts[i]!.textContent = exact ? Number(exact).toLocaleString(undefined, { maximumFractionDigits: 6 }) : '—'
      amounts[i]!.title = exact
    })
  })
  return [
    h('header', {}, account, h('button', { className: 'quiet feedback', title: t('Feedback'), ariaLabel: t('Feedback'), onclick: feedback }, icon(icons.feedback), h('span', {}, t('Feedback'))),
      iconButton(t('Settings'), icons.settings, () => settingsDialog(s)), iconButton(t('Lock'), icons.lock, act(lock))),
    ...extras.home(),
    h('section', { className: 'card' }, networkPill, hero, copyAddress,
      h('div', { className: 'row actions' },
        h('button', { className: 'primary', onclick: () => sendDialog(s, network, tokens) }, icon(icons.send), t('Send')),
        h('button', { onclick: () => sentDialog(s) }, icon(icons.transactions), t('Transactions')))),
    ...(watching.has(address) ? [h('p', { className: 'note' }, t('Watch-only: you sign for this account on the device that holds its key.'))] : []),
    unreachable,
    ...(waiting.length ? [h('button', { onclick: () => waitingDialog(s) }, t('Waiting for a signature ({n})', { n: waiting.length }))] : []),
    h('section', { className: 'tokens' },
      h('div', { className: 'section-head' }, h('h3', { className: 'label' }, t('Tokens')), iconButton(t('Tokens'), icons.edit, () => tokenDialog(network, tokens))),
      list),
  ]
}

// The home screen's wallet in a block of its own, apart from the header and the apps' favorites: on a narrow screen
// just the rows under them; on a wide one (a tablet, an unfolded phone) a column beside the favorites (style.css).
function home([top, ...rest]: Node[]) {
  const aside = rest.filter((n) => n instanceof Element && n.classList.contains('favorites'))
  return [top!, ...aside, h('div', { className: 'wallet' }, ...rest.filter((n) => !aside.includes(n)))]
}

// Only reachable unlocked: that's when load() has the key to check the state with.
const tamperedScreen = () => [
  header(iconButton(t('Lock'), icons.lock, act(lock))),
  h('p', { className: 'callout stamp' }, t('{problem}. Your keys are safe in the encrypted vault, but the wallet won’t use an account list, networks, tokens or connected sites it can’t trust.', { problem: t(TAMPERED) })),
  h('button', { className: 'primary', onclick: act(repair) }, t('Rebuild from the vault')),
  h('p', {}, t('This restores your accounts from the vault and resets networks, tokens, nicknames and connected sites.')),
  feedbackLink(),
]

export async function render(stillCurrent = () => true) {
  const mine = ++renderId
  await language
  if (viewClosed || !stillCurrent()) return
  currentWindowId ??= (await browser.windows.getCurrent()).id
  const s = await load().catch((e: Error) => e)
  const pending: Pending[] = await browser.runtime.sendMessage({ type: 'pending' })
  const unlocked = await isUnlocked()
  if (mine !== renderId || viewClosed || !stillCurrent()) return
  requesting = pending.length > 0
  let screen: (Node | string)[]
  if (s instanceof Error) {
    // Anything but tampering is storage failing to answer (in the Mac app: the file it shares with Safari).
    screen = s.message === TAMPERED ? tamperedScreen() : [header(), h('div', { className: 'error', role: 'alert' }, t('Can’t read the wallet: {error}', { error: shown(s) })), feedbackLink()]
  } else if (seed) screen = seedScreen()
  else if (!s.vault) screen = [walletMode ? header() : brand(), ...walletForm(true), feedbackLink()]
  else if (!unlocked) screen = unlockScreen(pending[0])
  else {
    touch() // using the wallet pushes the auto-lock back
    jevKey = ((await browser.storage.local.get('jevKey')).jevKey as string | undefined) ?? ''
    ;[watching, waiting] = [new Set(await watchedAddresses()), await exported()]
    screen = pending.length ? approvalScreen(pending[0]!, pending.length - 1) : home(mainScreen(s))
  }
  if (mine !== renderId || viewClosed || !stillCurrent()) return
  if (s instanceof Error || seed || !s.vault || unlocked) invalidateUnlockView()
  app.replaceChildren(...(error ? [h('div', { className: 'error', role: 'alert' }, error)] : []), ...screen)
}

render()
addEventListener('online', () => void render())
addEventListener('offline', () => void render())
// Persistent views must return to the unlock screen when another view or the alarm locks the vault.
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session' || !('key' in changes || 'mined' in changes)) return
  if ('mined' in changes) cached = undefined
  if ('key' in changes) invalidateUnlockView()
  if (changes.key && !changes.key.newValue) {
    clearSetup()
    document.querySelectorAll('dialog').forEach((dialog) => dialog.close())
  }
  void render()
})
// ponytail: MV3 kills an idle service worker after ~30s, which would drop in-memory approvals; an open popup keeps it awake
setInterval(() => browser.runtime.sendMessage({ type: 'ping' }), 20_000)
