# Verification

Every check below can be rerun by anyone from a fresh clone. Each run's full output is in `docs/verification/`, so
you can compare your results with ours. Install the dependencies first (`npm ci` in each folder named below).

## Tests

| What | Command | Result | Output |
| --- | --- | --- | --- |
| Core: receipts, custody, timestamps, headers, standing | `cd core && npm test` | 99 passed | `core-tests.txt` |
| Core types | `cd core && npm run typecheck` | no errors | `core-typecheck.txt` |
| Companion logic, shared by both phone apps | `cd companion && npm test` | 12 passed | `companion-tests.txt` |
| Phone engine bundle (the code the apps run) | `cd core && node --import tsx --test ../companion-ios/engine/test/engine.test.ts` | 20 passed | `engine-tests.txt` |
| Helper server and its deployment template | `cd cloud && npm test` | 26 passed | `server-tests.txt` |
| Explorer | `cd explorer && npm test` | 11 passed | `explorer-tests.txt` |
| Example test wallet | `cd app && npx jest tests/unit` | 773 passed, 2 skipped | `wallet-tests.txt` |
| Android key handling | `cd companion-android && ./gradlew test` | `StartTest.kt` | run it on your machine (JDK 17, Android SDK) |

## Simulations

| What | Command | Result | Output |
| --- | --- | --- | --- |
| Every scenario of one output, seven heights and one attacker, against the standing rules | `cd core && npm run model` | no violation of P1 to P7 in 1,262,080 scenarios | `core-model.txt` |
| Randomized attacks on the real code: real signatures and timestamps, random schedules | `cd core && npm run sim -- 2000 1` | 0 failures in 2,000 trials | `core-sim.txt` |

`core/VERIFICATION.md` explains what the model and the simulation check, and what they leave out.

## Formal models

| What | Tool | Result | Output |
| --- | --- | --- | --- |
| Standing: after Q-Day, a recovered Bitcoin key never gains standing for a new key | Tamarin 1.10.0 | all four lemmas verified | `tamarin-QProofStanding.txt` |
| The same with the Q-Day cutoff removed | Tamarin 1.10.0 | the attack is found (11 steps), as expected | `tamarin-QProofStanding_NoCutoff.txt` |
| The handoff to your wallet for approval: the line you approve is the line the app checks | Tamarin 1.10.0, cross-checked in ProVerif 2.05 | reviewed design holds; the design without the visual check fails, as expected | `companion-chrome/proofs/RESULTS.md` |
| Refresh, Verify, receipt replacement, upgrades and reorganisations in every order | TLC 1.8.0 | four invariants hold, 6,938 states | `tla-RefreshPass.txt` |
| A refresh whose caller goes away | TLC 1.8.0 | Protected never withdrawn; every refresh finishes | `tla-RefreshCancel.txt` |
| Restoring the key from key words | TLC 1.8.0 | a working key is never replaced; the phone always holds a key; another key's words never take over | `tla-KeyRestore.txt` |

Each output file also holds a run of the same model with one safeguard removed, which fails, to show what the
safeguard is for. `docs/models/README.md` gives each model's bounds and what it leaves out.

## The web app and the extension

| What | Tool | Result | Output |
| --- | --- | --- | --- |
| What the app shows and how its settings stay right across windows | Lean 4 | 31 theorems, no `sorry` | `companion-chrome/proofs/RESULTS.md` |
| Every reachable state of the app's models, within each model's stated bounds | TLC | no invariant violated | `companion-chrome/proofs/RESULTS.md` |
| The app's screens against the Lean model | `node companion-chrome/proofs/diff_test.mjs` | all 896 cases match | `companion-chrome/proofs/RESULTS.md` |
| The app's settings in every combination | `node companion-chrome/proofs/settings_test.mjs` | all 19,683 combinations hold | `companion-chrome/proofs/RESULTS.md` |
| Two real app windows driven through random steps, checking the models' rules after each | browser tester | 0 rule breaks | `companion-chrome/proofs/RESULTS.md` |

## Known limits

- **Recovery words** are typed into an ordinary text field. Use a keyboard you trust, and the app on a phone you
  trust.
- **Chain servers.** The apps ask two chain servers to agree on the latest block, counting servers by address,
  not by operator. A phone far behind may need several refreshes to catch up. Downloads have per-request
  timeouts, without an overall limit on time or size.
- **Android engine.** Android's sandboxed JavaScript engine (androidx.javascriptengine 1.1.1) refuses to
  reconnect after a timed-out connection; the app resets it through a private field, so a later version of that
  library may need the app restarted instead. An engine stuck in the middle of a call can make Android report
  that the app isn't responding.
- **Android refresh.** A refresh stopped before it reaches a coin leaves that coin's previous verdict until the
  next refresh.
- **Phone storage.** A receipts file that can't be read is never written over. Until it can be read, the app
  shows it with Retry and refuses key restore, adding or restoring coins, backups and verdicts. A failed save shows
  on Coins until a save succeeds; meanwhile a network switch stays on the current network, and a refresh that keeps
  failing to save leaves later coins' verdicts as last checked. Receipt files are read whole, on the main thread.
  The apps have not yet been fault-tested on devices. On iPhone, an interrupted key replacement can leave an extra
  Keychain copy of the old key.
- **Reinstalling on iPhone** under a different Apple ID or bundle ID opens the app as new, since it can't see the
  old key; choose Restore from key words, never Create (`docs/INSTALL.md`).
- **Example test wallet.** React Native downloads a whole reply before the wallet can cap it, and may follow
  redirects; this wallet therefore gets its timestamps through the registry. A registry timestamp it has checked
  once is not checked again after a chain reorganisation.
- **Helper server.** Merging calendar answers is bounded by eight requests of 64 KiB each.
- **Native apps.** The Swift and Kotlin code is built with Xcode and Gradle; the tests above cover the logic both
  apps run. Test the apps on your own phone, and keep your 24 key words.
- No outside firm has audited this code. The more fully it is audited, the more its proofs can be relied on.
