//! Updates of the installed app. An update is only installed when its signature
//! matches the public key this build carries (`plugins.updater.pubkey`), so
//! whoever controls the download server still cannot ship code to anybody.
//!
//! A build without that key (every local one, scripts/build-config.mjs) has no
//! updater: it finds nothing and says so.

use tauri::{AppHandle, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Adds the plugin where the build was given its key; it does not start without.
pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if is_configured(app) {
        app.plugin(tauri_plugin_updater::Builder::new().build())?;
    }
    Ok(())
}

fn is_configured<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.config().plugins.0.contains_key("updater")
}

async fn find<R: Runtime>(app: &AppHandle<R>) -> Result<Option<Update>, String> {
    if !is_configured(app) {
        return Ok(None);
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

/// The version that could be installed, if there is a newer one.
#[tauri::command]
pub async fn check_update<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    Ok(find(&app).await?.map(|update| update.version))
}

/// Downloads, verifies and installs the newest version, and starts it.
/// Answers `false` when there is none.
#[tauri::command]
pub async fn install_update<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    let Some(update) = find(&app).await? else {
        return Ok(false);
    };
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    #[test]
    fn a_build_without_a_key_starts_and_finds_nothing() {
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("the app builds");
        install(app.handle()).expect("no updater is no error");
        let found = tauri::async_runtime::block_on(check_update(app.handle().clone()));
        assert_eq!(found, Ok(None));
    }
}
