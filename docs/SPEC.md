# 1-2Task: v1 build spec

- Repo: `CarloCalvanico/1-2task` (public; already created, `main` has a README).
- Written 2026-11-28 from the owner's interview answers and competitor research (Appendix A).
- This file reaches you as an attachment to a fresh session. Copy it into the repo as `docs/SPEC.md` in the first commit. If the two differ, `docs/SPEC.md` is the one that counts.

---

## 0. Run rules (read first)

This spec runs unattended under `/goal`. The owner chose **full autonomy with self-merge**. For this repo and this run, the rules below override the owner's global CLAUDE.md.

### Overrides
- **No questions to the owner.**
  - When a choice is ambiguous, pick the most conventional option that fits this spec.
  - Log it in `docs/DECISIONS.md`: date, decision, alternatives, why. Then continue.
- **When blocked** (missing access, a connector refuses, a tool is unavailable):
  - Record it in `docs/BLOCKERS.md`, work around it and finish everything else.
  - Then send a PushNotification naming the single action the owner must take.
  - Never present fake results as real.
- **Scope.** This spec is the scope. The CLAUDE.md rule to propose, not do, is waived.
  - You may add files, restructure, and add dependencies.
  - A dependency must be well known, maintained (a release in the last 12 months) and permissively licensed (MIT, Apache-2.0, BSD or ISC).
- **Git.**
  - One branch per milestone: `claude/m<N>-<slug>`. Open a PR per milestone.
  - **Merge it into `main` yourself** once CI or local tests pass and the review findings are fixed. The CLAUDE.md "never merge / never push main" rule is waived for this repo only.
  - If merging via the API is unavailable, fast-forward instead: `git push origin <branch>:main`.
  - Still forbidden: force-push, rewriting pushed history, deleting branches or tags, touching any other repository.
- **Allowed without asking:**
  - Publishing and republishing the private claude.ai artifact, and writing to its db.
  - Creating a Vercel project and deploying it.
  - Google Calendar reads and test writes, per §8.
  - Opening and merging PRs.
  - Push notifications: at M5, at the end, and when blocked.

### Skills
- The owner uploaded their personal skills to claude.ai so this session has them. At the start, run `ListSkills` and record in `docs/DECISIONS.md` which ones you'll use (e.g. testing, code review, documentation, artifact design).
- Don't run interview or kickoff skills (`interview`, formerly `context`). The interview already happened, and its answers are this spec.
- If a skill conflicts with this spec, the spec wins.

### Kept from CLAUDE.md
- **TDD** for all code in `src/`: write the failing test first.
- **Independent review before every merge:**
  - Spawn a fresh subagent with no access to your reasoning. Give it the goal, the diff and how the change was tested.
  - Ask for issues by severity, with no edits.
  - Fix or rebut each issue. Put "Review: same-vendor (Claude subagent)" and the outcome in the PR body.
- **Evidence before "done":** run the tests and the build, and paste the counts.
- **Scratch files** go in `.agents/scratch/`, which is gitignored.
- **Never commit** secrets, `.env*` files or personal data.
- **Property tests** use a fixed seed, recorded in the test file.
- **Public repo.** Never commit real calendar data: event titles, names, emails, ids. Fixtures built from real connector responses keep the **shape only**, and every value is replaced with synthetic data.

### Permission prompts
The session runs in Auto mode. If a tool call waits for approval, keep working on whatever doesn't depend on it.

---

## 1. Product

1-2Task is a Todoist-grade task manager. It auto-slots tasks into Google Calendar around your meetings and keeps calendar and tasks in two-way sync.

One codebase, two targets:

| Target | Storage | Calendars | AI | Notes |
|---|---|---|---|---|
| **Artifact** (primary; v1 must fully work here) | artifact `db`, private path `data/users/<userId>/` | the viewer's claude.ai connectors via the `mcp` capability: Google Calendar (read/write) and Microsoft 365 (Outlook, read-only busy time) | `sample` capability | Single-file page on claude.ai. No setup for the owner. Syncs only while the page is open. |
| **Hosted web app** (Vercel, public URL) | IndexedDB in the browser. No server, no accounts. | Google Calendar via the Google Identity Services token client, enabled only when `VITE_GOOGLE_CLIENT_ID` is set | off | Installable PWA. The owner creates the OAuth client later; write `docs/GOOGLE_SETUP.md` with exact click-by-click steps. |

---

## 2. Features (v1)

