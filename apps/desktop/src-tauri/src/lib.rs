mod crash;
mod oauth;
mod secure_store;
mod update;

use tauri::Manager;
use tauri_plugin_deep_link::DeepLinkExt;

use oauth::PendingCallback;
use secure_store::{KeyringBackend, SessionVault};

pub fn run() {
    tauri::Builder::default()
        // First, as its documentation asks, so that a second launch ends here.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                // On Windows a minimized window does not take the focus.
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .manage(PendingCallback::default())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            crash::install(&data);
            app.manage(crash::CrashFile::in_dir(&data));

            update::install(app.handle())?;

            let service = app.config().identifier.clone();
            app.manage(SessionVault::new(Box::new(KeyringBackend::new(&service))));

            #[cfg(all(debug_assertions, any(windows, target_os = "linux")))]
            app.deep_link().register_all()?;

            let handle = app.handle().clone();
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                oauth::deliver(&handle, &app.state::<PendingCallback>(), &urls);
            }
            app.deep_link().on_open_url(move |event| {
                let urls = event.urls();
                oauth::deliver(&handle, &handle.state::<PendingCallback>(), &urls);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            secure_store::session_token_get,
            secure_store::session_token_set,
            secure_store::session_token_clear,
            oauth::open_oauth_url,
            oauth::take_oauth_callback,
            crash::take_crash_report,
            update::check_update,
            update::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
