// The apps' wallet page (android/, ios/, macos/): the extension's background and popup in one page, on the API that
// entrypoints/android-shim.ts provides. The app shows it for the home screen and for approvals.
import background from '../background'
import { extras, h, rearm, render, toast } from '../popup/main'
import { SUPPORT } from '@/lib/feedback'
import { shown, t } from '@/lib/i18n'
import { isUnlocked, unlock, unlockWithKey } from '@/lib/store'
import { versionCode } from '@/package.json'

// Messages to and from the app, beyond what the shim handles itself.
const app = (globalThis as any).plainwalletApp as { send(msg: object): void; listen(fn: (msg: any) => void): void }

// The Mac app has no browser of its own (dapps use the Safari extension), so no favorites; and it keeps the auto-lock
// switch: the phones lock whenever you leave the app, the Mac only when it sleeps or its screen locks.
const mac = (globalThis as any).plainwalletNative.platform === 'macos'
// The phones' and tablets' app, which gets a wide layout on a tablet or an unfolded phone (style.css)
document.body.classList.toggle('mobile', !mac)

background.main()
extras.autolockSetting = mac
extras.files = false // copy and paste only: a web view has nowhere to save or pick a file
extras.autolockOff = () => t('When off, the wallet stays unlocked until you lock it, quit the app, or your Mac sleeps or locks its screen.')
// The phones may then ask for a store rating; they decide when (android/app/src/play/, ios/PlainWallet/RatingPrompt.swift).
if (!mac) extras.confirmed = () => app.send({ type: 'confirmed' })
// Send feedback: the app opens its mail app with the email, or, with none, copies it and says so here. The app names
// its platform, system and device model (message 'about', on start); the build is the store's versionCode everywhere.
extras.about = { platform: mac ? 'Mac' : 'Android', build: String(versionCode) }
extras.mail = ({ url, subject, body, text }) => app.send({ type: 'feedback', url, subject, body, text })

// The app just brought this page up: an approval, or you opened the wallet.
addEventListener('plainwallet-render', () => {
  asked = false
  void render()
})

// Sites starred in the app's browser, on top of the home screen, with the icons the app got from them. Labeled with
// the host, which a site can't choose the way it chooses its title.
if (!mac) extras.home = () => {
  const nav = h('nav', { className: 'favorites', ariaLabel: t('Favorite sites') })
  void browser.storage.local.get('favorites').then(({ favorites = [] }: { favorites?: { url: string; title: string; icon?: string }[] }) =>
    nav.replaceChildren(h('h3', { className: 'label' }, t('Favorite sites')), ...(favorites.length ? favorites.map(({ url, title, icon }) => {
      const host = new URL(url).hostname.replace(/^www\./, '')
      return h('button', { title: `${title} · ${url}`, onclick: () => browser.tabs.create({ url }) },
        icon ? h('img', { src: icon, alt: '' }) : h('span', {}, host[0]!.toUpperCase()), h('span', {}, host))
    }) : [h('p', {}, t('Tap ☆ in the address bar to pin a site here.'))])))
  return [nav]
}

// Fingerprint unlock (Face ID or Touch ID on iOS). The app keeps the vault key where only your fingerprint or face
// releases it (MainActivity.java: an Android Keystore key; ios/: the Keychain); what comes back still has to open the
// vault. Turning it on takes the password, the password keeps working, and export still asks for it.
let fingerprint = { available: false, enabled: false, name: 'fingerprint' }
let note = '' // why the last attempt didn't work
let asked = false // the prompt comes up by itself once each time the locked wallet is shown
let section: HTMLElement | undefined // Settings' fingerprint section, redrawn when the app reports a change

app.listen(async (msg) => {
  // The wallet just came on screen: its Approve and Send wait a moment, whenever they were drawn.
  if (msg.type === 'visible') return rearm()
  if (msg.type === 'about') return void (extras.about = { ...extras.about, platform: msg.platform, os: msg.os, device: msg.device })
  if (msg.type === 'feedback-copied') return toast(t('No email app opened, so the address and details are copied. Send them to {email}.', { email: SUPPORT }))
  // On start, on coming back to the app, and after any change: ask again, unless asking just failed (a lockout
  // would only fail again).
  if (msg.type === 'fingerprint') {
    fingerprint = { available: msg.available, enabled: msg.enabled, name: msg.name ?? 'fingerprint' }
    note = msg.error ?? ''
    if (!note) asked = false
    section?.replaceWith((section = settings(true)))
    if (!(await isUnlocked())) void render()
  } else if (msg.type === 'fingerprint-key') {
    // Unlocking redraws by itself (the session key changes); a key that doesn't fit leaves a note.
    await unlockWithKey(msg.key).then(() => (note = ''), (e: Error) => { note = shown(e); void render() })
  }
})

extras.unlock = () => {
  if (!fingerprint.enabled) return []
  if (!asked) {
    asked = true
    app.send({ type: 'fingerprint-unlock' })
  }
  return [h('button', { onclick: () => app.send({ type: 'fingerprint-unlock' }) }, fingerprint.name === 'fingerprint' ? t('Unlock with fingerprint') : t('Unlock with {method}', { method: fingerprint.name })),
    ...(note ? [h('p', { className: 'bad' }, note)] : [])]
}

function settings(open = false) {
  const { name } = fingerprint
  const pw = h('input', { type: 'password', autocomplete: 'off' })
  const failure = h('p', { className: 'bad' }, note)
  const turnOn = async () => {
    try {
      await unlock(pw.value) // checks the password; the key it derives is the one in use
      app.send({ type: 'fingerprint-enable', key: (await browser.storage.session.get('key')).key })
    } catch (e) {
      // unlock() in lib/store.ts throws 'Wrong password' untranslated, as a code (as on the unlock screen)
      failure.textContent = e instanceof Error && e.message === 'Wrong password' ? t('Wrong password. Please try again.') : shown(e)
    } finally {
      pw.value = ''
    }
  }
  return h('details', { className: 'fold', open },
    h('summary', {}, name === 'fingerprint' ? t('Fingerprint unlock:') : t('{method} unlock:', { method: name }), ' ', h('span', {}, fingerprint.enabled ? t('on') : t('off'))),
    h('div', { className: 'dialog-content' },
      h('p', {}, name === 'fingerprint'
        ? t('Unlock with your fingerprint instead of typing the password, which keeps working. Android keeps the wallet key behind your fingerprint; adding or removing a fingerprint on this device turns this off.')
        : t('Unlock with {method} instead of typing the password, which keeps working. This device keeps the wallet key behind {method}; changing {method} on it turns this off.', { method: name })),
      ...(fingerprint.enabled ? [h('button', { onclick: () => app.send({ type: 'fingerprint-disable' }) }, t('Turn off'))]
        : [h('label', {}, t('Your password'), pw), h('button', { className: 'primary', onclick: turnOn }, t('Turn on'))]),
      failure))
}
extras.settings = () => (fingerprint.available ? [(section = settings())] : [])
