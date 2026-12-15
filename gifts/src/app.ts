/**
 * The service: the donation pages, the BTCPay webhook, and the recheck loop.
 * Routes are relative to the service root; a reverse proxy maps QPG_PUBLIC_URL onto it.
 *
 *   GET  /                      donation section (for chaum.com's contact page)
 *   POST /gift                  makes a BTCPay invoice, then shows its address
 *   GET  /gift/:id              address, QR, wallet link, and the box for a custody proof
 *   POST /gift/:id/proof        stores a custody proof and checks it
 *   POST /btcpay/webhook        BTCPay events (signed with the webhook secret)
 *   GET  /logo.svg              the Q-Proof logo
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parsePaymentId, webhookSignatureOk, type BtcpayLike } from './btcpay';
import { keyFor, checkGift, parseBundle, INFRASTRUCTURE as INFRASTRUCTURE_REASONS, type CheckDeps } from './check';
import { notice, oneLine, type Send } from './mail';
import { giftPage, messagePage, supportPage } from './pages';
import type { Gift, Store } from './store';

export interface AppDeps {
  publicUrl: string;
  btcpayUrl: string;
  storeId: string;
  webhookSecret: string;
  recipientKeyId: string | null;
  /** the recipient's list of shadow key ids, one per gift, made on his own device (tools/gift-keys.ts). When set, each new
   *  gift gets the next unused id and recipientKeyId is not used for new gifts. */
  recipientKeys?: string[] | null;
  /** Origins allowed to frame the page (CSP frame-ancestors), e.g. "https://chaum.com". */
  frameAncestors?: string;
  /** Behind a reverse proxy: take the client address from the last X-Forwarded-For entry (the one the proxy added). */
  trustProxy?: boolean;
  /** New gifts allowed per client address per hour, and in all per day. */
  limits?: { perAddressPerHour: number; perDay: number };
  btcpay: BtcpayLike;
  store: Store;
  check: CheckDeps;
  send: Send;
  log?: (...a: unknown[]) => void;
}

const LOGO = readFileSync(fileURLToPath(new URL('../public/qproof-logo.svg', import.meta.url)));
const ID = /^[A-Za-z0-9_-]{6,64}$/;

export class TooLarge extends Error {}
// On an oversized body: stop keeping data, keep the socket open so the 413 page can be written,
// and close the connection once that page is sent (see html()). Never destroy the socket here.
export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((res, rej) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) { (req as any).qpgTooLarge = true; req.resume(); return rej(new TooLarge('too large')); }
    const parts: Buffer[] = [];
    let n = 0;
    let over = false;
    const onData = (c: Buffer) => {
      if (over) return;
      n += c.length;
      if (n > limit) { over = true; (req as any).qpgTooLarge = true; parts.length = 0; rej(new TooLarge('too large')); return; }
      parts.push(c);
    };
    req.on('data', onData);
    req.on('end', () => { if (!over) res(Buffer.concat(parts)); });
    req.on('error', rej);
  });
}
const form = (b: Buffer) => Object.fromEntries(new URLSearchParams(b.toString('utf8')));
const clean = (s: unknown, max: number) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, max) : null);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ADDRESS = /^[a-zA-Z0-9]{20,100}$/;
const UNPAID_DAYS = 7;
const MAX_PROOFS_PER_GIFT = 5;
const PROOF_COOLDOWN_MS = 2 * 60_000;
/** Form encoding makes JSON longer, so the form may be larger than the 1 MB proof it carries. */
const PROOF_FORM_BYTES = 1_600_000;
const PROOF_POSTS_PER_HOUR = 30;
const CLIENTS_TRACKED = 10_000;

