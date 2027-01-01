# Shidner

A personal project lab. Every page sits behind a login, pages are organized in a folder tree, and whatever a page saves follows the user to any browser they sign in on.

## How it works

- **GitHub Pages** serves only the shell: `index.html`, `style.css`, `app.js`.
- **Firebase** (free Spark plan) handles accounts and stores everything else: the pages themselves and each user's saved data. The pages are not in this repo, so a hidden page stays private even though the repo is public.
- **Pages run in a sandboxed frame.** Whatever a page saves to `localStorage` is copied to the signed-in user's account and restored in any browser. Pages need no changes to get this.
- **Each user's data is private.** The admin can delete it but cannot read it. The one exception is a page the admin shares (below): the people it's shared with can read the admin's data for that page. A page edited together has one copy that everyone listed for it can read and change.

## Files

| File | What it does |
| --- | --- |
| `index.html` | Page shell: sign-in screen, top bar, tree, content area |
| `style.css` | All styles and design tokens |
| `app.js` | Sign-in, tree, page frames, saving, admin tools |
| `sheet-export.js` | Turns saved data into rows for the Google Sheet |
| `sheet-inbox.js` | Adds entries from the sheet's Inbox tab to saved data |
| `sheet-export.gs` | The Google Apps Script between the two |
| `trail/` | Trail Reports: GPS trail survey with photos, notes, PDF and Drive upload. Runs on its own, outside the login |
| `firebase-config.js` | Your Firebase project settings and the admin username |
| `firestore.rules` | Database access rules, pasted into the Firebase console |

## One-time setup (about 15 minutes)

1. **Create a Firebase project.** Go to [console.firebase.google.com](https://console.firebase.google.com) → *Create a project* → name it `shidner` → Google Analytics off → *Create*.
2. **Turn on sign-in.** *Build → Authentication → Get started → Sign-in method → Email/Password* → enable the first switch (leave *Email link* off) → *Save*.
3. **Create the admin account before anything else.** *Authentication → Users → Add user*. Email: `matthew@shidner.example.com`. Password: your admin password. Doing this first means nobody else can claim the name `matthew`.
4. **Create the database.** *Build → Firestore Database → Create database* → *Standard edition* → pick a location (for example `us-west1`) → *Start in production mode* → *Create*.
5. **Publish the rules.** *Firestore Database → Rules* → delete what's there, paste all of `firestore.rules` → *Publish*.
6. **Copy your web settings.** Gear icon → *Project settings → General → Your apps* → the web icon (`</>`) → nickname `shidner` → *Register app* (skip Hosting). Copy the six values from the `firebaseConfig` it shows into `firebase-config.js`.
7. **Deploy.** Copy these files into the repo: replace `index.html`, `style.css` and `app.js`, and add `firebase-config.js`, `firestore.rules` and this README. Delete `projects.json` and the `projects/` folder: those old pages would otherwise stay public. Commit and push in GitHub Desktop; Pages updates in about a minute.
8. **Load the pages.** Open the site, sign in as `matthew` → *Admin → Import bundle* → choose `shidner-pages.json`. Keep that file outside the repo; it holds every page.

## Everyday use

- **Add a page:** *Admin* → choose the HTML file → title → folder → *Add page*. Use `/` for subfolders, for example `Deep Dives/English`.
- **Reorder:** lower *Order* numbers come first. A folder sorts by its lowest-numbered page.
- **Hide a page from other users:** untick *Visible*. You still see it, marked *hidden*.
- **Share a page read-only:** type usernames in *Shared with*, separated by commas. Those people see the page even if it's hidden, showing *your* saved data for it, marked *read-only*; nothing they do there is saved. The page can check `window.shidner.readOnly` to hide its own edit buttons. Clear the box to stop sharing.
- **Edit a page together:** type usernames in *Edits with*. The page then has one live copy: everyone listed, plus you, sees changes as they happen, and people in *Shared with* can watch it. Only pages that use `window.shidner.live` support this (Trip board does). Have people create their accounts before you add their names. Clear the box to go back to separate copies; the live copy is kept until you delete the page.
- **Update a page:** *Replace* uploads a new HTML file. Users' saved data for that page is kept.
- **Back up:** *Export all pages* downloads one file you can import again later.
- **Export to a Google Sheet:** *Admin → Google Sheet export*. Tick pages and paste the web app link from `sheet-export.gs`. Each page gets its own tab, refreshed when you sign in and after changes. Only the admin's data is sent. Pacts has its own export under its Settings.
- **Add entries from the Google Sheet:** rows in the sheet's `Inbox` tab (ID, Added, Tool, Entry) are added to the admin's Time, Trips, Planner or Pacts at sign-in and when you come back to the tab. The entry format is described at the top of each section in `sheet-inbox.js`. Status and Result show what happened. Pages with *Edits with* filled in aren't supported.
- **nSuns to Pacts:** when the admin is signed in, a workout finished on the nSuns page is added to the admin's Pacts page. No other account gets this. It relies on the page titles containing *nSuns* and being *Pacts*.
- **Trail Reports:** work mode makes a trail condition report, play mode a scored guide for hikers (the scoring is in `trail/score.js`). It opens at `/trail/` and is listed under *Tools* for the admin. It keeps everything on the phone and, once the link from `trail/drive.gs` is pasted in its Settings, copies photos, notes, track and PDF to Google Drive. Bump `VERSION` in `trail/sw.js` whenever a file in `trail/` changes, or phones keep the old copy.
- **Remove a user:** *Delete* in the Users table signs them out for good and erases their saved data. The username stays reserved. To remove the login itself: Firebase console → *Authentication → Users*.
- **Change your password:** click your username in the top bar.

## Good to know

- Anyone who finds the site's address can create an account and see every visible page. Hide anything personal.
- On phones and tablets the screen stays on while the site is open and in view. Switching apps or pressing the lock button still turns it off as usual, and battery saver can override it.
- Each page can save about 4 MB of data per user.
- The free plan allows 50,000 reads and 20,000 writes a day, far more than personal use needs.
- Pages that relied on the old site's browser storage (Wrangell Trails) import that data the first time you open them in the same browser.

## Troubleshooting

| You see | Fix |
| --- | --- |
| "Almost there" | `firebase-config.js` still has the `PASTE_…` placeholders |
| "Accounts aren't switched on" | Step 2 |
| "Permission denied" | Step 5: the rules aren't published, or were only partly pasted |
| "That username has characters that aren't allowed" on every sign-up | Change `USER_EMAIL_DOMAIN` in `firebase-config.js` and the admin email in `firestore.rules` to another domain you control, then redo step 3 |
| Blank page after a long wait | A script was blocked or you're offline; reload |
