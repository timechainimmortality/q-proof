/** Notices to the recipient. They carry no proof contents and no Bitcoin keys. */
import nodemailer from 'nodemailer';
import type { Config } from './config';
import type { Gift } from './store';

export type Send = (subject: string, text: string) => Promise<void>;

export function mailer(c: Config): Send {
  // Without SMTP a notice cannot go out, so sending fails: the gift stays unnotified and is retried once SMTP is set.
  // Only the subject is logged: notices carry donor emails, which stay out of logs.
  if (!c.mail) return async subject => { console.log('[notice not sent: no SMTP set]', subject); throw new Error('No SMTP set'); };
  const t = nodemailer.createTransport({ host: c.mail.host, port: c.mail.port, secure: c.mail.secure, requireTLS: !c.mail.secure, auth: c.mail.user ? { user: c.mail.user, pass: c.mail.pass } : undefined });
  return async (subject, text) => { await t.sendMail({ from: c.mail!.from, to: c.notifyTo, subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 200), text }); };
}

const sats = (n?: number) => (n === undefined ? '' : n.toLocaleString('en-US') + ' sats');
const amount = (g: Gift) => g.payments.map(p => p.value + ' BTC').join(' + ') || 'unknown amount';
/** Donor text on one line, control characters removed, so it cannot pose as another line of the notice. */
// Bidi controls and zero-width characters are removed too, so a note cannot reorder or hide text in the notice.
export const oneLine = (s: string, max = 500) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '').trim().slice(0, max);

export function notice(g: Gift, btcpayUrl: string): { subject: string; text: string } {
  const lines = [
    'Amount: ' + amount(g),
    'Transaction: ' + [...new Set(g.payments.map(p => p.txid))].join(', '),
    'Donor email (as entered, unverified): ' + (g.email ? oneLine(g.email, 200) : '(none left)'),
    ...(g.note ? ['Note from the donor: "' + oneLine(g.note) + '"'] : []),
    'Invoice: ' + btcpayUrl + '/invoices/' + g.invoiceId,
  ];
  if (g.state === 'standing') {
    return {
      subject: 'Gift with Q-Proof: ' + sats(g.verdict?.standing_sats) + ' with standing',
      text: ['A gift arrived with Q-Proof standing.', '', 'Standing: ' + sats(g.verdict?.standing_sats) + (g.verdict?.verdict === 'partial' ? ' (part of the gift)' : ''), 'Standing as of block: ' + (g.verdict?.as_of_height ?? ''), ...lines, '', g.email ? 'You can write back to thank them.' : 'The donor left no email.'].join('\n'),
    };
  }
  return {
    subject: 'Gift flagged: its Q-Proof did not check',
    text: ['A gift came with a Q-Proof proof that does not show standing.', '', 'Verdict: ' + (g.verdict?.verdict ?? '') + ' (' + (g.verdict?.reason ?? '') + ')', ...lines].join('\n'),
  };
}
