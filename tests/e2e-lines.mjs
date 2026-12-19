// Drives the code paths no other suite reaches (found by line coverage — see tests/coverage/): card drag
// gestures, undo, report/block, top picks, every profile editor, selfie verification, pause, clearing answers,
// voice intro removal, coming back to the app, storage that throws, GPS outside our city list, the web
// account-deletion failure path, and — with a scripted live backend — login errors, forgot password, staff two-factor,
// policy pages reading the operator details from Supabase, and a lost session.
import { chromium } from 'playwright';
import fs from 'fs';
const ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname).replace(/\/$/, '');
const demoCfg = fs.readFileSync(ROOT + '/js/config.js', 'utf8').replace(/SUPABASE_URL: '[^']*'/, "SUPABASE_URL: ''").replace(/SUPABASE_ANON_KEY: '[^']*'/, "SUPABASE_ANON_KEY: ''");
const OUT = ROOT + '/tests/.out/shots-lines'; fs.mkdirSync(OUT, { recursive: true });
const B = 'http://localhost:8766/';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
let pass = 0, fail = 0; const errors = [];
const watch = (page, tag) => {
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(`${tag} pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/ERR_TUNNEL|fonts|Failed to load resource|net::/.test(m.text())) errors.push(`${tag} console: ${m.text()}`); });
  page.on('dialog', d => { errors.push(`${tag} native dialog: ${d.message()}`); d.dismiss(); });
};
let cur;
const step = async (n, fn) => { try { await fn(); pass++; console.log('✓', n); } catch (e) { fail++; console.log('✗', n, '—', e.message.split('\n').slice(0, 3).join(' | ')); await cur?.screenshot({ path: `${OUT}/FAIL-${n.replace(/\W+/g, '_')}.png` }).catch(() => {}); } };
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

// ═════════════ Member app, demo backend ═════════════
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone', 'geolocation'], geolocation: { latitude: 8.48, longitude: -13.23 } });
await ctx.route('**/js/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: demoCfg }));
const page = cur = await ctx.newPage(); watch(page, 'app');
const sleep = ms => page.waitForTimeout(ms);
const toastHas = async re => { await page.waitForFunction(r => new RegExp(r).test(document.querySelector('#toast')?.textContent || ''), re.source, { timeout: 5000 }); };
const closeSheet = async () => { await page.keyboard.press('Escape'); await page.waitForSelector('.sheet.show', { state: 'detached' }).catch(() => {}); await sleep(350); };
const keepSwiping = async () => { if (await page.$('.match-modal')) await page.click('#m-keep'); };

await page.goto(B); await page.evaluate(() => localStorage.clear()); await page.reload();
await step('sign up and finish onboarding', async () => {
  await page.click('#tab-signup');
  await page.check('#form-signup [name=gender][value=woman]', { force: true }); await page.fill('#form-signup [name=firstName]', 'Isatu'); await page.fill('#form-signup [name=lastName]', 'Sesay'); await page.fill('#form-signup [name=username]', 'isatu_lines'); await page.selectOption('#su-country', 'Sierra Leone');
  await page.fill('#form-signup [name=email]', 'isatu@test.com'); await page.fill('#form-signup [name=password]', 'Kenema2026rain'); await page.fill('#form-signup [name=password2]', 'Kenema2026rain');
  await page.fill('#form-signup [name=dob]', '1994-03-03'); await page.click('#form-signup .toggle'); await page.click('#form-signup label:has([name=sensitive]) .toggle'); await page.click('#form-signup [type=submit]');
  await page.waitForSelector('.onb');
  await page.fill('#f-name', 'Isatu'); await page.click('#onb-next');
  await page.selectOption('#f-dist', 'Kenema'); await page.selectOption('#f-her', 'Mende'); await page.selectOption('#f-faith', 'Christian'); await page.click('#f-lang [data-v=Krio]'); await page.click('#onb-next');
  await page.fill('#f-cq', 'freetown'); await page.click('#f-cities button'); await page.click('#onb-next');
  await page.click('#f-int [data-v=serious]'); await page.click('#onb-next');
  for (const v of ['Afrobeats', 'Tech', 'Cooking', 'Travel']) await page.click(`#f-ints [data-v="${v}"]`); await page.click('#onb-next');
  await page.waitForSelector('.qcard'); for (let i = 0; i < 5; i++) { await page.click('.qopt >> nth=0'); await page.click('[data-save]'); await sleep(150); } await page.click('#onb-next');
  const tas = await page.$$('.prompt-card textarea'); await tas[0].fill('Plassas and honest talk'); await tas[1].fill('Sunday at Lumley beach'); await page.click('#onb-next');
  await page.setInputFiles('[data-add="0"]', { name: 'me.png', mimeType: 'image/png', buffer: PNG }); await page.waitForSelector('.ph-slot.has');
  await page.fill('#f-bio', 'Nurse, Salone pikin, love good music, family and long walks.'); await page.click('#onb-next');
  await page.waitForSelector('.card[tabindex]');
});

