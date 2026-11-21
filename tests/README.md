# Tests

```
cd tests
npm install            # once (Playwright also needs: npx playwright install chromium)
npm test               # every suite
node run-all.mjs sql   # only suites whose name contains "sql"
npm run lint           # static analysis of the app's JavaScript
```

- **unit-***: matching score and question maths.
- **sql-***: the whole database schema (`supabase/schema.sql`) loaded into an in-memory Postgres (PGlite): matching parity with the JavaScript, sign-up, moderation, health, compliance and the audit fixes.
- **e2e-***: the app and both consoles driven in a real browser, in demo mode.
- **e2e-live-client**: the live data layer (`js/data/supabase.js`) run against a scripted stand-in for supabase-js.
- **e2e-lines**: paths found by line coverage that no other suite reached, including live-mode screens such as login errors, staff two-factor and a lost session.
- **a11y**: axe-core WCAG 2.1 AA scan of every screen.

## Line coverage

```
mkdir -p .out/cov && SLC_COVERAGE_DIR=$PWD/.out/cov node run-all.mjs   # records which lines ran
node coverage/report.mjs .out/cov --lines                              # per file: % run + the line numbers that never ran
```
Browser suites record V8 coverage (`coverage/hook.mjs`). SQL suites record how many times each database function was called (`coverage/sql-hook.mjs`, written to `.out/cov/sql-*.json`).

The suites never touch the live database. Nothing in this folder is deployed.
