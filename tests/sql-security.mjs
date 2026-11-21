// Security controls (slc_18), each tested by attacking it: privacy against other members (age, location grid,
// trilateration via the distance filter, activity), profile tampering, staff 2FA, settings exposure, the append-only
// audit log, selfie paths, error-log flooding and storage quotas.
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
const ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname).replace(/\/$/, '');
const full = fs.readFileSync(ROOT + '/supabase/schema.sql', 'utf8');
const core = full.split('-- ═══ SUPABASE-PLATFORM SECTION')[0].replace('create extension if not exists pgcrypto;', '');
const db = new PGlite();
await db.exec(`
create role anon; create role authenticated;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz default now(), last_sign_in_at timestamptz, created_at timestamptz not null default now());
create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid, status text);
create schema storage; create table storage.buckets (id text primary key);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid default nullif(current_setting('request.jwt.claim.sub', true), '')::uuid, owner_id text default nullif(current_setting('request.jwt.claim.sub', true), ''), metadata jsonb, created_at timestamptz not null default now());
create function storage.foldername(n text) returns text[] language sql immutable as $f$ select (string_to_array(n, '/'))[1:array_length(string_to_array(n, '/'), 1) - 1] $f$;
insert into storage.buckets values ('photos'), ('voice'), ('verifications');
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
grant usage on schema auth to authenticated, anon; grant execute on function auth.uid(), auth.jwt() to authenticated, anon;
grant usage on schema public to authenticated, anon;
grant usage on schema storage to authenticated; grant select, insert on storage.objects to authenticated; grant execute on function storage.foldername(text) to authenticated;
alter table storage.objects enable row level security;
`);
await db.exec(core);
// The storage rules from the platform section (quotas), on the stand-in storage table.
await db.exec(`create or replace function public._is_member_txt(p text) returns boolean language plpgsql stable security definer set search_path = public as $$
begin return public._is_member(p::uuid); exception when others then return false; end $$; revoke execute on function public._is_member_txt(text) from public; grant execute on function public._is_member_txt(text) to authenticated;`);
await db.exec(`create policy "photos insert own" on storage.objects for insert to authenticated with check (false); create policy "voice insert member" on storage.objects for insert to authenticated with check (false);`); await db.exec(fs.readFileSync(ROOT + "/supabase/migrations/slc_18b_storage_quotas.sql", "utf8"));
await db.exec(`create policy "own read" on storage.objects for select to authenticated using (true);`);

const ids = {};
const mk = async (k, meta) => (ids[k] = (await db.query(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [k + '@x.com', JSON.stringify(meta)])).rows[0].id);
for (const k of ['m1', 'm2', 'adm', 'sup']) await mk(k, { username: 'user_' + k, first_name: 'F' + k, dob: '1994-06-15', gender: k === 'm2' ? 'woman' : 'man', lat: 8.4843, lng: -13.2344, country: 'Sierra Leone', city: 'Freetown' });
await db.exec(`update public.profiles set role='admin' where email = 'adm@x.com'; update public.profiles set role='superadmin' where email = 'sup@x.com';
  update public.profiles set onboarded = true, intent = 'serious', photos = '{https://a.co/1.jpg}', prefs = case gender when 'man' then '{"seeking":["woman"],"ageMin":18,"ageMax":60,"maxKm":100}'::jsonb else '{"seeking":["man"],"ageMin":18,"ageMax":60,"maxKm":100}'::jsonb end;
  update public.profiles set last_active = '2026-11-21 10:07:41+00' where email = 'm2@x.com';`);
