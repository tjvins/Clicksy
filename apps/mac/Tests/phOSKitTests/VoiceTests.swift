import Foundation
import Testing
@testable import phOSKit

@Suite struct SpokenRupeesTests {
    @Test(arguments: [
        (34_500_000, "three lakh forty-five thousand rupees"),
        (2_000_000, "twenty thousand rupees"),
        (100, "one rupee"),
        (16_000_050, "one lakh sixty thousand rupees and fifty paise"),
        (1_250_000_000, "one crore twenty-five lakh rupees"),
        (50, "fifty paise"),
        (0, "zero rupees"),
        (-500_000, "minus five thousand rupees"),
        (11_234_500, "one lakh twelve thousand three hundred forty-five rupees"),
    ])
    func saysAmountsInLakhAndThousand(paise: Int, expected: String) {
        #expect(SpokenRupees.words(paise: paise) == expected)
    }
}

@Suite struct SpeechTextTests {
    @Test func replacesEveryRupeeAmountInAnAnswer() {
        #expect(SpeechText.prepare("Rahul owes ₹1,60,000 and Priya ₹20,000.50.")
                == "Rahul owes one lakh sixty thousand rupees and Priya twenty thousand rupees and fifty paise.")
    }

    @Test func leavesOtherNumbersAlone() {
        #expect(SpeechText.prepare("3 shoots on 17 Dec") == "3 shoots on 17 Dec")
    }
}

@Suite struct SpeakingVoiceTests {
    typealias Candidate = SpeakingVoice.Candidate
    // Taken from a real Mac's voice list
    let compactMaleIndian = Candidate(identifier: "com.apple.voice.compact.en-IN.Rishi", language: "en-IN", isFemale: false, quality: 1)
    let compactFemaleIndian = Candidate(identifier: "com.apple.voice.compact.en-IN.Sangeeta", language: "en-IN", isFemale: true, quality: 1)
    let premiumFemaleIndian = Candidate(identifier: "com.apple.voice.Tara.premium", language: "en-IN", isFemale: true, quality: 2)
    let premiumFemaleBritish = Candidate(identifier: "com.apple.ttsbundle.gryphon_Martha_en-GB_premium", language: "en-GB", isFemale: true, quality: 2)
    let siriFemaleBritish = Candidate(identifier: "com.apple.siri.natural.Martha", language: "en-GB", isFemale: true, quality: 3)
    let enhancedMaleBritish = Candidate(identifier: "com.apple.voice.enhanced.en-GB.Oliver", language: "en-GB", isFemale: false, quality: 2)
    let premiumFemaleAmerican = Candidate(identifier: "com.apple.voice.premium.en-US.Zoe", language: "en-US", isFemale: true, quality: 3)

    @Test func prefersIndianFemaleOverBritishAtTheSameQuality() {
        let all = [compactMaleIndian, premiumFemaleIndian, premiumFemaleBritish, enhancedMaleBritish]
        #expect(SpeakingVoice.choose(from: all) == premiumFemaleIndian)
    }

    @Test func prefersABetterBritishVoiceOverACompactIndianOne() {
        #expect(SpeakingVoice.choose(from: [compactFemaleIndian, premiumFemaleBritish]) == premiumFemaleBritish)
    }

    @Test func neverPicksSiriMaleOrOtherAccents() {
        #expect(SpeakingVoice.choose(from: [siriFemaleBritish, compactMaleIndian, enhancedMaleBritish, premiumFemaleAmerican]) == nil)
    }

    @Test func fallsBackToACompactFemaleVoice() {
        #expect(SpeakingVoice.choose(from: [compactMaleIndian, compactFemaleIndian]) == compactFemaleIndian)
    }
}

@Suite struct ChosenReadingVoiceTests {
    typealias Candidate = SpeakingVoice.Candidate
    let tara = Candidate(identifier: "com.apple.voice.Tara.premium", name: "Tara", language: "en-IN", isFemale: true, quality: 3)
    let rishi = Candidate(identifier: "com.apple.voice.compact.en-IN.Rishi", name: "Rishi", language: "en-IN", isFemale: false, quality: 1)
    let martha = Candidate(identifier: "com.apple.ttsbundle.gryphon_Martha_en-GB_premium", name: "Voice 1", language: "en-GB", isFemale: true, quality: 3)
    let zarvox = Candidate(identifier: "com.apple.speech.synthesis.voice.Zarvox", name: "Zarvox", language: "en-US", isFemale: false, quality: 1)
    let siri = Candidate(identifier: "com.apple.siri.natural.Riya", name: "Voice 1", language: "en-IN", isFemale: true, quality: 3)

