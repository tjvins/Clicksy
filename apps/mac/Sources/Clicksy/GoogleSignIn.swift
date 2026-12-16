import AppKit
import AuthenticationServices
import ClicksyKit

/// Google sign-in and Google Picker in the system browser sheet, which holds the owner's Google session; the password never passes through Clicksy
@MainActor
enum GoogleSignIn {
    private static var current: (session: ASWebAuthenticationSession, anchor: PresentationAnchor)?

    static func run(url: URL, callbackScheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            // @Sendable keeps the handler off the main actor: AuthenticationServices calls it on a background queue
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { @Sendable redirect, error in
                Task { @MainActor in current = nil }
                if let redirect { return continuation.resume(returning: redirect) }
                if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    return continuation.resume(throwing: GoogleAuthError.cancelled)
                }
                continuation.resume(throwing: GoogleAuthError.denied(error?.localizedDescription ?? "no response"))
            }
            let anchor = PresentationAnchor()
            session.presentationContextProvider = anchor
            session.prefersEphemeralWebBrowserSession = false
            current = (session, anchor)
            NSApp.activate()
            if !session.start() {
                current = nil
                continuation.resume(throwing: GoogleAuthError.denied("the sign-in window could not open"))
            }
        }
    }

    final class PresentationAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
            MainActor.assumeIsolated { NSApp.keyWindow ?? NSApp.windows.first { $0.isVisible } ?? NSWindow() }
        }
    }
}