let ok = 0, bad = 0;
async function as(who, sql, params = [], aal = 'aal1') {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${who ? ids[who] : ''}', false), set_config('request.jwt.claims', '${JSON.stringify({ aal })}', false); set role ${who ? 'authenticated' : 'anon'};`);
  try { return (await db.query(sql, params)).rows[0]; } finally { await db.exec('reset role'); }
}
const t = async (name, fn) => { try { await fn(); ok++; console.log('✓', name); } catch (e) { bad++; console.log('✗', name, '—', e.message); } };
const expectErr = async (name, fn, re) => t(name, async () => { try { await fn(); } catch (e) { if (re.test(e.message)) return; throw e; } throw new Error('expected error'); });
const assert = (c, m) => { if (!c) throw new Error(m || 'assert'); };
const ageOf = d => { const [y, m, day] = d.split('-').map(Number); const n = new Date(); let a = n.getUTCFullYear() - y; if (n.getUTCMonth() + 1 < m || (n.getUTCMonth() + 1 === m && n.getUTCDate() < day)) a--; return a; };

// ── Privacy against other members
await t('other members see the right age but not the real birthday', async () => {
  const c = (await as('m1', `select public.get_deck('worldwide') r`)).r.candidates.find(x => x.id === ids.m2);
  assert(c, 'm2 not in deck'); assert(c.dob !== '1994-06-15', 'real birthday exposed');
  assert(ageOf(c.dob) === ageOf('1994-06-15'), `age differs: ${c.dob}`);
});
await t('the member still sees their own real birthday and exact location', async () => {
  const me = (await as('m2', `select public.get_me() r`)).r; assert(me.dob === '1994-06-15' && me.lat === 8.48 && me.lng === -13.23, JSON.stringify([me.dob, me.lat, me.lng]));
});
await t('staff see the real birthday (needed for underage reports)', async () => {
  const r = (await as('adm', `select public.admin_member($1) r`, [ids.m2], 'aal2')).r; assert(JSON.stringify(r).includes('1994-06-15'), 'staff view lacks real dob');
});
await t('other members see a ~5 km grid location, not the stored one', async () => {
  const c = (await as('m1', `select public.get_deck('worldwide') r`)).r.candidates.find(x => x.id === ids.m2);
  assert(c.lat === 8.5 && c.lng === -13.25, JSON.stringify([c.lat, c.lng]));
});
await t('likes and matches use the same grid', async () => {
  await as('m2', `select public.swipe($1, 'like')`, [ids.m1]);
  const l = (await as('m1', `select public.likes_you() r`)).r[0]; assert(l.lat === 8.5 && l.dob !== '1994-06-15', JSON.stringify([l.lat, l.dob]));
  await as('m1', `select public.swipe($1, 'like')`, [ids.m2]);
  const m = (await as('m1', `select public.my_matches() r`)).r[0]; const o = m.other || m.profile || m;
  assert(!JSON.stringify(m).includes('1994-06-15') && !JSON.stringify(m).includes('8.48'), 'match leaks exact data: ' + JSON.stringify(m).slice(0, 300));
});
await t('last active is shown to the nearest 5 minutes', async () => {
  await db.exec(`update public.profiles set last_active = '2026-11-21 10:07:41+00' where email = 'm2@x.com'; delete from public.swipes; delete from public.matches;`);
  const c = (await as('m1', `select public.get_deck('worldwide') r`)).r.candidates.find(x => x.id === ids.m2);
  assert(new Date(c.lastActive).toISOString() === '2026-11-21T10:05:00.000Z', c.lastActive);
});
await t('trilateration through "Near me" is blocked: 1 km radius is raised to 5 km and distances use the grid', async () => {
  // attacker (m1) moves their pin around the target and shrinks the radius to probe the target's position
  await as('m1', `select public.save_profile('{"prefs":{"seeking":["woman"],"maxKm":1,"ageMin":18,"ageMax":60}}'::jsonb)`);
  const p = (await as('m1', `select public.get_me() r`)).r.prefs; assert(p.maxKm === 5, 'maxKm ' + p.maxKm);
  // exactly on the target's stored point vs ~3 km away inside the same grid cell: same answer either way
  const probe = async (lat, lng) => { await as('m1', `select public.save_profile($1::jsonb)`, [JSON.stringify({ lat, lng })]); return (await as('m1', `select public.get_deck('near') r`)).r.candidates.some(x => x.id === ids.m2); };
  const a = await probe(8.4843, -13.2344), b = await probe(8.5099, -13.2601), c = await probe(8.4901, -13.2401);
  assert(a === b && b === c, JSON.stringify([a, b, c]));
});

