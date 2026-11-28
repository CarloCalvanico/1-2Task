# Decisions log

Each entry: date, decision, alternatives considered, why. `docs/SPEC.md` is the scope; where the spec
is silent or ambiguous, the most conventional option that fits it is chosen and logged here.

## 2026-11-28 — Run rules and git flow

- **Decision:** one branch per milestone (`claude/m<N>-<slug>`), one PR each, independent same-vendor
  review by a fresh subagent, then self-merge into `main` (spec §0). The session's default branch
  (`claude/beautiful-wright-e3nkan`) is not used for milestone work.
- **Alternatives:** single long-lived session branch with one PR at the end.
- **Why:** the spec explicitly authorises per-milestone branches and self-merge and overrides the global
  CLAUDE.md for this repo.

## 2026-11-28 — Skills for this run

`ListSkills` returned 161 enabled skills. Planned (each milestone uses the relevant ones):

| Purpose            | Skills                                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Planning/execution | `writing-plans`, `executing-plans`, `dispatching-parallel-agents`                                                                            |
| Code quality       | `test-driven-development`, `systematic-debugging`, `search-first` (dependency vetting)                                                       |
| Review and merge   | `requesting-code-review`, `receiving-code-review`, `verification-before-completion`, `finishing-a-development-branch`                        |
| Artifact           | `artifact-design`, `artifact-capabilities` (runtime contract 0.2.99 type definitions read before writing platform code)                      |
| UI and docs        | `design:accessibility-review`, `design:ux-copy`, `engineering:testing-strategy`, `engineering:documentation`, `engineering:deploy-checklist` |

Not used: `interview` / `brainstorming` (the interview already happened; its answers are the spec),
`boss-mode` (needs Codex/agy, which this VM does not have), `using-git-worktrees` (one branch per
milestone is enough).

## 2026-11-28 — Stack and dependency versions

Rule from the spec: well known, a release in the last 12 months, permissive licence. Checked on
2026-11-28 with `npm view <pkg> license` and the publish time of each version (`npm view <pkg> time`).
The 12-month rule is applied per package (the package has a release in the last 12 months), not per
pinned version.

| Concern        | Choice                                                                              | Licence    | Alternatives / why                                                                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UI             | React 18.3.1 (+ `@types/react-dom` 18.3.7)                                          | MIT        | Spec mandates React 18. 18.3.1 was published 2024-04-26 and `@types/react-dom` 18.3.7 on 2025-04-30; both packages have releases within 12 months (19.x), and the spec's explicit version wins.   |
| Build          | Vite 8.3.8 (+ `@vitejs/plugin-react` 6.3.0)                                         | MIT        | 8.4.0 was two days old, so the previous minor's last patch was taken for stability. Other packages use their latest version.                                                                      |
| Single file    | `vite-plugin-singlefile` 2.3.4                                                      | MIT        | Named in the spec; supports Vite 8.                                                                                                                                                               |
| Language       | TypeScript 6.0.3 (strict)                                                           | Apache-2.0 | TS 7.0 (native) is not yet supported by `typescript-eslint` (peer `<6.1.0`).                                                                                                                      |
| Store          | `zustand` 5.1.0                                                                     | MIT        | Small, hook-based; Redux Toolkit is heavier, Jotai is atom-oriented (undo/redo over a single state tree is simpler with one store).                                                               |
| Time zones     | `date-fns` 4.4.0 + `@date-fns/tz` 1.5.0                                             | MIT        | Luxon's last release is 2025-09-05 (>12 months), so it fails the rule. `temporal-polyfill` is newer but less widely used. All scheduler maths goes through one wrapper module, tested across DST. |
| IndexedDB      | `idb` 8.0.4                                                                         | ISC        | Tiny promise wrapper; raw IndexedDB is verbose.                                                                                                                                                   |
| Tests          | Vitest 5.1.2, `@vitest/coverage-v8`, jsdom 31                                       | MIT        | Vitest 5.1.0 hit an npm 10.9 arborist crash (`reading 'edgesOut'`) during install; 5.1.2 installs cleanly and `npm ci` works from the lockfile.                                                   |
| Property tests | `fast-check` 4.11.0                                                                 | MIT        | Named in the spec; every property test file records its fixed seed.                                                                                                                               |
| E2E            | `@playwright/test` 1.63.0                                                           | Apache-2.0 | Matches the Chromium build pre-installed in this VM (no browser download needed locally).                                                                                                         |
| Lint/format    | ESLint 10 + `typescript-eslint` 8.74 + `eslint-plugin-react-hooks` 7, Prettier 3.10 | MIT        | Standard. Lint rules forbid `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` and `dangerouslySetInnerHTML` (connector data must never become markup).                             |
| Drag and drop  | none (custom pointer events)                                                        | —          | `@dnd-kit/core`'s last release is 2024-12 (>12 months). Board and calendar drag use small pointer-event hooks instead.                                                                            |

## 2026-11-28 — Build targets

- **Decision:** one `vite.config.ts` with two modes: `--mode web` → `dist/` (PWA), `--mode artifact` →
  `dist-artifact/index.html` via `vite-plugin-singlefile`, `publicDir: false` and
  `VITE_GOOGLE_CLIENT_ID` forced to `''` so the artifact makes no external requests.
- **Alternatives:** two config files.
- **Why:** one config keeps shared settings (React plugin, test config) in one place.

## 2026-11-28 — Node version

- **Decision:** `.nvmrc` = 22, `engines.node` = `^22.22.2 || ^24.15.0 || >=26` (the strictest of
  Vitest 5 and jsdom 31's requirements). CI reads `.nvmrc`.
- **Why:** the M0 review found `>=20` was wrong for the pinned test toolchain.
