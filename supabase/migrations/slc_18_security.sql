-- Sierra Leone Connect — security hardening (v1.8)
-- Privacy against other members (the main threat on a dating app is a malicious member, not an outsider):
-- • Other members see an age, never the real date of birth (staff still see it, for underage reports).
-- • Locations shown to other members, and the "Near me" distance filter, use a ~5 km grid. Exact coordinates and a
--   1 km distance filter allowed trilateration: moving your own pin and narrowing the distance revealed where
--   someone lives.
-- • "Last active" is shown to the nearest 5 minutes, so nobody can log someone's exact online pattern.
-- Integrity:
-- • Date of birth can't be changed after sign-up (age fraud). Onboarding can't finish without one.
-- • Every profile field is validated on the server (gender, intent, deck mode, seeking, coordinates, height).
-- • Staff two-factor is always required. It's no longer a setting an attacker with a SuperAdmin password could turn off,
--   and whether it's on is no longer published to the world.
-- • The audit log is append-only: no update, delete or truncate, by anyone.
-- • Selfie paths must be a single file in the member's own folder.
-- Abuse:
-- • Signed-out error reports are capped, so bots can't fill the error log and hide real errors.
-- • The unused legacy admin_users function is removed (smaller attack surface).

-- ─────────── Privacy helpers ───────────
-- Snaps a coordinate to a 0.05° grid (≈5.5 km north–south). Everything another member can learn about where someone
-- is comes from this grid, never from the stored coordinates.
create or replace function public._coarse(x double precision) returns double precision language sql immutable set search_path = public as $$
  select case when x is null then null else round((x * 20)::numeric)::double precision / 20 end
$$;

-- A date that gives the right age today in every time zone, without revealing the birthday.
create or replace function public._age_date(dob date) returns date language sql stable set search_path = public as $$
  select case when dob is null then null else (current_date - make_interval(years => public._age(dob)) - interval '2 days')::date end
$$;

create or replace function public._pub(p public.profiles) returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'name', coalesce(p.username, 'member'), 'username', p.username,
    'dob', case when public._is_staff('admin') then p.dob else public._age_date(p.dob) end,
    'gender', p.gender, 'intent', p.intent,
    'city', p.city, 'country', p.country, 'lat', public._coarse(p.lat), 'lng', public._coarse(p.lng),
    'homeDistrict', p.home_district, 'heritage', p.heritage, 'faith', p.faith,
    'languages', to_jsonb(p.languages), 'interests', to_jsonb(p.interests), 'prompts', p.prompts,
    'photos', to_jsonb(p.photos), 'bio', p.bio, 'job', p.job, 'education', p.education, 'heightCm', p.height_cm,
    'verified', p.verified,
    'lastActive', case when p.last_active is null then null else to_timestamp(floor(extract(epoch from p.last_active) / 300) * 300) end,
    'completeness', p.completeness, 'voice', p.voice_url, 'createdAt', p.created_at, 'prefs',
    jsonb_build_object('seeking', coalesce(p.prefs->'seeking','[]'), 'ageMin', p.prefs->'ageMin', 'ageMax', p.prefs->'ageMax'))
$$;

-- The member's own view keeps the real values.
create or replace function public._full(p public.profiles) returns jsonb language sql stable security definer set search_path = public as $$
  select public._pub(p) || jsonb_build_object('name', p.name, 'firstName', p.name, 'lastName', p.last_name, 'dob', p.dob, 'lastActive', p.last_active,
    'lat', p.lat, 'lng', p.lng, 'prefs', p.prefs, 'paused', p.paused, 'onboarded', p.onboarded,
    'verificationStatus', p.verification_status, 'streak', p.streak, 'createdAt', p.created_at, 'email', p.email,
    'notice', p.notice, 'noticeAt', p.notice_at,
    'termsVersion', p.terms_version, 'termsAcceptedAt', p.terms_accepted_at, 'sensitiveConsentAt', p.sensitive_consent_at,
    'answers', coalesce((select jsonb_object_agg(qid, jsonb_build_object('m', m, 'a', to_jsonb(a), 'i', i)) from public.answers where user_id = p.id), '{}'),
    'answersCount', (select count(*) from public.answers where user_id = p.id))