await step('undo with nothing to undo explains why', async () => {
  await page.click('#acts [data-a=undo]'); await toastHas(/Nothing to undo/);
});
await step('pass then undo brings the same person back to the top', async () => {
  const id = await page.getAttribute('.card[tabindex]', 'data-id');
  await page.click('#acts [data-a=pass]'); await sleep(700);
  assert(await page.getAttribute('.card[tabindex]', 'data-id') !== id, 'card did not advance');
  await page.click('#acts [data-a=undo]'); await toastHas(/Brought back/);
  assert(await page.getAttribute('.card[tabindex]', 'data-id') === id, 'not the same person');
});
const drag = async (dx, dy, steps = 8) => {
  const b = await (await page.$('.card[tabindex]')).boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps }); await page.mouse.up(); await sleep(700);
};
await step('short drag springs back, long drags swipe (pass / like / Oya!)', async () => {
  const id = await page.getAttribute('.card[tabindex]', 'data-id');
  await drag(40, 10); assert(await page.getAttribute('.card[tabindex]', 'data-id') === id, 'short drag swiped');
  assert(!(await page.getAttribute('.card[tabindex]', 'style') || '').includes('translate('), 'card not reset');
  await drag(-180, 0); assert(await page.getAttribute('.card[tabindex]', 'data-id') !== id, 'drag left did not pass');
  const id2 = await page.getAttribute('.card[tabindex]', 'data-id'); await drag(180, 0); await keepSwiping();
  assert(await page.getAttribute('.card[tabindex]', 'data-id') !== id2, 'drag right did not like');
  const id3 = await page.getAttribute('.card[tabindex]', 'data-id'); await drag(0, -200); await keepSwiping();
  assert(await page.getAttribute('.card[tabindex]', 'data-id') !== id3, 'drag up did not Oya');
});
await step('tapping a card: sides flip photos, middle opens the profile', async () => {
  // find a card with several photos
  for (let i = 0; i < 12 && (await page.$$('.card[tabindex] .ph-bars i')).length < 2; i++) { await page.click('#acts [data-a=pass]'); await sleep(650); }
  const bars = await page.$$('.card[tabindex] .ph-bars i'); assert(bars.length >= 2, 'no multi-photo card');
  const b = await (await page.$('.card[tabindex]')).boundingBox();
  await page.mouse.click(b.x + b.width * 0.85, b.y + b.height * 0.4); await sleep(200);
  assert(await page.$eval('.card[tabindex] .ph-bars i:nth-child(2)', e => e.classList.contains('on')), 'right tap did not advance photo');
  await page.mouse.click(b.x + b.width * 0.1, b.y + b.height * 0.4); await sleep(200);
  assert(await page.$eval('.card[tabindex] .ph-bars i:nth-child(1)', e => e.classList.contains('on')), 'left tap did not go back');
  await page.mouse.click(b.x + b.width * 0.5, b.y + b.height * 0.4); await page.waitForSelector('.sheet.show #pv-report');
  await closeSheet();
});
await step('report with block from a profile', async () => {
  const id = await page.getAttribute('.card[tabindex]', 'data-id');
  await page.click('.card[tabindex] [data-more]'); await page.waitForSelector('#pv-report'); await page.click('#pv-report'); await page.waitForSelector('#rr');
  await page.click('#rs'); await toastHas(/Choose a reason/);
  await page.click('#rr .chip >> nth=1'); assert(await page.getAttribute('#rr .chip >> nth=1', 'aria-pressed') === 'true');
  await page.fill('#rd', 'Asked me for money on the first message'); assert(await page.$eval('#rb', x => x.checked), 'block is not pre-selected'); await page.click('#rs');
  await toastHas(/Thank you/);
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('slc_db_v2')));
  assert(d.reports.some(r => r.target === id && /money/.test(r.details)), 'report not stored');
  assert(d.blocks.some(b => b.target === id), 'not blocked');
  assert(await page.getAttribute('.card[tabindex]', 'data-id') !== id, 'blocked person still on top');
});
await step('"Just block" from a profile', async () => {
  const id = await page.getAttribute('.card[tabindex]', 'data-id');
  await page.click('.card[tabindex] [data-more]'); await page.click('#pv-report'); await page.waitForSelector('#ro'); await page.click('#ro'); await toastHas(/has been blocked/);
  assert(await page.getAttribute('.card[tabindex]', 'data-id') !== id, 'still shown');
});
await step('report from the chat menu, from the Scam Shield banner, and block from a chat', async () => {
  // get a match with a conversation
  let matched = false;
  for (let i = 0; i < 30 && !matched; i++) { await page.click('#acts [data-a=like]'); await sleep(600); matched = !!(await page.$('.match-modal')); }
  assert(matched, 'no match');
  await page.click('#mo .opener >> nth=0'); await page.waitForSelector('.composer'); // quick opener from the match screen
  assert((await page.textContent('.chat')).length > 0);
  await page.fill('#ct', 'Can you send money by Western Union? My WhatsApp is +232 76 555 1234'); await page.click('.composer .send');
  await page.waitForSelector('.shield.mine');
  await page.click('#c-menu'); await page.click('.menu [data-x=report]'); await page.waitForSelector('#rr'); await closeSheet();
  await page.click('#c-menu'); await page.click('.menu [data-x=safety]'); await page.waitForSelector('.sheet.show h2:has-text("Safety")'); await closeSheet();
  await page.click('#c-menu'); await page.click('.menu [data-x=view]'); await page.waitForSelector('#pv-report'); await page.click('#pv-report'); await page.click('#ro');
  await page.waitForFunction(() => location.hash === '#/chats');
});
await step('their flagged message shows the Scam Shield warning with a Report link', async () => {
  // inject a flagged message from a match into the demo store, then open the chat
  const mid = await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('slc_db_v2')); const meId = JSON.parse(localStorage.getItem('slc_session_v1')).uid;
    const m = d.matches.find(x => !x.unmatched && (x.a === meId || x.b === meId)); if (!m) return null;
    const other = m.a === meId ? m.b : m.a;
    d.messages.push({ id: 'flag-1', matchId: m.id, from: other, body: 'Please send money via gift cards', kind: 'text', at: new Date().toISOString(), flagged: ['money request', 'gift cards'] });
    localStorage.setItem('slc_db_v2', JSON.stringify(d)); return m.id;
  });
  assert(mid, 'no live match');
  await page.reload(); await page.waitForSelector('.nav'); await page.evaluate(id => location.hash = '#/chat/' + encodeURIComponent(id), mid);
  await page.waitForSelector('.shield [data-rep]'); await page.click('.shield [data-rep]'); await page.waitForSelector('#rr');
  await page.click('#rr .chip >> nth=0'); await page.click('#rs'); await toastHas(/Thank you/);
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('slc_db_v2'))); assert(d.reports.some(r => r.messageId === 'flag-1' || r.message === 'flag-1'), 'message not attached to report');
});
await step('coming back after a while refreshes the open chat / list', async () => {
  await page.evaluate(() => location.hash = '#/chats'); await page.waitForSelector('#chats-root');
  const back = () => page.evaluate(() => {
    const real = Date.now; Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'));
    Date.now = () => real() + 60000; Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange'));
    Date.now = real;
  });
  await back(); await page.waitForSelector('#chats-root');
  await page.click('.nav a[data-r=me]'); await page.waitForSelector('.me-head'); await back(); // badge refresh only
  await page.click('.nav a[data-r=chats]'); await page.waitForSelector('#chats-root .conv, #chats-root .nm'); await page.click('#chats-root .conv, #chats-root .nm >> nth=0'); await page.waitForSelector('.composer'); await back(); await page.waitForSelector('.composer');
  await page.click('.chat-head a');
});
await step('Top picks: open a pick and like from the profile', async () => {
  await page.click('.nav a[data-r=likes]'); await page.waitForSelector('.seg [data-t=picks]'); await page.click('.seg [data-t=picks]');
  await page.waitForSelector('#lk .tile, #lk .empty');
  if (await page.$('#lk .tile')) {
    const n = (await page.$$('#lk .tile')).length; assert(n <= 6, 'more than 6 picks');
    await page.click('#lk .tile >> nth=0'); await page.waitForSelector('.sheet-actions [data-a=like]'); await page.click('.sheet-actions [data-a=like]'); await sleep(700); await keepSwiping();
  }
  await page.click('.seg [data-t=liked]'); await page.waitForSelector('#lk .tile, #lk .empty, #lk .lock');
});
await step('Liked you: like back with a comment and pass from the profile', async () => {
  // make the profile strong enough to see who liked
  const tiles = await page.$$('#lk .tile:not([disabled])');
  if (!tiles.length) { console.log('   (no unlocked likes in this demo state)'); return; }
  await tiles[0].click(); await page.waitForSelector('.sheet .likeit'); await page.click('.sheet .likeit >> nth=0'); await page.waitForSelector('#lc');
  await page.fill('#lc', 'Your smile is lovely'); await page.click('#lc-like'); await sleep(800); await keepSwiping();
  const more = await page.$$('#lk .tile:not([disabled])');
  if (more.length) { await more[0].click(); await page.waitForSelector('.sheet-actions [data-a=pass]'); await page.click('.sheet-actions [data-a=pass]'); await sleep(500); }
});

