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

## 2026-11-28 — M1 domain: parsing and recurrence conventions

The spec lists the phrases; where Todoist's behaviour is undocumented or ambiguous, these choices were
made (all covered by tests in `src/domain/dates/parseDate.test.ts` and `src/domain/recurrence.test.ts`):

- **Weekday names** ("fri") mean the next such day on or after today, so typing "sat" on a Saturday
  gives today. "next fri" is Friday of next week (weeks start Monday); "next week" is next Monday.
- **Dates without a year** resolve to the next occurrence on or after today; "3/1" is US order
  (March 1); "mid jan" is the 15th.
- **Time alone** ("5pm") means today, or tomorrow if that time has passed. Named times: morning 09:00,
  afternoon 13:00, evening 19:00, tonight 20:00, noon 12:00. Bare numbers are never times.
- **"every other fri"** starts on the 2nd Friday out (Appendix A). Created on a Friday, that Friday
  counts as the first.
- **"every" from the due date:** the next occurrence is strictly after both the old due date and the
  completion date, so completing an overdue daily task lands tomorrow. **"every!" / "after"** counts
  from the completion date.
- **Plain monthly/yearly rules** are anchored to the first date's day (`byMonthDay`), so Jan 31 →
  Feb 28 → Mar 31 rather than drifting to the 28th.
- **Quick Add:** `#Name` matches the longest existing project name (multi-word names work); an unknown
  name becomes a new project, created on save. `/Section` prefers sections of the chosen project.
  `@`/`%` labels and `#`/`/` tokens only count at the start of a word, so e-mail addresses and dates
  like 3/1 stay intact. Bare durations need no space (`30m`, `1h30`) unless prefixed by `for`.
  Confidence drops for unparsed date-like words (including near-misspellings such as "tomorow"), an
  empty title or a bad deadline; below 0.7 the UI offers the optional AI fallback.
- **Filters:** `no time` means "no due time" (dated or not); `overdue` includes timed tasks due earlier
  today; `next N days` is today through today+N−1; names and phrases run until `& | ) ,`.
- **Completing a parent** completes its open subtasks (Todoist behaviour). Completing a recurring
  parent only advances the parent.
- **Deleting a project or section** deletes its tasks (Todoist behaviour); the Inbox can't be deleted.
- **Stats:** days off, vacation days and (in vacation mode) today are skipped by streaks, neither
  breaking nor extending them; today counts toward the streak only once its goal is met. Goals default
  to 5/day and 25/week (Todoist Karma).
- **Reminders** fire `minutesBefore` real minutes before the due time (09:00 local for date-only
  tasks) and re-arm per occurrence of a recurring task.
- **Notes markdown** is parsed to a small AST and rendered with React, never as HTML; only `http:`,
  `https:` and `mailto:` links become links.
- **After the M1 review:** clock times without am/pm from 1:00 to 7:59 mean the afternoon ("at 3:15"
  → 15:15) unless written with a leading zero ("03:15"); only `am`/`pm` count as meridiems; a bare
  ordinal is a date only after "the"/"on" ("1st draft" stays text); `#42` is never a project.
  "every!"/"after" monthly rules count from the completion date (no day anchoring).
- **Todoist CSV priority:** `PRIORITY` 1 = p1 (highest) … 4 = p4, per Todoist's "Format a CSV file"
  help page (checked 2026-11-28). An empty cell imports as p4, the app's default.
- **Known limitation:** filter names and phrases can't contain `& | ) ,` (no escape syntax yet).

## 2026-11-28 — M2 scheduler choices

- **What gets scheduled:** open tasks with `autoSchedule` on that have a due date, a deadline or an
  explicit duration. Undated tasks without a duration ("someday" items) stay off the calendar; the
  calendar side panel lets the user drag them on. Parents with open subtasks are skipped unless they
  have their own duration (the subtasks carry the work).
- **Rank:** overdue → nearest deadline → priority → due date → oldest → id (the spec's order, with due
  date and id added as deterministic tie-breakers).
- **Missed blocks:** past blocks are never moved (spec "Never"). When every planned block of an open
  task has passed, the whole task is placed again at the next slot and the new blocks carry
  `missedCount + 1`. Partly elapsed chunked work (some chunks still ahead) counts as done.
- **Daily cap** counts every task block that day, including ones that already elapsed, so re-planning
  mid-day never pushes a day past 5 hours.
- **Pinned tasks** (due date with time) keep their time even over meetings; once that time has passed
  they are not re-placed automatically (the user chose the time).
