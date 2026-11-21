// Demo backend: runs fully in the browser (localStorage) so the app works with zero setup.
// Same interface as supabase.js — flip config.js to go live.
import { seedProfiles, avatarSVG } from './seed.js';
import { DEFAULT_SETTINGS, BOT_REPLIES, REPORT_REASONS, qById, THIS_OR_THAT } from '../constants.js';
import { USERNAME_RE, isReservedUsername } from '../geo.js';
import { uid, sha256, todayKey, scamCheck, ageOf, passwordProblem } from '../util.js';
import { completeness, eligible, qMatch, PASS_RESURFACE_DAYS } from '../match.js';

const KEY = 'slc_db_v2', SESS = 'slc_session_v1';
const DEMO_STAFF = [
  { email: 'admin@slconnect.demo', password: 'Admin#2026', role: 'admin', name: 'Demo Admin' },
  { email: 'super@slconnect.demo', password: 'Super#2026', role: 'superadmin', name: 'Demo SuperAdmin' }
];

let db;
const listeners = new Map(); // matchId -> Set(cb)

function fresh() {
  const profiles = {}, users = {};
  for (const p of seedProfiles()) { profiles[p.id] = p; users[p.id] = { id: p.id, email: p.name.toLowerCase() + '.' + p.id + '@sample.slc', role: 'user', status: 'active', createdAt: p.createdAt }; }
  const d = { v: 2, users, profiles, swipes: [], matches: [], messages: [], reports: [], blocks: [], audit: [], settings: { ...DEFAULT_SETTINGS }, staffSeeded: false };
  // A few realistic items so the moderation consoles are not empty in demo
  const ids = Object.keys(profiles);
  d.reports.push(
    { id: uid(), by: ids[3], target: ids[8], reason: REPORT_REASONS[0], details: 'Asked me to send transport money on the second day.', status: 'open', at: new Date(Date.now() - 36e5).toISOString() },
    { id: uid(), by: ids[11], target: ids[20], reason: REPORT_REASONS[1], details: 'Photos look like a celebrity.', status: 'open', at: new Date(Date.now() - 9e6).toISOString() },
    { id: uid(), by: ids[6], target: ids[15], reason: REPORT_REASONS[2], details: 'Rude messages after I said no.', status: 'open', at: new Date(Date.now() - 2e7).toISOString() }
  );
  const fm = { id: uid(), matchId: 'seed-match', from: ids[8], body: 'Please send me $200 via Western Union for my visa fee', at: new Date(Date.now() - 5e6).toISOString(), flagged: ['money request', 'payment service', 'fee request'] };
  d.messages.push(fm);
  profiles[ids[5]].verificationStatus = 'pending'; profiles[ids[5]].verified = false; profiles[ids[5]].verificationSelfie = profiles[ids[5]].photos[0];
  profiles[ids[9]].verificationStatus = 'pending'; profiles[ids[9]].verified = false; profiles[ids[9]].verificationSelfie = profiles[ids[9]].photos[0];
  // Activity history for analytics
  for (let i = 0; i < 140; i++) {
    const a = ids[i % ids.length], b = ids[(i * 7 + 3) % ids.length];
    if (a !== b) d.matches.push({ id: uid(), a, b, at: new Date(Date.now() - Math.random() * 14 * 864e5).toISOString(), seed: true });
  }
  return d;
}

function load() {
  if (db) return db;
  try { db = JSON.parse(localStorage.getItem(KEY)) || null; } catch { db = null; }
  if (!db || db.v !== 2) { db = fresh(); save(); }
  return db;
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(db)); }
  catch (e) { throw new Error('Storage is full on this device. Remove some photos and try again.'); }
}
window.addEventListener('storage', e => { if (e.key === KEY) { db = null; load(); for (const set of listeners.values()) set.forEach(cb => cb({ type: 'sync' })); } });

async function seedStaff() {
  load();
  if (db.staffSeeded) return;
  for (const s of DEMO_STAFF) {
    const id = uid(), salt = uid();
    db.users[id] = { id, email: s.email, salt, pw: await sha256(salt + s.password), role: s.role, status: 'active', createdAt: new Date().toISOString() };
    db.profiles[id] = { id, name: s.name, staff: true, photos: [], createdAt: new Date().toISOString() };
  }
  db.staffSeeded = true; save();
}

// A suspension with an end date lifts itself once that date has passed.
function liftExpired(u) {
  if (u?.status === 'suspended' && u.suspendedUntil && new Date(u.suspendedUntil) <= Date.now()) {
    u.status = 'active'; u.statusReason = null; u.suspendedUntil = null; save();
  }
}
const untilText = u => u.suspendedUntil ? ' until ' + new Date(u.suspendedUntil).toUTCString().replace(/:\d\d GMT$/, ' UTC').slice(5) : '';
function session() { try { return JSON.parse(localStorage.getItem(SESS)); } catch { return null; } }
function requireUser() {
  load();
  const s = session();
  const u = s && db.users[s.uid];
  if (!u) throw new Error('Please log in again.');
  liftExpired(u);
  if (u.status === 'banned') throw new Error('This account has been banned.');
  if (u.status === 'suspended') throw new Error('This account is suspended' + untilText(u) + '. ' + (u.statusReason || ''));
  if (u.role === 'user' && db.settings?.maintenance) throw new Error('Sierra Leone Connect is down for maintenance. Please check back soon.');
  return u;
}
function requireStaff(level = 'admin') {
  const u = requireUser();
  const ok = level === 'superadmin' ? u.role === 'superadmin' : ['admin', 'superadmin'].includes(u.role);
  if (!ok) throw new Error('Not authorized.');
  return u;
}
const audit = (actor, action, target, meta = {}) => { db.audit.unshift({ id: uid(), at: new Date().toISOString(), actor, action, target, meta }); db.audit = db.audit.slice(0, 2000); };
const emailOf = id => db.users[id]?.email || id;
const blockedBetween = (a, b) => db.blocks.some(x => (x.by === a && x.target === b) || (x.by === b && x.target === a));
const active = id => db.users[id]?.status === 'active';
const publicProfile = (p, meId = session()?.uid) => {
  if (!p) return p;
  // eslint-disable-next-line no-unused-vars -- private fields are stripped on purpose
  const { verificationSelfie, likesNewUsers, bot, staff, answers, qotdDay, lastName, notice, noticeAt, termsVersion, termsAcceptedAt, sensitiveConsentAt, verificationRequestedAt, verificationStatus, paused, onboarded, ...rest } = p;
  const me = meId && db.profiles[meId];
  // Members only ever see each other's username — first and last name stay private.
  // Same privacy as the server (_pub): an age instead of the birthday, a ~5 km grid instead of the location,
  // and activity to the nearest 5 minutes. Staff consoles see the real date of birth.
  const staffView = me && ['admin', 'superadmin'].includes(db.users[meId]?.role);
  const coarse = x => x == null ? x : Math.round(x * 20) / 20;
  const ageDate = d => { const a = ageOf(d); if (a == null) return d; const t = new Date(); t.setFullYear(t.getFullYear() - a); t.setDate(t.getDate() - 2); return t.toISOString().slice(0, 10); };
  const last = p.lastActive ? new Date(Math.floor(new Date(p.lastActive).getTime() / 3e5) * 3e5).toISOString() : p.lastActive;
  return { ...rest, name: p.username || p.name, dob: staffView ? p.dob : ageDate(p.dob), lat: coarse(p.lat), lng: coarse(p.lng), lastActive: last,
    q: me?.answers && answers ? qMatch(me.answers, answers) : null };
};
const DAY = 864e5, EXPIRY = 7 * DAY;
const passExpired = s => s.kind === 'pass' && Date.now() - new Date(s.at) > PASS_RESURFACE_DAYS * DAY;
const supersAllowed = p => db.settings.dailySuperLikes + (p?.qotdDay === todayKey() ? 1 : 0);
const msgText = m => m.kind === 'voice' ? '🎤 Voice note' : m.kind === 'game' ? `🎲 This or That: ${m.meta.a} or ${m.meta.b}?` : m.kind === 'game_ans' ? '🎲 Picked an answer' : m.body;
const BOT_COMMENTS = ['Your answer made me laugh 😂 we need to talk', 'Okay this is a green flag 🙌', 'Cassava leaf is the correct answer, no debate 😄', 'You seem genuinely kind — kushɛ!'];
function emit(matchId, ev) { listeners.get(matchId)?.forEach(cb => cb(ev)); listeners.get('*')?.forEach(cb => cb(ev)); }
const todays = (uid_, kind) => db.swipes.filter(s => s.from === uid_ && s.at.startsWith(todayKey()) && (!kind || s.kind === kind)).length;
const likesMe = (meId, p) => p.bot ? p.likesNewUsers : db.swipes.some(s => s.from === p.id && s.to === meId && s.kind !== 'pass');

