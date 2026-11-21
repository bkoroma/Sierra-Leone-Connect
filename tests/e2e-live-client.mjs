// Runs every line of the LIVE data layer (js/data/supabase.js) in a real browser against a scripted stand-in for
// supabase-js, so the code paths the demo never touches (auth errors, storage failures, MFA, realtime) are exercised.
import { chromium } from 'playwright';
const BASE = process.env.SLC_BASE || 'http://127.0.0.1:8766';

const FAKE = `
const F = window.__fake = { log: [], h: {}, authCbs: [], sent: [], removed: [] };
const call = (name, args, dflt = { data: null, error: null }) => { F.log.push([name, args]); const f = F.h[name]; if (!f) return dflt; const r = f(args); if (r instanceof Error) throw r; return r; };
export function createClient(url, key, opts) {
  F.created = { url, key, opts };
  const storage = { from: b => ({
    upload: async (p, blob, o) => call('storage.upload', { b, p, size: blob.size, type: o.contentType }, { data: { path: p }, error: null }),
    getPublicUrl: p => ({ data: { publicUrl: url + '/storage/v1/object/public/' + b + '/' + p } }),
    createSignedUrl: async (p, s) => call('storage.sign', { b, p, s }, { data: { signedUrl: 'https://signed/' + b + '/' + p }, error: null }),
    remove: async ps => { F.removed.push([b, ...ps]); return call('storage.remove', { b, ps }, { data: [], error: null }); }
  }) };
  const mfa = {
    getAuthenticatorAssuranceLevel: async () => call('mfa.aal', null, { data: { currentLevel: 'aal1' }, error: null }),
    listFactors: async () => call('mfa.list', null, { data: { all: [], totp: [] }, error: null }),
    unenroll: async a => call('mfa.unenroll', a),
    enroll: async a => call('mfa.enroll', a, { data: { id: 'f1', totp: { qr_code: 'qr', secret: 'sec' } }, error: null }),
    challengeAndVerify: async a => call('mfa.verify', a)
  };
  const auth = {
    getUser: async () => call('auth.getUser', null, { data: { user: { id: 'u1' } } }),
    getSession: async () => call('auth.getSession', null, { data: { session: { user: { id: 'u1' } } } }),
    signUp: async a => call('auth.signUp', a, { data: { user: { id: 'u1', identities: [{}] } }, error: null }),
    signInWithPassword: async a => call('auth.signIn', a, { data: { user: { id: 'u1' } }, error: null }),
    signOut: async a => call('auth.signOut', a),
    updateUser: async a => call('auth.updateUser', a),
    resend: async a => call('auth.resend', a),
    resetPasswordForEmail: async (e, o) => call('auth.reset', { e, o }),
    onAuthStateChange: cb => { F.authCbs.push(cb); return { data: { subscription: { unsubscribe() {} } } }; },
    mfa
  };
  return {
    auth, storage,
    rpc: async (fn, args) => call('rpc.' + fn, args),
    channel: name => { const ch = { name, handlers: [], on(type, filter, cb) { ch.handlers.push({ type, filter, cb }); return ch; },
      subscribe() { F.log.push(['channel.subscribe', name]); return ch; }, send(m) { F.sent.push([name, m]); } }; F.channels = [...(F.channels || []), ch]; return ch; },
    removeChannel: ch => F.log.push(['channel.remove', ch.name])
  };
}`;

