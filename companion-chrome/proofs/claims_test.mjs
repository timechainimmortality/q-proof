// Holds the screens to the proved claims (AppRules.lean, Part D) and to one set of names:
//  1. every coin status pill comes from coinStatus, through coinLook (the only place state.* is used);
//  2. each timestamp line on the coin page is shown only with its own mark;
//  3. "Checking…" on the Refresh button only while a refresh is running;
//  4. counts: a count that can be 1 has a singular wording, unless the wording reads right for 1;
//  5. names: no wording uses a retired name for the key, the server, the lookup choice or Home.
import { readFileSync } from 'node:fs';
const dir = new URL('.', import.meta.url).pathname;
const ui = readFileSync(dir + '../ui.js', 'utf8'), strings = readFileSync(dir + '../strings.js', 'utf8');
let bad = 0; const fail = m => { bad++; console.log('FAIL', m); };

// 1
const look = ui.match(/function coinLook\(c\) \{[\s\S]*?\n\}/)[0];
const stateUses = [...ui.matchAll(/t\('state\.(\w+)'/g)];
const inLook = [...look.matchAll(/t\('state\.(\w+)'/g)];
const outside = stateUses.length - inLook.length - [...ui.matchAll(/t\('state\.notLookedUp'/g)].length;   // the funding line, not a status
if (outside) fail(`${outside} status wording(s) used outside coinLook`);
if (!/const m = coinStatus\(c\)\.mark;/.test(look)) fail('coinLook does not take its mark straight from coinStatus');
if (/S\.refreshing|S\.settings\.lookup/.test(look)) fail('coinLook second-guesses coinStatus');
// 2
for (const [key, mark] of [['coin.inBlock', 'checking'], ['coin.inBlockNot', 'notChecked'], ['coin.inBlockOff', 'unchecked']]) {
  const lines = ui.split('\n').filter(l => l.includes(`t('${key}'`));
  if (!lines.length || !lines.every(l => l.includes(`st.mark === '${mark}' ?`))) fail(`${key} not shown only with mark ${mark}`);
}
// 2b. "Waiting to send" only before a timestamp request has gone out (tester, test 15)
for (const [key, cond] of [['coin.stamping', '!c.stamp'], ['coin.stampSent', '&& c.stamp ?']]) {
  const lines = ui.split('\n').filter(l => l.includes(`t('${key}')`));
  if (!lines.length || !lines.every(l => l.includes(cond))) fail(`${key} not tied to whether the request has gone out`);
}
// 3
for (const l of ui.split('\n').filter(l => l.includes("t('home.refreshing')"))) if (!/S\.refreshing \? t\('home\.refreshing'\)/.test(l)) fail('Checking… shown without a running refresh');
// 4
const readsFor1 = new Set(['amount.btc', 'check.body', 'home.protected', 'home.needLook', 'home.waiting', 'home.notChecked', 'home.spent', 'home.protectN', 'step.of', 'sign.coinOf', 'check.word']);
for (const l of ui.split('\n')) for (const [, key] of l.matchAll(/t\('([\w.]+)', \{ n:/g)) {
  if (readsFor1.has(key)) continue;
  if (!/=== 1 \? t\('[\w.]+'\)/.test(l)) fail(`count wording ${key} has no singular form on its line: ${l.trim().slice(0, 90)}`);
}
// 5
const retired = ['Shadow key', 'key code', 'public code', 'in Your coins', 'Check Your coins', 'lookup server', 'block server', 'not protected yet',
  'Approved in your', 'Looking up is off', 'Lookups are off', '(lookups off)', 'lookups are off)', 'Back to coins', 'set below first'];
for (const w of retired) if (strings.includes(w)) fail(`retired name in the wording: "${w}"`);
const keyNames = [...strings.matchAll(/(?:Q-Proof )?key (ID|id)\b/gi)].length;
if (!keyNames) fail('no "Q-Proof key ID" wording found');
// 6. success messages: shown only through confirmThen, which checks the stored record first (CLAIMS in app.js)
const app = readFileSync(dir + '../app.js', 'utf8');
const successKeys = ['settings.saved', 'lookup.applied', 'receipts.saved', 'receipts.saved1', 'receipts.savedN', 'add.added', 'check.ready', 'receipts.imported3'];
for (const k of successKeys) {
  if (!new RegExp(`'${k.replace('.', '\\.')}'\\s*:`).test(app) && !app.includes(`CLAIMS['${k}']`)) fail(`no claim for ${k}`);
  if (new RegExp(`t\\('${k.replace('.', '\\.')}'`).test(ui)) fail(`${k} shown without its claim being checked`);
}
if (/saved: true \}/.test(ui)) fail('"Receipts file saved" on the last screen set without checking the record');
// 7. every name the wording sends people to is a label that exists
const en = {}; for (const [, k, , v] of strings.matchAll(/'([\w.]+)':\s*(["'])(.*?)\2\s*[,\n}]/g)) en[k] = v;
const labels = new Set(Object.values(en).map(v => v.replace(/\s*\(.*$/, '').replace(/[.…]$/, '')));
const external = new Set(['Sign message', 'Home']);   // the wallet's own menu item; Home: the coin list, as "Back to Home" names it
const named = [];
for (const v of Object.values(en)) {
  for (const [, q] of v.matchAll(/“([^”{}]+)”/g)) named.push(q);
  for (const [, q] of v.matchAll(/\b[Tt]ap ([A-Z][\w ]*?)(?= on | to |,|\.|$)/g)) named.push(q);
  for (const [, q] of v.matchAll(/\b([A-Z][\w ]*?) below\b/g)) named.push(q);
  for (const [, q] of v.matchAll(/\bon (Home)\b/g)) named.push(q);
  if (/\bin Settings\b/.test(v)) named.push('Settings');
}
for (const q of new Set(named)) if (!labels.has(q) && !external.has(q)) fail(`wording names "${q}", which no screen shows`);
// 8. the receipts file name: network, then the device's local date and time to the minute
const nameFn = new Function(ui.match(/function receiptsFileName\(network, d = new Date\(\)\) \{[\s\S]*?\n\}/)[0] + '; return receiptsFileName;')();
for (const d of [new Date(2026, 0, 2, 3, 4), new Date(2026, 11, 31, 23, 59), new Date(2027, 5, 15, 0, 0)]) {
  const p = x => String(x).padStart(2, '0');
  const want = `qproof-receipts-main-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.qproof`;
  if (nameFn('main', d) !== want) fail('file name not in local time: ' + nameFn('main', d));
}
console.log(bad ? `${bad} claim checks failed` : 'claim checks pass');
process.exit(bad ? 1 : 0);
