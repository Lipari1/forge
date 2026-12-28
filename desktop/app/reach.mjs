// Whether the public address works, asked the way a guest far away would reach it.
//
// The names are looked up at two public services over https, and not by this computer's own resolver: that one remembers a
// name it once failed to find, and some networks block the names of quick tunnels.

import https from 'node:https';
import { lookup } from 'node:dns/promises';

const RESOLVERS = ['https://1.1.1.1/dns-query', 'https://8.8.8.8/resolve'];
const TIMEOUT_MS = 8000;

/** The addresses of a name: a list, empty when the name does not exist, or null when the service did not answer. */
async function resolve(service, name) {
  try {
    const reply = await fetch(`${service}?name=${name}&type=A`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const { Status: status, Answer: answers = [] } = await reply.json();
    if (status !== 0 && status !== 3) return null;
    return answers.filter(a => a.type === 1).map(a => a.data);
  } catch {
    return null;
  }
}

/** The status the address answers with, or null when nothing answers. */
const statusOf = (url, ip) => new Promise(done => {
  const { hostname } = new URL(url);
  const req = https.get({ host: ip, servername: hostname, path: '/api/me', headers: { host: hostname }, timeout: TIMEOUT_MS, agent: false }, res => {
    res.resume();
    done(res.statusCode);
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => done(null));
});

/** 'up' when a guest can open the address, 'down' when Cloudflare says it leads nowhere, and 'unknown' when this computer cannot tell. */
export async function reach(url) {
  const found = await Promise.all(RESOLVERS.map(service => resolve(service, new URL(url).hostname)));
  const ip = found.flat().find(Boolean);
  if (!ip) return found.includes(null) ? 'unknown' : 'down';
  const status = await statusOf(url, ip);
  if (status === null) return 'unknown';
  // Cloudflare answers 530 for a tunnel that is gone
  return status < 500 ? 'up' : status === 530 ? 'down' : 'unknown';
}

/** Whether this computer's own network finds the address. */
export const foundHere = url => lookup(new URL(url).hostname).then(() => true, () => false);
