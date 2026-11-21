# Sierra Leone Connect — security

## Threat model
For a dating app, the most likely attacker is **another member**, not an outsider breaking into the server. That
member may be a romance scammer, a stalker or someone harvesting profiles, and they can call every API the app
uses directly with their own valid sign-in. So every rule is enforced in the database, never only in the app.

| Threat | Controls |
|---|---|
| Reading other members' private data | Row-level security on every table; members can't select tables directly (only their own chats). All access goes through `SECURITY DEFINER` functions that check the caller. Other members see a username, never names, e-mail or last name. |
| Finding where someone lives | Other members only see a ~5 km grid location. The "Near me" filter compares grid cells and has a 5 km minimum, so moving your own pin can't trilaterate anyone. Distances show as "<5 km". |
| Identity theft | Other members see an age, never the date of birth. |
| Stalking activity | "Last active" is rounded to 5 minutes. |
| Age fraud / minors | 18+ is checked at sign-up and on onboarding. The date of birth can't be changed afterwards; impossible dates are refused. Underage reports are shown to staff first. |
| Scams | Scam Shield flags money requests, payment apps, gift cards, crypto and off-app contact. There is one-tap reporting, blocking and a 30-message-a-minute limit. |
| Account takeover | Passwords need 10+ characters with letters and numbers, can't be common or contain the e-mail or username, and are checked in the app and data layer. Changing the password signs out every other device; "Log out of all devices" is in Settings. |
| Staff account takeover | Two-factor (TOTP, aal2) is always required for every staff function and storage rule. It can't be switched off. Consoles sign out after 30 minutes idle. |
| Tampering / privilege escalation | Role, status and verification can't be written by members. Every profile field is validated server-side. Photos must be the member's own files in this project's storage. |
| Covering tracks | The audit log is append-only: update, delete and truncate are blocked by triggers, even for the database owner. |
| Storage abuse | Upload caps per member: 40 files (photos), 10 selfies, 200 voice notes a day; size and file-type limits per bucket. Replaced photos are erased. |
| Error-log flooding | Signed-out visitors can add at most 20 new error kinds an hour (100 in total). |
| XSS / injection | All HTML is built with an escaping template. Strict CSP (`script-src 'self'`, no inline scripts, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`). Network access is pinned to this Supabase project. All SQL is parameterised. |
| Clickjacking, sniffing, downgrade | `X-Frame-Options: DENY`, `nosniff`, HSTS (2 years, preload), `upgrade-insecure-requests`, COOP/CORP same-origin. |
| Interception on Android | HTTPS only, no user-installed certificate authorities, no cloud/device backups of app data, WebView debugging off, approximate location only. |

## What only you can switch on (Supabase dashboard)
These are account settings that can't be changed from code:
1. **Authentication → Providers → Email:**
   - Minimum password length **10**.
   - Password requirements **"Letters and digits"**.
   - **Confirm email** on.
   - **Secure email change** on.
   - **Secure password change** on.
2. **Authentication → Attack Protection:**
   - **Leaked password protection** (paid plans).
   - **CAPTCHA** (Cloudflare Turnstile) for sign-up, login and password reset. If you add it, the CSP needs `https://challenges.cloudflare.com` in `script-src` and `frame-src`, and the policy must mention Cloudflare.
3. **Authentication → Rate Limits:** keep the defaults or lower them (sign-ups and sign-ins per IP).
4. **Authentication → URL Configuration:**
   - Site URL = the live site.
   - Redirect URLs = only the live site (password-reset links can't be sent elsewhere).
5. **Realtime → Settings:** turn off **"Allow public access"** once you've confirmed chat still works. Chat channel names are random IDs, so this is defence in depth.
6. **Project Settings → API:** never put the `service_role` / secret key anywhere in the app. The app only uses the public anon key.
7. **Database → Backups:** daily backups come with paid plans. Download one regularly on the free plan.

## If you move to a different Supabase project
The Content-Security-Policy in `render.yaml` and `.htaccess` is pinned to `ftxakwsdbrohtniofqov.supabase.co`. Change it there too, or the app can't reach the database.

## Reporting a vulnerability
See `/.well-known/security.txt`. Please don't test against real members' accounts.
