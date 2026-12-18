# Q-Proof for Chrome

The Q-Proof companion as a Chrome extension. It runs the same engine as the iPhone and Android apps, built from the same source (`companion-ios/engine/src`), so a receipt made here is the same receipt a phone makes.

This first version covers:

- **Key**: make a new key (24 key words, three asked back) or enter existing key words.
- **Commit a coin**: look up a transaction or address, sign the 139-character line in your own wallet (Sign message), paste the signature back. The receipt's fingerprint goes to the public OpenTimestamps calendars.
- **Check**: your coins are checked on each refresh (Protected once the timestamp is confirmed on Bitcoin), and you can paste a receipt or custody proof someone sent you to check it.

Passing a committed coin on (custody proofs for a payment) is in the phone apps.

## Your key stays in your words

The extension never saves the key. You type the 24 key words each time you open Q-Proof; the key is held in the tab's memory and dropped when the tab closes or stays hidden for 10 minutes. The browser keeps only:

- the key's public code,
- block headers (public),
- your coin list, sealed under a key made from your key words, so it can't be opened without them.

Signet is the default network. Switch networks in Key.

## Install

1. Download this folder (`companion-chrome`).
2. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder.
4. Click the Q-Proof icon in the toolbar.

## Walled-off libraries (LavaMoat)

The engine uses outside libraries for Bitcoin and cryptography. In the extension, each one runs inside LavaMoat, the open-source tool MetaMask built for its own extension: every package gets its own sealed compartment and only the globals and packages its policy allows (`engine/lavamoat/webpack/policy.json`). A library that turned malicious in an update could not reach the network, the browser's storage or the rest of the extension unless the policy lets it.

The post-quantum signature code makes hundreds of thousands of hash calls per key, so the cryptography libraries it uses are built into one package (`engine/crypto-block`) and share one compartment; the rest of the engine stays walled off from it.

## Check the build yourself

`./build.sh` rebuilds the engine from source, checks it matches `qproof-engine.js` here byte for byte, and builds `dist/QProof_chrome.zip` with fixed file order and dates. It prints the zip's SHA-256: compare it with the one published with the release. Building twice gives the same fingerprint.

## Network

The extension talks only to the chain server (mempool.space by default, or your own Esplora server set in Key), blockstream.info as a second opinion on main-network headers, and the public OpenTimestamps calendars. The calendars see a 32-byte hash and nothing else.

## Updating the engine

After changing the engine source, run `engine/build-engine.sh` to rebuild `qproof-engine.js`. If a library update needs new access, `LAVAMOAT_GENERATE=1 engine/build-engine.sh` regenerates the policy; review every change to `policy.json` before committing it.
