// Loaded with `node --import ./tests/coverage/sql-hook.mjs <sql suite>`: turns on Postgres function tracking in every
// PGlite database a suite creates and, on exit, writes how many times each public function was called.
import fs from 'fs';
import { PGlite } from '@electric-sql/pglite';
const OUT = process.env.SLC_COVERAGE_DIR;
const dbs = new Set();
for (const m of ['exec', 'query']) {
  const orig = PGlite.prototype[m];
  PGlite.prototype[m] = async function (...a) {
    if (!this.__tracked) { this.__tracked = true; dbs.add(this); await orig.call(this, `set track_functions = 'all'`); }
    return orig.apply(this, a);
  };
}
let dumped = false;
async function dump() {
  if (dumped) return; dumped = true;
  const calls = {};
  for (const db of dbs) {
    try {
      await db.exec('reset role');
      await db.query(`select pg_stat_force_next_flush()`);
      const r = await db.query(`select p.proname name, coalesce(s.calls, 0)::int calls from pg_proc p left join pg_stat_user_functions s on s.funcid = p.oid where p.pronamespace = 'public'::regnamespace`);
      for (const { name, calls: c } of r.rows) calls[name] = (calls[name] || 0) + c;
    } catch (e) { calls.__error = String(e.message); }
  }
  fs.writeFileSync(`${OUT}/sql-${process.pid}.json`, JSON.stringify(calls));
}
const realExit = process.exit.bind(process);
process.exit = code => { dump().finally(() => realExit(code)); };
process.on('beforeExit', () => { if (!dumped) dump(); });