    @Test func usesTheOwnersVoiceEvenWhenMale() {
        #expect(SpeakingVoice.choose(from: [tara, rishi], preferred: rishi.identifier) == rishi)
    }

    @Test func fallsBackToAutomaticWhenTheChosenVoiceIsRemoved() {
        #expect(SpeakingVoice.choose(from: [tara, rishi], preferred: "com.apple.voice.premium.en-IN.Gone") == tara)
    }

    @Test func neverOffersSilentSiriOrNoveltyVoices() {
        #expect(SpeakingVoice.selectable(from: [zarvox, siri, martha, rishi, tara]) == [tara, rishi, martha])
    }

    @Test func namesPremiumVoicesAppleCallsVoice1() {
        #expect(martha.title == "Martha, female, Premium")
        #expect(rishi.title == "Rishi, male")
    }
}

@Suite struct EndOfSpeechDetectorTests {
    let start = Date(timeIntervalSince1970: 0)

    @Test func finishesAfterSilenceFollowingWords() {
        var detector = EndOfSpeechDetector(silence: 1.2)
        detector.heard("who owes", at: start)
        #expect(!detector.isFinished(at: start.addingTimeInterval(1.0)))
        detector.heard("who owes money", at: start.addingTimeInterval(1.0))
        #expect(!detector.isFinished(at: start.addingTimeInterval(2.0)))
        #expect(detector.isFinished(at: start.addingTimeInterval(2.3)))
    }

    @Test func waitsForTheFirstWordsUntilTheNoSpeechTimeout() {
        var detector = EndOfSpeechDetector(silence: 1.2, noSpeechTimeout: 8)
        detector.started(at: start)
        #expect(!detector.isFinished(at: start.addingTimeInterval(5)))
        #expect(detector.isFinished(at: start.addingTimeInterval(8)))
    }
}

@Suite struct BargeInDetectorTests {
    @Test func needsSustainedSpeechNotOneClick() {
        var detector = BargeInDetector(thresholdDecibels: -32, requiredBuffers: 3)
        let results = [-10, -50, -20, -20, -20].map { detector.feed(decibels: Float($0)) }
        #expect(results == [false, false, false, false, true])
    }

    @Test func measuresLevelInDecibels() {
        let samples: [Float] = Array(repeating: 0.1, count: 100)
        let level = samples.withUnsafeBufferPointer(BargeInDetector.decibels)
        #expect(abs(level - -20) < 0.01)
    }
}

@Suite struct SmallTalkTests {
    @Test(arguments: [
        ("Thank you", SmallTalk.thanks), ("thanks phOS", .thanks), ("Thank you so much.", .thanks),
        ("Hi", .greeting), ("Hello phOS", .greeting), ("Good morning", .greeting), ("hey", .greeting),
        ("Bye", .goodbye), ("Okay, that's all", .goodbye), ("ok got it", .goodbye), ("bye-bye", .goodbye),
        ("that\u{2019}s all for now, thanks", .thanks),
        ("Vanakkam phOS", .greeting), ("romba nandri", .thanks), ("seri, avlo dhaan", .goodbye), ("poitu varen", .goodbye),
        ("Hi and how are you", .greeting), ("Hey phOS, how are you doing today?", .greeting),
        ("Hello, how's it going", .greeting), ("what's up", .greeting), ("I'm good, thank you", .thanks),
        ("Nice to meet you", .greeting), ("see you later", .goodbye), ("no thanks, that's it", .thanks),
    ])
    func recognisesSmallTalkWithNothingElse(text: String, expected: SmallTalk) {
        #expect(SmallTalk.classify(text) == expected)
    }

    @Test func thanksAndGoodbyeEndTheConversationButGreetingsDoNot() {
        #expect(SmallTalk.classify("Thank you.")?.endsConversation == true)
        #expect(SmallTalk.classify("bye phOS")?.endsConversation == true)
        #expect(SmallTalk.classify("Hello phOS")?.endsConversation == false)
    }

    @Test(arguments: [
        "Hi, what's due today", "Thanks, and who paid this week", "hello which albums are pending",
        "Okay show me overdue payments", "", "you", "good", "no",
        "how much", "How are payments looking", "how are you doing on deliveries", "What's up with the Sharma album",
        "seri, Sharma balance evlo", "vanakkam, naalaiku enna shoot irukku", "nandri, yaaru pay pannanga",
    ])
    func leavesRealQuestionsForTheSheets(text: String) {
        #expect(SmallTalk.classify(text) == nil)
    }
}
