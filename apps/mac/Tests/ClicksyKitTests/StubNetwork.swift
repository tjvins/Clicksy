import Foundation
@testable import ClicksyKit

/// Fake HTTP at the network boundary: each test session gets its own routes, keyed by a header URLProtocol can see
final class StubURLProtocol: URLProtocol, @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest, Data) -> (Int, Data)

    private static let lock = NSLock()
    nonisolated(unsafe) private static var handlers: [String: Handler] = [:]
    nonisolated(unsafe) private static var logs: [String: [URLRequest]] = [:]

    static func register(_ id: String, _ handler: @escaping Handler) {
        lock.withLock { handlers[id] = handler; logs[id] = [] }
    }

    static func requests(_ id: String) -> [URLRequest] { lock.withLock { logs[id] ?? [] } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let id = request.value(forHTTPHeaderField: "X-Stub-Session") ?? ""
        let body = request.httpBody ?? request.httpBodyStream.map(Self.read) ?? Data()
        var recorded = request
        recorded.httpBody = body
        let handler = Self.lock.withLock { () -> Handler? in
            Self.logs[id, default: []].append(recorded)
            return Self.handlers[id]
        }
        guard let handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let (status, data) = handler(recorded, body)
        if status == -1 {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        // -2: the service was reached but did not answer in time
        if status == -2 {
            client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
            return
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

struct StubNetwork {
    let id = UUID().uuidString
    let session: URLSession

    init(_ handler: @escaping StubURLProtocol.Handler) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        configuration.httpAdditionalHeaders = ["X-Stub-Session": id]
        session = URLSession(configuration: configuration)
        StubURLProtocol.register(id, handler)
    }

    var requests: [URLRequest] { StubURLProtocol.requests(id) }
}

func json(_ object: Any) -> Data {
    try! JSONSerialization.data(withJSONObject: object)
}

func formFields(_ body: Data) -> [String: String] {
    var fields: [String: String] = [:]
    for pair in String(decoding: body, as: UTF8.self).split(separator: "&") {
        let parts = pair.split(separator: "=", maxSplits: 1).map { String($0).removingPercentEncoding ?? "" }
        if parts.count == 2 { fields[parts[0]] = parts[1] }
    }
    return fields
}

/// An unsigned JWT-shaped token carrying an email claim (the app only reads it for display)
func fakeIDToken(email: String) -> String {
    let payload = try! JSONSerialization.data(withJSONObject: ["email": email, "sub": "112233"])
    return "eyJhbGciOiJSUzI1NiJ9.\(payload.base64URLEncoded()).c2ln"
}

let testConfig = ClicksyConfig(toolsURL: URL(string: "https://tools.example.test")!,
                               googleClientID: "1234-abc.apps.googleusercontent.com", pickerAPIKey: "", pickerAppID: "")

let fullScope = "openid email \(GoogleScope.driveFile) \(GoogleScope.driveAppData)"

func tokenReply(refresh: String? = "refresh-1", access: String = "access-1", scope: String = fullScope) -> Data {
    var body: [String: Any] = ["access_token": access, "expires_in": 3600, "id_token": fakeIDToken(email: "owner@studio.test"), "scope": scope]
    if let refresh { body["refresh_token"] = refresh }
    return json(body)
}

func makeKeychain() -> KeychainStore {
    KeychainStore(service: "com.clicksy.tests.\(UUID().uuidString)")
}
