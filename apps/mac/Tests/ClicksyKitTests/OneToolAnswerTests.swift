import Foundation
import Testing
@testable import ClicksyKit

private struct FigureCheck: Decodable {
    let id: Int
    let name: String
    let input: [String: JSONValue]
    let figures: [[String]]
}

private struct FigureChecks: Decodable { let figureChecks: [FigureCheck] }

/// The evaluation's match: lower case, spaces and commas ignored (services/tools/eval/questions.ts)
private func normalised(_ text: String) -> String {
    text.lowercased().filter { !$0.isWhitespace && $0 != "," }
}

/// Full Jarvis answers a one-tool question with a sentence made from the card, never a second model turn (M10). These
/// run every T6 question through the tool the evaluation expects and check the sentence carries the expected figures
@Suite(.serialized) struct OneToolAnswerTests {
    /// #23 asks which bookings have no package value: only the data-quality tool names them, not getPendingPayments
    private static let knownMisses: Set<Int> = [23]

    @Test func everyOneToolAnswerCarriesTheFiguresTheEvaluationExpects() async throws {
        let cases = try ParityCases.load()
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "../../build/parity-cases.json").standardized
        let checks = try JSONDecoder().decode(FigureChecks.self, from: Data(contentsOf: file)).figureChecks
        let local = try await makeLocalStudio(google: FakeGoogleSheets(cases: cases), folder: try temporaryFolder(), now: cases.date)
        try await local.refresh(force: true)

        #expect(checks.count > 40)
        for check in checks where !Self.knownMisses.contains(check.id) {
            let sentence = AnswerSentence.make(for: try await local.run(check.name, input: check.input, nonce: cases.nonce).card)
            for forms in check.figures {
                #expect(forms.contains { normalised(sentence).contains(normalised($0)) }, "#\(check.id) \(check.name) is missing \(forms): \(sentence)")
            }
        }
    }
}
