import Foundation
import JavaScriptCore

/// The Q-Proof core, running inside JavaScriptCore.
///
/// The app never reimplements Q-Proof in Swift: it calls `qproof-engine.js`, a bundle of `core/src`, so the
/// phone checks receipts with the same code as the server and the explorer. Every call is one JSON argument
/// in and one JSON value out. The engine does no networking and reads no clock; Swift passes both in.
actor Engine {
    static let shared = Engine()

    enum Failure: LocalizedError {
        case missingBundle
        case load(String)
        case call(String)
        var errorDescription: String? {
            switch self {
            case .missingBundle: return "The Q-Proof engine is missing from the app."
            case .load(let message): return "The Q-Proof engine didn't start: \(message)"
            case .call(let message): return message
            }
        }
    }

    private var context: JSContext?
    private var callFunction: JSValue?

    /// Drops the context, so the next call loads the engine again.
    func reset() { callFunction = nil; context = nil }

    private func start() throws -> JSValue {
        if let callFunction { return callFunction }
        guard let url = Bundle.main.url(forResource: "qproof-engine", withExtension: "js"),
              let source = try? String(contentsOf: url, encoding: .utf8),
              let context = JSContext() else { throw Failure.missingBundle }
        var thrown: String?
        context.exceptionHandler = { _, exception in thrown = exception?.toString() }
        context.evaluateScript(source, withSourceURL: url)
        if let thrown { throw Failure.load(thrown) }
        guard let fn = context.objectForKeyedSubscript("QProofEngine")?.objectForKeyedSubscript("call"),
              !fn.isUndefined else { throw Failure.load("QProofEngine.call not found") }
        self.context = context
        self.callFunction = fn
        return fn
    }

    private struct Envelope<Value: Decodable>: Decodable {
        let ok: Bool
        let value: Value?
        let error: String?
    }

    func call<Args: Encodable, Value: Decodable>(_ name: String, _ args: Args, as type: Value.Type = Value.self) throws -> Value {
        let fn = try start()
        let json = String(decoding: try JSONEncoder().encode(args), as: UTF8.self)
        guard let out = fn.call(withArguments: [name, json])?.toString() else { throw Failure.call("No answer from the engine") }
        return try unwrap(out)
    }

    /// For the core's checks, which are async in JavaScript but wait only on data passed in: JavaScriptCore
    /// runs the promise's jobs when the call returns, so the result is ready to take straight after.
    func callAsync<Args: Encodable, Value: Decodable>(_ name: String, _ args: Args, as type: Value.Type = Value.self) throws -> Value {
        _ = try start()
        guard let engine = context?.objectForKeyedSubscript("QProofEngine") else { throw Failure.call("No engine") }
        let id = UUID().uuidString
        let json = String(decoding: try JSONEncoder().encode(args), as: UTF8.self)
        engine.invokeMethod("callAsync", withArguments: [id, name, json])
        var raw = engine.invokeMethod("takeResult", withArguments: [id])
        if raw == nil || raw!.isNull || raw!.isUndefined {
            context?.evaluateScript("void 0") // one more turn of the job queue
            raw = engine.invokeMethod("takeResult", withArguments: [id])
        }
        guard let out = raw, out.isString, let text = out.toString() else { throw Failure.call(name + " didn't finish") }
        return try unwrap(text)
    }

    private func unwrap<Value: Decodable>(_ out: String) throws -> Value {
        let envelope = try JSONDecoder().decode(Envelope<Value>.self, from: Data(out.utf8))
        if envelope.ok, let value = envelope.value { return value }
        throw Failure.call(envelope.error ?? "The engine refused this")
    }
}

// MARK: - Typed calls

extension Engine {
    struct Identity: Codable, Hashable { let publicKey: String; let keyId: String
        enum CodingKeys: String, CodingKey { case publicKey = "public_key", keyId = "key_id" } }

