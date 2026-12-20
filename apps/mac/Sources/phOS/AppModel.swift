import AppKit
import phOSKit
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

    let config: phOSConfig?
    private let account: GoogleAccount?
    private let drive: DriveAppData?
    let tools: ToolsClient?
    /// The encrypted studio copy Full Jarvis answers from (M10); nil when this build cannot keep one
    let local: LocalStudio?

    var connection: Connection = .notConnected
    var settings: StudioSettings?
    var settingsError: String?
    var remapTabs: [String] = []
    /// Reading the folder and recognising its sheets, which can take up to a minute
    var isSettingUp = false
    @ObservationIgnored private var isSetupQueued = false
    @ObservationIgnored private var lastAutomaticSetup: Date?
    var lastSync: Date?
    var syncError: String?
    var isSyncing = false
    var problems = ProblemLog()
    /// Result of a Privacy or Account action, shown in that card
    var privacyNotice: String?
    var isSigningOut = false
    /// Claude and ChatGPT rows for the AI apps card; nil until first loaded
    var aiApps: [AIAppRow]?
    var aiAppsError: String?
    var disconnectingApp: AIAppKind?
    /// The owner's answer to keeping an encrypted copy of the studio data on this Mac
    var localCopyConsent = LocalCopyConsent.current()
    /// When the local copy was last read from Google; nil when there is none
    var copyUpdatedAt: Date?
    var copyError: String?
    var isRefreshingCopy = false
    @ObservationIgnored private var copyRefresher: Task<Void, Never>?
    /// Sign-in restore started at init; the launch sync waits for it
    @ObservationIgnored private var restoring: Task<Void, Never>?
    var firstQuestionAsked = UserDefaults.standard.bool(forKey: "firstQuestionAsked") {
        didSet { UserDefaults.standard.set(firstQuestionAsked, forKey: "firstQuestionAsked") }
    }

    init(config: phOSConfig? = phOSConfig(infoDictionary: Bundle.main.infoDictionary ?? [:])) {
        self.config = config
        guard let config else {
            account = nil
            drive = nil
            tools = nil
            local = nil
            connection = .notConfigured
            return
        }
        let keychain = KeychainStore(service: "com.clicksy.mac")
        let account = GoogleAccount(keychain: keychain, client: GoogleTokenClient(config: config))
        let drive = DriveAppData(account: account)
        self.account = account
        self.drive = drive
        tools = ToolsClient(baseURL: config.toolsURL, account: account)
        local = Self.makeLocalStudio(account: account, drive: drive, keychain: keychain)
        restoring = Task { await restore() }
    }

    var isConnected: Bool { if case .connected = connection { true } else { false } }

    private static func makeLocalStudio(account: GoogleAccount, drive: DriveAppData, keychain: KeychainStore) -> LocalStudio? {
        guard let copyFile = try? EncryptedCache<StudioCopy>.defaultFile("studio-copy.bin"),
              let queueFile = try? EncryptedCache<[ActivityRow]>.defaultFile("activity-queue.bin") else { return nil }
        return LocalStudio(makeEngine: { try StudioEngine.bundled() },
                           store: EncryptedCache(file: copyFile, keychain: keychain, keyAccount: "studio-copy-key"),
                           queue: ActivityQueue(store: EncryptedCache(file: queueFile, keychain: keychain, keyAccount: "activity-queue-key")),
                           reader: GoogleSheetsReader(account: account), drive: drive)
    }

    var checklist: SetupChecklist {
        let state: ConnectionState = if case .connected(let email) = connection { .connected(email: email) } else { .notConnected }
        return SetupChecklist(connection: state, settings: settings, firstQuestionAsked: firstQuestionAsked, remapNeeded: !remapTabs.isEmpty,
                              localCopy: localCopyConsent)
    }

    private func restore() async {
        guard let account else { return }
        do {
            if case .connected(let email) = try await account.state() {
                connection = .connected(email: email)
                guard await hasCurrentScopes(account) else { return }
                await loadSettings()
                await loadLocalCopyState()
            }
        } catch {
            connection = .failed("phOS couldn't read its sign-in from the Keychain: \(error)")
        }
    }

    static let reconnectForFolder = "phOS now reads your whole studio folder. Connect Google Drive again and allow it"

    /// A sign-in from before folder reading lacks the new scopes, and Google repeats the old grant on every refresh, so the
    /// owner is asked to connect again instead of every call failing. Offline, the saved sign-in is kept as it is
    private func hasCurrentScopes(_ account: GoogleAccount) async -> Bool {
        do {
            _ = try await account.currentTokens()
        } catch GoogleAuthError.missingScopes {
            connection = .failed(Self.reconnectForFolder)
            return false
        } catch {
            return true
        }
        return true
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
        // Rows for answers already given are sent while the sign-in still works; the copy and queue go next
        await flushActivity()
        // The studio WhatsApp number is unlinked while the sign-in still works, so no session outlives the studio's access
        let whatsappWarning = await beforeDisconnect?()
        do {
            try await account.disconnect()
            resetAfterDisconnect()
            await wipeLocalCopy()
            if let whatsappWarning { connection = .failed(whatsappWarning) }
        } catch let error as DisconnectError {
            resetAfterDisconnect()
            await wipeLocalCopy()
            connection = .failed(error.description)
        } catch {
            connection = .failed("phOS couldn't remove its sign-in from the Keychain: \(error)")
        }
    }

    private func forgetSignIn() async {
        guard let account else { return }
        do {
            try await account.forget()
            resetAfterDisconnect()
            await wipeLocalCopy()
            privacyNotice = "You signed out everywhere, so this Mac was signed out too. Connect Google Drive to use phOS again"
        } catch {
            connection = .failed("phOS couldn't remove its sign-in from the Keychain: \(error)")
        }
    }

    private func resetAfterDisconnect() {
        connection = .notConnected
        settings = nil
        remapTabs = []
        lastSync = nil
        syncError = nil
        settingsError = nil
        aiApps = nil
        aiAppsError = nil
        copyRefresher?.cancel()
        copyRefresher = nil
        onDisconnect?()
    }

    /// Clears what other features hold for this account (cache, transcript, reminders)
    var onDisconnect: (() -> Void)?
    /// Runs before the sign-in is removed; returns a warning for the owner when something could not be undone
    @ObservationIgnored var beforeDisconnect: (() async -> String?)?

    /// For the folder Picker page only; Drive reads go through the Tools service
    func accessToken() async -> String? {
        do {
            return try await account?.currentTokens().accessToken
        } catch GoogleAuthError.missingScopes {
            connection = .failed(Self.reconnectForFolder)
            return nil
        } catch {
            connection = .failed("phOS couldn't refresh your Google sign-in. Disconnect and connect again. \(error)")
            return nil
        }
    }

    // MARK: AI apps

    /// The address owners paste into Claude or ChatGPT as a custom connector
    var connectorURL: URL? { config?.toolsURL.appending(path: "mcp") }

    func loadAIApps() async {
        guard let tools, isConnected else { return }
        do {
            aiApps = AIAppRow.rows(from: try await tools.aiApps())
            aiAppsError = nil
        } catch {
            problems.record(error, area: "ai apps")
            aiAppsError = "phOS couldn't check your AI apps. \(ErrorCopy(error).message)"
        }
    }

    func disconnectAIApp(_ kind: AIAppKind) async {
        guard let tools, disconnectingApp == nil else { return }
        disconnectingApp = kind
        defer { disconnectingApp = nil }
        do {
            try await tools.disconnectAIApp(kind)
        } catch {
            problems.record(error, area: "ai apps")
            aiAppsError = "phOS couldn't disconnect \(kind.title), so it still has access. \(ErrorCopy(error).message)"
            return
        }
        await loadAIApps()
    }

    // MARK: Privacy and account

    /// Records the cutoff first, so ID tokens on other Macs and every MCP grant stop working; only then revokes Google
    /// and clears this Mac. If the service can't be reached nothing is cleared, and the owner is told it did not happen
    func signOutEverywhere() async {
        guard let tools, isConnected, !isSigningOut else { return }
        isSigningOut = true
        defer { isSigningOut = false }
        do {
            try await tools.signOutEverywhere()
        } catch {
            problems.record(error, area: "sign out everywhere")
            privacyNotice = "phOS couldn't sign out everywhere, so nothing was changed. \(ErrorCopy(error).message)"
            return
        }
        await disconnect()
        if case .failed(let message) = connection {
            privacyNotice = "Signed out on every Mac and AI app. \(message)"
        } else {
            privacyNotice = "Signed out on every Mac and AI app. Connect Google Drive to use phOS again"
        }
    }

    /// Revokes Google when connected, then removes the cache, history, Keychain items and preferences, and checks they are gone
    func removeAllData() async {
        if isConnected { await disconnect() } else { onDisconnect?() }
        let revokeWarning: String? = if case .failed(let message) = connection { message } else { nil }
        let bundleID = Bundle.main.bundleIdentifier ?? "com.clicksy.mac"
        do {
            let data = ThisMacData(keychain: KeychainStore(service: "com.clicksy.mac"), folder: try ThisMacData.folder(), defaultsSuite: bundleID)
            try data.remove()
            guard try data.isEmpty() else { throw CacheError.unreadable("some phOS data is still on this Mac") }
            // Objects in memory would write settings back on their next change, so the app quits on a clean slate
            let alert = NSAlert()
            alert.messageText = "All phOS data was removed from this Mac"
            alert.informativeText = [revokeWarning, "Your studio data is still in Google Sheets. phOS will now quit."]
                .compactMap { $0 }.joined(separator: "\n\n")
            alert.runModal()
            NSApp.terminate(nil)
        } catch {
            privacyNotice = "phOS couldn't remove everything from this Mac: \(error)"
        }
    }

    func openActivityLog() async {
        guard let drive else { return }
        do {
            guard let url = try await drive.activitySheetURL() else {
                privacyNotice = "No activity yet. The log starts with your first question"
                return
            }
            NSWorkspace.shared.open(url)
        } catch {
            problems.record(error, area: "activity log")
            privacyNotice = "phOS couldn't find your activity sheet in Google Drive. \(ErrorCopy(error).message)"
        }
    }

    // MARK: Studio folder and setup

    func loadSettings() async {
        guard let drive else { return }
        do {
            let data = try await drive.read(settingsFileName)
            settings = try data.map { try JSONDecoder().decode(StudioSettings.self, from: $0) } ?? StudioSettings()
            settingsError = nil
        } catch {
            settingsError = "phOS couldn't load your setup from Google Drive. \(error)"
        }
    }

    /// Refused until the saved settings have loaded, so a failed read is never overwritten
    func chooseFolder(_ folder: PickedFile) async {
        guard var updated = settings else { return }
        updated.folder = folder
        updated.pickedFiles = []
        updated.skippedFiles = nil
        updated.tabsNotRead = nil
        updated.documents = nil
        updated.mappingConfirmedAt = nil
        do {
            try await saveSettings(updated)
        } catch {
            settingsError = "phOS couldn't save your folder to Google Drive. \(error)"
            return
        }
        await setUpFromFolder(force: true)
    }

    /// Lists the folder's Google Sheets and, when they changed since the last setup (or `force`), has the service recognise
    /// every tab and saves that setup with no review. Runs on choosing the folder, at launch, on Sync now and when a sheet's
    /// columns changed
    func setUpFromFolder(force: Bool) async {
        guard let tools, let drive, let folder = settings?.folder else { return }
        // A folder chosen while another setup runs is set up straight after it, never dropped
        guard !isSettingUp else {
            if force { isSetupQueued = true }
            return
        }
        isSettingUp = true
        defer {
            isSettingUp = false
            if isSetupQueued {
                isSetupQueued = false
                Task { await self.setUpFromFolder(force: true) }
            }
        }
        do {
            let listing = try await tools.folderSheets(folderId: folder.id)
            guard var updated = settings, updated.folder?.id == folder.id else { return }
            let sheets = updated.sheetsToRead(from: listing.sheets)
            updated.folder = listing.folder
            updated.skippedFiles = sheets.skipped + listing.skipped
            guard !sheets.read.isEmpty || !listing.documents.isEmpty else {
                updated.pickedFiles = []
                updated.documents = nil
                updated.mappingConfirmedAt = nil
                try await saveSettings(updated)
                settingsError = "There are no Google Sheets or documents in \(listing.folder.name) yet. Add your studio files to it, then press Sync now"
                return
            }
            guard force || updated.needsSetup(for: sheets.read, documents: listing.documents) else {
                if updated != settings { try await saveSettings(updated) }
                return
            }
            // Same sheets, new document list: the saved profile only gets the documents, with no sheet recognition
            if !force, !updated.needsSetup(for: sheets.read, documents: updated.documents ?? []), let saved = try await drive.read(mappingFileName) {
                try await drive.write(mappingFileName, data: MappingReview.replacingDocuments(in: saved, with: listing.documents))
                updated.documents = listing.documents
                try await saveSettings(updated)
                return
            }
            // A folder of documents only needs no sheet recognition
            let response = sheets.read.isEmpty ? nil : try await tools.suggestMapping(spreadsheetIds: sheets.read.map(\.id))
            let setup = try MappingReview.automaticProfile(from: response, documents: listing.documents, timezone: TimeZone.current.identifier)
            // The owner may have chosen another folder while this one was read; that folder's setup runs next
            guard settings?.folder?.id == folder.id else { return }
            try await drive.write(mappingFileName, data: setup.profile)
            updated.pickedFiles = sheets.read
            updated.documents = listing.documents
            updated.tabsNotRead = setup.tabsNotRead
            updated.mappingConfirmedAt = Date()
            try await saveSettings(updated)
            remapTabs = []
            startCopyRefresher()
            // The copy holds the old setup, so it is read again now rather than at the next 15-minute refresh
            Task { await self.refreshLocalCopy(force: false) }
        } catch MappingReviewError.nothingSelected {
            settingsError = "phOS found no tables with a header row in the sheets in \(folder.name), and no documents"
        } catch {
            problems.record(error, area: "setup")
            if let error = error as? ToolsError { noteError(error) }
            settingsError = "phOS couldn't read your studio folder. \(ErrorCopy(error).message)"
        }
    }

    private func saveSettings(_ updated: StudioSettings) async throws {
        guard let drive else { return }
        try await drive.write(settingsFileName, data: JSONEncoder().encode(updated))
        settings = updated
        settingsError = nil
    }

    // MARK: Local studio copy (M10)

    var isLocalCopyOn: Bool { localCopyConsent == .on }

    /// The setup step and the Privacy & Security switch. Off deletes the copy and the activity queue at once
    func setLocalCopy(_ isOn: Bool) async {
        let consent: LocalCopyConsent = isOn ? .on : .off
        consent.save()
        localCopyConsent = consent
        if isOn {
            startCopyRefresher()
            await refreshLocalCopy(force: true)
        } else {
            copyRefresher?.cancel()
            copyRefresher = nil
            await flushActivity()
            await wipeLocalCopy()
        }
    }

    /// Reads the mapped tabs straight from Google into the encrypted copy; unchanged spreadsheets are skipped unless `force`
    func refreshLocalCopy(force: Bool) async {
        guard let local, isLocalCopyOn, isConnected, settings?.mappingConfirmedAt != nil else { return }
        isRefreshingCopy = true
        defer { isRefreshingCopy = false }
        do {
            copyUpdatedAt = try await local.refresh(force: force).updatedAt
            copyError = nil
            await flushActivity()
        } catch ToolsError.offline {
            // Offline is when the copy is needed; it stays as it was and its age is shown with each answer
            copyError = nil
        } catch {
            problems.record(error, area: "studio copy")
            if let error = error as? ToolsError { noteError(error) }
            copyError = "phOS couldn't update the copy on this Mac. \(ErrorCopy(error).message)"
        }
    }

    /// Every 15 minutes while connected and allowed; a run while offline changes nothing
    private func startCopyRefresher() {
        guard copyRefresher == nil, isLocalCopyOn, local != nil else { return }
        copyRefresher = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15 * 60))
                guard !Task.isCancelled else { return }
                await self?.refreshLocalCopy(force: false)
            }
        }
    }

    /// Reads the saved copy's time at launch, so the first answer can show it before any refresh
    func loadLocalCopyState() async {
        guard let local, isLocalCopyOn else { return }
        do {
            copyUpdatedAt = try await local.current()?.updatedAt
        } catch {
            problems.record(error, area: "studio copy")
            copyError = String(describing: error)
        }
    }

    private func wipeLocalCopy() async {
        guard let local else { return }
        do {
            try await local.wipe()
            copyUpdatedAt = nil
            copyError = nil
        } catch {
            copyError = "phOS couldn't remove the studio copy from this Mac: \(error)"
        }
    }

    /// Sends activity rows for answers worked out on this Mac, oldest first; offline they wait for the next try
    func flushActivity() async {
        guard let local, let tools, isConnected else { return }
        do {
            try await local.flushActivity { rows in
                do {
                    try await tools.appendActivity(rows)
                } catch let error as ToolsError where error.code == "INVALID_INPUT" {
                    // The service refuses the whole batch for one bad row, so each row is sent alone and only a refused
                    // one is dropped rather than blocking every later row
                    for row in rows {
                        do {
                            try await tools.appendActivity([row])
                        } catch let refused as ToolsError where refused.code == "INVALID_INPUT" {
                            await MainActor.run { self.problems.record(refused, area: "activity") }
                        }
                    }
                }
            }
        } catch ToolsError.offline {
            return
        } catch {
            problems.record(error, area: "activity")
        }
    }

    // MARK: Sync

    /// Reload Google data: re-reads every mapped tab now (the service skips its short-lived copy, and this Mac's copy is
    /// read again in full) and flags any tab whose columns changed
    func syncNow() async {
        guard let tools, isConnected, !isSyncing else { return }
        isSyncing = true
        defer { isSyncing = false }
        // Sheets added to or removed from the folder are set up before the reload reads them
        await setUpFromFolder(force: false)
        // The copy reads alongside the report, so Reload costs one wait, not two
        async let copy: Void = refreshLocalCopy(force: true)
        do {
            let report = try await tools.runTool("getDataQualityReport", isReload: true)
            noteResult(report.result)
            lastSync = report.syncedAt
            syncError = nil
            await onSync?()
        } catch let error as ToolsError {
            problems.record(error, area: "sync")
            noteError(error)
            syncError = error.description
        } catch {
            problems.record(error, area: "sync")
            syncError = String(describing: error)
        }
        await copy
    }

    /// Every launch reloads Google data once the saved sign-in is back; skipped until a folder is chosen
    func syncAfterLaunch() async {
        await restoring?.value
        // A chosen folder is always re-checked; a setup from before folders keeps working on its saved sheets
        guard let settings, settings.folder != nil || (!settings.pickedFiles.isEmpty && settings.mappingConfirmedAt != nil) else { return }
        startCopyRefresher()
        await syncNow()
    }

    /// Runs after a successful sync (briefing and reminders refresh)
    var onSync: (() async -> Void)?

    func noteResult(_ result: JSONValue) {
        let tabs = tabsNeedingRemap(in: result)
        if result["kind"]?.string == "needs_remap" || result["needsRemap"] != nil { remapTabs = tabs }
        if !tabs.isEmpty { setUpAgain() }
    }

    /// A sheet's columns changed: phOS reads the folder again by itself, never asking the owner to map anything. At most once
    /// in 10 minutes, so a sheet that still does not match after a fresh setup never sets up again and again
    private func setUpAgain() {
        guard !isSettingUp, settings?.folder != nil else { return }
        if let last = lastAutomaticSetup, Date().timeIntervalSince(last) < 10 * 60 { return }
        lastAutomaticSetup = Date()
        Task { await self.setUpFromFolder(force: true) }
    }

    func noteError(_ error: ToolsError) {
        // Signed out everywhere from another Mac: drop this Mac's sign-in too, so a later refresh can't bring it back
        if error.code == "SIGNED_OUT", isConnected {
            Task { await forgetSignIn() }
            return
        }
        guard error.needsMappingReview else { return }
        if remapTabs.isEmpty { remapTabs = ["your sheets"] }
        setUpAgain()
    }
}