### 2.1 Tasks and organization (matching Todoist)
- **Views:**
  - Inbox, Today (including overdue), Upcoming (7-day agenda plus scheduled blocks).
  - Project, label and saved-filter views. Search.
- **Data:**
  - Projects: colour, favourite, archive, and a time map (§3). Seeded with Inbox (Work time map) and a "Personal" project (Personal time map).
  - Sections, nested subtasks that can collapse, priorities P1–P4, labels.
  - Comments and notes (light markdown).
  - Due date with optional time, a separate deadline, a duration estimate, recurrence.
- **Quick Add** (`Q`): natural-language parsing with live highlighting of recognised tokens. Whatever is left over becomes the title.
  - Tokens: `#Project`, `/Section`, labels as `@label` **and** `%label`, `p1`–`p4`.
  - Dates:
    - Relative: today, tod, tomorrow, tom, next mon, in 5 days, end of month, mid jan, no date.
    - Absolute: jan 3, 3/1 (US order).
    - With time: "tomorrow 5pm", "tom morning".
  - Durations: `30m`, `1h30`, `for 45m`, `9:30-10:00`.
  - Deadline: `{phrase}`.
  - Recurrence:
    - Basic: every day, every weekday, every other fri.
    - Workdays: every 3 workday, every last workday 3pm.
    - Ordinal: every 1st wed jan.
    - From completion: `every! 10 days` and the equivalent `after 10 days`.
    - Bounds: starting X, until X / ending X, for 3 weeks.
  - Optional reminder: `!30m`.
- **Recurrence semantics:** `every` counts from the due date, `every!` from completion. Completing a recurring task advances it to the next occurrence and keeps the history.
- **Filter language** (Todoist-style; saved filters):
  - Operators: `|`, `&`, `!`, `()`, `,` (separate lists).
  - Location: `#p`, `##p` (including subprojects), `/section`, `@label`.
  - Priority and dates: `p1`…`p4`, `today`, `tomorrow`, `overdue`.
  - Missing fields: `no date`, `no time`, `no deadline`, `no labels`.
  - Type: `recurring`, `subtask`.
  - Date ranges: `due before:` / `due after:`, `deadline before:`, `next N days`.
  - Text: `search: text`.
  - Calendar state: `scheduled` and `unscheduled`.
- **Layouts:**
  - List.
  - Board: sections as columns, drag between them.
  - Calendar day/week: task blocks plus busy events. Drag to move or resize. A side panel lists unscheduled tasks to drag onto the calendar.
- **Reminders** while the page is open: the Notification API when permitted, otherwise a toast.
- **Keyboard shortcuts:**
  - Navigation: `Q` add, `/` search, `Cmd/Ctrl+K` command palette, `G`+`I/T/U/F` go to view.
  - Task actions: `E` complete, `T` date, `1-4` priority, `L` label, `V` move, `C` comment, `X` select, `J/K` move between tasks.
  - Editing: `Ctrl+]`/`Ctrl+[` indent/outdent, `Cmd/Ctrl+Z` undo, `Shift+Cmd/Ctrl+Z` redo.
  - `?` opens the shortcut sheet.
- **Undo/redo** for every change, with an "Undo" toast.
- **Stats:** completed per day and week, streaks, daily/weekly goals (default 5 and 25), vacation mode.
- **Import/export:** import Todoist's CSV template; export and import a JSON backup.
- **Look:**
  - Light, dark or follow the system.
  - **Phone first:** bottom nav, swipe to complete or schedule, 44px touch targets.
  - WCAG AA: contrast, full keyboard use, ARIA.
- **Out of v1:** sharing, attachments, email-to-task, location reminders.

### 2.2 Claude AI helpers
Artifact only, via the `sample` capability. All optional; the app works fully without them.
- **Quick Add fallback** when the deterministic parser's confidence is low. Show the parse and let the user accept it.
- **Duration estimate** for tasks that have none.
- **"Break into subtasks."**
- **"Plan my day":** a staged proposal the user applies.

Rules:
- Call only on a user action, never in a loop on load.
- If the result is `not_granted`, hide the feature. If it's `rate_limited`, back off.

---

## 3. Scheduling engine

A pure, deterministic function in `src/scheduler/`:
`plan({tasks, busy, existingBlocks, settings, now}) -> {blocks, unfit, atRisk, diff}`