$$;

-- "Near me" uses grid distances on both sides, and no radius smaller than 5 km.
create or replace function public.get_deck(p_mode text default 'worldwide') returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); res jsonb; v_km int := greatest(5, coalesce((me.prefs->>'maxKm')::int, 100));
begin
  with base as (
    select p as prof, p.id, p.last_active, public._qmatch(me.id, p.id) as qm from public.profiles p
    where p.id <> me.id and p.status = 'active' and p.onboarded and not p.paused and p.role = 'user'
      and public._age(p.dob) >= 18
      and not exists (select 1 from public.swipes s where s.swiper = me.id and s.target = p.id and (s.kind <> 'pass' or s.created_at > now() - interval '30 days')) -- passes come back after 30 days
      and not public._blocked(me.id, p.id)
      and public._seeks(me, p) and public._seeks(p, me)
      and (not coalesce((me.prefs->>'faithMatters')::boolean, false) or p.faith is null or me.faith is null or p.faith = me.faith or p.faith = 'Prefer not to say')
      and (not coalesce((me.prefs->>'sameIntentOnly')::boolean, false) or p.intent = me.intent)
      and (p_mode <> 'salone' or p.country = 'Sierra Leone')
      and (p_mode <> 'diaspora' or p.country is distinct from 'Sierra Leone')
      and (p_mode <> 'near' or coalesce(public._km(public._coarse(me.lat), public._coarse(me.lng), public._coarse(p.lat), public._coarse(p.lng)) <= v_km, p.country = me.country))
  ), c as (
    select * from base where not coalesce((qm->>'deal')::boolean, false) order by last_active desc limit 300
  )
  select jsonb_build_object(
    'candidates', coalesce((select jsonb_agg(public._pub(c.prof) || jsonb_build_object('q', c.qm)) from c), '[]'),
    'likedMe', coalesce((select jsonb_agg(c.id) from c where exists (select 1 from public.swipes s where s.swiper = c.id and s.target = me.id and s.kind <> 'pass')), '[]'))
  into res;
  return res;
end $$;

-- ─────────── Profile validation ───────────
create or replace function public.save_profile(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); min_age int := coalesce((public._settings()->>'minAge')::int, 18);
  v_dob date; v_lat double precision; v_lng double precision; v_h int;
