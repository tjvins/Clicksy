import Foundation
import Testing
@testable import ClicksyKit

/// Driven by `pnpm --filter @clicksy/tools eval:jarvis`, which serves the fixture Worker and sets these variables;
/// skipped in every other run. Asks each T6 question through JarvisAssistant on Apple's on-device model
private let evalURL = ProcessInfo.processInfo.environment["CLICKSY_JARVIS_EVAL_URL"].flatMap(URL.init(string:))
private let evalDir = ProcessInfo.processInfo.environment["CLICKSY_JARVIS_EVAL_DIR"].map(URL.init(fileURLWithPath:))

private struct EvalQuestion: Decodable { let id: Int; let question: String; let turns: [AskTurn] }
private struct EvalAnswer: Encodable { let id: Int; let answer: String; let tools: [String] }

@Suite(.serialized) struct JarvisEval {
    @Test(.enabled(if: evalURL != nil && evalDir != nil))
    func answersTheEvaluationQuestionsOnDevice() async throws {
        guard #available(macOS 26, *), let evalURL, let evalDir else { return }
        let questions = try JSONDecoder().decode([EvalQuestion].self, from: Data(contentsOf: evalDir.appending(path: "cases.json")))
        let assistant = JarvisAssistant(tools: ToolsClient(baseURL: evalURL, account: try await connectedAccount(), session: .shared), local: nil)
        var answers: [EvalAnswer] = []
        for item in questions {
            var reset = URLRequest(url: evalURL.appending(path: "eval/case/\(item.id)"))
            reset.httpMethod = "POST"
            _ = try await URLSession.shared.data(for: reset)
            do {
                let reply = try await assistant.answer(question: item.question, turns: item.turns)
                answers.append(EvalAnswer(id: item.id, answer: reply.answer, tools: reply.cards.map { $0.tool }))
            } catch {
                answers.append(EvalAnswer(id: item.id, answer: "(error \(error))", tools: []))
            }
        }
        try JSONEncoder().encode(answers).write(to: evalDir.appending(path: "answers.json"))
    }
}
