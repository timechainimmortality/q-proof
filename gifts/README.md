# Q-Proof gifts

People have been asking how to send me bitcoin gifts, including whashywash and mamadumemems7y on X. Thank you for asking. So I made my gift page on chaum.com, and here's its source, so anyone else can use it too to take bitcoin gifts that accept Q-Proof.

A gift page for chaum.com's contact page. It takes bitcoin through your own BTCPay Server and accepts Q-Proof. It works like this:

- Anyone can give any amount in bitcoin, with no account needed.
- Donors may leave an email so the recipient can thank them.
- When a gift comes from a Q-Proof wallet, the donor pastes the custody proof that wallet shares. The page checks the proof with the Q-Proof core, the same verifier the apps and the explorer use.
- The recipient gets an email for every gift that arrives with Q-Proof standing, and one for any gift whose proof does not check.

Every verdict comes from the Q-Proof core (`../core`), checked against Bitcoin block headers validated from the pinned checkpoint. Neither BTCPay nor Esplora decides any verdict.

## How it fits together

```
donor ──> chaum.com/contact ──> this service ──> BTCPay Server (your store, watch-only xpub)
                                      │
                                      ├── Esplora: public block headers and transactions only
                                      └── SMTP: one notice per settled Q-Proof gift
```

1. The donor clicks **Give in bitcoin**. The service makes a BTCPay invoice with no amount set, so any amount counts as the gift. Then it shows the address, a QR code, and a wallet link. When `QPG_RECIPIENT_KEY_ID` is set, the wallet link carries `qproof=<the recipient's shadow key id>`, which the Q-Proof wallet uses to pass standing on to the recipient.
2. BTCPay reports the payment to `/btcpay/webhook`, and the service records the transaction.
3. A donor who sent from a Q-Proof wallet pastes the custody proof on the same page. The service checks it against the gift's own transaction and only the outputs that pay this store (core INV 15, INV 23). It rechecks every 10 minutes until the transaction is 6 blocks deep.
4. The settled result goes to BTCPay as invoice metadata (`qproof: standing` or `qproof: flagged`) and to the recipient by email.

Gifts that come without a proof are normal gifts. Q-Proof proofs travel from payer to payee, so a receiver judges only the proofs it is given.

## Privacy

- A custody proof contains the donor's Bitcoin public keys. It is stored only in this service's data file (mode 0600). It is never emailed, logged, or sent to BTCPay.
- Esplora sees only transaction ids and block heights.
- BTCPay holds only a watch-only xpub. The keys stay in the recipient's own wallet.

## Security

Audited twice on 14 Dec 2026 before deployment: once by its author, then independently, with every finding corrected. These protections are in place, and each has a test:

- **Webhook:** requests must carry BTCPay's HMAC signature (`BTCPay-Sig`), checked in constant time. Unsigned or wrongly signed requests get 401.
- **Verdicts:** every one comes from the Q-Proof core and fails closed. Headers are validated from the pinned checkpoint. A proof counts only for the gift's own transaction and only for outputs that pay this store (core INV 15, INV 23). With `QPG_RECIPIENT_KEY_ID` set, it also counts only Q-Proof value granted to the recipient's shadow key, the value the recipient can pass on. When this server's own data sources fail, the gift keeps waiting and is never flagged.
- **Cost of an attack:** a proof is read only once the gift's payment has shown up, and the expensive verification runs only when the proof names that payment's transaction. Each gift takes at most 5 proofs, two minutes apart, checked inside the gift's lock so simultaneous posts can't pass the cap; each client may post 30 proofs an hour. Once a gift's verdict is in, its proof text is dropped from the record. The recipient gets at most one "flagged" notice per paid gift, so their mail can't be flooded.
- **Pages:** all text is escaped, and pages carry a strict Content-Security-Policy (`default-src 'none'`, `frame-ancestors 'self'` plus `QPG_FRAME_ANCESTORS`) and `nosniff`. The wallet link is built here as `bitcoin:<address>?qproof=<key>` and nothing else; BTCPay's own payment link is not used, so no `lightning=` or `pj=` can reach a donor's wallet.
- **Abuse limits:** new gifts are limited to 20 per client per hour (an IPv6 client counts by its /64) and 1,000 per day in all; the recipient is emailed if the daily limit is reached, since that may mean someone is flooding the page. Oversized requests get a 413 page. An unpaid gift is dropped after 7 days, once BTCPay confirms no payment came. Each gift's address lookup is cached for a minute.
- **Races:** each gift is checked one step at a time, so simultaneous events send one notice. A proof that already has standing cannot be replaced. A notice is recorded before it is sent, so a restart can't send it twice. The data file is flushed to disk before it replaces the old one.
- **Notices:** donor text appears on one line, in quotes, marked unverified, with control, bidi and zero-width characters removed, so it can't pose as part of the notice or reorder it. SMTP requires TLS. On mainnet the service will not start without SMTP; a notice that cannot be sent stays pending and is retried. A gift this server cannot check for longer than the give-up time (its own Esplora or network setting failing) is reported to the recipient once.
- **Privacy:** proofs and donor emails stay in the data file (mode 0600). Keep that file on an encrypted disk and in encrypted backups. They are never logged, mailed in full, or sent to BTCPay. BTCPay gets only the gift's verdict.
- **Dependencies:** pinned to exact versions, with no known vulnerabilities (`npm audit`, 14 Dec 2026).