/** A client's rate-limit bucket: its IPv4 address, or its IPv6 /64 (one home or phone usually holds a whole /64). */
export function bucketOf(addr: string): string {
  const a = addr.replace(/^::ffff:/i, '');
  if (!a.includes(':')) return a;
  const [head, tail = ''] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map(x => (x || '0').toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** Per-client counts over a sliding window. When too many clients are tracked, the oldest are dropped. */
function limiter(perWindow: number, windowMs: number) {
  const seen = new Map<string, number[]>();
  return (client: string, now = Date.now()): boolean => {
    const mine = (seen.get(client) ?? []).filter(t => now - t < windowMs);
    seen.delete(client);
    if (mine.length >= perWindow) { seen.set(client, mine); return false; }
    mine.push(now);
    seen.set(client, mine); // re-inserted, so Map order runs from least to most recently seen
    while (seen.size > CLIENTS_TRACKED) seen.delete(seen.keys().next().value!);
    return true;
  };
}

export function makeApp(d: AppDeps) {
  const log = d.log ?? console.log;
  const limits = d.limits ?? { perAddressPerHour: 20, perDay: 1000 };

  // One check at a time per gift, so a webhook and a proof arriving together send one notice, not two.
  const locks = new Map<string, Promise<unknown>>();
  function serial<T>(id: string, f: () => Promise<T>): Promise<T> {
    const prev = locks.get(id) ?? Promise.resolve();
    const next = prev.then(f, f);
    locks.set(id, next.catch(() => undefined));
    void next.finally(() => { if (locks.get(id) === next) locks.delete(id); }).catch(() => undefined);
    return next;
  }

  // Invoice creation costs BTCPay work and a receive address, so it is rate limited per client and in all.
  const perClient = limiter(limits.perAddressPerHour, 3_600_000);
  let day: number[] = [];
  let capWarnedDay = '';
  function allowNewGift(client: string, now = Date.now()): boolean {
    day = day.filter(t => now - t < 86_400_000);
    if (day.length >= limits.perDay) {
      const today = new Date(now).toISOString().slice(0, 10);
      if (capWarnedDay !== today) {
        capWarnedDay = today;
        d.send('Gift page: daily limit reached', 'The gift page reached its limit of ' + limits.perDay + ' new gifts in 24 hours, so new donors are being turned away. This may be someone flooding the page.').catch(e => log('mail', 'cap', (e as Error).message));
      }
      return false;
    }
    if (!perClient(client, now)) return false;
    day.push(now);
    return true;
  }
  const proofPosts = limiter(PROOF_POSTS_PER_HOUR, 3_600_000);
  let warnedNoHeader = false;
  const clientOf = (req: IncomingMessage) => {
    let a = '';
    if (d.trustProxy) {
      a = (String(req.headers['x-forwarded-for'] ?? '').split(',').pop() ?? '').trim();
      if (!a && !warnedNoHeader) { warnedNoHeader = true; log('proxy', 'QPG_TRUST_PROXY is on, but a request came without X-Forwarded-For; check the proxy setup'); }
    }
    return bucketOf(a || req.socket.remoteAddress || 'unknown');
  };

  /** Pulls the gift's on-chain payments from BTCPay. */
  async function refreshPayments(g: Gift): Promise<Gift> {
    const methods = await d.btcpay.paymentMethods(g.invoiceId);
    const payments: Gift['payments'] = [];
    for (const m of methods) for (const p of m.payments ?? []) {
      const id = parsePaymentId(p.id);
      if (id && p.status !== 'Invalid') payments.push({ txid: id.txid, vout: id.vout, value: p.value, destination: p.destination ?? m.destination });
    }
    return { ...g, payments };
  }

  /** Checks a gift that carries a proof, and sends the recipient the notice once it is settled either way. */
  function process(id: string): Promise<Gift | undefined> { return serial(id, () => processNow(id)); }
  async function processNow(id: string): Promise<Gift | undefined> {
    let g = d.store.get(id);
    if (!g || !g.proof || g.notified) return g;
    try { g = await refreshPayments(g); } catch (e) { log('payments', id, (e as Error).message); }
    const r = await checkGift(g, d.check);
    g = { ...g, state: r.state, verdict: r.verdict, checkedAt: new Date().toISOString() };
    const settled = r.state === 'standing' || r.state === 'flagged';
    // A notice goes out only for a gift that was really paid, and a "flagged" notice at most once per gift,
    // however many proofs are sent for it: nobody can fill the recipient's mail.
    const mail = settled && g.payments.length > 0 && (r.state === 'standing' || !g.flaggedNotified);
    if (settled) {
      // Recorded before sending, so a restart cannot send the same notice twice. The proof text is dropped once
      // the verdict is in: it carries the donor's public keys and is no longer needed, and the record stays small.
      g = { ...g, proof: null, notified: true, ...(mail && r.state === 'flagged' ? { flaggedNotified: true } : {}) };
      d.store.put(g);
    } else {
      d.store.put(g);
    }
    if (mail) {
      try {
        const n = notice(g, d.btcpayUrl);
        await d.send(n.subject, n.text);
      } catch (e) {
        log('mail', id, (e as Error).message);
        g = { ...g, proof: d.store.get(id)?.proof ?? null, notified: false, ...(r.state === 'flagged' ? { flaggedNotified: false } : {}) }; // try again next round
        d.store.put(g);
      }
    }
    if (settled && g.payments.length > 0) {
      const tag = r.state === 'standing' ? (r.verdict?.verdict === 'partial' ? 'partial' : 'standing') : 'flagged';
      try { await d.btcpay.setMetadata(id, { qproof: tag, qproofDetail: oneLine(r.verdict?.reason ?? r.verdict?.verdict ?? '', 200) }); } catch (e) { log('metadata', id, (e as Error).message); }
    }
    return g;
  }

  /** Rechecks every gift still waiting (called on a timer). */
  async function recheckAll(now = Date.now()) {
    for (const g of d.store.all()) {
      if (g.payments.length === 0 && now - Date.parse(g.createdAt) > UNPAID_DAYS * 86_400_000) {
        // Removed only once BTCPay itself confirms no payment came, so a missed webhook never loses a paid gift.
        await serial(g.invoiceId, async () => {
          const cur = d.store.get(g.invoiceId);
          if (!cur) return;
          try {
            const fresh = await refreshPayments(cur);
            if (fresh.payments.length === 0) d.store.remove(cur.invoiceId); else d.store.put(fresh);
          } catch (e) { log('payments', cur.invoiceId, (e as Error).message); }
        });
        continue;
      }
      if (g.proof && !g.notified) await process(g.invoiceId).catch(e => log('recheck', g.invoiceId, (e as Error).message));
      await infraAlarm(g.invoiceId, now);
    }
  }

  /** A gift that this server cannot check, because of its own data sources, for longer than the give-up time is
   *  reported to the recipient once, so a broken setting cannot leave gifts waiting forever unseen. */
  async function infraAlarm(id: string, now: number) {
    const g = d.store.get(id);
    if (!g || g.notified || g.infraNotified || g.state !== 'waiting' || !g.proofAt) return;
    const reason = g.verdict?.reason ?? '';
    if (!INFRASTRUCTURE_REASONS.has(reason) || now - Date.parse(g.proofAt) < d.check.giveUpAfterHours * 3600_000) return;
    d.store.put({ ...g, infraNotified: true });
    try { await d.send('Gift page: a gift cannot be checked', 'Gift ' + g.invoiceId + ' has waited ' + d.check.giveUpAfterHours + ' hours because this server could not check it: ' + reason + '. The server\'s Esplora or network setting may be wrong.'); }
    catch (e) { log('mail', id, (e as Error).message); d.store.put({ ...d.store.get(id)!, infraNotified: false }); }
  }

  // Keys already recorded on gifts are never offered again, even if the counter was lost or restored from a backup.
  if (d.recipientKeys) {
    const pos = new Map(d.recipientKeys.map((k, i) => [k, i]));
    const highest = Math.max(-1, ...d.store.all().map(g => (g.keyId ? pos.get(g.keyId) ?? -1 : -1)));
    d.store.ensureNextKeyAtLeast(highest + 1);
  }
  /** The shadow key for a gift: the next unused one from the recipient's list. When the list is used up, the single
   *  configured key, if any, else none (and a proof for that gift can then never reach standing). */
  let warnedEmpty = false;
  function nextKey(): string | null {
    const keys = d.recipientKeys!;
    if (d.store.keysUsed() >= keys.length) {
      if (!warnedEmpty) {
        warnedEmpty = true;
        log('keys', 'The key list is used up');
        d.send('Gift page: the Q-Proof key list is used up', 'All ' + keys.length + ' keys on the gift key list have been offered. New gifts are offered ' + (d.recipientKeyId ? 'your single configured key' : 'no Q-Proof key') + ' until a longer list is loaded.').catch(e => log('mail', 'keys', (e as Error).message));
      }
      return d.recipientKeyId ?? null;
    }
    const left = keys.length - d.store.keysUsed() - 1;
    if (left === 100 || left === 1000) d.send('Gift page: ' + left + ' Q-Proof keys left', left + ' keys are left on the gift key list. Make a longer list with tools/gift-keys.ts and load it before they run out.').catch(e => log('mail', 'keys', (e as Error).message));
    return keys[d.store.takeKeyIndex()];
  }
  /** Gives a gift its key when its page is first shown, so gifts started and never looked at use up no keys. */
  function withKey(id: string): Promise<Gift | undefined> {
    return serial(id, async () => {
      const g = d.store.get(id);
      if (!g || !d.recipientKeys || g.keyId !== undefined) return g;
      const k = { ...g, keyId: nextKey() };
      d.store.put(k);
      payCache.delete(id);
      return k;
    });
  }

  // The address for a gift never changes, so BTCPay is asked once a minute at most per gift.
  const payCache = new Map<string, { at: number; v: { destination: string; uri: string } }>();
  async function payInfo(g: Gift): Promise<{ destination: string; uri: string } | null> {
    const hit = payCache.get(g.invoiceId);
    if (hit && Date.now() - hit.at < 60_000) return hit.v;
    try {
      const m = (await d.btcpay.paymentMethods(g.invoiceId))[0];
      if (!m?.destination || !ADDRESS.test(m.destination)) return null;
      // The link is built here from the address alone, never taken from BTCPay, so it carries no other way to pay
      // (lightning=, pj= and the like) that a wallet might prefer; the outside watcher accepts only this form.
      let uri = 'bitcoin:' + m.destination;
      const key = keyFor(g, d);
      if (key) uri += '?qproof=' + key;
      const v = { destination: m.destination, uri };
      if (payCache.size > 5_000) payCache.clear();
      payCache.set(g.invoiceId, { at: Date.now(), v });
      return v;
    } catch { return null; }
  }

  const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'self'" + (d.frameAncestors ? ' ' + d.frameAncestors : '');
  const html = (res: ServerResponse, code: number, body: string) => {
    const tooLarge = (res.req as any)?.qpgTooLarge === true;
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': csp, ...(tooLarge ? { Connection: 'close' } : {}) });
    // After an oversized upload, close once the page is out, so the rest of the upload is not read.
    res.end(body, tooLarge ? () => res.req?.socket?.destroySoon?.() : undefined);
  };
  const redirect = (res: ServerResponse, to: string) => { res.writeHead(303, { Location: to }); res.end(); };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const m = /^\/gift\/([^/]+)(\/proof)?$/.exec(path);

    if (req.method === 'GET' && path === '/logo.svg') { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'max-age=86400' }); res.end(LOGO); return; }
    if (req.method === 'GET' && path === '/') return html(res, 200, supportPage(d.publicUrl));

    if (req.method === 'POST' && path === '/gift') {
      if (!allowNewGift(clientOf(req))) return html(res, 429, messagePage('Please wait a little', 'Too many gifts were started from here in a short time. Please try again later.', d.publicUrl));
      const f = form(await readBody(req, 10_000));
      const email = clean(f.email, 200);
      const rawNote = clean(f.note, 500);
      const note = rawNote ? oneLine(rawNote) || null : null;
      // The donor's email and note stay on this server; BTCPay gets nothing about the donor.
      const inv = await d.btcpay.createInvoice({ itemDesc: 'Gift' });
      // With a key list the key is given when the gift's page is first shown (withKey), not here.
      d.store.create(inv.id, email && EMAIL.test(email) ? oneLine(email, 200) : null, note);
      return redirect(res, d.publicUrl + '/gift/' + encodeURIComponent(inv.id));
    }

    if (m && ID.test(m[1])) {
      let g = d.store.get(m[1]);
      if (!g) return html(res, 404, messagePage('Not found', 'There is no gift with that number.', d.publicUrl));
      if (req.method === 'GET' && !m[2]) {
        g = (await withKey(g.invoiceId)) ?? g;
        return html(res, 200, await giftPage(d.publicUrl, g, await payInfo(g), keyFor(g, d), null));
      }
      if (req.method === 'POST' && m[2]) {
        const back = d.publicUrl + '/gift/' + g.invoiceId;
        const id = g.invoiceId;
        if (!proofPosts(clientOf(req))) return html(res, 429, messagePage('Please wait a little', 'Too many proofs were sent from here in a short time. Please try again later.', back));
        // Everything that can turn a proof away without reading it is decided first, inside the gift's lock, so
        // simultaneous posts cannot get past the limits, and nothing is read or stored for an unpaid gift.
        let prevProofAt: string | null = null;
        const gate = await serial(id, async () => {
          let cur = d.store.get(id)!;
          if (cur.state === 'standing') return 'standing';
          if ((cur.proofAttempts ?? 0) >= MAX_PROOFS_PER_GIFT) return 'cap';
          if (cur.proofAt && Date.now() - Date.parse(cur.proofAt) < PROOF_COOLDOWN_MS) return 'cooldown';
          if (cur.payments.length === 0) { try { cur = await refreshPayments(cur); d.store.put(cur); } catch (e) { log('payments', id, (e as Error).message); } }
          if (cur.payments.length === 0) return 'unpaid';
          // The slot is taken now, before the proof is read, so the cap and the cooldown hold for posts in flight.
          prevProofAt = cur.proofAt;
          d.store.put({ ...cur, proofAt: new Date().toISOString(), proofAttempts: (cur.proofAttempts ?? 0) + 1 });
          return 'ok';
        });
        // A post that turns out not to be a proof still counts toward the cap, but does not start the cooldown.
        const release = () => serial(id, async () => { const cur = d.store.get(id); if (cur) d.store.put({ ...cur, proofAt: prevProofAt }); });
        if (gate === 'standing') { req.resume(); return html(res, 409, messagePage('Already checked', 'This gift already has Q-Proof standing. Thank you.', back)); }
        if (gate === 'cap') { req.resume(); return html(res, 429, messagePage('Enough proofs for this gift', 'This gift has had the most proofs one gift can take. Please get in touch through the contact page on this site.', back)); }
        if (gate === 'cooldown') { req.resume(); return html(res, 429, messagePage('Please wait a little', 'A proof for this gift just came in. Please try again in two minutes.', back)); }
        if (gate === 'unpaid') { req.resume(); return html(res, 409, messagePage('Your payment has not shown up yet', 'Once it does, usually within a minute or two, paste the proof here again. This page\'s link stays open for it.', back)); }
        let text: string;
        try { text = String(form(await readBody(req, PROOF_FORM_BYTES)).proof ?? '').trim(); } catch (e) { await release(); if (e instanceof TooLarge) return html(res, 413, messagePage('Too large', 'That proof is larger than a custody proof can be.', back)); throw e; }
        try { parseBundle(text); } catch (e) { await release(); return html(res, 400, messagePage('That did not look right', (e as Error).message + '.', back)); }
        const outcome = await serial(id, async () => {
          const cur = d.store.get(id)!;
          if (cur.state === 'standing') return 'standing';
          d.store.put({ ...cur, proof: text, state: 'waiting', verdict: null, notified: false, infraNotified: false });
          try { await d.btcpay.setMetadata(id, { qproof: 'waiting' }); } catch (e) { log('metadata', id, (e as Error).message); }
          return 'stored';
        });
        if (outcome === 'standing') return html(res, 409, messagePage('Already checked', 'This gift already has Q-Proof standing. Thank you.', back));
        await process(g.invoiceId).catch(e => log('check', g.invoiceId, (e as Error).message));
        return redirect(res, d.publicUrl + '/gift/' + encodeURIComponent(g.invoiceId));
      }
    }

    if (req.method === 'POST' && path === '/btcpay/webhook') {
      const raw = await readBody(req, 100_000);
      if (!webhookSignatureOk(d.webhookSecret, raw, req.headers['btcpay-sig'] as string | undefined)) { res.writeHead(401); res.end(); return; }
      let ev: any;
      try { ev = JSON.parse(raw.toString('utf8')); } catch { res.writeHead(400); res.end(); return; }
      const g = ev?.storeId === d.storeId && typeof ev?.invoiceId === 'string' ? d.store.get(ev.invoiceId) : undefined;
      if (!g || !['InvoiceReceivedPayment', 'InvoicePaymentSettled', 'InvoiceSettled', 'InvoiceProcessing'].includes(ev.type)) { res.writeHead(200); res.end(); return; }
      // The payment is recorded before BTCPay hears back; if that fails, a 503 makes BTCPay send the event again.
      const ok = await serial(g.invoiceId, async () => {
        try { const cur = d.store.get(g.invoiceId)!; d.store.put(await refreshPayments(cur)); return true; } catch (e) { log('payments', g.invoiceId, (e as Error).message); return false; }
      });
      res.writeHead(ok ? 200 : 503); res.end();
      if (ok) await process(g.invoiceId).catch(e => log('check', g.invoiceId, (e as Error).message));
      return;
    }

    html(res, 404, messagePage('Not found', 'Nothing is here.', d.publicUrl));
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(e => {
      if (res.headersSent) return;
      if (e instanceof TooLarge) return html(res, 413, messagePage('Too large', 'That was more than this page takes.', d.publicUrl));
      log('error', (e as Error).message);
      html(res, 500, messagePage('Something went wrong', 'Please try again in a moment.'));
    });
  });
  return { server, process, recheckAll, refreshPayments };
}
