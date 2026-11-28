# 1-2Task

A Todoist-grade task manager that auto-slots tasks into Google Calendar around your meetings and keeps
calendar and tasks in two-way sync. One codebase, two targets: a claude.ai artifact and a hosted PWA.

Work in progress. See [`docs/SPEC.md`](docs/SPEC.md) for the v1 scope and
[`docs/DECISIONS.md`](docs/DECISIONS.md) for the decisions log.

## Develop

```bash
npm ci
npm run dev            # local dev server
npm test               # unit + property tests
npm run build          # both targets: dist/ (web) and dist-artifact/index.html (artifact)
```
