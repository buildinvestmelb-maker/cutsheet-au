# @development-awareness/lab-contract

Shared, versioned contract package for the Development Awareness Lab Computer desktop and the five embedded Lab applications (`Feaso.lab`, `Home.lab`, `CutSheet.lab`, `Academy.lab` and `Sign.lab`).

Zero runtime dependencies. Pure ES2022 modules (`src/`) paired with strict TypeScript declarations (`types/`), deterministic golden fixtures (`golden/`) and a SHA-256 vendoring manifest (`manifest.sha256.json`).

## Contents

| Path | Role |
|---|---|
| `src/constants.js` | Protocol and schema version constants, canonical app IDs, section ownership and reader maps, enums and bridge payload limits. |
| `src/geo.js` | GDA2020 / MGA2020 zone (`49`–`56`) and EPSG (`EPSG:7849`–`EPSG:7856`) derivation from longitude. |
| `src/schema.js` | Zero-dependency runtime validators for all nine Schema v2 sections, full `ProjectV2` records and strict `ProjectPatchV2` proposals. |
| `src/ownership.js` | Single-writer section ownership checks, provenance dot-path prefix isolation and immutable `applyProjectPatch`. |
| `src/messages.js` | All seven Desktop → App and seven App → Desktop message builders, `2.x` / `1.x` protocol version checks and exact error log formatting. |
| `src/compat.js` | Bidirectional v1 ↔ v2 project, patch and message adapters, plus `createDesktopProtocolAdapter` for rolling upgrades. |
| `src/golden.js` | Browser-safe deep-clone getters for the Woodlea (Lot 4218, Aintree VIC) and Bayside Mid-Rise (Hampton VIC) golden projects. |
| `types/*.d.ts` | Strict TypeScript declarations mirroring every runtime export, including compile-time `ProjectPatchForWriter<TWriter>`. |
| `golden/*.v2.json` | Canonical JSON golden project fixtures verified equal to `src/golden.js`. |
| `scripts/verify-manifest.mjs` | Zero-dependency SHA-256 manifest generator and integrity checker for vendored app copies. |
| `tests/` | Node test suite (`node --test`) and TypeScript compile-time assertion suite (`tests/types-check.ts`). |

## Protocol versioning

- Every message carries `protocolVersion` in `<major>.<minor>` format (for example `'2.0'`).
- Current major: **`2.x`** (additive minor changes only).
- Previous major: **`1.x`** (accepted by the desktop through `compat.js`).
- Any other version (such as `'3.0'`, `'0.9'`, non-strings or missing `protocolVersion` under strict mode) is dropped and logged as an error:

```text
[os-bridge] unsupported protocol version: received="3.0" supported=2.x,1.x app=feasolab-au type=PROJECT_PATCH origin=https://feasolab-au.vercel.app
```

- **Strict unknown-key rejection** applies where the desktop accepts a `PROJECT_PATCH` from an app.
- **Additive field tolerance** applies where an app reads messages from the desktop (`OS_INIT`, `OS_PROJECT_SYNC` and other `2.x` messages ignore unknown fields).

## Schema v2 section ownership

| Section | Writers | Readers |
|---|---|---|
| `identity` | Desktop (`lab-os`) | All |
| `site` | `cutsheet-au` (plus desktop) | All |
| `environment` | `cutsheet-au` (plus desktop) | `homelab-au`, `feasolab-au`, `property-ai-academy`, desktop |
| `terrain` | `cutsheet-au` (plus desktop) | `homelab-au`, `feasolab-au`, desktop |
| `design` | `homelab-au` (plus desktop) | `feasolab-au`, `signcraft`, `property-ai-academy`, desktop |
| `feasibility` | `feasolab-au` (plus desktop) | `homelab-au`, `signcraft`, `property-ai-academy`, desktop |
| `documents` | `signcraft` (plus desktop) | All |
| `learning` | `property-ai-academy` (plus desktop) | Desktop |
| `provenance` | Every writer, restricted to dot-paths within sections it owns | All |

Heavy detail (Feaso.lab's cashflow model, Home.lab's BIM graph, CutSheet.lab's terrain meshes and GeoJSON, Sign.lab's PDF bytes) stays in each app's own tables linked by `identity.id`.

## Verification

```bash
node --test tests/*.test.mjs
node scripts/verify-manifest.mjs --check
```