    struct TxOutput: Codable, Hashable, Identifiable {
        let vout: Int
        let valueSats: Int
        let address: String?
        let kind: String
        var id: Int { vout }
        var canCommit: Bool { ["p2wpkh", "p2pkh", "p2sh"].contains(kind) }
        enum CodingKeys: String, CodingKey { case vout, valueSats = "value_sats", address, kind }
    }
    struct TxInput: Codable, Hashable { let txid: String; let vout: Int }
    struct TxInfo: Codable, Hashable { let txid: String; let inputs: [TxInput]; let outputs: [TxOutput] }

    /// The companion's prepared commitment: passed back unchanged to `finish`.
    struct Prepared: Codable, Hashable { let coin: JSONValue; let claim: Claim; let line: String; let note: String }
    struct Finished: Codable, Hashable { let receipt: Receipt; let digest: String }

    /// What `checkReceipt` says. `anchor`: none, pending, confirmed (header-checked), or unchecked (main network,
    /// until validated headers are in the app).
    struct ReceiptView: Codable, Hashable {
        let ok: Bool
        let reason: String?
        let keyId: String?
        let valueSats: Int?
        let anchor: String?
        let anchorHeight: Int?
        enum CodingKeys: String, CodingKey { case ok, reason, keyId = "key_id", valueSats = "value_sats", anchor, anchorHeight = "anchor_height" }
    }

    struct Pending: Codable, Hashable { let uri: String; let msgHex: String }
    struct Upgrade: Codable, Hashable { let proof: String; let changed: Bool }
    /// A signed custody link kept on this phone; releaseBundle hands it out once the payment is confirmed.
    struct Signed: Codable { let signed: JSONValue; let digest: String }
    struct Released: Codable { let bundle: JSONValue }

    struct BundleCheck: Codable {
        let report: Report
        let text: String
        let digest: String
        struct Report: Codable {
            let verdict: String
            let reason: String?
            let asOfHeight: Int?
            let output: Output?
            struct Output: Codable { let vout: Int?; let claimedQproofSats: Int?; let standingSats: Int?
                enum CodingKeys: String, CodingKey { case vout, claimedQproofSats = "claimed_qproof_sats", standingSats = "standing_sats" } }
            enum CodingKeys: String, CodingKey { case verdict, reason, asOfHeight = "as_of_height", output }
        }
    }

    /// Chain data for a check, fetched by Swift (see Chain.chainData).
    struct ChainData: Codable {
        struct Inclusion: Codable { let height: Int; let pos: Int; let branch: [String] }
        struct Tx: Codable { let hex: String; let inclusion: Inclusion? }
        let network: String
        let tip: Int
        let roots: [String: String]
        let txs: [String: Tx]
        /// Test networks: the main network's tip and timestamp roots (public calendars attest there).
        struct Anchor: Codable { let tip: Int; let roots: [String: String] }
        var anchor: Anchor? = nil
        /// Main network: every header above the engine's checkpoint, hex, in height order; the engine validates them.
        var headers: [String]? = nil
        /// Main network, blocks before the checkpoint: runs of headers from each such block up to the next pinned
        /// block (the engine's historyRange). The engine checks them against its pinned hashes (issue #2).
        struct HistoryRun: Codable { let start: Int; let headers: [String] }
        var history: [HistoryRun]? = nil
        /// The user's Q-Day, a main-network height; the engine lowers its cutoff to it. Nil: the tip is the cutoff.
        var qday: Int? = nil
    }

    func seedWords(seedHex: String) throws -> [String] { try call("seedWords", ["seedHex": seedHex]) }
    func wordsToSeed(_ words: String) throws -> String { try call("wordsToSeed", ["words": words]) }
    /// Three 1-based word positions to ask back.
    func wordsToCheck(randomHex: String) throws -> [Int] { try call("wordsToCheck", ["randomHex": randomHex]) }
    func identity(seedHex: String) throws -> Identity { try call("identity", ["seedHex": seedHex]) }
    func inspectTx(hex: String, network: BitcoinNetwork) throws -> TxInfo { try call("inspectTx", ["txHex": hex, "network": network.rawValue]) }

