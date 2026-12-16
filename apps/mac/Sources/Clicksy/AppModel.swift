import AppKit
import ClicksyKit
import Foundation
import Observation

/// App-wide state the menu, settings and talk panel share. Every figure shown comes from the Tools service
@MainActor
@Observable
final class AppModel {
    enum Connection: Equatable {
        case notConfigured
        case notConnected
        case waitingForSignIn
        case connected(email: String)
        case failed(String)
    }

    let config: ClicksyConfig?
    private let account: GoogleAccount?
    private let drive: DriveAppData?
    let tools: ToolsClient?

    var connection: Connection = .notConnected
    var settings: StudioSettings?
    var settingsError: String?
    var remapTabs: [String] = []
    var lastSync: Date?
    var syncError: String?
    var isSyncing = false
    var firstQuestionAsked = UserDefaults.standard.bool(forKey: "firstQuestionAsked") {
        didSet { UserDefaults.standard.set(firstQuestionAsked, forKey: "firstQuestionAsked") }
    }

    init(config: ClicksyConfig? = ClicksyConfig(infoDictionary: Bundle.main.infoDictionary ?? [:])) {
        self.config = config
        guard let config else {
            account = nil
            drive = nil
            tools = nil
            connection = .notConfigured
            return
        }
        let account = GoogleAccount(keychain: KeychainStore(service: "com.clicksy.mac"), client: GoogleTokenClient(config: config))
        self.account = account
        drive = DriveAppData(account: account)
        tools = ToolsClient(baseURL: config.toolsURL, account: account)
        Task { await restore() }
    }

    var isConnected: Bool { if case .connected = connection { true } else { false } }

    var checklist: SetupChecklist {
        let state: ConnectionState = if case .connected(let email) = connection { .connected(email: email) } else { .notConnected }
        return SetupChecklist(connection: state, settings: settings, firstQuestionAsked: firstQuestionAsked, remapNeeded: !remapTabs.isEmpty)
    }

    private func restore() async {
        guard let account else { return }
        do {
            if case .connected(let email) = try await account.state() {
                connection = .connected(email: email)
                await loadSettings()
            }
        } catch {
            connection = .failed("Clicksy couldn't read its sign-in from the Keychain: \(error)")
        }
    }

    // MARK: Google connection

    func connect() async {
        guard let config, let account else { return }
        connection = .waitingForSignIn
        do {
            let request = AuthorizationRequest(config: config)
            let redirect = try await GoogleSignIn.run(url: request.url, callbackScheme: config.redirectScheme)
            let code = try request.code(fromRedirect: redirect)
            if case .connected(let email) = try await account.connect(code: code, verifier: request.pkce.verifier) {
                connection = .connected(email: email)
            }
            await loadSettings()
        } catch GoogleAuthError.cancelled {
            connection = .notConnected
        } catch {
            connection = .failed(String(describing: error))
        }
    }

    func disconnect() async {
        guard let account else { return }
        do {
            try await account.disconnect()
            resetAfterDisconnect()
        } catch let error as DisconnectError {
            resetAfterDisconnect()
            connection = .failed(error.description)
        } catch {
            connection = .failed("Clicksy couldn't remove its sign-in from the Keychain: \(error)")
        }
    }

    private func resetAfterDisconnect() {
        connection = .notConnected
        settings = nil
        remapTabs = []
        lastSync = nil
        syncError = nil
        settingsError = nil
        onDisconnect?()
    }

    /// Clears what other features hold for this account (cache, transcript, reminders)
    var onDisconnect: (() -> Void)?

    /// For the Picker page only; Drive reads go through the Tools service
    func accessToken() async -> String? {
        do {
            return try await account?.currentTokens().accessToken
        } catch {
            connection = .failed("Clicksy couldn't refresh your Google sign-in. Disconnect and connect again. \(error)")
            return nil
        }
    }

    // MARK: Picked files and mapping

    func loadSettings() async {
        guard let drive else { return }
        do {
            let data = try await drive.read(settingsFileName)
            settings = try data.map { try JSONDecoder().decode(StudioSettings.self, from: $0) } ?? StudioSettings()
            settingsError = nil
        } catch {
            settingsError = "Clicksy couldn't load your setup from Google Drive. \(error)"
        }
    }

    /// Refused until the saved list has loaded, so a failed read can never be overwritten with only the new files
    func addPickedFiles(_ files: [PickedFile]) async {
        guard var updated = settings else { return }
        let before = updated.pickedFiles.count
        updated.add(files)
        if updated.pickedFiles.count > StudioSettings.maxPickedFiles {
            settingsError = "Clicksy reads up to \(StudioSettings.maxPickedFiles) sheets. Pick fewer, or combine tabs into one sheet"
            return
        }
        guard updated.pickedFiles.count > before else { return }
        // New sheets are not in the confirmed mapping until the owner reviews them
        updated.mappingConfirmedAt = nil
        do {
            try await saveSettings(updated)
        } catch {
            settingsError = "Clicksy couldn't save your picked sheets to Google Drive. \(error)"
        }
    }

    func suggestMapping() async throws -> [TabReview] {
        guard let tools, let files = settings?.pickedFiles, !files.isEmpty else { return [] }
        return MappingReview.tabs(from: try await tools.suggestMapping(spreadsheetIds: files.map(\.id)))
    }

    /// Throws on any failed write, so the review stays open with the error instead of reporting a confirmation that was not saved
    func confirmMapping(_ tabs: [TabReview]) async throws {
        guard let drive, var updated = settings else { return }
        let profile = try MappingReview.profile(from: tabs, timezone: TimeZone.current.identifier)
        try await drive.write(mappingFileName, data: profile)
        updated.mappingConfirmedAt = Date()
        try await saveSettings(updated)
        remapTabs = []
    }

    private func saveSettings(_ updated: StudioSettings) async throws {
        guard let drive else { return }
        try await drive.write(settingsFileName, data: JSONEncoder().encode(updated))
        settings = updated
        settingsError = nil
    }

    // MARK: Sync

    /// Reload Google data: re-reads every mapped tab and flags any whose columns changed
    func syncNow() async {
        guard let tools, isConnected, !isSyncing else { return }
        isSyncing = true
        defer { isSyncing = false }
        do {
            let report = try await tools.runTool("getDataQualityReport")
            noteResult(report.result)
            lastSync = report.syncedAt
            syncError = nil
            await onSync?()
        } catch let error as ToolsError {
            noteError(error)
            syncError = error.description
        } catch {
            syncError = String(describing: error)
        }
    }

    /// Runs after a successful sync (briefing and reminders refresh)
    var onSync: (() async -> Void)?

    func noteResult(_ result: JSONValue) {
        let tabs = tabsNeedingRemap(in: result)
        if result["kind"]?.string == "needs_remap" || result["needsRemap"] != nil { remapTabs = tabs }
    }

    func noteError(_ error: ToolsError) {
        if error.needsMappingReview, remapTabs.isEmpty { remapTabs = ["your sheets"] }
    }
}
