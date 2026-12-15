/**
 * The public pages.
 * Styled to fit inside a site's contact page (or open on its own); no outside scripts or fonts.
 */
import QRCode from 'qrcode';
import type { Gift } from './store';

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const shell = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
 body{font:17px/1.55 Georgia,'Times New Roman',serif;color:#1a1a1a;background:#fff;margin:0;padding:2rem 1.2rem}
 main{max-width:34rem;margin:0 auto}
 h1{font-weight:normal;font-size:1.7rem;margin:0 0 .6rem}
 p{margin:.6rem 0}
 .badge{display:inline-flex;align-items:center;gap:.5rem;border:1px solid #c9c9c9;border-radius:6px;padding:.35rem .7rem;font:14px/1 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#333;margin:.4rem 0 1rem}
 .badge img{height:14px}
 label{display:block;font:14px -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#444;margin:.9rem 0 .25rem}
 input,textarea{width:100%;box-sizing:border-box;font:15px -apple-system,Segoe UI,Helvetica,Arial,sans-serif;padding:.55rem;border:1px solid #bbb;border-radius:6px}
 textarea{min-height:7rem;font-family:ui-monospace,Menlo,monospace;font-size:12px}
 button,.btn{display:inline-block;margin-top:1rem;background:#1a1a1a;color:#fff;border:0;border-radius:6px;padding:.65rem 1.2rem;font:15px -apple-system,Segoe UI,Helvetica,Arial,sans-serif;text-decoration:none;cursor:pointer}
 .addr{font:13px ui-monospace,Menlo,monospace;word-break:break-all;background:#f4f4f4;padding:.6rem;border-radius:6px}
 .qr{width:220px;height:220px;display:block;margin:1rem 0}
 .muted{color:#555;font-size:.92rem}
 .ok{color:#1d5e20}.warn{color:#7a3b00}
 hr{border:0;border-top:1px solid #e3e3e3;margin:1.8rem 0}
</style></head><body><main>${body}</main></body></html>`;

const badge = (base: string) => '<div class="badge"><img src="' + esc(base) + '/logo.svg" alt="Q-Proof"> accepted</div>';

/** The donation section: what goes on chaum.com's contact page. */
export function supportPage(base: string): string {
  return shell('Support my work', `
<h1>Support my work</h1>
<p>Gifts in bitcoin are welcome, with no promises attached.</p>
${badge(base)}
<form method="post" action="${esc(base)}/gift">
 <label for="email">Your email, used only so I can thank you (optional)</label>
 <input id="email" name="email" type="email" maxlength="200" autocomplete="email">
 <label for="note">A note (optional)</label>
 <input id="note" name="note" maxlength="500">
 <button type="submit">Give in bitcoin</button>
</form>`);
}

export async function giftPage(base: string, g: Gift, pay: { destination: string; uri: string } | null, recipientKeyId: string | null, checkoutLink: string | null): Promise<string> {
  const status = g.state === 'standing' ? '<p class="ok">Your gift arrived with Q-Proof standing. Thank you.</p>'
    : g.state === 'waiting' ? '<p class="muted">Your Q-Proof proof is in. It is checked once your transaction is six blocks deep.</p>'
    : g.state === 'flagged' ? '<p class="warn">Your gift arrived. Its Q-Proof proof did not check: ' + esc(g.verdict?.reason ?? '') + '</p>'
    : g.payments.length ? '<p class="ok">Your gift arrived. Thank you.</p>' : '';
  const qr = pay ? await QRCode.toString(pay.uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) : '';
  return shell('Give in bitcoin', `
<h1>Give in bitcoin</h1>
${status}
${pay ? `
<p>Send any amount to this address.</p>
<div class="qr">${qr}</div>
<p class="addr">${esc(pay.destination)}</p>
<a class="btn" href="${esc(pay.uri)}">Open in my wallet</a>
${recipientKeyId ? '<p class="muted">A Q-Proof wallet passes your coins\' Q-Proof standing on to this address on its own.</p>' : ''}
` : checkoutLink ? `<p><a class="btn" href="${esc(checkoutLink)}">Pay</a></p>` : '<p class="muted">The payment address is being prepared. Reload this page in a moment.</p>'}
<hr>
${badge(base)}
<p>Sent from a Q-Proof wallet? Share the custody proof from the transaction's screen and paste it here, now or later. This page's link stays open for it.</p>
<form method="post" action="${esc(base)}/gift/${esc(g.invoiceId)}/proof">
 <label for="proof">Custody proof</label>
 <textarea id="proof" name="proof" spellcheck="false" required></textarea>
 <button type="submit">Send the proof</button>
</form>`);
}

export const messagePage = (title: string, text: string, back?: string) =>
  shell(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p>${back ? `<p><a href="${esc(back)}">Back</a></p>` : ''}`);