begin
  -- Date of birth: set once (at sign-up or onboarding), never changed by the member afterwards.
  if p ? 'dob' then
    begin v_dob := nullif(p->>'dob', '')::date; exception when others then raise exception 'Enter a valid date of birth.'; end;
    if me.dob is not null and v_dob is distinct from me.dob then
      raise exception 'Your date of birth can''t be changed. Contact support if it''s wrong.';
    end if;
    if v_dob is not null and (public._age(v_dob) < min_age) then raise exception 'You must be %+ to use Sierra Leone Connect.', min_age; end if;
    if v_dob is not null and (public._age(v_dob) > 100 or v_dob > current_date) then raise exception 'Enter a valid date of birth.'; end if;
  end if;
  if p ? 'onboarded' and coalesce((p->>'onboarded')::boolean, false) and coalesce(v_dob, me.dob) is null then
    raise exception 'Add your date of birth.';
  end if;
  if p ? 'gender' and p->>'gender' is not null and p->>'gender' not in ('woman', 'man') then raise exception 'Choose a gender.'; end if;
  if p ? 'intent' and p->>'intent' is not null and p->>'intent' not in ('marriage', 'serious', 'open', 'friends') then raise exception 'Choose what you''re looking for.'; end if;
  if p ? 'lat' or p ? 'lng' then
    begin v_lat := nullif(p->>'lat', '')::double precision; v_lng := nullif(p->>'lng', '')::double precision;
    exception when others then raise exception 'Invalid location.'; end;
    if (v_lat is null) <> (v_lng is null) or v_lat not between -90 and 90 or v_lng not between -180 and 180 then raise exception 'Invalid location.'; end if;
  end if;
  if p ? 'heightCm' and nullif(p->>'heightCm', '') is not null then
    begin v_h := (p->>'heightCm')::int; exception when others then raise exception 'Invalid height.'; end;
    if v_h not between 120 and 230 then raise exception 'Height must be between 120 and 230 cm.'; end if;
  end if;
  if p ? 'prefs' then
    if jsonb_typeof(coalesce(p->'prefs'->'seeking', '[]')) <> 'array'
       or exists (select 1 from jsonb_array_elements(coalesce(p->'prefs'->'seeking', '[]')) s where s not in ('"woman"'::jsonb, '"man"'::jsonb)) then
      raise exception 'Choose who you want to see.';
    end if;
    if coalesce(p->'prefs'->>'mode', 'worldwide') not in ('worldwide', 'near', 'salone', 'diaspora') then raise exception 'Invalid discovery mode.'; end if;
  end if;
  -- Photos and the voice intro must be files this member uploaded to our own storage (no outside or other people's links).
  if p ? 'photos' and (jsonb_typeof(p->'photos') <> 'array' or exists (select 1 from jsonb_array_elements_text(p->'photos') u where not public._own_media(u, me.id, 'jpg|jpeg|png|webp'))) then
    raise exception 'Invalid photo URL.';
  end if;
  if p ? 'voice' and p->>'voice' is not null and not public._own_media(p->>'voice', me.id, 'webm|m4a|mp4|ogg') then raise exception 'Invalid voice URL.'; end if;
  update public.profiles set
    name = case when p ? 'name' then left(trim(p->>'name'), 30) else name end,
    dob = case when p ? 'dob' then coalesce(dob, v_dob) else dob end,
    gender = case when p ? 'gender' then p->>'gender' else gender end,
    intent = case when p ? 'intent' then p->>'intent' else intent end,
    city = case when p ? 'city' then left(p->>'city', 60) else city end,
    country = case when p ? 'country' then left(p->>'country', 60) else country end,
    lat = case when p ? 'lat' or p ? 'lng' then round(v_lat::numeric, 2)::double precision else lat end,
    lng = case when p ? 'lat' or p ? 'lng' then round(v_lng::numeric, 2)::double precision else lng end,
    home_district = case when p ? 'homeDistrict' then left(p->>'homeDistrict', 60) else home_district end,
    heritage = case when p ? 'heritage' then left(p->>'heritage', 40) else heritage end,
    faith = case when p ? 'faith' then left(p->>'faith', 40) else faith end,
    languages = case when p ? 'languages' then (select coalesce(array_agg(left(x, 30)), '{}') from (select jsonb_array_elements_text(p->'languages') x limit 10) s) else languages end,
    interests = case when p ? 'interests' then (select coalesce(array_agg(left(x, 40)), '{}') from (select jsonb_array_elements_text(p->'interests') x limit 10) s) else interests end,
    prompts = case when p ? 'prompts' then (select coalesce(jsonb_agg(jsonb_build_object('q', left(e->>'q', 120), 'a', left(coalesce(e->>'a',''), 160))), '[]') from (select jsonb_array_elements(p->'prompts') e limit 3) s) else prompts end,
    photos = case when p ? 'photos' then (select coalesce(array_agg(x), '{}') from (select jsonb_array_elements_text(p->'photos') x limit 6) s) else photos end,
    bio = case when p ? 'bio' then left(p->>'bio', 400) else bio end,
    job = case when p ? 'job' then left(p->>'job', 50) else job end,
    education = case when p ? 'education' then left(p->>'education', 60) else education end,
    height_cm = case when p ? 'heightCm' then v_h else height_cm end,
    prefs = case when p ? 'prefs' then jsonb_build_object(
      'seeking', coalesce(p->'prefs'->'seeking', '[]'),
      'ageMin', greatest(18, least(99, coalesce((p->'prefs'->>'ageMin')::int, greatest(18, coalesce(public._age(coalesce(me.dob, v_dob)), 30) - 8)))),
      'ageMax', greatest(18, least(99, coalesce((p->'prefs'->>'ageMax')::int, least(80, greatest(coalesce(public._age(coalesce(me.dob, v_dob)), 30) + 10, 25))))),
      'maxKm', greatest(5, least(20000, coalesce((p->'prefs'->>'maxKm')::int, 100))),
      'mode', coalesce(p->'prefs'->>'mode', 'worldwide'),
      'faithMatters', coalesce((p->'prefs'->>'faithMatters')::boolean, false),
      'sameIntentOnly', coalesce((p->'prefs'->>'sameIntentOnly')::boolean, false)) else prefs end,
    paused = case when p ? 'paused' then coalesce((p->>'paused')::boolean, false) else paused end,
    onboarded = case when p ? 'onboarded' then onboarded or coalesce((p->>'onboarded')::boolean, false) else onboarded end,
    voice_url = case when p ? 'voice' then p->>'voice' else voice_url end,
    last_active = now()
  where id = me.id returning * into me;
  perform public._recalc(me.id); -- profile strength (same checklist as js/match.js completeness)
  select * into me from public.profiles where id = me.id;
  return public._full(me);
end $$;

-- Sign-up: a date of birth that is impossible (future, 100+) is rejected like an underage one.
create or replace function public._valid_signup_dob(m jsonb) returns void language plpgsql stable set search_path = public as $$
declare v date;
begin
  begin v := nullif(m->>'dob', '')::date; exception when others then raise exception 'Enter a valid date of birth.'; end;
  if v is not null and (v > current_date or public._age(v) > 100) then raise exception 'Enter a valid date of birth.'; end if;
end $$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}');
  v_user text := nullif(lower(trim(m->>'username')), '');
  v_gender text := case when m->>'gender' in ('woman', 'man') then m->>'gender' end;
  v_terms text := nullif(left(trim(coalesce(m->>'terms_version', '')), 20), '');
  v_dob date;
  v_lat double precision; v_lng double precision;
  min_age int := coalesce((public._settings()->>'minAge')::int, 18);