// ── Profile tampering
await expectErr('date of birth can\'t be changed after sign-up', () => as('m1', `select public.save_profile('{"dob":"1980-01-01"}'::jsonb)`), /can't be changed/);
await t('sending the same date of birth is fine (profile editor round-trip)', async () => { await as('m1', `select public.save_profile('{"dob":"1994-06-15","bio":"hello there"}'::jsonb)`); });
await t('a member without a birthday can add one, then it is locked', async () => {
  await mk('nodob', { username: 'no_dob' });
  await expectErr('…but can\'t finish onboarding without it', () => as('nodob', `select public.save_profile('{"onboarded":true}'::jsonb)`), /date of birth/);
  await as('nodob', `select public.save_profile('{"dob":"1990-01-01"}'::jsonb)`);
  try { await as('nodob', `select public.save_profile('{"dob":"1991-01-01"}'::jsonb)`); throw new Error('changed'); } catch (e) { assert(/can't be changed/.test(e.message), e.message); }
});
await expectErr('underage date rejected for a new member', async () => { await mk('young', { username: 'young_one' }); await as('young', `select public.save_profile('{"dob":"2015-01-01"}'::jsonb)`); }, /18\+/);
await expectErr('future date of birth at sign-up rejected', () => mk('fut', { username: 'future_kid', dob: '2099-01-01' }), /valid date of birth/);
await expectErr('impossible age at sign-up rejected', () => mk('old', { username: 'very_old', dob: '1890-01-01' }), /valid date of birth/);
await expectErr('garbage date of birth at sign-up rejected', () => mk('junk', { username: 'junk_date', dob: 'not-a-date' }), /valid date of birth/);
await t('garbage coordinates at sign-up are dropped, not stored', async () => {
  const id = await mk('geo', { username: 'geo_junk', dob: '1990-01-01', lat: '999', lng: 'abc' });
  const r = (await db.query(`select lat, lng from public.profiles where id = $1`, [id])).rows[0]; assert(r.lat === null && r.lng === null, JSON.stringify(r));
});
for (const [name, body, re] of [
  ['invalid gender', { gender: 'robot' }, /gender/], ['invalid intent', { intent: 'hacker' }, /looking for/],
  ['latitude out of range', { lat: 120, lng: 10 }, /location/], ['half a coordinate', { lat: 10 }, /location/], ['non-numeric coordinate', { lat: 'x', lng: 'y' }, /location/],
  ['absurd height', { heightCm: 9999 }, /Height/], ['non-numeric height', { heightCm: 'tall' }, /height/i],
  ['"seeking" not a list', { prefs: { seeking: 'everyone' } }, /who you want/], ['"seeking" with junk', { prefs: { seeking: ['woman', { x: 1 }] } }, /who you want/],
  ['unknown discovery mode', { prefs: { seeking: ['woman'], mode: '../../x' } }, /discovery mode/], ['photos not a list', { photos: 'https://x' }, /photo/],
]) await expectErr(`save_profile rejects ${name}`, () => as('m1', `select public.save_profile($1::jsonb)`, [JSON.stringify(body)]), re);
await t('role/status/verified can\'t be written through save_profile', async () => {
  await as('m1', `select public.save_profile('{"role":"superadmin","status":"active","verified":true,"email":"x@evil.com"}'::jsonb)`);
  const r = (await db.query(`select role, verified, email from public.profiles where id = $1`, [ids.m1])).rows[0]; assert(r.role === 'user' && !r.verified && r.email === 'm1@x.com', JSON.stringify(r));
});

// ── Staff 2FA can't be switched off
await t('turning off staff 2FA in settings has no effect', async () => {
  await as('sup', `select public.super_save_settings('{"requireAdminMfa":false}'::jsonb)`, [], 'aal2');
  assert((await db.query(`select data->>'requireAdminMfa' v from public.app_settings`)).rows[0].v === 'true', 'setting saved as off');
  await db.exec(`update public.app_settings set data = data || '{"requireAdminMfa": false}'`); // even if someone edits the table directly
  try { await as('adm', `select public.admin_members('', 'all')`, [], 'aal1'); throw new Error('admin got in without 2FA'); } catch (e) { assert(/aal2/.test(e.message), e.message); }
  assert((await as('adm', `select public._is_staff('admin') x`, [], 'aal1')).x === false, '_is_staff true without 2FA');
  await db.exec(`update public.app_settings set data = data || '{"requireAdminMfa": true}'`);
});
await t('public settings hide internal switches; staff see them', async () => {
  const anon = (await as(null, `select public.get_settings() r`)).r, mem = (await as('m1', `select public.get_settings() r`)).r, st = (await as('adm', `select public.get_settings() r`, [], 'aal2')).r;
  assert(!('requireAdminMfa' in anon) && !('scamShield' in anon) && !('requireAdminMfa' in mem), 'internal switches public');
  assert('requireAdminMfa' in st && 'scamShield' in st && 'dailyLikes' in anon && 'maintenance' in anon, 'staff/public keys missing');
});
await expectErr('settings text can\'t carry markup', () => as('sup', `select public.super_save_settings('{"announcement":"<img src=x onerror=alert(1)>"}'::jsonb)`, [], 'aal2'), /< or >/);

// ── Audit log is append-only
await t('audit log can\'t be edited, deleted or truncated — not even by the database owner', async () => {
  for (const sql of [`update public.audit_log set action = 'x'`, `delete from public.audit_log`, `truncate public.audit_log`]) {
    try { await db.query(sql); throw new Error('allowed: ' + sql); } catch (e) { assert(/can't be changed/.test(e.message), e.message); }
  }
  assert((await db.query(`select count(*)::int n from public.audit_log`)).rows[0].n > 0);
});
await t('staff actions are still recorded', async () => {
  const before = (await db.query(`select count(*)::int n from public.audit_log`)).rows[0].n;
  await as('adm', `select public.admin_warn($1, 'Be respectful')`, [ids.m1], 'aal2');
  assert((await db.query(`select count(*)::int n from public.audit_log`)).rows[0].n === before + 1);
});

// ── Selfie path
for (const [name, path] of [['another member\'s folder', `verifications/${'0'.repeat(8)}-0000-0000-0000-000000000000/a.jpg`], ['path traversal', 'verifications/{me}/../../photos/x.jpg'], ['nested folder', 'verifications/{me}/a/b.jpg'], ['non-image', 'verifications/{me}/a.html']])
  await expectErr(`selfie path rejected: ${name}`, () => as('m1', `select public.request_verification($1)`, [path.replace('{me}', ids.m1)]), /Invalid selfie/);
await t('a proper selfie path is accepted', async () => { const r = (await as('m1', `select public.request_verification($1) r`, [`verifications/${ids.m1}/3f2a-11.jpg`])).r; assert(r.status === 'pending'); });

// ── Error-log flooding by signed-out visitors
await t('signed-out visitors can add at most 20 new error kinds an hour', async () => {
  for (let i = 0; i < 40; i++) await as(null, `select public.log_client_error('bot', $1)`, ['spam message kind ' + 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN'[i]]);
  const n = (await db.query(`select count(*)::int n from public.client_errors where anon`)).rows[0].n; assert(n === 20, 'anon rows ' + n);
  await as('m1', `select public.log_client_error('app', 'real error from a member')`);
  assert((await db.query(`select count(*)::int n from public.client_errors where message = 'real error from a member'`)).rows[0].n === 1, 'member error dropped');
});

// ── Storage quotas
await t('photo uploads are capped at 40 files per member', async () => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${ids.m1}', false); set role authenticated;`);
  try {
    for (let i = 0; i < 40; i++) await db.query(`insert into storage.objects (bucket_id, name) values ('photos', $1)`, [`${ids.m1}/p${i}.jpg`]);
    try { await db.query(`insert into storage.objects (bucket_id, name) values ('photos', $1)`, [`${ids.m1}/p40.jpg`]); throw new Error('41st upload allowed'); }
    catch (e) { assert(/row-level security/.test(e.message), e.message); }
    try { await db.query(`insert into storage.objects (bucket_id, name) values ('photos', $1)`, [`${ids.m2}/sneaky.jpg`]); throw new Error('upload into another member\'s folder'); }
    catch (e) { assert(/row-level security/.test(e.message), e.message); }
  } finally { await db.exec('reset role'); }
  // the other member is unaffected
  await db.exec(`select set_config('request.jwt.claim.sub', '${ids.m2}', false); set role authenticated;`);
  try { await db.query(`insert into storage.objects (bucket_id, name) values ('photos', $1)`, [`${ids.m2}/ok.jpg`]); } finally { await db.exec('reset role'); }
});
await t('voice notes: only into your own conversations, at most 200 a day', async () => {
  await as('m1', `select public.swipe($1, 'like')`, [ids.m2]); await as('m2', `select public.swipe($1, 'like')`, [ids.m1]);
  const mid = (await db.query(`select id from public.matches limit 1`)).rows[0].id;
  await db.exec(`select set_config('request.jwt.claim.sub', '${ids.m1}', false); set role authenticated;`);
  try {
    try { await db.query(`insert into storage.objects (bucket_id, name) values ('voice', $1)`, [`${'1'.repeat(8)}-1111-1111-1111-111111111111/v.webm`]); throw new Error('upload into a stranger\'s chat'); }
    catch (e) { assert(/row-level security/.test(e.message), e.message); }
    for (let i = 0; i < 200; i++) await db.query(`insert into storage.objects (bucket_id, name) values ('voice', $1)`, [`${mid}/v${i}.webm`]);
    try { await db.query(`insert into storage.objects (bucket_id, name) values ('voice', $1)`, [`${mid}/v200.webm`]); throw new Error('201st voice note allowed'); }
    catch (e) { assert(/row-level security/.test(e.message), e.message); }
  } finally { await db.exec('reset role'); }
});
await t('the quota helper can\'t be used to look at other people\'s files', async () => {
  const a = (await db.query(`select has_function_privilege('anon', 'public._my_storage_count(text)', 'execute') x`)).rows[0].x; assert(!a, 'anon can call');
  const n = (await as('m2', `select public._my_storage_count('photos') n`)).n; assert(n === 1, 'counts someone else\'s files: ' + n);
});

// ── Surface
await t('anon can still execute only 3 functions; new helpers are private', async () => {
  const r = (await db.query(`select array_agg(p.proname order by p.proname) a from pg_proc p where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')`)).rows[0].a;
  assert(JSON.stringify(r) === '["get_settings","log_client_error","username_available"]', JSON.stringify(r));
  for (const f of ['_coarse(double precision)', '_age_date(date)', '_valid_signup_dob(jsonb)', '_audit_immutable()'])
    assert(!(await db.query(`select has_function_privilege('authenticated', 'public.${f}', 'execute') x`)).rows[0].x, f + ' callable');
  assert(!(await db.query(`select 1 from pg_proc where proname = 'admin_users'`)).rows.length, 'legacy admin_users still exists');
  assert((await db.query(`select public._schema_version() v`)).rows[0].v === 18);
});
console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
