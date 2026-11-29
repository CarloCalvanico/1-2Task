# Manual test: 5 minutes, phone and desktop

Run this on the published artifact (claude.ai) first, then on the hosted app if it is deployed.
Each step says what you should see. Note anything that doesn't match, with the device and step
number.

## Desktop (about 3 minutes)

1. **Open the artifact.** You land on **Today**. The top-bar chip says **Synced …** if your Google
   Calendar connector is on, or **Local only** if it isn't. With no connectors you get a banner,
   and the app still works.
2. **Quick Add.** Press `Q` and type `Write project brief tomorrow 4pm p1 #Personal @deep 45m`,
   then Enter. One task appears in Upcoming with a red P1 flag, the project Personal, the label
   `deep` and 45 min.
3. **Auto-schedule.** Press `Q` and type `Read paper today 1h`, then Enter. In **Calendar**
   (`G` then `C`) a 1-hour block appears today after now, avoiding your meetings, lunch and a
   10-minute buffer. With Google connected, the same block shows up in Google Calendar within a
   few seconds with no notification.
4. **Two-way sync.** In Google Calendar, drag that block to another time. Back in the app, click
   the sync chip. The block moves and shows a lock: the scheduler won't move it again.
5. **Complete and undo.** In Today, focus the task with `J` and press `E`. A toast says
   Completed, with **Undo**. Click Undo and the task comes back, with its block.
6. **Shortcuts.** Press `?` to see them all. `Ctrl/Cmd+K` opens the command palette, and `/`
   opens search. In the `?` sheet, turn off single-key shortcuts: `Q` stops working and `Ctrl+K`
   still works. Turn them back on.
7. **Board.** Open the Personal project and switch to **Board**. Drag a card to another column, or
   use the card's **Move to** menu. Reload, and the board layout is remembered.
8. **Settings** (gear icon). Change working hours, and the calendar blocks re-plan. Export a JSON
   backup.

## Phone (about 2 minutes)

1. **Open the artifact** in the Claude app or a mobile browser. Nothing scrolls sideways, and the
   bottom nav shows Inbox, Today, Upcoming, Calendar and Browse.
2. **Add** with the round **+** button. The keyboard opens in the Quick Add box; add
   `Call the bank tomorrow 10am 15m`.
3. **Open the task** by tapping its title. The details sheet opens without popping up the
   keyboard. Change the date to `friday`, close it, and the task moves in Upcoming.
4. **Calendar day view.** Scroll vertically through the day. Drag a block by its grip (the dotted
   handle); it snaps to 15 minutes and gets a lock.
5. **Dark mode.** Switch the phone to dark mode. Text stays readable, with no white flashes.

## Two devices (1 minute)

1. Keep the artifact open on the desktop and open it on the phone too. Add a task on the phone.
   Within about 3 minutes it shows up on the desktop and gets a block in Google Calendar, only
   once.
2. Close the desktop tab. Within about 2 minutes the phone takes over syncing: move a block in
   Google Calendar and the phone follows.

## Hosted app only

1. Open the Vercel URL, add a task and reload: the task is still there (it is saved in this
   browser).
2. Use the browser menu's **Install app** / **Add to Home Screen**. The app opens full-screen and
   works in airplane mode, though without calendar sync.
3. Open the app in a second tab: it says the app is open in another tab and doesn't save.
4. Settings → **Connect Google Calendar**. It works once the OAuth client from
   `docs/GOOGLE_SETUP.md` is set up; until then, it explains what's missing.