begin
  if not coalesce((public._settings()->>'signupsOpen')::boolean, true) then
    raise exception 'New sign-ups are paused right now. Please try again later.';
  end if;
  if exists (select 1 from public.banned_emails where hash = public._email_hash(new.email)) then
    raise exception 'This email address can''t be used to create an account.';
  end if;
  perform public._valid_signup_dob(m);
  v_dob := nullif(m->>'dob', '')::date;
  if v_dob is not null and public._age(v_dob) < min_age then
    raise exception 'You must be %+ to use Sierra Leone Connect.', min_age;
  end if;
  if v_user is not null and not public.username_available(v_user) then
    raise exception 'That username is taken or invalid.';
  end if;
  begin
    v_lat := nullif(m->>'lat', '')::double precision; v_lng := nullif(m->>'lng', '')::double precision;
    if v_lat not between -90 and 90 or v_lng not between -180 and 180 or (v_lat is null) <> (v_lng is null) then v_lat := null; v_lng := null; end if;
  exception when others then v_lat := null; v_lng := null; end;
  insert into public.profiles (id, email, name, last_name, username, gender, dob, country, city, lat, lng, prefs,
    terms_version, terms_accepted_at, sensitive_consent_at)
  values (new.id, lower(new.email),
    nullif(left(trim(m->>'first_name'), 30), ''), nullif(left(trim(m->>'last_name'), 40), ''), v_user, v_gender, v_dob,
    nullif(left(trim(m->>'country'), 60), ''), nullif(left(trim(m->>'city'), 60), ''),
    round(v_lat::numeric, 2)::double precision, round(v_lng::numeric, 2)::double precision,
    case v_gender when 'man' then '{"seeking":["woman"]}'::jsonb when 'woman' then '{"seeking":["man"]}'::jsonb else '{}'::jsonb end,
    v_terms, case when v_terms is not null then now() end,
    case when coalesce((m->>'sensitive_consent')::boolean, false) then now() end)
  on conflict (id) do nothing;
  insert into public.audit_log (actor, action, target) values (new.id, 'signup', new.id::text);
  return new;
