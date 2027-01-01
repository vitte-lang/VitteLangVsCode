import AVFoundation
import CoreMedia
import Foundation
import ScreenCaptureKit

private final class WindowRecorder: NSObject, SCStreamOutput, SCStreamDelegate {
    private let writer: AVAssetWriter
    private let input: AVAssetWriterInput
    private let queue = DispatchQueue(label: "org.vitte.studio.window-capture")
    private var started = false
    private var frameCount = 0

    init(outputURL: URL, width: Int, height: Int) throws {
        writer = try AVAssetWriter(outputURL: outputURL, fileType: .mov)
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 8_000_000,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel
            ]
        ])
        super.init()
        input.expectsMediaDataInRealTime = true
        guard writer.canAdd(input) else { throw CaptureError.writerInputUnavailable }
        writer.add(input)
    }

    func outputQueue() -> DispatchQueue { queue }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
                of outputType: SCStreamOutputType) {
        guard outputType == .screen, CMSampleBufferDataIsReady(sampleBuffer) else { return }
        if !started {
            guard writer.startWriting() else { return }
            writer.startSession(atSourceTime: CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
            started = true
        }
        if input.isReadyForMoreMediaData, input.append(sampleBuffer) {
            frameCount += 1
        }
    }

    func finish() async throws {
        guard started else { throw CaptureError.noFrames }
        input.markAsFinished()
        await writer.finishWriting()
        guard writer.status == .completed else {
            throw writer.error ?? CaptureError.writerFailed
        }
        print("Saved window-only capture with \(frameCount) frames.")
    }
}

private enum CaptureError: Error, CustomStringConvertible {
    case usage
    case windowNotFound
    case writerInputUnavailable
    case noFrames
    case writerFailed

    var description: String {
        switch self {
        case .usage: return "usage: record-window.swift <exact-window-title> <seconds> <output.mov>"
        case .windowNotFound: return "No visible VS Code window matched the requested demo title."
        case .writerInputUnavailable: return "AVFoundation could not create the video writer input."
        case .noFrames: return "ScreenCaptureKit returned no video frames for the selected window."
        case .writerFailed: return "AVFoundation could not finish the window recording."
        }
    }
}

@main
private struct Main {
    static func main() async {
        do {
            try await run()
        } catch {
            fputs("Window capture failed: \(error)\n", stderr)
            exit(1)
        }
    }

    private static func run() async throws {
        let args = Array(CommandLine.arguments.dropFirst())
        guard args.count == 3, let seconds = Double(args[1]), seconds > 0 else {
            throw CaptureError.usage
        }
        let titleNeedle = args[0]
        let outputURL = URL(fileURLWithPath: args[2])
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let matches = content.windows.filter { window in
            window.windowID != 0 &&
            window.title?.localizedCaseInsensitiveContains(titleNeedle) == true &&
            window.owningApplication?.bundleIdentifier == "com.microsoft.VSCode"
        }
        guard let window = matches.max(by: { area($0.frame) < area($1.frame) }) else {
            throw CaptureError.windowNotFound
        }

        let width = max(2, Int(window.frame.width) & ~1)
        let height = max(2, Int(window.frame.height) & ~1)
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let configuration = SCStreamConfiguration()
        configuration.width = width
        configuration.height = height
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        configuration.queueDepth = 8
        configuration.capturesAudio = false
        configuration.showsCursor = true

        let recorder = try WindowRecorder(outputURL: outputURL, width: width, height: height)
        let stream = SCStream(filter: filter, configuration: configuration, delegate: recorder)
        try stream.addStreamOutput(recorder, type: .screen, sampleHandlerQueue: recorder.outputQueue())
        try await stream.startCapture()
        try await Task.sleep(for: .seconds(seconds))
        try await stream.stopCapture()
        try await recorder.finish()
    }

    private static func area(_ rect: CGRect) -> CGFloat { rect.width * rect.height }
}
