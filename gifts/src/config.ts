/** Settings, all from the environment. See README.md. */
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Network } from '../../core/src/index';

export interface Config {
  port: number;
  /** Public base URL of this service, e.g. https://gifts.chaum.com (no trailing slash). */
  publicUrl: string;
  network: Network;
  /** Esplora API base, e.g. https://blockstream.info/api. Used only for public block and transaction data. */
  esploraUrl: string;
  btcpay: { url: string; apiKey: string; storeId: string; webhookSecret: string };
  /** the recipient's Q-Proof shadow key id (key_ + 96 hex), offered to donors' wallets as the recipient. Optional. */
  recipientKeyId: string | null;
  /** QPG_RECIPIENT_KEY_LIST: a file of shadow key ids, one per line, one per gift. Optional. */
  recipientKeys: string[] | null;
  frameAncestors: string;
  /** A declared Q-Day (block height) to judge standing at; null: standing as of the validated tip. */
  qday: number | null;
  /** Test networks only: Esplora for Bitcoin's main chain, where OpenTimestamps attests. */
  mainnetEsploraUrl: string;
  trustProxy: boolean;
  /** Where gift notices go. */
  notifyTo: string;
  mail: { host: string; port: number; secure: boolean; user: string; pass: string; from: string } | null;
  dataFile: string;
  /** How often pending proofs are rechecked, in seconds. */
  checkEverySeconds: number;
  /** How long a proof keeps being rechecked while its transaction confirms, in hours. */
  giveUpAfterHours: number;
}

const KEY_ID = /^key_[a-f0-9]{96}$/;

/** Reads a key list made by tools/gift-keys.ts: one key id per line; lines starting with # are comments. */
export function loadKeyList(file: string): string[] {
  const keys = readFileSync(file, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  keys.forEach((k, i) => { if (!KEY_ID.test(k)) throw new Error('Key list line ' + (i + 1) + ' is not a shadow key id'); });
  if (new Set(keys).size !== keys.length) throw new Error('The key list repeats a key');
  if (!keys.length) throw new Error('The key list is empty');
  return keys;
}

export function loadConfig(env = process.env): Config {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error('Missing setting ' + k);
    return v;
  };
  /** A setting that must be a positive whole number. */
  const num = (k: string, dflt: number) => {
    const v = env[k] === undefined || env[k] === '' ? dflt : Number(env[k]);
    if (!Number.isSafeInteger(v) || v <= 0) throw new Error(k + ' must be a positive whole number');
    return v;
  };
  const net = (env.QPG_NETWORK ?? 'mainnet') as Network;
  if (!['mainnet', 'signet', 'testnet4'].includes(net)) throw new Error('QPG_NETWORK must be mainnet, signet or testnet4');
  const key = env.QPG_RECIPIENT_KEY_ID || null;
  if (key && !KEY_ID.test(key)) throw new Error('QPG_RECIPIENT_KEY_ID must be key_ followed by 96 hex digits');
  // The data file must not depend on the directory the service starts from, or a restart elsewhere would
  // begin a fresh record and offer key-list keys a second time.
  const dataFile = need('QPG_DATA_FILE');
  if (!isAbsolute(dataFile)) throw new Error('QPG_DATA_FILE must be an absolute path');
  // On mainnet every notice matters (a flagged gift is an alarm), so the service will not start without mail.
  if (net === 'mainnet' && !env.QPG_SMTP_HOST) throw new Error('QPG_SMTP_HOST is required on mainnet');
  return {
    port: num('QPG_PORT', 8190),
    publicUrl: need('QPG_PUBLIC_URL').replace(/\/+$/, ''),
    network: net,
    esploraUrl: (env.QPG_ESPLORA_URL ?? (net === 'mainnet' ? 'https://blockstream.info/api' : net === 'signet' ? 'https://mempool.space/signet/api' : 'https://mempool.space/testnet4/api')).replace(/\/+$/, ''),
    btcpay: {
      url: need('QPG_BTCPAY_URL').replace(/\/+$/, ''),
      apiKey: need('QPG_BTCPAY_API_KEY'),
      storeId: need('QPG_BTCPAY_STORE_ID'),
      webhookSecret: need('QPG_BTCPAY_WEBHOOK_SECRET'),
    },
    recipientKeyId: key,
    recipientKeys: env.QPG_RECIPIENT_KEY_LIST ? loadKeyList(env.QPG_RECIPIENT_KEY_LIST) : null,
    frameAncestors: env.QPG_FRAME_ANCESTORS ?? 'https://chaum.com',
    qday: env.QPG_QDAY ? (() => { const n = Number(env.QPG_QDAY); if (!Number.isSafeInteger(n) || n <= 0) throw new Error('QPG_QDAY must be a block height'); return n; })() : null,
    mainnetEsploraUrl: (env.QPG_MAINNET_ESPLORA_URL ?? 'https://blockstream.info/api').replace(/\/+$/, ''),
    // Off unless set: trusting X-Forwarded-For without a proxy that sets it lets anyone choose their own address.
    trustProxy: env.QPG_TRUST_PROXY === 'true',
    notifyTo: need('QPG_NOTIFY_TO'),
    mail: env.QPG_SMTP_HOST
      ? {
          host: env.QPG_SMTP_HOST,
          port: num('QPG_SMTP_PORT', 587),
          secure: env.QPG_SMTP_SECURE === 'true',
          user: env.QPG_SMTP_USER ?? '',
          pass: env.QPG_SMTP_PASS ?? '',
          from: env.QPG_MAIL_FROM ?? env.QPG_SMTP_USER ?? 'gifts@chaum.com',
        }
      : null,
    dataFile,
    checkEverySeconds: num('QPG_CHECK_EVERY_SECONDS', 600),
    giveUpAfterHours: num('QPG_GIVE_UP_AFTER_HOURS', 72),
  };
}