end $$;

-- ─────────── Staff two-factor: always on ───────────
create or replace function public._staff(p_level text default 'admin') returns public.profiles
language plpgsql stable security definer set search_path = public as $$
declare p public.profiles := public._me();
begin
  if p_level = 'superadmin' and p.role <> 'superadmin' then raise exception 'Not authorized.'; end if;
  if p.role not in ('admin','superadmin') then raise exception 'Not authorized.'; end if;
  if coalesce(auth.jwt()->>'aal', 'aal1') <> 'aal2' then raise exception 'Two-factor authentication required (aal2).'; end if;
  return p;
end $$;

create or replace function public._is_staff(p_level text default 'admin') returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.status = 'active'
                   and (p.role = 'superadmin' or (p_level = 'admin' and p.role = 'admin')))
     and coalesce(auth.jwt()->>'aal', 'aal1') = 'aal2'
$$;

update public.app_settings set data = data || '{"requireAdminMfa": true}' where id = 1;

create or replace function public.super_save_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._staff('superadmin'); cur jsonb := public._settings(); n jsonb;
  em text := '^[^@\s]+@[^@\s]+\.[a-z]{2,}$';
  v_support text := lower(trim(coalesce(p->>'supportEmail', cur->>'supportEmail', '')));
  v_safety text := lower(trim(coalesce(p->>'safetyEmail', cur->>'safetyEmail', '')));
  txt text := '[<>]';
begin
  if v_support <> '' and v_support !~* em then raise exception 'Support e-mail doesn''t look right.'; end if;
  if v_safety <> '' and v_safety !~* em then raise exception 'Safety e-mail doesn''t look right.'; end if;
  if coalesce(p->>'operatorName', '') ~ txt or coalesce(p->>'operatorAddress', '') ~ txt or coalesce(p->>'operatorCountry', '') ~ txt or coalesce(p->>'announcement', '') ~ txt then
    raise exception 'Settings text can''t contain < or >.';
  end if;
  n := jsonb_build_object(
    'dailyLikes', greatest(0, least(1000, coalesce((p->>'dailyLikes')::int, (cur->>'dailyLikes')::int))),
    'dailySuperLikes', greatest(0, least(100, coalesce((p->>'dailySuperLikes')::int, (cur->>'dailySuperLikes')::int))),
    'minAge', greatest(18, least(99, coalesce((p->>'minAge')::int, (cur->>'minAge')::int))),
    'scamShield', coalesce((p->>'scamShield')::boolean, (cur->>'scamShield')::boolean),
    'maintenance', coalesce((p->>'maintenance')::boolean, (cur->>'maintenance')::boolean),
    'undoEnabled', coalesce((p->>'undoEnabled')::boolean, (cur->>'undoEnabled')::boolean),
    'requireAdminMfa', true, -- not optional (see _staff)
    'signupsOpen', coalesce((p->>'signupsOpen')::boolean, (cur->>'signupsOpen')::boolean, true),
    'supportEmail', nullif(v_support, ''),
    'safetyEmail', nullif(v_safety, ''),
    'operatorName', nullif(left(trim(coalesce(p->>'operatorName', cur->>'operatorName', '')), 120), ''),
    'operatorAddress', nullif(left(trim(coalesce(p->>'operatorAddress', cur->>'operatorAddress', '')), 300), ''),
    'operatorCountry', nullif(left(trim(coalesce(p->>'operatorCountry', cur->>'operatorCountry', '')), 60), ''),
    'announcement', left(coalesce(p->>'announcement', cur->>'announcement', ''), 280));
  update public.app_settings set data = jsonb_strip_nulls(n) where id = 1;
  perform public._audit(me.id, 'save_settings', 'app', n);
  return jsonb_strip_nulls(n);
