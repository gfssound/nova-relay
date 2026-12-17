/* Dec 16 (Ferris: "add a simulation option in connection ... test stream deck setup but don't have my Nova with me"):
   Setup › Connection offers "Simulated Nova"; connecting to it reads its setup like a real Nova's, the header says
   Simulated Nova, and REC/STOP, takes, tone, names to transmitters and the receivers work through the API (what the
   Stream Deck uses). Meanwhile the saved setup, take-file details and remembered port are left alone, and closing it
   puts the remote's Nova values back. Auto-connect never picks it. */
const { spawn } = require('child_process'); const { chromium } = require('playwright'); const http = require('http'); const fs = require('fs'); const path = require('path');
const DIR = __dirname, ROOT = path.join(DIR, '..'); const sleep = ms => new Promise(r => setTimeout(r, ms));
const PORT = 8291;
const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { } res({ code: r.statusCode, j }); }); }).on('error', rej));
let bad = 0; const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const kids = []; process.on('exit', () => kids.forEach(k => { try { k.kill(); } catch (_) {} }));
(async () => {
  const data = fs.mkdtempSync(path.join(DIR, 'simnova-'));
  const VERSION = (/const VERSION = "([^"]+)"/.exec(fs.readFileSync(path.join(ROOT, 'nova-remote/server.js'), 'utf8')) || [])[1];
  const names = Array(16).fill(''); names[0] = 'REAL ONE';
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ app: 'nova-remote', version: VERSION, saved: new Date().toISOString(), V: { 'track.name': names, 'scene.current': '42', 'take.current': '7' } }));
  fs.writeFileSync(path.join(data, 'take-files.json'), JSON.stringify({ 'REAL|0': { folder: 'REAL', file: '001', scene: '42', take: '7' } }));
  const takeFilesBefore = fs.readFileSync(path.join(data, 'take-files.json'), 'utf8');
  const srv = spawn('node', [path.join(ROOT, 'nova-remote/server.js'), '--port', String(PORT), '--no-open', '--data', data]); kids.push(srv);
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  await sleep(1200);
  const b = await chromium.launch(); const pg = await b.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.goto(`http://127.0.0.1:${PORT}/`); await pg.waitForFunction(() => cart.ready);
  await pg.evaluate(() => net.send({ t: 'ports' })); await sleep(600);
  const ports = await pg.evaluate(() => cart.ports.map(p => p.path + ' = ' + p.label));
  check(ports.some(p => /^simulated = Simulated Nova/.test(p)), `the port list offers Simulated Nova (${ports.slice(-1)})`);
  await sleep(3000);
  check(!(await get('/api/status')).j.sim && (await get('/api/status')).j.recorder === 'none', 'auto-connect does not pick the simulated Nova');

  await pg.evaluate(() => net.send({ t: 'serialOpen', path: 'simulated', baud: 38400, parity: 'odd', listen: false }));
  await pg.waitForFunction(() => cart.nova && cart.nova.connected && !cart.nova.loading && cart.nova.fw, null, { timeout: 20000 }).catch(() => {});
  await sleep(1500);
  const nv = await pg.evaluate(() => cart.nova);
  check(nv.connected && nv.sim && nv.fw === 529 && !nv.loading, `connected to the simulated Nova and its setup is read (fw ${nv.fw}, sim ${nv.sim}, connected ${nv.connected}, loading ${nv.loading} ${nv.loadPct})`);
  const lt = await pg.evaluate(() => document.getElementById('linkText').textContent); check(/Simulated Nova/.test(lt), `the header says Simulated Nova (${lt})`);
  let st = (await get('/api/status')).j;
  check(st.sim === true && st.recorder === 'nova' && st.tracks[0].name === '' && st.armedCount === 8, `/api/status: sim, its own blank names, 8 tracks armed (${st.tracks[0].name}, ${st.armedCount})`);
  check(/^\d\d:\d\d:\d\d/.test(st.tc) && st.volts > 13 && st.driveLeft > 0 && st.primaryFreeGB > 0, `timecode, battery, drive time and free space stream (${st.tc}, ${st.volts} V, ${st.driveLeft} s, ${st.primaryFreeGB} GB)`);
  check((nv.feat || {}).transport && (nv.feat || {}).txnames && (nv.feat || {}).mrxfreq, `it answers caps? like a 5.29 Nova (${JSON.stringify(nv.feat)})`);
  let meters = -120; for (let i = 0; i < 15; i++) { meters = Math.max(meters, ...(await get('/api/meters')).j.tracks.slice(0, 8)); await sleep(100); }
  check(meters > -60, `track meters move (loudest ${meters} dB)`);

  /* transport through the API, as the Stream Deck does */
  await get('/api/rec'); await sleep(900);
  st = (await get('/api/status')).j;
  check(st.recording && st.scene === '1' && st.take === '1', `REC: recording ${st.scene}/${st.take}`);
  await sleep(1200);
  await get('/api/stop'); await sleep(900);
  st = (await get('/api/status')).j;
  const hist = await pg.evaluate(() => (get('metadata.history') || []).filter(Boolean).map(r => `${r.scene}/${r.take}`));
  check(!st.recording && hist[0] === '1/1', `STOP: stopped and the take list shows 1/1 (${hist})`);
  await get('/api/take/up'); await sleep(600);
  await get('/api/rec'); await sleep(900);
  st = (await get('/api/status')).j;
  check(st.recording && st.take === '3', `Take +1 then REC records take 3 (${st.scene}/${st.take})`);
  await get('/api/stop'); await sleep(700);
  const tone0 = (await get('/api/status')).j.tone; await get('/api/tone'); await sleep(500);
  check((await get('/api/status')).j.tone === !tone0, 'Tone toggles');
  check((await get('/api/txnames')).code === 200, '/api/txnames is accepted');

  /* receivers, while the Wireless page is open */
  await pg.evaluate(() => { set('ui.exp.wireless', [], 1); go('wireless'); }); await sleep(3500);
  const wx = await pg.evaluate(() => document.querySelector('.wx-grid') ? document.querySelector('.wx-grid').innerText : '');
  check(/TX 3/.test(wx) && /\d{3}\.\d/.test(wx), `the Wireless page shows its receivers (${wx.replace(/\s+/g, ' ').slice(0, 80)})`);

  /* nothing real changes */
  await pg.evaluate(() => set('track.name', [0], 'SIM NAME')); await sleep(1600);
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).V;
  check(saved['track.name'][0] === 'REAL ONE' && saved['scene.current'] === '42', `the saved setup keeps the real Nova's values (${saved['track.name'][0]}, scene ${saved['scene.current']})`);
  check(fs.readFileSync(path.join(data, 'take-files.json'), 'utf8') === takeFilesBefore, 'take-file details on disk are untouched');
  let link = {}; try { link = JSON.parse(fs.readFileSync(path.join(data, 'nova-link.json'), 'utf8')); } catch (_) { }
  check(link.port !== 'simulated' && !/sn000000/.test(link.model || ''), `the remembered port and Nova aren't the simulated one (${link.port}, ${link.model})`);
  check(!fs.readdirSync(data).some(f => /^serial-capture/.test(f)), 'no capture file is written');

  await pg.evaluate(() => net.send({ t: 'serialClose' })); await sleep(1200);
  const back = await pg.evaluate(() => ({ name: get('track.name', [0]), scene: get('scene.current'), sim: (cart.nova || {}).sim, conn: (cart.nova || {}).connected }));
  check(back.name === 'REAL ONE' && back.scene === '42' && !back.sim && !back.conn, `closing puts the real values back (${back.name}, scene ${back.scene})`);
  check(!errs.length, `no page errors ${errs.join(' | ')}`);
  await b.close(); srv.kill();
  if (process.env.SHOWLOG) console.log(log.slice(0, 6000));
  try { fs.rmSync(data, { recursive: true, force: true }); } catch (_) { }
  console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
