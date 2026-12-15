import Cocoa
import WebKit

// The Node renderer sends only a canonical, inert HTML document. Capture on
// an off-screen, nonpersistent WebView without loading a file or a URL.
final class Capture: NSObject, WKNavigationDelegate {
    let web: WKWebView
    var localDocumentAdmitted = false

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 900, height: 1200),
                        configuration: configuration)
        super.init()
        web.navigationDelegate = self
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if !localDocumentAdmitted, action.targetFrame?.isMainFrame == true,
           action.request.url?.absoluteString == "about:blank" {
            localDocumentAdmitted = true
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let config = WKSnapshotConfiguration()
        config.rect = web.bounds
        config.snapshotWidth = 900
        web.takeSnapshot(with: config) { image, error in
            guard error == nil, let tiff = image?.tiffRepresentation,
                  let bitmap = NSBitmapImageRep(data: tiff),
                  let png = bitmap.representation(using: .png, properties: [:]),
                  png.count > 32, png.count <= 4 * 1024 * 1024 else { exit(2) }
            FileHandle.standardOutput.write(png)
            exit(0)
        }
    }
}
let input = FileHandle.standardInput.readData(ofLength: 48 * 1024 + 1)
guard input.count <= 48 * 1024, let html = String(data: input, encoding: .utf8) else { exit(2) }
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let capture = Capture()
_ = capture.web.loadHTMLString(html, baseURL: nil)
DispatchQueue.main.asyncAfter(deadline: .now() + 4) { exit(3) }
app.run()
