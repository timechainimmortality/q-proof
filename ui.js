'use strict';
/*
 * Q-Proof screens, from the Figma design "Q-Proof Extension" (Dark, 16 Dec 2026). The same file runs
 * in the browser extension, the web app and the phone apps. Every word comes from strings.js through t(); nothing here
 * is English. Layout uses logical properties, so right-to-left languages mirror on their own.
 * Hot keys, spending and listing coins from a wallet's public key are in the design and come in the next stage.
 */

// ------------------------------------------------------------------ view helpers

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
/** Line icons, drawn as SVG paths (24 x 24, stroked). */
const ICONS = {
  back: 'M15 18l-6-6 6-6', chev: 'M9 18l6-6-6-6', check: 'M20 6L9 17l-5-5', x: 'M18 6L6 18M6 6l12 12', plus: 'M12 5v14M5 12h14',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', shieldok: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4',
  cold: 'M12 2v20M4.9 7l14.2 10M4.9 17L19.1 7', clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
  refresh: 'M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5', alert: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 8v4M12 16h.01',
  send: 'M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z', eye: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6', key: 'M7.5 21a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM11.4 11.6L21 2M15.5 7.5l3 3L22 7l-3-3',
  pen: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z', lock: 'M5 11h14v10H5zM7 11V7a5 5 0 0 1 10 0v4',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3', upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  wallet: 'M3 6h15a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H3zM3 6l12-3v3M16 14h2', copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'i', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  const p = document.createElementNS(NS, 'path'); p.setAttribute('d', ICONS[name] || ''); svg.append(p);
  return svg;
}
const view = () => document.getElementById('view');
let flashMsg = null;
// a message stays up for a few seconds, through any redraws a refresh causes, until it times out or another screen opens
let flashTimer = null;
function flash(text, kind = 'info') {
  flashMsg = { text, kind };
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashMsg = null; softRender(); }, kind === 'err' ? 12000 : 5000);
  render();
}
function msgBox() { if (!flashMsg) return null; const m = flashMsg; return h('div', { class: 'msg ' + m.kind, role: 'status' }, m.text); }

/** Runs an action from a button: one at a time, errors shown in plain words. */
function act(fn) {
  return async ev => {
    if (S.busy) return;
    S.busy = true;
    const b = ev?.currentTarget; if (b) b.disabled = true;
    try { await fn(); } catch (e) { flash(e.message || String(e), 'err'); }
    finally { S.busy = false; if (b) b.disabled = false; }
  };
}
function copyButton(text, label = t('btn.copy'), cls = 'plain small') {
  return h('button', { class: cls, onclick: async e => {
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(text); b.textContent = t('btn.copied'); } catch { b.textContent = t('btn.copyFailed'); }
  } }, label);
}
/** Bitcoin amounts as in the design: BTC with at least five decimals, never dropping a satoshi. */
function btc(satsN) {
  let s = (Number(satsN || 0) / 1e8).toFixed(8);
  while (s.endsWith('0') && s.split('.')[1].length > 5) s = s.slice(0, -1);
  return t('amount.btc', { n: s });
}
const amount = btc;
const go = s => { screen = s; flashMsg = null; render(); };
const buttons = (...b) => h('div', { class: 'buttons' }, b);
const wordsGrid = words => h('ol', { class: 'words' }, words.map(w => h('li', {}, w)));
const wordsBox = () => h('textarea', { class: 'mono', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: t('words.placeholder') });
const bigIcon = (name, kind = '') => h('div', { class: 'icon ' + kind }, icon(name));
const title = (text, sub) => [h('h1', {}, text), sub ? h('p', { class: 'sub' }, sub) : null];
/** The design's step header: back button, flow name, "Step n of m" and a segmented bar. */
function stepper(name, i, n, onBack) {
  return h('div', { class: 'stepper' },
    h('button', { class: 'back', 'aria-label': t('btn.back'), onclick: onBack || (() => go(null)) }, icon('back')),
    h('span', { class: 'title' }, name),
    n ? h('span', { class: 'of' }, t('step.of', { i, n })) : h('span'),
    n ? h('div', { class: 'bar' }, Array.from({ length: n }, (_, k) => h('i', { class: k < i ? 'on' : '' }))) : null);
}
const warnline = (text, bad) => h('p', { class: 'warnline' + (bad ? ' bad' : '') }, icon('alert'), h('span', {}, text));

/** A coin's state as the design shows it: icon, colour and words. */
function coinLook(c) {
  const m = coinStatus(c).mark;
  return {
    verified: { dot: 'cold', icon: 'cold', text: t('state.verified') },
    pending: { dot: 'pending', icon: 'clock', text: t('state.pending') },
    checking: { dot: 'checking', icon: 'refresh', text: t('state.checking') },
    unchecked: { dot: 'checking', icon: 'clock', text: t('state.unchecked') },
    notChecked: { dot: 'checking', icon: 'clock', text: t('state.notChecked') },
    none: { dot: 'none', icon: 'shield', text: t('state.none') },
    unconfirmed: { dot: 'unconfirmed', icon: 'clock', text: t('state.unconfirmed') },
    spent: { dot: 'spent', icon: 'send', text: t('state.spent') },
  }[m] || { dot: 'none', icon: 'shield', text: m };
}
function mark(c) { const l = coinLook(c); return h('span', { class: 'pill' + (l.dot === 'cold' ? '' : ' grey') }, icon(l.icon), l.text); }

/** How many of these coins, signed and saved in this window, now hold another window's signature instead. */
function replacedHere(ids) {
  return ids.filter(id => S.mine[id] && S.coins.find(c => c.id === id)?.digest !== S.mine[id]).length;
}
/** The receipts file's name: network, then the device's local date and time, so each save gets a new file. */
function receiptsFileName(network, d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `qproof-receipts-${network}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.qproof`;
}
/**
 * Writes the receipts file. Says the receipts are saved only when the save is known to have happened:
 * Android's own "save to" screen and Chrome's save dialog report it; a plain download can't, so the
 * person is asked to confirm (confirmSave). Returns true (saved), false (not saved) or null (unknown).
 */