### Defaults (all editable in Settings)
- **Time zone:** `America/New_York`. All maths happens in the settings time zone and must be correct across DST changes.
- **Time maps:**
  - **Work:** Mon–Fri 09:00–18:00.
  - **Personal:** Mon–Fri 18:00–21:00, and Sat–Sun 10:00–18:00.
  - Each task uses its project's time map.
- **Block rules:**
  - Default duration 30 min.
  - 10 min gap between blocks and around meetings.
  - Lunch 12:30–13:30 kept free.
  - At most 5 h of task blocks per day.
- **Chunking:** tasks over 120 min split into chunks of 30–120 min. Minimum chunk 30 min.
- **Ordering:** overdue, then nearest deadline, then priority, then oldest.
- **Due dates and deadlines:**
  - A due date without a time means "work on it that day": place it that day if possible, otherwise at the earliest slot after, with a flag.
  - A due date with a time means a fixed, pinned block.
  - A deadline is a hard cutoff. If it can't be met, add the task to `atRisk`.

### What counts as busy
- Busy: Google events with availability BUSY across the owner's own calendars, plus Outlook events that aren't free.
- Ignore:
  - Declined events.
  - All-day events, unless marked busy.
  - The app's own blocks, since those are the output.

### Never
- Place a block in the past.
- Move a pinned or locked block, or a past block.
- Touch any event the app didn't create.

### When to reschedule
- **Triggers:**
  - A task is created, edited or completed.
  - A busy event appears or moves over a block.
  - A block's end passes and the task isn't done: move it to the next slot and count it as missed.
  - Settings change.
- **Stability:** keep valid future blocks where they are. Move only what conflicts or what higher-priority work pushes out.
- **"Couldn't fit"** list in the UI, with a reason for each task.
- **Preview-first switch** (default **off**): when on, changes are staged as a create/move/delete diff and the user applies them.

### Extras (each behind a setting that defaults to off)
- **Free→busy defence:** blocks are written as FREE, and switch to BUSY within N work hours of the deadline (default 24) or when the block is the last slot that still works.
- **Flexible habits:** a recurring routine with an ideal time, a window, a duration, a minimum duration it shrinks to when the day is full, and days of the week. Skipping isn't deleting: a skipped instance doesn't move, while a deleted one is placed again.
- **Time maps:** user-defined named weekly windows (e.g. Deep work Mon–Fri 9–12, Admin 16–18). Projects and labels map to one; Work and Personal are the defaults.

### Property tests
Use fast-check with a fixed seed. Invariants:
- No overlap with busy time or with other blocks, buffers included.
- Every block sits inside its allowed window.
- The daily cap holds.
- Pinned blocks stay unchanged.
- The same input gives the same output.
- Stability: with no conflicting change, existing blocks don't move.

---

## 4. Calendar sync

### 4.1 Connector facts
Read from this session's tool schemas on 2026-11-28. Check them again with `listTools`/`describeTool` before building the manifest.

**Google Calendar connector** (manifest `server`: "Google Calendar"):
- Tools: `list_calendars`, `list_events`, `get_event`, `create_event`, `update_event`, `delete_event`, `search_events`, `suggest_time`.
- `list_events` arguments:
  - `calendarId`; `startTime`/`endTime` as local ISO with **no offset and no Z**, plus a `timeZone` argument.
  - `fullText`, `orderBy` (`startTime` or `lastModified`), `pageSize` (≤250), `pageToken`.
- `create_event` arguments:
  - Core: `summary`, `startTime`, `endTime`, `timeZone`, `description`, `calendarId` (default primary).
  - Appearance and availability: `colorId`, `availability` (`AVAILABILITY_BUSY` or `AVAILABILITY_FREE`).
  - Other: `notificationLevel` (`NONE`), `eventType`, `recurrenceData`.
- `update_event` arguments: `eventId` plus only the changed fields.
- **Not exposed:** `extendedProperties`, client-set event ids, `syncToken`, push channels. Consequences:
  - **Tag app-owned events** with a machine marker on the last line of the description: `1-2task:<taskId>:<blockId>`. Also keep a local map of blockId ↔ eventId.
  - An event is **app-owned only if its id is in the local map AND its marker matches.** Never edit or delete anything else.
  - **Sync by window polling:**
    - Poll every 3 min while the page is visible, on focus, and right after local changes.
    - Window: now−1 day to now+14 days (configurable).
    - Diff against the previous snapshot.
- **Idempotent creates.** Before retrying a create, search with `fullText` for the marker so a retry never duplicates an event.

