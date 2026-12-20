import Foundation

/// Public identifiers baked into Info.plist at build time; none of them is a secret
public struct phOSConfig: Sendable {
    public let toolsURL: URL
    public let googleClientID: String
    public let pickerAPIKey: String
    public let pickerAppID: String

    public init(toolsURL: URL, googleClientID: String, pickerAPIKey: String, pickerAppID: String) {
        self.toolsURL = toolsURL
        self.googleClientID = googleClientID
        self.pickerAPIKey = pickerAPIKey
        self.pickerAppID = pickerAppID
    }

    /// Nil when the build did not set the values (scripts/build-mac.sh reads CLICKSY_* variables)
    public init?(infoDictionary: [String: Any]) {
        func value(_ key: String) -> String? {
            guard let text = infoDictionary[key] as? String, !text.isEmpty else { return nil }
            return text
        }
        guard let tools = value("phOSToolsURL").flatMap(URL.init(string:)),
              tools.scheme == "https" || tools.host == "localhost",
              let clientID = value("phOSGoogleClientID") else { return nil }
        self.init(toolsURL: tools, googleClientID: clientID,
                  pickerAPIKey: value("phOSPickerAPIKey") ?? "", pickerAppID: value("phOSPickerAppID") ?? "")
    }

    /// Google's installed-app redirect: the client id reversed as a URL scheme
    public var redirectScheme: String {
        googleClientID.split(separator: ".").reversed().joined(separator: ".")
    }

    public var redirectURI: String { "\(redirectScheme):/oauth2redirect" }
}

public enum GoogleScope {
    public static let driveFile = "https://www.googleapis.com/auth/drive.file"
    public static let driveAppData = "https://www.googleapis.com/auth/drive.appdata"
    /// Lists and reads every sheet in the folder the owner chooses (a folder picked under `drive.file` shows none of its files)
    public static let driveReadOnly = "https://www.googleapis.com/auth/drive.readonly"
    /// Writes the changes the owner confirms into their sheets
    public static let spreadsheets = "https://www.googleapis.com/auth/spreadsheets"
    public static let required = [driveFile, driveAppData, driveReadOnly, spreadsheets]
    public static let all = ["openid", "email"] + required
}

public enum GoogleAuthError: Error, Equatable, CustomStringConvertible {
    case cancelled
    case stateMismatch
    case denied(String)
    case missingScopes([String])
    case tokenEndpoint(status: Int, code: String)
    case malformedResponse(String)

    public var description: String {
        switch self {
        case .cancelled: "Sign-in was cancelled"
        case .stateMismatch: "Sign-in response did not match this request. Try again"
        case .denied(let reason): "Google refused sign-in (\(reason))"
        case .missingScopes: "Allow phOS to read your studio folder, update your sheets and keep its settings in your Drive, then try again"
        case .tokenEndpoint(let status, let code): "Google sign-in failed (\(status) \(code)). Try again"
        case .malformedResponse(let detail): "Google sent an unexpected sign-in response: \(detail)"
        }
    }
}

public struct AuthorizationRequest: Sendable {
    public let url: URL
    public let state: String
    public let pkce: PKCE

    public init(config: phOSConfig, pkce: PKCE = .generate(), state: String = randomURLSafeString(byteCount: 16)) {
        var components = URLComponents(string: "https://accounts.google.com/o/oauth2/v2/auth")!
        components.queryItems = [
            .init(name: "client_id", value: config.googleClientID),
            .init(name: "redirect_uri", value: config.redirectURI),
            .init(name: "response_type", value: "code"),
            .init(name: "scope", value: GoogleScope.all.joined(separator: " ")),
            .init(name: "code_challenge", value: pkce.challenge),
            .init(name: "code_challenge_method", value: "S256"),
            .init(name: "state", value: state),
            .init(name: "prompt", value: "consent"),
            .init(name: "access_type", value: "offline"),
        ]
        url = components.url!
        self.state = state
        self.pkce = pkce
    }

