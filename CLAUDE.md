# CLAUDE.md

Guidance for Claude Code in the `haushoppe/genesis` repo.

## What this repo is

**Ordinal Cubes by HAUS HOPPE**: a permissionless 3D cube gallery on Bitcoin Ordinals. A user picks 6 existing inscriptions, one per cube side, and mints a new HTML inscription that renders an interactive 3D cube.

| | |
|---|---|
| Live product | https://cubes.haushoppe.art/ (Cloudflare Pages) |
| Backend API | backend.haushoppe.art, switched off on purpose (answers 502); no browser caller |

| Path | What | State |
|---|---|---|
| `apps/cubes-frontend/` | Angular 22 SPA, zoneless, signal-first | LIVE product |
| `apps/backend/` | NestJS API, Node 26, no database | Switched off, ERC-721 side only |
| `apps/genesis-frontend/` | Angular 16 SPA, ERC-721 mint, Kendo UI + `@web3-onboard/*` | Inactive, never shipped |
| `contracts/` | Solidity ERC721A + Hardhat | |

`apps/cubes-frontend/CLAUDE.md` holds the frontend conventions and its own HARD RULEs. Read it before touching that app.

## RULE: Each project owns its dependencies

- No root `npm install`. Each `apps/*` has its own `package.json`, `tsconfig.json`, build, test and lint, and no root-level tooling is shared.
- The root `package.json` is a stub of shortcuts (`npm run start:backend`). No root devDeps, no root `node_modules`.
- Shared code is vendored per project into `src/shared/` (genesis-frontend also carries `src/openapi-client/`). Drift between copies is accepted; the surface is tiny.

## RULE: native `fetch` only, never `axios`

- Applies to `apps/backend` and every frontend. `HttpClient` is fine in Angular where DI integration is wanted.
- Why: supply-chain exposure. Matches the workspace-wide ban.

## RULE: cubes-frontend does not call the backend

- It mints through `ordpool-sdk` (commit + reveal, signed by the connected wallet, broadcast directly). No invoice, no server-side order, no intermediary.
- Its datasets (cube suggestions, collection lists) come from static GitHub Pages sources, or on regtest from environment-supplied surrogates.
- `apps/backend` serves the ERC-721 side only, for the inactive genesis-frontend.

## Commands

```bash
# Install, per project
cd apps/backend          && npm ci
cd apps/cubes-frontend   && npm ci
cd apps/genesis-frontend && npm ci

# Develop, each in its own terminal
cd apps/backend          && npm run start:dev   # NestJS watch mode, PORT env var; production runs main.js from the build artifact on 3344
cd apps/cubes-frontend   && npm start   # ng serve on :4203
cd apps/genesis-frontend && npm start   # ng serve on :4201

# Build and test
npm run build            # per project
npm test                 # per project

# Contracts
cd contracts && npm install
cd contracts && npm run hardhat:start-localhost-network
cd contracts && npm run hardhat:test
```

## apps/backend

- No database. State is in-memory or fetched from external APIs.
- Routes: `GET /` and `GET /robots.txt` (`AppController`); `POST /api/mintTicket` plus the `GET /api/...` token routes (`ApiController`) for mint tickets, token metadata, owners, allowlist and token images.
- Ethereum on-chain reads go through Alchemy. Cubes minting needs no server-side API.
- OpenAPI at `/open-api` (UI) and `/open-api-json` (spec).
- Build output: `dist/main.js` (webpack-bundled) + `dist/assets/` + the project's own `package.json`, shipped as-is to `haushoppe/backend-build@stage_prod`.

## apps/cubes-frontend

- Angular 22 standalone components, zoneless, signal-first. No NgModules, no NgRx.
- State: `signal()` / `computed()` / `linkedSignal()`, `rxResourceFixed()` for async data, localStorage-backed signals (`cube_` prefix) for mint history. Wallet connection via `ordpool-sdk`'s `WalletService`, any ordinals-aware wallet.
- Routes (`ordinal.routes.ts`): `/` mint form + past mints; `/mint/:collectionSymbol` pre-selected collection; `/inscription/:inscriptionId`; `/faq`; `/presskit`.
- Mint flow: connect wallet, enter six inscription ids, the wallet signs a commit then a reveal carrying the cube HTML, and the cube lands on the wallet's ordinals address. Built on `InscribeMintOrchestrator`. Both transactions carry `nLockTime=21`, so each mint also mints two CAT-21 cats.
- Cube HTML: `<html><!--cubes.haushoppe.art--><head><title>TITLE</title></head><body><script>t='id1|...|id6|...'</script><script src=/content/CUBE_RENDERER_INSCRIPTION></script>`
- Three renderer versions (v1, v2, v3), identified by inscription id in `src/shared/ordinals/parse-cube.ts`.
- Inscription lookup by number (the user types `#12345`): `InscriptionLookupService.lookupById()` (`src/app/services/inscription-lookup.service.ts`) calls `${cat21Config.ordApiUrl}/inscription/{n}` (mainnet: `https://ord.ordpool.space`) with `Accept: application/json`.

<!-- long-rule: two measured traps whose numbers and failed approaches are the load-bearing part -->
## RULE: Two cubes-frontend behaviours are measured, do not re-derive them

