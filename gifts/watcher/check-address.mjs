#!/usr/bin/env node
/**
 * Outside address check for the gift page. Run it on a schedule from somewhere OTHER than the gift server
 * (a scheduled GitHub Actions job in a private repository, or a scheduled job on another machine), owned by the recipient, so that a
 * break-in on the gift server cannot also silence it.
 *
 * Each run starts a gift as a donor would (with a donor-like note), reads the page, and checks that:
 *   - the address comes from the recipient's watch-only key (xpub/zpub);
 *   - the page carries exactly one wallet link, bitcoin:<that address> with nothing but a qproof= parameter
 *     (no lightning=, pj= or other way to pay that a wallet might prefer);
 *   - the QR code encodes exactly that link (drawn again here and compared byte for byte);
 *   - the link names the recipient's Q-Proof shadow key (or a key from his list), when one is set.
 * Any mismatch exits with code 2 and prints ALERT; the monitoring service turns that into a page or a text message.
 *
 * Settings (environment):
 *   GIFT_URL        the public gift page, e.g. https://gifts.chaum.com
 *   GIFT_XPUB       the gift wallet's account xpub or zpub (watch-only; never the seed)
 *   GIFT_KEY_ID     optional: the recipient's shadow key id that the wallet link must carry
 *   GIFT_KEY_LIST   optional, instead: a file of the recipient's gift key ids (the list the page hands out); the wallet
 *                   link must carry one of them
 *   GIFT_SCAN       optional: how many receive addresses to accept (default 20000)
 *   GIFT_NETWORK    optional: mainnet (default), signet or testnet4
 */
import { readFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { HDKey } from '@scure/bip32';
import * as bitcoin from 'bitcoinjs-lib';
import QRCode from 'qrcode';

// Extended-key version bytes, so a zpub (native segwit) or vpub (test networks) loads too.
const VERSIONS = {
  xpub: { public: 0x0488b21e, private: 0x0488ade4, script: 'p2wpkh' },
  zpub: { public: 0x04b24746, private: 0x04b2430c, script: 'p2wpkh' },
  tpub: { public: 0x043587cf, private: 0x04358394, script: 'p2wpkh' },
  vpub: { public: 0x045f1cf6, private: 0x045f18bc, script: 'p2wpkh' },
};

export function receiveAddresses(xpub, count, network = 'mainnet') {
  const v = VERSIONS[xpub.slice(0, 4)];
  if (!v) throw new Error('Unknown extended key type');
  const params = network === 'mainnet' ? bitcoin.networks.bitcoin : bitcoin.networks.testnet;
  const account = HDKey.fromExtendedKey(xpub, { public: v.public, private: v.private }).deriveChild(0); // receive branch
  const out = new Set();
  for (let i = 0; i < count; i++) out.add(bitcoin.payments.p2wpkh({ pubkey: account.deriveChild(i).publicKey, network: params }).address);
  return out;
}

export function readPage(html) {
  const addr = /<p class="addr">([^<]+)<\/p>/.exec(html)?.[1]?.trim() ?? null;
  const uri = /<a class="btn" href="(bitcoin:[^"]+)"/.exec(html)?.[1]?.replace(/&amp;/g, '&') ?? null;
  const qr = /<div class="qr">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? null;
  const links = (html.match(/href="bitcoin:/gi) ?? []).length;
  return { addr, uri, qr, links };
}

/** The only wallet link the gift page may show: bitcoin:<address>, with at most one qproof= parameter. Anything
 *  else (lightning=, pj=, a second address, repeated parameters) could send a wallet's payment elsewhere. */
export function strictLink(uri, addr) {
  const m = /^bitcoin:([a-zA-Z0-9]+)(?:\?(.*))?$/i.exec(uri ?? '');
  if (!m) return { ok: false, reason: 'The wallet link is not a plain bitcoin link: ' + uri };
  if (m[1].toLowerCase() !== addr.toLowerCase()) return { ok: false, reason: 'The wallet link pays a different address: ' + uri };
  const params = m[2] ? m[2].split('&') : [];
  const names = params.map(p => decodeURIComponent(p.split('=')[0]).toLowerCase());
  if (names.some(n => n !== 'qproof') || names.length > 1) return { ok: false, reason: 'THE WALLET LINK CARRIES EXTRA INSTRUCTIONS: ' + uri };
  return { ok: true, qproof: params.length ? decodeURIComponent(params[0].slice(params[0].indexOf('=') + 1)) : null };
}

/** Donor-like notes, so the check does not look different from a real gift. */
const NOTES = ['', '', '', 'Thank you', 'Thanks for your work', 'With gratitude', 'Keep going', 'Thank you for Q-Proof'];

export function readKeyList(file) {
  return new Set(readFileSync(file, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => /^key_[a-f0-9]{96}$/.test(l)));
}

export async function check({ url, xpub, keyId = null, keys = null, scan = 20000, network = 'mainnet', fetchImpl = fetch, known = null }) {
  const base = url.replace(/\/+$/, '');
  const note = NOTES[randomInt(NOTES.length)];
  const made = await fetchImpl(base + '/gift', { method: 'POST', body: new URLSearchParams(note ? { note } : {}), redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  const loc = made.headers.get('location');
  if (made.status !== 303 || !loc) return { ok: false, reason: 'The page did not start a gift (status ' + made.status + ')' };
  if (new URL(loc, base).origin !== new URL(base).origin) return { ok: false, reason: 'The page sent donors to another site: ' + loc };
  const html = await (await fetchImpl(new URL(loc, base).href, { signal: AbortSignal.timeout(20_000) })).text();
  const { addr, uri, qr, links } = readPage(html);
  if (!addr) return { ok: false, reason: 'No address on the page' };
  const mine = known ?? receiveAddresses(xpub, scan, network);
  if (!mine.has(addr)) return { ok: false, reason: 'ADDRESS NOT FROM DAVID\'S WALLET: ' + addr };
  if (links !== 1) return { ok: false, reason: 'THE PAGE CARRIES ' + links + ' WALLET LINKS' };
  const link = strictLink(uri, addr);
  if (!link.ok) return link;
  // Most phone donors scan the QR code, so it must encode exactly the checked link: it is drawn again here with
  // the page's own settings and must match the page's drawing byte for byte.
  const want = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  if (!qr || qr.trim() !== want.trim()) return { ok: false, reason: 'THE QR CODE DOES NOT MATCH THE CHECKED ADDRESS' };
  const offered = link.qproof;
  if (keyId && offered !== keyId) return { ok: false, reason: 'The wallet link does not carry the recipient\'s Q-Proof key' };
  if (keys && !keys.has(offered)) return { ok: false, reason: 'THE WALLET LINK OFFERS A Q-PROOF KEY NOT ON DAVID\'S LIST: ' + offered };
  return { ok: true, addr };
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const r = await check({
    url: process.env.GIFT_URL, xpub: process.env.GIFT_XPUB, keyId: process.env.GIFT_KEY_ID || null, keys: process.env.GIFT_KEY_LIST ? readKeyList(process.env.GIFT_KEY_LIST) : null,
    scan: Number(process.env.GIFT_SCAN ?? 20000), network: process.env.GIFT_NETWORK ?? 'mainnet',
  }).catch(e => ({ ok: false, reason: 'Check failed: ' + e.message }));
  if (r.ok) { console.log('OK', r.addr); process.exit(0); }
  console.log('ALERT', r.reason);
  process.exit(2);
}
