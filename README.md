# Sierra Leone Connect (SC)

The dating app that links Sierra Leoneans anywhere in the world — Freetown to London, the DMV, Atlanta, Toronto and beyond. Installable PWA, vanilla ES modules, no build step.

## Pages
| Page | Who | What |
|---|---|---|
| `index.html` | Everyone | Landing + login/sign-up, onboarding, Discover, Likes, Chats, Profile |
| `admin.html` | admin, superadmin | Overview, Reports, Verification, Scam Shield, Members |
| `superadmin.html` | superadmin | Everything above + Analytics, Staff & roles, App settings, Audit log |

## What makes it sticky (and easy to match) — v1.1
**Matching**
- **Compatibility questions (OkCupid-style)** — 34 questions across Faith & values, Family, Salone & diaspora, Lifestyle, Love. For each: your answer, answers you'd accept, and importance (Irrelevant → Dealbreaker). Score = geometric mean of both sides' weighted satisfaction (0/1/10/50/250) minus a 1/n margin. Dealbreakers hide incompatible people both ways. Same formula in JS and SQL (parity-tested).
- **Connect Score** blends question compatibility (weight grows with shared answers, up to 60%) with intent, interests, home district/region/heritage, language, distance, faith and activity. "Why you match" chips on every card, e.g. "You agree on Children & Moving home".
- 9 core questions in onboarding (5 required); the rest from Profile → Stand out.
- People who already liked you rank first; new members get a 72-hour "New here 👋" boost.

**Habit loops**
- **Question of the Day** — answer for +1 Oya! super like that day.
- **Like with a comment (Hinge-style)** — heart any photo or prompt and add a note; it shows on their Likes grid and becomes the first message when you match.
- **Match expiry (Bumble-style)** — new matches fade after 7 days unless someone says hi; one free 3-day extension.
- **Voice** — 30-second voice intro on profiles, and voice notes in chat.
- **Salone This or That** — chat game (Jollof or Cassava leaf? Lumley or Tokeh?) with pick reveal.
- Typing indicator, "Seen" receipts, "Your turn" nudges, openers drawn from shared answers, daily streak, Top Picks, match celebration.

## Safety
- 18+ enforced client- and server-side. Only city shown; GPS rounded to ~1 km.
- **Scam Shield** flags money requests, payment apps (Western Union, Orange Money, Afrimoney, Cash App…), gift cards, crypto, phone numbers, links and off-app pulls — warns the recipient and queues for moderators.
- Selfie verification (private bucket, staff-only signed URLs), report + block, unmatch, pause, delete account.
- Staff consoles require TOTP 2FA (aal2) in live mode, enforced in the database.

## Run it now (demo mode)
Upload everything to your web host (or `python3 -m http.server`). With `js/config.js` empty the app runs fully in the browser with 48 sample members (illustrated avatars).  
Demo staff (this device only): `admin@slconnect.demo / Admin#2026`, `super@slconnect.demo / Super#2026`.

## Go live with Supabase
1. Create a Supabase project → SQL editor → run `supabase/schema.sql`.
2. Auth → URL configuration: set Site URL to your domain. Auth → enable MFA (TOTP).
3. Paste the project URL and **anon/publishable** key into `js/config.js`.
4. Sign up in the app, then make yourself SuperAdmin:
   `update public.profiles set role = 'superadmin' where email = 'you@example.com';`
5. Open `superadmin.html`, scan the 2FA QR code, done.

All reads/writes go through `SECURITY DEFINER` RPCs that check auth, account status, blocks, quotas and roles; tables have RLS on and no direct grants (messages has a members-only SELECT policy for Realtime).

## Deploy (IONOS / Apache)
Upload the folder contents to the web root, including the hidden `.htaccess` (HTTPS redirect, CSP, security headers, caching, blocks `/supabase` and dotfiles). Bump `VERSION` in `sw.js` and the `?v=` query strings on each release.