**Microsoft 365 connector** (manifest `server`: "Microsoft 365"):
- Tool: `outlook_calendar_search`, with `query: "*"`, `afterDateTime`, `beforeDateTime`, `limit` ≤25 and `offset` paging.
- Times come back as wall-clock time plus a named time zone. Normalise them.
- Read-only, busy time only. If it's unavailable from the page, skip it quietly and show the status in Settings.

### 4.2 App → calendar
- **One block = one single, non-recurring event in the owner's primary calendar.**
  - Title: the task title. Description: a notes summary, then the marker line.
  - A constant `colorId` (setting; pick a distinct colour). Availability BUSY, or FREE under free→busy defence.
  - `notificationLevel: NONE`, no attendees, no Meet link.
- **Task completed:** the title gets a "✓ " prefix and availability becomes FREE. The event stays, as history.
- **Task deleted or unscheduled:** the event is deleted.

### 4.3 Calendar → app (two-way)
- **Block moved or resized in Google Calendar:** update the task's block and **lock** it.
- **Block deleted in Google Calendar:** unschedule the task, keeping the task, and set `autoSchedule=false` so the scheduler doesn't fight the user. Show a badge with a one-tap re-enable.
- **Block renamed:** rename the task, ignoring the ✓ prefix.
- **`todo:` / `task:` events** in any of the owner's calendars, case-insensitive:
  - Import each once as a task. Run the rest of the title through the Quick Add parser.
  - The event's time becomes the task's pinned, external scheduled time.
  - **The source event is never modified.**
  - Store its id so it isn't imported again.
- **Conflicts:** last writer wins by timestamp, and the calendar wins over an app move queued before the last poll. Record conflicts in a sync log panel.
- **Robustness:** exponential backoff, an offline queue, and a sync status with the last-synced time in the UI.

### 4.4 Code structure
- `src/sync/reconcile.ts` is pure: `(localState, remoteSnapshot, previousSnapshot) -> actions[]`. Unit-test every rule above.
- Providers are thin adapters, each implementing one interface:
  - `ConnectorCalendar` for the artifact (`mcp`).
  - `GoogleApiCalendar` for the hosted app (GIS).
  - `OutlookBusy` for read-only busy time.
  - `MockCalendar` for tests, built from anonymised real response shapes.

---

## 5. Architecture
- **Stack:** TypeScript (strict), React 18, Vite. Pick a small store, a time-zone-aware date library, fast-check, Vitest, Playwright, ESLint and Prettier. Log the choices in DECISIONS.
- **Layout:**
  - `src/domain`: models, Quick Add parser, recurrence, filters, undo, import/export.
  - `src/scheduler`.
  - `src/sync`.
  - `src/platform`:
    - Storage: ArtifactDb, IndexedDb, Memory.
    - Calendar: Connector, GoogleApi, Mock.
    - Busy: Outlook.
    - AI: Sample, None.
  - `src/ui`.
- **Mode detection:** artifact mode when `typeof window.claude?.use === "function"`, otherwise web mode.
- **Builds:**
  - `npm run build:artifact` produces a single file, `dist-artifact/index.html` (e.g. with vite-plugin-singlefile). No external requests.
  - `npm run build:web` produces the PWA for Vercel.
- **Before writing artifact code:** load the `artifact-design` and `artifact-capabilities` skills, and read `claude.d.ts`, `mcp.d.ts`, `db.d.ts` and `sample.d.ts`.
- **Capabilities:**
  ```
  { db: {}, user: {},
    mcp: { servers: [
      { server: "Google Calendar", tools: [ <only the tools used> ] },
      { server: "Microsoft 365", tools: ["outlook_calendar_search"] } ] },
    sample: {} }
  ```
- **Handle `null` from every `claude.use()`.** Fall back to local-only mode with a banner, and use a 10 s load timeout. Never put connector data into innerHTML.
- **Artifact page contract:** title `1-2Task`, colour tokens with dark mode as the artifact-design skill describes, 16px gutters, no horizontal scroll at phone width.
- **CI** (GitHub Actions), on PRs and on main: typecheck, lint, tests, both builds.

---

## 6. Milestones
Each milestone goes branch → PR → review → merge.