    func prepare(txHex: String, vout: Int, network: BitcoinNetwork, seedHex: String, issuedAt: String) throws -> Prepared {
        struct A: Encodable { let txHex: String; let vout: Int; let network: String; let seedHex: String; let issuedAt: String }
        return try call("prepare", A(txHex: txHex, vout: vout, network: network.rawValue, seedHex: seedHex, issuedAt: issuedAt))
    }

    func finish(prepared: Prepared, signature: String, seedHex: String) throws -> Finished {
        struct A: Encodable { let prepared: Prepared; let signature: String; let seedHex: String }
        return try call("finish", A(prepared: prepared, signature: signature, seedHex: seedHex))
    }

    /// `known`: every other receipt this phone holds for the same output; a rival among them counts.
    func checkReceipt(_ receipt: Receipt, txHex: String, chain: ChainData, known: [Receipt]) throws -> ReceiptView {
        struct A: Encodable { let receipt: Receipt; let txHex: String; let chain: ChainData; let known: [Receipt] }
        return try callAsync("checkReceipt", A(receipt: receipt, txHex: txHex, chain: chain, known: known))
    }

    func anchorHeights(_ receipts: [Receipt]) throws -> [Int] { try call("anchorHeights", ["receipts": receipts]) }
    func bundleTxids(_ bundle: JSONValue) throws -> [String] { try call("bundleTxids", ["bundle": bundle]) }

    /// `txid` and `owned` come from this app's own coin list, never from the bundle. Without them the
    /// check is a proof inspection, not a payment check.
    func checkBundle(_ bundle: JSONValue, vout: Int, chain: ChainData, recipientKeyId: String?, txid: String? = nil, owned: [String]? = nil) throws -> BundleCheck {
        struct A: Encodable { let bundle: JSONValue; let vout: Int; let chain: ChainData; let recipientKeyId: String?; let txid: String?; let owned: [String]? }
        return try callAsync("checkBundle", A(bundle: bundle, vout: vout, chain: chain, recipientKeyId: recipientKeyId, txid: txid, owned: owned))
    }

    func signSpend(spendHex: String, seedHex: String, network: BitcoinNetwork, held: [Coin], recipients: [Int: String], issuedAt: String) throws -> Signed {
        struct Proof: Encodable { let type = "B"; let receipt: Receipt }
        struct Held: Encodable { let txid: String; let vout: Int; let value_sats: Int; let qproof_sats: Int; let proof: Proof }
        struct A: Encodable { let spendHex: String; let seedHex: String; let network: String; let held: [Held]; let recipients: [String: String]; let issuedAt: String }
        let heldArgs = held.compactMap { c in c.receipt.map { Held(txid: c.txid, vout: c.vout, value_sats: c.valueSats, qproof_sats: c.valueSats, proof: Proof(receipt: $0)) } }
        let named = Dictionary(uniqueKeysWithValues: recipients.map { (String($0.key), $0.value) })
        return try call("signSpend", A(spendHex: spendHex, seedHex: seedHex, network: network.rawValue, held: heldArgs, recipients: named, issuedAt: issuedAt))
    }

    /// The bundle for the payee, only once the spend is in a block on these headers: the
    /// receipts in it reveal coins' public keys. chain must carry the spend with its Merkle branch.
    /// A bundle released before, for the same spend, released again only once that spend is in a block.
    /// `known` is every other receipt this phone holds for the coins passed on; a rival stops it.
    func releaseStored(_ bundle: JSONValue, txid: String, chain: ChainData, seedHex: String, known: [Receipt]) throws -> JSONValue {
        struct A: Encodable { let bundle: JSONValue; let txid: String; let chain: ChainData; let seedHex: String; let known: [Receipt] }
        let r: Released = try callAsync("releaseStored", A(bundle: bundle, txid: txid, chain: chain, seedHex: seedHex, known: known))
        return r.bundle
    }

