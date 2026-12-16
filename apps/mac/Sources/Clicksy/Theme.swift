import SwiftUI

/// Tokens from docs/DESIGN.md section 1. Neutrals use macOS semantic colours so dark appearance works
enum Theme {
    static let accent = Color(red: 0x4F / 255, green: 0x46 / 255, blue: 0xE5 / 255)
    static let accentSoft = adaptive(light: 0xEEF0FF, dark: 0x2E2A5C)
    static let accentSoftText = adaptive(light: 0x3730A3, dark: 0xC7C4FF)
    static let neutralPill = Color(nsColor: .quaternaryLabelColor).opacity(0.5)
    static let border = Color(nsColor: .separatorColor)
    static let headerTint = Color(nsColor: .quaternarySystemFill)
    static let card = Color(nsColor: .controlBackgroundColor)
    static let successSoft = adaptive(light: 0xECFDF5, dark: 0x0F3B2C)
    static let successText = adaptive(light: 0x047857, dark: 0x6EE7B7)
    static let warningSoft = adaptive(light: 0xFFFBEB, dark: 0x3D2E0A)
    static let warningText = adaptive(light: 0x92400E, dark: 0xFCD34D)
    static let danger = adaptive(light: 0xB91C1C, dark: 0xF87171)

    private static func adaptive(light: Int, dark: Int) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let hex = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
                           blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
}
