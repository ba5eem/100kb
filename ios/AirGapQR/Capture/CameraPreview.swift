import AVFoundation
import SwiftUI
import UIKit

/// Full-bleed live preview. Portrait UI, back camera, aspect-fill.
struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession
    var isRunning: Bool     // flips to true once `start` has succeeded, so the view updates after the connection exists

    /// A view whose backing layer is the preview layer, so the layer follows the view's size by itself.
    final class PreviewView: UIView {
        override class var layerClass: AnyClass {
            AVCaptureVideoPreviewLayer.self
        }

        var previewLayer: AVCaptureVideoPreviewLayer? {
            layer as? AVCaptureVideoPreviewLayer
        }

        #if targetEnvironment(simulator)
        /// Shows the recorded frames that stand in for the camera in the Simulator.
        private let film = UIImageView()

        func showFilm() {
            film.contentMode = .scaleAspectFill
            film.clipsToBounds = true
            film.frame = bounds
            film.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            addSubview(film)
            FilmedCamera.showPicture = { [weak self] picture in
                self?.film.image = picture
            }
        }
        #endif
    }

    /// Turns the landscape sensor picture upright for a portrait interface.
    private static let portraitAngle: CGFloat = 90

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.backgroundColor = .black
        if let layer = view.previewLayer {
            layer.videoGravity = .resizeAspectFill
            layer.session = session
        }
        #if targetEnvironment(simulator)
        if FilmedCamera.shared != nil {
            view.showFilm()
        }
        #endif
        return view
    }

    func updateUIView(_ uiView: PreviewView, context: Context) {
        guard let layer = uiView.previewLayer else { return }
        if layer.session !== session {
            layer.session = session
        }
        // The layer has no connection until the camera input is in the session, which is why `isRunning` is
        // part of this view: the change brings SwiftUI back here once the connection exists.
        if let connection = layer.connection,
           connection.videoRotationAngle != Self.portraitAngle,
           connection.isVideoRotationAngleSupported(Self.portraitAngle) {
            connection.videoRotationAngle = Self.portraitAngle
        }
    }
}