// Me page: every editor, verification, pause, filters, answers, voice intro
await step('every profile editor opens, validates and saves', async () => {
  await page.click('.nav a[data-r=me]'); await page.waitForSelector('.me-head');
  const keys = await page.$$eval('.card-sec:has(h2:text("Edit profile")) [data-edit]', bs => bs.map(b => b.dataset.edit));
  assert(keys.length >= 4, 'editors: ' + keys);
  for (const k of keys) {
    await page.click(`.card-sec:has(h2:text("Edit profile")) [data-edit="${k}"]`); await page.waitForSelector('#ed-s');
    await page.click('#ed-s'); await toastHas(/Saved/);
    await page.waitForSelector('.sheet.show', { state: 'detached' }).catch(() => {}); await sleep(300);
  }
  // cancel path + a validation failure (clear the bio below the minimum)
  await page.click('.card-sec:has(h2:text("Edit profile")) [data-edit="photos"]'); await page.waitForSelector('#f-bio'); await page.fill('#f-bio', ''); await page.click('#ed-s');
  await sleep(300); assert(await page.$('.sheet.show #ed-s'), 'saved an invalid profile'); await page.click('#ed-c'); await sleep(350);
});
await step('location editor: GPS near a known city picks it', async () => {
  await page.click('.card-sec:has(h2:text("Edit profile")) [data-edit="location"]').catch(async () => { await page.click('[data-edit="location"]'); });
  await page.waitForSelector('#f-geo'); await page.click('#f-geo'); await toastHas(/Location set/);
  assert(/Freetown/.test(await page.textContent('#f-cur')), await page.textContent('#f-cur'));
  await page.click('#ed-c'); await sleep(350);
});
await step('photo verification: send a selfie, then it shows as in review', async () => {
  await page.click('#me-verify'); await page.waitForSelector('#sf', { state: 'attached' });
  await page.setInputFiles('#sf', { name: 'selfie.png', mimeType: 'image/png', buffer: PNG }); await toastHas(/sent for review/);
  await page.waitForSelector('.me-head'); await page.click('#me-verify'); await toastHas(/being reviewed/);
});
await step('pause and unpause the profile', async () => {
  await page.click('label:has(#me-pause) .toggle'); await toastHas(/paused/);
  assert(await page.evaluate(() => { const d = JSON.parse(localStorage.getItem('slc_db_v2')); return d.profiles[JSON.parse(localStorage.getItem('slc_session_v1')).uid].paused; }), 'not saved');
  await page.click('label:has(#me-pause) .toggle'); await toastHas(/visible again/);
});
await step('discovery filters: "Show me" can\'t be empty', async () => {
  await page.click('#me-prefs'); await page.waitForSelector('#pf-save');
  for (const b of await page.$$('#pf-s [aria-pressed=true]')) await b.click();
  await page.click('#pf-save'); await toastHas(/Choose who/);
  await page.click('#pf-s [data-v=man]'); await page.click('#pf-save'); await toastHas(/Filters updated/);
});
await step('compatibility answer can be cleared', async () => {
  await page.click('[data-edit=questions]'); await page.waitForSelector('[data-cat]'); const before = await page.textContent('.tip');
  await page.click('[data-cat="0"]'); await page.waitForSelector('[data-q]');
  const answered = await page.$('[data-q]:has-text("You:")'); assert(answered, 'no answered question in category 0');
  const qid = await answered.getAttribute('data-q'); await answered.click(); await page.waitForSelector('[data-remove]'); await page.click('[data-remove]');
  await toastHas(/Answer cleared/); await page.waitForSelector(`[data-q="${qid}"]:has-text("Not answered")`);
  await page.click('#qs-back'); await page.waitForSelector('.tip'); const after = await page.textContent('.tip');
  assert(parseInt(after) === parseInt(before) - 1, before + ' → ' + after);
  const saved = await page.evaluate(q => { const d = JSON.parse(localStorage.getItem('slc_db_v2')); return !!d.profiles[JSON.parse(localStorage.getItem('slc_session_v1')).uid].answers?.[q]; }, qid);
  assert(!saved, 'answer still stored'); await closeSheet();
});
await step('voice intro: record, then remove it', async () => {
  await page.click('[data-edit=voice]'); await page.waitForSelector('#rs-rec'); await page.click('#rs-rec'); await sleep(1300); await page.click('#rs-rec');
  await page.waitForSelector('#rs-use:not(.hidden)'); await page.click('#rs-use'); await toastHas(/Voice intro saved/);
  await page.waitForSelector('[data-edit=voice]:has-text("Recorded")'); await page.click('[data-edit=voice]'); await page.waitForSelector('#vi-del');
  await page.click('#vi-del'); await toastHas(/removed/); await page.waitForSelector('[data-edit=voice]:has-text("Let matches hear")');
});
await step('voice intro: microphone refused', async () => {
  await ctx.clearPermissions(); await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError')); });
  await page.click('[data-edit=voice]'); await page.waitForSelector('#rs-rec'); await page.click('#rs-rec'); await toastHas(/Microphone permission/); await closeSheet();
});
await step('consent gate: server error is shown, not swallowed', async () => {
  await page.evaluate(() => { const d = JSON.parse(localStorage.getItem('slc_db_v2')); const id = JSON.parse(localStorage.getItem('slc_session_v1')).uid; d.profiles[id].termsVersion = 'old'; localStorage.setItem('slc_db_v2', JSON.stringify(d)); });
  await page.reload(); await page.waitForSelector('#cg');
  await page.evaluate(async () => { const m = await import('/js/data/index.js'); const api = await m.getApi(); api.acceptTerms = async () => { throw new Error('Server busy, try again'); }; });
  await page.click('#cg label:has([name=terms]) .toggle'); await page.click('#cg label:has([name=sensitive]) .toggle'); await page.click('#cg button.btn-primary');
  await page.waitForFunction(() => /Server busy/.test(document.querySelector('#cg-err').textContent));
  await page.reload(); await page.waitForSelector('#cg'); await page.click('#cg label:has([name=terms]) .toggle'); await page.click('#cg label:has([name=sensitive]) .toggle'); await page.click('#cg button.btn-primary');
  await page.waitForSelector('.nav');
});
await step('"Download my data" inside the Android app copies to the clipboard', async () => {
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => { window.Capacitor = { isNativePlatform: () => true }; });
  await page.click('.nav a[data-r=me]'); await page.waitForSelector('#me-data'); await page.click('#me-data'); await toastHas(/copied/);
  const clip = await page.evaluate(() => navigator.clipboard.readText()); assert(JSON.parse(clip).profile || JSON.parse(clip).account, 'clipboard is not the export');
  await page.evaluate(() => { delete window.Capacitor; });
});
await step('change password: mismatch and short checks', async () => {
  await page.click('#me-pw'); await page.waitForSelector('#pw-f');
  await page.fill('#pw-f [name=pw]', 'short'); await page.fill('#pw-f [name=pw2]', 'short'); await page.click('#pw-f button'); assert(/10 characters/.test(await page.textContent('#pw-err')));
  await page.fill('#pw-f [name=pw]', 'Makeni2027hill'); await page.fill('#pw-f [name=pw2]', 'Makeni2027hilk'); await page.click('#pw-f button'); assert(/match/.test(await page.textContent('#pw-err')));
  await page.evaluate(async () => { const m = await import('/js/data/index.js'); const api = await m.getApi(); window.__up = api.updatePassword; api.updatePassword = async () => { throw new Error('Choose a password you haven\'t used before.'); }; });
  await page.fill('#pw-f [name=pw2]', 'Makeni2027hill'); await page.click('#pw-f button'); await page.waitForFunction(() => /haven't used/.test(document.querySelector('#pw-err').textContent));
  assert(!(await page.$eval('#pw-f button', b => b.disabled)), 'button stays disabled after an error');
  await page.evaluate(async () => { const m = await import('/js/data/index.js'); (await m.getApi()).updatePassword = window.__up; });
  await page.click('#pw-f button'); await toastHas(/Password updated/);
});
await step('failed account deletion keeps the member signed in with a message', async () => {
  await page.evaluate(async () => { const m = await import('/js/data/index.js'); const api = await m.getApi(); window.__del = api.deleteAccount; api.deleteAccount = async () => { throw new Error('We couldn\'t erase your uploads. Please try again in a moment.'); }; });
  await page.click('#me-del'); await page.waitForSelector('.sheet.show input'); await page.fill('.sheet.show input', 'DELETE'); await page.click('.sheet.show .btn-danger');
  await toastHas(/couldn't erase/); assert(await page.$('.nav'), 'signed out');
  await page.evaluate(async () => { const m = await import('/js/data/index.js'); (await m.getApi()).deleteAccount = window.__del; });
});

await step('date of birth is shown but locked in the profile editor', async () => {
  await page.click('.nav a[data-r=me]'); await page.waitForSelector('.me-head');
  await page.click('[data-edit="basics"]'); await page.waitForSelector('#f-dob');
  assert(await page.$eval('#f-dob', e => e.disabled && e.value === '1994-03-03'), 'dob editable');
  await page.click('#ed-s'); await toastHas(/Saved/); await page.waitForTimeout(350); // saving the rest of the step still works
  await page.click('[data-edit="basics"]'); await page.waitForSelector('#f-dob');
  await page.click('#ed-c'); await page.waitForTimeout(350);
  // and the data layer refuses a change even if the field is forced open
  const msg = await page.evaluate(async () => { const m = await import('/js/data/index.js'); try { await (await m.getApi()).saveProfile({ dob: '1980-01-01' }); return 'changed'; } catch (e) { return e.message; } });
  assert(/can't be changed/.test(msg), msg);
});
await step('distances to other members are never shown below 5 km', async () => {
  const { fmtKm } = await import(ROOT + '/js/util.js');
  assert(fmtKm(0.3) === '<5 km' && fmtKm(4.9) === '<5 km' && fmtKm(7) === '5 km' && fmtKm(13) === '15 km', [fmtKm(0.3), fmtKm(7), fmtKm(13)].join());
  const leak = await page.evaluate(async () => { const m = await import('/js/data/index.js'); const d = await (await m.getApi()).deck('worldwide'); const c = (d.candidates || d)[0]; return { lat: c.lat, dob: c.dob }; });
  assert(Math.abs(leak.lat * 20 - Math.round(leak.lat * 20)) < 1e-9, 'location not on the 5 km grid: ' + leak.lat);
});
await step('log out of all devices', async () => {
  await page.click('#me-outall'); await page.waitForSelector('.sheet.show .btn'); await page.click('.sheet.show .btn-primary, .sheet.show .btn-danger');
  await page.waitForSelector('#landing:not(.hidden)'); await page.waitForFunction(() => /all devices/.test(document.querySelector('#login-err').textContent));
  await page.fill('#form-login [name=email]', 'isatu@test.com'); await page.fill('#form-login [name=password]', 'Makeni2027hill'); await page.click('#form-login [type=submit]'); await page.waitForSelector('.nav');
});
await step('weak passwords are refused at sign-up', async () => {
  const p = cur = await ctx.newPage(); watch(p, 'weakpw'); await p.goto(B); await p.evaluate(() => localStorage.removeItem('slc_session_v1')); await p.reload();
  await p.click('#tab-signup'); await p.fill('#form-signup [name=username]', 'weak_pw_user'); await p.fill('#form-signup [name=firstName]', 'Abu'); await p.fill('#form-signup [name=lastName]', 'Bah');
  await p.check('#form-signup [name=gender][value=man]', { force: true }); await p.selectOption('#su-country', 'Sierra Leone'); await p.fill('#form-signup [name=email]', 'abu@test.com'); await p.fill('#form-signup [name=dob]', '1990-01-01');
  for (const [pw, re] of [['Password123', /too common/], ['abcdefghijk', /letters and numbers/], ['short1', /10 characters/]]) {
    await p.fill('#form-signup [name=password]', pw); await p.fill('#form-signup [name=password2]', pw); await p.click('#form-signup [type=submit]');
    await p.waitForFunction(r => new RegExp(r).test(document.querySelector('#signup-err').textContent), re.source);
  }
  await p.close(); cur = page;
});

// Browser storage that throws (private mode / blocked site data) must not break start-up or settings
await step('app works when browser storage throws', async () => {
  const p2 = cur = await ctx.newPage(); watch(p2, 'nostorage');
  await p2.addInitScript(() => { const orig = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'slc_mode') throw new DOMException('QuotaExceededError'); return orig.call(this, k, v); }; });
  await p2.goto(B); await p2.waitForSelector('.nav, #landing:not(.hidden)');
  if (await p2.$('.nav a[data-r=discover]')) { await p2.click('.nav a[data-r=discover]'); await p2.waitForSelector('.modes [data-mode]'); await p2.click('.modes [data-mode]:not([aria-pressed=true]) >> nth=0'); await p2.waitForSelector('.card, .empty'); }
  await p2.close(); cur = page;
});
// Sign-up location: GPS far from every city in our list falls back to the time zone for the country
await step('GPS outside our city list uses the time zone for the country', async () => {
  const c2 = await browser.newContext({ permissions: ['geolocation'], geolocation: { latitude: 0.5, longitude: -30 }, timezoneId: 'Europe/London' });
  await c2.route('**/js/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: demoCfg }));
  const p = cur = await c2.newPage(); watch(p, 'gps');
  await p.goto(B); const r = await p.evaluate(async () => (await import('/js/geo.js')).detectLocation({ timeout: 3000 }));
  assert(r.source === 'gps+timezone' && r.country === 'United Kingdom' && r.city === '' && r.lat === 0.5, JSON.stringify(r));
  await c2.close(); cur = page;
});
await step('web account deletion: wrong password shows the error and leaves nobody signed in', async () => {
  const p = cur = await ctx.newPage(); watch(p, 'delete');
  await p.goto(B + 'delete-account.html'); await p.fill('#del [name=email]', 'isatu@test.com'); await p.fill('#del [name=password]', 'WrongPass1'); await p.fill('#del [name=confirm]', 'DELETE'); await p.click('#del button');
  await p.waitForFunction(() => /incorrect/.test(document.getElementById('del-err').textContent));
  assert(!(await p.$eval('#del button', b => b.disabled)), 'button still disabled');
  await p.fill('#del [name=confirm]', 'nope'); await p.click('#del button'); await p.waitForFunction(() => /Type DELETE/.test(document.getElementById('del-err').textContent));
  await p.close(); cur = page;
});

// Staff console (demo): ban from the member panel, wrong password
await step('admin console: wrong password, then ban from the member panel', async () => {
  const p = cur = await ctx.newPage(); watch(p, 'admin');
  await p.goto(B + 'admin.html'); await p.waitForSelector('#lf');
  await p.fill('[name=email]', 'admin@slconnect.demo'); await p.fill('[name=password]', 'wrong-password'); await p.click('#lf button');
  await p.waitForFunction(() => /incorrect/i.test(document.body.textContent));
  await p.fill('[name=email]', 'admin@slconnect.demo'); await p.fill('[name=password]', 'Admin#2026'); await p.click('#lf button'); await p.waitForSelector('.kpis');
  await p.click('[data-tab=members], [data-view=members], nav >> text=Members'); await p.waitForSelector('.tbl tbody tr [data-member]');
  await p.click('.tbl tbody tr [data-member].btn >> nth=0'); await p.waitForSelector('[data-do=ban]'); await p.click('[data-do=ban]');
  await p.waitForSelector('.mdl [data-ok]'); await p.click('.mdl [data-ok]'); await p.waitForFunction(() => /banned/i.test(document.querySelector('.toast')?.textContent || ''));
  await p.close(); cur = page;
});

await step('staff console signs out after 30 minutes without activity (warning first)', async () => {
  const ic = await browser.newContext(); await ic.route('**/js/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: demoCfg }));
  const p = cur = await ic.newPage(); watch(p, 'idle');
  await p.clock.install(); await p.goto(B + 'admin.html'); await p.waitForSelector('#lf');
  await p.fill('[name=email]', 'admin@slconnect.demo'); await p.fill('[name=password]', 'Admin#2026'); await p.click('#lf button'); await p.waitForSelector('.kpis');
  await p.clock.runFor('29:10'); assert(await p.$('#idle-warn'), 'no warning'); // (page timers are fake here, so no waitForSelector)
  await p.mouse.move(10, 10); await p.mouse.down(); await p.mouse.up(); await p.clock.runFor('00:10'); assert(!(await p.$('#idle-warn')), 'activity did not dismiss the warning');
  await p.clock.runFor('29:00'); assert(await p.$('.kpis'), 'signed out while still inside the window');
  await p.clock.runFor('02:00'); assert(await p.$('#lf'), 'still signed in'); assert(/30 minutes/.test(await p.textContent('#root')), 'no reason shown');
  assert(!(await p.evaluate(() => localStorage.getItem('slc_session_v1'))), 'session not cleared');
  await ic.close(); cur = page;
});

// ═════════════ Live backend (scripted stand-in for supabase-js) ═════════════
const FAKE = fs.readFileSync(ROOT + '/tests/e2e-live-client.mjs', 'utf8').match(/const FAKE = `([\s\S]*?)`;/)[1];
const liveCtx = await browser.newContext({ viewport: { width: 1200, height: 860 } });
await liveCtx.route('**/js/vendor/supabase-2.49.4.js', r => r.fulfill({ contentType: 'text/javascript', body: FAKE }));
// Scripted answers, installed before any app code runs. `window.__script` maps a call name to a function.
const live = async (url, script) => {
  const p = cur = await liveCtx.newPage(); watch(p, 'live');
  await p.addInitScript(s => { window.__pending = s; Object.defineProperty(window, '__fake', { configurable: true, set(v) { Object.defineProperty(window, '__fake', { value: v, writable: true }); for (const [k, f] of Object.entries(window.__pending)) v.h[k] = new Function('a', f); }, get() { return undefined; } }); }, script);
  await p.goto(B + url); return p;
};
const SETTINGS = `return { data: { requireAdminMfa: true, signupsOpen: true, maintenance: false, undoEnabled: true }, error: null }`;
await step('live login: unconfirmed email offers to resend the confirmation', async () => {
  const p = await live('', { 'auth.getSession': 'return { data: { session: null } }', 'rpc.get_settings': SETTINGS, 'auth.signIn': `return { data: {}, error: { message: 'Email not confirmed' } }` });
  await p.waitForSelector('#form-login'); await p.fill('#form-login [name=email]', 'new@x.io'); await p.fill('#form-login [name=password]', 'Kenema2026rain'); await p.click('#form-login [type=submit]');
  await p.waitForSelector('#login-err button.link'); assert(/confirm your email/.test(await p.textContent('#login-err')));
  await p.click('#login-err button.link'); await p.waitForFunction(() => /Confirmation email sent/.test(document.querySelector('#toast')?.textContent || ''));
  const log = await p.evaluate(() => window.__fake.log.find(x => x[0] === 'auth.resend')); assert(log && log[1].email === 'new@x.io', 'resend not called');
  await p.evaluate(() => { window.__fake.h['auth.resend'] = () => ({ error: { message: 'email rate limit exceeded' } }); });
  await p.click('#login-err button.link'); await p.waitForFunction(() => /wait a minute/.test(document.querySelector('#login-err').textContent));
  await p.close();
});
await step('live login: forgot password needs an email, then sends the link', async () => {
  const p = await live('', { 'auth.getSession': 'return { data: { session: null } }', 'rpc.get_settings': SETTINGS });
  await p.waitForSelector('#form-login'); const forgot = await p.$('#forgot, #form-login .link:has-text("Forgot")'); assert(forgot, 'no forgot link');
  await forgot.click(); assert(/Enter your email/.test(await p.textContent('#login-err')));
  await p.fill('#form-login [name=email]', ' who@x.io '); await forgot.click(); await p.waitForFunction(() => /reset link/.test(document.querySelector('#toast')?.textContent || ''));
  const a = await p.evaluate(() => window.__fake.log.find(x => x[0] === 'auth.reset')[1]); assert(a.e === 'who@x.io', JSON.stringify(a));
  await p.evaluate(() => { window.__fake.h['auth.reset'] = () => ({ error: { message: 'Failed to fetch' } }); }); await forgot.click();
  await p.waitForFunction(() => /No internet/.test(document.querySelector('#login-err').textContent));
  await p.close();
});
await step('live: a stored sign-in the server rejects starts signed out (no error screen)', async () => {
  const p = await live('', { 'rpc.get_settings': SETTINGS, 'rpc.my_session': `return { data: null, error: { message: 'invalid JWT: unable to parse or verify signature', code: 'PGRST301' } }` });
  await p.waitForSelector('#landing:not(.hidden) #form-login'); assert(!(await p.$('#boot-retry')), 'start-up error screen shown');
  await p.close();
});
await step('live: start-up offline shows the retry screen', async () => {
  const p = await live('', { 'rpc.get_settings': `return new TypeError('Failed to fetch')` });
  await p.waitForSelector('#boot-retry'); assert(/offline/i.test(await p.textContent('h1')) || /couldn/i.test(await p.textContent('h1')));
  await p.close();
});
const ME = { sensitiveConsentAt: '2026-11-11T00:00:00Z', id: 'u1', name: 'Fatmata', username: 'fatmata', dob: '1993-02-02', gender: 'woman', intent: 'serious', city: 'Freetown', country: 'Sierra Leone', lat: 8.48, lng: -13.23, photos: [], prompts: [], interests: ['Tech'], languages: ['Krio'], prefs: { seeking: ['man'], ageMin: 25, ageMax: 45 }, onboarded: true, termsVersion: '2026-11-11', sensitiveConsent: true, answers: {}, answersCount: 0, streak: 1 };
const memberScript = {
  'rpc.get_settings': SETTINGS,
  'rpc.my_session': `return { data: { id: 'u1', email: 'f@x.io', role: 'user', status: sessionStorage.ban ? 'banned' : 'active', statusReason: sessionStorage.ban ? 'Scam reports' : null } }`,
  'auth.getSession': `return { data: { session: sessionStorage.expired ? null : { user: { id: 'u1' } } } }`,
  'rpc.get_me': `return { data: ${JSON.stringify(ME)} }`, 'rpc.get_deck': `return { data: { candidates: [], likedMe: [] } }`,
  'rpc.quota': `return { data: { likesLeft: 50, superLeft: 3 } }`, 'rpc.my_matches': `return { data: [] }`, 'rpc.likes_you': `return { data: [] }`, 'rpc.touch_streak': `return { data: { streak: 1 } }`
};
await step('live: the member app runs on the live data shapes', async () => {
  const p = await live('', memberScript);
  await p.waitForSelector('.nav'); await p.waitForSelector('#deck .empty, #deck .card');
  for (const r of ['likes', 'chats', 'me']) { await p.click(`.nav a[data-r=${r}]`); await p.waitForSelector(r === 'me' ? '.me-head' : '.pad, #chats-root'); }
  await p.close();
});
await step('live: banned while using the app → leaves cleanly to the login screen with the reason', async () => {
  const p = await live('', memberScript);
  await p.waitForSelector('.nav');
  await p.evaluate(() => { sessionStorage.ban = '1'; window.__fake.h['rpc.my_matches'] = () => ({ data: null, error: { message: 'ERROR: Your account has been banned' } }); });
  await p.click('.nav a[data-r=chats]');
  await p.waitForSelector('#landing:not(.hidden)', { timeout: 8000 }); await p.waitForFunction(() => /banned/.test(document.querySelector('#login-err').textContent));
  assert(/Scam reports/.test(await p.textContent('#login-err')), 'reason not shown');
  await p.close();
});
await step('live: session expired while using the app → signs out to the login screen', async () => {
  const p = await live('', memberScript);
  await p.waitForSelector('.nav');
  await p.evaluate(() => { const F = window.__fake; F.h['rpc.my_matches'] = () => ({ data: null, error: { message: 'JWT expired', code: 'PGRST301' } }); F.h['auth.signOut'] = () => { sessionStorage.expired = '1'; return { error: null }; }; });
  await p.click('.nav a[data-r=chats]'); await p.waitForSelector('#landing:not(.hidden) #form-login', { timeout: 8000 });
  await p.close();
});
const staff = (extra = {}) => ({ 'rpc.get_settings': SETTINGS, 'rpc.my_session': `return { data: { id: 's1', email: 's@x.io', role: 'superadmin', status: 'active' } }`, ...extra });
await step('live staff console: two-factor set-up (scan code, wrong code, sign out)', async () => {
  const p = await live('superadmin.html', staff());
  await p.waitForSelector('#mf'); assert(await p.$('#mf img.qr'), 'no QR code'); assert(/sec/.test(await p.textContent('#mf .mono')));
  await p.evaluate(() => { window.__fake.h['mfa.verify'] = () => ({ error: { message: 'Invalid TOTP code entered' } }); });
  await p.fill('#mf [name=code]', '000000'); await p.click('#mf button.btn-primary'); await p.waitForFunction(() => /Invalid TOTP/.test(document.querySelector('#mfe').textContent));
  await p.evaluate(() => { window.__signedOut = new Promise(r => { const F = window.__fake, o = F.h['auth.signOut']; F.h['auth.signOut'] = a => { r(true); return o ? o(a) : { error: null }; }; }); });
  const nav = p.waitForEvent('load'); await p.click('#mfo'); await nav; // signs out, then reloads
  await p.close();
});
await step('live staff console: enrolled factor → code → console opens, health links point at this project', async () => {
  const p = await live('superadmin.html', staff({
    'mfa.list': `return { data: { all: [{ id: 'f9', status: 'verified' }], totp: [{ id: 'f9', status: 'verified' }] } }`,
    'rpc.admin_stats': `return { data: { totals: {}, members: 0 } }`, 'rpc.super_health': `return { data: { schemaVersion: 17, db: { ok: true }, errors: [], counts: {} } }`
  }));
  await p.waitForSelector('#mf'); assert(!(await p.$('#mf img.qr')), 'QR shown for an enrolled factor');
  await p.evaluate(() => { window.__fake.h['mfa.aal'] = () => ({ data: { currentLevel: 'aal2' } }); });
  await p.fill('#mf [name=code]', '123456'); await p.click('#mf button.btn-primary');
  await p.waitForSelector('nav, .side, [data-tab]', { timeout: 8000 });
  const v = await p.evaluate(() => window.__fake.log.find(x => x[0] === 'mfa.verify')[1]); assert(v.factorId === 'f9' && v.code === '123456', JSON.stringify(v));
  const healthTab = await p.$('[data-tab=health], [data-view=health], nav >> text=/health/i');
  if (healthTab) { await healthTab.click(); await p.waitForSelector('a[href*="supabase.com/dashboard/project/"][href$="/auth/smtp"]', { timeout: 5000 }).catch(() => { throw new Error('dashboard links missing'); }); }
  await p.close();
});
await step('live policy pages read the operator details from the server', async () => {
  const p = cur = await liveCtx.newPage(); watch(p, 'legal');
  await p.route('**/rest/v1/rpc/get_settings', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ supportEmail: 'help@salone.example', operatorName: 'Salone Connect Ltd', operatorAddress: '1 Siaka Stevens St', operatorCountry: 'Sierra Leone' }) }));
  await p.goto(B + 'privacy.html');
  await p.waitForFunction(() => document.body.textContent.includes('Salone Connect Ltd'));
  assert(await p.$('a[href="mailto:help@salone.example"]'), 'support e-mail not linked');
  // server down: keeps the built-in details
  const p2 = cur = await liveCtx.newPage(); watch(p2, 'legal2');
  await p2.route('**/rest/v1/rpc/get_settings', r => r.fulfill({ status: 500, body: 'x' })); await p2.goto(B + 'terms.html'); await p2.waitForTimeout(500);
  assert(!(await p2.textContent('body')).includes('Salone Connect Ltd'));
  await p.close(); await p2.close(); cur = page;
});

console.log(`\n${pass} passed, ${fail} failed`);
const real = errors.filter(e => !/Server busy|haven't used|couldn't erase|Failed to fetch|JWT expired|banned|invalid JWT|Invalid TOTP|rate limit|status of 500|No internet connection/.test(e));
console.log('ERRORS:', real.length ? real : 'none');
await browser.close();
process.exit(fail || real.length ? 1 : 0);
