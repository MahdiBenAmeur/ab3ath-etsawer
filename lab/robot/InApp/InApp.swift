import SwiftUI
import WebKit

/// The browser inside other apps (Instagram, Telegram), as small as it gets: a web view that shows the address it was started with.
@main struct InApp: App {
    var body: some Scene { WindowGroup { Page().ignoresSafeArea() } }
}

struct Page: UIViewRepresentable {
    func makeCoordinator() -> Watch { return Watch() }

    func makeUIView(context: Context) -> WKWebView {
        let web = WKWebView()
        web.navigationDelegate = context.coordinator
        if let at = CommandLine.arguments.last, at.hasPrefix("http"), let url = URL(string: at) { web.load(URLRequest(url: url)) }
        return web
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}

final class Watch: NSObject, WKNavigationDelegate {
    /// The phone closed the page: most apps open it again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
}