- **Cube iframes**: every on-chain cube renders through `ToggleIframeDirective` + `src/app/shared/utils/cube-srcdoc.ts`. Bytes are fetched and shown as `srcdoc`, with an in-document dark `color-scheme` meta, the renderer's stage reproduced as CSS, a dark placeholder off-screen, and every document after the first in a FRESH iframe element. Chrome does not paint a re-navigated iframe whose previous document ran WebGL.
- **`deployUrl: "/"`** in `angular.json` makes every resource URL in `index.html` root-absolute. Cloudflare Pages turns the `modulepreload` hint into an HTTP `Link` header, and a relative target resolves against the request URL, so on a nested route the browser preloads `/inscription/chunk-XXXX.js`, which the page rule in `src/_redirects` answers with HTML.
- Both carry their proof, their failed alternatives and the measurement a replacement must pass in `apps/cubes-frontend/CLAUDE.md`. Read that before changing either.

Why: a green suite does not cover either behaviour; only the measurement in `apps/cubes-frontend/CLAUDE.md` does.

## RULE: Cube bytes come from our own instance

- `/content`, `/preview` and the iframe base (`ordinalsExplorerIframe`, `ownPreviewIframe`, `src/_redirects`) point at `api.ordpool.space`, our own instance, which always runs.
- Never point them at ordinals.com. It answers embedded requests with a Cloudflare challenge (403, `cross-origin-resource-policy: same-origin`), which a subresource cannot pass, so the gallery and the mint preview render empty.
- `apps/cubes-frontend/src/app/app-content-host.vitest.ts` enforces this for both shipped mainnet environments.

## apps/genesis-frontend

- genesis.haushoppe.art serves a static placeholder from `apps/genesis-frontend/placeholder/`: one HTML file and the logo, no scripts.
- The Angular 16 ERC-721 app in `src/` (Kendo UI, `@web3-onboard/*`, Node-builtin polyfills via `webpack.config.js`) is kept but not built, tested or shipped, so none of its dependency graph reaches a visitor and CI checks no change there.

## CI/CD

| Workflow | Trigger | Does |
|---|---|---|
| `build-backend.yml` | push to `apps/backend/**` | `npm ci`, jscpd, `npm test`, `npm run build`, pushes `dist/` + `package.json` + `package-lock.json` to `haushoppe/backend-build@stage_prod`. Nothing pulls that branch: backend.haushoppe.art is switched off on purpose (service and deploy timer disabled, answers 502), so a green run reaches no server. |
| `build-cubes-frontend.yml` | a green `e2e-cubes-regtest.yml` run on `main` (push or dispatch), or a dispatch on `main` | Deploys only the head of `main`, and only if an e2e run succeeded for exactly that sha. `npm ci`, jscpd, lint, `npm test`, `test:vitest`, `typecheck`, `npm run build`, adds the scripts and styles of the build that is live, pushes `dist/` to `haushoppe/cubes-frontend-build@main`; Cloudflare Pages auto-deploys to cubes.haushoppe.art. Every step gates the deploy, so a red lint or a failing spec keeps the live bundle. |
| `build-genesis-frontend.yml` | push to `apps/genesis-frontend/**` | Publishes `apps/genesis-frontend/placeholder/` to `haushoppe/genesis-frontend-build@main` as the whole branch; Cloudflare Pages serves it at genesis.haushoppe.art. No install, test or build. |
| `e2e-cubes-regtest.yml` | push to `main` and PRs touching `apps/cubes-frontend/**` or the workflow itself, markdown excluded; dispatch | One matrix job per wallet, per funding scenario and per route check, each driving the real UI in headed Chromium against a real regtest stack. A green run on `main` starts `build-cubes-frontend.yml`; a red one deploys nothing. |
| `check-cubes-frontend.yml` | dispatch on any branch | jscpd, lint, `npm test`, `test:vitest`, `typecheck`, one job each, for a branch's head before it reaches `main`. No secrets, no deploy. |
| `check-locktime-framing.yml` | every push to `main` and every PR, no path filter | `scripts/check-locktime-framing.sh`, the family's banned-phrase guard against claiming `nLockTime=21` is protocol on a non-mint transaction. The phrase list lives in the script. |
| `check-mempool-space.yml` | every push and every PR, no path filter | `scripts/check-mempool-space.sh --self-test`, then the script itself: a tracked file may name the third-party explorer host only on an exact line in `scripts/mempool-space-allowlist.txt` (`<path>\|<line>\|<reason>`). The script is a verbatim copy of the HQ one; a change goes to the HQ copy first. |

Workflows run Node 26 with `npm ci`.

## Environment (apps/backend)

Template: `ordpool/deploy-happyserver/haushoppe-backend.env.example`.

- `NODE_ENV=production`
- `PORT=3344` in production
- `NETWORK`: `hardhat`, `goerli` or `mainnet`
- `SIGNER_KEY_*`: six private keys for ERC-721 mint-ticket signing
- `ALCHEMY_KEY_MAINNET`, `ALCHEMY_KEY_GOERLI`

## Code style

- Prettier with `"singleQuote": true`. EditorConfig: 2-space indent, LF, UTF-8.
- ESLint per project (`apps/backend/.eslintrc.json`, `apps/genesis-frontend/.eslintrc.json`, `apps/cubes-frontend/eslint.config.js` as flat config), `eslint:recommended` + `@typescript-eslint/recommended`.
- Angular: standalone components, SCSS. cubes-frontend is signal-first with no NgRx; only the inactive genesis-frontend uses NgRx (`createFeature()` + facades).
