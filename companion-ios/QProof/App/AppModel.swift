import LocalAuthentication
import Foundation
import Observation

/// Everything the screens show, and every action they take. Views stay thin; this is the app's one brain.
@MainActor
@Observable
final class AppModel {
    private(set) var identity: Engine.Identity?
    private(set) var coins: [Coin] = []
    var settings = Store.Settings() { didSet { if started && !demo { store.save(settings: settings) } } }
    private(set) var isRefreshing = false
    private(set) var tipHeight: Int?
    private(set) var started = false
    /// Why the stored key couldn't be loaded at the start.
    private(set) var startError: String?
    /// Whether this phone holds a key, loaded or not. Read from the Keychain, never from the engine.
    private(set) var keyStored = false
    /// A Retry after a failed start failed too: then the start page also offers restoring from the key words.
    private(set) var retryFailed = false

    private let store = Store()
    var network: BitcoinNetwork { settings.network }
    private var chain: Chain { Chain(base: settings.server(for: network), network: network, qday: settings.qdayHeight) }

    // MARK: Start

    func bootstrap() async {
        settings = store.loadSettings()
        coins = loadCoins(network)
        locked = settings.lockOnOpen == true
        keyStored = Keychain.hasSeed()
        if settings.keyFromWords == true, let saved = settings.savedIdentity {
            identity = saved   // the key itself comes from the words when it's needed (enterWords)
        } else if keyStored {
            do { identity = try await Engine.shared.identity(seedHex: try seed()) } catch { startError = error.localizedDescription }
        }
        started = true
        if startError == nil { await refresh() }
    }

    /// After a failed start: a fresh engine, then everything is loaded again.
    func retryStart() async {
        guard started, startError != nil else { return }
        started = false
        startError = nil
        await Engine.shared.reset()
        await bootstrap()
        retryFailed = startError != nil
    }

    /// After Retry has failed: the key words bring the key back. A stored key that works is kept and loaded; one that
    /// is definitively unusable is replaced once the words are accepted; one that merely couldn't be read just now is
    /// left alone, with "try again" (see Keychain.stored).
    func restoreAfterFailedStart(words: String) async throws {
        guard identity == nil, keyStored, startError != nil, retryFailed else { return }
        let next = try await Engine.shared.wordsToSeed(words)
        switch Keychain.stored() {
        case .unsure:
            throw AppError("The saved key couldn't be read. Unlock the phone and try again.")
        case .works(let stored):
            identity = try await Engine.shared.identity(seedHex: stored)
        case .none:
            let id = try ownKey(await Engine.shared.identity(seedHex: next))
            try Keychain.saveSeed(next)
            identity = id
        case .unusable:
            let id = try ownKey(await Engine.shared.identity(seedHex: next))
            try Keychain.replaceUnusableSeed(next)
            identity = id
        }
        keyStored = true
        startError = nil
        retryFailed = false
        await refresh()
    }

    /// Restored words must be this phone's own key: when the phone holds receipts, the restored key must be the one
    /// they name. Words for another valid key are refused, and nothing is saved.
    private func ownKey(_ id: Engine.Identity) throws -> Engine.Identity {
        let named = try store.receiptKeys().union(coins.compactMap { $0.receipt?.claim.qproofKey })
        // The receipts on this phone name one key; if they name more than one, no words are taken on their say-so.
        if !named.isEmpty, named != [id.publicKey] {
            throw AppError("These key words are for a different Q-Proof key from the receipts on this phone, so nothing was changed.")
        }
        return id
    }

    private var demo = false
    static let receiptsNotRead = "Q-Proof couldn't read the receipts stored on this phone, so nothing was changed. Try again."
    static let receiptsNotSaved = "Q-Proof couldn't save the receipts on this phone. Try again."
    /// Set when this network's coin file is there but couldn't be read. Then the coin list is not this network's
    /// holdings: the file is never written over, coins can't be added or restored, backups aren't made, and no
    /// verdict is given that depends on the receipts this phone holds. Coins shows it with Retry, which reads again.
    private(set) var receiptsUnavailable = false
    /// Set when the last save of the receipts failed; Coins shows it until a save succeeds.
    private(set) var receiptsNotSaved = false
    private func loadCoins(_ n: BitcoinNetwork) -> [Coin] {
        let loaded = store.loadCoins(n)
        receiptsUnavailable = loaded == nil
        return loaded ?? []
    }
    private func requireReceipts() throws { if receiptsUnavailable { throw AppError(Self.receiptsNotRead) } }
    /// Reads this network's receipts again, after they couldn't be read.
    func retryReceipts() async {
        guard receiptsUnavailable, !demo, !switching else { return }
        await refreshWork?.value
        coins = loadCoins(network)
        if !receiptsUnavailable { await refresh() }
    }
    private func persist() {
        guard started, !demo, !receiptsUnavailable else { return }
        receiptsNotSaved = !store.save(coins: coins, network: network)
    }