let ok = 0, bad = 0;
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.route('**/js/vendor/supabase-2.49.4.js', r => r.fulfill({ contentType: 'text/javascript', body: FAKE }));
await page.route('**/__live.html', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>live</title><body></body>' }));
await page.goto(BASE + '/__live.html');
await page.evaluate(async () => {
  const { createSupabaseApi } = await import('/js/data/supabase.js');
  window.api = await createSupabaseApi({ SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon', APP_URL: 'https://site.example', VERSION: '9.9.9' });
});

// Each test runs in the page. `F` is the fake's state; set F.h[name] to script a response.
const t = async (name, fn, arg) => {
  try {
    await page.evaluate(() => { const F = window.__fake; F.h = {}; F.log = []; F.sent = []; F.removed = []; });
    const r = await page.evaluate(`(async () => { const F = window.__fake, api = window.api; const assert = (c, m) => { if (!c) throw new Error(m || 'assert'); };
      const rejects = async (p, re, code) => { try { await p; } catch (e) { if (re && !re.test(e.message)) throw new Error('wrong message: ' + e.message); if (code !== undefined && e.code !== code) throw new Error('wrong code: ' + e.code); return e; } throw new Error('expected rejection'); };
      const rpcCalls = () => F.log.filter(x => x[0].startsWith('rpc.')).map(x => x[0].slice(4));
      ${fn} })()`);
    ok++; console.log('✓', name, r ?? '');
  } catch (e) { bad++; console.log('✗', name, '—', e.message.split('\n')[0]); }
};

await t('client created with persisted, auto-refreshing session', `assert(F.created.url === 'https://proj.supabase.co' && F.created.opts.auth.persistSession && F.created.opts.auth.detectSessionInUrl);`);

// rpc() wrapper: success, offline, plain error, auth / status / maintenance loss
await t('rpc returns data', `F.h['rpc.quota'] = () => ({ data: { likes: 5 }, error: null }); assert((await api.quota()).likes === 5);`);
await t('rpc network failure → offline error', `F.h['rpc.quota'] = () => new TypeError('Failed to fetch'); await rejects(api.quota(), /No internet/, 'offline');`);
await t('rpc offline error object → offline', `F.h['rpc.quota'] = () => ({ data: null, error: { message: 'NetworkError when attempting to fetch resource.' } }); await rejects(api.quota(), /No internet/, 'offline');`);
await t('rpc server error strips "ERROR:" prefix', `F.h['rpc.swipe'] = () => ({ data: null, error: { message: 'ERROR:  Daily like limit reached', code: 'P0001' } }); await rejects(api.swipe('x', 'like'), /^Daily like limit reached$/, 'P0001');`);
await t('rpc empty error message → "Request failed"', `F.h['rpc.quota'] = () => ({ data: null, error: { message: '' } }); await rejects(api.quota(), /^Request failed$/);`);
await t('session loss fires once (auth), then again after sign-in', `
  const got = []; api.onSessionLost((k, m) => got.push(k));
  F.h['rpc.quota'] = () => ({ data: null, error: { message: 'JWT expired', code: 'PGRST301' } });
  await rejects(api.quota(), /session has ended/, 'auth'); await rejects(api.quota(), /session has ended/, 'auth');
  await new Promise(r => setTimeout(r, 10)); assert(got.join() === 'auth', got.join());
  await api.signIn({ email: ' a@b.c ', password: 'x' });
  F.h['rpc.quota'] = () => ({ data: null, error: { message: 'Your account has been banned' } });
  await rejects(api.quota(), /banned/, 'status'); await new Promise(r => setTimeout(r, 10)); assert(got.join() === 'auth,status', got.join());
  await api.signIn({ email: 'a@b.c', password: 'x' });
  F.h['rpc.quota'] = () => ({ data: null, error: { message: 'The app is down for maintenance' } });
  await rejects(api.quota(), /maintenance/, 'maintenance'); await new Promise(r => setTimeout(r, 10)); assert(got.join() === 'auth,status,maintenance', got.join());
  api.onSessionLost(null); await api.signIn({ email: 'a@b.c', password: 'x' });`);

// Auth
await t('signUp sends trimmed email, redirect and profile metadata', `
  await api.signUp({ email: ' n@x.io ', password: 'Kenema2026rain', dob: '1990-01-01', gender: 'woman', firstName: 'A', lastName: 'K', username: 'ak', country: 'Sierra Leone', city: '', lat: 0, lng: undefined, termsVersion: 'v', sensitiveConsent: 1 });
  const a = F.log.find(x => x[0] === 'auth.signUp')[1]; assert(a.email === 'n@x.io'); assert(a.options.emailRedirectTo === location.origin + location.pathname);
  const d = a.options.data; assert(d.city === null && d.lat === 0 && d.lng === null && d.sensitive_consent === true && d.terms_version === 'v' && d.username === 'ak', JSON.stringify(d));`);
await t('signUp with an existing email is reported', `F.h['auth.signUp'] = () => ({ data: { user: { id: 'x', identities: [] } }, error: null }); await rejects(api.signUp({ email: 'a', password: 'Kenema2026rain' }), /already exists/, 'user_exists');`);
await t('signUp without terms sends null terms_version', `await api.signUp({ email: 'a', password: 'Kenema2026rain' }); assert(F.log[0][1].options.data.terms_version === null && F.log[0][1].options.data.sensitive_consent === false);`);
for (const [msg, code] of [['Email not confirmed', 'email_not_confirmed'], ['Invalid login credentials', 'invalid_credentials'], ['User already registered', 'user_exists'], ['email rate limit exceeded', 'rate_limited'], ['Database error saving new user', 'signup_rejected'], ['New password should be different from the old password.', 'same_password'], ['Something odd', 'weird']]) {
  await t(`auth error "${msg}" → ${code}`, `F.h['auth.signIn'] = () => ({ data: {}, error: { message: ${JSON.stringify(msg)}, code: 'weird' } }); const e = await rejects(api.signIn({ email: 'a', password: 'b' }), null, ${JSON.stringify(code)}); assert(${code === 'weird' ? 'e.message === "Something odd"' : 'e.message !== ' + JSON.stringify(msg)});`);
}
await t('auth network failure → offline', `F.h['auth.signIn'] = () => ({ data: {}, error: { message: 'Failed to fetch' } }); await rejects(api.signIn({ email: 'a', password: 'b' }), /No internet/, 'offline');`);
await t('signOut', `await api.signOut(); assert(F.log[0][0] === 'auth.signOut');`);
await t('password recovery event → handler (now and when registered later)', `
  let n = 0; F.authCbs.forEach(cb => cb('SIGNED_IN')); api.onRecovery(() => n++); assert(n === 0);
  F.authCbs.forEach(cb => cb('PASSWORD_RECOVERY')); assert(n === 1); api.onRecovery(() => n++); assert(n === 2);
  await api.updatePassword('longenough1'); api.onRecovery(() => n++); assert(n === 2, 'recovery cleared after update');`);
await t('updatePassword rejects short passwords before calling the server', `await rejects(api.updatePassword('short'), /at least 10/); assert(!F.log.length);`);
await t('updatePassword surfaces auth errors', `F.h['auth.updateUser'] = () => ({ error: { message: 'New password should be different from the old password.' } }); await rejects(api.updatePassword('longenough1'), /haven't used/, 'same_password');`);
await t('resendConfirmation', `const r = await api.resendConfirmation(' a@b.c '); const a = F.log[0][1]; assert(a.type === 'signup' && a.email === 'a@b.c' && r.ok);`);
await t('resetPassword trims the email', `const r = await api.resetPassword(' a@b.c '); assert(F.log[0][1].e === 'a@b.c' && r.ok);`);
await t('resetPassword error', `F.h['auth.reset'] = () => ({ error: { message: 'For security purposes, you can only request this after 30 seconds.' } }); await rejects(api.resetPassword('a'), /wait a minute/, 'rate_limited');`);
await t('logError sends the report and never throws', `
  await api.logError('app', 'boom', 'stack'); const a = F.log.find(x => x[0] === 'rpc.log_client_error')[1]; assert(a.p_page === 'app' && a.p_version === '9.9.9' && a.p_stack === 'stack');
  F.h['rpc.log_client_error'] = () => new Error('down'); await api.logError('app', null);`);
await t('session: none stored', `F.h['auth.getSession'] = () => ({ data: { session: null } }); assert(await api.session() === null); assert(!F.log.some(x => x[0] === 'rpc.my_session'));`);
await t('session: profile missing', `assert(await api.session() === null);`);
await t('session: includes assurance level', `F.h['rpc.my_session'] = () => ({ data: { id: 'u1', role: 'admin' } }); F.h['mfa.aal'] = () => ({ data: { currentLevel: 'aal2' } }); const s = await api.session(); assert(s.role === 'admin' && s.aal === 'aal2');`);
await t('session: aal unknown → aal1', `F.h['rpc.my_session'] = () => ({ data: { id: 'u1' } }); F.h['mfa.aal'] = () => ({ data: null }); assert((await api.session()).aal === 'aal1');`);
await t('session: rejected sign-in is forgotten locally (no start-up error)', `
  const got = []; api.onSessionLost(k => got.push(k));
  F.h['rpc.my_session'] = () => ({ data: null, error: { message: 'invalid JWT: unable to parse or verify signature', code: 'PGRST301' } });
  assert(await api.session() === null); const so = F.log.find(x => x[0] === 'auth.signOut'); assert(so && so[1].scope === 'local', 'local sign-out');
  // a later real loss is still reported
  F.h['rpc.quota'] = () => ({ data: null, error: { message: 'JWT expired' } }); await rejects(api.quota(), null, 'auth');
  await new Promise(r => setTimeout(r, 10)); assert(got.filter(k => k === 'auth').length >= 1); api.onSessionLost(null); await api.signIn({ email: 'a', password: 'b' });`);
await t('session: other errors still fail start-up', `F.h['rpc.my_session'] = () => ({ data: null, error: { message: 'Failed to fetch' } }); await rejects(api.session(), /No internet/, 'offline');`);

// Profile & media
await t('profile RPCs pass the right arguments', `
  await api.me(); await api.acceptTerms('v1'); await api.acceptTerms('v1', false); await api.exportData(); await api.ackNotice(); await api.saveProfile({ bio: 'x' });
  await api.saveAnswer('q1', { m: 1, a: [1], i: 2 }); await api.saveAnswer('q2', { m: 0, a: [0], i: 4 }, true); await api.removeAnswer('q1');
  assert(rpcCalls().join() === 'get_me,accept_terms,accept_terms,export_my_data,ack_notice,save_profile,save_answer,save_answer,remove_answer', rpcCalls().join());
  const a = F.log.filter(x => x[0] === 'rpc.accept_terms'); assert(a[0][1].p_sensitive === true && a[1][1].p_sensitive === false);
  const s = F.log.filter(x => x[0] === 'rpc.save_answer'); assert(s[0][1].p_qotd === false && s[1][1].p_qotd === true && s[1][1].p_i === 4);`);
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
await t('uploadPhoto: https URL passes through', `assert(await api.uploadPhoto('https://x/y.jpg') === 'https://x/y.jpg' && !F.log.length);`);
await t('uploadPhoto: stores under the member folder and returns the public URL', `const u = await api.uploadPhoto('${JPEG}'); const up = F.log.find(x => x[0] === 'storage.upload')[1];
  assert(up.b === 'photos' && /^u1\\/[\\w-]+\\.jpg$/.test(up.p) && up.type === 'image/jpeg', JSON.stringify(up)); assert(u === 'https://proj.supabase.co/storage/v1/object/public/photos/' + up.p);`);
await t('upload: signed out', `F.h['auth.getUser'] = () => ({ data: { user: null } }); await rejects(api.uploadPhoto('${JPEG}'), /log in again/);`);
await t('upload: storage error', `F.h['storage.upload'] = () => ({ error: { message: 'The object exceeded the maximum allowed size' } }); await rejects(api.uploadPhoto('${JPEG}'), /maximum allowed size/);`);
await t('uploadVoice: chat note goes to the private voice bucket', `const r = await api.uploadVoice('data:audio/webm;codecs=opus;base64,GkXfow==', 'm1'); const up = F.log.find(x => x[0] === 'storage.upload')[1];
  assert(up.b === 'voice' && /^m1\\/.+\\.webm$/.test(up.p) && up.type === 'audio/webm' && r === up.p, JSON.stringify([up, r]));`);
await t('uploadVoice: profile intro is public; mp4 → m4a, ogg → ogg', `const r = await api.uploadVoice('data:audio/mp4;base64,AAAA'); const up = F.log.find(x => x[0] === 'storage.upload')[1];
  assert(up.b === 'photos' && /^u1\\/.+\\.m4a$/.test(up.p) && r.startsWith('https://proj.supabase.co/storage/v1/object/public/photos/u1/'));
  F.log = []; await api.uploadVoice('data:audio/ogg;base64,AAAA', 'm'); assert(/\\.ogg$/.test(F.log.find(x => x[0] === 'storage.upload')[1].p));`);
await t('uploadVoice: untyped blob defaults to webm', `F.log = []; await api.uploadVoice('data:;base64,AAAA', 'm'); const up = F.log.find(x => x[0] === 'storage.upload')[1]; assert(up.type === 'audio/webm' && /\\.webm$/.test(up.p), JSON.stringify(up));`);
await t('uploadVoice: too long / signed out / storage error', `
  const big = 'data:audio/webm;base64,' + btoa('x'.repeat(2 * 1024 * 1024 + 3)); await rejects(api.uploadVoice(big, 'm'), /too long/);
  F.h['storage.upload'] = () => ({ error: { message: 'new row violates row-level security policy' } }); await rejects(api.uploadVoice('data:audio/webm;base64,AAAA', 'm'), /upload limit/);
  F.h['auth.getUser'] = () => ({ data: { user: null } }); await rejects(api.uploadVoice('data:audio/webm;base64,AAAA', 'm'), /log in again/);`);
await t('mediaUrl: direct URLs pass through; voice paths are signed once and cached', `
  for (const u of ['https://a/b', 'data:x', 'blob:y']) assert(await api.mediaUrl(u) === u);
  const a = await api.mediaUrl('m1/v.webm'), b = await api.mediaUrl('m1/v.webm');
  assert(a === 'https://signed/voice/m1/v.webm' && a === b && F.log.filter(x => x[0] === 'storage.sign').length === 1);`);
await t('mediaUrl: signing error', `F.h['storage.sign'] = () => ({ error: { message: 'Object not found' } }); await rejects(api.mediaUrl('m9/none.webm'), /not found/);`);
await t('requestVerification uploads the selfie privately', `await api.requestVerification('${JPEG}'); const up = F.log.find(x => x[0] === 'storage.upload')[1]; const r = F.log.find(x => x[0] === 'rpc.request_verification')[1];
  assert(up.b === 'verifications' && r.p_selfie === 'verifications/' + up.p);`);

// Account deletion
await t('deleteAccount erases uploads in batches of 100, then the account, then signs out', `
  const files = [...Array(205)].map((_, i) => ({ bucket: 'photos', path: 'u1/' + i + '.jpg' })).concat([{ bucket: 'voice', path: 'm1/a.webm' }]);
  F.h['rpc.my_media'] = () => ({ data: files }); await api.deleteAccount();
  assert(F.removed.length === 4 && F.removed[0].length === 101 && F.removed[2].length === 6 && F.removed[3][0] === 'voice', F.removed.map(x => x.length).join());
  const order = F.log.map(x => x[0]).filter(x => /my_media|remove|delete_account|signOut/.test(x)); assert(order[0] === 'rpc.my_media' && order.at(-2) === 'rpc.delete_account' && order.at(-1) === 'auth.signOut', order.join());`);
await t('deleteAccount: nothing uploaded', `F.h['rpc.my_media'] = () => ({ data: null }); await api.deleteAccount(); assert(!F.removed.length && rpcCalls().join() === 'my_media,delete_account');`);
await t('deleteAccount: storage failure stops before the account is deleted', `F.h['rpc.my_media'] = () => ({ data: [{ bucket: 'photos', path: 'u1/a.jpg' }] }); F.h['storage.remove'] = () => ({ error: { message: 'x' } });
  await rejects(api.deleteAccount(), /couldn't erase/); assert(!rpcCalls().includes('delete_account'));`);
await t('deleteAccount: refused by the server (e.g. last SuperAdmin) erases nothing', `F.h['rpc.my_media'] = () => ({ error: { message: 'ERROR: You are the only SuperAdmin' } }); await rejects(api.deleteAccount(), /only SuperAdmin/); assert(!F.removed.length);`);

// Discovery & chat
await t('discovery and chat RPCs pass the right arguments', `
  await api.settings(); await api.deck('nearby'); await api.swipe('t', 'like'); await api.swipe('t', 'like', { comment: 'hi', ref: 'photo:0' });
  await api.undo(); await api.likesYou(); await api.touchStreak(); await api.matches(); await api.messages('m'); await api.send('m', 'yo'); await api.send('m', null, { kind: 'voice', media: 'm/a.webm', meta: { d: 3 } });
  await api.extendMatch('m'); await api.unmatch('m'); await api.report('t', 'spam'); await api.report('t', 'underage', 'd', 'msg1'); await api.block('t');
  assert(rpcCalls().join() === 'get_settings,get_deck,swipe,swipe,undo_swipe,likes_you,touch_streak,my_matches,get_messages,send_message,send_message,extend_match,unmatch,report_user,report_user,block_user', rpcCalls().join());
  const sw = F.log.filter(x => x[0] === 'rpc.swipe'); assert(sw[0][1].p_comment === '' && sw[1][1].p_ref === 'photo:0');
  const se = F.log.filter(x => x[0] === 'rpc.send_message'); assert(se[0][1].p_kind === 'text' && se[0][1].p_media === null && se[1][1].p_body === '' && se[1][1].p_kind === 'voice' && se[1][1].p_meta.d === 3);
  const rp = F.log.filter(x => x[0] === 'rpc.report_user'); assert(rp[0][1].p_details === '' && rp[0][1].p_message === null && rp[1][1].p_message === 'msg1');`);
await t('realtime: one conversation (messages + typing) and unsubscribe', `
  const got = []; const off = api.subscribe('m1', e => got.push(e)); const ch = F.channels.at(-1);
  assert(ch.name === 'match-m1' && ch.handlers[0].filter.filter === 'match_id=eq.m1');
  ch.handlers[0].cb({ new: { id: 1, match_id: 'm1', sender: 'u2', body: 'hi', created_at: 't' } }); ch.handlers[1].cb({ payload: { from: 'u2' } }); ch.handlers[1].cb({});
  assert(got[0].type === 'message' && got[0].msg.kind === 'text' && got[0].msg.from === 'u2' && got[0].msg.flagged.length === 0 && got[1].from === 'u2' && got[2].from === undefined, JSON.stringify(got));
  await api.typing('m1'); assert(F.sent[0][0] === 'match-m1' && F.sent[0][1].payload.from === 'u1'); assert(!F.log.some(x => x[0] === 'auth.getUser'), 'typing must not call the auth server');
  off(); await api.typing('m1'); assert(F.sent.length === 1 && F.log.some(x => x[0] === 'channel.remove'));`);
await t('realtime: inbox listens to all conversations, no typing', `const got = []; const off = api.subscribe('*', e => got.push(e)); const ch = F.channels.at(-1);
  assert(/^inbox-/.test(ch.name) && !('filter' in ch.handlers[0].filter) && ch.handlers.length === 1); ch.handlers[0].cb({ new: { id: 2, kind: 'voice', flagged: ['x'] } }); assert(got[0].msg.kind === 'voice' && got[0].msg.flagged[0] === 'x'); off();`);

// Staff two-factor
await t('mfa.status lists verified factors only', `F.h['mfa.list'] = () => ({ data: { totp: [{ id: 'a', status: 'verified' }, { id: 'b', status: 'unverified' }] } }); F.h['mfa.aal'] = () => ({ data: { currentLevel: 'aal2' } });
  const s = await api.mfa.status(); assert(s.aal === 'aal2' && s.factors.length === 1 && s.factors[0].id === 'a');`);
await t('mfa.status with no data', `F.h['mfa.list'] = () => ({ data: null }); F.h['mfa.aal'] = () => ({ data: null }); const s = await api.mfa.status(); assert(s.aal === undefined && s.factors.length === 0);`);
await t('mfa.enroll clears half-finished factors first', `F.h['mfa.list'] = () => ({ data: { all: [{ id: 'old', status: 'unverified' }, { id: 'ok', status: 'verified' }] } });
  const r = await api.mfa.enroll(); const un = F.log.filter(x => x[0] === 'mfa.unenroll'); assert(un.length === 1 && un[0][1].factorId === 'old' && r.qr === 'qr' && r.secret === 'sec' && r.factorId === 'f1');`);
await t('mfa.enroll with no factor list / error', `F.h['mfa.list'] = () => ({ data: null }); await api.mfa.enroll(); F.h['mfa.enroll'] = () => ({ data: null, error: { message: 'MFA enroll is disabled for TOTP' } }); await rejects(api.mfa.enroll(), /disabled/);`);
await t('mfa.verify', `await api.mfa.verify('f1', '123456'); assert(F.log[0][1].code === '123456'); F.h['mfa.verify'] = () => ({ error: { message: 'Invalid TOTP code entered' } }); await rejects(api.mfa.verify('f1', '000000'), /Invalid TOTP/);`);

// Admin & SuperAdmin
await t('admin RPCs pass the right arguments', `
  const A = api.admin; await A.stats(); await A.users(); await A.members('ami', 'reported'); await A.member('u'); await A.setStatus('u', 'suspended', '', 7); await A.setStatus('u', 'active');
  await A.warn('u', 'be nice'); await A.reports(); await A.reports('resolved'); await A.resolveReport('r', 'dismiss'); await A.resolveReport('r', 'suspend', 'n', 3);
  await A.flagged(); await A.clearFlag('m'); await A.setRole('u', 'admin'); await A.saveSettings({ a: 1 }); await A.health(); await A.clearErrors(); await A.note('u'); await A.note('u', 'hi', 'note'); await A.audit(); await A.analytics();
  assert(rpcCalls().join() === 'admin_stats,admin_members,admin_members,admin_member,admin_moderate,admin_moderate,admin_warn,admin_reports,admin_reports,admin_handle_report,admin_handle_report,admin_flagged,admin_clear_flag,super_set_role,super_save_settings,super_health,super_clear_errors,admin_note,admin_note,super_audit,super_analytics', rpcCalls().join());
  const m = F.log.filter(x => x[0] === 'rpc.admin_members'); assert(m[0][1].p_q === '' && m[0][1].p_filter === 'all' && m[1][1].p_filter === 'reported');
  const mo = F.log.filter(x => x[0] === 'rpc.admin_moderate'); assert(mo[0][1].p_days === 7 && mo[1][1].p_reason === '' && mo[1][1].p_days === null);
  const r = F.log.filter(x => x[0] === 'rpc.admin_reports'); assert(r[0][1].p_status === 'open' && r[1][1].p_status === 'resolved');
  const n = F.log.filter(x => x[0] === 'rpc.admin_note'); assert(n[0][1].p_text === '' && n[0][1].p_kind === 'note');`);
await t('editMember deletes a removed photo from storage (ours only)', `
  F.h['rpc.admin_edit_member'] = () => ({ data: { removed: 'https://proj.supabase.co/storage/v1/object/public/photos/u9/a%20b.jpg?t=1' } }); await api.admin.editMember('u9', 'remove_photo', 0);
  assert(F.removed[0][1] === 'u9/a b.jpg', JSON.stringify(F.removed));
  F.removed.length = 0; F.h['rpc.admin_edit_member'] = () => ({ data: { removed: 'https://evil.example/storage/v1/object/public/photos/x.jpg' } }); await api.admin.editMember('u9', 'remove_photo', 0); assert(!F.removed.length);
  F.h['rpc.admin_edit_member'] = () => ({ data: { removed: null } }); await api.admin.editMember('u9', 'clear_bio'); F.h['rpc.admin_edit_member'] = () => ({ data: null }); await api.admin.editMember('u9', 'clear_bio'); assert(!F.removed.length);
  F.h['rpc.admin_edit_member'] = () => ({ data: { removed: 'https://proj.supabase.co/storage/v1/object/public/photos/u9/b.jpg' } }); F.h['storage.remove'] = () => new Error('net'); await api.admin.editMember('u9', 'remove_photo', 0);`);
await t('deleteUser erases their uploads first', `F.h['rpc.admin_user_media'] = () => ({ data: [{ bucket: 'photos', path: 'u9/a.jpg' }, { bucket: 'verifications', path: 'u9/s.jpg' }] });
  await api.admin.deleteUser('u9'); assert(F.removed.length === 2 && rpcCalls().at(-1) === 'super_delete_user');`);
await t('deleteUser stops when storage cannot erase the files', `F.h['rpc.admin_user_media'] = () => ({ data: [{ bucket: 'photos', path: 'u9/a.jpg' }] }); F.h['storage.remove'] = () => ({ error: { message: 'x' } });
  await rejects(api.admin.deleteUser('u9'), /not deleted/); assert(!rpcCalls().includes('super_delete_user'));`);
await t('deleteUser with no uploads', `F.h['rpc.admin_user_media'] = () => ({ data: null }); await api.admin.deleteUser('u9'); assert(rpcCalls().join() === 'admin_user_media,super_delete_user');`);
await t('verifications: selfies get short-lived signed links; decision deletes the selfie', `
  F.h['rpc.admin_verifications'] = () => ({ data: [{ id: 'a', verificationSelfie: 'verifications/a/s.jpg' }, { id: 'b', verificationSelfie: null }] });
  const v = await api.admin.verifications(); assert(v[0].verificationSelfie === 'https://signed/verifications/a/s.jpg' && v[1].verificationSelfie === '');
  assert(F.log.find(x => x[0] === 'storage.sign')[1].s === 600);
  await api.admin.decideVerification('a', true); assert(F.removed[0].join() === 'verifications,a/s.jpg');
  F.removed.length = 0; await api.admin.decideVerification('a', false); assert(!F.removed.length, 'already deleted');
  await api.admin.decideVerification('b', false); assert(!F.removed.length);
  const d = F.log.filter(x => x[0] === 'rpc.admin_decide_verification'); assert(d[0][1].p_approve === true && d[1][1].p_approve === false);`);
await t('verifications: signing failure shows no image; storage error on delete is tolerated', `
  F.h['rpc.admin_verifications'] = () => ({ data: [{ id: 'c', verificationSelfie: 'verifications/c/s.jpg' }] }); F.h['storage.sign'] = () => ({ data: null, error: { message: 'x' } });
  const v = await api.admin.verifications(); assert(v[0].verificationSelfie === ''); F.h['storage.remove'] = () => new Error('net'); await api.admin.decideVerification('c', true);`);
await t('verifications: empty queue', `F.h['rpc.admin_verifications'] = () => ({ data: null }); assert((await api.admin.verifications()).length === 0);`);
await t('sendReset / resendConfirm email the member and log it', `
  await api.admin.sendReset('u', 'a@b.c'); await api.admin.resendConfirm('u', 'a@b.c');
  const n = F.log.filter(x => x[0] === 'rpc.admin_note').map(x => x[1].p_kind); assert(n.join() === 'send_reset,resend_confirm' && F.log.some(x => x[0] === 'auth.reset') && F.log.some(x => x[0] === 'auth.resend'));
  F.h['auth.reset'] = () => ({ error: { message: 'Email rate limit exceeded' } }); await rejects(api.admin.sendReset('u', 'a'), /wait a minute/); assert(F.log.filter(x => x[0] === 'rpc.admin_note').length === 2, 'not logged when it failed');`);

// Security
await t('password policy is enforced before anything is sent', `
  for (const [pw, re] of [['short1', /at least 10/], ['abcdefghijkl', /letters and numbers/], ['Password123', /too common/], ['1234567890', /letters and numbers/], ['salone20262026', /too common/], ['x'.repeat(73) + '1', /at most 72/]])
    await rejects(api.updatePassword(pw), re);
  await rejects(api.signUp({ email: 'kadi.sesay@x.io', password: 'kadi.sesay2026', username: 'ks' }), /email or username/);
  await rejects(api.signUp({ email: 'a@x.io', password: 'mariama_k99xyz', username: 'mariama_k' }), /email or username/);
  assert(!F.log.length, 'something was sent');`);
await t('changing the password signs out every other session', `await api.updatePassword('Kenema2026rain');
  const so = F.log.filter(x => x[0] === 'auth.signOut'); assert(so.length === 1 && so[0][1].scope === 'others', JSON.stringify(so));`);
await t('"log out of all devices" ends every session', `await api.signOutEverywhere(); assert(F.log.find(x => x[0] === 'auth.signOut')[1].scope === 'global');
  F.h['auth.signOut'] = () => ({ error: { message: 'Failed to fetch' } }); await rejects(api.signOutEverywhere(), /No internet/);`);
await t('replaced and removed photos are erased from storage (own folder only)', `
  const U = n => 'https://proj.supabase.co/storage/v1/object/public/photos/u1/' + n;
  F.h['rpc.get_me'] = () => ({ data: { id: 'u1', photos: [U('a.jpg'), U('b.jpg')], voice: U('v.webm') } }); await api.me(); assert(!F.removed.length, 'first load must not delete');
  F.h['rpc.save_profile'] = () => ({ data: { id: 'u1', photos: [U('b.jpg'), U('c.jpg'), 'https://proj.supabase.co/storage/v1/object/public/photos/u2/x.jpg'], voice: null } });
  await api.saveProfile({ photos: [] });
  assert(F.removed.length === 1 && F.removed[0][0] === 'photos' && F.removed[0].slice(1).sort().join() === 'u1/a.jpg,u1/v.webm', JSON.stringify(F.removed));
  F.removed.length = 0; F.h['rpc.save_profile'] = () => ({ data: { id: 'u1', photos: [U('c.jpg')], voice: null } }); F.h['storage.remove'] = () => new Error('net');
  await api.saveProfile({ photos: [] }); // a storage hiccup never breaks saving
  F.h['rpc.save_profile'] = () => ({ data: { id: 'u1', photos: [], voice: null } }); delete F.h['storage.remove']; F.removed.length = 0; await api.signOut(); await api.saveProfile({});
  assert(!F.removed.length, 'after sign-out the next account must not inherit the old list');`);
await t('upload refused by the storage quota gets a clear message', `F.h['storage.upload'] = () => ({ error: { message: 'new row violates row-level security policy' } }); await rejects(api.uploadPhoto('${JPEG}'), /upload limit/);
  await rejects(api.uploadVoice('data:audio/webm;base64,AAAA', 'm1'), /upload limit/);`);

// Inside the Android app, email links point at the public website instead of https://localhost.
await t('native app: email links go to the public website', `
  window.Capacitor = { isNativePlatform: () => true }; await api.resetPassword('a'); assert(F.log[0][1].o.redirectTo === 'https://site.example/', F.log[0][1].o.redirectTo);
  delete window.Capacitor;`);

const missing = await page.evaluate(() => Object.keys(window.api).length);
console.log(`(api surface: ${missing} top-level methods)`);
if (errors.length) { bad++; console.log('✗ page errors:', errors.join(' | ')); }
await browser.close();
console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
