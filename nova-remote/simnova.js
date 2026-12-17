/*
 * Dec 16 (Ferris: "add a simulation option in connection ... test stream deck setup but don't have my Nova with me"):
 * a simulated Nova that Nova Relay talks to exactly as it talks to the real one, through the same messages, in place of
 * a serial port. It answers the hello, sends a factory-blank setup with "Loading 0%" ... "Loading 100%", then streams
 * meters, timecode, battery and drive time, and answers what Nova Relay sends: REC/STOP/PLAY (cEvent transport.*, or
 * the REC/STOP key codes), setting changes, take-list edits, jams, caps?, txnames.send, an empty cRequest, ZNet trim,
 * transmitter power and the receivers (cMODEBYTES, cCHANNEL).
 *
 * It behaves like a Nova1 on firmware 5.29 with the Nova Touch option (so it accepts a PC). It holds no example data:
 * track and preset names start blank, outputs are "Out 1" ... "Out 8", headphone presets "HP 1" ... "HP 12", and the
 * transmitters are "TX 1" ... "TX 8". It is not an Aria and never says it is one, so the Aria-only keys (faders, PFL,
 * input pages, Com/Slate learned buttons) stay unavailable, as they are on a direct cable.
 *
 * Message formats are the ones in nova.js and Zaxcom's docs (NotesForDevelopers 5.28, docs/nova-pc-protocol.md).
 */
"use strict";
const NOVA = require("./nova.js");

const FW = "5.29";
const MODEL = `NOVA1 v${FW} sn000000`;
const C = NOVA.CMD;