- **Completed tasks' blocks** stay as history (FREE) and stop occupying time.
- **Push-out:** a task that can't land by its target day (due date, else deadline; today for overdue
  work) may evict flexible blocks of strictly lower-ranked tasks on those days, lowest rank and latest
  first. Each eviction is kept only if it lets more of the task land by the target day. A block
  placed after its due date for lack of room is re-placed on every run, so it moves back to the due
  day as soon as that day has room.
- **Habits:** placed before tasks, nearest the ideal time on a 5-minute grid, shrinking in 5-minute
  steps to the minimum. Habit blocks don't count toward the task cap and ignore lunch. A skipped
  instance keeps its block (as FREE) or gets none; a deleted instance is placed again, excluding its
  ideal slot so it doesn't reappear exactly where the user removed it. A skipped instance that was
  already placed keeps its time reserved (FREE in the calendar) so no task lands on top of it; an
  in-progress habit block is never moved.
- **Moving a block** locks it. Moving a pinned block reschedules the task's due date and time;
  resizing a task's only block sets the task's duration. Manual and external blocks are never changed
  by the scheduler.
- **Free→busy defence:** pinned and habit blocks are always BUSY. Other blocks are BUSY when the start
  is within N work hours (the task's own time map) of the deadline (or due date when there's no
  deadline), or when no other slot for the block exists before that cutoff.
- **Snapping and horizon:** starts snap up to 5 minutes; the scheduler plans 14 days ahead
  (`horizonDays`, editable).

## 2026-11-28 — M3 sync choices

Connector facts were re-checked against this session's tool schemas and one read-only call each
(`list_calendars`, `list_events`, `get_event`, `outlook_calendar_search`), plus the §8 live write
check (one `[1-2Task test]` event created, found by its marker, moved, deleted, deletion confirmed).
Fixtures in `src/sync/fixtures/` keep the observed shapes with invented values.

- **Owner's calendars:** `list_calendars` has no access-role field, but `list_events` returns
  `accessRole`; calendars with `accessRole: owner` count for busy time and `todo:` imports. The list is
  probed once a day (one tiny `list_events` per calendar). Subscribed feeds, holidays and shared
  calendars (reader) are ignored.
- **Busy rules:** a Google event is busy unless `availability` is `AVAILABILITY_FREE` or
  `transparency` is `transparent` (busy events carry no availability field). All-day events count only
  when explicitly marked busy. Working-location and birthday events never count. Declined
  invitations (self attendee `declined`) and cancelled events never count. Outlook: busy unless
  `showAs` is `free` or the event is cancelled; all-day only when `busy`/`oof`.
- **Outlook times** come back as wall-clock time plus a Windows zone name; they are converted with a
  CLDR Windows→IANA table (unknown zones fall back to UTC). The connector returns one content block
  per event, so the adapter parses every block rather than `payload`.
