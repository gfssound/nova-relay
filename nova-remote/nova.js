/*
 * Nova serial protocol: framing, setting messages and live data.
 *
 * Decoded independently from serial captures of a Nova + Aria-8 (Oct 2026) and matched against the
 * recorder's published settings table (schema.json). See the project notes for the evidence.
 *
 *   Message:  AA | SUM | LEN lo | LEN hi | 00 | CMD | DATA[LEN]
 *             SUM = (LEN lo + LEN hi + 00 + CMD + DATA...) & 0xFF
 *   Port:     38400 baud, 8 data bits, odd parity, 1 stop bit
 */
"use strict";

const SYNC = 0xAA;
const CMD = { METERS_A: 0x10, TRACK_METERS: 0x11, OUT_METERS: 0x12, TIMECODE: 0x16, TICK: 0x18,
  HELLO: 0x20, ENCODER: 0x21, FADER: 0x22, TRIM: 0x23, OUTKNOB: 0x24, BUTTON: 0x25,
  STATUS: 0x50, SCREEN: 0x52, REQUEST: 0x54, SETTING: 0x55, ACTION: 0x57, EVENT: 0x58, SOLOPFL: 0x75 };
/* ACTION (0x57): NovaTouch sends a plain name with no value, e.g. "jam.tc", "jam.ub", "jam.date", "jam.time" (capture Nov 1). */

function frame(cmd, data) {
  const d = Buffer.from(data);
  const body = Buffer.concat([Buffer.from([d.length & 0xff, (d.length >> 8) & 0xff, 0, cmd]), d]);
  let sum = 0; for (const b of body) sum = (sum + b) & 0xff;
  return Buffer.concat([Buffer.from([SYNC, sum]), body]);
}

/* Splits the incoming byte stream into checked messages. Bad checksums are skipped one byte at a time,
   so the parser resynchronises on the next AA. */
/* ---- receiver frames (Dec 3, from Zaxcom's docs/RX12-RX8-protocol.md and wxui/src/receivers.cpp, MIT) ----
   Commands below 0x10 and 0x66 are a receiver's. From firmware 5.26 the Nova forwards its own MRX modules' frames
   (source = receiver 0-3; receiver N feeds RX inputs 2N+1 and 2N+2) while the computer keeps asking with cMODEBYTES. */
const RX = { QUICKLEVELS: 0x00, SUBCH: 0x03, CHANNEL: 0x04, MODEBYTES: 0x06, SOFTVER: 0x0E, RXFORMAT: 0x66 };
const isRxCmd = c => c <= 0x0E || c === 0x66;
/* AA SUM LEN SRC DST CMD for a short frame to a given destination (the Nova reads the receiver from DST) */
function frameTo(cmd, data, src, dst) {
  const d = Buffer.from(data);
  const body = Buffer.concat([Buffer.from([d.length & 0xff, src & 0xff, dst & 0xff, cmd]), d]);
  let sum = 0; for (const b of body) sum = (sum + b) & 0xff;
  return Buffer.concat([Buffer.from([SYNC, sum]), body]);
}
/* QUICKLEVELS_BITS, 18 bytes: RF A, RF B, audio A left, flags A, audio A right, flags B, battery (A low nibble,
   B high), audio B left, audio B right, three error counts, frequency A and B (LE, 100 kHz units), transport
   (2 bits a side: 0 none, 1 stop, 2 play, 3 record), quality. Audio bytes: signed dB, 0 = -20 dBFS. Null = garbage. */
function decodeQuickLevels(b) {
  if (!b || b.length < 17) return null;
  const fmt = [b[3] & 0x0F, b[5] & 0x0F], freq = [b[12] | (b[13] << 8), b[14] | (b[15] << 8)], single = !!(b[5] & 0x10);
  if (fmt[0] > 10 || fmt[1] > 10 || freq[0] < 4500 || freq[0] > 12000 || (!single && (freq[1] < 4500 || freq[1] > 12000))) return null;
  const lock = [!!(b[3] & 0x40), !!(b[3] & 0x80)], db = x => ((x << 24) >> 24) - 20;
  const audio = [[db(b[2]), db(b[4])], [db(b[7]), db(b[8])]];
  return { single, sides: [0, 1].map(s => ({ rf: b[s], freq: freq[s], battery: s ? b[6] >> 4 : b[6] & 0x0F,
    locked: single ? lock[0] || lock[1] : lock[s], transport: (b[16] >> (2 * s)) & 3, level: Math.max(...audio[s]) })) };
}
/* SUBCH_INFO_BITS, 52 bytes a side: byte 23 the transmitter's unit number, 24-38 its name ('_' padding). Zeros while unlocked. */
function decodeSubch(b) {
  const out = [];
  for (let s = 0; s < 2 && (s + 1) * 52 <= b.length; s++) {
    const p = b.subarray(s * 52, s * 52 + 52); let name = "";
    for (let k = 24; k < 39 && p[k]; k++) name += p[k] >= 32 && p[k] < 127 ? String.fromCharCode(p[k]) : "?";
    out.push({ txId: p[23], txName: name.replace(/_/g, " ").trim() });
  }
  return out;
}
/* cCHANNEL: frequencies A and B as LE int32 in 100 kHz units, -1 = leave that side alone */
function channelPayload(side, freq) {
  const d = Buffer.alloc(8); d.writeInt32LE(side ? -1 : freq, 0); d.writeInt32LE(side ? freq : -1, 4); return d;
}
/* cMODEBYTES: [1, quick-levels interval, cSUBCH interval, 0] in 4 ms ticks (the Nova keeps them at 200 ms / 1 s or slower) */
const modeBytes = (quickMs, subMs) => Buffer.from([1, Math.min(255, Math.max(4, Math.round(quickMs / 4))), Math.min(255, Math.max(4, Math.round(subMs / 4))), 0]);

