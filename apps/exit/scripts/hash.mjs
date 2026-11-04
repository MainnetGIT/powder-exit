/**
 * After the build: pins the page's one script and one stylesheet in its security policy by
 * their hashes, names the file, and writes its SHA-256 so anyone can build it themselves and
 * check they got the same file.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';

const path = new URL('../dist/index.html', import.meta.url);
let html = readFileSync(path, 'utf8');
const b64 = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => b64(m[1]));
const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => b64(m[1]));
html = html
  .replace("script-src 'unsafe-inline'", `script-src ${scripts.join(' ')}`)
  .replace("style-src 'unsafe-inline'", `style-src ${styles.join(' ')}`);
const out = new URL('../dist/powder-exit.html', import.meta.url);
writeFileSync(out, html);
unlinkSync(path);
const sum = createHash('sha256').update(html).digest('hex');
writeFileSync(new URL('../dist/SHA256SUMS', import.meta.url), `${sum}  powder-exit.html\n`);
console.log(`powder-exit.html  ${sum}  (${(html.length / 1024).toFixed(0)} KB)`);
