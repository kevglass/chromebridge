// Draws the app icon: a bridge on a green tile. usage: icon <folder.iconset>
import Cocoa
let out = CommandLine.arguments[1]
for (name, px) in [("16x16", 16), ("16x16@2x", 32), ("32x32", 32), ("32x32@2x", 64), ("128x128", 128), ("128x128@2x", 256), ("256x256", 256), ("256x256@2x", 512), ("512x512", 512), ("512x512@2x", 1024)] {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let s = CGFloat(px) / 100
    func line(_ w: CGFloat, _ f: (NSBezierPath) -> Void) { let p = NSBezierPath(); p.lineWidth = w * s; p.lineCapStyle = .round; f(p); p.stroke() }
    func pt(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: x * s, y: y * s) }
    NSColor(red: 0.09, green: 0.38, blue: 0.29, alpha: 1).setFill()
    NSBezierPath(roundedRect: NSRect(x: 9 * s, y: 9 * s, width: 82 * s, height: 82 * s), xRadius: 19 * s, yRadius: 19 * s).fill()
    NSColor.white.setStroke()
    line(5) { $0.move(to: pt(20, 38)); $0.line(to: pt(80, 38)) }
    for x in [36.0, 64.0] as [CGFloat] { line(5) { $0.move(to: pt(x, 26)); $0.line(to: pt(x, 70)) } }
    line(3.5) { $0.move(to: pt(36, 69)); $0.curve(to: pt(64, 69), controlPoint1: pt(44, 40), controlPoint2: pt(56, 40)) }
    line(3.5) { $0.move(to: pt(36, 69)); $0.line(to: pt(20, 41)) }
    line(3.5) { $0.move(to: pt(64, 69)); $0.line(to: pt(80, 41)) }
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/icon_\(name).png"))
}
