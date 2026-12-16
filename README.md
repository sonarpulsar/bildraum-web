# Bildraum Web (Vercel + Supabase)

Web version of the Bildraum and Raum 3D for testing with colleagues. Same pages as the local show version
(`tablet-test/interactive/collage`), but there is no Node server: Vercel only serves the files, Supabase stores everything and syncs live.
`net.js` replaces the socket.io server; the pages themselves are copies of the local ones (`board.js`, `space.js`, `index.html`, `raum.html`, projector pages).
**The local show version is unchanged.** Fixes made in one place have to be copied to the other.

Pages: `/start` (links) · `/` Bildraum · `/raum` Raum 3D · `/projector`, `/raum-projector` (view only) · `/library` (upload and delete pictures, exported canvases, clear boards).
Raum 3D has a **Speichern** button (1920x1080 PNG into `saved`, name ends in "(Raum 3D)"); for the Zukunftskonferenz the main laptop takes these to the Presse (folder Traumklassen). Run `supabase/konferenz.sql` once.
Not included: the camera app / cut-out (upload ready cut-out PNGs in `/library` instead) and the operator page (save from the tablet **Export** button instead).

## Important
- Everybody with the link can read, change and delete everything (open access on purpose for the test). Pictures are in public storage buckets: anyone who knows a picture address can see it. Do not put pictures of people you may not publish into it.
- The `anon` key in `config.js` is meant to be public. The `service_role` / secret key must never go into a file, git or the browser.

## 1. Supabase
1. supabase.com > **New project** (region: Frankfurt / eu-central). Save the database password somewhere.
2. **SQL Editor** > New query > paste all of `supabase/schema.sql` > **Run**. This creates the tables, the functions, live updates and the three picture buckets (`assets`, `thumbs`, `saved`). Safe to run again.
3. **Project Settings > API** (or "API Keys"): copy the **Project URL** and the **anon / publishable key**.
4. Put them into `config.js` (replace `DEIN-PROJEKT` and `DEIN-ANON-KEY`).

## 2. Copy the scanned pictures
Needs Node 18+. In PowerShell, from the project folder `C:\dev\2026_11_09_tafelmatrix` (the `service_role` key is under Project Settings > API, "service_role" or "secret"; it only lives in this window):
```powershell
$env:SUPABASE_URL = "https://DEIN-PROJEKT.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY = "<service_role key>"
node bildraum-web\scripts\migrate.mjs tablet-test\interactive\collage\data
```
Add `--with-canvas` at the end to also copy what is on the Bildraum and Raum 3D right now (and the colour). Without it the boards start empty. The script can be run again (it overwrites).
Check: Supabase > Storage > buckets `assets` and `thumbs` hold the pictures, Table Editor > `assets` has one row per picture.

## 3. Test locally (optional)
```powershell
cd bildraum-web
npx serve .
```
Open the address it prints, then `/start`. Open it in two browser windows to see live sync.

## 4. Git and Vercel
1. Put the folder `bildraum-web` into a git repository (its own repo, or a subfolder of one) and push it. `config.js` may be committed (anon key only).
2. vercel.com > **Add New > Project** > import the repository.
   - **Root Directory**: `bildraum-web` (if it is a subfolder).
   - **Framework Preset**: Other. **Build Command**: empty. **Output Directory**: `.` (a dot) or empty.
3. **Deploy**. Send colleagues `https://<project>.vercel.app/start`.
Every `git push` deploys again. Changing pictures or boards does not need a deploy (it is all in Supabase).

## How it works / limits
- Live sync: Supabase Realtime. Moving a picture is sent as a broadcast message about every 80 ms and saved to the table about every 0.7 s; free plan limits are a few hundred connections and about 100 messages per second for the whole project, so keep tests to roughly 10-20 people moving at once.
- One person holds a picture at a time (database function `grab_item`, a hold runs out after 12 s without touch). Others see it at 55 % opacity.
- Export: the tablet **Export** button renders the 1600x900 frame as a 1920x1080 PNG in the browser and uploads it to the bucket `saved`; see it in `/library`.
- Free Supabase projects pause after a week without use; open the dashboard and press "Restore" if the pages stop loading.
- Not tested against a real Supabase project yet (only against an in-memory stand-in); if something does not work, open the browser console (F12) and look for red messages.
