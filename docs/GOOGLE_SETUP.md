# Google Calendar for the hosted web app

The claude.ai artifact needs none of this: it uses your Google Calendar connector in claude.ai.
The hosted web app (Vercel) talks to Google directly from your browser, so it needs a Google OAuth
**client ID**. A client ID is not a secret, but keep it out of the repo anyway: it goes in a Vercel
environment variable or a local `.env.local` file (git ignores `.env*`).

Time needed: about 10 minutes. Google renames console pages from time to time; if a label below
doesn't match, use the console's search bar with the words in **bold**.

## 1. Create a Google Cloud project

1. Open <https://console.cloud.google.com/> and sign in with the Google account whose calendar
   you want to use.
2. Click the project picker at the top left, then **New project**.
3. Name it `1-2Task` and click **Create**. Make sure it is selected in the project picker.

## 2. Turn on the Calendar API

1. Open **APIs & Services → Library** (or search for **Google Calendar API**).
2. Click **Google Calendar API**, then **Enable**.

## 3. Set up the consent screen

1. Open **Google Auth Platform** (in older consoles: **APIs & Services → OAuth consent screen**)
   and click **Get started**.
2. **App information:** app name `1-2Task`, your email as the support email. Click **Next**.
3. **Audience:** choose **External**. Click **Next**.
4. **Contact information:** your email. Click **Next**, accept the policy, click **Create**.
5. Open **Audience → Test users → Add users**, add your own Gmail address and save. While the app
   is in _Testing_, only test users can connect, which is what you want for personal use; no
   Google review is needed.
6. Open **Data access → Add or remove scopes** and tick:
   - `https://www.googleapis.com/auth/calendar.events` (create and update the task blocks)
   - `https://www.googleapis.com/auth/calendar.readonly` (read your calendars and busy time)

   Click **Update**, then **Save**.

## 4. Create the client ID

1. Open **Clients → Create client** (older consoles: **Credentials → Create credentials → OAuth
   client ID**).
2. **Application type:** **Web application**. Name: `1-2Task web`.
3. **Authorized JavaScript origins**, add each address you will open the app from:
   - your Vercel address, e.g. `https://one-two-task.vercel.app` (no trailing slash)
   - `http://localhost:5173` (for `npm run dev`)
   - `http://localhost:4173` (for `npm run preview`)
4. Leave **Authorized redirect URIs** empty: the app uses Google's token pop-up, not redirects.
5. Click **Create** and copy the **Client ID** (it ends in `.apps.googleusercontent.com`).

## 5. Give the client ID to the app

**On Vercel**

1. Open the project in Vercel → **Settings → Environment Variables**.
2. Add `VITE_GOOGLE_CLIENT_ID` with the client ID as its value, for **Production**. (Preview
   deployments get a new address each time, and Google does not accept wildcard origins, so
   Connect only works on addresses you listed in step 4.3.)
3. Open **Deployments**, click **⋯** on the latest one, then **Redeploy**. The ID is built into the
   page, so it only takes effect after a new build.

**On your computer**

```bash
echo "VITE_GOOGLE_CLIENT_ID=<your client id>" > .env.local
```

```bash
npm run dev
```

## 6. Connect

1. Open the app and go to **Settings** (the gear, or `#options` in the address bar).
2. Click **Connect Google Calendar** and pick your account in the pop-up. Google first shows
   "Google hasn't verified this app": that is expected for a personal app in Testing. Click
   **Continue**, tick both calendar permissions and click **Continue** again.
   - If the pop-up is blocked, allow pop-ups for the site and click again.
   - "Access blocked: app has not completed verification" means your account is not in
     **Test users** (step 3.5).
   - "redirect_uri_mismatch" or "origin mismatch" means the address you opened is not in
     **Authorized JavaScript origins** (step 4.3).
3. The status chip in the top bar shows **Synced** after the first pass. Task blocks appear in
   your calendar with notifications turned off, and your other events show up as busy time.

The access token lives only in the page's memory: after a reload, click **Connect** again. Once
you have allowed access, Google closes the pop-up straight away without asking again. To revoke access: <https://myaccount.google.com/connections>.
