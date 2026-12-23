# Changelog

## 1.0.0 (2026-12-23)


### Features

* add harbor image to production kustomization and update CORS origins ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* add refresh token handling in auth module ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* add vision documentation outlining Tropis' purpose and architecture ([b9993ec](https://github.com/JieWei-114/Tropis/commit/b9993ecdb6e4bb6e5e3c65e03cefbf22c23f04e6))
* **auth:** native app sessions with body refresh tokens and custom-scheme OAuth ([d9f71f0](https://github.com/JieWei-114/Tropis/commit/d9f71f03104a5f04f9f39b8a980bb1048bf47413))
* **auth:** tenancy fences, token verifier, cookie sessions and secure user flows ([cc38fbb](https://github.com/JieWei-114/Tropis/commit/cc38fbb0d87ed9c450a06dd886eca182bd767c69))
* **desktop:** secure-storage sessions and deep-link OAuth in the Capacitor and Tauri shells ([e970735](https://github.com/JieWei-114/Tropis/commit/e970735e24223e382dd3f1622eb76bfc9bc3d8f9))
* enhance SDK client to support refresh-on-401 for gRPC and REST ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* **helm:** cookie session restore, PKCE sign-in, strict CSP and SDK-only access ([4972a6e](https://github.com/JieWei-114/Tropis/commit/4972a6e8640201986873b3989fd1b28934f6a6e4))
* implement refresh token functionality in SDK API ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* **proto:** add UserResponse created_at and updated_at timestamps ([c717482](https://github.com/JieWei-114/Tropis/commit/c71748225a847ddb612e69b14e3c4dd049cca126))
* **proto:** add-only pagination, timestamps and current_password; regenerate Connect types ([555c3da](https://github.com/JieWei-114/Tropis/commit/555c3da2d22086cca1bbc762c5849812c642c69a))
* **roles:** public, private, worker and scheduler entry points with shared core ([8df1937](https://github.com/JieWei-114/Tropis/commit/8df1937b51a5b6f7c79a44f2f872cff0bb2bcc0f))
* **sdk:** cookie session, PKCE OAuth, traceparent and catalog-driven errors ([57d9c85](https://github.com/JieWei-114/Tropis/commit/57d9c856199540a98b08d20cfa7432b73091abbc))
* **sdk:** secure token store for native shells, paged user roles, refresh timeout ([af25a5a](https://github.com/JieWei-114/Tropis/commit/af25a5ac593284e40c17ec2bd066bf15e2e05a36))
* **shared:** error catalog, problem details, CloudEvents envelope and event contracts ([c840e5d](https://github.com/JieWei-114/Tropis/commit/c840e5d149d58650fc18255c90192598e75c448a))
* **shared:** identity.user event names, native session origins, CAPABILITY_DISABLED as 501 ([616fad9](https://github.com/JieWei-114/Tropis/commit/616fad9b6c855628b94e0a60c93a922047c39794))
* update REST client to handle authentication and refresh tokens ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* **user:** paged roles, ISO timestamps, identity.user events and current-password lockout ([052b884](https://github.com/JieWei-114/Tropis/commit/052b884a17e5beb45260e8e159d3660414e568a4))


### Bug Fixes

* correct paths in sdk package.json for workspace consumers ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* ensure MongoDB replica set points to the correct service name ([b9993ec](https://github.com/JieWei-114/Tropis/commit/b9993ecdb6e4bb6e5e3c65e03cefbf22c23f04e6))
* update paths in package.json for frontend/helm ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
