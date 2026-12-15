import Foundation
import Security

/// Holds the 32-byte Q-Proof key seed. This device only, readable only while unlocked, never in backups.
/// The app holds no Bitcoin keys at all; this seed is the only secret it has.
enum Keychain {
    private static let service = "app.qproof.shadow-key"
    private static let account = "seed"

    static func randomHex(_ count: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: count)
        precondition(SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess, "No secure randomness")
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    /// True unless the Keychain says there is no such item, so a key that can't be read right now still counts.
    static func hasSeed() -> Bool {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service, kSecAttrAccount as String: account]
        return SecItemCopyMatching(query as CFDictionary, nil) != errSecItemNotFound
    }

    /// Never replaces a key this phone already has.
    static func saveSeed(_ hex: String) throws {
        if hasSeed() {
            if seed()?.lowercased() == hex.lowercased() { return }
            throw AppError("This phone already has a Q-Proof key, so this one was not saved.")
        }
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                   kSecAttrService as String: service, kSecAttrAccount as String: account]
        var add = base
        add[kSecValueData as String] = Data(hex.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    /// How the stored key reads back. Only a definitive answer counts as unusable: the Keychain returns it and it isn't
    /// a 64-hex key. Any other failure (a locked phone, a Keychain error) may pass, and that key is never replaced.
    enum Stored: Equatable { case none, works(String), unusable, unsure }

    static func stored() -> Stored {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service, kSecAttrAccount as String: account,
                                    kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var item: CFTypeRef?
        switch SecItemCopyMatching(query as CFDictionary, &item) {
        case errSecItemNotFound: return .none
        case errSecSuccess:
            guard let data = item as? Data, !data.isEmpty else { return .unsure }   // no bytes came back: nothing to judge
            guard let hex = String(data: data, encoding: .utf8)?.lowercased(),
                  hex.count == 64, hex.allSatisfy({ "0123456789abcdef".contains($0) }) else { return .unusable }
            return .works(hex)
        default: return .unsure
        }
    }

    /// Only for a stored key that is definitively unusable (see AppModel.restoreAfterFailedStart). The old value is
    /// first kept under an account of its own (checked), then the item is updated in place (one atomic SecItemUpdate,
    /// never delete-then-add).
    static func replaceUnusableSeed(_ hex: String) throws {
        guard stored() == .unusable else { throw AppError("The saved key couldn't be read. Unlock the phone and try again.") }
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                   kSecAttrService as String: service, kSecAttrAccount as String: account]
        var read = base
        read[kSecReturnData as String] = true
        read[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        // The old value is kept first, under an account of its own; if that can't be done, nothing changes.
        guard SecItemCopyMatching(read as CFDictionary, &item) == errSecSuccess, let old = item as? Data else {
            throw AppError("The saved key couldn't be read. Unlock the phone and try again.")
        }
        let prev: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                   kSecAttrAccount as String: account + ".prev." + UUID().uuidString]
        var add = prev
        add[kSecValueData as String] = old
        add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let kept = SecItemAdd(add as CFDictionary, nil)
        guard kept == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(kept)) }
        let status = SecItemUpdate(base as CFDictionary, [kSecValueData as String: Data(hex.utf8)] as CFDictionary)
        guard status == errSecSuccess else {
            SecItemDelete(prev as CFDictionary)   // the key is unchanged, so this attempt's copy isn't needed
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
    }

    static func seed() -> String? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service, kSecAttrAccount as String: account,
                                    kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    static func deleteSeed() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(query as CFDictionary)
    }

    // MARK: Coins key

    private static let coinsService = "app.qproof.coins-key"

    /// The 32-byte key, as hex, that the engine seals the coin files with. Kept apart from the Q-Proof seed, on this
    /// device only, readable only while unlocked, never in backups. Created only when a file is written (create: true).
    static func coinsKey(create: Bool) -> String? {
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                   kSecAttrService as String: coinsService, kSecAttrAccount as String: "seal-v2"]
        var read = base
        read[kSecReturnData as String] = true
        read[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(read as CFDictionary, &item)
        if status == errSecSuccess, let data = item as? Data, data.count == 32 { return data.map { String(format: "%02x", $0) }.joined() }
        // Only the Keychain's own "no such item" allows a new key; a locked phone or any other error never replaces one.
        guard create, status == errSecItemNotFound else { return nil }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, 32, &bytes) == errSecSuccess else { return nil }
        var add = base
        add[kSecValueData as String] = Data(bytes)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess ? bytes.map { String(format: "%02x", $0) }.joined() : nil
    }
}
