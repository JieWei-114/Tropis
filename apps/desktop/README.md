# Desktop Shell (Tauri v2)

Wraps the web frontend (`apps/frontend/helm`) into native desktop installers
(.app/.dmg/.exe/.deb). It is a **shell, not an app**: it contains zero business
logic and renders the exact same build the browser gets.

Channel overview and store submission: [docs/deployment.md](../../docs/deployment.md#native-distribution).

## Layout & what goes where

```
apps/desktop/
├── package.json            # @tropis/desktop — only the Tauri CLI, no runtime JS
├── scripts/
│   ├── build-config.mjs     # writes src-tauri/gen/build.conf.json: this build's CSP, tool links and updater
│   └── updates-manifest.mjs # writes latest.json, the list of updates of a release (CI)
└── src-tauri/               # the Rust shell crate
    ├── tauri.conf.json      # ⭐ the config: window size/title, productName,
    │                        #   identifier (dev.tropis.app — replace before release),
    │                        #   frontendDist → ../../../apps/frontend/helm/dist,
    │                        #   beforeBuildCommand builds the frontend first
    ├── capabilities/        # ⭐ permission grants per window (deny-by-default).
    │   └── default.json     #   Grants core:default and the shell's own commands. Every
    │                        #   new permission is a security decision — add the narrowest one.
    ├── src/
    │   ├── main.rs          # entry point — DO NOT add logic here
    │   ├── lib.rs           # builder wiring (plugins, state, invoke handler)
    │   ├── secure_store.rs  # refresh token in the OS keyring (session_token_get/set/clear)
    │   ├── crash.rs         # keeps a panic until the next start, when the console reports it
    │   ├── update.rs        # check_update, install_update: signed updates, off without a key
    │   └── oauth.rs         # open_oauth_url, tropis://auth/callback deep link, take_oauth_callback
    ├── icons/               # generated set — regenerate via `pnpm tauri icon <1024px.png>`,
    │                        #   then delete its ios/ and android/ (mobile is Capacitor)
    ├── build.rs             # tauri build glue + app manifest listing the commands (deny-by-default)
    └── Cargo.toml           # standalone crate (detached [workspace] on purpose —
                             #   it's an app shell, not a member of the root workspace)
```

## Rules (mirror of the platform's layering discipline)

1. **No business logic in the shell.** Features live in the web app
   (`apps/frontend/helm` → `@tropis/sdk`). If a feature works in the browser, it works
   here for free — that's the entire point.
2. **Native (Rust) commands only for what the web platform cannot do**: file
   system dialogs, tray, global shortcuts, OS notifications beyond web push,
   auto-update. Pattern: `#[tauri::command]` fn in the module of its
   concern (`secure_store.rs`, `oauth.rs`, …), registered in `lib.rs` via
   `.invoke_handler(...)`, called from the frontend with `@tauri-apps/api`'s
   `invoke()`. Each command is listed in `build.rs` and needs a matching
   capability entry. Native sessions (keyring, OAuth deep link):
   docs/deployment.md#native-sessions.
3. **Capabilities are deny-by-default** — treat `capabilities/*.json` like the
   backend's authorization policy: the narrowest permission, reviewed in PR.
4. **API endpoints are baked at web build time** (`VITE_*`): a desktop build
   talks to whatever backend the frontend build was pointed at — set
   `apps/frontend/helm/.env` before `make desktop` (see docs/deployment.md#build-time-endpoints).
5. **Before release**: replace `identifier` (bundle ID), `productName`, and the
   icon set; set up signing/notarization per OS (pointers in
   docs/deployment.md#store-submission).

## Commands

```bash
make desktop                     # repo root: builds frontend, then installers
cd apps/desktop && pnpm tauri dev    # dev mode: hot-reload window against vite dev server
pnpm run bundle                  # installers → src-tauri/target/release/bundle/ (same as make desktop)
pnpm tauri icon path/to/1024.png # regenerate the full icon set
```

Do not call `pnpm tauri build` directly: it skips `build-config.mjs`, so the
app may only call localhost and has no updater.

CI: the `desktop` job in `.github/workflows/ci-rust.yml` builds the shell
(`tauri build --no-bundle`) on every PR that touches it, and on every push to
master, so it can't silently rot.
