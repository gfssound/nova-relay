/* Dec 7 (Ferris's photo: "Update not installed: getaddrinfo ENOTFOUND raw.githubusercontent.com"): the cart computer
   saw the update while it had internet, then lost it before Install. A: on the cart computer's own window the message
   says so in words. B: a device that still has internet downloads it and sends it over. GitHub = a local server on
   8338 that is stopped before Install; the device's own access = page.route. */
const { spawn, execFileSync } = require('child_process'); const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const DIR = __dirname, ROOT = path.join(DIR, '..'); const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; };
const W = fs.mkdtempSync(path.join(DIR, 'updn-')), PORT = 8332, URL0 = 'http://127.0.0.1:8338/updates/latest.json'; const http = require('http');
const FILES = ['README.md', 'nova.js', 'package.json', 'public', 'schema.json', 'server.js', 'deck', 'update.js', 'diag.js', 'simnova.js'];
function makeApp(dest, version, sign) {
  fs.mkdirSync(dest, { recursive: true }); for (const f of FILES) fs.cpSync(path.join(ROOT, 'nova-remote', f), path.join(dest, f), { recursive: true });
  const pj = JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf8')); pj.version = version; fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify(pj));
  const sv = path.join(dest, 'server.js'); fs.writeFileSync(sv, fs.readFileSync(sv, 'utf8').replace(/const VERSION = "[^"]+";/, `const VERSION = "${version}";`));
  const ix = path.join(dest, 'public', 'index.html'); if (fs.existsSync(ix)) fs.writeFileSync(ix, fs.readFileSync(ix, 'utf8').replace(/const PROTO_VERSION = "[^"]+";/, `const PROTO_VERSION = "${version}";`));
  if (sign) execFileSync('node', [path.join(ROOT, 'tools/sign_update.js'), dest], { stdio: 'pipe' });
  return dest;
}
const killAll = () => { try { execFileSync('pkill', ['-f', '--', `server.js --port ${PORT} `], { stdio: 'ignore' }); } catch (_) { } };
(async () => {
  const up = makeApp(path.join(W, 'up', 'app'), '0.6.11', true);
  const zip = path.join(W, 'u.zip'); execFileSync('zip', ['-qrX', zip, 'app'], { cwd: path.join(W, 'up') }); const zb = fs.readFileSync(zip);
  const latest = JSON.stringify({ version: '0.6.11', file: 'Nova-Relay-0.6.11-update.zip', sha256: crypto.createHash('sha256').update(zb).digest('hex'), size: zb.length, notes: ['Lost internet'] });
  for (const tryDevice of [false, true]) {
    killAll(); const base = makeApp(path.join(W, 'base' + tryDevice), '0.6.5', false), data = path.join(W, 'data' + tryDevice);
    const gh = http.createServer((q, r) => { if (q.url.startsWith('/updates/latest.json')) { r.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); r.end(latest); } else { r.writeHead(404); r.end(); } });
    await new Promise(r => gh.listen(8338, '127.0.0.1', r));
    spawn('node', [path.join(base, 'server.js'), '--port', String(PORT), '--no-open', '--no-auto', '--data', data], { env: { ...process.env, NOVA_UPDATE_URL: URL0 }, stdio: 'ignore' });
    await sleep(1000);
    const b = await chromium.launch(); const p = await b.newPage(); const toasts = [];
    const ev0 = p.evaluate.bind(p); p.evaluate = async (...a) => { await p.waitForFunction(() => typeof cart !== 'undefined' && cart.ready, null, { timeout: 20000 }).catch(() => {}); return ev0(...a); };
    await p.goto(`http://127.0.0.1:${PORT}/`); await p.waitForFunction(() => typeof cart !== 'undefined' && cart.ready && cart.update);
    await p.evaluate(() => { const t0 = window.toast; window.__t = []; window.toast = (m, ...r) => { window.__t.push(String(m)); return t0(m, ...r); }; setupSec = 'updates'; go('setup'); }); await sleep(300);
    await p.click('text=Check now');
    await p.waitForFunction(() => updState().available, null, { timeout: 15000 }).catch(() => { });
    check(await p.evaluate(() => !cart.update.offline && updState().available && !updState().viaDevice), (tryDevice ? 'B' : 'A') + ': the cart computer found 0.6.11 on GitHub itself');
    await new Promise(r => gh.close(r));   /* the cart computer loses its internet */
    if (tryDevice) {
      await p.route(/127\.0\.0\.1:8338\/updates\/latest\.json/, r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: latest }));
      await p.route(/127\.0\.0\.1:8338\/updates\/Nova-Relay-0\.6\.11-update\.zip/, r => r.fulfill({ status: 200, contentType: 'application/zip', headers: { 'Access-Control-Allow-Origin': '*' }, body: zb }));
    }
    await p.click('text=Install 0.6.11'); await p.click('text=Tap again: install 0.6.11');
    if (!tryDevice) {
      await p.waitForFunction(() => window.__t.some(t => /isn't on the internet/.test(t)), null, { timeout: 15000 }).catch(() => { });
      const t = await p.evaluate(() => window.__t.filter(t => /internet/.test(t)));
      console.log('     ' + JSON.stringify(t));
      check(t.some(x => /isn't on the internet right now/.test(x) && /Install From A File/.test(x)) && !t.some(x => /getaddrinfo|ENOTFOUND/.test(x) && !/\(/.test(x)), 'A: the message says the cart computer has no internet and what to do');
      check(await p.evaluate(() => cart.update.running) === '0.6.5', 'A: still on 0.6.5, nothing installed');
    } else {
      await p.waitForFunction(() => typeof cart !== 'undefined' && cart.update && cart.update.running === '0.6.11', null, { timeout: 30000 }).catch(() => { });
      check(await p.evaluate(() => cart.update && cart.update.running) === '0.6.11', 'B: this device downloaded it, sent it over, and the cart computer restarted into it');
    }
    await b.close();
  }
  killAll(); fs.rmSync(W, { recursive: true, force: true });
  console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); killAll(); process.exit(1); });
