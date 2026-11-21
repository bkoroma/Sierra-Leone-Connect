// Live backend: Supabase Auth + Postgres RPCs (see supabase/schema.sql) + Storage + Realtime.
// Same interface as demo.js.
import { uid, passwordProblem } from '../util.js';

const SDK = '../vendor/supabase-2.49.4.js'; // supabase-js 2.49.4, bundled locally (works offline-first and inside the Android app)

// Inside the Android app the page origin is https://localhost, which email links can't open —
// send confirmation/reset links to the public website instead.
const isNative = () => !!window.Capacitor?.isNativePlatform?.();
const webHome = () => isNative() ? (CONFIG_REF.APP_URL || '').replace(/\/?$/, '/') : location.origin + location.pathname;
let CONFIG_REF = {};

export async function createSupabaseApi(cfg) {
  CONFIG_REF = cfg;
  const { createClient } = await import(SDK);
  const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });

  // The app registers a handler so a lost session (expired sign-in, ban, suspension, maintenance) is handled once,
  // in one place, instead of every screen showing its own error.
  let onLost = null, lostFired = false;
  const OFFLINE = /failed to fetch|networkerror|network request failed|load failed|fetch failed/i;
  const rpc = async (fn, args) => {
    let res;
    try { res = await sb.rpc(fn, args); } catch (e) { res = { error: e }; }
    const { data, error } = res;
    if (!error) return data;
    const raw = String(error.message || '');
    if (OFFLINE.test(raw)) throw Object.assign(new Error('No internet connection. Check your connection and try again.'), { code: 'offline' });
    const msg = raw.replace(/^.*?ERROR:\s*/, '') || 'Request failed';
    const kind = error.code === 'PGRST301' || /jwt expired|invalid jwt|please log in again/i.test(raw) ? 'auth'
      : /has been banned|is suspended/i.test(raw) ? 'status' : /down for maintenance/i.test(raw) ? 'maintenance' : null;
    if (kind && onLost && !lostFired) { lostFired = true; setTimeout(() => onLost(kind, msg), 0); }
    throw Object.assign(new Error(kind === 'auth' ? 'Your session has ended. Please log in again.' : msg), { code: kind || error.code });
  };
  // Friendlier wording for the auth errors members actually hit. `code` lets the app offer the right next step.
  const AUTH_MSG = [
    [/email not confirmed/i, 'email_not_confirmed', 'Please confirm your email first — check your inbox and spam folder for the link.'],
    [/invalid login credentials/i, 'invalid_credentials', 'Email or password is incorrect.'],
    [/already registered|already been registered/i, 'user_exists', 'An account with this email already exists. Try logging in or resetting your password.'],
    [/rate limit|only request this after/i, 'rate_limited', 'Too many emails were requested. Please wait a minute and try again.'],
    [/database error saving new user/i, 'signup_rejected', 'We couldn\'t create your account — that username may have just been taken, or sign-ups are paused.'],
    [/new password should be different/i, 'same_password', 'Choose a password you haven\'t used before.']
  ];
  const authErr = e => {
    if (!e) return;
    if (OFFLINE.test(e.message || '')) throw Object.assign(new Error('No internet connection. Check your connection and try again.'), { code: 'offline' });
    const hit = AUTH_MSG.find(([re]) => re.test(e.message || ''));
    throw Object.assign(new Error(hit ? hit[2] : e.message), { code: hit ? hit[1] : e.code });
  };
  const userId = async () => (await sb.auth.getUser()).data.user?.id;
  // Read from the locally stored session (no network round trip) — used for things sent many times, like typing.
  const localUserId = async () => (await sb.auth.getSession()).data.session?.user?.id;
  const mapMsg = r => ({ id: r.id, matchId: r.match_id, from: r.sender, body: r.body, kind: r.kind || 'text', media: r.media, meta: r.meta, ctx: r.ctx, at: r.created_at, flagged: r.flagged || [] });
  const chans = new Map(); const signed = new Map();
  const extOf = type => /mp4|m4a|aac/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg' : 'webm';
  const toBlob = async dataUrl => (await fetch(dataUrl)).blob();
  // Object path inside one of OUR buckets for a public URL, or null for anything else.
  const storagePath = (url, bucket) => {
    const pre = `${cfg.SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/public/${bucket}/`;
    return typeof url === 'string' && url.startsWith(pre) ? decodeURIComponent(url.slice(pre.length).split('?')[0]) : null;
  };

  async function upload(bucket, dataUrl) {
    const id = await userId(); if (!id) throw new Error('Please log in again.');
    const path = `${id}/${uid()}.jpg`;
    const { error } = await sb.storage.from(bucket).upload(path, await toBlob(dataUrl), { contentType: 'image/jpeg', upsert: false });
    if (error) throw uploadErr(error);
    return path;
  }
  // Storage refuses uploads over the member's quota with a row-level-security error; say what it means.
  function uploadErr(error) {
    return new Error(/row-level security|violates/i.test(error.message || '') ? 'Upload refused. You may have reached the upload limit: remove some old photos or voice notes, or try again tomorrow.' : error.message);
  }
  // Files in the member's own photos folder that their profile points at. When a save drops one (a photo replaced or
  // removed, a voice intro deleted), the file is erased too, so old pictures don't stay public on the storage server.
  let ownMedia = null;
  const mediaOf = p => new Set([...(p?.photos || []), p?.voice].map(u => storagePath(u, 'photos')).filter(Boolean));
  async function trackMedia(p) {
    const now = mediaOf(p), gone = ownMedia ? [...ownMedia].filter(x => !now.has(x)) : [];
    ownMedia = now;
    const mine = gone.filter(x => p?.id && x.startsWith(p.id + '/'));
    if (mine.length) { try { await sb.storage.from('photos').remove(mine); } catch { /* best effort; the file stays until account deletion */ } }
    return p;
  }

  // A password-reset link signs the person in with a recovery session. The app shows its own "new password" sheet.
  let recovery = false, onRecovery = null;
  sb.auth.onAuthStateChange(ev => { if (ev === 'PASSWORD_RECOVERY') { recovery = true; onRecovery?.(); } });

  const selfiePaths = new Map();
  const api = {
    mode: 'live',
    async init() {},

    // Auth
    usernameAvailable: u => rpc('username_available', { p_username: u }),
    async signUp({ email, password, dob, gender, firstName, lastName, username, country, city, lat, lng, termsVersion, sensitiveConsent }) {
      const bad = passwordProblem(password, { email, username }); if (bad) throw new Error(bad);
      const { data, error } = await sb.auth.signUp({ email: String(email).trim(), password, options: { emailRedirectTo: webHome(),
        // Read by the handle_new_user trigger, which validates and saves them to the profile.
        data: { first_name: firstName, last_name: lastName, username, dob, gender, country, city: city || null, lat: lat ?? null, lng: lng ?? null,
          terms_version: termsVersion || null, sensitive_consent: !!sensitiveConsent } } });
      authErr(error);
      // When the address is already registered, Supabase answers with a placeholder user (no identities) and sends
      // nothing, so the person would wait for an e-mail that never comes.
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        throw Object.assign(new Error('An account with this email already exists. Try logging in or resetting your password.'), { code: 'user_exists' });
      }
      return data.user;
    },
    onSessionLost(cb) { onLost = cb; },
    async signIn({ email, password }) { const { data, error } = await sb.auth.signInWithPassword({ email: String(email).trim(), password }); authErr(error); lostFired = false; return data.user; },
    async signOut() { ownMedia = null; await sb.auth.signOut(); },
    // Ends every session of this account (phones, other browsers), then this one.
    async signOutEverywhere() { ownMedia = null; const { error } = await sb.auth.signOut({ scope: 'global' }); authErr(error); },
    onRecovery(cb) { onRecovery = cb; if (recovery) cb(); },
    async updatePassword(password) {
      const bad = passwordProblem(password); if (bad) throw new Error(bad);
      const { error } = await sb.auth.updateUser({ password }); authErr(error); recovery = false;
      // A new password should lock out anyone who had the old one: end every other session.
      try { await sb.auth.signOut({ scope: 'others' }); } catch { /* this device stays signed in either way */ }
      return { ok: true };
    },
    async resendConfirmation(email) {
      const { error } = await sb.auth.resend({ type: 'signup', email: String(email).trim(), options: { emailRedirectTo: webHome() } });
      authErr(error); return { ok: true, note: 'Confirmation email sent — check the inbox and spam folder.' };
    },
    async logError(page, message, stack = '') {
      try { await sb.rpc('log_client_error', { p_page: page, p_message: String(message || ''), p_stack: String(stack || ''), p_ua: navigator.userAgent, p_version: cfg.VERSION || '' }); } catch { /* ignore */ }
    },
    async resetPassword(email) { const { error } = await sb.auth.resetPasswordForEmail(String(email).trim(), { redirectTo: webHome() }); authErr(error); return { ok: true, note: 'Check your email for a reset link.' }; },
    async session() {
      const { data } = await sb.auth.getSession();
      if (!data.session) return null;
      let s;
      // A stored sign-in the server no longer accepts (revoked, or the project's keys changed) must not trap the app
      // on its start-up error screen: forget it on this device and start signed out.
      try { s = await rpc('my_session'); } catch (e) {
        if (e.code !== 'auth') throw e;
        lostFired = false; try { await sb.auth.signOut({ scope: 'local' }); } catch { /* already gone */ }
        return null;
      }
      if (!s) return null;
      const aal = (await sb.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel || 'aal1';
      return { ...s, aal };
    },

    // Profile
    me: async () => trackMedia(await rpc('get_me')),
    acceptTerms: (version, sensitive = true) => rpc('accept_terms', { p_version: version, p_sensitive: sensitive }),
    exportData: () => rpc('export_my_data'),
    ackNotice: () => rpc('ack_notice'),
    saveProfile: async p => trackMedia(await rpc('save_profile', { p })),
    async uploadPhoto(dataUrl) {
      if (/^https:\/\//.test(dataUrl)) return dataUrl;
      const path = await upload('photos', dataUrl);
      return sb.storage.from('photos').getPublicUrl(path).data.publicUrl;
    },
    async uploadVoice(dataUrl, matchId) {
      const id = await userId(); if (!id) throw new Error('Please log in again.');
      const blob = await toBlob(dataUrl); const bt = (blob.type || '').split(';')[0]; const type = /^audio\//.test(bt) ? bt : 'audio/webm';
      if (blob.size > 2 * 1024 * 1024) throw new Error('Recording is too long.');
      const bucket = matchId ? 'voice' : 'photos', path = `${matchId || id}/${uid()}.${extOf(type)}`;
      const { error } = await sb.storage.from(bucket).upload(path, blob, { contentType: type, upsert: false });
      if (error) throw uploadErr(error);
      return matchId ? path : sb.storage.from('photos').getPublicUrl(path).data.publicUrl;
    },
    async mediaUrl(src) {
      if (/^(https:|data:|blob:)/.test(src)) return src;
      const hit = signed.get(src); if (hit && hit.exp > Date.now()) return hit.url;
      const { data, error } = await sb.storage.from('voice').createSignedUrl(src, 3600);
      if (error) throw new Error(error.message);
      signed.set(src, { url: data.signedUrl, exp: Date.now() + 3500e3 }); return data.signedUrl;
    },
    saveAnswer: (qid, ans, qotd = false) => rpc('save_answer', { p_qid: qid, p_m: ans.m, p_a: ans.a, p_i: ans.i, p_qotd: qotd }),
    removeAnswer: qid => rpc('remove_answer', { p_qid: qid }),
    async requestVerification(dataUrl) { const path = await upload('verifications', dataUrl); return rpc('request_verification', { p_selfie: 'verifications/' + path }); },
    async deleteAccount() {
      // Erase uploaded photos, voice notes and selfies first (Storage API), then the account itself.
      // my_media also checks the account may be deleted, so nothing is erased for an account that would stay.
      // If the list can't be read we stop: deleting the account first would leave its files behind for good.
      const files = await rpc('my_media');
      const byBucket = {};
      for (const f of files || []) (byBucket[f.bucket] ||= []).push(f.path);
      for (const [bucket, paths] of Object.entries(byBucket)) {
        for (let i = 0; i < paths.length; i += 100) {
          const { error } = await sb.storage.from(bucket).remove(paths.slice(i, i + 100));
          if (error) throw new Error('We couldn\'t erase your uploads. Please try again in a moment.');
        }
      }
      await rpc('delete_account'); await sb.auth.signOut();
    },

    // Discovery
    settings: () => rpc('get_settings'),
    quota: () => rpc('quota'),
    deck: mode => rpc('get_deck', { p_mode: mode }),
    swipe: (id, kind, o = {}) => rpc('swipe', { p_target: id, p_kind: kind, p_comment: o.comment || '', p_ref: o.ref || '' }),
    undo: () => rpc('undo_swipe'),
    likesYou: () => rpc('likes_you'),
    touchStreak: () => rpc('touch_streak'),

    // Matches & chat
    matches: () => rpc('my_matches'),
    messages: id => rpc('get_messages', { p_match: id }),
    send: (id, body, o = {}) => rpc('send_message', { p_match: id, p_body: body || '', p_kind: o.kind || 'text', p_media: o.media || null, p_meta: o.meta || null }),
    extendMatch: id => rpc('extend_match', { p_match: id }),
    async typing(matchId) { const me = await localUserId(); chans.get(matchId)?.send({ type: 'broadcast', event: 'typing', payload: { from: me } }); },
    unmatch: id => rpc('unmatch', { p_match: id }),
    report: (target, reason, details = '', messageId = null) => rpc('report_user', { p_target: target, p_reason: reason, p_details: details, p_message: messageId }),
    block: target => rpc('block_user', { p_target: target }),
    subscribe(matchId, cb) {
      const all = matchId === '*';
      const ch = sb.channel(all ? 'inbox-' + uid().slice(0, 8) : 'match-' + matchId)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', ...(all ? {} : { filter: `match_id=eq.${matchId}` }) }, payload => cb({ type: 'message', msg: mapMsg(payload.new) }));
      if (!all) { ch.on('broadcast', { event: 'typing' }, ({ payload }) => cb({ type: 'typing', from: payload?.from })); chans.set(matchId, ch); }
      ch.subscribe();
      return () => { if (!all) chans.delete(matchId); sb.removeChannel(ch); };
    },

    // Staff MFA (TOTP)
    mfa: {
      async status() {
        const [{ data: a }, { data: f }] = await Promise.all([sb.auth.mfa.getAuthenticatorAssuranceLevel(), sb.auth.mfa.listFactors()]);
        return { aal: a?.currentLevel, factors: (f?.totp || []).filter(x => x.status === 'verified') };
      },
      async enroll() {
        const { data: f } = await sb.auth.mfa.listFactors();
        for (const x of (f?.all || []).filter(x => x.status !== 'verified')) await sb.auth.mfa.unenroll({ factorId: x.id });
        const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'SL Connect staff' });
        authErr(error);
        return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
      },
      async verify(factorId, code) { const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code }); authErr(error); }
    },

    admin: {
      stats: () => rpc('admin_stats'),
      users: (q = '') => rpc('admin_members', { p_q: q, p_filter: 'all' }),
      members: (q = '', filter = 'all') => rpc('admin_members', { p_q: q, p_filter: filter }),
      member: id => rpc('admin_member', { p_id: id }),
      setStatus: (id, status, reason = '', days = null) => rpc('admin_moderate', { p_id: id, p_status: status, p_reason: reason || '', p_days: days }),
      warn: (id, message) => rpc('admin_warn', { p_id: id, p_message: message }),
      async editMember(id, action, index = null) {
        const r = await rpc('admin_edit_member', { p_id: id, p_action: action, p_index: index });
        // Removed photos / voice intros are also deleted from storage so the old public link stops working.
        const path = storagePath(r?.removed, 'photos');
        if (path) { try { await sb.storage.from('photos').remove([path]); } catch { /* the profile no longer references it */ } }
        return r;
      },
      async deleteUser(id) {
        const files = await rpc('admin_user_media', { p_id: id });
        const byBucket = {};
        for (const f of files || []) (byBucket[f.bucket] ||= []).push(f.path);
        for (const [bucket, paths] of Object.entries(byBucket)) {
          for (let i = 0; i < paths.length; i += 100) {
            // Stop if the files can't be erased: deleting the account first would leave them behind for good.
            const { error } = await sb.storage.from(bucket).remove(paths.slice(i, i + 100));
            if (error) throw new Error('Their uploads couldn\'t be erased, so the account was not deleted. Please try again.');
          }
        }
        await rpc('super_delete_user', { p_id: id });
      },
      reports: (status = 'open') => rpc('admin_reports', { p_status: status }),
      resolveReport: (id, action, note = '', days = null) => rpc('admin_handle_report', { p_id: id, p_action: action, p_note: note || '', p_days: days }),
      async verifications() {
        const rows = await rpc('admin_verifications');
        return Promise.all((rows || []).map(async r => {
          const path = (r.verificationSelfie || '').replace(/^verifications\//, '');
          selfiePaths.set(r.id, path);
          const { data } = path ? await sb.storage.from('verifications').createSignedUrl(path, 600) : { data: null };
          return { ...r, verificationSelfie: data?.signedUrl || '' };
        }));
      },
      async decideVerification(id, ok) {
        await rpc('admin_decide_verification', { p_id: id, p_approve: ok });
        // The selfie is only needed for the decision, so it's deleted straight away (data minimisation).
        const path = selfiePaths.get(id);
        if (path) { try { await sb.storage.from('verifications').remove([path]); } catch { /* reference already cleared */ } selfiePaths.delete(id); }
      },
      flagged: () => rpc('admin_flagged'),
      clearFlag: id => rpc('admin_clear_flag', { p_id: id }),
      setRole: (id, role) => rpc('super_set_role', { p_id: id, p_role: role }),
      saveSettings: s => rpc('super_save_settings', { p: s }),
      health: () => rpc('super_health'),
      clearErrors: () => rpc('super_clear_errors'),
      note: (id, text = '', kind = 'note') => rpc('admin_note', { p_id: id, p_text: text, p_kind: kind }),
      async sendReset(id, email) { const r = await api.resetPassword(email); await rpc('admin_note', { p_id: id, p_text: '', p_kind: 'send_reset' }); return r; },
      async resendConfirm(id, email) { const r = await api.resendConfirmation(email); await rpc('admin_note', { p_id: id, p_text: '', p_kind: 'resend_confirm' }); return r; },
      audit: () => rpc('super_audit'),
      analytics: () => rpc('super_analytics')
    }
  };
  return api;
}