async function writeReceiptsFile(f) {
  // a new name each time, so a later save never quietly replaces the file an earlier one made
  const name = receiptsFileName(f.network || S.settings.network);
  f.name = name;
  if (globalThis.QProofAndroid?.saveFile) {
    // the answer is matched to this save by a random name, so an answer for another save can't be taken for this one
    const id = randomHex(16);
    return new Promise(res => {
      let settled = false;
      const finish = v => { if (settled) return; settled = true; globalThis.qproofSaved = null; document.removeEventListener('visibilitychange', back); res(v); };
      globalThis.qproofSaved = (got, ok) => { if (got === id) finish(ok === true); };
      // if Android restarted the app's screen while its Save screen was open, no answer comes: once the app is back
      // in view, wait a little, then treat the save as unknown and ask the person (never as saved)
      const back = () => { if (document.visibilityState === 'visible') setTimeout(() => finish(null), 20000); };
      document.addEventListener('visibilitychange', back);
      QProofAndroid.saveFile(id, name, f.text);
    });
  }
  if (typeof globalThis.showSaveFilePicker === 'function') {
    let handle;
    try { handle = await showSaveFilePicker({ suggestedName: name }); } catch (e) { if (e?.name === 'AbortError') return false; handle = null; }
    if (handle) { const w = await handle.createWritable(); await w.write(f.text); await w.close(); return true; }
  }
  const url = URL.createObjectURL(new Blob([f.text], { type: 'application/octet-stream' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return null;
}
/** Saves the receipts file, then runs after(count) once it is saved; a cancelled save changes nothing. */
/** The line's start and end, exactly as the wallet will show them, to compare before signing. */
function lineCheckCard(line) {
  const sp = line.indexOf(' ', line.indexOf(' ') + 1);            // "Q-Proof v5 " then the code
  const prefix = sp > 0 ? line.slice(0, sp) : '';
  const code = sp > 0 ? line.slice(sp + 1) : line;
  const a = code.slice(0, 4), b = code.slice(4, 8), c2 = code.slice(-8, -4), d = code.slice(-4);
  return h('div', { class: 'card linecheck' },
    h('div', { class: 'label' }, t('line.title')),
    h('div', { class: 'line' }, `${prefix} ${a}${b}…${c2}${d}`),
    h('div', { class: 'codes' },
      h('div', {}, h('div', { class: 'label' }, t('line.starts')), h('div', { class: 'chips' }, h('span', { class: 'chip' }, a), h('span', { class: 'chip' }, b))),
      h('div', {}, h('div', { class: 'label' }, t('line.ends')), h('div', { class: 'chips' }, h('span', { class: 'chip' }, c2), h('span', { class: 'chip' }, d)))));
}
/** Shows a success message only if what is stored bears it out (CLAIMS in app.js); otherwise says so. */
async function confirmThen(key, args, facts, kind) {
  let ok = false;
  try { ok = !!CLAIMS[key] && await CLAIMS[key](facts); } catch { ok = false; }
  flash(ok ? t(key, args) : t('err.notConfirmed'), ok ? kind : 'err');
  return ok;
}
async function saveThen(after) {
  const f = receiptsFile();
  const ok = await writeReceiptsFile(f);
  // locked or switched while the save dialog was open: nothing is marked and no screen opens
  const same = () => S.seedHex && S.epoch === f.epoch && S.settings.network === f.network && S.settings.identity?.public_key === f.key;
  if (!same()) return;
  if (ok === false) { flash(t('receipts.notSaved'), 'err'); return; }
  if (ok === true) { await markReceiptsSaved(f.digests, f.network); return same() ? after(f.count, f) : undefined; }
  go({ name: 'confirmSave', f, after, back: screen });
}
/** Asks for a receipts file and reads it; resolves null if the person cancels. */
function pickFile() {
  return new Promise((res, rej) => {
    let settled = false;
    const done = (fn, v) => { if (settled) return; settled = true; window.removeEventListener('focus', onFocus); inp.remove(); fn(v); };
    const inp = h('input', { type: 'file', accept: '.qproof,.txt,application/octet-stream,text/plain', hidden: true });
    inp.addEventListener('change', async () => {
      const f = inp.files[0];
      if (!f) return done(res, null);
      if (f.size > MAX_RECEIPTS_FILE) return done(rej, new Error(t('err.tooBig')));
      try { done(res, await f.text()); } catch (e) { done(rej, e); }
    });
    inp.addEventListener('cancel', () => done(res, null));
    // older browsers send no "cancel": when the window comes back with no file chosen, give up after a while
    const onFocus = () => setTimeout(() => { if (!inp.files?.length) done(res, null); }, 4000);
    window.addEventListener('focus', onFocus);
    document.body.append(inp); inp.click();
  });
}

// ------------------------------------------------------------------ screens

let screen = null; // the screen on show when not the coin list: { name, ...state }

function render() {
  const unlocked = !!S.seedHex;
  const badge = document.getElementById('netbadge');
  badge.hidden = !unlocked;
  badge.textContent = S.tip ? t('net.badge', { net: net().title, tip: S.tip.toLocaleString(QPROOF_LANG) }) : t('net.badgeNoTip', { net: net().title });
  badge.className = 'badge' + (S.settings.network === 'mainnet' ? ' main' : '');
  const gear = document.getElementById('gear');
  if (gear) {
    gear.hidden = !unlocked;
    gear.setAttribute('aria-label', t('home.settings'));
    if (!gear.firstChild) gear.append(icon('gear'));
    gear.onclick = () => go({ name: 'settings' });
  }
  document.getElementById('foot').textContent = t('app.footer');
  const v = view();
  // A redraw never loses what the person typed and hasn't acted on: boxes they changed keep their text (and focus)
  // when the same screen is drawn again, whatever caused the redraw (a message, another window's save, a refresh).
  const FIELDS = 'textarea, input:not([type=radio]):not([type=checkbox]):not([type=file])';
  const which = screen ? screen.name : 'home';
  const kept = drawnScreen === which ? [...v.querySelectorAll(FIELDS)].map(e => (e.value !== e.defaultValue ? { value: e.value, focus: e === document.activeElement, start: e.selectionStart, end: e.selectionEnd } : null)) : [];
  v.replaceChildren();
  let content;
  if (screen) content = SCREENS[screen.name]();
  else if (!S.settings.identity) content = SCREENS.welcome();
  else if (!unlocked) content = SCREENS.unlock();
  else content = SCREENS.home();
  v.append(...[msgBox(), content].flat(Infinity).filter(Boolean));
  const now = [...v.querySelectorAll(FIELDS)];
  kept.forEach((k, i) => {
    if (!k || !now[i]) return;
    now[i].value = k.value;
    if (k.focus) { now[i].focus(); try { now[i].setSelectionRange(k.start, k.end); } catch { } }
  });
  drawnScreen = which;
}
let drawnScreen = null;

const SCREENS = {
  welcome() {
    const point = (ic, text) => h('div', { class: 'rowline' }, h('span', { class: 'dot done' }, icon(ic)), h('span', {}, text));
    return [
      h('img', { class: 'logo', src: 'icons/icon128.png', alt: '' }),
      title(t('welcome.title')),
      h('div', { class: 'rows' }, point('wallet', t('welcome.p1')), point('shieldok', t('welcome.p2')), point('check', t('welcome.p3'))),
      buttons(h('button', { class: 'primary wide', onclick: () => { const seed = randomHex(32); go({ name: 'backup', words: Engine.call('seedWords', { seedHex: seed }) }); } }, t('welcome.start'))),
      h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => go({ name: 'restore' }) }, icon('refresh'), t('welcome.haveBackup'))),
    ];
  },

  backup() {
    const s = screen;
    return [
      stepper(t('setup.name'), 1, 2, () => go(null)),
      bigIcon('pen'),
      title(t('backup.title'), t('backup.sub')),
      wordsGrid(s.words),
      warnline(t('backup.notWallet')),
      h('p', { class: 'faint' }, t('backup.private')),
      buttons(h('button', { class: 'primary wide', onclick: () => go({ name: 'checkBackup', words: s.words, asked: Engine.call('wordsToCheck', { randomHex: randomHex(64) }) }) }, t('backup.next'))),
    ];
  },

  checkBackup() {
    const s = screen;
    const inputs = s.asked.map(n => h('input', { class: 'mono', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: t('check.word', { n }), 'aria-label': t('check.word', { n }) }));
    return [
      stepper(t('setup.name'), 2, 2, () => go({ name: 'backup', words: s.words })),
      bigIcon('check'),
      title(t('check.title'), t('check.body', { n: s.asked.length })),
      h('div', { class: 'asked' }, s.asked.map((n, i) => [h('span', { class: 'n' }, '#' + n), inputs[i]])),
      buttons(h('button', { class: 'primary wide', onclick: act(async () => {
        const wrong = s.asked.filter((n, i) => inputs[i].value.trim().toLowerCase() !== s.words[n - 1]);
        if (wrong.length) throw new Error(t('check.wrong', { list: wrong.join(', ') }));
        await unlock(s.words.join(' '));
        screen = null;
        await confirmThen('check.ready', {}, { key: S.settings.identity?.public_key });
      }) }, t('btn.check'))),
      h('div', { class: 'links' }, h('button', { class: 'link dim', onclick: () => go({ name: 'backup', words: s.words }) }, t('check.again'))),
    ];
  },

  restore() {
    const box = wordsBox();
    return [
      stepper(t('restore.name'), 1, 3, () => go(S.settings.identity && S.seedHex ? { name: 'settings' } : null)),
      bigIcon('refresh'),
      title(t('restore.title'), t('restore.body')),
      box,
      warnline(t('backup.notWallet')),
      buttons(h('button', { class: 'primary wide', onclick: act(async () => { await unlock(box.value); go({ name: 'restoreReceipts' }); }) }, t('btn.continue'))),
    ];
  },

  restoreReceipts() {
    return [
      stepper(t('restore.name'), 2, 3, () => go(null)),
      bigIcon('file'),
      title(t('restore2.title'), t('restore2.body')),
      buttons(h('button', { class: 'primary wide', onclick: act(async () => {
        const text = await pickFile();
        if (text == null) return;   // cancelled; an empty file goes on to say it isn't a receipts file
        const r = await importReceipts(text);
        go({ name: 'restoreResult', ...r });
        refresh();
      }) }, icon('upload'), t('restore2.file'))),
      h('div', { class: 'links' }, h('button', { class: 'link dim', onclick: () => { go(null); refresh(); } }, icon('x'), t('restore2.none'))),
    ];
  },

  restoreResult() {
    const s = screen;
    const all = !s.rejected;
    return [
      stepper(t('restore.name'), 3, 3, () => go(null)),
      bigIcon(all ? 'check' : 'alert', all ? '' : 'warn'),
      title(t('restore3.title'), all ? t('restore3.all') : t('restore3.some')),
      h('p', { class: 'faint' }, t('restore3.counts', { added: s.added, present: s.present, rejected: s.rejected })),
      buttons(h('button', { class: 'primary wide', onclick: () => { go(null); refresh(); } }, t('done.back'))),
    ];
  },

  unlock() {
    const box = wordsBox();
    return [
      bigIcon('lock'),
      title(t('unlock.title'), t('unlock.body')),
      h('p', { class: 'mono faint', style: 'text-align:center' }, t('unlock.key', { id: S.settings.identity.key_id })),
      box,
      buttons(h('button', { class: 'primary wide', onclick: act(async () => { await unlock(box.value); render(); refresh(); }) }, t('unlock.go'))),
    ];
  },

  home() {
    // counts by state: routine waiting isn't shown as something to act on
    // every listed coin is counted in exactly one of these (proofs/browser/screens_test.py checks they add up)
    let prot = 0, look = 0, wait = 0, off = 0, spent = 0;
    for (const c of S.coins) {
      const m = coinStatus(c).mark;
      if (m === 'verified') prot++; else if (m === 'none') look++; else if (m === 'unchecked') off++; else if (m === 'spent') spent++; else wait++;
    }
    const live = S.coins.filter(c => !c.spentBy);
    const total = live.reduce((a, c) => a + Number(c.valueSats || 0), 0);
    const toProtect = S.coins.filter(c => coinStatus(c).mark === 'none').length;
    const unsaved = unsavedReceipts();
    const lastTip = (S.settings.lastTip || {})[S.settings.network];
    // with "don't look up" there is no chain to reach, so no "couldn't check" banner: a plain note instead
    const lookupsOff = (S.settings.lookup || 'public') === 'none';
    const offline = !lookupsOff && !S.refreshing && S.tip == null && S.coins.length > 0 && S.refreshedOnce;
    return [
      lookupsOff && S.coins.length ? h('p', { class: 'faint' }, t('home.lookupsOff')) : null,
      offline ? h('div', { class: 'banner' }, icon('alert'),
        h('div', { class: 'grow' }, t('home.offline'), h('small', {}, lastTip ? t('home.lastChecked', { h: lastTip.toLocaleString(QPROOF_LANG) }) : t('home.neverChecked'))),
        h('button', { class: 'act', onclick: () => refresh() }, t('btn.retry'))) : null,
      unsaved ? h('div', { class: 'banner' }, icon('file'),
        h('div', { class: 'grow' }, t('home.saveReceipts'), h('small', {}, unsaved === 1 ? t('home.unsaved1') : t('home.unsaved', { n: unsaved }))),
        h('button', { class: 'act', onclick: act(() => saveThen((n, f) => { go(null); return confirmThen('receipts.saved', {}, f); })) }, t('btn.save'))) : null,
      S.coinsUnreadable ? h('div', { class: 'banner bad' }, icon('alert'), h('div', { class: 'grow' }, t('home.unreadable'))) : null,
      h('div', { class: 'card total' },
        h('div', { class: 'label' }, t('home.totalLabel')),
        h('div', { class: 'sum' }, btc(total)),
        h('div', { class: 'counts' },
          h('span', { class: 'ok' }, icon('shieldok'), t('home.protected', { n: prot })),
          look ? h('span', { class: 'warn' }, icon('alert'), t('home.needLook', { n: look })) : null,
          wait ? h('span', {}, t('home.waiting', { n: wait })) : null,
          off ? h('span', {}, t('home.notChecked', { n: off })) : null,
          spent ? h('span', {}, t('home.spent', { n: spent })) : null)),
      S.coins.length
        ? h('div', { class: 'rows' }, S.coins.map(c => {
          const l = coinLook(c);
          return h('button', { class: 'coin' + (l.dot === 'spent' ? ' spentrow' : ''), onclick: () => go({ name: 'coin', id: c.id }) },
            h('span', { class: 'dot ' + l.dot }, icon(l.icon)),
            h('span', {}, h('div', { class: 'amt' }, btc(c.valueSats)), h('div', { class: 'state ' + l.dot }, l.text)),
            h('span', { class: 'chev' }, icon('chev')));
        }))
        : h('p', { class: 'sub' }, t('home.empty')),
      buttons(
        h('button', { class: 'plain', onclick: () => go({ name: 'add' }) }, icon('plus'), t('home.add')),
        h('button', { class: 'primary', disabled: !toProtect, onclick: () => go({ name: 'protect' }) }, icon('shield'), toProtect ? t('home.protectN', { n: toProtect }) : t('home.protect'))),
      h('div', { class: 'links' },
        h('button', { class: 'link', onclick: () => refresh(), disabled: S.refreshing }, icon('refresh'), S.refreshing ? t('home.refreshing') : t('home.refresh')),
        h('button', { class: 'link', onclick: () => go({ name: 'verify' }) }, icon('search'), t('home.checkProof'))),
    ];
  },

  coin() {
    const c = S.coins.find(x => x.id === screen.id);
    if (!c) { screen = null; return SCREENS.home(); }
    const st = coinStatus(c);
    const item = (ok, text) => h('div', { class: 'rowline' }, h('span', { class: 'dot ' + (ok ? 'done' : 'todo') }, icon(ok ? 'check' : 'clock')), h('span', {}, text));
    return [
      stepper(t('coin.name'), 0, 0),
      h('div', { class: 'card row' }, h('div', { class: 'grow' }, h('div', { class: 'total' , style: 'padding:0' }, h('div', { class: 'sum', style: 'font-size:24px' }, btc(c.valueSats))),
        // the pill already says "Waiting for first confirmation", so the line under the amount doesn't repeat it
        c.fundingHeight != null ? h('div', { class: 'faint' }, t('coin.received', { h: c.fundingHeight.toLocaleString(QPROOF_LANG) })) : (S.settings.lookup || 'public') === 'none' ? h('div', { class: 'faint' }, t('state.notLookedUp')) : null), mark(c)),
      c.exposed == null && !c.receipt ? h('div', { class: 'banner' }, icon('alert'), h('div', { class: 'grow' }, t('coin.historyUnknown'),
        // with lookups off no server was asked, so don't blame one
        h('small', {}, (S.settings.lookup || 'public') === 'none' ? t('coin.historyOff') : t('coin.historyUnknownSub')))) : null,
      c.exposed && !c.receipt ? h('div', { class: 'banner bad' }, icon('alert'), h('div', { class: 'grow' }, t('coin.exposed'))) : null,
      h('div', { class: 'rows' },
        c.receipt ? item(true, t('coin.approved')) : null,
        // "waiting to send" only before the request has gone out; after that, waiting for a block
        c.receipt && st.mark === 'pending' && !c.stamp ? item(false, t('coin.stamping')) : null,
        c.receipt && st.mark === 'pending' && c.stamp ? item(false, t('coin.stampSent')) : null,
        st.mark === 'checking' ? item(false, t('coin.inBlock', { h: st.height })) : null,
        st.mark === 'notChecked' ? item(false, t('coin.inBlockNot', { h: st.height })) : null,
        st.mark === 'unchecked' ? item(false, t('coin.inBlockOff', { h: st.height })) : null,
        st.mark === 'verified' || (st.mark === 'spent' && c.anchorCheck === 'confirmed') ? item(true, t('coin.verified', { h: st.height })) : null,
        c.receipt ? item(true, t('coin.cold')) : null,
        st.mark === 'spent' ? item(true, t('coin.spentIn', { txid: middle(c.spentBy, 8) })) : null),
      c.reason && c.anchorCheck !== 'confirmed' ? h('p', { class: 'faint' }, c.reason) : null,
      h('p', { class: 'mono faint' }, t('coin.output', { id: middle(c.txid, 8) + ':' + c.vout }), h('br'), c.address),
      buttons(
        !c.receipt && coinStatus(c).mark === 'none' ? h('button', { class: 'primary', onclick: () => go({ name: 'sign', ids: [c.id], i: 0, done: [] }) }, icon('shield'), t('coin.protect')) : null,
        c.receipt ? copyButton(JSON.stringify(anchored(c)), t('coin.copyReceipt'), 'plain') : null,
        !c.receipt ? h('button', { class: 'plain', onclick: act(async () => { await removeCoin(c.id); go(null); }) }, t('coin.remove')) : null),
      c.receipt ? h('p', { class: 'faint' }, t('coin.receiptNote')) : null,
    ];
  },

  add() {
    const s = screen;
    const mode = S.settings.lookup || 'public';
    const box = h('input', { class: 'mono', placeholder: mode === 'none' ? t('add.placeholderRaw') : t('add.placeholder'), value: s.query || '' });
    const list = (s.found || []).map(c => {
      const reason = c.already ? t('add.already') : !canCommit(c.out) ? kindReason(c.out.kind) : null;
      return h('div', { class: 'card' + (reason ? ' muted' : '') },
        h('div', { class: 'row' },
          h('div', { class: 'grow' }, h('div', { class: 'amt' }, btc(c.out.value_sats)), h('div', { class: 'mono faint' }, c.out.address || t('add.noAddress'))),
          h('span', { class: 'faint' }, c.height != null ? t('add.confirmed') : t('add.unconfirmed'))),
        reason ? h('p', { style: 'margin:8px 0 0' }, reason)
          : buttons(h('button', { class: 'primary', onclick: act(async () => {
            const coin = await addCoin(c);
            if (coin.fundingHeight == null) { screen = null; await confirmThen('add.added', {}, { id: coin.id }); } else go({ name: 'coin', id: coin.id });
          }) }, icon('plus'), t('add.this'))));
    });
    return [
      stepper('', 0, 0)   /* the page title below names it; once is enough */,
      title(t('add.title'), mode === 'none' ? t('add.bodyRaw') : t('add.body', { prefixes: net().label })),
      h('p', { class: 'faint', style: 'text-align:center' }, t('add.mode.' + mode)),
      box,
      buttons(h('button', { class: 'primary wide', onclick: act(async () => { s.query = box.value; s.found = await lookUp(box.value); render(); }) }, icon('search'), mode === 'none' ? t('add.read') : t('add.lookUp'))),
      list,
    ];
  },

  protect() {
    const ids = S.coins.filter(c => coinStatus(c).mark === 'none').map(c => c.id);
    if (!ids.length) return [stepper(t('protect.name'), 1, 4), h('p', { class: 'sub' }, t('protect.none'))];
    return [
      stepper(t('protect.name'), 1, 4),
      bigIcon('shield'),
      title(ids.length === 1 ? t('protect.title1') : t('protect.title', { n: ids.length }), t('protect.body')),
      h('div', { class: 'rows' }, ids.map(id => { const c = S.coins.find(x => x.id === id); return h('div', { class: 'rowline' }, h('span', { class: 'grow amt' }, btc(c.valueSats)), h('span', { class: 'pill' }, icon('cold'), t('protect.cold'))); })),
      h('p', { class: 'faint' }, t('protect.coldNote')),
      buttons(h('button', { class: 'primary wide', onclick: () => go({ name: 'sign', ids, i: 0, done: [] }) }, t('btn.continue'))),
    ];
  },

  /** Protect step 2: sign the line in the wallet. */
  /** Protect step 2: the line to sign, with its start and end to check in the wallet before signing. */
  sign() {
    const s = screen;
    const coin = S.coins.find(c => c.id === s.ids[s.i]);
    if (!coin) { screen = null; return SCREENS.home(); }
    if (!s.prepared) s.prepared = Engine.call('prepare', { txHex: coin.txHex, vout: coin.vout, network: S.settings.network, seedHex: S.seedHex, issuedAt: issuedNow() });
    const of = s.ids.length > 1 ? ' · ' + t('sign.coinOf', { i: s.i + 1, n: s.ids.length }) : '';
    return [
      stepper(t('protect.name') + of, 2, 4, () => go({ name: 'protect' })),
      bigIcon('wallet'),
      title(t('sign.title'), t('sign.sub', { amount: btc(coin.valueSats) })),
      h('div', { class: 'card' },
        h('label', { style: 'margin-top:0' }, t('sign.address')), h('div', { class: 'row' }, h('div', { class: 'mono grow' }, coin.address), copyButton(coin.address)),
        h('label', {}, t('sign.line')), h('div', { class: 'row' }, h('div', { class: 'mono grow' }, s.prepared.line), copyButton(s.prepared.line))),
      lineCheckCard(s.prepared.line),
      warnline(t('line.different'), true),
      h('div', { class: 'row', style: 'justify-content:center;margin:8px 0' }, h('span', { class: 'pill' }, icon('shieldok'), t('sign.notPayment'))),
      warnline(t('sign.warn')),
      s.prepared.note ? h('p', { class: 'faint' }, s.prepared.note) : null,
      h('details', {}, h('summary', {}, t('sign.where')), h('p', {}, t('sign.whereSparrow')), h('p', {}, t('sign.whereOther'))),
      buttons(h('button', { class: 'primary wide', onclick: () => go({ ...s, name: 'checkLine' }) }, t('sign.signed'))),
      h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => go({ name: 'mismatch', back: { ...s, name: 'sign' } }) }, icon('x'), t('line.noMatch'))),
    ];
  },

  /** Protect step 3: paste the signature from the wallet. */
  checkLine() {
    const s = screen;
    const coin = S.coins.find(c => c.id === s.ids[s.i]);
    if (!coin) { screen = null; return SCREENS.home(); }
    const sig = h('textarea', { class: 'mono', autocomplete: 'off', spellcheck: 'false', placeholder: t('sign.placeholder') });
    const next = () => {
      const i = s.i + 1;
      if (i < s.ids.length) go({ name: 'sign', ids: s.ids, i, done: s.done || [] });
      else go({ name: 'saveReceipts', ids: s.done || [] });
    };
    return [
      stepper(t('protect.name'), 3, 4, () => go({ ...s, name: 'sign' })),
      bigIcon('copy'),
      title(t('paste.title'), t('paste.sub')),
      h('label', {}, t('sign.paste')), sig,
      buttons(h('button', { class: 'primary wide', onclick: act(async () => {
        const epoch = S.epoch;
        await finishCoin(coin, s.prepared, sig.value);   // saved before the next screen says it can close
        if (S.epoch !== epoch || !S.seedHex) return;
        s.done = [...(s.done || []), coin.id];
        next();
      }) }, icon('copy'), t('sign.save'))),
      h('div', { class: 'links' }, h('button', { class: 'link dim', onclick: next }, t('sign.later'))),
    ];
  },

  mismatch() {
    return [
      bigIcon('alert', 'bad'),
      title(t('mismatch.title'), t('mismatch.body')),
      buttons(h('button', { class: 'primary wide', onclick: () => go(null) }, t('done.back'))),
      h('div', { class: 'links' }, h('button', { class: 'link dim', onclick: () => go(screen.back) }, t('mismatch.again'))),
    ];
  },

  /** A download can't report whether it was saved, so the person says so. */
  confirmSave() {
    const s = screen;
    return [
      bigIcon('file'),
      title(t('confirmSave.title'), t('confirmSave.body', { name: s.f.name || 'qproof-receipts' })),
      buttons(h('button', { class: 'primary wide', onclick: act(async () => {
        if (!S.seedHex || S.epoch !== s.f.epoch || S.settings.network !== s.f.network) { go(null); return; }
        await markReceiptsSaved(s.f.digests, s.f.network); await s.after(s.f.count, s.f);
      }) }, icon('check'), t('confirmSave.yes'))),
      h('div', { class: 'links' },
        h('button', { class: 'link', onclick: act(async () => {
          const ok = await writeReceiptsFile(s.f);   // the same handling as the first try
          if (!S.seedHex || S.epoch !== s.f.epoch || S.settings.network !== s.f.network) { go(null); return; }
          if (ok === true) { await markReceiptsSaved(s.f.digests, s.f.network); await s.after(s.f.count, s.f); }
          else if (ok === false) flash(t('receipts.notSaved'), 'err');
        }) }, icon('download'), t('confirmSave.again')),
        h('button', { class: 'link dim', onclick: () => go(s.back) }, t('confirmSave.no'))),
    ];
  },

  /** Protect step 4: save the receipts file (restore needs it; the words can't bring receipts back). */
  saveReceipts() {
    const s = screen;
    if (!s.ids.length) { screen = null; return SCREENS.home(); }
    // another window's signature replaced this one's for every coin here: say so at once, rather than ask for a save
    if (replacedHere(s.ids) === s.ids.length) { screen = { name: 'done', ids: s.ids, saved: false }; return SCREENS.done(); }
    const n = S.coins.filter(c => c.receipt).length;
    return [
      stepper(t('protect.name'), 4, 4, () => go(null)),
      bigIcon('file'),
      title(t('receipts.title'), t('receipts.body')),
      h('div', { class: 'card row' }, h('span', { class: 'dot done' }, icon('file')),
        h('div', { class: 'grow' }, h('div', { class: 'mono' }, receiptsFileName(S.settings.network)), h('div', { class: 'faint' }, n === 1 ? t('receipts.count1') : t('receipts.count', { n })))),
      h('p', { class: 'faint' }, t('receipts.again')),
      buttons(h('button', { class: 'primary wide', onclick: act(() => saveThen(async (n, f) => go({ name: 'done', ids: s.ids, saved: await CLAIMS['receipts.saved'](f) }))) }, icon('download'), t('receipts.save'))),
      h('div', { class: 'links' }, h('button', { class: 'link', onclick: () => go({ name: 'done', ids: s.ids, saved: false }) }, icon('clock'), t('receipts.later'))),
      h('p', { class: 'faint', style: 'text-align:center' }, t('receipts.reminder')),
    ];
  },

  done() {
    const s = screen;
    const n = s.ids.length;
    if (!n) { screen = null; return SCREENS.home(); }
    const item = (ok, text, sub) => h('div', { class: 'rowline' }, h('span', { class: 'dot ' + (ok ? 'done' : 'todo') }, icon(ok ? 'check' : 'clock')), h('span', {}, text, sub ? h('div', { class: 'faint' }, sub) : null));
    // another window signed one of these coins at the same moment and its signature was kept instead of this one's
    const replaced = replacedHere(s.ids);
    if (replaced === n) return [
      bigIcon('alert'),
      title(t('done.elsewhereTitle'), t('done.elsewhereSub')),
      buttons(h('button', { class: 'primary wide', onclick: () => { go(null); refresh(); } }, t('done.back'))),
    ];
    return [
      bigIcon('check'),
      title(n === 1 ? t('done.title1') : t('done.title'), n === 1 ? t('done.sub1') : t('done.sub', { n })),
      replaced ? warnline(replaced === 1 ? t('done.elsewhere1') : t('done.elsewhere', { n: replaced })) : null,
      h('div', { class: 'rows' },
        item(true, t('done.s1')),
        item(!!s.saved, s.saved ? t('done.saved') : t('done.notSaved')),
        item(false, t('done.s3'), (S.settings.lookup || 'public') === 'none' ? t('done.blocksOff') : t('done.blocks'))),
      buttons(h('button', { class: 'primary wide', onclick: () => { go(null); refresh(); } }, t('done.back'))),
    ];
  },

  verify() {
    const box = h('textarea', { class: 'mono', spellcheck: 'false', placeholder: t('verify.placeholder') });
    const out = h('div', { 'aria-live': 'polite' });
    return [
      stepper('', 0, 0)   /* the page title below names it; once is enough */,
      title(t('verify.title'), t('verify.body')),
      box,
      buttons(h('button', { class: 'primary wide', onclick: act(async () => {
        out.replaceChildren(h('p', { class: 'sub' }, t('verify.checking')));
        const v = await verify(box.value);
        if (v.kind === 'receipt') {
          const good = v.view.ok && v.view.anchor === 'confirmed';
          out.replaceChildren(h('div', { class: 'card' },
            h('h2', { class: good ? 'ok' : v.view.ok ? 'warn' : 'bad' }, good ? t('verify.protected') : v.view.ok ? t('verify.notYet') : t('verify.bad')),
            h('p', {}, btc(v.claim.value_sats) + ' · ' + middle(v.claim.txid, 10) + ':' + v.claim.vout),
            v.view.anchor_height ? h('p', {}, t('verify.inBlock', { h: v.view.anchor_height })) : null,
            v.view.reason || v.view.anchor_reason ? h('p', { class: 'faint' }, v.view.reason || v.view.anchor_reason)
              : v.view.ok && v.view.anchor === 'none' ? h('p', { class: 'faint' }, t('verify.noStamp')) : null,
            v.view.key_id ? h('p', { class: 'mono faint' }, t('verify.key', { id: v.view.key_id })) : null));
        } else {
          const verdict = v.check.report?.verdict;
          const good = verdict === 'standing';
          out.replaceChildren(h('div', { class: 'card' },
            h('h2', { class: good ? 'ok' : 'warn' }, good ? t('verify.stands') : verdict === 'partial' ? t('verify.partial') : t('verify.fails')),
            h('p', {}, t('verify.payment', { txid: middle(v.txid, 10), vout: v.vout }) + (v.toMe ? t('verify.toMe') : '')),
            v.check.text ? h('p', { class: 'faint' }, v.check.text) : null));
        }
      }) }, icon('search'), t('btn.check'))),
      out,
    ];
  },

  settings() {
    const id = S.settings.identity;
    const server = h('input', { class: 'mono', placeholder: NETWORKS[S.settings.network].server, value: S.settings.servers[S.settings.network] || '' });
    const qday = h('input', { class: 'mono', placeholder: t('settings.qdayPh'), value: S.settings.qday ?? '' });
    const select = h('select', {}, Object.entries(NETWORKS).map(([k, n]) => h('option', { value: k, selected: k === S.settings.network }, n.title)));
    const mode = S.settings.lookup || 'public';
    const radios = ['none', 'own', 'public'].map(m => h('input', { type: 'radio', name: 'lookup', value: m, checked: m === mode }));
    // the choice takes effect at once ("Only my own server" waits for Save, which needs the server's address)
    radios.forEach(r => r.addEventListener('change', () => {
      if (!r.checked) return;
      // "Only my own server" needs the server's address first: say so, rather than seem to have taken the choice
      if (r.value === 'own' && !(S.settings.servers[S.settings.network] || '').trim()) { flash(t('lookup.ownFirst')); return; }
      act(async () => {
        S.settings.lookup = r.value; S.epoch++; S.coins = seen(S.coins);
        await saveSettings();
        await confirmThen('lookup.applied', {}, { lookup: r.value });   // "Saved" only once the stored choice is this one
      })();
    }));
    const choice = (m, i) => h('label', { class: 'choice' }, radios[i], h('span', {}, t('lookup.' + m), h('small', {}, t('lookup.' + m + 'Sub'))));
    return [
      stepper(t('settings.title'), 0, 0),
      h('div', { class: 'card' },
        h('label', { style: 'margin-top:0' }, t('settings.code')),
        h('div', { class: 'row' }, h('div', { class: 'mono grow' }, id.key_id), copyButton(id.key_id)),
        buttons(
          h('button', { class: 'plain', onclick: () => go({ name: 'reviewWords', words: Engine.call('seedWords', { seedHex: S.seedHex }) }) }, t('settings.showWords')),
          h('button', { class: 'plain', onclick: lock }, icon('lock'), t('settings.lock')))),
      h('h2', {}, t('receipts.heading')),
      h('div', { class: 'buttons', style: 'margin-top:0' },
        h('button', { class: 'plain', onclick: act(() => saveThen((n, f) => { go({ name: 'settings' }); return confirmThen(n === 1 ? 'receipts.saved1' : 'receipts.savedN', { n }, f); })) }, icon('download'), t('receipts.save')),
        h('button', { class: 'plain', onclick: act(async () => {
          const text = await pickFile(); if (text == null) return;
          const r = await importReceipts(text); await confirmThen('receipts.imported3', r, r, r.rejected ? 'err' : undefined); refresh();
        }) }, icon('upload'), t('receipts.open'))),
      h('h2', {}, t('lookup.heading')),
      h('div', { class: 'rows' }, ['none', 'own', 'public'].map(choice)),
      h('h2', {}, t('settings.network')), select,
      h('label', {}, t('settings.server')), server,
      h('label', {}, t('settings.qday')), qday,
      buttons(h('button', { class: 'primary wide', onclick: act(async () => {
        // take a box only if the person changed it here; an untouched box may still show a value another window has since replaced
        const edited = box => box.value !== box.defaultValue;
        const url = edited(server) ? server.value.trim() : (S.settings.servers[S.settings.network] || '');
        if (url && edited(server)) {   // ask the browser only about a server typed here; one saved before was asked about then
          if (!/^https:\/\/[^/\s]+/.test(url)) throw new Error(t('err.https'));
          const origin = new URL(url).origin + '/*';
          if (!(await chrome.permissions.request({ origins: [origin] }))) throw new Error(t('err.permission'));
        }
        const q = edited(qday) ? qday.value.trim() : String(S.settings.qday ?? '');
        if (q && !/^\d{1,8}$/.test(q)) throw new Error(t('err.qday'));
        const look = radios.find(r => r.checked && !r.defaultChecked)?.value || S.settings.lookup || 'public';
        if (look === 'own' && !url) throw new Error(t('err.lookupOwn'));
        const changed = url !== (S.settings.servers[S.settings.network] || '') || (q ? parseInt(q, 10) : null) !== (S.settings.qday ?? null) || look !== (S.settings.lookup || 'public');
        S.settings.servers[S.settings.network] = url;
        S.settings.qday = q ? parseInt(q, 10) : null;
        S.settings.lookup = look;
        if (select.value !== S.settings.network) {
          if (!S.coinsUnreadable) await saveCoins();
          await switchNetwork(select.value);
        } else if (changed) {
          // another server or Q-day setting: checks made under the old ones no longer count
          S.epoch++; S.coins = seen(S.coins);
        }
        await saveSettings();
        await confirmThen('settings.saved', {}, { lookup: look, qday: S.settings.qday ?? null, server: url, network: S.settings.network });
        refresh();
      }) }, t('btn.save'))),
      h('h2', {}, t('settings.leave')),
      h('p', {}, t('settings.leaveBody')),
      h('button', { class: 'plain wide', onclick: act(async () => {
        if (!confirm(t('settings.leaveConfirm'))) return;
        lock();                                                   // this window first
        // under both locks, so no list or settings save from another window lands in between
        await withListLock(() => navigator.locks.request('qproof-settings', () => chrome.storage.local.clear()));
        coinsChannel?.postMessage('leave');                       // and every other window locks too
        S.settings = { network: 'signet', servers: {}, qday: null, identity: null, lookup: 'public', saved: {}, lastTip: {} };
        settingsRead(S.settings);
        render();
      }) }, t('settings.leaveBtn')),
    ];
  },

  reviewWords() {
    return [
      stepper(t('review.title'), 0, 0, () => go({ name: 'settings' })),
      h('p', { class: 'sub' }, t('backup.private')),
      wordsGrid(screen.words),
      buttons(h('button', { class: 'primary wide', onclick: () => go({ name: 'settings' }) }, t('btn.done'))),
    ];
  },
};

