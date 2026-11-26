# Squad 75 — setup (about 15 minutes, all free)

A 75 Hard tracker for 3 friends. It installs to your home screen like an app, with no Play Store.
- **Home:** challenge countdown and today's standings, ranked by progress then streak. Tap anyone to see their history: stats, a 75-day calendar, and all their posts.
- **Today:** the shared rules and each person's personal rule, with all 3 people's checkboxes side by side. You can only tick your own. Use the date picker at the top to look back at any past day (view only).
- **Posts:** photo or text updates, grouped by day, with emoji reactions.
- **Profile:** your stats and progress calendar, your photo timeline, and settings (profile picture, rules, challenge dates, PIN).
- Finishing your day triggers a celebration (confetti, animated check, haptics). Friends get a heads-up when you finish.
- Each person signs in **once per device with a 4-digit PIN**. The database stops anyone from changing someone else's data.

You need two free accounts: **Supabase** (database + photo storage) and **GitHub** (hosting).

---

## 1. Create the database (Supabase)

1. Go to <https://supabase.com> → sign up → **New project**. Pick any name and password, and choose the region closest to you (e.g. *Mumbai*).
2. When it's ready, open **SQL Editor** → **New query**. Paste the whole of `supabase/schema.sql`, then click **Run**.
   The result at the bottom shows **YOUR INVITE CODE**. Write it down.
3. Go to **Authentication → Sign In / Providers**. Turn on **Allow anonymous sign-ins** and save.
   (This is what lets the app skip email/password. The PIN does the identity part.)
4. Go to **Project Settings → API** (or **Data API / API Keys**) and copy:
   - **Project URL**: `https://xxxx.supabase.co`
   - **anon public** key (or the **publishable** key)

## 2. Plug in the keys

Open `js/config.js` and replace the two placeholders:

```js
export const SUPABASE_URL = 'https://xxxx.supabase.co';
export const SUPABASE_ANON_KEY = 'eyJhbGciOi...';
```

The anon key is safe to publish. The database rules (Row Level Security) are what protect the data.

## 3. Put it online (GitHub Pages)

1. On GitHub, click **New repository**, name it e.g. `squad75`, and make it **Public**.
2. Click **uploading an existing file**. Drag in **everything inside this folder** (`index.html`, `css/`, `js/`, `icons/`, `manifest.webmanifest`, `sw.js`), then **Commit**.
3. Go to **Settings → Pages**. Under *Source*, choose **Deploy from a branch** → `main` / `(root)` → **Save**.
4. After about a minute your app is live at `https://<your-username>.github.io/squad75/`.

(You can also use Netlify Drop or Vercel: drag the folder in and you're done.)

## 4. Join and install

- Each of you opens the link → **Join the squad** → enters the invite code, name, username, a 4-digit PIN, and your personal rule.
- Add to home screen:
  - **iPhone:** Safari → Share → *Add to Home Screen*
  - **Android:** Chrome → ⋮ → *Install app* / *Add to Home screen*
- New phone or cleared browser? Tap your face and enter your PIN.

## How the rules work

- You can tick **today and yesterday** only (for late nights). Older days are locked, so nobody can backfill.
- A day counts as **done** only when all of that person's rules are ticked. Your streak resets after a missed day, and the squad grid shows it in red.
- Adding or removing a rule takes effect **from today**. Past days keep the rules they had.
- Anyone can edit the shared rules. Only you can edit your personal rule.
- Change the start date, length, or name in **Me → Challenge**.
- 5 wrong PIN attempts lock that profile for 15 minutes.
- Once 3 people have joined, the squad is closed to new members.

## Good to know

- **Free tier limits:** 500 MB database and 1 GB of storage. Photos are compressed to about 200 KB, so 3 people × 75 days uses roughly 50 MB.
- Supabase **pauses free projects after 7 days with no activity**. Daily use keeps it awake. If it ever pauses, click *Restore* in the dashboard.
- **Forgot your PIN?** In Supabase → SQL Editor, run (replace the name and PIN):
  ```sql
  update member_secrets set pin_hash = extensions.crypt('1234', extensions.gen_salt('bf')), failed_attempts = 0, locked_until = null
  where member_id = (select id from members where username = 'vidyut');
  ```
- **Want a 4th person?** `update app_config set max_members = 4;`
- **Push notifications** aren't included. They need a server, which the free static setup doesn't have.