    /// The first handover goes through the same checks and rebuilding as a resend.
    func releaseBundle(_ signed: Signed, chain: ChainData, seedHex: String, known: [Receipt]) throws -> JSONValue {
        struct A: Encodable { let signed: JSONValue; let chain: ChainData; let seedHex: String; let known: [Receipt] }
        let r: Released = try callAsync("releaseBundle", A(signed: signed.signed, chain: chain, seedHex: seedHex, known: known))
        return r.bundle
    }

    /// The main-chain heights a bundle's timestamps name, so their headers are fetched before release.
    func bundleAnchorHeights(_ bundle: JSONValue) throws -> [Int] { try call("bundleAnchorHeights", ["bundle": bundle]) }

    /// True only when spendTxid spends the coin and is in a block on the chain data's headers.
    func spendProven(txid: String, vout: Int, spendTxid: String, chain: ChainData) throws -> Bool {
        struct A: Encodable { let txid: String; let vout: Int; let spendTxid: String; let chain: ChainData }
        return try callAsync("spendProven", A(txid: txid, vout: vout, spendTxid: spendTxid, chain: chain))
    }

    func toQrParts(_ text: String, maxData: Int = 800) throws -> [String] {
        struct A: Encodable { let text: String; let maxData: Int }
        return try call("toQrParts", A(text: text, maxData: maxData))
    }
    /// The text back from QR parts; the engine answers null while parts are missing.
    func fromQrParts(_ parts: [String]) throws -> String {
        do { return try call("fromQrParts", ["parts": parts]) } catch { throw Failure.call("Some QR parts are missing. Paste all of them.") }
    }

    func otsBegin(digestHex: String, nonceHex: String) throws -> String {
        struct R: Decodable { let submitHex: String }
        return try call("otsBegin", ["digestHex": digestHex, "nonceHex": nonceHex], as: R.self).submitHex
    }

    func otsAddReply(proof: String?, digestHex: String, nonceHex: String, replyHex: String) throws -> String {
        struct A: Encodable { let proof: String?; let digestHex: String; let nonceHex: String; let replyHex: String }
        return try call("otsAddReply", A(proof: proof, digestHex: digestHex, nonceHex: nonceHex, replyHex: replyHex))
    }

    func otsPending(proof: String) throws -> [Pending] { try call("otsPending", ["proof": proof]) }
    func otsUpgrade(proof: String, msgHex: String, replyHex: String) throws -> Upgrade {
        try call("otsUpgrade", ["proof": proof, "msgHex": msgHex, "replyHex": replyHex])
    }
    func otsHeights(proof: String) throws -> [Int] { try call("otsHeights", ["proof": proof]) }

    func attachAnchor(receipt: Receipt, proof: String, height: Int?) throws -> Receipt {
        struct A: Encodable { let receipt: Receipt; let proof: String; let height: Int? }
        return try call("attachAnchor", A(receipt: receipt, proof: proof, height: height))
    }

    /// The wallet app's backup format: either app's key words open it.
    func backupSeal(seedHex: String, network: BitcoinNetwork, items: [String: String]) throws -> String {
        struct A: Encodable { let seedHex: String; let network: String; let items: [String: String]; let createdAt: String; let nonceHex: String }
        return try call("backupSeal", A(seedHex: seedHex, network: network.rawValue, items: items, createdAt: issuedNow(), nonceHex: Keychain.randomHex(24)))
    }

    func backupOpen(text: String, seedHex: String, network: BitcoinNetwork) throws -> [String: String] {
        try call("backupOpen", ["text": text, "seedHex": seedHex, "network": network.rawValue])
    }
}

/// The signer's own clock, in the format the core accepts (display only; never decides anything).
func issuedNow() -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = TimeZone(identifier: "UTC")
    f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss'Z'"
    return f.string(from: Date())
}