// ------------------------------------------------------------------ start

// Hidden for 10 minutes: the key is dropped from memory and any screen showing or taking words is closed.
// This covers making a key and typing words too (no key in memory yet), and a page the phone froze:
// on return the time away is measured, since a frozen page's timer may never have run.
let hiddenTimer = null, hiddenAt = 0;
const AWAY_MS = 10 * 60 * 1000;
function onHide() { clearTimeout(hiddenTimer); hiddenAt = Date.now(); hiddenTimer = setTimeout(lock, AWAY_MS); }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return onHide();
  clearTimeout(hiddenTimer);
  if (hiddenAt && Date.now() - hiddenAt >= AWAY_MS) lock();
});
if (document.hidden) onHide();   // opened in the background: the clock starts now
// a page restored from the browser's back/forward cache comes back locked
addEventListener('pageshow', e => { if (e.persisted) lock(); });
// the app refuses to run inside another site's frame, where that site could lay its own boxes over the word entry
if (window.top !== window.self) { document.documentElement.replaceChildren(); throw new Error('framed'); }

(async () => {
  document.documentElement.lang = QPROOF_LANG;
  document.documentElement.dir = t('dir');
  try {
    if (QProofEngine.version !== 'engine-3') throw new Error(t('err.engineVersion'));
    S.settings = Object.assign(S.settings, await store.get('settings', {}));
    settingsRead(S.settings);
    render();
  } catch (e) {
    const loadErrors = (globalThis.__qproofLoadErrors || []).join(' · ');
    view().replaceChildren(h('div', { class: 'msg err' }, t('err.engineStart', { msg: loadErrors || e.message })));
  }
})();