- **Event writes:** `notificationLevel: NONE` on create/update/delete, `useDefaultReminders: false`
  on create (the app has its own reminders, so blocks don't add popups), constant `colorId` 9
  (blueberry), availability BUSY or FREE (free→busy defence), no attendees or Meet.
- **Deletion detection:** a linked event missing from the window listing is looked up with
  `get_event` (up to 15 per pass) before the app concludes it was deleted, so moving an event far
  outside the window doesn't unschedule its task.
- **Imported `todo:` events:** timed ones become tasks with a pinned external block that follows the
  source event when it moves; all-day ones become tasks due that day. If the source event disappears
  the task stays, without its block.
- **Concurrency:** a sync pass runs from a snapshot; if the user edits meanwhile, the result is merged
  three-way at entity level (user edits win on conflict; the next pass reconciles with the calendar).
- **After the M3 review:**
  - Ownership is strict: an event carrying our marker is adopted only when it answers a create the
    app itself started (`pendingCreates`, recorded before the call) and was created after that
    attempt. A user's copy of an app event is never taken over.
  - If the user edits our marker line, the app stops managing that event and takes the task off the
    calendar (like a deletion) instead of creating a second event.
  - Marker ids are percent-encoded with `~`, so any task/block id round-trips.
  - Only a provider "not found" (404/410 or a not-found message) counts as a missing event; any other
    error leaves the link and the block alone. Imported `todo:` events are looked up in their own
    calendar before their block is dropped, and skipped when that calendar failed to list.
  - Writes that keep failing back off per block (30 min doubling, max 6 h) and the status shows
    "partial" instead of "ok".
  - Completing a recurring task keeps that occurrence's event as ✓ history (block `doneAt`) and books
    the next occurrence separately.
  - Notes and the block colour are pushed when they change.

## 2026-11-28 — M4 UI choices

- **Store:** one zustand vanilla store. User changes go through `dispatch` (an undo step, a
  re-plan, a debounced save and sync, an Undo toast); automatic changes (re-plans, sync pulls,
  reminders) use `amend` and never become undo steps.
- **Undo model:** each step stores the state the user's change started from and the state it
  produced, before the re-plan. Undo and redo apply `revertChange` on top of the present state.
  A value is put back only if it still holds what the change wrote: task fields count as units
  (`due` as a whole), and so do settings leaves and whole calendar blocks. Scheduler-owned block
  fields don't count as changes. Anything a sync changed since is kept, blocks of deleted tasks
  are dropped, and blocks put back are stamped for sync. A seeded property test covers random
  mixes.
- **Saving safety:** a failed first load is retried once. If it fails again, saves and calendar
  work are blocked and a banner asks for a reload, so stored data is never overwritten by an
  empty workspace.
- **Web sync starts only after Connect** (a click), so Google's token pop-up never opens by itself.
- **Accessibility:** dialogs trap focus and give it back; task rows are buttons; Escape leaves a
  text field before closing a panel; single-key shortcuts can be turned off (WCAG 2.1.4); colour
  tokens meet AA in both themes.
- **Per-viewer preferences** (layout per project, calendar mode, shortcuts on/off) live in
  `localStorage`, guarded; workspace data never does in artifact mode when `db` is granted.

## 2026-11-28 — M5 artifact choices

- **Page form:** `scripts/artifact-postbuild.mjs` turns the single-file build into the artifact page
  form: no doctype/html/head/body of our own (claude.ai adds its skeleton), `<title>1-2Task</title>`
  and the `claude:viewport-fit-sides` meta first, then a viewport meta (kept so the file also works
  opened on its own), styles, the root element and the script. The build fails if any script, link,
  image or iframe points to an external URL.
- **Capabilities** (only the tools the code calls): `db`, `user`, `sample`, `downloads` (the
  JSON backup export; without it, or if the viewer declines, the page shows copyable text), and
  `mcp` with Google Calendar `list_calendars`, `list_events`, `get_event`, `create_event`,
  `update_event`, `delete_event` and Microsoft 365 `outlook_calendar_search`. The argument names
  were checked against the live tool schemas on 2026-11-29, and one read of each connector
  confirmed the result shapes the parsers expect.
- **Routes:** hash routes avoid the names claude.ai reserves (`settings`, `sidebar`, `customize`,
  `upgrade`, `downloads`, `comment-*`); the settings page is `#options`.
- **Smoke test:** Playwright loads the built file from disk with a fake `window.claude.use`
  (`tests/e2e/fakeClaude.ts`) that serves db/user/mcp/sample with the shapes from the runtime's
  `.d.ts` files and records every call. The clock is fixed at Monday 2026-11-30 08:00 New York.
  Checked on desktop (1280×800) and Pixel 7: with all capabilities, a Quick Add is stored under
  `data/users/<uid>/` only and becomes a Google event with the marker, `notificationLevel: NONE`
  and no attendees; with no capabilities, the app runs locally with a banner; no horizontal scroll.
- **CI** runs the smoke test after `build:artifact` (`npx playwright install --with-deps chromium`,
  then `npm run e2e`).

## 2026-11-28 — M6 hosted web app

- **PWA:** hand-written `public/sw.js` (no new dependency). The build (`sw-precache` plugin in
  `vite.config.ts`) writes a build id and the hashed asset list into it, so each deploy gets its
  own cache with a shell and exactly the assets that shell references; old caches are deleted on
  activate. Page loads are network first; the offline fallback is the precached shell, never a
  page cached at runtime (so a 404 or error page can't become the offline app). Shell files and
  `/assets/*` are cache first, storing only good same-origin responses. Other origins (Google) are
  never touched. It registers only in the production web build over http(s); `__BUILD_TARGET__`
  lets the artifact build drop that code. Manifest and icons are in `public/` (icons rendered from
  `icon.svg`, plus a maskable 512 px one). The PWA tags are injected into `index.html` for the web
  build only, because the artifact must not reference other files.
- **Google sign-in:** the token client asks with `prompt: ''`, so Google shows the consent screen
  only until access is granted; after a reload, Connect closes the pop-up straight away.
- **Vercel:** `vercel.json` pins `npm ci`, `npm run build:web` and `dist`, sets `no-cache` on
  `sw.js` and immutable caching on `/assets/*`.
- **Smoke test:** `tests/e2e/web.spec.ts` runs against `vite preview` in CI, or against a live URL
  with `BASE_URL`. It checks load, IndexedDB persistence across a reload, the manifest, the
  service worker, an offline reload right after the first visit, the Google connect button, and no horizontal scroll, on
  desktop and Pixel 7.
- **Deploy blocked:** the connector gets 403 on project and deployment creation; see
  `docs/BLOCKERS.md`.

## 2026-11-29 — M7 handoff: findings from the final review

- **Several devices and tabs:**
  - **Sync records:** links, pending creates and imports are stored one db document per entry
    (`data/users/<uid>/sync/{links,pending,imported}/<id>`) and saved as diffs, like the workspace.
    A stale device can't delete a record it never saw.
  - **One tab or device talks to the calendar:** the holder of a short lease.
    - **Artifact db:** `acquire` on `data/users/<uid>/lease`, 2 minutes. Each page load has its own
      holder id, so tabs, a duplicated one included, compete like devices. On page exit the
      leader shortens its lease to 1 second (best effort), so a reload takes over right away.
    - **IndexedDB or localStorage,** where a save replaces everything: a Web Lock held for the
      tab's lifetime (a 90-second storage lease where the API is missing). A second tab is
      read-only, with a banner.
  - **Renewal:** every minute and on every pass, one call at a time. On the artifact db only a
    visible tab renews, so the device in use takes over from one left in the background.
  - **Starting role:** a device starts as follower and leads only after a definite "yes". A lease
    error is "unknown" and keeps the current role.
  - **Takeover:** getting the lease after it lapsed counts as a takeover. The device then adopts
    the stored state before its first pass.
  - **Before every pass,** the device waits for its own save, then makes a fresh read of storage
    (a cached or partial read is refused) and merges three-way: entity level for the workspace,
    entry level for sync records. If the read fails, no pass runs. Reads take pending creates
    before links, the reverse of the order a save writes them, so a racing reader always sees one
    of the two.
  - **Followers** keep saving their edits and the per-entry records, but never the rest of the
    sync state. They mirror the leader's snapshot and log, keep their own failure count (their
    poll pacing) and rebuild busy time from storage.
  - **Upgrade:** records saved in the older single-document format are written out as per-entry
    documents on the first save.
  - **Mid-pass safety:** each create attempt is stored (`sync/pending/<blockId>`, and in the
    in-memory state, so a save during the pass keeps it) before the calendar call, so a device taking over from one that froze mid-pass adopts the event instead of
    creating it again. The lease is checked before every calendar write. A pass's records are
    saved right after it, with no debounce.
  - **Blocks belong to the leader:** followers save only blocks the user placed (locked, pinned or
    manual), never their own re-plan of auto-placed blocks. With preview-first on, re-plans don't
    change blocks (only Apply does), so followers save them all. Merges compare records by value (a
    re-plan rebuilds objects). When both sides changed a block, the locked one wins.
  - **Lost creates on another device:** an event from a create whose block is unknown here is
    removed only after 15 minutes, since the block may not have reached this device yet.
  - **Known risk:** the db reports a collection too large to read whole as a cached read, which
    the pre-pass refresh refuses. Blocks and imports are never pruned, so a very long-lived
    workspace could stop syncing. Pruning old history is the follow-up.
- **Event times:** updates always send start and end together. The connector keeps the old
  duration on a start-only update, which would stretch the event. The mock does the same.
- **Bounded sync document** (the rest of the sync state stays in one document):
  - Written descriptions are stored as an 8-hex FNV-1a hash.
  - Snapshot events keep only the marker line.
  - Links of blocks that ended before the window are forgotten, and nothing is deleted.
  - Imported `todo:` events are looked up only while open and in the window, at most 15 per pass.

  100 blocks with long notes take under 64 KiB (test).

- **Request load:** every pass re-reads the workspace (about a dozen collection reads), and a lease
  call goes out every minute per open view. That's acceptable for one person's data. A follow-up
  could subscribe with `onSnapshot` instead.

- **Lost creates:** a create whose response was lost and whose block disappeared is found by its
  marker and removed. The pending record is kept until the TTL.
- **Busy time:** the last good pass's busy intervals are saved, so offline plans and the first plan
  after loading avoid meetings.
- **Load on the connector:** focus and visibility syncs respect the failure backoff.
- **Web sign-in:** an expired token asks for a click on Connect instead of opening a pop-up from a
  timer.
- **Off calendar:** the "Off calendar" chip is a one-tap button that puts the task back on the
  calendar (spec §4.3).
