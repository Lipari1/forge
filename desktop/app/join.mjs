// Which links the app opens in its own window to join someone else's table. Anything else could be a page that only looks like the game.

const HOSTS = ['.trycloudflare.com', '.ts.net'];

/** The address of a friend's table in what the player pasted, or null. The text can be a whole message with the link in it. */
export function friendLink(text) {
  const found = /https:\/\/[^\s<>"']+/i.exec(String(text ?? ''))?.[0] ?? `https://${String(text ?? '').trim()}`;
  let url;
  try { url = new URL(found); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  if (!HOSTS.some(end => url.hostname.endsWith(end) && url.hostname.length > end.length)) return null;
  const table = /^\/t\/([\w-]{1,64})\b/.exec(url.pathname);
  return url.origin + (table ? `/t/${table[1]}` : '/');
}
