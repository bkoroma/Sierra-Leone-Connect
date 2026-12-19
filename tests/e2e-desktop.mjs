// The desktop web app (≥1024px): sidebar navigation, the full profile beside the Discover card, Chats as list +
// conversation, centred dialogs, keyboard shortcuts, the install button, resizing between layouts — and that phones
// keep the mobile layout.
import { chromium } from 'playwright';
import fs from 'fs';
const ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname).replace(/\/$/, '');
const demoCfg = fs.readFileSync(ROOT + '/js/config.js', 'utf8').replace(/SUPABASE_URL: '[^']*'/, "SUPABASE_URL: ''").replace(/SUPABASE_ANON_KEY: '[^']*'/, "SUPABASE_ANON_KEY: ''");
const OUT = ROOT + '/tests/.out/shots-desktop'; fs.mkdirSync(OUT, { recursive: true });
const B = 'http://localhost:8766/';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const browser = await chromium.launch();
let pass = 0, fail = 0; const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.route('**/js/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: demoCfg }));
const page = await ctx.newPage(); page.setDefaultTimeout(8000);
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::/.test(m.text())) errors.push('console: ' + m.text()); });
const step = async (n, fn) => { try { await fn(); pass++; console.log('✓', n); } catch (e) { fail++; console.log('✗', n, '—', e.message.split('\n')[0]); await page.screenshot({ path: `${OUT}/FAIL-${n.replace(/\W+/g, '_')}.png` }).catch(() => {}); } };
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const box = sel => page.$eval(sel, e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, vis: getComputedStyle(e).display !== 'none' }; });
const keepSwiping = async () => { if (await page.$('.match-modal')) await page.click('#m-keep'); };