Behind the proxy, set `QPG_TRUST_PROXY=true` (it is off unless set). The proxy must **replace** any `X-Forwarded-For` the client sent, never append to it, and must allow uploads a little over the service's proof limit. In nginx:

```
proxy_set_header X-Forwarded-For $remote_addr;
client_max_body_size 2m;
```

In Caddy, `reverse_proxy` does this by default. The service listens on 127.0.0.1 only.

## Setup

1. **BTCPay Server.** Create a store and connect an on-chain wallet using the gift wallet's watch-only xpub. Have the recipient paste it in, or enter it once and keep no copy; the same goes for the API key and webhook secret. Use a separate wallet or account just for gifts. Never take the seed. Lightning can be added later. Every gift that is started, paid or not, uses up a fresh address, so in the wallet the recipient spends from (Sparrow, for example), set the gap limit to 20,000 to match the watcher's scan, so it sees every gift. The hourly watcher alone uses 24 addresses a day.
2. **API key.** Under Account, API Keys, create a key scoped to that one store with `btcpay.store.cancreateinvoice`, `btcpay.store.canviewinvoices` and `btcpay.store.canmodifyinvoices`, and nothing else.
3. **Webhook.** In the store's settings, add a webhook pointing to `https://<public url>/btcpay/webhook` for the events InvoiceReceivedPayment, InvoicePaymentSettled and InvoiceSettled. Copy its secret.
4. **This service.** Needs Node 22. From a checkout of the q-proof repository:
   ```
   cd core && npm ci && cd ../gifts && npm ci
   npm test          # 42 tests, a few seconds
   ```
   Run `npm start` under systemd with these settings:

   | Setting | Value |
   |---|---|
   | `QPG_PUBLIC_URL` | `https://gifts.chaum.com` (where the proxy serves it, no trailing slash). It must be exactly the origin the watcher's `GIFT_URL` names, or the watcher reports a redirect to another site. |
   | `QPG_BTCPAY_URL` | your BTCPay base URL |
   | `QPG_BTCPAY_API_KEY` | the key from step 2 |
   | `QPG_BTCPAY_STORE_ID` | the store id |
   | `QPG_BTCPAY_WEBHOOK_SECRET` | the secret from step 3 |
   | `QPG_NOTIFY_TO` | the recipient's address for the notices |
   | `QPG_SMTP_HOST`, `QPG_SMTP_PORT`, `QPG_SMTP_USER`, `QPG_SMTP_PASS`, `QPG_MAIL_FROM` | outgoing mail; required on mainnet |
   | `QPG_RECIPIENT_KEY_LIST` | optional: the file of the recipient's gift key ids (see "One Q-Proof key per gift"). Each new gift is offered the next one. |
   | `QPG_RECIPIENT_KEY_ID` | optional, without a list: one shadow key id (`key_` + 96 hex) offered to every gift |
   | `QPG_NETWORK` | `mainnet` (default), or `signet` / `testnet4` for a trial (timestamps are then checked against mainnet headers from `QPG_MAINNET_ESPLORA_URL`) |
   | `QPG_QDAY` | optional: a declared Q-Day block height to judge standing at; unset means standing as of now |
   | `QPG_ESPLORA_URL` | optional; defaults to blockstream.info for mainnet |
   | `QPG_DATA_FILE` | required, an absolute path, e.g. `/var/lib/qproof-gifts/gifts.json`; back it up, encrypted, together with the `gifts.json.next-key` file beside it |
   | `QPG_FRAME_ANCESTORS` | sites allowed to frame the page; default `https://chaum.com` |

   The service listens on 127.0.0.1:8190 (4190 is on the port list browsers and Node refuse). Put it behind your reverse proxy (nginx or Caddy) with TLS, so that `QPG_PUBLIC_URL` maps onto it.
