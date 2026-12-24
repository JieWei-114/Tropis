import Capacitor

/// Capacitor's view, with the plugins that are part of this app.
class AppViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(CrashReportsPlugin())
    }
}
