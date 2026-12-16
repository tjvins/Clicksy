import ClicksyKit
import CoreGraphics
import Testing

struct WidgetCornerTests {
    let screen = CGRect(x: 0, y: 25, width: 1440, height: 875)

    @Test func snapsToNearestCornerOfEachQuadrant() {
        #expect(WidgetCorner.nearest(to: CGPoint(x: 100, y: 800), in: screen) == .topLeft)
        #expect(WidgetCorner.nearest(to: CGPoint(x: 1300, y: 800), in: screen) == .topRight)
        #expect(WidgetCorner.nearest(to: CGPoint(x: 100, y: 100), in: screen) == .bottomLeft)
        #expect(WidgetCorner.nearest(to: CGPoint(x: 1300, y: 100), in: screen) == .bottomRight)
    }

    @Test func placesWidget24PointsFromTheEdgesOnASecondDisplay() {
        let second = CGRect(x: -1920, y: 0, width: 1920, height: 1055)
        #expect(WidgetCorner.topLeft.origin(in: second) == CGPoint(x: -1896, y: 1055 - 24 - 112))
        #expect(WidgetCorner.bottomRight.origin(in: second) == CGPoint(x: -24 - 112, y: 24))
    }
}
