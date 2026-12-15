# Q-Proof for iOS (standalone)

A companion to the wallet people already use. It holds no Bitcoin keys: it asks the user's own wallet to sign
one short line, keeps the resulting receipt on the phone, gets it timestamped in Bitcoin, and signs custody
proofs when the coin is spent. Works with any wallet that can sign a message with a single-key address: starting
`1`, `3` or `bc1q` on the main network, and `m`, `n`, `2` or `tb1q` on signet and testnet4. Each address type is a
small module of its own in the core (`core/src/address-types.ts`).

Aligned with the `network-choice` branch: the app starts on **signet** (switch in Key → Network; each network keeps its own coins and chain server), and the engine is a thin adapter over `companion/src/companion.ts`, so the line to sign, receipts, custody links, verdicts, QR parts and the backup format are the companion's own.

Runs on iOS 18 and later. Built with Xcode 26, it uses liquid glass on iOS 26 and frosted-glass stand-ins on iOS 18 (`QProof/Design/Compat.swift`); built with Xcode 16, it uses the stand-ins throughout. Built and run in the iOS 18.6 simulator with Xcode 16.4 (10 Dec 2026). Debug builds have a demo mode: launch with `-demo YES -screen coins` (or welcome, words, detail, stamping, sign, add, verify, key).

## Build

```sh
cd core && npm ci && cd ../companion-ios/engine && npm ci && npm run build   # only if core/ changed; the bundle is committed
cd .. && cp Local.xcconfig.example Local.xcconfig   # put in your team ID and a bundle ID of your own
open QProof.xcodeproj
```

The Xcode project is committed, generated from `project.yml`; after changing `project.yml`, run `xcodegen` again.

Then run on a simulator or a phone. Installing on your own iPhone, step by step: `docs/INSTALL.md`.


## Keeping things safe on the phone

- **Receipts.** Each network's coin file is sealed by the engine with AES-256-GCM-SIV and a key commitment, under a 32-byte key kept in the Keychain (this device only, never in backups). The cipher is the engine's, so both phones seal with the same code and neither leans on the platform's own encryption. A file opens only under the one key that sealed it, and stays safe even if a nonce ever repeats.
- **Where the key is kept** (Key tab). On this phone, in the Keychain, as before; or only in the 24 key words, which the user types to sign, back up or pass coins on. Words entered are held in memory until the app goes to the background.
- **Q-Day** (Key tab). An optional main-network block height. Commitments timestamped after it don't count, and on the main network neither do coins funded after it. Unset, checks run as of the newest block.
- **Lock** (Key tab). Optional: Face ID, Touch ID or the passcode each time the app opens.

## How it fits together

| Part | Where | What it does |
| --- | --- | --- |
| Engine | `engine/src/engine.ts` → `QProof/Resources/qproof-engine.js` | The companion (`companion/src/companion.ts`) and the core it uses, bundled for JavaScriptCore: key words, the line to sign, receipts, checks, custody links, QR parts, backup. Same code as the server and explorer. |
| Engine tests | `engine/test/engine.test.ts` | Loads the built bundle in a bare JS context and walks the whole path. Run from `core/`: `node --import tsx --test ../companion-ios/engine/test/engine.test.ts` |
| Swift bridge | `QProof/Engine/` | `Engine` actor (one JSContext), typed calls, models |
| Services | `QProof/Services/` | Keychain (the one secret: the 32-byte Q-Proof key seed), Esplora reads per network (transactions, Merkle proofs, block roots for checks), OpenTimestamps calendars, local store per network |
| Screens | `QProof/Features/` | Onboarding, Coins, Add coin, Sign flow, Coin detail, Pass on, Verify, Key |
| Look | `QProof/Design/` | Black background with green backglow, liquid glass cards and buttons, soft scroll edges |

## Limits

- Main network: timestamps are checked against block headers the app validates from a pinned checkpoint, agreed by
  two chain servers. On signet and testnet4 the block roots from the chain server are taken as given.
- Receiving protection: a custody proof that names your key is checked and shown, but not yet added to your coins.
- No camera scanning of QR parts yet (paste them into Verify), no notifications or background refresh.
- Wallet instructions in the sign step are untested on real wallets except BlueWallet's signer.
