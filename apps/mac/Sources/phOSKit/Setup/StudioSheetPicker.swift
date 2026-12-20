import Foundation

/// Google Picker runs on the Tools service's `/picker` page in the system sign-in browser, which holds the owner's
/// Google session; the page returns the chosen folder to `<redirect scheme>:/picked?files=<JSON>` as a one-item list
public enum StudioSheetPicker {
    /// Settings go in the fragment, which browsers never send to a server, so the Google token stays on this Mac and in the browser
    public static func pageURL(config: phOSConfig, accessToken: String) -> URL {
        let settings: [String: String] = [
            "token": accessToken, "key": config.pickerAPIKey, "appId": config.pickerAppID, "scheme": config.redirectScheme,
        ]
        let json = (try? JSONSerialization.data(withJSONObject: settings, options: .sortedKeys)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        var components = URLComponents(url: config.toolsURL.appending(path: "picker"), resolvingAgainstBaseURL: false)
        components?.percentEncodedFragment = json.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
        guard let url = components?.url else { preconditionFailure("picker URL could not be built from \(config.toolsURL)") }
        return url
    }

    /// Picks from the page's redirect; anything that is not a plain Drive file id is dropped, names are capped
    public static func files(from redirect: URL) -> [PickedFile] {
        guard let json = URLComponents(url: redirect, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "files" })?.value,
              let items = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]] else { return [] }
        return items.compactMap { item in
            guard let id = item["id"] as? String, id.range(of: #"^[A-Za-z0-9_-]{10,200}$"#, options: .regularExpression) != nil else { return nil }
            return PickedFile(id: id, name: String((item["name"] as? String ?? "Untitled").prefix(200)))
        }
    }
}
