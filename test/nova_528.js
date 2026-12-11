/* Dec 9 (Zaxcom's "Nova Notes For Developers", firmware 5.28): a fake Nova on 5.28 and one on 5.26.
   5.28: caps? asked once the settings are read and its answer reaches the page; REC/STOP/PLAY go as cEvent
   transport.* (not the Aria's key codes); a renamed output goes out as setting 21; an output level as setting 165;
   /api/txnames sends cEvent txnames.send; Reload from Nova sends an empty cRequest and the settings come again;
   track names are cut at 16 and headphone names at 6; a receiver frequency is refused (5.26-5.28 can crash).
   5.29: the same, and a receiver frequency goes out (cCHANNEL).
   5.26: none of that: REC is the Aria key code, /api/txnames and /api/play are refused, no caps?, frequency refused. */
const { spawn } = require('child_process'); const { chromium } = require('playwright'); const http = require('http'); const fs = require('fs'); const path = require('path');
const DIR = __dirname, ROOT = path.join(DIR, '..'); const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = (port, p) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { } res({ code: r.statusCode, j }); }); }).on('error', rej));
const kids = []; process.on('exit', () => kids.forEach(k => { try { k.kill(); } catch (_) {} }));
let bad = 0; const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const NOVA = require(path.join(ROOT, 'nova-remote/nova.js'));
/* frames the computer sent, from the fake's log: "t AA SUM LEN SRC DST CMD data…" (notes start with '#') */
const sent = file => fs.readFileSync(file, 'utf8').split('\n').filter(l => / AA /.test(' ' + l) && !/#/.test(l)).map(l => { const b = l.trim().split(' ').slice(1).map(x => parseInt(x, 16)); return { cmd: b[5], data: Buffer.from(b.slice(6)) }; });
const text = f => f.data.toString('latin1').split('\0')[0];
async function run(fw, port) {
  const out = path.join(DIR, `fake528_${port}.txt`); try { fs.unlinkSync(out); } catch (_) {}
  const fake = spawn('python3', [path.join(DIR, 'fake_nova523.py'), path.join(ROOT, 'cap/direct1_conv.log'), out, '75'], { env: { ...process.env, FW: fw, RX: '1' } }); kids.push(fake);
  const pty = await new Promise(r => fake.stdout.once('data', d => r(String(d).trim())));
  const data = fs.mkdtempSync(path.join(DIR, 'nr528-'));
  const srv = spawn('node', [path.join(ROOT, 'nova-remote/server.js'), '--port', String(port), '--no-open', '--data', data, '--no-auto']); kids.push(srv);
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  await sleep(1000);
  const b = await chromium.launch(); const pg = await b.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.goto(`http://127.0.0.1:${port}/`); await pg.waitForFunction(() => cart.ready);
  await pg.evaluate(() => { window.__t = []; const t0 = window.toast; window.toast = (m, ...r) => { __t.push(String(m)); return t0(m, ...r); }; });
  await pg.evaluate(pt => net.send({ t: 'serialOpen', path: pt, baud: 38400, parity: 'odd', listen: false }), pty);
  await pg.waitForFunction(() => cart.nova && cart.nova.connected && !cart.nova.loading && cart.nova.fw, null, { timeout: 40000 }).catch(() => {});
  await sleep(2500);
  const feat = await pg.evaluate(() => (cart.nova || {}).feat || {});
  const hello = (sent(out).find(f => f.cmd === 0x20) || { data: Buffer.alloc(0) }); const helloT = text(hello);
  if (fw !== '5.26') {
    check(/^PCnovaT-0\.\d+\.\d+#01\.01$/.test(helloT) && !/0\.92\.03/.test(helloT), `${fw}: hello is PCnovaT with Relay's own version (${helloT})`);
    check(sent(out).some(f => f.cmd === 0x57 && text(f) === 'caps?'), `${fw}: caps? asked after the settings were read`);
    check(feat.transport && feat.outnames && feat.outlevel && feat.txnames && !!feat.mrxfreq === (fw === '5.29'), `${fw}: the page knows what this Nova can do (${JSON.stringify(feat)})`);
  } else {
    check(!sent(out).some(f => f.cmd === 0x57 && text(f) === 'caps?'), '5.26: no caps? (firmware before 5.28 doesn\'t answer)');
    check(feat.mrx && !feat.transport && !feat.txnames && !feat.outlevel, `5.26: only the receivers (${JSON.stringify(feat)})`);
  }
  /* transport */
  const n0 = sent(out).length;
  await get(port, '/api/rec'); await sleep(1200);
  const st1 = (await get(port, '/api/status')).j;
  await get(port, '/api/stop'); await sleep(1200);
  const tr = sent(out).slice(n0);
  if (fw !== '5.26') {
    check(tr.some(f => f.cmd === 0x57 && text(f) === 'transport.rec') && tr.some(f => f.cmd === 0x57 && text(f) === 'transport.stop') && !tr.some(f => f.cmd === 0x25), `${fw}: REC and STOP go as cEvent transport.rec / transport.stop, no Aria key codes`);
    check(st1 && st1.recording, `${fw}: the Nova reports recording after transport.rec`);
    const pl = await get(port, '/api/play'); await sleep(500);
    check(pl.code === 200 && sent(out).some(f => f.cmd === 0x57 && text(f) === 'transport.play'), `${fw}: /api/play sends transport.play`);
  } else {
    check(tr.some(f => f.cmd === 0x25 && f.data[0] === 0x80) && !tr.some(f => f.cmd === 0x57 && /^transport/.test(text(f))), '5.26: REC is the Aria key code (cKey 80), no transport cEvent');
    const pl = await get(port, '/api/play');
    check(pl.code === 409, `5.26: /api/play refused (${pl.code} ${pl.j && pl.j.error})`);
  }
  /* names, output name and level */
  const n1 = sent(out).length;
  await pg.evaluate(() => { set('track.name', [2], 'ABCDEFGHIJKLMNOPQRSTU'); set('hpmix.names', [1], 'DIRECTOR'); setOutName(0, 'CAMERA A FEED'); });
  await pg.evaluate(() => set('output.level', [1], get('output.level', [1]) === 0 ? 2 : 0));
  await sleep(1500);
  const sets = sent(out).slice(n1).filter(f => f.cmd === 0x55).map(f => NOVA.decodeSetting(f.data)).filter(Boolean);
  const byId = id => sets.filter(d => d.id === id);
  const tn = byId(7).map(d => d.raw).find(v => typeof v === 'string'), hp = byId(42).map(d => d.raw).find(v => typeof v === 'string');
  check(tn === 'ABCDEFGHIJKLMNOP', `${fw}: a 21-letter track name goes out cut to 16 (${JSON.stringify(tn)})`);
  check(hp === 'DIRECT', `${fw}: a headphone preset name goes out cut to 6 (${JSON.stringify(hp)})`);
  if (fw !== '5.26') {
    const on = byId(21).find(d => d.raw === 'CAMERA A FEED');
    check(on && on.idx[0] === 0, `${fw}: renamed OUT 1 goes out as setting 21 [0] (${JSON.stringify(byId(21).map(d => [d.idx, d.raw]))})`);
    const want = await pg.evaluate(() => get('output.level', [1])); const lv = byId(165).find(d => d.idx[0] === 1);
    check(lv && lv.raw === want, `${fw}: an OUT 2 level change goes out as setting 165 [1] (${JSON.stringify(byId(165).map(d => [d.idx, d.raw]))})`);
    const tx = await get(port, '/api/txnames'); await sleep(400);
    check(tx.code === 200 && sent(out).some(f => f.cmd === 0x57 && text(f) === 'txnames.send'), `${fw}: /api/txnames sends cEvent txnames.send`);
    await pg.evaluate(() => { go('names'); }); await sleep(400);
    const btn = await pg.$('text=Send Names to Transmitters');
    check(!!btn, `${fw}: Track Names shows Send Names to Transmitters`);
    await pg.evaluate(() => { selOut = 1; routeMode = 'outputs'; go('routing'); }); await sleep(400);
    check(await pg.evaluate(() => !!document.querySelector('[aria-label="OUT 2 level"] [aria-pressed="true"]')), `${fw}: Routing › Outputs shows the level, with the chosen level lit for OUT 2`);
    /* reload */
    const n2 = sent(out).length;
    await pg.evaluate(() => net.send({ t: 'novaReload' })); await sleep(3500);
    const nx = fs.readFileSync(out, 'utf8');
    check(sent(out).slice(n2).some(f => f.cmd === 0x54 && f.data.length === 0) && /empty cRequest: sending every setting again/.test(nx), `${fw}: Reload from Nova sends an empty cRequest and the Nova sends its settings again`);
    /* receiver frequency allowed */
    await pg.evaluate(() => set('ui.exp.wireless', [], 1)); await sleep(3000);
    await pg.evaluate(() => net.send({ t: 'rxFreq', ch: 2, mhz: 561.4 })); await sleep(1200);
    const sentCh = sent(out).some(f => f.cmd === 0x04);
    if (fw === '5.29') check(sentCh && /cCHANNEL to receiver 1/.test(fs.readFileSync(out, 'utf8')), '5.29: a receiver frequency change goes out (cCHANNEL)');
    else check(!sentCh && await pg.evaluate(() => __t.some(m => /5\.29/.test(m))), '5.28: a receiver frequency change is refused and no cCHANNEL is sent (5.26-5.28 can crash)');
  } else {
    check(!byId(21).length && !byId(165).length, '5.26: output name and level stay on the remote');
    const tx = await get(port, '/api/txnames');
    check(tx.code === 409 && /5\.28/.test((tx.j || {}).error || ''), `5.26: /api/txnames refused (${tx.j && tx.j.error})`);
    await pg.evaluate(() => { go('names'); }); await sleep(300);
    check(!(await pg.$('text=Send Names to Transmitters')), '5.26: no Send Names to Transmitters button');
  }
  check(!errs.length, `${fw}: no page errors ${errs.join(' | ')}`);
  await b.close(); srv.kill(); fake.kill();
  if (bad) console.log(log.split('\n').filter(l => /caps|transport|Nova link|refus|Not sent/i.test(l)).slice(-25).join('\n'));
}
(async () => {
  await run('5.28', 8271);
  await run('5.29', 8273);
  await run('5.26', 8272);
  console.log(bad ? `${bad} FAILED` : 'all passed'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
