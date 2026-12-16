import Foundation
import Testing
@testable import ClicksyKit

@Suite(.serialized) struct KeychainStoreTests {
    let store = KeychainStore(service: "com.clicksy.tests.\(UUID().uuidString)")

    @Test func returnsNilForMissingItem() throws {
        #expect(try store.data(for: "absent") == nil)
    }

    @Test func storesAndReadsBack() throws {
        defer { try? store.delete("token") }
        try store.set(Data("first".utf8), for: "token")
        #expect(try store.data(for: "token") == Data("first".utf8))
    }

    @Test func overwritesExistingItem() throws {
        defer { try? store.delete("token") }
        try store.set(Data("first".utf8), for: "token")
        try store.set(Data("second".utf8), for: "token")
        #expect(try store.data(for: "token") == Data("second".utf8))
    }

    @Test func deleteRemovesItemAndToleratesMissing() throws {
        try store.set(Data("x".utf8), for: "token")
        try store.delete("token")
        #expect(try store.data(for: "token") == nil)
        try store.delete("token")
    }

    @Test func accountsAreIndependent() throws {
        defer { try? store.delete("a"); try? store.delete("b") }
        try store.set(Data("1".utf8), for: "a")
        try store.set(Data("2".utf8), for: "b")
        try store.delete("a")
        #expect(try store.data(for: "b") == Data("2".utf8))
    }
}
