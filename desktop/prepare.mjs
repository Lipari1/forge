// Gathers what the app carries, in desktop/build: Forge and its data, a small Java, and cloudflared. Forge must be built first.
// It uses the JDK in JAVA_HOME, so run it on the system the app is for.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BUILD = path.join(HERE, 'build');
const WINDOWS = process.platform === 'win32';
const EXE = WINDOWS ? '.exe' : '';
const run = (program, args, options) => execFileSync(program, args, { stdio: 'inherit', ...options });
if (!process.env.JAVA_HOME) throw new Error('Set JAVA_HOME to a JDK, version 17 or later.');
const jdk = name => path.join(process.env.JAVA_HOME, 'bin', name + EXE);

rmSync(BUILD, { recursive: true, force: true });
const res = path.join(BUILD, 'forge', 'res');
mkdirSync(res, { recursive: true });

console.log('Forge');
const target = path.join(ROOT, 'forge-gui-web', 'target');
const jar = readdirSync(target).find(f => f.endsWith('-jar-with-dependencies.jar'));
if (!jar) throw new Error('Forge is not built. Run: mvn -Pweb -pl forge-gui-web -am install -DskipTests');
cpSync(path.join(target, jar), path.join(BUILD, 'forge', 'forge.jar'));
cpSync(path.join(ROOT, 'LICENSE'), path.join(BUILD, 'forge', 'LICENSE.txt'));
const source = path.join(ROOT, 'forge-gui', 'res');
for (const name of readdirSync(source)) {
  // Adventure is a game of its own, which the web version does not have
  if (name === 'adventure' || name === 'cardsfolder') continue;
  cpSync(path.join(source, name), path.join(res, name), { recursive: true });
}
// The cards go in as one archive, which Forge reads directly. Tens of thousands of small files would take minutes to install
mkdirSync(path.join(res, 'cardsfolder'));
run(jdk('jar'), ['--create', '--no-manifest', '--file', path.join(res, 'cardsfolder', 'cardsfolder.zip'), '-C', path.join(source, 'cardsfolder'), '.']);

console.log('Java');
run(jdk('jlink'), ['--add-modules', 'java.se,jdk.unsupported,jdk.crypto.ec,jdk.zipfs,jdk.charsets', '--strip-debug', '--no-header-files', '--no-man-pages',
  '--output', path.join(BUILD, 'jre')]);

console.log('cloudflared');
// One known version, checked against its hash, so that a replaced download cannot end up in the app. Update all three together
const VERSION = '2026.12.2';
const [file, hash] = WINDOWS
  ? ['cloudflared-windows-amd64.exe', '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264']
  : ['cloudflared-linux-amd64', '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'];
const tunnel = path.join(BUILD, `cloudflared${EXE}`);
run('curl', ['-fsSL', '-o', tunnel, `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${file}`]);
if (createHash('sha256').update(readFileSync(tunnel)).digest('hex') !== hash) {
  rmSync(tunnel);
  throw new Error('The downloaded cloudflared is not the expected file.');
}
chmodSync(tunnel, 0o755);
