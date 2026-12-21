import Foundation

/// A greeting, thanks or goodbye with nothing else in it. It needs no sheet, so phOS answers it on the Mac,
/// and it ends a voice conversation instead of reopening the microphone. Whole phrases are matched, not single
/// words, so "how are you" is small talk while "how are payments looking" or "how much" still go to the sheets:
/// any word left over once the phrases are taken out makes it a question
public enum SmallTalk: Equatable, Sendable {
    case greeting, thanks, goodbye

    private static let phrases: [(String, SmallTalk)] = [
        ("hi", .greeting), ("hii", .greeting), ("hello", .greeting), ("hey", .greeting), ("namaste", .greeting),
        ("good morning", .greeting), ("good afternoon", .greeting), ("good evening", .greeting),
        ("how are you", .greeting), ("how are you doing", .greeting), ("how are things", .greeting),
        ("how is it going", .greeting), ("how's it going", .greeting), ("how is everything", .greeting),
        ("how do you do", .greeting), ("what's up", .greeting), ("whats up", .greeting),
        ("vanakkam", .greeting), ("eppadi irukeenga", .greeting), ("eppadi irukka", .greeting), ("nalla irukken", .greeting),
        ("nice to meet you", .greeting), ("i'm good", .greeting), ("i'm fine", .greeting), ("i am good", .greeting),
        ("i am fine", .greeting), ("doing well", .greeting),
        ("thank you", .thanks), ("thanks", .thanks), ("thankyou", .thanks), ("thx", .thanks), ("thanks a lot", .thanks),
        ("no thanks", .thanks), ("nandri", .thanks), ("romba nandri", .thanks), ("thank you so much", .thanks), ("thank you very much", .thanks),
        ("bye", .goodbye), ("bye-bye", .goodbye), ("bye bye", .goodbye), ("goodbye", .goodbye), ("see you", .goodbye),
        ("see you later", .goodbye), ("that's all", .goodbye), ("thats all", .goodbye), ("that is all", .goodbye),
        ("that's it", .goodbye), ("for now", .goodbye), ("ok", .goodbye), ("okay", .goodbye), ("alright", .goodbye),
        ("got it", .goodbye), ("done", .goodbye), ("nothing else", .goodbye), ("cool", .goodbye), ("great", .goodbye),
        ("stop", .goodbye), ("seri", .goodbye), ("sari", .goodbye), ("poitu varen", .goodbye), ("apram pesalam", .goodbye),
        ("avlo dhaan", .goodbye), ("vera onnum illa", .goodbye),
    ].sorted { $0.0.count > $1.0.count }
    /// Words allowed around the phrases ("hey phOS", "and how are you", "oh okay", "doing today")
    private static let fillers: Set<String> = ["phos", "and", "so", "oh", "well", "too", "also", "again", "today", "there"]

    public static func classify(_ text: String) -> SmallTalk? {
        var remaining = " " + words(of: text).joined(separator: " ") + " "
        var found: [SmallTalk] = []
        // Longest first, so "thank you so much" is taken whole rather than leaving "so much" behind
        for (phrase, kind) in phrases {
            while remaining.contains(" \(phrase) ") {
                remaining = remaining.replacingOccurrences(of: " \(phrase) ", with: " ")
                found.append(kind)
            }
        }
        let leftover = remaining.split(separator: " ").map(String.init)
        guard !found.isEmpty, leftover.allSatisfy(fillers.contains) else { return nil }
        if found.contains(.thanks) { return .thanks }
        if found.contains(.goodbye) { return .goodbye }
        return .greeting
    }

    private static func words(of text: String) -> [String] {
        text.lowercased()
            .replacingOccurrences(of: "\u{2019}", with: "'")
            .components(separatedBy: CharacterSet.letters.union(CharacterSet(charactersIn: "'-")).inverted)
            .filter { !$0.isEmpty }
    }

    /// Thanks or goodbye closes a voice conversation; a greeting does not, so "hi" keeps phOS listening
    public var endsConversation: Bool { self != .greeting }

    public var reply: String {
        switch self {
        case .greeting: "Hi! I'm good. Press Talk and ask me about your bookings, payments or deliveries"
        case .thanks: "You're welcome"
        case .goodbye: "Okay. Press Talk when you need me"
        }
    }
}
