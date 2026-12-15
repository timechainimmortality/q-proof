# Q-Proof for Android (standalone companion)

The Android twin of `companion-ios/`: a companion to the wallet people already use. It holds no Bitcoin keys. It
asks the user's own wallet to sign one short line, keeps the resulting receipt on the phone, gets it timestamped
in Bitcoin, and signs custody proofs when the coin is spent. Works with single-key addresses starting `1`, `3` or
`bc1q` on the main network, and `m`, `n`, `2` or `tb1q` on signet and testnet4. Starts on **signet**; switch in
Key → Network.

Kotlin and Jetpack Compose, minSdk 26. The Q-Proof logic is not rewritten: the app runs the same
`qproof-engine.js` as the iPhone app (the companion and core bundled by `companion-ios/engine/build.mjs`, which
also copies it to `app/src/main/assets/`), inside Android's isolated JavaScript sandbox (`androidx.javascriptengine`,
the WebView's V8 in its own process). Phones need a current Android System WebView.

## Build

```sh
cd companion-android
./gradlew assembleRelease        # app/build/outputs/apk/release/app-release.apk (signed with the debug key, for testers)
./gradlew assembleDebug          # debug build, with demo mode
```

Needs JDK 17 and the Android SDK (platform 36). Point `local.properties` at the SDK (`sdk.dir=...`) or set `ANDROID_HOME`.

Demo mode (debug builds only), for screenshots:

```sh
adb shell am start -n app.qproof.companion/.MainActivity --ez demo true --es screen coins
```

Screens: welcome, words, coins, detail, stamping, sign, add, verify, key.


## Keeping things safe on the phone

- **Receipts.** Each network's coin file is sealed in the engine's own format, AES-256-GCM-SIV with a key commitment (`CoinCipher.java`, checked byte for byte against the engine by `tools/coin-cipher/check.sh`). The 32-byte key is kept wrapped by a key in the Android Keystore. A file opens only under the one key that sealed it, and stays safe even if a nonce ever repeats.
- **Where the key is kept** (Key tab). On this phone, sealed by the Keystore, as before; or only in the 24 key words, which the user types to sign, back up or pass coins on. Words entered are held in memory until the app goes to the background.
- **Q-Day** (Key tab). An optional main-network block height. Commitments timestamped after it don't count, and on the main network neither do coins funded after it. Unset, checks run as of the newest block.
- **Lock and StrongBox** (Key tab). Optional: the fingerprint, face or screen lock each time the app opens; and the Keystore keys made in the phone's StrongBox security chip, on phones that have one.

## How it fits together

| Part | Where | What it does |
| --- | --- | --- |
| Engine bridge | `Engine.kt` | One JavaScript isolate; typed calls into the companion and core |
| Models | `Models.kt` | Networks, coins (receipts kept as the exact JSON the core made), check results |
| Services | `Services.kt` | Seed in the Android Keystore, Esplora reads per network, OpenTimestamps calendars, local store |
| Brain | `AppModel.kt` | Every action the screens take: add, commit, stamp, check, pass on, verify, backup |
| Screens | `ui/` | Onboarding, Coins, Add coin, Coin detail, Sign, Pass on, Verify, Key |

The behaviour matches the iPhone app: a coin says Protected only after the core checks its timestamp against the
chain (on signet and testnet4, with block roots from the chain server; on the main network the app stops at
"In a block" until validated headers are wired in). Backups use the companion's `QPROOF-BACKUP-1` format, so a
backup made on one phone opens on the other with the same 24 key words.

## Limits

- No camera scanning of QR parts yet (paste them into Verify), no notifications or background refresh.
- Receiving protection: a custody proof that names your key is checked and shown, not yet added to your coins.