    /// The seed, read from the Keychain only for the moment it's needed, or, when the key isn't kept on this phone,
    /// the one rebuilt from the key words for this session.
    private func seed() throws -> String {
        #if DEBUG
        if demo { return Demo.seedHex }
        #endif
        if settings.keyFromWords == true {
            guard let wordsSeed else { wordsPrompt = true; throw AppError(Self.wordsNeeded) }
            return wordsSeed
        }
        guard let seed = Keychain.seed() else {
            throw AppError(Keychain.hasSeed() ? "The saved key couldn't be read. Unlock the phone and try again." : "This phone has no Q-Proof key.")
        }
        return seed
    }

    #if DEBUG
    /// Demo mode (see Demo.swift): a fixed key and made-up signet coins; nothing is saved and nothing is fetched.
    func startDemo() async {
        demo = true
        settings.network = .signet
        identity = try? await Engine.shared.identity(seedHex: Demo.seedHex)
        coins = Demo.coins(publicKey: identity?.publicKey ?? "")
        tipHeight = 334_640
        started = true
    }
    #endif

    // MARK: Network and server

    /// Each network keeps its own coins; switching saves this one's and loads the other's.
    private var switching = false
    private var switchRunning = false
    /// The network asked for last. One switch runs at a time and takes the latest request each time round; a request
    /// made while a switch runs only updates this, so taps never queue up work for networks no longer wanted.
    private var wantedNetwork: BitcoinNetwork?
    /// Receipt operations under way (adding, committing, passing on, backups, verifying). A switch waits for them.
    private var opsInFlight = 0

    /// No refresh starts during a switch, and no receipt operation is under way when the network changes: a refresh
    /// or operation still running belongs to the old network and finishes there first, so none of their answers or
    /// receipts cross over. If the old network's receipts can't be saved, the switch stops and the app stays there.
    /// The switch runs in a task of its own, so a caller that goes away doesn't cut it short.
    func switchNetwork(_ next: BitcoinNetwork) async {
        wantedNetwork = next
        guard !switchRunning else { return }
        switchRunning = true
        let work = Task {
            while let target = wantedNetwork, target != network {
                switching = true
                await refreshWork?.value
                while opsInFlight > 0 { try? await Task.sleep(for: .milliseconds(50)) }
                defer { switching = false }
                guard wantedNetwork == target else { continue }
                persist()
                if receiptsNotSaved { break }
                settings.network = target
                coins = demo ? [] : loadCoins(target)
                tipHeight = nil
            }
            wantedNetwork = nil
            switchRunning = false
        }
        await work.value
        await refresh()
    }

    /// The custom chain server for the current network, as typed; empty means the default.
    var chainServerText: String {
        get { settings.chainServers[network.rawValue] ?? "" }
        set { settings.chainServers[network.rawValue] = newValue.trimmingCharacters(in: .whitespacesAndNewlines) }
    }

    // MARK: Where the key is kept, and the lock

    static let wordsNeeded = "Your Q-Proof key isn't kept on this phone. Enter your 24 key words, then try again."
    /// The key rebuilt from the words, held in memory only until the app goes to the background.
    @ObservationIgnored private var wordsSeed: String?
    /// True while the key words entered this session are held (only when the key isn't kept on the phone).
    private(set) var wordsEntered = false
    /// Set when something needed the key and the words weren't entered: the app then asks for them where you are.
    var wordsPrompt = false
    /// True while the app waits for Face ID, Touch ID or the passcode (only when the user turned the lock on).
    private(set) var locked = false

    var keyOnPhone: Bool { settings.keyFromWords != true }

    /// The key words, checked against this phone's key, then held for this session.
    func enterWords(_ words: String) async throws {
        let next = try await Engine.shared.wordsToSeed(words)
        let id = try await Engine.shared.identity(seedHex: next)
        guard id == identity else { throw AppError("These key words are for a different Q-Proof key, so they weren't used.") }
        wordsSeed = next
        wordsEntered = true
        wordsPrompt = false
    }

    /// Stops keeping the key on this phone. The words are checked first, so they are known to bring it back.
    func keepKeyInWordsOnly(_ words: String) async throws {
        guard keyOnPhone, let current = identity else { return }
        let next = try await Engine.shared.wordsToSeed(words)
        guard try await Engine.shared.identity(seedHex: next) == current else {
            throw AppError("These key words are for a different Q-Proof key, so nothing was changed.")
        }
        settings.savedIdentity = current
        settings.keyFromWords = true
        guard store.loadSettings().keyFromWords == true else {
            settings.keyFromWords = nil
            throw AppError("Q-Proof couldn't save this setting, so your key is still kept on this phone.")
        }
        Keychain.deleteSeed()
        keyStored = false
        wordsSeed = next
        wordsEntered = true
    }

