import AppKit
import AVFoundation
import CoreImage

// The parent creates a private Unix socket for this recording only.
guard CommandLine.arguments.count == 2 else { exit(1) }
var address = sockaddr_un()
address.sun_family = sa_family_t(AF_UNIX)
let length = socklen_t(MemoryLayout<sockaddr_un>.size)
address.sun_len = UInt8(length)
let path = CommandLine.arguments[1]
let capacity = MemoryLayout.size(ofValue: address.sun_path)
guard path.utf8.count < capacity else { exit(1) }
withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
let connected = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(descriptor, $0, length) }
}
guard connected == 0 else { exit(1) }
let channel = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
@Sendable func sendLine(_ text: String) {
    do { try channel.write(contentsOf: Data((text + "\n").utf8)) } catch { exit(0) }
}
@Sendable func fail(_ reason: String) -> Never {
    sendLine("error:" + reason)
    exit(1)
}

final class Camera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "bb.circles.video")
    private let context = CIContext()
    private let colors = CGColorSpaceCreateDeviceRGB()
    private var lastTime = -1.0

    func start() {
        queue.async { [self] in
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input) else { fail("device") }
            session.addInput(input)
            if session.canSetSessionPreset(.vga640x480) { session.sessionPreset = .vga640x480 }
            let output = AVCaptureVideoDataOutput()
            output.alwaysDiscardsLateVideoFrames = true
            output.setSampleBufferDelegate(self, queue: queue)
            guard session.canAddOutput(output) else { fail("device") }
            session.addOutput(output)
            session.startRunning()
            guard session.isRunning else { fail("device") }
            queue.asyncAfter(deadline: .now() + 70) { exit(0) }
        }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        let now = CMSampleBufferGetPresentationTimeStamp(sample).seconds
        guard now - lastTime >= 1.0 / 25, let buffer = CMSampleBufferGetImageBuffer(sample) else { return }
        lastTime = now
        let image = CIImage(cvImageBuffer: buffer)
        let side = min(image.extent.width, image.extent.height)
        let frame = image.cropped(to: CGRect(x: image.extent.midX - side / 2, y: image.extent.midY - side / 2,
                                             width: side, height: side))
        if let jpeg = context.jpegRepresentation(of: frame, colorSpace: colors) {
            sendLine(jpeg.base64EncodedString())
        }
    }
}

let camera = Camera()
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
sendLine("ready")
guard channel.readData(ofLength: 1) == Data([1]) else { exit(0) }
channel.readabilityHandler = { handle in
    if handle.availableData.isEmpty { exit(0) }
}
DispatchQueue.main.async {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .notDetermined:
        app.activate(ignoringOtherApps: true)
        AVCaptureDevice.requestAccess(for: .video) { granted in
            guard granted else { fail("permission") }
            camera.start()
        }
    case .authorized:
        camera.start()
    default:
        fail("permission")
    }
}
app.run()