    /// Reads the code from Google's redirect, refusing a response to some other request
    public func code(fromRedirect url: URL) throws -> String {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func item(_ name: String) -> String? { items.first { $0.name == name }?.value }
        if let error = item("error") { throw error == "access_denied" ? GoogleAuthError.cancelled : GoogleAuthError.denied(error) }
        guard item("state") == state else { throw GoogleAuthError.stateMismatch }
        guard let code = item("code"), !code.isEmpty else { throw GoogleAuthError.malformedResponse("redirect has no code") }
        return code
    }
}

public struct GoogleTokens: Codable, Sendable, Equatable {
    public var accessToken: String
    public var idToken: String
    public var expiresAt: Date
    public var refreshToken: String?

    public func isFresh(at now: Date) -> Bool { expiresAt.timeIntervalSince(now) > 60 }
}

/// Google's token, refresh and revoke endpoints for an installed app (PKCE, no client secret)
public struct GoogleTokenClient: Sendable {
    let config: phOSConfig
    let session: URLSession

    public init(config: phOSConfig, session: URLSession = .shared) {
        self.config = config
        self.session = session
    }

    public func exchange(code: String, verifier: String, now: Date = Date()) async throws -> GoogleTokens {
        let tokens = try await postToken([
            "grant_type": "authorization_code", "code": code, "code_verifier": verifier,
            "client_id": config.googleClientID, "redirect_uri": config.redirectURI,
        ], now: now)
        guard tokens.refreshToken != nil else { throw GoogleAuthError.malformedResponse("no refresh token") }
        return tokens
    }

    public func refresh(_ refreshToken: String, now: Date = Date()) async throws -> GoogleTokens {
        var tokens = try await postToken(
            ["grant_type": "refresh_token", "refresh_token": refreshToken, "client_id": config.googleClientID], now: now)
        tokens.refreshToken = refreshToken
        return tokens
    }

    /// Revoking the refresh token ends the whole grant, so every access token from it stops working too
    public func revoke(_ token: String) async throws {
        var request = URLRequest(url: URL(string: "https://oauth2.googleapis.com/revoke")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = formEncode(["token": token])
        let (_, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        // 400 invalid_token means the grant is already gone, which is the outcome wanted
        guard (200..<300).contains(status) || status == 400 else {
            throw GoogleAuthError.tokenEndpoint(status: status, code: "revoke")
        }
    }

    private func postToken(_ fields: [String: String], now: Date) async throws -> GoogleTokens {
        var request = URLRequest(url: URL(string: "https://oauth2.googleapis.com/token")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = formEncode(fields)
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let code = (try? JSONDecoder().decode(TokenError.self, from: data))?.error ?? "unknown"
            throw GoogleAuthError.tokenEndpoint(status: status, code: code)
        }
        guard let body = try? JSONDecoder().decode(TokenResponse.self, from: data) else {
            throw GoogleAuthError.malformedResponse("token response is not the expected JSON")
        }
        guard let idToken = body.id_token else { throw GoogleAuthError.malformedResponse("no ID token") }
        let granted = Set((body.scope ?? "").split(separator: " ").map(String.init))
        let missing = GoogleScope.required.filter { !granted.contains($0) }
        guard missing.isEmpty else { throw GoogleAuthError.missingScopes(missing) }
        return GoogleTokens(accessToken: body.access_token, idToken: idToken,
                            expiresAt: now.addingTimeInterval(TimeInterval(body.expires_in)), refreshToken: body.refresh_token)
    }

    private struct TokenResponse: Decodable {
        let access_token: String
        let expires_in: Int
        let id_token: String?
        let refresh_token: String?
        let scope: String?
    }

    private struct TokenError: Decodable { let error: String }
}

func formEncode(_ fields: [String: String]) -> Data {
    var allowed = CharacterSet.alphanumerics
    allowed.insert(charactersIn: "-._~")
    return Data(fields.sorted { $0.key < $1.key }
        .map { "\($0.key)=\($0.value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")" }
        .joined(separator: "&").utf8)
}

/// Display only: the Worker verifies the token's signature; the app just shows whose account is connected
public func emailFromIDToken(_ idToken: String) -> String? {
    let parts = idToken.split(separator: ".")
    guard parts.count == 3, let payload = Data(base64URLEncoded: String(parts[1])),
          let claims = try? JSONSerialization.jsonObject(with: payload) as? [String: Any] else { return nil }
    return claims["email"] as? String
}
