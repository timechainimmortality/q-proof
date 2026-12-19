# q-proof

Q-Proof lets wallets check a second signature.

Q-Proof is a wallet overlay: it adds no token, no sidechain and no fork; it works with Bitcoin's miners and full nodes as they are, alongside the wallet you already use.

**Now you can run Q-Proof anywhere.** It runs as a web app in any modern browser, iPhones included. It can also be run as a Chrome extension, or installed on Android. [Install it](docs/INSTALL.md).

**Secure by design.**
- **Nothing secret left behind.** In the web app and the Chrome extension, your Q-Proof key never touches the browser's storage. You unlock it with your 24 words, and it lives only in the open page until you close it or leave it hidden for 10 minutes. Your coin list and receipts are kept sealed under a key made from your words, and you can export them as a sealed file that opens in any version of Q-Proof.
- **No host has to be trusted.** The web app opens from a small loader that holds the release's fingerprint for every file. It fetches the app from a mirror, checks every file, and starts only when all of them match; the browser then checks each file again as it runs. A script a host slips into the page is refused. Anyone can host a copy of the web app; the [mirror guide](companion-web/MIRRORS.md) shows how.
- **Libraries walled off, builds reproducible.** The engine's outside libraries for Bitcoin and cryptography each run in their own sealed LavaMoat compartment, the tool MetaMask built for its own extension, with only the access their policy allows, so a library that turned malicious in an update couldn't reach the network or your data. The web app and extension builds are deterministic: anyone can rebuild them from source and get the release's fingerprints, byte for byte.
- **Proofs across a wide scope, and code tested against them.** The proofs reach from the protocol and the core verifier to what the app shows on screen. 118 kernel-checked theorems in Lean: 72 for the core verifier's rules ([core/formal](core/formal/README.md)), 31 for what the app shows and how its settings stay right across windows ([companion-chrome/proofs](companion-chrome/proofs)), and 15 for the opt-in Taproot adjunct. TLA+ checks every reachable state of the app's models, within each model's stated bounds. The protocol's rule that a key recovered after Q-Day never gains standing, and the handoff to your wallet for approval, are proved in Tamarin, and the handoff is cross-checked in ProVerif. The standing rules hold in all 1,262,080 scenarios of a bounded exhaustive model and in 2,000 randomized attacks on the real code. The app's screens match the Lean model in all 896 cases, its settings in all 19,683 combinations, and an automated tester drives two real app windows through random steps, checking the models' rules after every one. Details: [docs/VERIFICATION.md](docs/VERIFICATION.md).

**See it.** ![The Q-Proof app's main screens](docs/screens/all_screens.png) Each screen is in [docs/screens](docs/screens).

**The video.** David Chaum gifts Q-Proof to the Bitcoin community in this video, giving the code under the MIT license and giving the Q-Proof Pledge. [Watch it](https://github.com/timechainimmortality/q-proof/releases/tag/handoff-video). The post, the reply and the words of the video are kept in [ANNOUNCEMENT.md](ANNOUNCEMENT.md).

A spend with the Bitcoin private key alone can still confirm. Q-Proof gives each committed coin a dated record, so under the convention of standing, a social convention that buyers and sellers choose to honor, wallets that check a coin's record can flag that spend, and buyers can turn down the coin. The commitment must be made before the coin's Bitcoin private key is exposed, and the earlier its timestamp, the stronger the record.

## Four parts

**1. The Q-Proof app: start here.** A small app holds your shadow private key, as the Q-Proof white paper calls it. Your own wallet signs one short line with its ordinary Sign Message. Your wallet signs messages in a format the app can check, and the app tells you right away if it can't.

This release works for single-key addresses starting 1, 3 or bc1q, and for the matching addresses on test networks; addresses starting 1 or bc1q alone held nearly two-thirds of all bitcoin in October 2026, by [Coinglass's count](docs/sources/coinglass-supply-by-script-type.md). Each address type is a small module of its own, and a module can be added for any other type of coin.

The Q-Proof app never gets your Bitcoin private keys and can be air-gapped from them, so the Q-Proof app cannot spend your bitcoin; spending requires the coin's Bitcoin private key, as always. Signing a commitment with the app reveals your coin's Bitcoin public key to the app. Keep that Bitcoin public key unpublished until you spend your bitcoin. The more fully the Q-Proof app has been audited, the more its proofs can be relied on.

Shadow signatures use SLH-DSA-SHA2-128f, from NIST's hash-based post-quantum signature standard (FIPS 205), whose security rests only on SHA-256. The Q-Proof app keeps your wallet's signature encrypted on your device. If your wallet makes deterministic signatures, future versions may let you keep only the signature's fingerprint. Wallets tested to sign deterministically, with their firmware or software versions, are listed in [docs/WALLETS.md](docs/WALLETS.md).

Used the split way, with your own wallet beside the Q-Proof app, Q-Proof commits coins on Bitcoin's main network today.

**2. Q-Proof integrated in a wallet: an example.** The example integrated wallet, a modified BlueWallet offered as is, shows what Q-Proof can look like built into a wallet. The video demonstrates an early build of that wallet, for illustration. Sending bitcoin in that wallet runs on test networks. Any wallet that handles real bitcoin should first pass an outside audit.

**3. Helper servers.** They timestamp commitments on the Timechain and list proof fingerprints, and they never see Bitcoin addresses, keys, coins or amounts. Anyone can run one. The app keeps its own copy of every receipt and checks it itself, so a helper server can fail to return a receipt but cannot forge one.

**4. The explorer.** A web page that checks any receipt or custody bundle in your browser, against Bitcoin's own block headers.

## Why a gift

Protecting Bitcoin matters to me. As the poster child for decentralization, Bitcoin shows the world the power and resilience of systems with no one in charge, a lesson now more crucial than ever. Sitting on Q-Proof would be unconscionable, so I am gifting it to the Bitcoin community now.

## The standing convention

The Q-Proof standing convention is a decentralized social convention that buyers and sellers choose to honor. A committed coin has standing when its proof traces back to a commitment whose Bitcoin timestamp was settled before its Bitcoin private key was exposed. Wallets that check a coin's record flag a spend without the matching shadow signature. A coin offered with no proof shows no standing, whether it was never committed or its proof was withheld; the buyer decides whether to take it. Buyers and the market decide each coin's value, and therefore its liquidity.

A coin can have more than one commitment with standing, for example when an owner who lost the app commits the coin again. Once a receiver settles on a Q-Day, every commitment with valid signatures whose timestamp settled before it is equally valid, and the existence of more than one does no harm. An owner who loses the app, or the phone it ran on, can move the coin to a fresh address of their own before Q-Day and commit it there; the earlier shadow keys then guard a spent coin.

Q-Proof is maintained by standing convention: anyone may review, fix and release it, and users choose which versions to run.

Bitcoin itself rests on social consensus about which rules count as Bitcoin and what a coin is worth. The Q-Proof standing convention is a separate convention of a similar kind, outside Bitcoin's rules. Those rules stay unchanged, and every coin stays valid on chain.