- **M0 Setup:**
  - If the session doesn't already have the repo checked out: `add_repo` CarloCalvanico/1-2task with push access, clone it, register the root.
  - Commit this file as `docs/SPEC.md`.
  - Scaffold, CI, `.gitignore` (`.agents/`, `node_modules`, `dist*`, `.env*`), `docs/DECISIONS.md`.
  - Commit a project `.claude/settings.json` that allows the routine read-only and npm commands, to cut down on prompts.
- **M1 Domain** (TDD): models, Quick Add parser, recurrence, filters, undo, import/export.
- **M2 Scheduler** (TDD): core, extras and property tests.
- **M3 Sync** (TDD):
  - The reconcile core and all providers.
  - Mock calendar built from anonymised real shapes.
  - The live check from §8.
- **M4 UI:** every view, shortcuts, phone layout, accessibility, AI helpers.
- **M5 Artifact:**
  - Build the single file.
  - Playwright smoke test of the built file, with a fake `window.claude.use` that serves fake db/mcp/sample/user.
  - Publish, then `ArtifactData list` each collection.
  - Push-notify the owner with the link.
- **M6 Hosted:**
  - Create the Vercel project and deploy. If a Git-linked deploy isn't possible, deploy the built output directly.
  - Smoke-check the live URL with Playwright.
  - PWA manifest, `docs/GOOGLE_SETUP.md`.
- **M7 Handoff:**
  - README: what it is, the links, how to use it, its limits.
  - `docs/MANUAL_TEST.md`: a 5-minute checklist for phone and desktop.
  - A final review of the whole repo by a fresh subagent; fix the findings.
  - Everything merged, CI green on main.
  - Final push notification with the artifact link, the Vercel URL and the 3 things to try first.

---

## 7. Definition of done
- **Artifact** published. It opens and works with no connectors (local mode) and with them. The connector path is verified as far as the session allows: the Playwright fakes, plus live reads through the session's own connector tools.
- **Vercel URL** is live and loads.
- **Tests** are green, with counts reported. Line coverage is at least 80% on `src/domain`, `src/scheduler` and `src/sync`.
- **Every milestone** reviewed and merged into main. CI green on main.
- **Docs:** README, DECISIONS, BLOCKERS (if any), MANUAL_TEST and GOOGLE_SETUP all exist.
- **Push notification** sent.

---

## 8. Live calendar testing rules
- **Reads:** allowed on all of the owner's Google and Outlook calendars, to learn the response shapes. Never commit the values.
- **Writes:**
  - Only events titled `[1-2Task test] …`, in the primary calendar, at least 3 days ahead.
  - 15 min long, no attendees, `notificationLevel: NONE`.
  - At most 5 per run, each deleted in the same run.
  - Log the ids created and deleted in `.agents/scratch/` (not committed), and confirm each deletion with `get_event` or `list_events`.
- **Never** update or delete any other event.

---

## 9. Known limits (state them in the README)
- The artifact syncs only while it's open; there's no background sync.
- Whether connectors work in artifacts inside the Claude mobile app is unverified, so the page must keep working without them.
- The hosted app has no calendar sync until the owner creates a Google OAuth client (`docs/GOOGLE_SETUP.md`).
- The Google connector exposes no extendedProperties or syncToken, so the app uses description markers and window polling.

---

## Appendix A: competitor research (2026-11-28, official docs)


Sources: official help/API docs, read 2026-11-28. "unverified" = no official confirmation.

## (a) Todoist parity checklist