function maybeBotMatchReply(matchId, botId, first = false, game = null) {
  const delay = first ? 2500 : 1600 + Math.random() * 2000;
  setTimeout(() => { load(); const m = db.matches.find(x => x.id === matchId); if (m && !m.unmatched) { m['read_' + botId] = new Date().toISOString(); save(); emit(matchId, { type: 'read', at: m['read_' + botId] }); } }, 700);
  setTimeout(() => emit(matchId, { type: 'typing', from: botId }), Math.max(800, delay - 1400));
  setTimeout(() => {
    load();
    const m = db.matches.find(x => x.id === matchId);
    if (!m || m.unmatched || !session()?.uid) return;
    let msg;
    if (game) {
      msg = { id: uid(), matchId, from: botId, kind: 'game_ans', meta: { ref: game.id, pick: Math.random() < .5 ? 0 : 1 }, at: new Date().toISOString(), flagged: [] };
      msg.body = msgText(msg);
    } else {
      const body = first ? `Kushɛ! Nice to match with you 😊` : BOT_REPLIES[Math.floor(Math.random() * BOT_REPLIES.length)];
      msg = { id: uid(), matchId, from: botId, kind: 'text', body, at: new Date().toISOString(), flagged: [] };
    }
    db.messages.push(msg); db.profiles[botId].lastActive = msg.at; m['read_' + botId] = msg.at; save();
    emit(matchId, { type: 'message', msg });
  }, delay);
}

