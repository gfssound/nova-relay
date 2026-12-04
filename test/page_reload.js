/* Dec 4: after Setup › Updates the cart computer runs a new version; a page still showing the old one must load the
   new page (once), so new features (e.g. the Nova receivers request) are there without a manual reload. */
const { spawn } = require('child_process'); const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..'); const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const data = fs.mkdtempSync(path.join(__dirname, 'nr-reload-'));
  const srv = spawn('node', [path.join(ROOT, 'nova-remote/server.js'), '--port', '8261', '--no-open', '--data', data, '--no-auto']);
  let bad = 0; const check = (ok, w) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${w}`); if (!ok) bad++; };
  try {
    await sleep(1000);
    const b = await chromium.launch(); const pg = await b.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
    let loads = 0; pg.on('load', () => loads++);
    await pg.goto('http://127.0.0.1:8261/'); await pg.waitForFunction(() => cart.ready); await sleep(500);
    check(loads === 1, `same version: no reload (${loads} load)`);
    await Promise.all([pg.waitForEvent('load', { timeout: 10000 }), pg.evaluate(() => { setTimeout(() => onCart({ t: 'state', version: '9.9.9' }), 50); })]);
    await pg.waitForFunction(() => cart.ready, null, { timeout: 10000 }); await sleep(500);
    check(loads === 2, `cart on another version: the page loads again once (${loads} loads)`);
    await pg.evaluate(() => onCart({ t: 'state', version: '9.9.9' })); await sleep(1500);
    check(loads === 2, `still another version after that: no reload loop (${loads} loads)`);
    check(errs.length === 0, 'no page errors ' + errs.join('; '));
    await b.close();
  } finally { srv.kill(); fs.rmSync(data, { recursive: true, force: true }); }
  console.log(bad ? `${bad} failed` : 'all passed'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
