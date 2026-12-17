/* Dec 16 (Ferris: "Why do rec and stop disappear when I try to add them to a multi action button?" -> "Allow, act on
   press"): REC and STOP are allowed in Multi Actions, where Stream Deck presses and releases at once, so there they act
   on the press with no hold. On their own keys the holds stay. Run against the simulated Nova. */
const { spawn } = require('child_process'); const http = require('http'), crypto = require('crypto'); const fs = require('fs'); const path = require('path');
const DIR = __dirname, ROOT = path.join(DIR, '..'); const sleep = ms => new Promise(r => setTimeout(r, ms));
const PLUG = path.join(ROOT, 'streamdeck/com.gfssound.novaremote.sdPlugin'), PORT = 8292;
let bad = 0; const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const kids = []; process.on('exit', () => kids.forEach(k => { try { k.kill(); } catch (_) {} }));
const api = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res({}); } }); }).on('error', rej));
function fakeStreamDeck() {
  const srv = http.createServer(); const ev = { msgs: [], sock: null };
  srv.on('upgrade', (req, sock) => {
    const acc = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
    ev.sock = sock; let buf = Buffer.alloc(0);
    sock.on('data', d => { buf = Buffer.concat([buf, d]);
      for (;;) { if (buf.length < 2) return; let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (!(buf[1] & 0x80)) throw new Error('client frames must be masked');
        const mk = buf.slice(off, off + 4); off += 4; if (buf.length < off + len) return;
        const p = Buffer.from(buf.slice(off, off + len)); for (let i = 0; i < p.length; i++) p[i] ^= mk[i & 3];
        buf = buf.slice(off + len); if ((buf[0] & 0x0f) === 8) return; ev.msgs.push(JSON.parse(p.toString())); } });
  });
  ev.send = o => { const p = Buffer.from(JSON.stringify(o)); const n = p.length;
    const h = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); return b; })();
    ev.sock.write(Buffer.concat([h, p])); };
  return new Promise(r => srv.listen(0, '127.0.0.1', () => { ev.port = srv.address().port; ev.close = () => srv.close(); r(ev); }));
}

(async () => {
  const man = JSON.parse(fs.readFileSync(path.join(PLUG, 'manifest.json'), 'utf8')), act = n => man.Actions.find(a => a.UUID.endsWith('.' + n));
  check(act('rec').SupportedInMultiActions !== false && act('stop').SupportedInMultiActions !== false, 'REC and STOP may go in a Multi Action');
  check(act('slate').SupportedInMultiActions === false && act('com').SupportedInMultiActions === false, 'Slate and Com (held while talking) stay out');
  const data = fs.mkdtempSync(path.join(DIR, 'sdmulti-'));
  const srv = spawn('node', [path.join(ROOT, 'nova-remote/server.js'), '--port', String(PORT), '--no-open', '--no-auto', '--data', data]); kids.push(srv);
  await sleep(1000);
  /* connect the simulated Nova from the page, as Setup › Connection does */
  const b = await require('playwright').chromium.launch(); const pg = await b.newPage();
  await pg.goto(`http://127.0.0.1:${PORT}/`); await pg.waitForFunction(() => cart.ready);
  await pg.evaluate(() => net.send({ t: 'serialOpen', path: 'simulated', baud: 38400, parity: 'odd', listen: false }));
  for (let i = 0; i < 40 && !((await api('/api/status')).recorder === 'nova'); i++) await sleep(250);
  await sleep(3000);
  check((await api('/api/status')).sim === true, 'the simulated Nova is connected');

  const sd = await fakeStreamDeck();
  const plug = spawn('node', [path.join(PLUG, 'bin/plugin.js'), '-port', String(sd.port), '-pluginUUID', 'P', '-registerEvent', 'registerPlugin', '-info', '{}']); kids.push(plug);
  await sleep(600);
  sd.send({ event: 'didReceiveGlobalSettings', payload: { settings: { address: '127.0.0.1:' + PORT } } });
  sd.send({ event: 'willAppear', action: 'com.gfssound.novaremote.rec', context: 'mr', device: 'D', payload: { settings: {}, isInMultiAction: true } });
  sd.send({ event: 'willAppear', action: 'com.gfssound.novaremote.stop', context: 'ms', device: 'D', payload: { settings: {}, isInMultiAction: true } });
  sd.send({ event: 'willAppear', action: 'com.gfssound.novaremote.rec', context: 'kr', device: 'D', payload: { settings: {}, coordinates: { column: 0, row: 0 } } });
  sd.send({ event: 'willAppear', action: 'com.gfssound.novaremote.stop', context: 'ks', device: 'D', payload: { settings: {}, coordinates: { column: 1, row: 0 } } });
  await sleep(1500);
  const tap = async ctx => { sd.send({ event: 'keyDown', action: '', context: ctx, payload: { isInMultiAction: ctx[0] === 'm' } }); sd.send({ event: 'keyUp', action: '', context: ctx, payload: { isInMultiAction: ctx[0] === 'm' } }); await sleep(1200); };
  await tap('kr'); check(!(await api('/api/status')).recording, 'a tap on an ordinary REC key still does nothing (hold needed)');
  await tap('mr'); check((await api('/api/status')).recording, 'REC in a Multi Action starts recording on the press');
  await tap('ks'); check((await api('/api/status')).recording, 'a tap on an ordinary STOP key while recording still does nothing');
  await tap('ms'); check(!(await api('/api/status')).recording, 'STOP in a Multi Action stops on the press');
  plug.kill(); sd.close(); await b.close(); srv.kill();
  try { fs.rmSync(data, { recursive: true, force: true }); } catch (_) { }
  console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
