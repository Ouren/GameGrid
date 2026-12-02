/**
 * Is `url` a page of our own server? Decides what may stay in a GameGrid window and who may call window.gamegrid.
 * The parsed origin must equal the server's. A string prefix is not enough: in `http://127.0.0.1:PORT@evil.host/`
 * the part before "@" is userinfo and the host is evil.host. A URL with a user name or password is refused, and so
 * is any scheme but http (a blob: URL reports the origin of the page that made it). `base` is '' before the server
 * starts, and then nothing passes.
 */
export function isAppOrigin(url: string, base: string): boolean {
  try {
    const target = new URL(url)
    if (target.protocol !== 'http:' || target.username || target.password) return false
    return target.origin === new URL(base).origin
  } catch {
    return false
  }
}

/**
 * May this IPC sender arm a GitHub write (window.gamegrid.armGithubSend)? Only the GameGrid window's own main
 * frame, on the server's origin: not another window, not an iframe, not a page the window was sent to.
 */
export function mayArmSend(sender: { isAppWindow: boolean; isMainFrame: boolean; url: string }, base: string): boolean {
  return sender.isAppWindow && sender.isMainFrame && isAppOrigin(sender.url, base)
}