class Parser {
  constructor(onMessage) { this.buf = Buffer.alloc(0); this.onMessage = onMessage; this.bad = 0; }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
    let i = 0; const b = this.buf;
    while (i < b.length) {
      if (b[i] !== SYNC) { i++; this.bad++; continue; }
      if (b.length - i < 6) break;
      /* Dec 3 (Zaxcom's NovaRemote 0.94.0): the header is AA SUM LEN SRC DST CMD. Nova traffic has SRC 0, so reading
         LEN as 16 bits has always worked; receiver frames the Nova forwards (firmware 5.26+) carry the receiver number
         in SRC, so for those commands LEN is one byte. */
      const rxCmd = isRxCmd(b[i + 5]);
      const len = rxCmd ? b[i + 2] : b[i + 2] | (b[i + 3] << 8);
      if (len > 4096) { i++; this.bad++; continue; }
      if (b.length - i < 6 + len) break;
      let sum = 0; for (let j = i + 2; j < i + 6 + len; j++) sum = (sum + b[j]) & 0xff;
      if (sum !== b[i + 1]) { i++; this.bad++; continue; }
      const msg = { cmd: b[i + 5], data: Buffer.from(b.subarray(i + 6, i + 6 + len)), src: b[i + 3], dst: b[i + 4] };
      i += 6 + len;
      try { this.onMessage(msg); } catch (e) { console.error("Nova message handler:", e); }
    }
    this.buf = this.buf.subarray(i);
    if (this.buf.length > 65536) this.buf = Buffer.alloc(0);
  }
}

/* ---- settings (CMD 55) ----
   ID lo | ID hi | type | ndims | dim sizes... | nidx | indices... | value
   type: 0 = text, 1 / 2 / 4 = number of that many bytes (little-endian), 5 = table of key\0value\0 pairs.
   nidx == ndims  -> one element; the value follows (numbers may have trailing zero bytes dropped).
   nidx <  ndims  -> the rest of the array below those indices: sparse (index, value) pairs for the
                     non-zero entries of the next dimension; no pairs means all zero. */
function readText(buf, at) { let e = at; while (e < buf.length && buf[e] !== 0) e++; return [buf.subarray(at, e).toString("latin1"), e + 1]; }
function readNum(buf, at, width) { let v = 0; for (let k = 0; k < width; k++) v += (buf[at + k] || 0) * 2 ** (8 * k); return v; }

function decodeSetting(data) {
  if (data.length < 2) return null;
  const id = data[0] | (data[1] << 8);
  if (data.length < 4) return { id, empty: true };
  const type = data[2], ndims = data[3];
  let p = 4;
  const dims = []; for (let k = 0; k < ndims; k++) dims.push(data[p++]);
  if (p > data.length) return null;
  let nidx = 0; const idx = [];
  if (ndims > 0) { nidx = data[p++] ?? 0; for (let k = 0; k < nidx; k++) idx.push(data[p++]); }
  const out = { id, type, dims, idx };
  if (type === 5) {
    const table = {}; const keys = [];
    while (p < data.length) { const [k, p2] = readText(data, p); if (!k && p2 >= data.length) break; const [v, p3] = readText(data, p2); table[k] = v; keys.push(k); p = p3; }
    out.kind = ndims > 0 && nidx < ndims ? "clear" : "table"; out.table = table; out.keys = keys;
    return out;
  }
  if (ndims === 0 || nidx === ndims) {
    out.kind = "value";
    out.raw = type === 0 ? readText(data, p)[0] : readNum(data, p, type);
    out.rawBytes = data.length - p;
    return out;
  }
  out.kind = "row";
  out.pairs = [];
  if (type === 0) { while (p < data.length) { const i = data[p++]; const [t, p2] = readText(data, p); out.pairs.push([i, t]); p = p2; } }
  else { const w = type || 1; while (p + 1 <= data.length) { const i = data[p++]; out.pairs.push([i, readNum(data, p, w)]); p += w; } }
  return out;
}

/* Builds a setting message the way NovaTouch does: an indexed 0 is sent as no bytes, other numbers use the
   setting's full width (1, 2 or 4 bytes), text is null-terminated. */
function encodeSetting({ id, type, dims = [], idx = [], value }) {
  const head = [id & 0xff, (id >> 8) & 0xff, type, dims.length, ...dims];
  if (dims.length) head.push(idx.length, ...idx);
  let val;
  if (type === 0) val = [...Buffer.from(String(value ?? ""), "latin1"), 0];
  else {
    const w = type; let v = Math.round(+value || 0);
    if (v < 0) v += 2 ** (8 * w);
    val = []; for (let k = 0; k < w; k++) val.push(Math.floor(v / 2 ** (8 * k)) & 0xff);
    if (dims.length && v === 0) val = [];          // indexed zero: no bytes
  }
  return Buffer.from([...head, ...val]);
}

/* ---- live data ---- */
const meterDb = b => b === 0 ? -120 : b - 255;           // 1 dB per step, FF = 0 dBFS, 00 = silence
function decodeTimecode(d) {                               // 00 hh mm ss ff xx MM DD YY 00 01
  if (d.length < 5) return null;
  return { h: d[1], m: d[2], s: d[3], f: d[4], date: d.length >= 9 ? { month: d[6], day: d[7], year: 2000 + d[8] } : null };
}
const hms = t => { const m = String(t || "").match(/(\d+):(\d+):(\d+)/); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; };

module.exports = { SYNC, CMD, frame, Parser, decodeSetting, encodeSetting, meterDb, decodeTimecode, hms, RX, isRxCmd, frameTo, decodeQuickLevels, decodeSubch, channelPayload, modeBytes };
