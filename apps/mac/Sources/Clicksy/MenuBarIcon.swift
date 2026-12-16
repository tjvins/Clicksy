import AppKit

/// Monochrome template icon: lens outline with a microphone inside, drawn at 18 pt (DESIGN section 1)
enum MenuBarIcon {
    static func make() -> NSImage {
        let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
            NSColor.black.setStroke()
            NSColor.black.setFill()

            let lens = NSBezierPath(ovalIn: NSRect(x: 1.25, y: 1.25, width: 15.5, height: 15.5))
            lens.lineWidth = 1.5
            lens.stroke()

            NSBezierPath(roundedRect: NSRect(x: 7.25, y: 7.5, width: 3.5, height: 6), xRadius: 1.75, yRadius: 1.75).fill()

            let cradle = NSBezierPath()
            cradle.appendArc(withCenter: NSPoint(x: 9, y: 9.5), radius: 3.25, startAngle: 200, endAngle: 340)
            cradle.lineWidth = 1.2
            cradle.lineCapStyle = .round
            cradle.stroke()

            let stem = NSBezierPath()
            stem.move(to: NSPoint(x: 9, y: 6.25))
            stem.line(to: NSPoint(x: 9, y: 4.5))
            stem.lineWidth = 1.2
            stem.lineCapStyle = .round
            stem.stroke()
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = "Clicksy"
        return image
    }
}
