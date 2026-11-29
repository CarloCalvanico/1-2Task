# 1-2Task

Tasks that schedule themselves. 1-2Task is a Todoist-style task manager that finds time for your
tasks around your meetings and writes the blocks to Google Calendar. When you move a block in
Google Calendar, the task follows.

One codebase, two ways to use it:

|                               | Link                                                                                                | Storage                                                                       | Calendar                                                                                         |
| ----------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **claude.ai artifact** (main) | [Open in claude.ai](https://claude.ai/artifact/P5QBRP5Pq2j8P998ja7k19) (private until you share it) | Your private space in the artifact's database, on every device you sign in on | Your Google Calendar (and Outlook busy time) through your claude.ai connectors                   |
| **Hosted web app** (PWA)      | Not deployed yet: one owner step in [`docs/BLOCKERS.md`](docs/BLOCKERS.md)                          | This browser (IndexedDB); works offline                                       | Google Calendar after the one-time OAuth setup in [`docs/GOOGLE_SETUP.md`](docs/GOOGLE_SETUP.md) |

## What it does

- **Tasks like Todoist:** Inbox, Today, Upcoming, projects with sections, sub-tasks, labels,
  filters, priorities P1–P4, deadlines, reminders, comments, recurring tasks, list and board
  layouts, and Productivity (goals, streaks, vacation mode).
- **Quick Add in plain language:**
  `Write brief tomorrow 4pm p1 #Work /Drafts @deep 45m {fri} !30m`
  (project, section, label, priority, duration, deadline in braces, reminder). Recurring phrases
  work too: `every mon`, `every! 2 weeks`, `every last workday at 3pm`, `every mon until aug 3`.
- **Auto-scheduling:** tasks with a duration get calendar blocks inside your working hours,
  around busy events, lunch and a 10-minute buffer, with at most 5 h of tasks a day. They are
  ordered by overdue, then deadline, then priority, then due date. Long tasks split into 30–120
  min chunks. Blocks you move are locked, and missed blocks are placed again. Optional extras:
  preview changes before applying them, free→busy defence (blocks show as free until they are
  needed), flexible habits, and custom time maps.
- **Two-way Google Calendar sync:** blocks are written to your primary calendar with
  notifications off. Moving, resizing or deleting one in Google updates the app. Events you
  create with a `todo:` title become tasks. Ownership comes from a marker line in the event
  description; events the app didn't create are never changed.
- **Keyboard first:** `Q` add, `/` search, `Ctrl/Cmd+K` command palette, `G` then
  `I/T/U/F/C` to go to a view, `J/K` move, `E` complete, `1–4` priority, `T/L/V/C` date,
  label, project, comment, `Ctrl+Z` undo. Press `?` for the full list. Single-key shortcuts can
  be turned off.
- **Claude helpers** (artifact only, run only when you ask): Plan my day, estimate a duration,
  break a task into sub-tasks, and Quick Add help when the parser isn't sure.
- **Phone-ready:** bottom navigation, a floating + button, no sideways scrolling, light and dark
  themes, keyboard and screen-reader support.

## Try these first

1. `Q` → `Read the contract today 1h p1` → open **Calendar**: the block sits in your next free hour.
2. Drag that block somewhere else in Google Calendar, then click the sync chip: the app follows and
   locks the block.
3. `Q` → `Water plants every! 3 days` → complete it: the next one is due 3 days after today.

## Known limits

- The artifact syncs only while it is open; there is no background sync.
- Connectors inside artifacts in the Claude mobile app are unverified. Without them the app runs
  locally and shows a banner.
- Several devices or tabs: one at a time talks to the calendar (a short lease). The others keep
  working and pick up its changes on their next poll (every 3 minutes). Edits to the same task on
  two devices at once: the later save wins. In the hosted app, a second tab of the same browser is
  read-only, with a banner.
- The hosted app has no calendar sync until the owner creates a Google OAuth client
  ([`docs/GOOGLE_SETUP.md`](docs/GOOGLE_SETUP.md)). Its access token lives in memory: after a
  reload, or about an hour later, click Connect again.
- The Google connector exposes no `extendedProperties` or `syncToken`, so the app finds its events
  with a description marker and polls a window of dates every 3 minutes while open (default: 1 day
  back, 14 days ahead). Calendar links for blocks older than that window are forgotten (the events
  stay in your calendar as history).
- Single-user only: no sharing, assignees or collaboration.
- The hosted app is not deployed yet: see [`docs/BLOCKERS.md`](docs/BLOCKERS.md) for the one owner
  step.

## Develop

```bash
npm ci
```

```bash
npm run dev
```

| Command                                                       | What it does                                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `npm test`                                                    | Unit and property tests (Vitest, fast-check with a fixed seed)                                   |
| `npm run test:coverage`                                       | Same, with the ≥80% line-coverage gate on `src/domain`, `src/scheduler`, `src/sync`              |
| `npm run typecheck` / `npm run lint` / `npm run format:check` | Static checks                                                                                    |
| `npm run build:web`                                           | Hosted PWA → `dist/`                                                                             |
| `npm run build:artifact`                                      | claude.ai artifact → `dist-artifact/index.html` (single file, no external requests)              |
| `npm run e2e`                                                 | Playwright: the artifact with a fake claude.ai runtime, plus the web build, on desktop and phone |
| `BASE_URL=https://… npm run e2e:web`                          | Smoke-test a live deployment                                                                     |

Code map: `src/domain` (models, Quick Add, recurrence, filters, undo, import/export),
`src/scheduler` (pure, deterministic planner), `src/sync` (reconcile engine and providers),
`src/platform` (storage, calendar, busy and AI adapters for each mode), `src/ui` (React views).

Docs: [`SPEC`](docs/SPEC.md), [`DECISIONS`](docs/DECISIONS.md), [`MANUAL_TEST`](docs/MANUAL_TEST.md),
[`GOOGLE_SETUP`](docs/GOOGLE_SETUP.md), [`BLOCKERS`](docs/BLOCKERS.md).
