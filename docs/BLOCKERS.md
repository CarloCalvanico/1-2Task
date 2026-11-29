# Blockers

## 2026-11-28 — Vercel: the connector may not create projects or deployments

- **What:** the Vercel connector in this session belongs to team `carlo-69f8`. It returns
  `403 forbidden` for `create_project`, `create_git_project` ("You don't have permission to create
  the project") and `create_deployment`. The team has no projects yet, and the session has no
  Vercel CLI or token.
- **Impact:** no live Vercel URL from this session. Everything needed to deploy is in the repo:
  `vercel.json` (install `npm ci`, build `npm run build:web`, output `dist`), the PWA manifest
  and service worker, and `docs/GOOGLE_SETUP.md`.
- **Workaround:** the claude.ai artifact is the primary app and is published. The web build is
  smoke-tested locally in CI (`npm run e2e:web` against `vite preview`: load, IndexedDB persistence,
  manifest, service worker, offline reload, phone width).
- **Owner action (one step):** in Vercel, **Add New → Project → Import** `CarloCalvanico/1-2Task`
  and click **Deploy** (settings come from `vercel.json`). Or give the Vercel connector permission
  to create projects, and a later session can do it.
- **After deploying:** run the smoke test against the live URL:
  ```bash
  BASE_URL=https://<your-project>.vercel.app npm run e2e:web
  ```
  Then follow `docs/GOOGLE_SETUP.md` to turn on Google Calendar sync for the web app.
