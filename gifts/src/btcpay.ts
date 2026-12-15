/** The few Greenfield API calls this service makes, and the webhook signature check. */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface BtcpayLike {
  createInvoice(meta: Record<string, unknown>): Promise<{ id: string; checkoutLink: string }>;
  paymentMethods(invoiceId: string): Promise<{ paymentMethodId: string; destination: string; paymentLink: string | null; payments: { id: string; value: string; status: string; destination?: string }[] }[]>;
  setMetadata(invoiceId: string, patch: Record<string, unknown>): Promise<void>;
}

export class Btcpay implements BtcpayLike {
  constructor(private url: string, private apiKey: string, private storeId: string, private f: typeof fetch = fetch) {}

  private async call(method: string, paths: string[], body?: unknown): Promise<any> {
    // Newer BTCPay serves /api/v1/invoices/{id}; older releases only the store-scoped path. Try in order.
    let last = '';
    for (const p of paths) {
      const r = await this.f(this.url + p, {
        method,
        headers: { Authorization: 'token ' + this.apiKey, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (r.status === 404 && p !== paths[paths.length - 1]) { last = '404'; continue; }
      if (!r.ok) throw new Error('BTCPay ' + method + ' ' + p + ': ' + r.status + ' ' + (await r.text()).slice(0, 200));
      const t = await r.text();
      return t ? JSON.parse(t) : null;
    }
    throw new Error('BTCPay: ' + last);
  }
  private inv(id: string, rest = '') {
    const e = encodeURIComponent(id);
    return ['/api/v1/invoices/' + e + rest, '/api/v1/stores/' + this.storeId + '/invoices/' + e + rest];
  }

  async createInvoice(meta: Record<string, unknown>) {
    // No amount: a top-up invoice, so any amount the donor sends is the gift.
    const r = await this.call('POST', ['/api/v1/stores/' + this.storeId + '/invoices'], {
      currency: 'BTC',
      metadata: meta,
      // The gift page shows the address for up to 7 days, so BTCPay watches it that long too.
      checkout: { paymentMethods: ['BTC-CHAIN', 'BTC'], expirationMinutes: 10080, monitoringMinutes: 10080 },
    });
    return { id: r.id, checkoutLink: r.checkoutLink };
  }
  async paymentMethods(invoiceId: string) {
    const all = (await this.call('GET', this.inv(invoiceId, '/payment-methods'))) ?? [];
    // On-chain only (BTCPay 2.x calls it BTC-CHAIN, 1.x BTC).
    return all.filter((m: any) => m.paymentMethodId === 'BTC-CHAIN' || m.paymentMethodId === 'BTC');
  }
  async setMetadata(invoiceId: string, patch: Record<string, unknown>) {
    const cur = await this.call('GET', this.inv(invoiceId));
    await this.call('PUT', this.inv(invoiceId), { metadata: { ...(cur?.metadata ?? {}), ...patch } });
  }
}

/** BTCPay-Sig: sha256=HMAC-SHA256(secret, raw body). */
export function webhookSignatureOk(secret: string, rawBody: Buffer, header: string | undefined): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(rawBody).digest('hex'), 'utf8');
  const got = Buffer.from(header.slice(7).trim().toLowerCase(), 'utf8');
  return want.length === got.length && timingSafeEqual(want, got);
}

/** A BTCPay on-chain payment id is "txid-vout" (2.x) or "txid" (some 1.x builds). */
export function parsePaymentId(id: string): { txid: string; vout: number | null } | null {
  const m = /^([0-9a-f]{64})(?:[-:](\d+))?$/i.exec(id ?? '');
  return m ? { txid: m[1].toLowerCase(), vout: m[2] === undefined ? null : Number(m[2]) } : null;
}
