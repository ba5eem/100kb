import AVFoundation
import SwiftUI
import UIKit

/// Full-bleed live preview. Portrait UI, back camera, aspect-fill.
struct CameraPreview: UIViewRepresentable {
    /// `CameraController.preview`. The layer moves into whichever view shows it; its session is never touched here.
    let preview: AVCaptureVideoPreviewLayer
    var isRunning: Bool     // flips to true once `start` has succeeded, so the view updates after the connection exists

    final class PreviewView: UIView {
        private let preview: AVCaptureVideoPreviewLayer

        init(preview: AVCaptureVideoPreviewLayer) {
            self.preview = preview
            super.init(frame: .zero)
            backgroundColor = .black
            layer.addSublayer(preview)
        }

        required init?(coder: NSCoder) {
            fatalError("not used from a storyboard")
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            // Core Animation would otherwise animate the change of size.
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            preview.frame = bounds
            CATransaction.commit()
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
        let view = PreviewView(preview: preview)
        #if targetEnvironment(simulator)
        if FilmedCamera.shared != nil {
            view.showFilm()
        }
        #endif
        return view
    }

    func updateUIView(_ uiView: PreviewView, context: Context) {
        // The layer has no connection until the camera input is in the session, which is why `isRunning` is
        // part of this view: the change brings SwiftUI back here once the connection exists.
        if let connection = preview.connection,
           connection.videoRotationAngle != Self.portraitAngle,
           connection.isVideoRotationAngleSupported(Self.portraitAngle) {
            connection.videoRotationAngle = Self.portraitAngle
        }
    }
}
