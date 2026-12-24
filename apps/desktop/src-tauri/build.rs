const COMMANDS: &[&str] = &[
    "session_token_get",
    "session_token_set",
    "session_token_clear",
    "open_oauth_url",
    "take_oauth_callback",
    "take_crash_report",
    "check_update",
    "install_update",
];

/// Where helm keeps its build-time endpoints; read for one key only.
const HELM_ENV_FILE: &str = "../../frontend/helm/.env";
const API_BASE_KEY: &str = "VITE_API_BASE_URL";
/// The local-dev default of apps/frontend/helm/src/lib/env.ts.
const LOCAL_API_BASE: &str = "http://localhost:3100";

/// The API origin the bundled web app calls, resolved the way Vite resolves
/// it: the environment first, then helm's `.env`, then the local default.
/// `open_oauth_url` accepts sign-in URLs on this origin only.
fn api_base_url() -> String {
    if let Ok(value) = std::env::var(API_BASE_KEY) {
        if !value.trim().is_empty() {
            return value.trim().to_owned();
        }
    }
    std::fs::read_to_string(HELM_ENV_FILE)
        .ok()
        .and_then(|text| {
            text.lines().find_map(|line| {
                let (key, value) = line.split_once('=')?;
                (key.trim() == API_BASE_KEY && !value.trim().is_empty())
                    .then(|| value.trim().trim_matches(['"', '\'']).to_owned())
            })
        })
        .unwrap_or_else(|| LOCAL_API_BASE.to_owned())
}

fn main() {
    println!("cargo:rerun-if-env-changed={API_BASE_KEY}");
    println!("cargo:rerun-if-changed={HELM_ENV_FILE}");
    println!("cargo:rustc-env=TROPIS_API_BASE_URL={}", api_base_url());
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
