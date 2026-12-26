// Copies the shared rules out of index.html so Cloudflare can load them.
import fs from 'node:fs';
const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
fs.writeFileSync(new URL('./core.gen.cjs', import.meta.url), html.match(/<script id="core">([\s\S]*?)<\/script>/)[1]);
