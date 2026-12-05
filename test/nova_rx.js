/* Dec 3 (Ferris: "add the Nova receivers to that same wireless tab"): a fake Nova on firmware 5.26 forwarding two MRX
   modules (fake_nova523.py FW=5.26 RX=1). Checks: nothing is asked before a device wants the Wireless page; then
   cMODEBYTES about once a second; the page gets RX 1-4 with names, battery, RF, record state; a frequency goes out
   as cCHANNEL to the right receiver; AES/RX input changes use the Nova's own numbers on 5.24+ (and +10 on 5.23). */
const { spawn } = require('child_process'); const { chromium } = require('playwright'); const http = require('http'); const fs = require('fs'); const path = require('path');
const DIR = __dirname, ROOT = path.join(DIR, '..'); const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = (port, p) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res(null); } }); }).on('error', rej));
const kids = []; process.on('exit', () => kids.forEach(k => { try { k.kill(); } catch (_) {} }));
let bad = 0; const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
async function run(fw, port, secs) {
  const out = path.join(DIR, `fakerx_${port}.txt`); try { fs.unlinkSync(out); } catch (_) {}
  const fake = spawn('python3', [path.join(DIR, 'fake_nova523.py'), path.join(ROOT, 'cap/direct1_conv.log'), out, String(secs + 5)], { env: { ...process.env, FW: fw, RX: '1', RXDROP: '14' } }); kids.push(fake);
  const pty = await new Promise(r => fake.stdout.once('data', d => r(String(d).trim())));
  const data = fs.mkdtempSync(path.join(DIR, 'nrrx-'));
  const srv = spawn('node', [path.join(ROOT, 'nova-remote/server.js'), '--port', String(port), '--no-open', '--data', data, '--no-auto']); kids.push(srv);
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  await sleep(1000);
  const b = await chromium.launch(); const pg = await b.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.goto(`http://127.0.0.1:${port}/`); await pg.waitForFunction(() => cart.ready);
  await pg.evaluate(() => { window.__rx = []; const on = onCart; onCart = m => { if (m.t === 'rx' || m.t === 'rxRefused') __rx.push(m); return on(m); }; });
  await pg.evaluate(pt => net.send({ t: 'serialOpen', path: pt, baud: 38400, parity: 'odd', listen: false }), pty);
  for (let i = 0; i < 30 && !(await get(port, '/api/status').then(s => s && s.tracks && s.tracks.some(t => t.name)).catch(() => false)); i++) await sleep(500);
  await sleep(2500);   /* settings read, version seen; Wireless page still off */
  const before = fs.readFileSync(out, 'utf8');
  check(!/receivers asked for/.test(before), `${fw}: nothing asked while no device shows the Wireless page`);
  /* an input change on RX 3 (input 16 in the Nova's 22-input order) */
  const trim0 = await pg.evaluate(() => get('input.trim.level', [16]));
  await pg.evaluate(t => set('input.trim.level', [16], t === 3 ? 4 : 3), trim0);
  await sleep(800);
  await pg.evaluate(() => { set('ui.exp.wireless', [], 1); });
  await sleep(5000);
  const st = await get(port, '/api/status');
  const msgs = await pg.evaluate(() => __rx.filter(m => m.t === 'rx'));
  const last = msgs[msgs.length - 1] || {};
  const nx = fs.readFileSync(out, 'utf8'), asks = (nx.match(/ 06 /g) || []).length;
  const trimFrame = (nx.split('\n').find(l => /AA \w\w \w\w 00 00 55 4C 00/.test(l)) || '');
  const tb = trimFrame.trim().split(' ').slice(1);   /* AA SUM LEN 00 00 55 | id lo id hi type ndims dims... nidx idx value */
  const idxAt = tb.length ? 6 + 4 + +('0x' + tb[9]) + 1 : 0, wireIdx = tb.length ? parseInt(tb[idxAt], 16) : null;
  if (fw === '5.26') {
    check(/receivers asked for/.test(nx) && asks >= 3, `5.26: cMODEBYTES sent about once a second once the page wants it (${asks} so far)`);
    check(last.live === true && msgs.length > 5, `5.26: the page gets receiver data (${msgs.length} messages, live ${last.live})`);
    const ch = last.ch || [];
    check(ch[0] && ch[0].name === 'ANNA' && ch[1].name === 'MARCUS' && ch[2].name === 'DEV' && ch[3] && !ch[3].locked, `5.26: RX 1-4 = ANNA, MARCUS, DEV, no transmitter (${ch.slice(0, 4).map(c => c.name || '-').join(', ')})`);
    check(ch[2] && ch[2].bat === 20 && ch[2].rec === 3 && ch[0].bat === 80 && Math.abs(ch[0].freq - 554.3) < 0.01, `5.26: battery, record state, frequency (DEV ${ch[2] && ch[2].bat}% rec ${ch[2] && ch[2].rec}, ANNA ${ch[0] && ch[0].bat}% ${ch[0] && ch[0].freq} MHz)`);
    check(!ch[4].present && !ch[7].present, '5.26: RX 5-8 not present (no module there)');
    check(st.receivers[2].battery === 20 && st.receivers[2].txRec === 'record' && st.receivers[0].txName === 'ANNA', '5.26: /api/status receivers carry battery, record state, name');
    check(wireIdx === 16, `5.26: RX 3 trim goes out as input 16, the Nova's own number (sent ${wireIdx})`);
    await pg.evaluate(() => net.send({ t: 'rxFreq', ch: 2, mhz: 561.4 }));
    await pg.evaluate(() => net.send({ t: 'rxFreq', ch: 3, mhz: 900 }));
    await sleep(1200);
    const nx2 = fs.readFileSync(out, 'utf8'), refused = await pg.evaluate(() => __rx.filter(m => m.t === 'rxRefused'));
    check(!/cCHANNEL/.test(nx2), 'frequency: nothing sent to the Nova (read only for now: reported freeze on 5.26)');
    check(refused.length === 2 && refused.every(r => /on the Nova itself/.test(r.why)), `both frequency requests refused with the reason (${refused.map(r => r.why).join('; ')})`);
    const ui = await pg.evaluate(async () => { go('wireless'); await new Promise(r => setTimeout(r, 1200)); const tl = [...document.querySelectorAll('.wx-grid .wt')], look = { n: tl.length, mode: document.querySelector('.wx-grid').classList.contains('big') ? 'big' : 'compact', scale: tl.filter(t => t.querySelector('.xsc')).length, ten: tl.filter(t => t.querySelector('.tc10')).length };
      const b = document.querySelector('.wt .fq'); if (b) b.click(); await new Promise(r => setTimeout(r, 300));
      return { look, pop: !!document.querySelector('.wx-fp'), toast: [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | '), ro: document.querySelector('.wx').classList.contains('ro') }; });
    check(ui.look.n === 8 && ui.look.scale === 8 && ui.look.ten === 8, `Wireless page: 8 tiles, each with the dB scale and the 10-minute tracker (${JSON.stringify(ui.look)})`);
    check(!ui.pop && /on the Nova itself/.test(ui.toast) && ui.ro, `tapping a frequency on the page says to change it on the Nova (${ui.toast})`);
  } else {
    check(!/receivers asked for/.test(nx), `${fw}: never asks a Nova older than 5.26 for receivers`);
    check(msgs.length > 0 && msgs.every(m => !m.live), `${fw}: the page hears there are no Nova receivers`);
    check(wireIdx === 26, `${fw}: RX 3 trim goes out as 26 (input + 10, the 5.18-5.23 numbering) (sent ${wireIdx})`);
  }
  check(errs.length === 0, `${fw}: no page errors ${errs.join('; ')}`);
  await b.close(); srv.kill(); fake.kill(); await sleep(300);
  fs.rmSync(data, { recursive: true, force: true }); try { fs.unlinkSync(out); } catch (_) {}
}
(async () => {
  await run('5.26', 8231, 40);
  await run('5.23', 8232, 30);
  console.log(bad ? `${bad} failed` : 'all passed'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