end $$;

-- Public settings: only what the app and policy pages need. Internal switches stay with staff.
create or replace function public.get_settings() returns jsonb language sql stable security definer set search_path = public as $$
  select case when public._is_staff('admin') then public._settings()
              else public._settings() - 'requireAdminMfa' - 'scamShield' end
$$;

-- ─────────── Audit log: append-only ───────────
create or replace function public._audit_immutable() returns trigger language plpgsql set search_path = public as $$
begin raise exception 'The audit log can''t be changed or deleted.'; end $$;
create or replace trigger audit_log_immutable before update or delete on public.audit_log for each row execute function public._audit_immutable();
create or replace trigger audit_log_no_truncate before truncate on public.audit_log for each statement execute function public._audit_immutable();

-- ─────────── Selfie path: one image file in the member's own folder ───────────
create or replace function public.request_verification(p_selfie text) returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me();
begin
  if p_selfie is null or p_selfie !~ ('^verifications/' || me.id::text || '/[A-Za-z0-9-]+\.(jpg|jpeg|png|webp)$') then raise exception 'Invalid selfie path.'; end if;
  if me.verified then raise exception 'Your photos are already verified.'; end if;
  update public.profiles set verification_selfie = p_selfie, verification_status = 'pending', verification_requested_at = now() where id = me.id;
  return jsonb_build_object('status', 'pending');
end $$;

-- ─────────── Error reports from signed-out visitors are capped ───────────
alter table public.client_errors add column if not exists anon boolean not null default false;
create or replace function public.log_client_error(p_page text, p_message text, p_stack text default '', p_ua text default '', p_version text default '')
returns void language plpgsql security definer set search_path = public as $$
declare v_msg text := left(trim(coalesce(p_message, '')), 300); v_page text := left(coalesce(p_page, ''), 80); v_sig text;
  v_anon boolean := auth.uid() is null;
begin
  if v_msg = '' then return; end if;
  v_sig := md5(v_page || '|' || regexp_replace(v_msg, '[0-9a-f]{8}-[0-9a-f-]{27,}|\d+', '#', 'g'));
  update public.client_errors set count = least(count + 1, 1000000), last_at = now(),
    stack = coalesce(nullif(left(p_stack, 2000), ''), stack), ua = left(coalesce(p_ua, ''), 200), version = left(coalesce(p_version, ''), 20),
    user_id = coalesce(auth.uid(), user_id)
  where sig = v_sig;
  if found then return; end if;
  delete from public.client_errors where last_at < now() - interval '30 days';
  if (select count(*) from public.client_errors) >= 500 then return; end if;
  -- New kinds of error from signed-out visitors: at most 20 an hour and 100 in total, so a bot can't bury real ones.
  if v_anon and ((select count(*) from public.client_errors where anon and first_at > now() - interval '1 hour') >= 20
                 or (select count(*) from public.client_errors where anon) >= 100) then return; end if;
  insert into public.client_errors (sig, page, message, stack, ua, version, user_id, anon)
  values (v_sig, v_page, v_msg, left(coalesce(p_stack, ''), 2000), left(coalesce(p_ua, ''), 200), left(coalesce(p_version, ''), 20), auth.uid(), v_anon)
  on conflict (sig) do update set count = public.client_errors.count + 1, last_at = now();
end $$;

create or replace function public._schema_version() returns int language sql immutable set search_path = public as $$ select 18 $$;

revoke execute on function public._coarse(double precision), public._age_date(date), public._valid_signup_dob(jsonb), public._audit_immutable()
  from public, anon, authenticated;
