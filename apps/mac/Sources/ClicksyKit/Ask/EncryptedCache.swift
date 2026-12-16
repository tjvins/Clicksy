import CryptoKit
import Foundation

/// What Clicksy keeps on this Mac for offline use: only the last briefing. Questions and answers are never saved,
/// so each opening of Clicksy starts a fresh conversation (owner decision, S1 2026-12-16)
public struct CachedState: Codable, Sendable, Equatable {
    public var briefing: ToolResponse?

    public init(briefing: ToolResponse? = nil) {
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

/// AES-GCM encrypted file in the app container; its key lives in the Keychain (ARCHITECTURE section 1). Each file has
/// its own key, so wiping one (the briefing on disconnect, the studio copy when switched off) leaves the others readable
public struct EncryptedCache<State: Codable & Sendable>: Sendable {
    let file: URL
    let keychain: KeychainStore
    let keyAccount: String

    public init(file: URL, keychain: KeychainStore, keyAccount: String = "cache-key") {
        self.file = file
        self.keychain = keychain
        self.keyAccount = keyAccount
    }

    /// `name` inside Application Support/Clicksy, which "Remove all Clicksy data" deletes as a whole
    public static func defaultFile(_ name: String = "cache.bin") throws -> URL {
        let folder = try ThisMacData.folder()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: name)
    }

    public var exists: Bool { FileManager.default.fileExists(atPath: file.path) }

    /// Nil when nothing is cached. A file that fails to decrypt (tampered, or its key is gone) is removed and reported
    public func load() throws -> State? {
        guard let sealed = try? Data(contentsOf: file) else { return nil }
        do {
            guard let keyData = try keychain.data(for: keyAccount) else { throw CacheError.unreadable("its key is missing") }
            let plain = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: SymmetricKey(data: keyData))
            return try JSONDecoder().decode(State.self, from: plain)
        } catch {
            try? FileManager.default.removeItem(at: file)
            throw error as? CacheError ?? CacheError.unreadable("\(type(of: error))")
        }
    }

    public func save(_ state: State) throws {
        let plain = try JSONEncoder().encode(state)
        guard let sealed = try AES.GCM.seal(plain, using: try key()).combined else {
            throw CacheError.unreadable("encryption produced no output")
        }
        try sealed.write(to: file, options: [.atomic, .completeFileProtection])
    }

    /// Removes the file and its key, so nothing cached can be read again
    public func wipe() throws {
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        try keychain.delete(keyAccount)
    }

    private func key() throws -> SymmetricKey {
        if let stored = try keychain.data(for: keyAccount) { return SymmetricKey(data: stored) }
        let key = SymmetricKey(size: .bits256)
        try keychain.set(key.withUnsafeBytes { Data($0) }, for: keyAccount)
        return key
    }
}
