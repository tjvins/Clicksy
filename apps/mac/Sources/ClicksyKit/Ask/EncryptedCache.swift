import CryptoKit
import Foundation

/// What Clicksy shows when offline: the last answers and the last briefing, each with its synced time
public struct CachedState: Codable, Sendable, Equatable {
    public var conversation = Conversation()
    public var briefing: ToolResponse?

    public init(conversation: Conversation = Conversation(), briefing: ToolResponse? = nil) {
        self.conversation = conversation
        self.briefing = briefing
    }
}

public enum CacheError: Error, Equatable, CustomStringConvertible {
    case unreadable(String)

    public var description: String {
        switch self {
        case .unreadable(let reason): "Clicksy's saved answers on this Mac could not be read (\(reason)); they were cleared"
        }
    }
}

/// AES-GCM encrypted file in the app container; the key lives in the Keychain (ARCHITECTURE section 1)
public struct EncryptedCache: Sendable {
    static let keyAccount = "cache-key"

    let file: URL
    let keychain: KeychainStore

    public init(file: URL, keychain: KeychainStore) {
        self.file = file
        self.keychain = keychain
    }

    public static func defaultFile() throws -> URL {
        let folder = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appending(path: "Clicksy", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: "cache.bin")
    }

    /// Nil when nothing is cached. A file that fails to decrypt (tampered, or its key is gone) is removed and reported
    public func load() throws -> CachedState? {
        guard let sealed = try? Data(contentsOf: file) else { return nil }
        do {
            guard let keyData = try keychain.data(for: Self.keyAccount) else { throw CacheError.unreadable("its key is missing") }
            let plain = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: SymmetricKey(data: keyData))
            return try JSONDecoder().decode(CachedState.self, from: plain)
        } catch {
            try? FileManager.default.removeItem(at: file)
            throw error as? CacheError ?? CacheError.unreadable("\(type(of: error))")
        }
    }

    public func save(_ state: CachedState) throws {
        let plain = try JSONEncoder().encode(state)
        guard let sealed = try AES.GCM.seal(plain, using: try key()).combined else {
            throw CacheError.unreadable("encryption produced no output")
        }
        try sealed.write(to: file, options: [.atomic, .completeFileProtection])
    }

    /// Removes the file and its key, so nothing cached can be read again
    public func wipe() throws {
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        try keychain.delete(Self.keyAccount)
    }

    private func key() throws -> SymmetricKey {
        if let stored = try keychain.data(for: Self.keyAccount) { return SymmetricKey(data: stored) }
        let key = SymmetricKey(size: .bits256)
        try keychain.set(key.withUnsafeBytes { Data($0) }, for: Self.keyAccount)
        return key
    }
}
