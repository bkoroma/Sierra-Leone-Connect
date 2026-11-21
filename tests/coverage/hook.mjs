// Loaded with `node --import ./tests/coverage/hook.mjs <suite>`: records V8 block coverage for every page
// a browser suite opens, so we can see exactly which lines of the app's JavaScript ran.
import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const OUT = process.env.SLC_COVERAGE_DIR;
const pw = require('playwright');
let n = 0;
const dump = async page => {
  if (!page.__cov) return; page.__cov = false;
  try {
    const entries = await page.coverage.stopJSCoverage();
    const keep = entries.filter(e => /\/(js\/[^?]+\.js|sw\.js)(\?|$)/.test(e.url) && !/vendor/.test(e.url));
    if (keep.length) fs.writeFileSync(`${OUT}/${process.pid}-${n++}.json`, JSON.stringify(keep.map(e => ({ url: e.url, source: e.source, functions: e.functions }))));
  } catch { /* page already gone */ }
};
const origLaunch = pw.chromium.launch.bind(pw.chromium);
pw.chromium.launch = async (...a) => {
  const browser = await origLaunch(...a);
  const pages = new Set();
  const wrapCtx = ctx => {
    const orig = ctx.newPage.bind(ctx);
    ctx.newPage = async (...b) => {
      const page = await orig(...b);
      await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false });
      page.__cov = true; pages.add(page);
      const close = page.close.bind(page); page.close = async (...c) => { await dump(page); return close(...c); };
      // V8 drops a document's coverage when the page navigates away, so take a snapshot before every navigation.
      for (const m of ['goto', 'reload', 'goBack', 'goForward']) {
        const orig = page[m].bind(page);
        page[m] = async (...c) => { await dump(page); await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false }).catch(() => {}); page.__cov = true; return orig(...c); };
      }
      return page;
    };
    const cclose = ctx.close.bind(ctx); ctx.close = async (...c) => { for (const p of ctx.pages()) await dump(p); return cclose(...c); };
    return ctx;
  };
  const newCtx = browser.newContext.bind(browser);
  browser.newContext = async (...b) => wrapCtx(await newCtx(...b));
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...b) => { const ctx = await newCtx(); wrapCtx(ctx); return ctx.newPage(...b); };
  const bclose = browser.close.bind(browser);
  browser.close = async (...c) => { for (const p of pages) await dump(p); return bclose(...c); };
  return browser;
};
