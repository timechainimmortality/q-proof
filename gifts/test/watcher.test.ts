import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HDKey } from '@scure/bip32';
import * as bitcoin from 'bitcoinjs-lib';
// @ts-ignore plain JS module
import { check, receiveAddresses } from '../watcher/check-address.mjs';
import { makeApp } from '../src/app';
import { Store } from '../src/store';
import type { BtcpayLike } from '../src/btcpay';

const account = HDKey.fromMasterSeed(new Uint8Array(32).fill(9)).derive("m/84'/0'/0'");
const XPUB = account.publicExtendedKey;
const addrAt = (i: number) => bitcoin.payments.p2wpkh({ pubkey: account.deriveChild(0).deriveChild(i).publicKey as Uint8Array }).address!;
const STRANGER = bitcoin.payments.p2wpkh({ pubkey: HDKey.fromMasterSeed(new Uint8Array(32).fill(1)).publicKey as Uint8Array }).address!;

async function giftServer(address: string, keyId: string | null) {
  const btcpay: BtcpayLike = {
    createInvoice: async () => ({ id: 'INVwatch' + Math.random().toString(36).slice(2, 10), checkoutLink: '' }),
    paymentMethods: async () => [{ paymentMethodId: 'BTC-CHAIN', destination: address, paymentLink: 'bitcoin:' + address, payments: [] }],
    setMetadata: async () => undefined,
  };
  const port = 41000 + Math.floor(Math.random() * 20000);
  const url = 'http://127.0.0.1:' + port;
  const app = makeApp({ publicUrl: url, btcpayUrl: '', storeId: 's', webhookSecret: 'w', recipientKeyId: keyId, btcpay,
    store: new Store(join(mkdtempSync(join(tmpdir(), 'qpw-')), 'g.json')), check: {} as any, send: async () => undefined, log: () => undefined });
  await new Promise<void>(r => app.server.listen(port, '127.0.0.1', r));
  return { app, url };
}

test('watcher: derives the wallet\'s receive addresses from a watch-only key', () => {
  const set = receiveAddresses(XPUB, 10);
  assert.ok(set.has(addrAt(0)) && set.has(addrAt(9)) && !set.has(addrAt(10)));
});

test('watcher: an address from the recipient\'s wallet passes; a swapped one raises the alarm', async () => {
  const KEY = 'key_' + 'ab'.repeat(48);
  for (const [address, expectOk] of [[addrAt(7), true], [STRANGER, false]] as const) {
    const { app, url } = await giftServer(address, KEY);
    try {
      const r = await check({ url, xpub: XPUB, keyId: KEY, scan: 50 });
      assert.equal(r.ok, expectOk, JSON.stringify(r));
      if (!expectOk) assert.match((r as any).reason, /NOT FROM DAVID/);
    } finally { app.server.close(); }
  }
});

test('watcher: a missing Q-Proof key in the wallet link raises the alarm', async () => {
  const { app, url } = await giftServer(addrAt(3), null);
  try {
    const r = await check({ url, xpub: XPUB, keyId: 'key_' + 'cd'.repeat(48), scan: 50 });
    assert.equal(r.ok, false);
  } finally { app.server.close(); }
});

test('watcher: with a key list, a wallet link offering a key off the list raises the alarm', async () => {
  const listed = 'key_' + 'ab'.repeat(48);
  for (const [offered, expectOk] of [[listed, true], ['key_' + 'ef'.repeat(48), false]] as const) {
    const { app, url } = await giftServer(addrAt(2), offered);
    try {
      const r = await check({ url, xpub: XPUB, keys: new Set([listed]), scan: 50 });
      assert.equal(r.ok, expectOk, JSON.stringify(r));
    } finally { app.server.close(); }
  }
});

/** A server that serves a page of its own making, to test what the watcher catches. */
async function fakePage(make: (addr: string) => Promise<string>) {
  const { createServer } = await import('node:http');
  const addr = addrAt(5);
  const page = await make(addr);
  const srv = createServer((req, res) => {
    if (req.method === 'POST') { res.writeHead(303, { Location: '/gift/INVfake1' }); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(page);
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  return { srv, url: 'http://127.0.0.1:' + (srv.address() as any).port };
}
const pageWith = async (shownAddr: string, link: string, qrLink: string) => {
  const QRCode = (await import('qrcode')).default;
  const qr = await QRCode.toString(qrLink, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  return `<div class="qr">${qr}</div>\n<p class="addr">${shownAddr}</p>\n<a class="btn" href="${link.replace(/&/g, '&amp;')}">Open in my wallet</a>`;
};

test('review: the watcher catches a QR code that pays someone else', async () => {
  const KEY = 'key_' + 'ab'.repeat(48);
  // Honest page passes.
  let { srv, url } = await fakePage(a => pageWith(a, 'bitcoin:' + a + '?qproof=' + KEY, 'bitcoin:' + a + '?qproof=' + KEY));
  try { assert.equal((await check({ url, xpub: XPUB, keyId: KEY, scan: 50 })).ok, true); } finally { srv.close(); }
  // Text and link honest, QR swapped.
  ({ srv, url } = await fakePage(a => pageWith(a, 'bitcoin:' + a + '?qproof=' + KEY, 'bitcoin:' + STRANGER + '?qproof=' + KEY)));
  try {
    const r = await check({ url, xpub: XPUB, keyId: KEY, scan: 50 });
    assert.equal(r.ok, false); assert.match(r.reason, /QR CODE/);
  } finally { srv.close(); }
});

test('review: the watcher catches extra ways to pay in the wallet link', async () => {
  const KEY = 'key_' + 'ab'.repeat(48);
  for (const extra of ['&lightning=lnbc1attacker', '&pj=https://evil.example/pj', '&qproof=' + 'key_' + 'cd'.repeat(48)]) {
    const link = 'bitcoin:' + addrAt(5) + '?qproof=' + KEY + extra;
    const { srv, url } = await fakePage(() => pageWith(addrAt(5), link, link));
    try {
      const r = await check({ url, xpub: XPUB, keyId: KEY, scan: 50 });
      assert.equal(r.ok, false, extra); assert.match(r.reason, /EXTRA INSTRUCTIONS/);
    } finally { srv.close(); }
  }
});