export const demo = {
  mode: 'demo',
  demoStaff: DEMO_STAFF,

  async init() { load(); await seedStaff(); },

  // ---------- Auth ----------
  async usernameAvailable(u) {
    load(); u = String(u || '').trim().toLowerCase();
    return USERNAME_RE.test(u) && !isReservedUsername(u) && !Object.values(db.profiles).some(p => (p.username || '').toLowerCase() === u);
  },
  async signUp({ email, password, dob, gender, firstName, lastName, username, country, city, lat, lng, termsVersion, sensitiveConsent }) {
    load();
    email = String(email).trim().toLowerCase();
    username = String(username || '').trim().toLowerCase();
    if (!/^(?![._])(?!.*[._]$)(?!.*[._]{2})[a-z0-9._]{3,20}$/.test(username)) throw new Error('Choose a valid username.');
    if (!(await demo.usernameAvailable(username))) throw new Error(`@${username} is taken — try another.`);
    if (db.settings.signupsOpen === false) throw new Error('New sign-ups are paused right now. Please try again later.');
    if (!dob || ageOf(dob) < db.settings.minAge) throw new Error(`You must be ${db.settings.minAge}+ to use Sierra Leone Connect.`);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email.');
    { const bad = passwordProblem(password, { email, username }); if (bad) throw new Error(bad); }
    if (Object.values(db.users).some(u => u.email === email)) throw new Error('An account with this email already exists.');
    if ((db.bannedEmails || []).includes(await sha256(email))) throw new Error('This email address can\'t be used to create an account.');
    const id = uid(), salt = uid();
    db.users[id] = { id, email, salt, pw: await sha256(salt + password), role: 'user', status: 'active', createdAt: new Date().toISOString() };
    if (!['woman', 'man'].includes(gender)) throw new Error('Choose your gender.');
    db.profiles[id] = { id, gender, name: String(firstName || '').trim().slice(0, 30), lastName: String(lastName || '').trim().slice(0, 40), username, dob,
      country: country || '', city: city || '', lat: lat ?? null, lng: lng ?? null,
      photos: [], interests: [], languages: [], prompts: [], createdAt: new Date().toISOString(), lastActive: new Date().toISOString(), verificationStatus: 'none',
      termsVersion: termsVersion || null, termsAcceptedAt: termsVersion ? new Date().toISOString() : null, sensitiveConsentAt: sensitiveConsent ? new Date().toISOString() : null };
    audit(id, 'signup', id); save();
    localStorage.setItem(SESS, JSON.stringify({ uid: id, at: Date.now() }));
    return { id, email, role: 'user' };
  },
  async signIn({ email, password }) {
    load(); await seedStaff();
    email = String(email).trim().toLowerCase();
    const u = Object.values(db.users).find(x => x.email === email && x.pw);
    if (!u || (await sha256(u.salt + password)) !== u.pw) throw new Error('Email or password is incorrect.');
    // Like the live backend, banned members can still sign in to delete their account (right to erasure);
    // the app itself shows them the ban message and signs them out.
    localStorage.setItem(SESS, JSON.stringify({ uid: u.id, at: Date.now() }));
    return { id: u.id, email: u.email, role: u.role };
  },
  async signOut() { localStorage.removeItem(SESS); },
  async signOutEverywhere() { localStorage.removeItem(SESS); }, // demo has one session per browser
  async resetPassword(email) { return { ok: true, note: 'Demo mode: password reset emails are sent once Supabase is connected.' }; },
  async resendConfirmation(email) { return { ok: true, note: 'Demo mode: confirmation emails are sent once Supabase is connected.' }; },
  async updatePassword(password) {
    const u = requireUser();
    { const bad = passwordProblem(password); if (bad) throw new Error(bad); }
    if (u.pw) { u.salt = uid(); u.pw = await sha256(u.salt + password); save(); }
    return { ok: true };
  },
  onRecovery() { /* recovery links only exist with Supabase */ },
  async logError(page, message, stack = '') {
    try {
      load(); db.errors ||= [];
      const msg = String(message || '').trim().slice(0, 300); if (!msg) return;
      const sig = page + '|' + msg.replace(/\d+/g, '#');
      const e = db.errors.find(x => x.sig === sig);
      if (e) { e.count++; e.lastAt = new Date().toISOString(); }
      else if (db.errors.length < 500) db.errors.push({ sig, page, message: msg, stack: String(stack || '').slice(0, 2000), ua: navigator.userAgent.slice(0, 200), version: '', count: 1, firstAt: new Date().toISOString(), lastAt: new Date().toISOString() });
      save();
    } catch { /* never let error reporting throw */ }
  },
  async session() {
    load();
    const s = session(); const u = s && db.users[s.uid];
    if (!u) return null;
    liftExpired(u);
    return { id: u.id, email: u.email, role: u.role, status: u.status, statusReason: u.statusReason, suspendedUntil: u.suspendedUntil || null, aal: 'aal2' };
  },

  // ---------- Profile ----------
  async me() { const u = requireUser(); const p = db.profiles[u.id]; p.lastActive = new Date().toISOString(); save(); return { ...p, notice: p.notice || null, noticeAt: p.noticeAt || null, answers: { ...(p.answers || {}) }, answersCount: Object.keys(p.answers || {}).length }; },
  async ackNotice() { const u = requireUser(); const p = db.profiles[u.id]; p.notice = null; p.noticeAt = null; save(); },
  async saveProfile(patch) {
    const u = requireUser();
    const allowed = ['name', 'dob', 'gender', 'intent', 'city', 'country', 'lat', 'lng', 'homeDistrict', 'heritage', 'faith', 'languages', 'interests', 'prompts', 'photos', 'bio', 'job', 'education', 'heightCm', 'prefs', 'paused', 'onboarded', 'voice'];
    const p = db.profiles[u.id];
    // Same rules as the server (save_profile): date of birth is set once, fields must be valid.
    if ('dob' in patch && p.dob && patch.dob !== p.dob) throw new Error('Your date of birth can\'t be changed. Contact support if it\'s wrong.');
    if ('gender' in patch && patch.gender != null && !['woman', 'man'].includes(patch.gender)) throw new Error('Choose a gender.');
    if ('heightCm' in patch && patch.heightCm != null && patch.heightCm !== '' && !(+patch.heightCm >= 120 && +patch.heightCm <= 230)) throw new Error('Height must be between 120 and 230 cm.');
    if (patch.prefs && patch.prefs.maxKm != null) patch = { ...patch, prefs: { ...patch.prefs, maxKm: Math.max(5, +patch.prefs.maxKm || 100) } };
    for (const k of allowed) if (k in patch) p[k] = patch[k];
    if (p.dob && ageOf(p.dob) < db.settings.minAge) throw new Error(`You must be ${db.settings.minAge}+ to use Sierra Leone Connect.`);
    if (p.photos?.length > 6) p.photos = p.photos.slice(0, 6);
    if (p.voice && !/^(data:audio\/|https:\/\/)/.test(p.voice)) p.voice = null;
    p.completeness = completeness(p);
    save(); return demo.me();
  },
  async uploadPhoto(dataUrl) { return dataUrl; },
  async uploadVoice(dataUrl) { if (!/^data:audio\//.test(dataUrl)) throw new Error('Invalid recording.'); if (dataUrl.length > 900000) throw new Error('Recording is too long.'); return dataUrl; },
  async saveAnswer(qid, ans, qotd = false) {
    const u = requireUser(); const p = db.profiles[u.id]; const q = qById(qid);
    if (!q) throw new Error('Unknown question.');
    const m = Number(ans.m), i = Number(ans.i);
    if (!(m >= 0 && m < q.opts.length) || !(i >= 0 && i <= 4)) throw new Error('Invalid answer.');
    const a = [...new Set((ans.a || []).map(Number).filter(k => k >= 0 && k < q.opts.length))];
    if (!a.length) throw new Error('Pick at least one answer you would accept.');
    p.answers = { ...(p.answers || {}), [qid]: { m, a, i } };
    if (qotd) p.qotdDay = todayKey();
    p.completeness = completeness(p); save();
    return { answersCount: Object.keys(p.answers).length };
  },
  async removeAnswer(qid) { const u = requireUser(); const p = db.profiles[u.id]; if (p.answers) delete p.answers[qid]; p.completeness = completeness(p); save(); },
  async requestVerification(selfieDataUrl) {
    const u = requireUser(); const p = db.profiles[u.id];
    p.verificationSelfie = selfieDataUrl; p.verificationStatus = 'pending'; p.verificationRequestedAt = new Date().toISOString(); save();
    return { status: 'pending' };
  },
  async acceptTerms(version, sensitive = true) {
    const u = requireUser();
    if (!version) throw new Error('Missing terms version.');
    if (!sensitive) throw new Error('Sierra Leone Connect needs this consent to show you matches.');
    const p = db.profiles[u.id], now = new Date().toISOString();
    p.termsVersion = String(version).slice(0, 20); p.termsAcceptedAt = now; p.sensitiveConsentAt ||= now;
    audit(u.id, 'accept_terms', u.id, { version: p.termsVersion }); save();
    return { termsVersion: p.termsVersion };
  },
  async exportData() {
    const u = requireUser(); const p = db.profiles[u.id];
    const name = id => db.profiles[id]?.username || db.profiles[id]?.name || 'deleted member';
    const myMatches = db.matches.filter(m => m.a === u.id || m.b === u.id);
    const other = m => m.a === u.id ? m.b : m.a;
    return {
      exportedAt: new Date().toISOString(), service: 'Sierra Leone Connect',
      account: { id: u.id, email: u.email, createdAt: u.createdAt, status: u.status, termsVersion: p.termsVersion || null, termsAcceptedAt: p.termsAcceptedAt || null, sensitiveConsentAt: p.sensitiveConsentAt || null },
      profile: { firstName: p.name, lastName: p.lastName || null, username: p.username, dateOfBirth: p.dob, gender: p.gender, relationshipGoal: p.intent, city: p.city, country: p.country,
        approxLatitude: p.lat ?? null, approxLongitude: p.lng ?? null, homeDistrict: p.homeDistrict, heritage: p.heritage, faith: p.faith, languages: p.languages, interests: p.interests,
        prompts: p.prompts, bio: p.bio, job: p.job, education: p.education, heightCm: p.heightCm, photos: p.photos, voiceIntro: p.voice || null, discoveryPreferences: p.prefs,
        paused: !!p.paused, verified: !!p.verified, verificationStatus: p.verificationStatus, lastActive: p.lastActive, streak: p.streak },
      compatibilityAnswers: Object.entries(p.answers || {}).map(([q, a]) => ({ question: q, myAnswer: a.m, acceptable: a.a, importance: a.i })),
      likesAndPassesISent: db.swipes.filter(x => x.from === u.id).map(x => ({ to: name(x.to), kind: x.kind, comment: x.comment || undefined, at: x.at })),
      likesReceivedCount: db.swipes.filter(x => x.to === u.id && x.kind !== 'pass').length,
      matches: myMatches.map(m => ({ with: name(other(m)), matchedAt: m.at, unmatched: !!m.unmatched })),
      messagesISent: db.messages.filter(x => x.from === u.id).map(x => { const m = myMatches.find(y => y.id === x.matchId); return { to: m ? name(other(m)) : 'deleted member', kind: x.kind || 'text', text: x.body, at: x.at }; }),
      reportsIMade: db.reports.filter(r => r.by === u.id).map(r => ({ about: name(r.target), reason: r.reason, details: r.details, status: r.status, at: r.at })),
      peopleIBlocked: db.blocks.filter(b => b.by === u.id).map(b => ({ who: name(b.target), at: b.at })),
      moderationOnMyAccount: db.audit.filter(a => a.target === u.id && ['warn', 'suspend', 'ban', 'reinstate', 'edit_member', 'verify_approve', 'verify_reject', 'resolve_report', 'accept_terms'].includes(a.action))
        .map(a => { const { note, email, username, emailHash, ...details } = a.meta || {}; return { action: a.action, at: a.at, details }; }),
      warningWaitingForYou: p.notice || null
    };
  },
  async deleteAccount() {
    load(); const s = session(); const u = s && db.users[s.uid];   // banned / suspended members may still delete
    if (!u) throw new Error('Please log in again.');
    if (u.role === 'superadmin' && !Object.values(db.users).some(x => x.id !== u.id && x.role === 'superadmin' && x.status === 'active'))
      throw new Error('You are the only SuperAdmin. Make another member SuperAdmin before deleting this account.');
    db.swipes = db.swipes.filter(s => s.from !== u.id && s.to !== u.id);
    const mids = new Set(db.matches.filter(m => m.a === u.id || m.b === u.id).map(m => m.id));
    db.matches = db.matches.filter(m => !mids.has(m.id));
    db.messages = db.messages.filter(m => !mids.has(m.matchId));
    if (u.status === 'banned') (db.bannedEmails ||= []).push(await sha256(u.email));
    delete db.profiles[u.id]; delete db.users[u.id];
    audit(null, 'account_deleted', u.id); save();
    localStorage.removeItem(SESS);
  },

  // ---------- Discovery ----------
  async settings() { load(); return { ...db.settings }; },
  async quota() {
    const u = requireUser();
    return { likesLeft: Math.max(0, db.settings.dailyLikes - todays(u.id, 'like')), supersLeft: Math.max(0, supersAllowed(db.profiles[u.id]) - todays(u.id, 'super')), qotdDone: db.profiles[u.id].qotdDay === todayKey() };
  },
  async deck(mode) {
    const u = requireUser(); const me = db.profiles[u.id];
    const swiped = new Set(db.swipes.filter(s => s.from === u.id && !passExpired(s)).map(s => s.to)); // passes come back after 30 days
    const out = [], likedMe = [];
    for (const p of Object.values(db.profiles)) {
      if (p.staff || p.paused || !p.onboarded && !p.bot) continue;
      if (swiped.has(p.id) || !active(p.id) || blockedBetween(u.id, p.id)) continue;
      if (!eligible(me, p, mode)) continue;
      out.push(publicProfile(p));
      if (likesMe(u.id, p)) likedMe.push(p.id);
    }
    return { candidates: out, likedMe };
  },
  async swipe(targetId, kind, opts = {}) {
    const u = requireUser();
    const comment = String(opts.comment || '').trim().slice(0, 200);
    if (comment && scamCheck(comment).some(x => ['phone number', 'external link', 'off-platform contact', 'payment service', 'money request'].includes(x))) throw new Error('Keep contact details and money talk out of likes — say something about their profile instead 😊');
    if (!['like', 'pass', 'super'].includes(kind)) throw new Error('Bad swipe.');
    const t = db.profiles[targetId];
    if (!t || !active(targetId)) throw new Error('This profile is no longer available.');
    // Same hard filters as the deck (gender/age both ways, dealbreakers, faith/goal toggles) — a like can't bypass them.
    if (kind !== 'pass' && !eligible(db.profiles[u.id], t, 'worldwide')) throw new Error('This profile is no longer available.');
    if (kind === 'like' && todays(u.id, 'like') >= db.settings.dailyLikes) throw Object.assign(new Error('You\'ve used today\'s likes. They refresh at midnight ✨'), { code: 'quota' });
    if (kind === 'super' && todays(u.id, 'super') >= supersAllowed(db.profiles[u.id])) throw Object.assign(new Error('No Oya! likes left today.'), { code: 'quota' });
    db.swipes = db.swipes.filter(s => !(s.from === u.id && s.to === targetId));
    db.swipes.push({ from: u.id, to: targetId, kind, at: new Date().toISOString(), comment: kind === 'pass' ? '' : comment, ref: kind === 'pass' ? '' : String(opts.ref || '').slice(0, 160) });
    let match = null;
    if (kind !== 'pass' && likesMe(u.id, t) && !blockedBetween(u.id, targetId)) {
      match = db.matches.find(m => !m.unmatched && ((m.a === u.id && m.b === targetId) || (m.b === u.id && m.a === targetId)));
      if (!match) {
        match = { id: uid(), a: u.id, b: targetId, at: new Date().toISOString(), expiresAt: new Date(Date.now() + EXPIRY).toISOString() };
        db.matches.push(match);
        // Hinge-style: comments sent with likes open the conversation
        const theirs = db.swipes.find(s => s.from === targetId && s.to === u.id);
        const bc = t.bot && t.likesNewUsers && Number(t.id.split('-')[1]) % 3 === 0 ? BOT_COMMENTS[Number(t.id.split('-')[1]) % BOT_COMMENTS.length] : '';
        const firsts = [[targetId, theirs?.comment || bc, theirs?.ref || (bc ? 'your profile' : '')], [u.id, comment, opts.ref]].filter(x => x[1]);
        firsts.forEach(([from, body, ref], k) => db.messages.push({ id: uid(), matchId: match.id, from, kind: 'text', body, ctx: ref ? `Liked ${ref}` : '', at: new Date(Date.now() + k).toISOString(), flagged: db.settings.scamShield ? scamCheck(body) : [] }));
        if (firsts.length) match.expiresAt = null;
      }
      if (t.bot && Number(t.id.split('-')[1]) % 2 === 0 && !db.messages.some(x => x.matchId === match.id)) maybeBotMatchReply(match.id, targetId, true);
    }
    save();
    return { match: match ? { id: match.id, other: publicProfile(t) } : null };
  },
  async undo() {
    const u = requireUser();
    if (!db.settings.undoEnabled) throw new Error('Undo is turned off.');
    const mine = db.swipes.filter(s => s.from === u.id);
    const last = mine[mine.length - 1];
    if (!last) throw new Error('Nothing to undo.');
    if (db.matches.some(m => !m.unmatched && ((m.a === u.id && m.b === last.to) || (m.b === u.id && m.a === last.to)))) throw new Error('You already matched — say hi instead 😊');
    db.swipes = db.swipes.filter(s => s !== last); save();
    return publicProfile(db.profiles[last.to]);
  },
  async likesYou() {
    const u = requireUser(); const me = db.profiles[u.id];
    const swiped = new Set(db.swipes.filter(s => s.from === u.id && !passExpired(s)).map(s => s.to)); // passes come back after 30 days
    return Object.values(db.profiles)
      .filter(p => !p.staff && !swiped.has(p.id) && active(p.id) && !blockedBetween(u.id, p.id) && likesMe(u.id, p) && eligible(me, p, 'worldwide'))
      .map(p => {
        const sw = db.swipes.find(s => s.from === p.id && s.to === u.id);
        const n = p.bot ? Number(p.id.split('-')[1]) : -1;
        const comment = sw?.comment || (p.bot && n % 3 === 0 ? BOT_COMMENTS[n % BOT_COMMENTS.length] : '');
        return { ...publicProfile(p), superLiked: sw?.kind === 'super', comment, ref: sw?.ref || (comment && p.bot ? 'your profile' : '') };
      });
  },

  // ---------- Matches & chat ----------
  async matches() {
    const u = requireUser();
    return db.matches.filter(m => !m.unmatched && !m.seed && (m.a === u.id || m.b === u.id)).map(m => {
      const otherId = m.a === u.id ? m.b : m.a;
      const msgs = db.messages.filter(x => x.matchId === m.id);
      const last = msgs[msgs.length - 1];
      const readAt = m['read_' + u.id] || 0;
      const expiresAt = msgs.length ? null : (m.expiresAt || new Date(new Date(m.at).getTime() + EXPIRY).toISOString());
      return { id: m.id, at: m.at, other: publicProfile(db.profiles[otherId]), last: last && { ...last, body: msgText(last) }, unread: msgs.filter(x => x.from !== u.id && x.at > readAt).length, expiresAt, extended: !!m.extended };
    }).filter(m => m.other && !blockedBetween(u.id, m.other.id) && !(m.expiresAt && new Date(m.expiresAt) < Date.now())).sort((a, b) => (b.last?.at || b.at).localeCompare(a.last?.at || a.at));
  },
  async messages(matchId) {
    const u = requireUser();
    const m = db.matches.find(x => x.id === matchId && (x.a === u.id || x.b === u.id) && !x.unmatched);
    if (!m) throw new Error('Conversation not found.');
    const other = m.a === u.id ? m.b : m.a;
    if (db.blocks.some(b => (b.by === u.id && b.target === other) || (b.by === other && b.target === u.id))) throw new Error('Conversation not found.');
    m['read_' + u.id] = new Date().toISOString(); save();
    return { items: db.messages.filter(x => x.matchId === matchId).map(x => ({ kind: 'text', ...x })), otherReadAt: m['read_' + other] || null };
  },
  async extendMatch(matchId) {
    const u = requireUser();
    const m = db.matches.find(x => x.id === matchId && !x.unmatched && (x.a === u.id || x.b === u.id));
    if (!m) throw new Error('Match not found.');
    if (m.extended) throw new Error('You can only extend a match once.');
    const cur = new Date(m.expiresAt || new Date(m.at).getTime() + EXPIRY).getTime();
    m.expiresAt = new Date(Math.max(cur, Date.now()) + 3 * DAY).toISOString(); m.extended = true; save();
    return { expiresAt: m.expiresAt };
  },
  async typing() {},
  async send(matchId, body, opts = {}) {
    const u = requireUser();
    const kind = opts.kind || 'text';
    if (!['text', 'voice', 'game', 'game_ans'].includes(kind)) throw new Error('Bad message type.');
    let meta = null, media = null;
    if (kind === 'voice') { media = opts.media; if (!/^data:audio\//.test(media || '')) throw new Error('Invalid voice note.'); }
    if (kind === 'game') { const pair = THIS_OR_THAT.find(p => p[0] === opts.meta?.a && p[1] === opts.meta?.b); if (!pair) throw new Error('Bad game.'); meta = { a: pair[0], b: pair[1] }; }
    if (kind === 'game_ans') {
      const g = db.messages.find(x => x.id === opts.meta?.ref && x.matchId === matchId && x.kind === 'game');
      if (!g || ![0, 1].includes(opts.meta?.pick)) throw new Error('Bad answer.');
      if (db.messages.some(x => x.kind === 'game_ans' && x.from === u.id && x.meta?.ref === g.id)) throw new Error('You already answered.');
      meta = { ref: g.id, pick: opts.meta.pick };
    }
    body = kind === 'text' ? String(body || '').trim().slice(0, 1000) : msgText({ kind, meta, body });
    if (!body) throw new Error('Message is empty.');
    const m = db.matches.find(x => x.id === matchId && !x.unmatched && (x.a === u.id || x.b === u.id));
    if (!m) throw new Error('You can only message your matches.');
    const other = m.a === u.id ? m.b : m.a;
    if (blockedBetween(u.id, other)) throw new Error('You can\'t message this person.');
    const flagged = db.settings.scamShield && kind === 'text' ? scamCheck(body) : [];
    const msg = { id: uid(), matchId, from: u.id, kind, body, media, meta, at: new Date().toISOString(), flagged };
    db.messages.push(msg); m.expiresAt = null; db.profiles[u.id].lastActive = msg.at; save();
    if (db.profiles[other]?.bot && kind !== 'game_ans') maybeBotMatchReply(matchId, other, false, kind === 'game' ? msg : null);
    return msg;
  },
  subscribe(matchId, cb) {
    if (!listeners.has(matchId)) listeners.set(matchId, new Set());
    listeners.get(matchId).add(cb);
    return () => listeners.get(matchId)?.delete(cb);
  },
  async unmatch(matchId) {
    const u = requireUser();
    const m = db.matches.find(x => x.id === matchId && (x.a === u.id || x.b === u.id));
    if (!m) return;
    m.unmatched = true;
    // My like becomes a pass, so the other person can't bring the match back by liking again.
    const other = m.a === u.id ? m.b : m.a;
    db.swipes = db.swipes.filter(s => !(s.from === u.id && s.to === other));
    db.swipes.push({ from: u.id, to: other, kind: 'pass', at: new Date().toISOString() });
    save();
  },
  async report(targetId, reason, details = '', messageId = null) {
    const u = requireUser();
    reason = String(reason || '').trim().slice(0, 80); details = String(details || '').slice(0, 1000);
    if (targetId === u.id) throw new Error('You cannot report yourself.');
    if (!reason) throw new Error('Choose a reason for the report.');
    if (!db.profiles[targetId]) throw new Error('This profile is no longer available.');
    // A repeat report about the same member while the first is still open updates it.
    const open = db.reports.find(r => r.by === u.id && r.target === targetId && r.status === 'open');
    if (open) Object.assign(open, { reason, details: details || open.details, messageId: messageId || open.messageId });
    else db.reports.unshift({ id: uid(), by: u.id, target: targetId, reason, details, messageId, status: 'open', at: new Date().toISOString() });
    save();
  },
  async block(targetId) {
    const u = requireUser();
    if (targetId === u.id) return;
    if (!db.profiles[targetId]) throw new Error('This profile is no longer available.');
    if (!db.blocks.some(b => b.by === u.id && b.target === targetId)) db.blocks.push({ by: u.id, target: targetId, at: new Date().toISOString() });
    db.swipes.filter(s => s.from === u.id && s.to === targetId).forEach(s => Object.assign(s, { kind: 'pass', comment: '', ref: '', at: new Date().toISOString() }));
    db.matches.filter(m => (m.a === u.id && m.b === targetId) || (m.b === u.id && m.a === targetId)).forEach(m => m.unmatched = true);
    save();
  },
  async touchStreak() {
    const u = requireUser(); const p = db.profiles[u.id];
    const t = todayKey(), y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    if (p.streakDay !== t) { p.streak = p.streakDay === y ? (p.streak || 0) + 1 : 1; p.streakDay = t; save(); }
    return p.streak;
  },

  // ---------- Admin ----------
  admin: {
    async stats() {
      requireStaff(); load();
      const users = Object.values(db.users).filter(u => u.role === 'user');
      const day = 864e5, now = Date.now();
      return {
        users: users.length,
        active24h: Object.values(db.profiles).filter(p => !p.staff && p.lastActive && now - new Date(p.lastActive) < day).length,
        newToday: users.filter(u => now - new Date(u.createdAt) < day).length,
        new7d: users.filter(u => now - new Date(u.createdAt) < 7 * day).length,
        matches: db.matches.filter(m => !m.unmatched).length,
        messages: db.messages.length,
        openReports: db.reports.filter(r => r.status === 'open').length,
        pendingVerifications: Object.values(db.profiles).filter(p => p.verificationStatus === 'pending').length,
        flagged: db.messages.filter(m => m.flagged?.length && !m.cleared).length,
        suspended: Object.values(db.users).filter(u => u.status === 'suspended').length,
        banned: Object.values(db.users).filter(u => u.status === 'banned').length
      };
    },
    async users(q = '') { return demo.admin.members(q, 'all'); },
    async members(q = '', filter = 'all') {
      requireStaff(); q = String(q).trim().toLowerCase();
      const F = { all: () => true, active: u => u.status === 'active', suspended: u => u.status === 'suspended', banned: u => u.status === 'banned', staff: u => u.role !== 'user',
        pending: u => db.profiles[u.id]?.verificationStatus === 'pending', verified: u => !!db.profiles[u.id]?.verified, unverified: u => u.role === 'user' && !db.profiles[u.id]?.verified,
        reported: u => db.reports.some(r => r.target === u.id && r.status === 'open'),
        unconfirmed: () => false, onboarding: u => u.role === 'user' && !db.profiles[u.id]?.onboarded && !db.profiles[u.id]?.bot };
      if (!F[filter]) throw new Error('Bad filter');
      return Object.values(db.users).map(u => { const p = db.profiles[u.id]; return { id: u.id, email: u.email, role: u.role, status: u.status, statusReason: u.statusReason, suspendedUntil: u.suspendedUntil || null, createdAt: u.createdAt, lastActive: p?.lastActive, emailConfirmed: true, openReports: db.reports.filter(r => r.target === u.id && r.status === 'open').length, profile: p && { ...publicProfile(p), firstName: p.name, lastName: p.lastName || null, verificationStatus: p.verificationStatus || 'none', onboarded: !!p.onboarded || !!p.bot } }; })
        .filter(u => F[filter](u) && (!q || u.email.includes(q) || [u.profile?.firstName, u.profile?.lastName, u.profile?.username, u.profile?.city, u.profile?.country].some(v => (v || '').toLowerCase().includes(q))))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 500);
    },
    async member(id) {
      requireStaff(); const u = db.users[id], p = db.profiles[id]; if (!u || !p) throw new Error('User not found');
      const reps = db.reports.filter(r => r.target === id);
      return { ...publicProfile(p), firstName: p.name, lastName: p.lastName || null, email: u.email, role: u.role, status: u.status, statusReason: u.statusReason || null, suspendedUntil: u.suspendedUntil || null,
        verificationStatus: p.verificationStatus || 'none', onboarded: !!p.onboarded || !!p.bot, paused: !!p.paused, notice: p.notice || null, noticeAt: p.noticeAt || null,
        emailConfirmed: true, lastSignIn: p.lastActive || null,
        counts: { matches: db.matches.filter(m => !m.unmatched && (m.a === id || m.b === id)).length, messages: db.messages.filter(m => m.from === id).length,
          likesSent: db.swipes.filter(s => s.from === id && s.kind !== 'pass').length, likesReceived: db.swipes.filter(s => s.to === id && s.kind !== 'pass').length,
          reportsAgainst: reps.length, reportsMade: db.reports.filter(r => r.by === id).length, blockedBy: db.blocks.filter(b => b.target === id).length,
          flagged: db.messages.filter(m => m.from === id && m.flagged?.length).length },
        reports: reps.slice(0, 20).map(r => ({ id: r.id, reason: r.reason, details: r.details, status: r.status, resolution: r.resolution || null, at: r.at, reporter: db.profiles[r.by]?.username || db.profiles[r.by]?.name || null })),
        history: db.audit.filter(a => a.target === id).slice(0, 40).map(a => ({ at: a.at, action: a.action, actor: emailOf(a.actor), meta: a.meta })) };
    },
    async setStatus(id, status, reason = '', days = null) {
      const me = requireStaff();
      if (!['active', 'suspended', 'banned'].includes(status)) throw new Error('Bad status');
      if (id === me.id) throw new Error('You cannot change your own status.');
      const t = db.users[id]; if (!t) throw new Error('User not found');
      if (t.role !== 'user' && me.role !== 'superadmin') throw new Error('Only a SuperAdmin can act on staff accounts.');
      if (days != null && (days < 1 || days > 365)) throw new Error('Suspensions last 1–365 days.');
      t.status = status; t.statusReason = status === 'active' ? null : String(reason || '').trim().slice(0, 200) || null;
      t.suspendedUntil = status === 'suspended' && days ? new Date(Date.now() + days * DAY).toISOString() : null;
      const m = { reason: String(reason || '').trim() || undefined, days: days ?? undefined };
      audit(me.id, status === 'active' ? 'reinstate' : status === 'banned' ? 'ban' : 'suspend', id, JSON.parse(JSON.stringify(m))); save();
    },
    async warn(id, message) {
      const me = requireStaff(); const msg = String(message || '').trim().slice(0, 500);
      if (!msg) throw new Error('Write the warning message.');
      if (id === me.id) throw new Error('You cannot warn yourself.');
      const t = db.users[id]; if (!t) throw new Error('User not found');
      if (t.role !== 'user' && me.role !== 'superadmin') throw new Error('Only a SuperAdmin can act on staff accounts.');
      db.profiles[id].notice = msg; db.profiles[id].noticeAt = new Date().toISOString();
      audit(me.id, 'warn', id, { message: msg }); save();
    },
    async editMember(id, action, index = null) {
      const me = requireStaff(); const t = db.users[id], p = db.profiles[id]; if (!t || !p) throw new Error('User not found');
      if (t.role !== 'user' && me.role !== 'superadmin') throw new Error('Only a SuperAdmin can act on staff accounts.');
      let removed = null;
      if (action === 'remove_photo') { if (index == null || index < 0 || index >= (p.photos || []).length) throw new Error('Photo not found'); removed = p.photos[index]; p.photos = p.photos.filter((_, i) => i !== index); }
      else if (action === 'clear_bio') p.bio = '';
      else if (action === 'clear_prompts') p.prompts = [];
      else if (action === 'clear_voice') { removed = p.voice || null; p.voice = null; }
      else if (action === 'revoke_verification') { p.verified = false; p.verificationStatus = 'none'; p.verificationSelfie = null; }
      else throw new Error('Bad action');
      p.completeness = completeness(p);
      audit(me.id, 'edit_member', id, index == null ? { action } : { action, index }); save();
      return { removed };
    },
    async reports(status = 'open') {
      requireStaff();
      return db.reports.filter(r => status === 'all' || r.status === status).map(r => ({ ...r, message: r.messageId ? db.messages.find(x => x.id === r.messageId)?.body || null : null, reporter: { id: r.by, email: emailOf(r.by), name: db.profiles[r.by]?.username || db.profiles[r.by]?.name }, subject: { ...db.profiles[r.target], email: emailOf(r.target), status: db.users[r.target]?.status } }));
    },
    async resolveReport(id, action, note = '', days = null) {
      const me = requireStaff();
      if (!['dismiss', 'warn', 'suspend', 'ban'].includes(action)) throw new Error('Bad action');
      const r = db.reports.find(x => x.id === id); if (!r) throw new Error('Report not found');
      if (r.status !== 'open') throw new Error('This report has already been handled.');
      note = String(note || '').trim();
      if (action === 'warn') await demo.admin.warn(r.target, note || `We received a report about your activity (${r.reason}). Please follow our community guidelines — further reports can lead to suspension.`);
      if (action === 'suspend') await demo.admin.setStatus(r.target, 'suspended', `Report: ${r.reason}`, days || 7);
      if (action === 'ban') {
        await demo.admin.setStatus(r.target, 'banned', `Report: ${r.reason}`);
        db.reports.filter(x => x.target === r.target && x.status === 'open' && x.id !== id).forEach(x => Object.assign(x, { status: 'actioned', resolution: 'ban', handledBy: me.id, handledAt: new Date().toISOString() }));
      }
      r.status = action === 'dismiss' ? 'dismissed' : 'actioned'; r.resolution = action; r.note = note; r.handledBy = me.id; r.handledAt = new Date().toISOString();
      audit(me.id, 'resolve_report', r.target, JSON.parse(JSON.stringify({ action, reportId: id, note: note || undefined, days: days ?? undefined }))); save();
    },
    async verifications() {
      requireStaff();
      return Object.values(db.profiles).filter(p => p.verificationStatus === 'pending').map(p => ({ ...p, email: emailOf(p.id), requestedAt: p.verificationRequestedAt || null }))
        .sort((a, b) => String(a.requestedAt || '').localeCompare(String(b.requestedAt || '')));
    },
    async decideVerification(id, approve) {
      const me = requireStaff(); const p = db.profiles[id]; if (!p) throw new Error('User not found');
      if (p.verificationStatus !== 'pending') throw new Error('This verification was already decided.');
      p.verificationStatus = approve ? 'approved' : 'rejected'; p.verified = !!approve; p.verificationSelfie = null; p.completeness = completeness(p);
      audit(me.id, approve ? 'verify_approve' : 'verify_reject', id); save();
    },
    async flagged() {
      requireStaff();
      return db.messages.filter(m => m.flagged?.length && !m.cleared).map(m => ({ ...m, sender: { id: m.from, name: db.profiles[m.from]?.username || db.profiles[m.from]?.name, email: emailOf(m.from), status: db.users[m.from]?.status } })).reverse();
    },
    async clearFlag(id) { const me = requireStaff(); const m = db.messages.find(x => x.id === id); if (m) { m.cleared = true; audit(me.id, 'clear_flag', m.from, { messageId: id }); save(); } },

    // SuperAdmin only
    async setRole(id, role) {
      const me = requireStaff('superadmin');
      if (!['user', 'admin', 'superadmin'].includes(role)) throw new Error('Bad role');
      if (id === me.id) throw new Error('You cannot change your own role.');
      const t = db.users[id]; if (!t) throw new Error('User not found');
      t.role = role; audit(me.id, 'set_role', id, { role }); save();
    },
    async saveSettings(s) {
      const me = requireStaff('superadmin');
      const clean = { ...db.settings };
      for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in s) clean[k] = typeof DEFAULT_SETTINGS[k] === 'number' ? Math.max(0, Math.min(1000, Number(s[k]) || 0)) : typeof DEFAULT_SETTINGS[k] === 'boolean' ? !!s[k] : String(s[k]).slice(0, 280);
      if (clean.minAge < 18) clean.minAge = 18;
      clean.requireAdminMfa = true; // not optional (same as the server)
      for (const [k, max] of [['operatorName', 120], ['operatorAddress', 300], ['operatorCountry', 60]]) {
        const v = String(s[k] ?? db.settings[k] ?? '').trim();
        if (/[<>]/.test(v)) throw new Error('Business details can\'t contain < or >.');
        if (v) clean[k] = v.slice(0, max); else delete clean[k];
      }
      for (const k of ['supportEmail', 'safetyEmail']) {
        const v = String(s[k] ?? db.settings[k] ?? '').trim().toLowerCase();
        if (v && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(v)) throw new Error(`${k === 'supportEmail' ? 'Support' : 'Safety'} e-mail doesn't look right.`);
        if (v) clean[k] = v; else delete clean[k];
      }
      db.settings = clean; audit(me.id, 'save_settings', 'app', clean); save(); return clean;
    },
    async note(id, text = '', kind = 'note') {
      const me = requireStaff();
      if (!['note', 'send_reset', 'resend_confirm'].includes(kind)) throw new Error('Bad kind');
      const v = String(text || '').trim().slice(0, 1000);
      if (kind === 'note' && !v) throw new Error('Write the note.');
      const t = db.users[id]; if (!t) throw new Error('User not found');
      if (t.role !== 'user' && me.role !== 'superadmin') throw new Error('Only a SuperAdmin can act on staff accounts.');
      audit(me.id, kind, id, v ? { note: v } : {}); save();
    },
    async sendReset(id, email) { await demo.admin.note(id, '', 'send_reset'); return demo.resetPassword(email); },
    async resendConfirm(id, email) { await demo.admin.note(id, '', 'resend_confirm'); return demo.resendConfirmation(email); },
    async health() {
      requireStaff('superadmin'); load();
      const now = Date.now(), DAYMS = 864e5, users = Object.values(db.users), profs = Object.values(db.profiles);
      const members = profs.filter(p => !p.staff), errs = db.errors || [];
      const minAt = arr => arr.length ? arr.reduce((a, b) => a < b ? a : b) : null;
      const openR = db.reports.filter(r => r.status === 'open'), pend = profs.filter(p => p.verificationStatus === 'pending'), flags = db.messages.filter(m => m.flagged?.length && !m.cleared);
      const bytes = (() => { try { return new Blob([localStorage.getItem('slc_db_v2') || '']).size; } catch { return 0; } })();
      return {
        schema: 18, now: new Date().toISOString(),
        consent: { missing: members.filter(p => !p.bot && (!p.termsAcceptedAt || !p.sensitiveConsentAt)).length, bannedEmailHashes: (db.bannedEmails || []).length }, dbSize: bytes, settings: { ...db.settings }, demo: true,
        tables: { profiles: profs.length, swipes: db.swipes.length, matches: db.matches.length, messages: db.messages.length, answers: members.reduce((n, p) => n + Object.keys(p.answers || {}).length, 0), reports: db.reports.length, blocks: db.blocks.length, audit_log: db.audit.length, client_errors: errs.length },
        storage: [{ bucket: 'photos (in browser)', files: members.reduce((n, p) => n + (p.photos || []).length, 0), bytes }],
        auth: { users: users.length, signups7d: users.filter(u => now - new Date(u.createdAt) < 7 * DAYMS).length, unconfirmed7d: 0, unconfirmedOld: 0, lastSignup: users.map(u => u.createdAt).sort().pop() || null, lastSignIn: null },
        staff: { superadmins: users.filter(u => u.role === 'superadmin' && u.status === 'active').length, admins: users.filter(u => u.role === 'admin' && u.status === 'active').length, without2fa: [] },
        members: { total: members.length, onboarded: members.filter(p => p.onboarded || p.bot).length, stuckOnboarding: members.filter(p => !p.onboarded && !p.bot && now - new Date(p.createdAt) > DAYMS).length,
          active7d: members.filter(p => p.lastActive && now - new Date(p.lastActive) < 7 * DAYMS).length, noPhotos: members.filter(p => (p.onboarded || p.bot) && !(p.photos || []).length).length,
          suspended: users.filter(u => u.status === 'suspended').length, banned: users.filter(u => u.status === 'banned').length },
        backlog: { openReports: openR.length, oldestReport: minAt(openR.map(r => r.at)), pendingVerifications: pend.length, oldestVerification: minAt(pend.map(p => p.verificationRequestedAt).filter(Boolean)), flagged: flags.length, oldestFlag: minAt(flags.map(m => m.at)) },
        errors: { last24h: errs.filter(e => now - new Date(e.lastAt) < DAYMS).reduce((n, e) => n + e.count, 0), recent: [...errs].sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 40) }
      };
    },
    async clearErrors() { const me = requireStaff('superadmin'); const n = (db.errors || []).length; db.errors = []; audit(me.id, 'clear_errors', 'app', { rows: n }); save(); },
    async deleteUser(id) {
      const me = requireStaff('superadmin');
      if (id === me.id) throw new Error('You cannot delete your own account from the console.');
      const t = db.users[id]; if (!t) throw new Error('User not found');
      if (t.role === 'superadmin') throw new Error('Remove the SuperAdmin role before deleting this account.');
      const hash = await sha256(t.email);
      if (t.status === 'banned') (db.bannedEmails ||= []).push(hash);
      audit(me.id, 'delete_user', id, { wasBanned: t.status === 'banned', emailHash: hash.slice(0, 12) });
      const mids = new Set(db.matches.filter(m => m.a === id || m.b === id).map(m => m.id));
      db.swipes = db.swipes.filter(s => s.from !== id && s.to !== id);
      db.matches = db.matches.filter(m => !mids.has(m.id));
      db.messages = db.messages.filter(m => !mids.has(m.matchId) && m.from !== id);
      db.reports = db.reports.filter(r => r.target !== id); db.reports.forEach(r => { if (r.by === id) r.by = null; });
      db.blocks = db.blocks.filter(b => b.by !== id && b.target !== id);
      delete db.profiles[id]; delete db.users[id]; save();
    },
    async audit() { requireStaff('superadmin'); return db.audit.slice(0, 300).map(a => ({ ...a, actorEmail: emailOf(a.actor), targetEmail: db.users[a.target] ? emailOf(a.target) : a.meta?.email || a.target })); },
    async analytics() {
      requireStaff('superadmin');
      const days = [...Array(14)].map((_, i) => new Date(Date.now() - (13 - i) * 864e5).toISOString().slice(0, 10));
      const count = (arr, f) => days.map(d => arr.filter(x => (f(x) || '').startsWith(d)).length);
      const byCountry = {};
      Object.values(db.profiles).filter(p => !p.staff && p.country).forEach(p => byCountry[p.country] = (byCountry[p.country] || 0) + 1);
      const byIntent = {};
      Object.values(db.profiles).filter(p => p.intent).forEach(p => byIntent[p.intent] = (byIntent[p.intent] || 0) + 1);
      const members = Object.values(db.profiles).filter(p => !p.staff), byGender = {};
      members.filter(p => p.gender).forEach(p => byGender[p.gender] = (byGender[p.gender] || 0) + 1);
      const likes = db.swipes.filter(x => x.kind !== 'pass');
      return { days, signups: count(Object.values(db.users).filter(u => u.role === 'user'), u => u.createdAt), matches: count(db.matches, m => m.at), messages: count(db.messages, m => m.at), likes: count(likes, x => x.at), byCountry, byIntent, byGender,
        totals: { members: members.length, onboarded: members.filter(p => p.onboarded || p.bot).length, verified: members.filter(p => p.verified).length, likes: likes.length, matches: db.matches.length, conversations: new Set(db.messages.map(m => m.matchId)).size } };
    },
    async resetDemo() { requireStaff('superadmin'); localStorage.removeItem(KEY); db = null; load(); await seedStaff(); localStorage.removeItem(SESS); }
  }
};

export { avatarSVG };
