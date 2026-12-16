import CoreGraphics
import Foundation

/// The screen corner the widget snaps to, kept across launches (DESIGN section 3)
public enum WidgetCorner: String, Sendable {
    /// Widget size and edge margin in points (DESIGN section 3)
    public static let size: CGFloat = 112
    public static let margin: CGFloat = 24

    case bottomRight, bottomLeft, topRight, topLeft

    public var isTop: Bool { self == .topRight || self == .topLeft }
    public var isLeft: Bool { self == .bottomLeft || self == .topLeft }

    public static var saved: WidgetCorner {
        get { UserDefaults.standard.string(forKey: "widgetCorner").flatMap(WidgetCorner.init) ?? .bottomRight }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "widgetCorner") }
    }

    public static func nearest(to point: CGPoint, in frame: CGRect) -> WidgetCorner {
        switch (point.x < frame.midX, point.y > frame.midY) {
        case (true, true): .topLeft
        case (false, true): .topRight
        case (true, false): .bottomLeft
        case (false, false): .bottomRight
        }
    }

    /// The widget's origin at this corner, 24 pt from the visible frame's edges
    public func origin(in frame: CGRect) -> CGPoint {
        let size = Self.size, margin = Self.margin
        return CGPoint(x: isLeft ? frame.minX + margin : frame.maxX - margin - size,
                       y: isTop ? frame.maxY - margin - size : frame.minY + margin)
    }
}
