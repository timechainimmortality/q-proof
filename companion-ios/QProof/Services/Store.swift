import Foundation
import JavaScriptCore

/// Coins and receipts, one file per network in Application Support. Each file is sealed by the Q-Proof engine
/// (AES-256-GCM-SIV with a key commitment, the same code as on Android) under a key kept in the Keychain (this
/// device only, never in backups), and iOS also encrypts it while the phone is locked. Receipts reveal a coin's public key, so they never leave the phone except in the user's own backup
/// (encrypted by the engine with the Q-Proof key) or when they share a spent coin's proof on purpose.
struct Store {
    private static let dir: URL = {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    private func file(_ name: String) -> URL {
        var url = Self.dir.appending(path: name)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true // the user's own encrypted backup is the one copy that leaves
        try? url.setResourceValues(values)
        return url
    }

    struct Settings: Codable, Hashable {
        var network: BitcoinNetwork = .signet
        /// A custom Esplora server per network; empty means the default for that network.
        var chainServers: [String: String] = [:]
        var publishFingerprints = false
        /// The user's Q-Day, a main-network block height: no commitment timestamped after it gains standing. Nil: none.
        var qdayHeight: Int? = nil
        /// True: the Q-Proof key isn't kept on this phone; the user enters the 24 key words when it's needed.
        var keyFromWords: Bool? = nil
        /// The key's public code, kept when the key itself isn't (keyFromWords). Public, safe to store.
        var savedIdentity: Engine.Identity? = nil
        /// True: Face ID, Touch ID or the passcode each time the app opens.
        var lockOnOpen: Bool? = nil

        func server(for network: BitcoinNetwork) -> URL {
            if let s = chainServers[network.rawValue], !s.isEmpty, let url = URL(string: s) { return url }
            return network.defaultServer
        }
    }

    func loadSettings() -> Settings {
        guard let data = try? Data(contentsOf: file("settings.json")),
              let s = try? JSONDecoder().decode(Settings.self, from: data) else { return Settings() }
        return s
    }

    func save(settings: Settings) {
        guard let data = try? JSONEncoder().encode(settings) else { return }
        try? data.write(to: file("settings.json"), options: [.atomic, .completeFileProtection])
    }

    /// Nil when the file is there but can't be read: then nothing may be written over it (see AppModel.persist).
    func loadCoins(_ network: BitcoinNetwork) -> [Coin]? {
        let data: Data
        do { data = try Data(contentsOf: file("coins-\(network.rawValue).json")) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return [] }
        catch { return nil }
        guard let plain = Self.open(data, network) else { return nil }
        return try? JSONDecoder().decode([Coin].self, from: plain)
    }

    // MARK: Sealed coin files

    /// Marks a sealed file. A file written before sealing began has no mark; it is read once as it is and
    /// sealed by the next save.
    private static let magic = Data("QPC2:".utf8)

    private static func seal(_ plain: Data, _ network: BitcoinNetwork) -> Data? {
        guard let key = Keychain.coinsKey(create: true),
              let sealed = CoinSealer.shared.call("coinsSeal", ["keyHex": key, "network": network.rawValue,
                                                                 "text": String(decoding: plain, as: UTF8.self),
                                                                 "randomHex": Keychain.randomHex(44)]) else { return nil }
        return Data(sealed.utf8)
    }

    /// Nil when a sealed file can't be opened (no key, a wrong key, or a changed file): then it counts as unreadable.
    private static func open(_ data: Data, _ network: BitcoinNetwork) -> Data? {
        guard data.starts(with: magic) else { return data }
        guard let key = Keychain.coinsKey(create: false),
              let plain = CoinSealer.shared.call("coinsOpen", ["keyHex": key, "network": network.rawValue,
                                                               "sealed": String(decoding: data, as: UTF8.self)]) else { return nil }
        return Data(plain.utf8)
    }

    /// The shadow public keys named by every receipt on this phone, on every network. A file that exists but can't be
    /// read throws, so a failed read is never taken for "no receipts".
    func receiptKeys() throws -> Set<String> {
        var keys = Set<String>()
        for network in BitcoinNetwork.allCases {
            guard let coins = loadCoins(network) else {
                throw AppError("Q-Proof couldn't read the receipts stored on this phone, so nothing was changed. Try again.")
            }
            keys.formUnion(coins.compactMap { $0.receipt?.claim.qproofKey })
        }
        return keys
    }

    /// False when the receipts couldn't be written; the old file is then left as it was.
    @discardableResult
    func save(coins: [Coin], network: BitcoinNetwork) -> Bool {
        guard let plain = try? JSONEncoder().encode(coins), let data = Self.seal(plain, network) else { return false }
        do { try data.write(to: file("coins-\(network.rawValue).json"), options: [.atomic, .completeFileProtection]) }
        catch { return false }
        return true
    }
}

/// Its own copy of the Q-Proof engine, called synchronously, for sealing and opening coin files only. The cipher is
/// the engine's, so iOS and Android seal with the same code and neither depends on the platform's own cryptography.
final class CoinSealer: @unchecked Sendable {
    static let shared = CoinSealer()
    private let lock = NSLock()
    private var function: JSValue?   // keeps its JSContext alive

    /// The engine's answer as text, or nil when it failed (no engine, a wrong key, a changed file).
    func call(_ name: String, _ args: [String: String]) -> String? {
        lock.lock(); defer { lock.unlock() }
        if function == nil {
            guard let url = Bundle.main.url(forResource: "qproof-engine", withExtension: "js"),
                  let source = try? String(contentsOf: url, encoding: .utf8),
                  let context = JSContext() else { return nil }
            context.evaluateScript(source, withSourceURL: url)
            guard let fn = context.objectForKeyedSubscript("QProofEngine")?.objectForKeyedSubscript("call"),
                  !fn.isUndefined else { return nil }
            function = fn
        }
        guard let json = try? JSONSerialization.data(withJSONObject: args),
              let out = function?.call(withArguments: [name, String(decoding: json, as: UTF8.self)])?.toString(),
              let answer = try? JSONSerialization.jsonObject(with: Data(out.utf8)) as? [String: Any],
              answer["ok"] as? Bool == true, let value = answer["value"] as? String else { return nil }
        return value
    }
}
