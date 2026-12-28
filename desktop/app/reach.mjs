// Whether the public address works, asked the way a guest far away would reach it.
//
// A new name can take twenty minutes to exist. A resolver that is asked before that remembers for a while that it is missing,
// also for the guests who use the same resolver. So the question goes to Cloudflare's own name servers, which remember nothing.
// Only when they cannot be asked does it go to public services, over https.

import https from 'node:https';
import { lookup, Resolver, resolve4, resolveNs } from 'node:dns/promises';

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

const servers = new Map();

/** The addresses of a name as its own name servers know it, with the same meaning as above. */
async function authority(name) {
  try {
    const zone = name.split('.').slice(-2).join('.');
    if (!servers.has(zone)) servers.set(zone, (await Promise.all((await resolveNs(zone)).slice(0, 2).map(ns => resolve4(ns)))).map(ips => ips[0]));
    const resolver = new Resolver({ timeout: 3000, tries: 2 });
    resolver.setServers(servers.get(zone));
    return await resolver.resolve4(name);
  } catch (e) {
    return e.code === 'ENOTFOUND' || e.code === 'ENODATA' ? (servers.has(name.split('.').slice(-2).join('.')) ? [] : null) : null;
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

/** 'up' when a guest can open the address, 'down' when Cloudflare says it leads nowhere, and 'unknown' when this computer cannot tell.
 * askOwn is false for a name whose zone hands it to other name servers, which the zone's own would not answer for. */
export async function reach(url, askOwn = true) {
  const { hostname } = new URL(url);
  const own = askOwn ? await authority(hostname) : null;
  const found = own ? [own] : await Promise.all(RESOLVERS.map(service => resolve(service, hostname)));
  const ip = found.flat().find(Boolean);
  if (!ip) return found.includes(null) ? 'unknown' : 'down';
  const status = await statusOf(url, ip);
  if (status === null) return 'unknown';
  // Cloudflare answers 530 for a tunnel that is gone
  return status < 500 ? 'up' : status === 530 ? 'down' : 'unknown';
}

/** Whether this computer's own network finds the address. */
export const foundHere = url => lookup(new URL(url).hostname).then(() => true, () => false);
