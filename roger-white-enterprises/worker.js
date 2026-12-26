// Runs the rental system on Cloudflare. One Durable Object holds the whole business in its own SQLite database.
import { DurableObject } from 'cloudflare:workers';
import html from './index.html';
import RWE from './core.gen.cjs';
import app from './app.js';

export class Rentals extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); const sql = ctx.storage.sql, all = (q, ...a) => sql.exec(q, ...a).toArray();
    const db = { all, get: (q, ...a) => all(q, ...a)[0], run: (q, ...a) => { all(q, ...a); }, tx: fn => ctx.storage.transactionSync(fn) };
    ctx.blockConcurrencyWhile(async () => {
      this.app = app.create({ db, html, RWE, setupCode: env.SETUP_CODE, insecure: env.LOCAL === '1' });
      if (!await ctx.storage.getAlarm()) await ctx.storage.setAlarm(Date.now() + 6e4);
    });
  }
  async fetch(q) {
    const u = new URL(q.url), h = q.headers, body = q.method === 'POST' ? await q.text() : '';
    const r = this.app.handle({ method: q.method, url: u.pathname, cookie: h.get('cookie') || '', origin: h.get('origin'), host: u.host, type: h.get('content-type'), body, ip: h.get('cf-connecting-ip') || 'local' });
    return new Response(q.method === 'HEAD' ? null : r.body, { status: r.status, headers: r.headers });
  }
  // Every 6 hours: bill rent if the date changed, then copy everything to separate storage (one file a day).
  async alarm() {
    await this.ctx.storage.setAlarm(Date.now() + 6 * 36e5);
    this.app.daily(); await this.env.BACKUPS.put(`daily/${this.app.today()}.json`, JSON.stringify(this.app.backup()));
  }
}
export default {
  fetch(q, env) {
    if (Number(q.headers.get('content-length')) > 3e7) return new Response('Too big', { status: 413 });
    return env.RENTALS.get(env.RENTALS.idFromName('main')).fetch(q);
  }
};
