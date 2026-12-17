import Foundation

/// Display formatting of integer paise in the Indian system (₹3,45,000). Formatting only: every figure is calculated
/// by studio-core on the Tools service
public enum Rupees {
    public static func format(paise: Int) -> String {
        let sign = paise < 0 ? "-" : ""
        let absolute = paise.magnitude
        let rupees = String(absolute / 100)
        let lastThree = rupees.suffix(3)
        var rest = String(rupees.dropLast(3))
        var groups: [String] = []
        while rest.count > 2 {
            groups.insert(String(rest.suffix(2)), at: 0)
            rest = String(rest.dropLast(2))
        }
        if !rest.isEmpty { groups.insert(rest, at: 0) }
        let grouped = (groups + [String(lastThree)]).joined(separator: ",")
        let fraction = absolute % 100 == 0 ? "" : String(format: ".%02d", absolute % 100)
        return "\(sign)₹\(grouped)\(fraction)"
    }

    /// Result fields holding integer paise; the same list the Tools service uses when showing money to the model
    public static let moneyFields: Set<String> = [
        "packageValue", "amount", "received", "adjustments", "balance", "overdue", "unpaid", "totalOutstanding", "totalOverdue",
        "totalDue", "refunded", "net", "expected", "bookedValue", "quoteAmount",
    ]
}
