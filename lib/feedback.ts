// Send feedback: the email the mail app opens with, filled in. Only the app, the system and the language: never an
// address, a balance, a transaction or anything else from the wallet.
export const SUPPORT = 'plainwallet@borodutch.com' // the address of the site, PRIVACY.md and the store listings

/** `platform`: "Extension", "Android", "iPhone", "iPad" or "Mac"; `os`: "Android 15", "Chrome 131 on macOS", say. */
export type About = { platform: string; version: string; build?: string; os?: string; device?: string; language?: string }

export function feedbackMail({ platform, version, build = '', os = '', device = '', language = '' }: About) {
  const subject = `Plain Wallet feedback (${platform} ${version})`
  const details = [['App', `Plain Wallet ${platform} ${version}${build && ` (${build})`}`], ['System', os], ['Device', device], ['Language', language]]
    .filter(([, x]) => x)
    .map(([k, x]) => `${k}: ${x}\n`)
    .join('')
  // Two empty lines to write in, then the details.
  const body = `\n\n--\n${details}`
  const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  const url = `mailto:${SUPPORT}?subject=${enc(subject)}&body=${enc(body.replace(/\n/g, '\r\n'))}`
  // What's copied where nothing opens the link.
  return { subject, body, url, text: `To: ${SUPPORT}\nSubject: ${subject}\n\n${details}` }
}

/** This browser and system as the email names them, e.g. "Chrome 131 on macOS". */
export function browserName(ua: string) {
  const b = ([['Edge', /Edg\/(\d+)/], ['Opera', /OPR\/(\d+)/], ['Firefox', /Firefox\/(\d+)/], ['Chrome', /Chrome\/(\d+)/], ['Safari', /Version\/(\d+)[.\d]* .*Safari/]] as const)
    .map(([n, r]) => [n, ua.match(r)] as const)
    .find(([, m]) => m)
  const os = ([['Android', /Android/], ['iOS', /iPhone|iPad/], ['ChromeOS', /CrOS/], ['macOS', /Mac OS X/], ['Windows', /Windows/], ['Linux', /Linux/]] as const).find(([, r]) => r.test(ua))
  return [b && `${b[0]} ${b[1]![1]}`, os?.[0]].filter(Boolean).join(' on ')
}