    /// Keeps the key on this phone again, in the Keychain. Needs the words entered this session.
    func keepKeyOnPhone() throws {
        guard !keyOnPhone else { return }
        guard let wordsSeed else { throw AppError(Self.wordsNeeded) }
        try Keychain.saveSeed(wordsSeed)
        keyStored = true
        settings.keyFromWords = nil
        settings.savedIdentity = nil
        self.wordsSeed = nil
        wordsEntered = false
    }

    /// Going to the background: the words' key is dropped, and the lock (when on) closes.
    func wentToBackground() {
        forgetWords()
        if settings.lockOnOpen == true { locked = true }
    }

    func forgetWords() {
        wordsSeed = nil
        wordsEntered = false
    }

    /// Face ID, Touch ID or the passcode. Turning the lock on asks first too, so it's known to work.
    func unlock(reason: String = "Open Q-Proof") async -> Bool {
        let context = LAContext()
        guard (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) == true else { return false }
        locked = false
        return true
    }

    /// False when Face ID, Touch ID or the passcode wasn't confirmed, so nothing changed.
    @discardableResult
    func setLockOnOpen(_ on: Bool) async -> Bool {
        guard on != (settings.lockOnOpen == true) else { return true }
        guard await unlock(reason: on ? "Lock Q-Proof when it opens" : "Stop locking Q-Proof") else { return false }
        settings.lockOnOpen = on ? true : nil
        return true
    }

