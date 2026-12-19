# Install Q-Proof

The Q-Proof app runs as a web app in any modern browser, iPhones included, as a Chrome extension, and on Android and iPhone. It starts on signet, Bitcoin's test network; switch networks in **Key → Network**.

Android is the easiest route: copy one file to the phone and open it. iPhone needs a Mac, or a Mac or Windows PC
with a sideloading tool, because each iPhone app must be signed with an Apple ID.

The build files are in the [`builds/`](../builds) folder.

| App | Android | iPhone | What it is |
| --- | --- | --- | --- |
| **Q-Proof app** | `companion-android/`, `builds/Q-Proof-Companion-android.apk` | `companion-ios/`, `builds/Q-Proof-Companion-iOS-unsigned.ipa` | Commits coins from the wallet you already use. Android 8 and later; iOS 18 and later. |
| **Example test wallet** | `app/`, `builds/Q-Proof-android-mainnet.apk` | `app/`, `builds/Q-Proof-iOS-unsigned.ipa` | A modified BlueWallet showing the user experience; sending runs on test networks. |

Check any build file against `builds/SHA256SUMS.txt`: `shasum -a 256 -c SHA256SUMS.txt`.

To commit a coin you need a wallet that holds the coin and has **Sign Message**. The coin's address must start
with 1, 3 or bc1q (on test networks m, n, 2 or tb1q). Wallets with Sign Message include:

| Where | Wallet | Where to find it |
| --- | --- | --- |
| Phone | BlueWallet (iPhone, Android) | Wallet → ⋯ → **Sign/Verify Message** |
| Phone | Blockstream App | the wallet's advanced options → **Sign message** |
| Computer | Sparrow | **Tools → Sign/Verify Message** |
| Computer | Electrum | **Tools → Sign/verify message** |
| Computer | Bitcoin Core | **File → Sign message** (addresses starting 1 only) |
| Hardware | Trezor | Trezor Suite → account → ⋯ → **Sign & Verify** |
| Hardware | Ledger, Coldcard | through Sparrow or Electrum |

If your wallet asks which signature format to use, choose Standard (BIP-137) or Electrum, not BIP-322.
The Q-Proof app checks the signature as soon as you paste it and tells you right away if it can't use it. To try
it without real bitcoin, use the example test wallet on signet with test coins from a signet faucet.

## Any browser: the web app
Open **https://timechainimmortality.github.io/q-proof/**. A small loader checks every app file against this release's fingerprints before the app starts; the line at the bottom of the screen shows the release and where the files came from. On iPhone, add it to your Home Screen (Share → **Add to Home Screen**) so Safari keeps your coin list. You type your 24 key words each time; the web app never saves them.

## Chrome: the extension
1. Download `builds/QProof_chrome.zip` and check it against `builds/SHA256SUMS.txt`.
2. Unzip it to a folder you'll keep.
3. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose that folder.

## Android

1. Download `QProof_android.apk` from the latest release, copy it to the phone and open it. Allow installs from that source when asked.
2. To check it's the real app: the file's SHA-256 is `200cfd0e6ddedca685fad8d1ba1f78aefcfee721c193a8fe013cf8f424a7b00b`, and it's signed with the Q-Proof certificate whose SHA-256 is `b4a99f8def724bb9a41a93ee55003c1b2ddcaba3add9d247f89268a6035f3c96`.

This app is the web app packaged for Android, with the same files the loader checks. It installs as a new app, next to any earlier Q-Proof app.

## iPhone

Each person signs the iPhone app for their own phone with their own Apple ID. A free Apple ID works.

### Before you start: your 24 key words

The Q-Proof app's key lives in the iPhone Keychain, which belongs to the Apple ID (team) that signed the app.

- **Write down your 24 key words** when the app shows them, and keep them safe.
- Before deleting the app or moving to another phone, make a backup: **Key → Backup → Make backup**, then
  **Save backup file**. It holds the receipts for the network shown, so make one on each network you use.
- Renewing the app with the same Apple ID and bundle ID keeps everything.
- Installed under a **different** Apple ID or bundle ID, the app can't see the stored key and opens as if new.
  Choose **Restore from key words**, never Create, then open your backup to bring back your receipts. To keep
  using the stored key itself, reinstall with the original Apple ID and bundle ID.

### A. Build it in Xcode (a Mac)

You need a Mac with Xcode 26 or newer (Xcode 16 also works, with a simpler look). You'll type a few commands in
Terminal (Applications → Utilities → Terminal); copy them from here.

```sh
git clone https://github.com/timechainimmortality/q-proof
cd q-proof/companion-ios
cp Local.xcconfig.example Local.xcconfig
```

Open `Local.xcconfig` in TextEdit (`open -e Local.xcconfig`) and put in two lines of your own:

```
DEVELOPMENT_TEAM = ABCDE12345            // your Team ID: see below
QPROOF_BUNDLE_ID = com.yourname.qproof   // any ID of your own; Apple lets only one team use each
```

Your Team ID is in **Xcode → Settings → Accounts**: add your Apple ID there (a free one gives you a Personal
Team), select it, and read the **Team ID** column. The ten characters in brackets after your name on an "Apple Development" certificate are the
certificate's own ID, a different value; using it gives a signing error.

Then:

```sh
open QProof.xcodeproj
```

1. Connect the iPhone by cable and tap **Trust** on the phone.
2. On the iPhone, turn on **Settings → Privacy & Security → Developer Mode** and restart when asked.
3. In Xcode, pick your iPhone as the run destination and press **Run**.
4. The first time, on the iPhone: **Settings → General → VPN & Device Management** → your Apple ID → **Trust**.

With a free Apple ID the app runs for 7 days; press Run again to renew it. A free Apple ID can have at most 3
self-installed apps on a phone at once, so remove one first if the install is refused. With the paid Apple Developer Program
it runs for a year and you can invite testers through TestFlight.

The engine (`QProof/Resources/qproof-engine.js`) is committed, so Node.js is needed only if you change `core/`
(see `companion-ios/README.md`).

### B. Install a build file (no Xcode)

1. On a Mac or Windows PC, install **[Sideloadly](https://sideloadly.io)**, or **[AltStore](https://altstore.io)**,
   which renews the app over Wi-Fi.
2. Connect the iPhone by cable and tap **Trust**.
3. Drag the `.ipa` into Sideloadly, enter your Apple ID and press **Start**. With two-factor sign-in it asks for
   the code.
4. On the iPhone: **Settings → General → VPN & Device Management** → your Apple ID → **Trust**, and turn on
   **Settings → Privacy & Security → Developer Mode**.
5. Renew within 7 days by running Sideloadly again with the **same Apple ID**, or let AltStore renew it.

The example test wallet's `.ipa` contains only the main app; its widgets, stickers and previews are left out,
because each would use one of a free Apple ID's few app IDs.

## The example test wallet on iPhone, from source

You need Xcode, Node.js 22 or newer and CocoaPods (`brew install cocoapods`).

```sh
cd q-proof/app
npm ci
cd ios && pod install && cd ..
open ios/BlueWallet.xcworkspace
```

In Xcode, select the **QProofDemo** scheme and target, choose your team under **Signing & Capabilities**, set a
bundle ID of your own that differs from the Q-Proof app's (for example `com.yourname.qproofwallet`), and press
**Run** with the iPhone connected. Back up that wallet's own recovery phrase too: the Q-Proof app's 24 key words
are not a Bitcoin wallet backup.
