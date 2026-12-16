import Foundation
import Security

public struct KeychainError: Error, CustomStringConvertible {
    public let operation: String
    public let account: String
    public let status: OSStatus

    public var description: String {
        let reason = SecCopyErrorMessageString(status, nil) as String? ?? "unknown"
        return "Keychain \(operation) failed for account \(account): \(status) (\(reason))"
    }
}

/// Generic-password items for one service. Items are this-device-only and readable after first unlock,
/// so the refresh token never syncs through iCloud Keychain
public struct KeychainStore: Sendable {
    public let service: String

    public init(service: String) {
        self.service = service
    }

    public func set(_ data: Data, for account: String) throws {
        let update: [String: Any] = [kSecValueData as String: data]
        let status = SecItemUpdate(query(for: account) as CFDictionary, update as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else {
            throw KeychainError(operation: "update", account: account, status: status)
        }
        var item = query(for: account)
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(item as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw KeychainError(operation: "add", account: account, status: addStatus)
        }
    }

    public func data(for account: String) throws -> Data? {
        var search = query(for: account)
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else {
            throw KeychainError(operation: "read", account: account, status: status)
        }
        return result as? Data
    }

    public func delete(_ account: String) throws {
        let status = SecItemDelete(query(for: account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError(operation: "delete", account: account, status: status)
        }
    }

    /// Every item of this service, whatever its account: used by "Remove all Clicksy data from this Mac"
    /// The file-based macOS keychain deletes one match per call, so this repeats until none is left
    public func deleteAll() throws {
        let match = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary
        for _ in 0..<1000 {
            let status = SecItemDelete(match)
            if status == errSecItemNotFound { return }
            guard status == errSecSuccess else { throw KeychainError(operation: "delete all", account: "*", status: status) }
        }
        throw KeychainError(operation: "delete all", account: "*", status: errSecDuplicateItem)
    }

    public func isEmpty() throws -> Bool {
        let search: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecMatchLimit as String: kSecMatchLimitOne]
        let status = SecItemCopyMatching(search as CFDictionary, nil)
        if status == errSecItemNotFound { return true }
        guard status == errSecSuccess else { throw KeychainError(operation: "count", account: "*", status: status) }
        return false
    }

    private func query(for account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }
}
