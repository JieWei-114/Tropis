# Changelog

## [0.1.0](https://github.com/JieWei-114/Tropis/compare/sdk-v0.0.1...sdk-v0.1.0) (2026-12-25)


### Features

* a points ledger that keeps every change and can forget a person ([#148](https://github.com/JieWei-114/Tropis/issues/148)) ([4b3213c](https://github.com/JieWei-114/Tropis/commit/4b3213c001c58e70e4669bb8b1b104e2f7ec7c93))
* add harbor image to production kustomization and update CORS origins ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* add refresh token handling in auth module ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* add vision documentation outlining Tropis' purpose and architecture ([b9993ec](https://github.com/JieWei-114/Tropis/commit/b9993ecdb6e4bb6e5e3c65e03cefbf22c23f04e6))
* **backend:** async paths that lose nothing and fail one at a time ([#111](https://github.com/JieWei-114/Tropis/issues/111)) ([58f8325](https://github.com/JieWei-114/Tropis/commit/58f8325ad42dca895976e8f1848ed7fe12536eed))
* **backend:** encrypt the names, emails and ages of users in MongoDB ([#175](https://github.com/JieWei-114/Tropis/issues/175)) ([0e5b681](https://github.com/JieWei-114/Tropis/commit/0e5b681d50865c519e041f809678c9bd6dac6e8f))
* **backend:** quotas per tenant and API key, fair consumers, sign-up check ([#121](https://github.com/JieWei-114/Tropis/issues/121)) ([f95c8f1](https://github.com/JieWei-114/Tropis/commit/f95c8f157857d1554eaeec516962935718f00eac))
* **backend:** split the worker by its work, and hand figures out as a file ([#182](https://github.com/JieWei-114/Tropis/issues/182)) ([ac11527](https://github.com/JieWei-114/Tropis/commit/ac11527c49edf10d328097a06bbfd0d226df87e4))
* enhance SDK client to support refresh-on-401 for gRPC and REST ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* **helm:** browse every event, live rate and a map of similar users ([#127](https://github.com/JieWei-114/Tropis/issues/127)) ([2991f3f](https://github.com/JieWei-114/Tropis/commit/2991f3feed9eaa26cb151769dfc20ecd40873182))
* **helm:** consent before tracking, one palette, four states for every panel ([#113](https://github.com/JieWei-114/Tropis/issues/113)) ([93c84ee](https://github.com/JieWei-114/Tropis/commit/93c84eedadbaa572bc2114b9208e8ac4643de9cb))
* **helm:** data router, feature data layers, permissions, a mock backend ([#125](https://github.com/JieWei-114/Tropis/issues/125)) ([5348b44](https://github.com/JieWei-114/Tropis/commit/5348b4401c74f0c1eeca8569cbe57f15df4a9cd9))
* **helm:** pages say what they are for, and group by function ([#130](https://github.com/JieWei-114/Tropis/issues/130)) ([10414f7](https://github.com/JieWei-114/Tropis/commit/10414f7a729ff6e70451d6cd959184ab9ff9eeaf))
* implement refresh token functionality in SDK API ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* **infra:** release through Argo CD alone, restore every week, and mutual TLS ([#183](https://github.com/JieWei-114/Tropis/issues/183)) ([ad95de5](https://github.com/JieWei-114/Tropis/commit/ad95de5dd57f0c6b1d4ec9295348dfb11b0dd430))
* keep proof of a tracking consent, and stop its question covering sign-in ([#149](https://github.com/JieWei-114/Tropis/issues/149)) ([585a85e](https://github.com/JieWei-114/Tropis/commit/585a85e4b39f8b44647f0c03b6d12dec5dcfe648))
* one realtime connection per browser, and every web surface reports ([#181](https://github.com/JieWei-114/Tropis/issues/181)) ([cf0b662](https://github.com/JieWei-114/Tropis/commit/cf0b662ecc7eef5c6b13b2b8886a0384c0f98091))
* **proto:** add UserResponse created_at and updated_at timestamps ([c717482](https://github.com/JieWei-114/Tropis/commit/c71748225a847ddb612e69b14e3c4dd049cca126))
* **proto:** add-only pagination, timestamps and current_password; regenerate Connect types ([555c3da](https://github.com/JieWei-114/Tropis/commit/555c3da2d22086cca1bbc762c5849812c642c69a))
* **proto:** request rules in the contracts, shared REST samples ([#122](https://github.com/JieWei-114/Tropis/issues/122)) ([29a6ef5](https://github.com/JieWei-114/Tropis/commit/29a6ef5fa1a09cccb9d144a4dbced81a40eec080))
* **realtime:** resumable event stream, presence and onboarding progress ([#109](https://github.com/JieWei-114/Tropis/issues/109)) ([840c473](https://github.com/JieWei-114/Tropis/commit/840c47356b70bfc05ff85f8fd117c4536a69208b))
* retire old app versions and update the desktop app ([#134](https://github.com/JieWei-114/Tropis/issues/134)) ([d35fbfb](https://github.com/JieWei-114/Tropis/commit/d35fbfb1073bb9410390e90ce81f963f8617cad0))
* **sdk:** cookie session, PKCE OAuth, traceparent and catalog-driven errors ([57d9c85](https://github.com/JieWei-114/Tropis/commit/57d9c856199540a98b08d20cfa7432b73091abbc))
* **sdk:** secure token store for native shells, paged user roles, refresh timeout ([af25a5a](https://github.com/JieWei-114/Tropis/commit/af25a5ac593284e40c17ec2bd066bf15e2e05a36))
* show who invited whom, from the store to the console ([#176](https://github.com/JieWei-114/Tropis/issues/176)) ([9a07f81](https://github.com/JieWei-114/Tropis/commit/9a07f816a7961028defb0b39fd70e29d9c5ad8c0))
* update REST client to handle authentication and refresh tokens ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* **user:** erase a deleted user's personal data from every store ([#119](https://github.com/JieWei-114/Tropis/issues/119)) ([7e29b18](https://github.com/JieWei-114/Tropis/commit/7e29b183797ee3e0e726d86417ef36b11aaa8695))


### Bug Fixes

* **backend:** close what the security and async reviews found ([#169](https://github.com/JieWei-114/Tropis/issues/169)) ([dcc77a6](https://github.com/JieWei-114/Tropis/commit/dcc77a6c823e8e50051b87e3c858f3149c3f95d3))
* correct paths in sdk package.json for workspace consumers ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
* ensure MongoDB replica set points to the correct service name ([b9993ec](https://github.com/JieWei-114/Tropis/commit/b9993ecdb6e4bb6e5e3c65e03cefbf22c23f04e6))
* **helm:** fit every screen, keep what people typed and tell failures plainly ([#171](https://github.com/JieWei-114/Tropis/issues/171)) ([14f5e7f](https://github.com/JieWei-114/Tropis/commit/14f5e7f4ef5149d42d5d71b23c88a25aa2f926d4))
* update paths in package.json for frontend/helm ([67a72cc](https://github.com/JieWei-114/Tropis/commit/67a72ccace32e7dab3eeab0e827b06731610b650))
