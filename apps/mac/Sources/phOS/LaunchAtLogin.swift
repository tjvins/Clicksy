import ServiceManagement

/// Login item for the app itself through SMAppService; macOS keeps the registration across logouts
enum LaunchAtLogin {
    static var isEnabled: Bool {
        SMAppService.mainApp.status == .enabled
    }

    /// Registered, but the owner must still allow it in System Settings > Login Items
    static var needsApproval: Bool {
        SMAppService.mainApp.status == .requiresApproval
    }

    static func setEnabled(_ enabled: Bool) throws {
        guard enabled else {
            try SMAppService.mainApp.unregister()
            return
        }
        if !needsApproval { try SMAppService.mainApp.register() }
        if needsApproval { SMAppService.openSystemSettingsLoginItems() }
    }
}
