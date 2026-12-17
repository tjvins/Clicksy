import Foundation

/// Rupee amounts as an Indian owner says them: "three lakh forty-five thousand rupees" (PRD 3.2)
public enum SpokenRupees {
    public static func words(paise: Int) -> String {
        let sign = paise < 0 ? "minus " : ""
        let rupees = Int(paise.magnitude / 100)
        let remainder = Int(paise.magnitude % 100)
        let rupeeWords = rupees == 0 && remainder > 0 ? "" : "\(indianWords(rupees)) rupee\(rupees == 1 ? "" : "s")"
        guard remainder > 0 else { return sign + rupeeWords }
        let paiseWords = "\(indianWords(remainder)) paise"
        return sign + (rupeeWords.isEmpty ? paiseWords : "\(rupeeWords) and \(paiseWords)")
    }

    /// Crore, lakh, thousand, hundred: 34,50,000 -> "thirty-four lakh fifty thousand"
    public static func indianWords(_ number: Int) -> String {
        guard number > 0 else { return "zero" }
        var parts: [String] = []
        var rest = number
        for (size, name) in [(10_000_000, "crore"), (100_000, "lakh"), (1000, "thousand"), (100, "hundred")] where rest >= size {
            parts.append("\(size == 10_000_000 ? indianWords(rest / size) : belowHundred(rest / size)) \(name)")
            rest %= size
        }
        if rest > 0 { parts.append(belowHundred(rest)) }
        return parts.joined(separator: " ")
    }

    private static let ones = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
                               "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
    private static let tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]

    private static func belowHundred(_ number: Int) -> String {
        if number < 20 { return ones[number] }
        let unit = number % 10
        return tens[number / 10] + (unit == 0 ? "" : "-\(ones[unit])")
    }
}

/// Turns an answer into what the Mac voice reads: ₹ amounts become words, so "₹3,45,000" is never read digit by digit
public enum SpeechText {
    public static func prepare(_ text: String) -> String {
        text.replacing(/(-?)₹\s?([0-9][0-9,]*)(?:\.([0-9]{1,2}))?/) { match in
            let digits = match.output.2.filter(\.isNumber)
            guard let rupees = Int(digits), rupees < 1_000_000_000_000 else { return String(match.output.0) }
            let fraction = match.output.3.map { $0.count == 1 ? Int("\($0)0") ?? 0 : Int($0) ?? 0 } ?? 0
            let paise = rupees * 100 + fraction
            return SpokenRupees.words(paise: match.output.1.isEmpty ? paise : -paise)
        }
    }
}
