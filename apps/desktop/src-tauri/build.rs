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

/// Where helm keeps its build-time endpoints; read for one key only. The files
/// of a production build, the strongest first (scripts/build-config.mjs reads
/// the same ones).
const HELM_ENV_FILES: &[&str] = &[
    "../../frontend/helm/.env.production.local",
    "../../frontend/helm/.env.production",
    "../../frontend/helm/.env.local",
    "../../frontend/helm/.env",
];
const API_BASE_KEY: &str = "VITE_API_BASE_URL";
/// The local-dev default of apps/frontend/helm/src/lib/env.ts.
const LOCAL_API_BASE: &str = "http://localhost:3100";

/// The API origin the bundled web app calls, resolved the way Vite resolves
/// it: the environment first, then helm's `.env` files, then the local default.
/// `open_oauth_url` accepts sign-in URLs on this origin only.
fn api_base_url() -> String {
    if let Ok(value) = std::env::var(API_BASE_KEY) {
        if !value.trim().is_empty() {
            return value.trim().to_owned();
        }
    }
    HELM_ENV_FILES
        .iter()
        .find_map(|file| {
            std::fs::read_to_string(file)
                .ok()?
                .lines()
                .find_map(|line| {
                    let (key, value) = line.split_once('=')?;
                    let key = key.trim().trim_start_matches("export ").trim();
                    // A URL holds no space, so what follows one is a comment.
                    let value = value.split_whitespace().next()?;
                    (key == API_BASE_KEY).then(|| value.trim_matches(['"', '\'']).to_owned())
                })
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_else(|| LOCAL_API_BASE.to_owned())
}

fn main() {
    println!("cargo:rerun-if-env-changed={API_BASE_KEY}");
    for file in HELM_ENV_FILES {
        println!("cargo:rerun-if-changed={file}");
    }
    println!("cargo:rustc-env=TROPIS_API_BASE_URL={}", api_base_url());
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
