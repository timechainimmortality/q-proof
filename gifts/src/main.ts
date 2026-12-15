/** Starts the service with real BTCPay, Esplora and SMTP. */
import { policyAsOf } from '../../core/src/index';
import { EsploraHeaders, esploraSource, headerSourceFor, useNetwork } from '../../explorer/src/verifier';
import { Btcpay } from './btcpay';
import { loadConfig } from './config';
import { mailer } from './mail';
import { Store } from './store';
import { makeApp } from './app';

const c = loadConfig();
useNetwork(c.network);

const getFrom = (base: string) => async (path: string, asText = false) => {
  const r = await fetch(base + path, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error('Esplora ' + r.status + ' ' + path);
  return asText ? r.text() : r.json();
};
const get = getFrom(c.esploraUrl);
// One header source for the life of the process: headers are validated from the pinned checkpoint once,
// then extended (core INV 8; explorer EXP 2).
const headers = headerSourceFor(get);
// On a test network, timestamps are dated on Bitcoin's main chain, so its headers are validated too.
const anchorHeaders = c.network === 'mainnet' ? undefined : new EsploraHeaders(getFrom(c.mainnetEsploraUrl));

const app = makeApp({
  publicUrl: c.publicUrl,
  btcpayUrl: c.btcpay.url,
  storeId: c.btcpay.storeId,
  webhookSecret: c.btcpay.webhookSecret,
  recipientKeyId: c.recipientKeyId,
  recipientKeys: c.recipientKeys,
  frameAncestors: c.frameAncestors,
  trustProxy: c.trustProxy,
  btcpay: new Btcpay(c.btcpay.url, c.btcpay.apiKey, c.btcpay.storeId),
  store: new Store(c.dataFile),
  send: mailer(c),
  check: {
    network: c.network,
    source: () => ({ ...esploraSource(get, headers), ...(anchorHeaders ? { anchorHeaders } : {}) }),
    policy: () => policyAsOf(c.network, headers, c.qday, anchorHeaders),
    giveUpAfterHours: c.giveUpAfterHours,
    recipientKeyId: c.recipientKeyId,
    requireRecipientKey: !!c.recipientKeys,
  },
});

app.server.listen(c.port, '127.0.0.1', () => console.log('Q-Proof gifts on 127.0.0.1:' + c.port + ', public at ' + c.publicUrl));
// Each recheck starts only after the last one has finished, so work never piles up.
const loop = async () => {
  try { await app.recheckAll(); } catch (e) { console.log('recheck', (e as Error).message); }
  setTimeout(loop, c.checkEverySeconds * 1000);
};
void loop();