## Live backend (connected)
- Supabase project **Sierra Leone Connect** (`ftxakwsdbrohtniofqov`, us-east-1), org Afribconnect. `js/config.js` already points at it.
- Schema applied as migrations `slc_01`–`slc_06`; storage buckets `photos` (public), `voice` and `verifications` (private); realtime on `messages`.
- Permissions lockdown applied (migration `slc_09_security_lockdown`, verified). `supabase/LOCKDOWN_RUN_ME.sql` stays as the reference copy.
- Auth → URL Configuration: set Site URL to your domain and add it to Redirect URLs. Auth → SMTP: use a custom sender (e.g. Resend) — the built-in mailer is heavily rate-limited.
- First SuperAdmin: sign up in the app, then `update public.profiles set role = 'superadmin' where email = 'you@example.com';` and open `superadmin.html` to enrol 2FA.
- To run the offline demo instead, blank `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `js/config.js`.

## Hosting (Render)
- Live site: https://sierra-leone-connect-5sxz.onrender.com — Render static site `sierra-leone-connect-5sxz` (free), Blueprint `render.yaml`, repo `bkoroma/Sierra-Leone-Connect` (`main`).
- `scripts/render-build.sh` publishes only the public files to `dist/`; security headers (CSP, HSTS, frame/sniff protection) and cache rules live in `render.yaml`.
- Auto-deploy on push needs Render's GitHub app to have access to this repo (GitHub → Settings → Applications → Render → Repository access). Until then, deploy from the Render dashboard (Manual Deploy).

## Staff consoles (v1.4)

**Admin console (`/admin.html`, moderators)**
- Reports: dismiss, warn (the member gets the message in the app and must tap "I understand"), suspend for 1–30 days, or ban. Banning closes every other open report on that member. A report can't be handled twice.
- Verification: compare the selfie with the profile photo, then approve or reject.
- Scam Shield: review flagged messages; mark fine, warn, suspend or ban the sender.
- Members: search by name, username, email, city or country. Filter by active, open reports, suspended, banned, awaiting verification, verified, not verified or staff.
- Member detail (click any member): full profile, counts (matches, messages, likes, reports, blocks, flags), reports and staff history. You can remove individual photos (deleted from storage too), clear the bio, prompts or voice intro, revoke verification, warn, suspend for a set time or indefinitely, ban or reinstate.

**SuperAdmin console (`/superadmin.html`)**: everything above, plus
- Analytics: members, onboarding and verification rates, likes, matches, share of matches that chatted, 14-day trends, country, goals and gender.
- Staff & roles: promote members to Admin or SuperAdmin, or remove staff.
- App settings: daily likes and super likes, minimum age, pause new sign-ups, maintenance mode, staff 2FA, Scam Shield, undo, and the announcement banner.
- Permanently delete an account and its uploads (needs a typed confirmation). Use this for deletion requests.
- Audit log: filter, search and export to CSV. Members can also be exported to CSV.

Every action is checked again on the server: role, active status, and 2FA (aal2) when it's required. Every action is written to the audit log.

## App health & operations (v1.5)
- **SuperAdmin → System health** checks:
  - database reachable and schema up to date;
  - support and child-safety e-mails set;
  - staff 2FA required, and each staff member actually enrolled;
  - a backup SuperAdmin exists;
  - maintenance mode and sign-ups status;
  - sign-up e-mails being confirmed (spots SMTP/Site URL problems);
  - report, verification and Scam Shield backlogs (24-hour target);
  - errors from members' devices;
  - members stuck in onboarding;
  - database and storage size.
  It also links to the Supabase and Render dashboards.
- **Errors from members' devices** are reported automatically through `log_client_error`. Repeats are grouped, the table is capped at 500 rows, and anyone can report. SuperAdmins can read and clear the list.
- **App settings → Contact details:** support and safety e-mails, used in Help & support and on the policy pages. No redeploy needed.
- **Member detail:** e-mail confirmed or not, last sign-in, private staff notes, send a password reset, resend the confirmation e-mail. New member filters: Email not confirmed, Still onboarding.
- **Members:**
  - change their password in Settings;
  - finish a reset link in an in-app sheet (no browser pop-ups);
  - resend the confirmation e-mail from the login screen;
  - reach Help & support.
- **Safety nets:**
  - Maintenance mode is enforced on the server.
  - The last SuperAdmin can't delete their own account.
  - Every foreign key is indexed.
  - The offline service worker no longer mixes old and new files after a deploy.
  - JS/CSS are always revalidated.

## Code audit (v1.7)
- **Checks run:**
  - syntax and static analysis (ESLint) on all JavaScript;
  - HTML validation;
  - every file reference and import;
  - all 47 client calls matched against the live database functions;
  - live database compared with `supabase/schema.sql` (no drift).
- **Fixed:**
  - Account deletion left banned members' uploads behind, and could erase a SuperAdmin's files before refusing the deletion. `my_media` now works for banned members and refuses first when the account can't be deleted.
  - An unmatched person could force the match back by liking again, and unmatched or blocked conversations were still readable. Unmatch now turns the like into a pass; `get_messages` and `_is_member` exclude unmatched, blocked and banned.
  - Sign-up with an already registered e-mail said "check your email" although nothing was sent.
  - A lost session (expired sign-in, ban, suspension, maintenance) left the app open and failing on every tap. It now exits cleanly.
  - Start-up failure showed a raw error. It now shows an offline / retry screen.
  - `localStorage` access could crash start-up when storage is blocked.
- **Hardened:**
  - Profile photos and voice intros must be the member's own files in this project's storage (`_own_media`, pinned to the token issuer).
  - Usernames that look like staff or the brand are reserved (`_reserved_username`, mirrored in `js/geo.js`).
  - One open report per reporter and member.
  - Storage rules accept both owner columns.
- **Tests now live in `tests/`** (17 suites, 341 checks): `cd tests && npm install && npm test`. See `tests/README.md`.


## Line-by-line check (v1.7.1)
- **How it was checked:**
  - Every line of the app's JavaScript was run and measured: **99.8% of 2,936 code lines run in the tests**. What's left is a page reload that the coverage tool cannot see across and one demo-only helper.
  - The live data layer (`js/data/supabase.js`) was run line by line against a scripted stand-in for Supabase, including auth errors, storage failures, two-factor and realtime.
  - All 77 database functions were called in the tests. The 56 PL/pgSQL functions on the live database were statically checked statement by statement with `plpgsql_check`: 0 errors.
  - ESLint reports 0 errors.
- **Fixed:**
  - The test runner blocked its own web server, so the browser test suites hung until they timed out.
  - Ages were a day late in the Americas, because a date of birth was read as midnight UTC. This affected the age shown, the 18+ checks in the browser and the age filters.
  - A stored sign-in that the server no longer accepts trapped the app on the start-up error screen. Now it signs out on that device and shows the login page.
  - SuperAdmin "Delete account" went ahead even when the member's files could not be erased, which left them behind for good. Now it stops and says so.
  - The typing indicator called the auth server on every keystroke burst. It now reads the local session.
  - A voice note with no audio type was uploaded as `text/plain`, which storage rejects.
  - If deletion failed on the web "Delete account" page, the person stayed signed in there (a risk on shared computers). They are now signed out.
  - If saving failed, the Pause switch showed the wrong state and removing a voice intro failed silently.
  - Members could not clear a compatibility answer. The editor now has a **Clear my answer** button. The `remove_answer` function existed but no screen used it.
  - The password-reset email address is now trimmed. An empty verification queue no longer crashes the console.
- **New tests:** `e2e-lines` (38 checks for paths no other test reached) and `e2e-live-client` (66 checks for the live data layer). Coverage tooling is in `tests/coverage/`.

## Security hardening (v1.8)
Full threat model and controls: `SECURITY.md`. The main attacker on a dating app is a malicious member using the API with their own sign-in, so every control is in the database.
- **Privacy from other members:** age instead of date of birth; location on a ~5 km grid (blocks trilateration through "Near me", 5 km minimum radius); "last active" rounded to 5 minutes.
- **Integrity:**
  - The date of birth is locked after sign-up, and impossible dates are refused.
  - Every profile field is validated on the server.
  - Staff 2FA is always on: it's no longer a setting, and whether it's on is no longer public.
  - The audit log is append-only.
  - Selfie paths are locked to one image in the member's own folder.
- **Accounts:**
  - Passwords need 10+ characters with letters and numbers, can't be common and can't contain the e-mail or username.
  - Changing the password signs out other devices.
  - "Log out of all devices" in Settings.
  - Staff consoles sign out after 30 minutes idle.
- **Abuse limits:**
  - Upload caps per member.
  - Replaced photos are erased from storage.
  - Capped signed-out error reports.
  - Legacy `admin_users` removed.
- **Web:**
  - CSP pinned to this Supabase project, with `base-uri 'none'`, `frame-src 'none'` and `upgrade-insecure-requests`.
  - HSTS preload (2 years), CORP, `Origin-Agent-Cluster`, a stricter Permissions-Policy.
  - `/.well-known/security.txt`.
- **Android:** HTTPS only, system certificate authorities only (no user-installed ones), approximate location only.
- **Tests:** `sql-security` (43 attacks against the controls) and new checks in `e2e-lines` and `e2e-live-client`.
- **Database:** migrations `slc_18_security`, `slc_18b_storage_quotas` and `slc_18c_drop_legacy` (schema 18).

## Desktop web app (v1.9)
From 1024px wide, the member app is a full desktop web app. Phones and tablets keep the mobile layout, and the page switches live when the window is resized.
- **Sidebar navigation** with the logo, Likes/Chats badges, "Install the app" (when the browser offers it) and "Keyboard shortcuts".
- **Discover:** the card and buttons on the left; the top person's whole profile (photos, prompts, compatibility, basics) on the right. You can like a photo or answer straight from the panel.
- **Chats:** the conversation list beside the open chat. The list stays in place while you switch chats and shows your latest message.
- **Likes:** a wide grid. **Profile:** a centred column. **Dialogs:** centred windows instead of bottom sheets. **Onboarding:** a centred card.
- **Keyboard shortcuts** (`?` shows them all):
  - `1`–`4` switch sections.
  - Discover: `←` pass, `→` like, `↑` Oya!, `Z` undo, `Enter` full profile.
  - Chats: `J`/`K` next or previous chat, `/` write, `Esc` back to the list.
  - Shortcuts never fire while you're typing or a dialog is open.
- **Installable on desktop:** the manifest has wide and phone screenshots, shortcuts (Discover, Chats, Likes) and orientation set to `any`.
- **Fixes found while building it:**
  - A closing dialog no longer swallows clicks for 0.3 s.
  - Pressing Esc as a dialog opens can't also leave the chat.
- **Tests:** `e2e-desktop` (16 checks: layout at 1024/1280/1440/1920 with no sideways scrolling, shortcuts, two-pane chats, centred dialogs, install button, live resize to phone and tablet).