/* A row message: [id, type, ndims, dims..., nidx, idx..., then (index, value) pairs for the next dimension]. */
function rowMsg(id, type, dims, idx, pairs) {
  const b = [id & 0xff, id >> 8, type, dims.length, ...dims, idx.length, ...idx];
  for (const [i, v] of pairs) {
    if (type === 0) { if (!v) continue; b.push(i, ...Buffer.from(String(v), "latin1"), 0); }
    else { if (!v) continue; let x = Math.round(v); if (x < 0) x += 2 ** (8 * type); b.push(i); for (let k = 0; k < type; k++) b.push(Math.floor(x / 2 ** (8 * k)) & 0xff); }
  }
  return Buffer.from(b);
}
const valMsg = (id, type, value) => NOVA.encodeSetting({ id, type, value });
const textMsg = (id, s) => valMsg(id, 0, s);
/* A table (type 5): key\0value\0 ... ; idx = [] for a plain table, [n] for a row of a table list */
function tableMsg(id, dims, idx, obj) {
  const b = [id & 0xff, id >> 8, 5, dims.length, ...dims];
  if (dims.length) b.push(idx.length, ...idx);
  for (const [k, v] of Object.entries(obj || {})) b.push(...Buffer.from(String(k), "latin1"), 0, ...Buffer.from(String(v ?? ""), "latin1"), 0);
  return Buffer.from(b);
}
const pad2 = n => String(n).padStart(2, "0");
const hms = s => { s = Math.max(0, Math.floor(s)); return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor(s / 60) % 60)}:${pad2(s % 60)}`; };
const FPS = [24, 24, 25, 30, 30, 30, 30], FRN = ["23.98", "24", "25", "29.97NDF", "29.97DF", "30NDF", "30DF"];

class SimNova {
  /* onData(buf): bytes "from the Nova" for Nova Relay's parser. */
  constructor(onData) {
    this.onData = onData;
    this.parser = new NOVA.Parser(m => this.onMessage(m));
    this.pc = false; this.lastHello = 0; this.dumpT = null; this.closed = false;
    this.state = "STOPPED"; this.recStart = 0; this.tcOffset = 0;
    this.v = {
      tracks: Array.from({ length: 32 }, (_, i) => i < 8 ? 1 : 0),   /* tracks 1-8 armed */
      trackNames: Array(16).fill(""), presetNames: Array(16).fill(""), notePresets: Array(10).fill(""),
      outNames: Array.from({ length: 8 }, (_, i) => `Out ${i + 1}`), outLevel: Array(6).fill(2),
      hpNames: Array.from({ length: 12 }, (_, i) => `HP ${i + 1}`), hpOn: Array(12).fill(1), hpPreset: 0,
      tone: 0, framerate: 0, zid: Array.from({ length: 22 }, (_, i) => i >= 14 ? i - 13 : 0),
      scene: "1", take: "", sceneNext: "", takeNext: "1", note: "", noteNext: "",
      folder: "SIM", segment: 0
    };
    this.history = new Map();   /* serial -> {scene, take, note} */
    this.drive = 9 * 3600 + 25 * 60; this.volts = 15.2;
    this.rx = { until: 0, lastQl: 0, lastSub: 0, freq: [5580, 5640, 5702, 5765, 5830, 5891, 5953, 6012], pwr: Array(8).fill(0), trim: Array(8).fill(98) };
    this.talk = Array.from({ length: 16 }, () => ({ on: false, until: 0, base: -30, syl: 0 }));
    this.t0 = Date.now();
    this.timer = setInterval(() => this.tick(), 50);
  }
  /* ---- the "port" Nova Relay writes to and closes ---- */
  write(buf) { if (!this.closed) setImmediate(() => this.parser.push(Buffer.from(buf))); return true; }
  close() { this.closed = true; clearInterval(this.timer); clearTimeout(this.dumpT); }
  send(cmd, data) { if (!this.closed) this.onData(NOVA.frame(cmd, data)); }
  sendTo(cmd, data, src) { if (!this.closed) this.onData(NOVA.frameTo(cmd, data, src, 0)); }
  set(id, data) { this.send(C.SETTING, data); }

  /* ---- what the Nova sends a new computer ---- */
  setup() {
    const v = this.v, out = [];
    out.push(rowMsg(3, 1, [32], [], v.tracks.map((x, i) => [i, x])));
    out.push(valMsg(5, 1, v.tone));
    out.push(rowMsg(7, 0, [16], [], v.trackNames.map((x, i) => [i, x])));
    out.push(rowMsg(21, 0, [8], [], v.outNames.map((x, i) => [i, x])));
    out.push(valMsg(41, 1, v.hpPreset));
    out.push(rowMsg(42, 0, [12], [], v.hpNames.map((x, i) => [i, x])));
    out.push(rowMsg(44, 1, [12], [], v.hpOn.map((x, i) => [i, x])));
    out.push(tableMsg(58, [10], [], {}));   /* the take list, cleared, then its rows */
    for (const [s, r] of [...this.history.entries()].sort((a, b) => a[0] - b[0]).slice(-10)) out.push(tableMsg(58, [10], [s], r));
    out.push(textMsg(59, v.scene), textMsg(60, v.sceneNext), textMsg(62, v.take), textMsg(63, v.takeNext), textMsg(65, v.note), textMsg(66, v.noteNext));
    out.push(rowMsg(67, 0, [10], [], v.notePresets.map((x, i) => [i, x])));
    out.push(rowMsg(78, 1, [22], [], v.zid.map((x, i) => [i, x])));
    out.push(rowMsg(100, 0, [16], [], v.presetNames.map((x, i) => [i, x])));
    out.push(valMsg(104, 1, v.framerate));
    out.push(textMsg(132, String(v.segment).padStart(3, "0")), textMsg(133, String(v.segment).padStart(3, "0")), textMsg(134, v.folder));
    out.push(rowMsg(165, 1, [6], [], v.outLevel.map((x, i) => [i, x])));
    /* the rest at factory values (a real Nova sends 150 or so; Nova Relay asks again when it gets fewer than 30) */
    for (const id of [1, 2, 9, 34, 57, 102, 103, 105, 106, 107, 117, 136, 137, 138, 141]) out.push(valMsg(id, 1, 0));
    out.push(valMsg(4, 1, -18), valMsg(6, 1, 8), valMsg(159, 1, 8), textMsg(61, ""), textMsg(64, ""));
    for (const id of [70, 71, 76]) out.push(rowMsg(id, 1, [22], [], []));
    return out;
  }
  dump() {
    clearTimeout(this.dumpT);
    const msgs = this.setup(), steps = [];
    msgs.forEach((m, i) => { const pct = Math.floor(i * 10 / msgs.length) * 10; if (!steps.length || steps[steps.length - 1].pct !== pct) steps.push({ pct, msgs: [] }); steps[steps.length - 1].msgs.push(m); });
    steps.push({ pct: 100, msgs: [] });
    let k = 0;
    const next = () => {
      if (this.closed || !this.pc) return;
      const s = steps[k++]; if (!s) { this.set(145, textMsg(145, this.statusText())); return; }
      this.set(145, textMsg(145, `Loading ${s.pct}%`));
      for (const m of s.msgs) this.set(m[0] | (m[1] << 8), m);
      this.dumpT = setTimeout(next, 120);
    };
    next();
  }
  statusText() { return `[Pri: ${(118.4 - (Date.now() - this.t0) / 3.6e6).toFixed(1)}GB free :: Mirror = OFF]`; }

  /* ---- what Nova Relay sends ---- */
  onMessage(m) {
    const d = m.data;
    switch (m.cmd) {
      case C.HELLO: {
        const t = d.toString("latin1");
        if (!/^PCnova/.test(t)) return;
        this.lastHello = Date.now();
        /* a computer it hasn't been talking to (or one that went quiet for 3.5 s) gets the whole setup, as a real Nova */
        if (!this.pc) { this.pc = true; this.send(C.HELLO, Buffer.from(MODEL + "\0", "latin1")); this.dumpT = setTimeout(() => this.dump(), 300); }
        return;
      }
      case C.REQUEST: if (!d.length && this.pc) this.dump(); return;
      case C.ACTION: return this.event(d.toString("latin1").replace(/\0[\s\S]*$/, ""));
      case C.BUTTON: if (d.length >= 2 && d[1] === 0x00) { if (d[0] === 0x80) this.record(); else if (d[0] === 0x81) this.stop(); } return;
      case C.SETTING: return this.setting(NOVA.decodeSetting(d));
      case C.STATUS: return this.status(d);
      case NOVA.RX.MODEBYTES: this.rx.until = Date.now() + 3000; return;
      case NOVA.RX.CHANNEL: {
        const r = m.data.length >= 8 ? [m.data.readInt32LE(0), m.data.readInt32LE(4)] : null, rcv = Math.min(3, m.dst || 0);
        if (r) for (let s = 0; s < 2; s++) if (r[s] >= 4700 && r[s] <= 8499) this.rx.freq[rcv * 2 + s] = r[s];
        return;
      }
    }
  }
  event(t) {
    if (t === "caps?") return this.send(C.ACTION, Buffer.from("caps:transport,outnames,outlevel,txnames,mrx\0", "latin1"));
    if (t === "transport.rec" || t === "mp3.rec") return this.record();
    if (t === "transport.stop" || t === "mp3.stop") return this.stop();
    if (t === "transport.play") return;   /* nothing to play back */
    if (t === "jam.time") { this.tcOffset = 0; return; }
    if (t === "jam.tc") { this.tcOffset = -this.todSecs(); return; }
  }
  setting(dec) {
    if (!dec || dec.empty) return;
    const v = this.v, one = (arr, conv = x => x) => {
      if (dec.kind === "value" && dec.idx.length === 1 && dec.idx[0] < arr.length) arr[dec.idx[0]] = conv(dec.raw);
      else if (dec.kind === "row") { arr.fill(conv(dec.type === 0 ? "" : 0)); for (const [i, x] of dec.pairs || []) if (i < arr.length) arr[i] = conv(x); }
    };
    switch (dec.id) {
      case 3: return one(v.tracks);
      case 5: if (dec.kind === "value") v.tone = dec.raw; return;
      case 7: return one(v.trackNames, String);
      case 21: return one(v.outNames, String);
      case 41: if (dec.kind === "value") v.hpPreset = dec.raw; return;
      case 42: return one(v.hpNames, String);
      case 44: return one(v.hpOn);
      case 58: if (dec.kind === "table" && dec.idx.length) {   /* a take-list edit: the Nova takes it and sends the row back */
          const s = dec.idx[0], r = { take: dec.table.take ?? "", scene: dec.table.scene ?? "", note: dec.table.note ?? "" };
          if (s === v.segment - 1 && this.state === "RECORDING") { v.scene = r.scene; v.take = r.take; v.note = r.note; }
          this.history.set(s, r); this.set(58, tableMsg(58, [10], [s], r));
        } return;
      case 59: if (dec.kind === "value") v.scene = String(dec.raw); return;
      case 60: if (dec.kind === "value") v.sceneNext = String(dec.raw); return;
      case 62: if (dec.kind === "value") v.take = String(dec.raw); return;
      case 63: if (dec.kind === "value") v.takeNext = String(dec.raw); return;
      case 65: if (dec.kind === "value") v.note = String(dec.raw); return;
      case 66: if (dec.kind === "value") v.noteNext = String(dec.raw); return;
      case 67: return one(v.notePresets, String);
      case 78: return one(v.zid);
      case 100: return one(v.presetNames, String);
      case 104: if (dec.kind === "value") v.framerate = dec.raw; return;
      case 165: return one(v.outLevel);
    }
  }
  /* cQRXTX: ZNet trim (81 01 <ch> 00 <v>) and transmitter power (98 01 <unit> 00 <s>); answered in the Nova's own forms */
  status(d) {
    const chOf = rx => rx === 0 ? 12 : rx;
    if (d[0] === 0x81 && d.length >= 5) {
      const rx = d[2] === 12 ? 0 : d[2]; if (rx >= 0 && rx < 8) { this.rx.trim[rx] = d[4]; this.send(C.STATUS, Buffer.from([0x81, 0x01, d[2], 0x00, d[4]])); }
    } else if (d[0] === 0x98 && d.length >= 5 && d[2] === 0) {
      const s = d[4]; for (let rx = 0; rx < 8; rx++) { this.rx.pwr[rx] = s; this.send(C.STATUS, Buffer.from([0x03, 0x01, chOf(rx), 0x00, s])); }
    }
  }
  /* ---- transport ---- */
  record() {
    if (this.state === "RECORDING" || !this.pc) return;
    const v = this.v;
    if (v.sceneNext) { v.scene = v.sceneNext; v.sceneNext = ""; }
    v.take = v.takeNext || String((parseInt(v.take, 10) || 0) + 1); v.takeNext = "";
    v.note = v.noteNext; v.noteNext = "";
    v.segment += 1; this.state = "RECORDING"; this.recStart = Date.now();
    const seg = String(v.segment).padStart(3, "0");
    this.set(161, tableMsg(161, [], [], { foldername: v.folder, segnum: seg, scene: v.scene, take: v.take, mode: "1" }));
    this.set(162, tableMsg(162, [], [], { foldername: v.folder, segnum: String(v.segment), scene: v.scene, take: v.take, note: v.note, tc: this.tcText(), ub: "00000000", fr: FRN[v.framerate] || "23.98", mode: "1" }));
    this.send(C.EVENT, Buffer.from("mp3.record", "latin1"));
    this.set(132, textMsg(132, seg)); this.set(133, textMsg(133, seg));
    this.set(59, textMsg(59, v.scene)); this.set(62, textMsg(62, v.take)); this.set(65, textMsg(65, v.note));
    this.set(60, textMsg(60, "")); this.set(63, textMsg(63, "")); this.set(66, textMsg(66, ""));
    this.send(C.STATUS, Buffer.from([0x88, 0x01, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
  }
  stop() {
    if (this.state !== "RECORDING") return;
    const v = this.v, s = v.segment - 1, r = { take: v.take, scene: v.scene, note: v.note };
    this.state = "STOPPED";
    this.send(C.EVENT, Buffer.from("mp3.stop", "latin1"));
    this.send(C.STATUS, Buffer.from([0x88, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    this.history.set(s, r); if (this.history.size > 10) this.history.delete(Math.min(...this.history.keys()));
    this.set(58, tableMsg(58, [10], [s], r));
    v.takeNext = String((parseInt(v.take, 10) || 0) + 1);
    this.set(63, textMsg(63, v.takeNext));
  }
  /* ---- the stream ---- */
  todSecs() { const d = new Date(); return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000; }
  tcParts() {
    const fps = FPS[this.v.framerate] || 24, t = ((this.todSecs() + this.tcOffset) % 86400 + 86400) % 86400;
    return [Math.floor(t / 3600), Math.floor(t / 60) % 60, Math.floor(t) % 60, Math.floor((t % 1) * fps)];
  }
  tcText() { const [h, m, s, f] = this.tcParts(); return `${pad2(h)}:${pad2(m)}:${pad2(s)}:${pad2(f)}`; }
  level(i, now, room) {
    const st = this.talk[i];
    if (now > st.until) { st.on = Math.random() < (st.on ? 0.35 : 0.5); st.until = now + (st.on ? 900 + Math.random() * 2600 : 600 + Math.random() * 2400); st.base = -24 + Math.random() * 12; }
    st.syl += 0.05 * (5 + Math.random() * 3);
    return st.on ? st.base + 9 * Math.abs(Math.sin(st.syl * Math.PI)) - 6 + Math.random() * 4 : room + Math.random() * 5;
  }
  tick() {
    if (this.closed) return;
    const now = Date.now();
    if (this.pc && now - this.lastHello > 3500) { this.pc = false; clearTimeout(this.dumpT); }
    if (!this.pc) return;
    const n = Math.floor((now - this.t0) / 50), byte = db => db <= -100 ? 0 : Math.max(1, Math.min(255, Math.round(255 + db)));
    /* tracks 1-8 carry the eight receivers (talking), 9-16 are quiet */
    const trk = Array.from({ length: 16 }, (_, i) => i < 8 ? this.level(i, now, i < 2 ? -46 : -58) : -120);
    const ma = Buffer.alloc(17); for (let i = 0; i < 8; i++) ma[i] = byte(trk[i] + 2);
    this.send(C.METERS_A, ma);
    this.send(C.TRACK_METERS, Buffer.from(trk.map(byte)));
    this.send(C.OUT_METERS, Buffer.from([byte(Math.max(trk[0], trk[1]) - 2), byte(Math.max(trk[0], trk[1]) - 2), byte(trk[2] - 4), byte(trk[3] - 4), 0, 0]));
    if (n % 2 === 0) { const [h, m, s, f] = this.tcParts(), d = new Date(); this.send(C.TIMECODE, Buffer.from([0x04, h, m, s, f, 0, d.getMonth() + 1, d.getDate(), d.getFullYear() % 100, 0, 1])); }
    if (n % 20 === 0) {
      if (this.state === "RECORDING") this.drive = Math.max(0, this.drive - 1);
      this.volts = Math.max(13.1, 15.2 - (now - this.t0) / 3.6e6 * 0.4);
      this.set(142, textMsg(142, `B ${this.volts.toFixed(1)}V`));
      this.set(143, textMsg(143, hms(this.drive)));
      this.set(144, textMsg(144, hms(this.state === "RECORDING" ? (now - this.recStart) / 1000 : 0)));
    }
    if (n % 100 === 50) this.set(145, textMsg(145, this.statusText()));
    if (n % 40 === 0) this.send(C.HELLO, Buffer.from(MODEL + "\0", "latin1"));
    if (now < this.rx.until) this.receivers(now, trk);
  }
  /* the Nova's own receivers (5.26+), only while Nova Relay keeps asking */
  receivers(now, trk) {
    const r = this.rx;
    if (now - r.lastQl >= 200) {
      r.lastQl = now;
      for (let m = 0; m < 4; m++) {
        const b = Buffer.alloc(18), a = trk[m * 2], c = trk[m * 2 + 1], au = x => (Math.max(-100, Math.min(20, Math.round(x + 20))) & 0xff);
        b[0] = 70 - (m * 7) + Math.floor(Math.random() * 4); b[1] = 64 - (m * 5) + Math.floor(Math.random() * 4);
        b[2] = b[4] = au(a); b[7] = b[8] = au(c); b[3] = 1 | 0x40 | 0x80; b[5] = 1 | 0x80;
        b[6] = (12 - m * 2) | ((11 - m * 2) << 4);
        b.writeUInt16LE(r.freq[m * 2], 12); b.writeUInt16LE(r.freq[m * 2 + 1], 14);
        const tr = this.state === "RECORDING" ? 3 : 1; b[16] = tr | (tr << 2);
        this.sendTo(NOVA.RX.QUICKLEVELS, b, m);
      }
    }
    if (now - r.lastSub >= 1000) {
      r.lastSub = now;
      for (let m = 0; m < 4; m++) {
        const out = Buffer.alloc(104);
        for (let s = 0; s < 2; s++) { const id = m * 2 + s + 1; out[s * 52 + 23] = id; Buffer.from(`TX_${id}`.padEnd(15, "_"), "latin1").copy(out, s * 52 + 24); }
        this.sendTo(NOVA.RX.SUBCH, out, m);
      }
    }
  }
}

module.exports = { SimNova, MODEL, FW, SIM_PATH: "simulated" };
