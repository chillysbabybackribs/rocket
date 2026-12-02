// Keep a verification page as a place the user can finish, not as failed source content.
// A widget merely existing on an ordinary page does not mean it is blocking the user.
export const VERIFICATION_REQUIRED = 'BROWSER_VERIFICATION_REQUIRED'

export function verificationHeading(text: string): boolean {
  return /^(?:just a moment[.!…]*|(?:please\s+)?verify (?:that\s+)?you(?: are|[’']re) human[.!…]*|checking your browser[.!…]*|security verification[.!…]*)$/i.test(text.trim().replace(/\s+/g, ' '))
}

export function verificationResponse(headers: Record<string, string> | null | undefined): boolean {
  return Object.entries(headers ?? {}).some(([name, value]) => name.toLowerCase() === 'cf-mitigated' && value.toLowerCase().trim() === 'challenge')
}

export function verificationRead(text: string): boolean {
  return text.startsWith(`${VERIFICATION_REQUIRED}\n`)
    || verificationHeading(text.trim().split('\n')[0].replace(/^#\s*/, ''))
}

export function verificationNotice(tab: string, url: string): string {
  return `${VERIFICATION_REQUIRED}\n${url} · tab ${tab}\n\nThis page needs manual verification. Keep this tab open and show it to the user. Pause browser actions on this site while the user completes verification. Do not reload, replace the tab, or attempt the challenge automatically. When the user says verification is complete, read tab ${tab} without a URL and continue from its current page. This challenge is not source evidence.`
}
