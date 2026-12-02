// The globs `tab.route` takes. A model writes `*api/items*` or just `api/items`; both the
// protocol's Fetch.enable filter and the rule that answers a caught request read it the same way.

/** A route's glob as a test: * is any run, ? one character; a pattern without either matches anywhere in the URL. */
export function globToRegExp(pattern: string): RegExp {
  const glob = /[*?]/.test(pattern) ? pattern : `*${pattern}*`
  return new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
}

/** The same glob as Fetch.enable's urlPattern takes it. */
export function cdpPattern(pattern: string): string {
  return /[*?]/.test(pattern) ? pattern : `*${pattern}*`
}