    /// Only for a phone whose passcode was removed after the lock was turned on: iOS can't ask any more,
    /// so the lock is turned off rather than shutting the person out of their receipts.
    func openWithoutLock() {
        guard !LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return }
        settings.lockOnOpen = nil
        locked = false
    }

    /// True when the 24 words make a valid key (the checksum adds up). Says nothing about whose key it is.
    func wordsAreValid(_ words: String) async -> Bool {
        (try? await Engine.shared.wordsToSeed(words)) != nil
    }

    // MARK: Q-Proof key

    /// A new key, not yet saved: the words are shown first and the key is kept only once they're confirmed.
    func draftKey() async throws -> (seedHex: String, words: [String]) {
        let seed = Keychain.randomHex(32)
        return (seed, try await Engine.shared.seedWords(seedHex: seed))
    }

    /// Three word positions (1 to 24) to ask back, picked by the companion from fresh randomness.
    func wordsToCheck() async throws -> [Int] {
        try await Engine.shared.wordsToCheck(randomHex: Keychain.randomHex(64))
    }

    func adoptKey(seedHex: String) async throws {
        var id = try await Engine.shared.identity(seedHex: seedHex)
        #if DEBUG
        if demo { identity = id; return }
        #endif
        id = try ownKey(id)
        try Keychain.saveSeed(seedHex)
        keyStored = true
        identity = id
    }

    func restoreKey(words: String) async throws {
        try await adoptKey(seedHex: try await Engine.shared.wordsToSeed(words))
    }

    func keyWords() async throws -> [String] {
        try await Engine.shared.seedWords(seedHex: try seed())
    }

    // MARK: Adding coins

    struct Candidate: Identifiable, Hashable {
        let txid: String
        let output: Engine.TxOutput
        let txHex: String
        let confirmedHeight: Int?
        let alreadyAdded: Bool
        var id: String { "\(txid):\(output.vout)" }
    }

    /// Finds the coins behind whatever the user pasted: a transaction ID, `txid:vout`, an address or a
    /// `bitcoin:` link. Coins of other address types are returned too, so the screen can say why they can't
    /// be committed instead of hiding them.
    func lookUp(_ raw: String) async throws -> [Candidate] {
        var input = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if input.lowercased().hasPrefix("bitcoin:") { input = String(input.dropFirst(8)) }
        input = String(input.split(separator: "?").first ?? "")
        var only: Int?
        if let colon = input.lastIndex(of: ":"), let n = Int(input[input.index(after: colon)...]) {
            only = n
            input = String(input[..<colon])
        }

        if input.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil {
            let txid = input.lowercased()
            return try await candidates(txid: txid, matching: { out in only == nil || out.vout == only })
        }

        let lower = input.lowercased()
        let address = lower.hasPrefix("bc1") || lower.hasPrefix("tb1") ? lower : input
        let wanted = network.committableLabel
        guard network.committablePrefixes.contains(where: { address.hasPrefix($0) }) else {
            let mainPrefixes = BitcoinNetwork.mainnet.committablePrefixes + ["bc1"]
            let testPrefixes = BitcoinNetwork.signet.committablePrefixes + ["tb1"]
            let otherIsTest: Bool? = mainPrefixes.contains(where: { address.hasPrefix($0) }) ? false
                : testPrefixes.contains(where: { address.hasPrefix($0) }) ? true : nil
            if let otherIsTest, otherIsTest != network.isTest {
                throw AppError("This is a \(otherIsTest ? "test network" : "main network") address, and Q-Proof is on \(network.title). Switch networks in Key.")
            }
            if address.hasPrefix(network.hrp + "p") { throw AppError("Taproot addresses (\(network.hrp)p) can't be committed yet. Addresses starting \(wanted) work today.") }
            throw AppError("Paste a transaction ID or an address starting \(wanted). Those single-key coins can be committed today.")
        }
        // One request for the unspent outputs, then each transaction once (its bytes are what the engine checks).
        let unspent = try await chain.utxos(address)
        var found: [Candidate] = []
        for txid in Array(Set(unspent.map(\.txid))).sorted() {
            let vouts = Set(unspent.filter { $0.txid == txid }.map(\.vout))
            let hex = try await chain.txHex(txid)
            let info = try await Engine.shared.inspectTx(hex: hex, network: network)
            guard info.txid == txid else { throw AppError("The chain server sent a different transaction.") }
            let height = unspent.first { $0.txid == txid }?.status
            for out in info.outputs where vouts.contains(out.vout) && out.address == address {
                found.append(Candidate(txid: txid, output: out, txHex: hex,
                                       confirmedHeight: height?.confirmed == true ? height?.blockHeight : nil,
                                       alreadyAdded: coins.contains { $0.txid == txid && $0.vout == out.vout }))
            }
        }
        if found.isEmpty { throw AppError("No unspent coins at this address on \(network.title).") }
        return found
    }

    private func candidates(txid: String, matching: (Engine.TxOutput) -> Bool) async throws -> [Candidate] {
        let hex = try await chain.txHex(txid)
        let info = try await Engine.shared.inspectTx(hex: hex, network: network)
        guard info.txid == txid else { throw AppError("The chain server sent a different transaction.") }
        let status = try await chain.status(txid)
        return info.outputs.filter { $0.valueSats > 0 && matching($0) }.map { out in
            Candidate(txid: txid, output: out, txHex: hex, confirmedHeight: status.confirmed ? status.blockHeight : nil,
                      alreadyAdded: coins.contains { $0.txid == txid && $0.vout == out.vout })
        }
    }

    @discardableResult
    func add(_ candidate: Candidate) async -> Coin? {
        opsInFlight += 1; defer { opsInFlight -= 1 }
        guard !receiptsUnavailable, candidate.output.canCommit, let address = candidate.output.address, !candidate.alreadyAdded else { return nil }
        let exposed = demo ? false : ((try? await chain.addressExposed(address)) ?? false)
        let coin = Coin(txid: candidate.txid, vout: candidate.output.vout, address: address, valueSats: candidate.output.valueSats,
                        txHex: candidate.txHex, fundingHeight: candidate.confirmedHeight, addressExposed: exposed,
                        receipt: nil, digest: nil, stamp: nil, spentBy: nil, custodyShared: false, addedAt: Date())
        coins.insert(coin, at: 0)
        persist()
        return coin
    }

    func remove(_ coin: Coin) {
        guard !receiptsUnavailable else { return }
        coins.removeAll { $0.id == coin.id }
        persist()
    }

    func coin(_ id: String) -> Coin? { coins.first { $0.id == id } }

    private func update(_ id: String, _ change: (inout Coin) -> Void) {
        guard let i = coins.firstIndex(where: { $0.id == id }) else { return }
        change(&coins[i])
        persist()
    }

    // MARK: Committing

    /// The 75-character line the user signs in their own wallet, made by the companion.
    func prepare(_ coin: Coin) async throws -> Engine.Prepared {
        guard identity != nil else { throw AppError("Create your Q-Proof key first.") }
        guard coin.fundingHeight != nil else { throw AppError("Wait for this coin's first confirmation.") }
        return try await Engine.shared.prepare(txHex: coin.txHex, vout: coin.vout, network: network, seedHex: try seed(), issuedAt: issuedNow())
    }

    /// Checks the wallet's signature and keeps the receipt. Nothing is saved if the signature is wrong.
    func finish(_ coin: Coin, prepared: Engine.Prepared, signature: String) async throws {
        opsInFlight += 1; defer { opsInFlight -= 1 }
        try requireReceipts()
        let done = try await Engine.shared.finish(prepared: prepared, signature: signature, seedHex: try seed())
        // A new receipt starts with no timestamp and no verdict of its own.
        update(coin.id) {
            if $0.digest != done.digest { $0.stamp = nil; $0.anchorCheck = nil; $0.checkedHeight = nil }
            $0.receipt = done.receipt; $0.digest = done.digest
        }
        // The flow says "Receipt saved" only when this coin holds the receipt, saved.
        if receiptsNotSaved || self.coin(coin.id)?.digest != done.digest { throw AppError(Self.receiptsNotSaved) }
    }

    /// Sends the receipt's fingerprint to the timestamp calendars.
    /// One submission per receipt at a time, and its result kept only if that receipt is unchanged.
    func stamp(_ coinID: String) async throws {
        guard !demo, let digest = coin(coinID)?.digest, !stamping.contains(digest) else { return }
        stamping.insert(digest)
        defer { stamping.remove(digest) }
        let state = try await Timestamper().start(digest: digest)
        update(coinID) { if $0.digest == digest && $0.stamp == nil { $0.stamp = state } }
    }
    @ObservationIgnored private var stamping = Set<String>()

    /// The receipt with its timestamp attached, ready to check or hand on.
    private func anchored(_ coin: Coin) async throws -> Receipt? {
        guard let receipt = coin.receipt else { return nil }
        guard let proof = coin.stamp?.proof else { return receipt }
        return try await Engine.shared.attachAnchor(receipt: receipt, proof: proof, height: coin.stamp?.anchoredHeight)
    }

    // MARK: Keeping up with the chain

    /// The refresh runs in a task of its own, so a caller that goes away (a pull-to-refresh gesture ending, the app
    /// going to the background, a screen closing) stops waiting for it without cutting it short. A check cut short
    /// withdraws Protected, so refreshes always finish.
    func refresh() async {
        // After a failed start there is no engine to check with; during a network switch the switch refreshes.
        guard !isRefreshing, !demo, startError == nil, !switching, !receiptsUnavailable else { return }
        isRefreshing = true
        let work = Task {
            defer { isRefreshing = false }
            tipHeight = try? await chain.tipHeight()
            await Chain.$pass.withValue(Chain.RefreshPass()) { await refreshCoins() }
        }
        refreshWork = work
        await work.value
    }

    private var refreshWork: Task<Void, Never>?

    private func refreshCoins() async {
        for coin in coins {
            if coin.fundingHeight == nil, let status = try? await chain.status(coin.txid), status.confirmed {
                update(coin.id) { $0.fundingHeight = status.blockHeight }
            }
            if coin.receipt != nil, coin.spentBy == nil, let spend = try? await chain.outspend(coin.txid, vout: coin.vout), spend.spent {
                update(coin.id) { $0.spentBy = spend.txid }
            }
            if coin.receipt != nil, coin.stamp == nil {
                try? await stamp(coin.id)
            } else if let stamp = coin.stamp, stamp.anchoredHeight == nil {
                let next = await Timestamper().upgrade(stamp)
                // Kept only if the receipt and its stamp are still the ones this upgrade started from.
                update(coin.id) { if $0.digest == coin.digest && $0.stamp?.proof == stamp.proof { $0.stamp = next } }
            }
            if let fresh = self.coin(coin.id) { await check(fresh) }
        }
    }

    /// Asks the core whether the timestamp holds: on signet and testnet4 against the main network's block roots
    /// (public calendars attest there), on the main network against headers it validates from the checkpoint.
    /// Every result is asked again on each refresh, "confirmed" included: after a reorg the block
    /// may be gone, and the coin then falls back from Protected.
    /// A check that can't be completed withdraws an earlier Protected ("unchecked") rather than
    /// leaving it up; Protected shows only while the latest check succeeded.
    /// Every other receipt this phone holds for an output: a rival among them can supersede.
    /// Each with its timestamp attached, so a rival's earlier timestamp is seen.
    /// If any of them can't be assembled the whole call fails, so the check fails closed.
    private func receiptsHeld(txid: String, vout: Int, except id: String? = nil) async throws -> [Receipt] {
        try requireReceipts()
        var out: [Receipt] = []
        for c in coins where c.txid == txid && c.vout == vout && c.id != id {
            if let r = try await anchored(c) { out.append(r) }
        }
        return out
    }

    private func check(_ coin: Coin) async {
        let withdraw = { self.update(coin.id) { if $0.anchorCheck == "confirmed" { $0.anchorCheck = "unchecked" } } }
        guard let heights = coin.stamp?.heights, !heights.isEmpty else { withdraw(); return }
        guard let receipt = try? await anchored(coin),
              let data = try? await chain.chainData(txids: [coin.txid], heights: heights, knownHex: [coin.txid: coin.txHex]),
              let view = try? await Engine.shared.checkReceipt(receipt, txHex: coin.txHex, chain: data,
                                                               known: try await receiptsHeld(txid: coin.txid, vout: coin.vout, except: coin.id)),
              view.ok else { withdraw(); return }
        // The result is recorded only for the receipt it was computed for.
        update(coin.id) { row in
            guard row.receipt == coin.receipt else { return }
            row.anchorCheck = view.anchor
            row.checkedHeight = view.anchorHeight
        }
    }

    // MARK: Passing on

    struct Spend { let txHex: String; let info: Engine.TxInfo }

    func spend(of coin: Coin) async throws -> Spend {
        opsInFlight += 1; defer { opsInFlight -= 1 }
        guard let txid = coin.spentBy else { throw AppError("This coin hasn't been spent.") }
        let hex = try await chain.txHex(txid)
        let info = try await Engine.shared.inspectTx(hex: hex, network: network)
        // The payment shown and passed on is the one that spent this coin, whatever the chain server sent.
        guard info.txid == txid, info.inputs.contains(where: { "\($0.txid):\($0.vout)" == coin.id }) else {
            throw AppError("The chain server returned a different payment for this coin, so nothing was shared.")
        }
        return Spend(txHex: hex, info: info)
    }

    /// Shares again the custody proof already handed over for this spend, and nothing else: it never signs. Nil when
    /// there is no single stored proof held by every coin this payment spent, including this one; then the proof is
    /// passed on afresh through the usual marking step.
    func resend(_ coin: Coin, spend: Spend) async throws -> Handover? {
        opsInFlight += 1; defer { opsInFlight -= 1 }
        let spentHere = Set(spend.info.inputs.map { "\($0.txid):\($0.vout)" })
        let held = coins.filter { $0.receipt != nil && spentHere.contains($0.id) }
        guard held.contains(where: { $0.id == coin.id }), held.allSatisfy({ $0.custodyBundle != nil }),
              Set(held.compactMap(\.custodyBundle)).count == 1, let text = held.first?.custodyBundle,
              let value = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) else { return nil }
        var known: [Receipt] = []
        for c in held { known += try await receiptsHeld(txid: c.txid, vout: c.vout, except: c.id) }
        let heights = try await Engine.shared.bundleAnchorHeights(value)
        let chainData = try await chain.chainData(txids: [spend.info.txid], heights: heights, knownHex: [spend.info.txid: spend.txHex])
        let again: JSONValue
        do { again = try await Engine.shared.releaseStored(value, txid: spend.info.txid, chain: chainData, seedHex: try seed(), known: known) }
        catch {
            let said = (error as? LocalizedError)?.errorDescription ?? ""
            throw AppError(said.contains("another receipt") ? "This phone holds another receipt for a coin in this payment, naming another shadow key, so this proof is not passed on." : "Pass on the proof after the payment is confirmed in a block.")
        }
        let data = try JSONEncoder().encode(again)
        let url = try Self.shareFile("Q-Proof \(spend.info.txid.prefix(8)).qproof", data)
        return Handover(file: url, qrParts: try await Engine.shared.toQrParts(String(decoding: data, as: UTF8.self)))
    }

    struct Handover { let file: URL; let qrParts: [String] }

    /// Signs the custody link for a spend with the companion's signSpend and returns it as a file and as QR
    /// parts for the recipient. Every committed coin the same transaction spent is included, each receipt with
    /// its timestamp, so one proof covers the whole payment.
    func passOn(_ coin: Coin, spend: Spend, recipients: [Int: String]) async throws -> Handover {
        opsInFlight += 1; defer { opsInFlight -= 1 }
        let spentHere = Set(spend.info.inputs.map { "\($0.txid):\($0.vout)" })
        var held: [Coin] = []
        for c in coins where c.receipt != nil && spentHere.contains(c.id) {
            var copy = c
            copy.receipt = try await anchored(c)
            held.append(copy)
        }
        guard held.contains(where: { $0.id == coin.id }) else {
            throw AppError("The chain server returned a different payment for this coin, so nothing was shared.")
        }
        // Every other receipt this phone holds for these coins goes with each release, which refuses on a rival.
        var known: [Receipt] = []
        for c in held { known += try await receiptsHeld(txid: c.txid, vout: c.vout, except: c.id) }
        // A proof already handed over for this spend is handed over again, never signed anew.
        // Only if every coin being passed on holds that same proof, the proof is for this very spend,
        // and the spend is again in a block on this phone's headers (the same gate as the first release).
        let stored = Set(held.compactMap(\.custodyBundle))
        if stored.count == 1, held.allSatisfy({ $0.custodyBundle != nil }), let text = stored.first,
           let value = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) {
            let heights = try await Engine.shared.bundleAnchorHeights(value)
            let chainData = try await chain.chainData(txids: [spend.info.txid], heights: heights, knownHex: [spend.info.txid: spend.txHex])
            let again: JSONValue
            do { again = try await Engine.shared.releaseStored(value, txid: spend.info.txid, chain: chainData, seedHex: try seed(), known: known) }
            catch {
                // A rival receipt is said plainly; any other refusal means the payment is not yet in a block.
                let said = (error as? LocalizedError)?.errorDescription ?? ""
                throw AppError(said.contains("another receipt") ? "This phone holds another receipt for a coin in this payment, naming another shadow key, so this proof is not passed on." : "Pass on the proof after the payment is confirmed in a block.")
            }
            let data = try JSONEncoder().encode(again)
            let url = try Self.shareFile("Q-Proof \(spend.info.txid.prefix(8)).qproof", data)
            return Handover(file: url, qrParts: try await Engine.shared.toQrParts(String(decoding: data, as: UTF8.self)))
        }
        let signed = try await Engine.shared.signSpend(spendHex: spend.txHex, seedHex: try seed(), network: network,
                                                       held: held, recipients: recipients, issuedAt: issuedNow())
        // Released only once the payment is in a block: before that, the receipts would reveal coins' public keys.
        let heights = try await Engine.shared.bundleAnchorHeights(signed.signed)
        let chainData = try await chain.chainData(txids: [spend.info.txid], heights: heights, knownHex: [spend.info.txid: spend.txHex])
        let bundle: JSONValue
        do { bundle = try await Engine.shared.releaseBundle(signed, chain: chainData, seedHex: try seed(), known: known) }
        catch {
            // A rival receipt is said plainly; any other refusal means the payment is not yet in a block.
            let said = (error as? LocalizedError)?.errorDescription ?? ""
            throw AppError(said.contains("another receipt") ? "This phone holds another receipt for a coin in this payment, naming another shadow key, so this proof is not passed on." : "Pass on the proof after the payment is confirmed in a block.")
        }
        let data = try JSONEncoder().encode(bundle)
        let url = try Self.shareFile("Q-Proof \(spend.info.txid.prefix(8)).qproof", data)
        let parts = try await Engine.shared.toQrParts(String(decoding: data, as: UTF8.self))
        let text = String(decoding: data, as: UTF8.self)
        for c in held { update(c.id) { $0.custodyShared = true; $0.custodyBundle = text } }
        // Released only once this phone has recorded which proof it passed on.
        if receiptsNotSaved { throw AppError(Self.receiptsNotSaved) }
        return Handover(file: url, qrParts: parts)
    }

    /// A spent coin's receipt, with its timestamp, as a file. Unspent coins' receipts stay on the phone.
    func exportReceipt(_ coin: Coin) async throws -> URL {
        opsInFlight += 1; defer { opsInFlight -= 1 }
        guard let spendTxid = coin.spentBy else { throw AppError("Receipts stay on this phone until the coin is spent.") }
        // The spend must be proven in a block, not just reported by the chain server.
        let chainData = try await chain.chainData(txids: [spendTxid], heights: [])
        guard try await Engine.shared.spendProven(txid: coin.txid, vout: coin.vout, spendTxid: spendTxid, chain: chainData) else {
            throw AppError("Receipts stay on this phone until the spend is confirmed in a block.")
        }
        guard let receipt = try await anchored(coin) else { throw AppError("This coin has no receipt.") }
        // The receipt released is the one for the coin whose spend was just proven.
        guard receipt.claim.txid == coin.txid, receipt.claim.vout == coin.vout else { throw AppError("This receipt is for another coin.") }
        return try Self.shareFile("Q-Proof receipt \(coin.txid.prefix(8)).json", JSONEncoder().encode(receipt))
    }


    // MARK: Files to share

    /// Files made for the share sheet live in one folder of their own, encrypted by iOS while the phone is locked.
    /// Each new one replaces whatever an earlier share left there, and clearShared() empties the folder when the app
    /// starts, so receipts don't linger on the phone after they're shared.
    private static let shareDir = FileManager.default.temporaryDirectory.appending(path: "share", directoryHint: .isDirectory)

    static func clearShared() {
        try? FileManager.default.removeItem(at: shareDir)
    }

    static func shareFile(_ name: String, _ data: Data) throws -> URL {
        clearShared()
        try FileManager.default.createDirectory(at: shareDir, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.complete])
        let url = shareDir.appending(path: name)
        try data.write(to: url, options: [.atomic, .completeFileProtection])
        return url
    }

    // MARK: Backup

    private static let backupItem = "qproof-companion-coins"

    /// The companion's backup format (QPROOF-BACKUP-1): this network's coins, sealed with a key derived from
    /// the Q-Proof seed, so the 24 key words are all it takes to open it on a new phone.
    func backupFile() async throws -> URL {
        opsInFlight += 1; defer { opsInFlight -= 1 }
        try requireReceipts()
        let items = [Self.backupItem: String(decoding: try JSONEncoder().encode(coins), as: UTF8.self)]
        let text = try await Engine.shared.backupSeal(seedHex: try seed(), network: network, items: items)
        return try Self.shareFile("Q-Proof backup (\(network.title)).qpbackup", Data(text.utf8))
    }

    func restoreBackup(_ url: URL) async throws -> Int {
        opsInFlight += 1; defer { opsInFlight -= 1 }
        try requireReceipts()
        let accessing = url.startAccessingSecurityScopedResource()
        defer { if accessing { url.stopAccessingSecurityScopedResource() } }
        let text = String(decoding: try Data(contentsOf: url), as: UTF8.self)
        let items = try await Engine.shared.backupOpen(text: text, seedHex: try seed(), network: network)
        guard let json = items[Self.backupItem] else { return 0 }
        let restored = try JSONDecoder().decode([Coin].self, from: Data(json.utf8))
        let new = restored.filter { r in !coins.contains { $0.id == r.id } }
        coins.append(contentsOf: new)
        persist()
        if receiptsNotSaved { throw AppError(Self.receiptsNotSaved) }
        return new.count
    }

    // MARK: Verifying what others send

    /// The parts of a custody bundle the screen shows. The core reads the whole bundle; this is display only.
    struct BundleSummary: Decodable {
        struct Link: Decodable { let transfer: Transfer }
        struct Transfer: Decodable { let network: String; let txid: String; let outputs: [Grant] }
        struct Grant: Decodable { let vout: Int; let valueSats: Int; let qproofSats: Int; let recipientKeyId: String?
            enum CodingKeys: String, CodingKey { case vout, valueSats = "value_sats", qproofSats = "qproof_sats", recipientKeyId = "recipient_key_id" } }
        struct Predecessor: Decodable { let type: String; let receipt: Receipt? }
        let link: Link
        let predecessors: [Predecessor]?
    }

    enum Verdict {
        case receipt(Receipt, Engine.ReceiptView)
        case custody(BundleSummary, Engine.BundleCheck, vout: Int, toMe: Bool)

        var isGood: Bool {
            switch self {
            case .receipt(_, let v): return v.ok && v.anchor == "confirmed" // same as Android
            case .custody(_, let c, _, _): return c.report.verdict == "standing" || c.report.verdict == "partial"
            }
        }
    }

    /// A receipt or custody bundle, as a file, pasted JSON, or pasted QR parts (QP1/…).
    func verify(_ data: Data) async throws -> Verdict {
        opsInFlight += 1; defer { opsInFlight -= 1 }
        try requireReceipts()
        var data = data
        let text = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        if text.hasPrefix("QP1/") {
            let parts = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            data = Data(try await Engine.shared.fromQrParts(parts).utf8)
        }
        func sameNetwork(_ name: String) throws {
            guard name == network.rawValue else {
                throw AppError("This is for \(BitcoinNetwork(rawValue: name)?.title ?? name), and Q-Proof is on \(network.title). Switch networks in Key.")
            }
        }
        if let receipt = try? JSONDecoder().decode(Receipt.self, from: data) {
            try sameNetwork(receipt.claim.network)
            let heights = try await Engine.shared.anchorHeights([receipt])
            let chainData = try await chain.chainData(txids: [receipt.claim.txid], heights: heights)
            guard let hex = chainData.txs[receipt.claim.txid]?.hex else { throw AppError("Bitcoin doesn't know this coin's transaction.") }
            return .receipt(receipt, try await Engine.shared.checkReceipt(receipt, txHex: hex, chain: chainData,
                                                                          known: try await receiptsHeld(txid: receipt.claim.txid, vout: receipt.claim.vout)))
        }
        if let summary = try? JSONDecoder().decode(BundleSummary.self, from: data),
           let bundle = try? JSONDecoder().decode(JSONValue.self, from: data) {
            try sameNetwork(summary.link.transfer.network)
            let outputs = summary.link.transfer.outputs
            // "to me" needs both the grant to this key and an output this app holds as a coin.
            let txidHere = summary.link.transfer.txid
            let mine = outputs.first { o in
                o.recipientKeyId != nil && o.recipientKeyId == identity?.keyId && coins.contains { $0.id == "\(txidHere):\(o.vout)" }
            }
            guard let target = mine ?? outputs.first(where: { $0.recipientKeyId != nil }) ?? outputs.first else {
                throw AppError("This custody proof names no outputs.")
            }
            let receipts = (summary.predecessors ?? []).compactMap(\.receipt)
            let heights = try await Engine.shared.anchorHeights(receipts)
            let txids = try await Engine.shared.bundleTxids(bundle)
            let chainData = try await chain.chainData(txids: txids, heights: heights)
            let check = mine == nil
                ? try await Engine.shared.checkBundle(bundle, vout: target.vout, chain: chainData, recipientKeyId: nil)
                : try await Engine.shared.checkBundle(bundle, vout: target.vout, chain: chainData, recipientKeyId: identity?.keyId,
                                                      txid: txidHere, owned: ["\(txidHere):\(target.vout)"])
            return .custody(summary, check, vout: target.vout, toMe: mine != nil)
        }
        throw AppError("This isn't a Q-Proof receipt or custody proof.")
    }
}

struct AppError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
