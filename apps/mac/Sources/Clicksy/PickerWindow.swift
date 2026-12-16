import AppKit
import ClicksyKit
import WebKit

/// Google Picker in a web view. With `drive.file`, the files the owner picks here become the only ones Clicksy can open.
/// The page is loaded with the Tools service as its origin so the Picker API key can be restricted to it (proven in S1)
@MainActor
final class PickerWindow: NSObject, WKScriptMessageHandler, WKNavigationDelegate, NSWindowDelegate {
    private var window: NSWindow?
    private var completion: (([PickedFile]) -> Void)?
    private var pageURL: URL?

    var isOpen: Bool { window != nil }

    func show(config: ClicksyConfig, accessToken: String, completion: @escaping ([PickedFile]) -> Void) {
        if let window {
            window.makeKeyAndOrderFront(nil)
            return
        }
        self.completion = completion
        let controller = WKUserContentController()
        controller.add(WeakHandler(self), name: "picked")
        let configuration = WKWebViewConfiguration()
        configuration.userContentController = controller
        configuration.websiteDataStore = .nonPersistent()
        let webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 900, height: 620), configuration: configuration)
        webView.navigationDelegate = self
        #if DEBUG
        webView.isInspectable = true
        #endif
        pageURL = config.toolsURL
        webView.loadHTMLString(Self.page(config: config, accessToken: accessToken), baseURL: config.toolsURL)

        let window = NSWindow(contentRect: webView.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Pick your studio sheets"
        window.contentView = webView
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        self.window = window
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
    }

    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated {
            let files = (message.body as? [[String: Any]] ?? []).compactMap { item -> PickedFile? in
                guard let id = item["id"] as? String, id.range(of: #"^[A-Za-z0-9_-]{10,200}$"#, options: .regularExpression) != nil else { return nil }
                return PickedFile(id: id, name: String((item["name"] as? String ?? "Untitled").prefix(200)))
            }
            finish(files)
        }
    }

    /// The page holds the owner's access token, so it may only load Google's Picker frames, never another site
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == "about" || pageURL.map({ Self.isPage(url, of: $0) }) == true { return .allow }
        let host = url.host() ?? ""
        let isGoogle = url.scheme == "https" && Self.googleHosts.contains { host == $0 || host.hasSuffix(".\($0)") }
        return isGoogle ? .allow : .cancel
    }

    /// WebKit reports the base URL with a trailing slash, so compare origin and an empty or root path rather than the exact URL
    static func isPage(_ url: URL, of pageURL: URL) -> Bool {
        origin(of: url) == origin(of: pageURL) && (url.path().isEmpty || url.path() == "/") && url.query() == nil
    }

    private static let googleHosts = ["google.com", "googleapis.com", "gstatic.com", "googleusercontent.com"]

    func windowWillClose(_ notification: Notification) {
        finish([])
    }

    private func finish(_ files: [PickedFile]) {
        guard let completion else { return }
        self.completion = nil
        completion(files)
        window?.close()
        window = nil
    }

    /// Scheme, host and port only: the Picker compares this with the page origin
    static func origin(of url: URL) -> String {
        let port = url.port.map { ":\($0)" } ?? ""
        return "\(url.scheme ?? "https")://\(url.host() ?? "")\(port)"
    }

    /// Values are JSON-encoded into the script, so no token or key can break out of its string
    private static func page(config: ClicksyConfig, accessToken: String) -> String {
        let values = (try? JSONSerialization.data(withJSONObject: [
            "token": accessToken, "key": config.pickerAPIKey, "appId": config.pickerAppID, "origin": Self.origin(of: config.toolsURL),
        ])).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        return """
        <!doctype html><html><head><meta charset="utf-8">
        <style>body{font:13px -apple-system;margin:0;display:flex;align-items:center;justify-content:center;height:100vh;color:#5F6368}</style>
        </head><body><p id="status">Opening Google Picker…</p>
        <script>
        const cfg = \(values);
        function fail(text){ document.getElementById('status').textContent = 'Google Picker did not open: ' + text; }
        window.addEventListener('error', function(e){ fail(e.message || 'script error'); });
        window.addEventListener('unhandledrejection', function(e){ fail(String(e.reason)); });
        setTimeout(function(){ if (!document.querySelector('iframe')) fail('no response from Google after 20 seconds'); }, 20000);
        function done(docs){ window.webkit.messageHandlers.picked.postMessage(docs); }
        // Not named `open`: a global `open` replaces window.open, which Google's loader calls
        function openPicker(){
          try { build(); } catch (e) { fail(e.message || String(e)); }
        }
        function build(){
          const view = new google.picker.DocsView(google.picker.ViewId.SPREADSHEETS).setIncludeFolders(true).setSelectFolderEnabled(false);
          new google.picker.PickerBuilder()
            .addView(view).enableFeature(google.picker.Feature.MULTISELECT_ENABLED)
            .setOAuthToken(cfg.token).setDeveloperKey(cfg.key).setAppId(cfg.appId).setOrigin(cfg.origin)
            .setCallback(function(data){
              if (data.action === google.picker.Action.PICKED) done(data.docs.map(function(d){ return {id: d.id, name: d.name}; }));
              if (data.action === google.picker.Action.CANCEL) done([]);
            }).build().setVisible(true);
        }
        </script>
        <script src="https://apis.google.com/js/api.js" onload="gapi.load('picker', openPicker)"
          onerror="document.getElementById('status').textContent='Google Picker could not load. Check your connection and try again.'"></script>
        </body></html>
        """
    }
}

/// WKUserContentController retains its handlers; this breaks the cycle with the window owner
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: (any WKScriptMessageHandler)?

    init(_ target: any WKScriptMessageHandler) { self.target = target }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}