- **Quick Add:** `#project /section %label p1-p3 +assignee !reminder {deadline}`; `Q` opens. `@label` retiring end-2026. [QA](https://www.todoist.com/help/articles/use-task-quick-add-in-todoist-va4Lhpzz)
- **Duration:** `for 45m`, or `9:30-10:00`; max 24h. [dur](https://todoist.com/help/articles/set-a-task-duration-L1kYkZv8d)
- **Dates:** "next week", "end of month", "mid January", "in 5 days", "tom morning", "no date". [dates](https://www.todoist.com/help/articles/introduction-to-dates-and-time-q7VobO)
- **Recurrence:** [rec](https://www.todoist.com/help/articles/introduction-to-recurring-dates-YUYVJJAV)
  - `every` counts from the due date, `every!` from completion; "after 10 days" = `every! 10 days`.
  - "every other fri" starts on the 2nd Friday out.
  - Also: "every 3 workday", "every last workday at 3pm", "every 1st wed jan".
  - Bounds: "starting 3 Jan", "until/ending aug 3", "for 3 weeks".
  - "every 3rd workday" (ordinal form) is not documented: unverified.
- **Views:** Inbox, Today, Upcoming, Filters & Labels, Productivity. Layouts: list, board, table, and calendar (Pro; week/3-day/month, with a "No date" drag panel). [cal](https://todoist.com/help/articles/use-the-calendar-layout-in-todoist-lPHRQTu0o)
- **Filters:** [filters](https://todoist.com/help/articles/360000031059)
  - Operators: `| & ! , () # ## / * \`.
  - Keywords: `search:`, `due/deadline/created before:/after:`, `overdue`, `no date|time|deadline|labels`, `recurring`, `subtask`, `assigned to:`, `next 5 days`.
  - Can't filter on: duration, completed tasks, comments.
- **Deadline vs date:** the date is when you plan to work on it; the deadline is a hard cutoff, non-recurring (Pro). [dl](https://www.todoist.com/help/articles/introduction-to-deadlines-in-todoist-uMqbSLM6U)
- **Also:** sections, sub-tasks, comments. Reminders: automatic (30 min before), custom, location; plan limits unverified. Karma: 8 levels, goals 5/day and 25/week, streaks, vacation mode. [karma](https://www.todoist.com/help/todoist/features/introduction-to-karma-OgWkWy)
- **Shortcuts:** [keys](https://www.todoist.com/help/articles/use-keyboard-shortcuts-in-todoist-Wyovn2)
  - Navigation: `Q` add, `/` search, `Cmd+K` command menu, `G`+`I/T/U` go to view.
  - Task actions: `E` complete, `T` date, `1-4` priority, `L` label, `V` move, `C` comment, `X` select.
  - Editing: `Ctrl+]`/`Ctrl+[` indent/outdent, `Cmd+Z` undo.
- **GCal integration** (two-way, but only for linked tasks): [gcal](https://www.todoist.com/help/articles/use-the-calendar-integration-rCqwLCt3G)
  - Writes to a separate "Todoist" calendar, which doesn't affect your free/busy.
  - GCal events appear read-only in Todoist.
  - Moving or renaming an event in GCal updates the task.
  - Cancelling the event removes the task; deleting it leaves the task.
  - New events added to that calendar don't create tasks.
  - Single-instance recurring edits don't sync.
  - Turning sync off wipes the whole "Todoist" calendar.

## (b) Auto-scheduling behaviors

| Product | Placement rules | Reschedule behavior | Where blocks go |
|---|---|---|---|
| **Motion** | Ranks by priority (ASAP→Low), deadline and duration. Duration is required. Uses work schedules and breaks, and only Busy events block time. Per-task minimum chunk (15m, unverified). A hard deadline can break work hours; blockers set order. [1](https://www.usemotion.com/help/time-management/auto-scheduling/reference-auto-scheduling/what-auto-scheduling-considers) [2](https://www.usemotion.com/help/project-management/task/task-scheduling-faq) | Automatic on new meetings or higher-priority work. Past-due tasks go to the next slot. Shows "Could not fit" when nothing fits. [3](https://www.usemotion.com/help/time-management/auto-scheduling/reference-auto-scheduling/how-auto-scheduling-works-behind-the-scenes) | Main calendar: hidden, all Free, or Busy only when at risk. [4](https://www.usemotion.com/help/project-management/task/reference-tasks/free-vs-busy-tasks-in-motion) Write-back from GCal: unverified. |
| **Reclaim 2.0** | Priorities P1-P4; outside events are Critical and never overbooked. [5](https://help.reclaim.ai/en/articles/17125013-priorities-overview-schedule-around-what-matters-most) Habits: ideal time, a window, and a minimum duration it can shrink to. [6](https://help.reclaim.ai/en/articles/17124978-habit-agent-overview-automate-recurring-routines) **Tasks no longer get their own blocks**; they are suggested inside Focus time. [7](https://help.reclaim.ai/en/articles/17438753-switching-from-reclaim-1-0-to-2-0) | Moves flexible items for meetings. Dragging locks an item. Deleting a Habit reschedules it; skipping doesn't. Changes are staged in Preview Mode. [8](https://help.reclaim.ai/en/articles/15280604-reclaim-2-0-faq) | Primary calendar, selectable per feature. [9](https://help.reclaim.ai/en/articles/5202336-how-to-use-reclaim-with-your-existing-calendars) Free→Busy flip, marked by 🆓/🛡️/🔒 title emojis. [10](https://help.reclaim.ai/en/articles/6968568-how-emojis-work-in-reclaim) |
| **Akiflow** | Mostly manual: you build recurring Time Slots and the AI proposes a day plan for you to approve. Placement logic unverified. [11](https://product.akiflow.com/help/articles/3089241-time-slots) | "Replan undone" suggests the next slot. No automatic moves. | Only *locked* items become events (off by default). Visibility: Public, Private, or "Busy". [12](https://product.akiflow.com/en/help/articles/3677363-time-blocking-101) |
| **Sunsama** | Press `X`: takes the first free spot that day. Default 30m; per-channel hours; 0-15m gap. Splits a task into at most 3 blocks. Ignores free, declined and all-day events. [13](https://help.sunsama.com/docs/usage-guides/timeboxing/timeboxing-auto-scheduling) | Automatic on overlap or early finish. Never moves meetings or past days. | A chosen calendar (per channel) or a private one. Blocking per event. [14](https://help.sunsama.com/docs/calendar-integration) |
| **Morgen** | Fills Frames (weekly templates with task filters) by priority and due date. Never places tasks over events. [15](https://www.morgen.so/guides/plan-your-day-using-the-ai-planner) | Not automatic: the next day it asks what to do with incomplete tasks. Preview first. | Default calendar, can be overridden per task (snippet). |
| **SkedPal** | Time Maps plus priority. The deadline is only a reference. Busy events block time; Free/"sidelined" events don't. [16](https://docs.skedpal.com/calendar/using-the-skedpal-calendar) | Flexible tasks move automatically; pinned blocks stay put. Applied on "Update Schedule". [17](https://docs.skedpal.com/introduction-to-planning) | A "SkedPal" calendar, synced as Free or Busy, one-way (read-only in Google). [18](https://docs.skedpal.com/connecting-your-google-calendar) |
| **TickTick** | None: manual drag onto the timeline. | Manual. | Each list maps to one Google calendar, two-way (pulled events tagged "GCal"). [19](https://help.ticktick.com/articles/7055781593733922816) |

## (c) GCal sync conventions

- **Tag owned events:** use `extendedProperties.private`. [ep](https://developers.google.com/workspace/calendar/api/guides/extended-properties)
  - Private properties stay on one calendar's copy; shared ones are visible to and editable by all attendees.
  - Limits: key ≤44 chars, value ≤1024 chars, 300 properties / 32kB per event.
  - Use `patch`: an `update` without the property deletes it.
- **Event IDs:** a client-set `id` must be base32hex, 5-1024 chars. Use UUIDs. [events](https://developers.google.com/workspace/calendar/api/v3/reference/events)
- **Incremental sync:** [sync](https://developers.google.com/workspace/calendar/api/guides/sync)
  - Save `nextSyncToken` from the last page.
  - On 410 Gone, do a full resync.
  - `syncToken` excludes `privateExtendedProperty`, `q`, `timeMin` and `timeMax`, so filter owned events client-side. [list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list)
- **Deletes:** come back as `status:"cancelled"`, and only `id` is guaranteed.
- **`transparency`:** `opaque` = Busy (default), `transparent` = Available.
- **Color:** `colorId` is an index into the `colors` palette. It is now superseded by `eventLabelId` (≤200 labels per calendar; requires `?eventLabelVersion=1`). [labels](https://developers.google.com/workspace/calendar/api/guides/labels)
- **Recurring events:** instances carry `recurringEventId` and `originalStartTime`. Editing one instance creates an exception. Write blocks as single events. [rec](https://developers.google.com/workspace/calendar/api/guides/recurringevents)
- **Push:** `events.watch` sends no body and is "not 100% reliable", so pull with the sync token and keep polling. [push](https://developers.google.com/workspace/calendar/api/guides/push)
- **Concurrency:** etag/`If-Match` behavior is unverified.

## (d) Top 5 to copy

1. **Free→Busy defense** (Reclaim, Motion, SkedPal): you stay bookable until a block is the last viable slot.
2. **Preview before write** (Reclaim, Morgen, Akiflow): no surprise moves or attendee notifications.
3. **Drag = lock; never move meetings or past days** (Reclaim, SkedPal, Sunsama): the schedule stays predictable.
4. **Flexible Habits:** ideal time, window, shrink to a minimum, and skip≠delete. Handles routines without rigid recurring events.
5. **Time Maps/Frames:** users choose which kind of work goes in which hours, which places tasks better than availability alone.