await page.goto(B); await page.evaluate(() => localStorage.clear()); await page.reload();
await step('sign up and onboard at desktop size (onboarding is a centred card)', async () => {
  await page.click('#tab-signup');
  await page.check('#form-signup [name=gender][value=woman]', { force: true }); await page.fill('#form-signup [name=firstName]', 'Hawa'); await page.fill('#form-signup [name=lastName]', 'Kamara'); await page.fill('#form-signup [name=username]', 'hawa_desk'); await page.selectOption('#su-country', 'Sierra Leone');
  await page.fill('#form-signup [name=email]', 'hawa@test.com'); await page.fill('#form-signup [name=password]', 'Kenema2026rain'); await page.fill('#form-signup [name=password2]', 'Kenema2026rain');
  await page.fill('#form-signup [name=dob]', '1995-05-05'); await page.click('#form-signup .toggle'); await page.click('#form-signup label:has([name=sensitive]) .toggle'); await page.click('#form-signup [type=submit]');
  await page.waitForSelector('.onb'); const o = await box('.onb'); assert(o.w <= 640 && o.x > 300, 'onboarding not centred: ' + JSON.stringify(o));
  await page.fill('#f-name', 'Hawa'); await page.click('#onb-next');
  await page.selectOption('#f-dist', 'Bo'); await page.selectOption('#f-her', 'Mende'); await page.selectOption('#f-faith', 'Muslim'); await page.click('#f-lang [data-v=Krio]'); await page.click('#onb-next');
  await page.fill('#f-cq', 'freetown'); await page.click('#f-cities button'); await page.click('#onb-next');
  await page.click('#f-int [data-v=serious]'); await page.click('#onb-next');
  for (const v of ['Afrobeats', 'Tech', 'Cooking', 'Travel']) await page.click(`#f-ints [data-v="${v}"]`); await page.click('#onb-next');
  await page.waitForSelector('.qcard'); for (let i = 0; i < 5; i++) { await page.click('.qopt >> nth=0'); await page.click('[data-save]'); await page.waitForTimeout(120); } await page.click('#onb-next');
  const tas = await page.$$('.prompt-card textarea'); await tas[0].fill('Jollof and good conversation'); await tas[1].fill('Sunday at Tokeh beach'); await page.click('#onb-next');
  await page.setInputFiles('[data-add="0"]', { name: 'me.png', mimeType: 'image/png', buffer: PNG }); await page.waitForSelector('.ph-slot.has');
  await page.fill('#f-bio', 'Engineer in Freetown who loves music, family and long walks.'); await page.click('#onb-next');
  await page.waitForSelector('.card[tabindex]');
});
await step('sidebar navigation on the left with brand, badges and shortcuts', async () => {
  const n = await box('.nav'); assert(n.x === 0 || n.x < 260, 'nav not on the left'); assert(n.h > 600 && n.w < 300, 'nav not a sidebar: ' + JSON.stringify(n));
  assert((await box('.nav a.nav-brand')).vis, 'no brand'); assert((await box('#nav-keys')).vis, 'no shortcuts button');
  const v = await box('#view'); assert(v.x >= n.x + n.w - 1, 'content overlaps sidebar');
  const links = await page.$$eval('.nav a[data-r]', as => as.map(a => a.getBoundingClientRect().y)); assert(links.every((y, i) => !i || y > links[i - 1]), 'links not stacked');
});
await step('Discover shows the top card\'s full profile beside it and keeps it in sync', async () => {
  const side = await box('#dside'); assert(side.vis && side.w >= 400, 'no side panel'); const card = await box('.card[tabindex]'); assert(card.x + card.w <= side.x, 'card under panel');
  const name = async () => (await page.textContent('#dside .pv-head h2')).split(',')[0].trim();
  const top = await page.getAttribute('.card[tabindex]', 'aria-label'); assert(await name() === top, `${await name()} ≠ ${top}`);
  await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(700);
  const next = await page.getAttribute('.card[tabindex]', 'aria-label'); assert(next !== top && await name() === next, 'panel not updated after pass');
  assert(!(await box('.card[tabindex] [data-more]')).vis, '"i" button still shown');
});
await step('keyboard: → likes, Z undoes, Enter opens the full profile, ? lists shortcuts', async () => {
  const a = await page.getAttribute('.card[tabindex]', 'data-id');
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(700); await keepSwiping();
  assert(await page.getAttribute('.card[tabindex]', 'data-id') !== a, 'like key did nothing');
  await page.keyboard.press('z'); await page.waitForFunction(() => /Brought back|Nothing to undo|only undo/i.test(document.querySelector('#toast')?.textContent || ''));
  await page.keyboard.press('Enter'); await page.waitForSelector('.sheet.show #pv-report'); await page.keyboard.press('Escape'); await page.waitForSelector('.sheet.show', { state: 'detached' });
  await page.keyboard.press('?'); await page.waitForSelector('.sheet.show .kbd-row'); assert((await page.$$('.sheet.show .kbd-row')).length >= 14);
  await page.keyboard.press('Escape'); await page.waitForSelector('.sheet.show', { state: 'detached' });
});
await step('Discover header buttons stay reachable beside the profile panel', async () => {
  const f = await box('#prefs-btn'), side = await box('#dside'); assert(f.vis && f.x + f.w <= side.x, 'filters button under the panel: ' + JSON.stringify([f, side]));
  const top = await page.evaluate(() => { const r = document.querySelector('#prefs-btn').getBoundingClientRect(); const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return el?.closest('#prefs-btn') ? 'ok' : (el?.outerHTML || 'nothing').slice(0, 120); });
  assert(top === 'ok', 'covered by ' + top);
  await page.click('#prefs-btn'); await page.waitForSelector('.sheet.show'); await page.keyboard.press('Escape'); await page.waitForSelector('.sheet.show', { state: 'detached' });
});
await step('dialogs are centred windows, not bottom sheets', async () => {
  await page.click('#prefs-btn'); await page.waitForSelector('.sheet.show'); await page.waitForTimeout(350);
  const s = await box('.sheet.show'); const mid = s.y + s.h / 2;
  assert(Math.abs(s.x + s.w / 2 - 720) < 4 && Math.abs(mid - 450) < 10 && s.w <= 600, 'not centred: ' + JSON.stringify(s));
  await page.keyboard.press('Escape'); await page.waitForSelector('.sheet.show', { state: 'detached' });
});
await step('liking from the side panel (photo with a comment)', async () => {
  const id = await page.getAttribute('.card[tabindex]', 'data-id');
  await page.click('#dside [data-like]'); await page.waitForSelector('#lc'); await page.fill('#lc', 'Lovely smile!'); await page.click('#lc-like');
  await page.waitForTimeout(800); await keepSwiping();
  assert(await page.getAttribute('.card[tabindex]', 'data-id') !== id, 'card did not advance');
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('slc_db_v2')));
  assert(d.swipes.some(s => s.to === id && s.comment === 'Lovely smile!'), 'comment not stored');
});
let mid;
await step('number keys switch sections', async () => {
  for (const [k, r] of [['2', 'likes'], ['4', 'me'], ['3', 'chats'], ['1', 'discover']]) { await page.keyboard.press(k); await page.waitForFunction(x => location.hash === '#/' + x, r); }
  await page.waitForSelector('.card[tabindex]');
});
await step('Chats: list and conversation side by side; switching keeps the list', async () => {
  for (let i = 0; i < 30 && !(await page.$('.match-modal')); i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(450); }
  assert(await page.$('.match-modal'), 'no match'); await page.click('#mo .opener >> nth=0'); await page.waitForSelector('.split .composer');
  mid = await page.evaluate(() => decodeURIComponent(location.hash.split('/').pop()));
  const list = await box('.split-list'), main = await box('.split-main'); assert(list.vis && main.x >= list.x + list.w - 1 && main.w > 600, 'not side by side');
  assert((await box('.nav')).vis, 'sidebar hidden in a chat'); assert(!(await box('.split .chat-head > a.iconbtn')).vis, 'back button shown');
  assert(await page.$('#chats-root .conv.active, #chats-root .nm'), 'open chat not highlighted');
  await page.keyboard.press('Escape'); await page.waitForFunction(() => location.hash === '#/chats'); await page.waitForSelector('.split-empty');
  // a second match, then J/K between them without leaving the page
  await page.keyboard.press('1'); await page.waitForSelector('.card[tabindex]');
  for (let i = 0; i < 30 && !(await page.$('.match-modal')); i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(450); }
  if (await page.$('.match-modal')) { await page.click('#mo .opener >> nth=0'); await page.waitForSelector('.split .composer'); }
  await page.keyboard.press('3'); await page.waitForSelector('#chats-root a[href^="#/chat/"]');
  const n = (await page.$$('#chats-root a[href^="#/chat/"]')).length; assert(n >= 1, 'no conversations');
  await page.click('#chats-root a[href^="#/chat/"] >> nth=0'); await page.waitForSelector('.split .composer');
  const listEl = await page.$('.split-list'); await page.keyboard.press('j'); await page.waitForTimeout(500);
  assert(await listEl.evaluate(e => e.isConnected), 'list re-rendered from scratch when switching');
});
await step('sending a message with Enter; / focuses the box', async () => {
  await page.evaluate(id => location.hash = '#/chat/' + encodeURIComponent(id), mid); await page.waitForSelector('.split .composer');
  await page.click('.split-main .msgs'); await page.keyboard.press('/'); assert(await page.evaluate(() => document.activeElement.id === 'ct'), '/ did not focus the message box');
  await page.keyboard.type('Kusheh! How is your day going?'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('.bubble')].some(b => b.textContent.includes('How is your day going')));
  await page.waitForFunction(() => /How is your day going/.test(document.querySelector('#chats-root').textContent), null, { timeout: 8000 });
});
await step('Likes grid uses the width', async () => {
  await page.keyboard.press('Escape'); await page.keyboard.press('2'); await page.waitForSelector('#lk .tile, #lk .empty');
  const cols = await page.$eval('#lk .grid2', g => getComputedStyle(g).gridTemplateColumns.split(' ').length).catch(() => 0);
  assert(cols >= 4, 'columns: ' + cols);
});
await step('Profile page is a centred column', async () => {
  await page.keyboard.press('4'); await page.waitForSelector('.card-sec'); const c = await box('.card-sec'); const v = await box('#view');
  assert(c.w <= 760 && Math.abs((c.x - v.x) - (v.x + v.w - c.x - c.w)) < 4, 'not centred: ' + JSON.stringify([c, v]));
});
await step('install button appears when the browser offers installation', async () => {
  assert(!(await box('#nav-install')).vis, 'shown without an install offer');
  await page.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = () => { window.__prompted = true; }; e.userChoice = Promise.resolve({ outcome: 'accepted' }); dispatchEvent(e); });
  assert((await box('#nav-install')).vis, 'not shown'); await page.click('#nav-install'); assert(await page.evaluate(() => window.__prompted), 'prompt not shown');
  await page.waitForTimeout(100); assert(!(await box('#nav-install')).vis, 'still shown after use');
});
await step('resizing to phone width switches to the mobile layout live (and back)', async () => {
  await page.keyboard.press('3'); await page.waitForSelector('.split');
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(500);
  assert(!(await page.$('.split')), 'still split on a phone'); const n = await box('.nav'); assert(n.y > 700 && n.w >= 380, 'nav not at the bottom: ' + JSON.stringify(n));
  assert(!(await box('.nav a.nav-brand')).vis && !(await box('.nav-foot')).vis, 'desktop-only parts on phone');
  await page.keyboard.press('1'); await page.waitForSelector('.card[tabindex]'); assert(!(await box('#dside')).vis, 'side panel on phone');
  assert((await box('.card[tabindex] [data-more]')).vis, '"i" button missing on phone');
  await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForTimeout(500); assert((await box('#dside')).vis, 'side panel did not come back');
  await page.screenshot({ path: OUT + '/discover-1440.png' });
});
await step('tablet width (800px) keeps the mobile layout', async () => {
  await page.setViewportSize({ width: 800, height: 1000 }); await page.waitForTimeout(400);
  assert(!(await box('#dside')).vis && (await box('.nav')).y > 900, 'desktop layout at 800px'); await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForTimeout(300);
});
await step('no horizontal scroll at 1024, 1280 and 1920', async () => {
  for (const w of [1024, 1280, 1920]) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const k of ['1', '2', '3', '4']) { await page.keyboard.press(k); await page.waitForTimeout(350);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert(over <= 0, `${w}px section ${k}: ${over}px overflow`); }
  }
});
console.log(`\n${pass} passed, ${fail} failed`);
const real = errors.filter(e => !/favicon/.test(e));
console.log('ERRORS:', real.length ? real : 'none');
await browser.close();
process.exit(fail || real.length ? 1 : 0);
