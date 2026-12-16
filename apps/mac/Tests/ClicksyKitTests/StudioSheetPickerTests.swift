import Foundation
import Testing
@testable import ClicksyKit

private let config = ClicksyConfig(toolsURL: URL(string: "https://tools.example.dev")!, googleClientID: "123-abc.apps.googleusercontent.com",
                                   pickerAPIKey: "AIzaKey", pickerAppID: "123")

@Suite struct StudioSheetPickerTests {
    @Test func pageURLKeepsTheTokenInTheFragmentOnly() throws {
        let url = StudioSheetPicker.pageURL(config: config, accessToken: "ya29.secret&x=1")
        #expect(url.host() == "tools.example.dev")
        #expect(url.path() == "/picker")
        #expect(url.query() == nil)
        let fragment = try #require(url.fragment(percentEncoded: false))
        let settings = try #require(try JSONSerialization.jsonObject(with: Data(fragment.utf8)) as? [String: String])
        #expect(settings == ["token": "ya29.secret&x=1", "key": "AIzaKey", "appId": "123", "scheme": "com.googleusercontent.apps.123-abc"])
    }

    @Test func readsPickedFilesFromTheRedirect() {
        let json = #"[{"id":"1AbCdEfGhIjK","name":"Studio 2026"},{"id":"2ZyXwVuTsRqP","name":"Payments"}]"#
        let redirect = URL(string: "com.googleusercontent.apps.123-abc:/picked?files=\(json.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!)")!
        #expect(StudioSheetPicker.files(from: redirect) == [PickedFile(id: "1AbCdEfGhIjK", name: "Studio 2026"), PickedFile(id: "2ZyXwVuTsRqP", name: "Payments")])
    }

    @Test func dropsIdsThatAreNotDriveFileIds() {
        let json = #"[{"id":"../../etc","name":"x"},{"id":"short","name":"y"},{"id":"1AbCdEfGhIjK"}]"#
        let redirect = URL(string: "com.googleusercontent.apps.123-abc:/picked?files=\(json.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!)")!
        #expect(StudioSheetPicker.files(from: redirect) == [PickedFile(id: "1AbCdEfGhIjK", name: "Untitled")])
    }

    @Test func cancelOrMalformedRedirectGivesNoFiles() {
        #expect(StudioSheetPicker.files(from: URL(string: "com.googleusercontent.apps.123-abc:/picked?files=%5B%5D")!).isEmpty)
        #expect(StudioSheetPicker.files(from: URL(string: "com.googleusercontent.apps.123-abc:/picked?files=nope")!).isEmpty)
        #expect(StudioSheetPicker.files(from: URL(string: "com.googleusercontent.apps.123-abc:/picked")!).isEmpty)
    }
}