5. **chaum.com contact page.** Under the email and message form, add a short "Support my work" section that links to `QPG_PUBLIC_URL` or frames it (`<iframe src="https://gifts.chaum.com" style="width:100%;height:520px;border:0">`). The service's own page carries the Q-Proof logo and the "Q-Proof accepted" badge.
6. **Trial first.** Run on signet with a signet BTCPay store. Make one gift with and one without a custody proof, and check that one notice arrives. Then switch to mainnet **with a fresh data file**: a signet data file would make the service look for signet transactions on mainnet and, after 72 hours, mail a flagged notice for each.

## Outside address check (the watcher)

Anyone who broke into the gift server could show donors their own address. `watcher/check-address.mjs` catches that. Run it hourly from somewhere other than the gift server, in an account the recipient owns, so a break-in on the gift server can't silence it. A private GitHub repository the recipient owns, running it on a schedule with GitHub Actions, works well: it is free, installs the script's npm packages, and runs well outside the gift server (keep it private: GitHub turns off schedules in public repositories after 60 days without activity). Add a heartbeat (for example a free healthchecks.io check, 1-hour period) so a watcher that stops running raises an alarm too. Hosted check runtimes with a fixed package list cannot load this script.

Each run:
1. starts a gift the way a donor would, with a donor-like note;
2. reads the address, the wallet link and the QR code the page shows;
3. checks that the address comes from the recipient's watch-only key; that the page has exactly one wallet link, `bitcoin:<that address>` with only a `qproof=` parameter; that the QR code encodes exactly that link (drawn again and compared byte for byte); and that the link offers one of the recipient's Q-Proof keys (`GIFT_KEY_LIST`, or the single `GIFT_KEY_ID`).

If any of these fails, it prints `ALERT …` and exits with code 2. The monitoring service then alerts the recipient.

```
GIFT_URL=https://gifts.chaum.com GIFT_XPUB=zpub… GIFT_KEY_LIST=gift-keys.txt node watcher/check-address.mjs
```

Each run leaves one unpaid invoice, which the service drops after 7 days, and uses up one address (see the gap limit in Setup step 1). The watch-only key reveals the gift wallet's balance to whoever holds it, so keep it in the monitoring account's secrets.

## One Q-Proof key per gift

Each gift can be offered its own Q-Proof shadow key, so no two gifts share one. Shadow keys are hash-based, so new public keys can't be worked out from a public key the way a Bitcoin xpub works. Instead the recipient makes a list on their own computer and hands over only public ids:

```
cd core && npm ci && cd ../gifts && npm ci
npm run keys -- new --count 20000        # shows a new gift seed (24 words) and writes gift-keys.txt
```

- **The 24 words** stay with the recipient, on paper. They can't move any bitcoin; they are what lets the recipient use the gifts' Q-Proof standing later. Lose them and the gifts keep their bitcoin but lose their standing.
- **gift-keys.txt** holds only public key ids, one per gift, in order. It goes to the gift server as `QPG_RECIPIENT_KEY_LIST` and to the watcher as `GIFT_KEY_LIST`.
- The service gives each gift the next unused key when the gift's page is first shown (so gifts started and never looked at use none), and remembers its place across restarts, also in a counter file beside the data file, so restoring an older data file can't offer a key twice. The same words always give the same list, and a longer list (`npm run keys -- list --count 50000`) starts with the shorter one, so it can be swapped in when the list runs low. The recipient is emailed at 1,000 and 100 keys left. If the list runs out, new gifts are offered the single `QPG_RECIPIENT_KEY_ID` if set, else no key; with a list loaded, a proof can only reach standing when its Q-Proof value goes to a key of the recipient's.
- To spend a gift with its standing: `npm run keys -- find key_…` gives its key number (the gift's key id is in its record), and `npm run keys -- words <number>` gives that key as 24 words, the form the Q-Proof app takes a shadow key in.

Key number i is HKDF-SHA256(gift seed, salt "QPROOF/GIFT-KEYS/v1", i as 4 bytes) → 32-byte shadow-key seed → the Q-Proof core's `shadowIdentity`, exactly as the app makes its key.

## On first start

The service checks block headers from the explorer's pinned checkpoint, which takes about 170 requests to Esplora. After that it only fetches new blocks.
