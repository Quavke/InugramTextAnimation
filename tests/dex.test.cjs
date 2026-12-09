const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN_PATH = process.env.TEXT_ANIMATION_PLUGIN_PATH
  || path.join(__dirname, '..', 'dist', 'text_animation.inu.js');

const hasBuiltPlugin = fs.existsSync(PLUGIN_PATH);
if (!hasBuiltPlugin && process.env.REQUIRE_BUILT_DEX === '1') {
  throw new Error(`Built plugin not found at ${PLUGIN_PATH}. Run python3 scripts/build.py first.`);
}
const SKIP_REASON = hasBuiltPlugin
  ? false
  : `Built plugin not found at ${PLUGIN_PATH} (run python3 scripts/build.py first)`;

function extractDexBuffer() {
  const source = fs.readFileSync(PLUGIN_PATH, 'utf8');
  const m = source.match(/const DEX_BASE64 = '([A-Za-z0-9+/=]+)';/);
  assert.ok(m, `DEX_BASE64 must be present in ${PLUGIN_PATH}`);
  return Buffer.from(m[1], 'base64');
}

function readUleb128(buf, state) {
  let result = 0;
  let shift = 0;
  while (true) {
    const b = buf[state.off++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return result >>> 0;
    shift += 7;
  }
}

function readSleb128(buf, state) {
  let result = 0;
  let shift = 0;
  let b;
  do {
    b = buf[state.off++];
    result |= (b & 0x7f) << shift;
    shift += 7;
  } while (b & 0x80);
  if (shift < 32 && (b & 0x40)) result |= -(1 << shift);
  return result | 0;
}

function decodeMutf8(buf, off) {
  const s = { off };
  readUleb128(buf, s);
  let p = s.off;
  const units = [];
  while (buf[p] !== 0) {
    const b0 = buf[p++];
    if (b0 < 0x80) {
      units.push(b0);
    } else if ((b0 & 0xe0) === 0xc0) {
      const b1 = buf[p++];
      units.push(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else {
      const b1 = buf[p++];
      const b2 = buf[p++];
      units.push(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    }
  }
  return { str: String.fromCharCode(...units), units };
}

function adler32(buf) {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function parseAndVerifyDex(buf) {
  const magic = buf.subarray(0, 8).toString('ascii');
  assert.match(magic, /^dex\n03[5-9]\0$/, `Unexpected DEX magic: ${JSON.stringify(magic)}`);
  const fileSize = buf.readUInt32LE(32);
  const headerSize = buf.readUInt32LE(36);
  const endianTag = buf.readUInt32LE(40);
  assert.equal(fileSize, buf.length, 'DEX file_size must match buffer length');
  assert.equal(headerSize, 0x70);
  assert.equal(endianTag, 0x12345678);

  const storedAdler = buf.readUInt32LE(8);
  assert.equal(adler32(buf.subarray(12)), storedAdler, 'DEX Adler32 checksum must match');
  const storedSha1 = buf.subarray(12, 32);
  const calcSha1 = crypto.createHash('sha1').update(buf.subarray(32)).digest();
  assert.ok(storedSha1.equals(calcSha1), 'DEX SHA-1 signature must match');

  const strCount = buf.readUInt32LE(56);
  const strOff = buf.readUInt32LE(60);
  const typeCount = buf.readUInt32LE(64);
  const typeOff = buf.readUInt32LE(68);
  const protoCount = buf.readUInt32LE(72);
  const protoOff = buf.readUInt32LE(76);
  const fieldCount = buf.readUInt32LE(80);
  const fieldOff = buf.readUInt32LE(84);
  const methodCount = buf.readUInt32LE(88);
  const methodOff = buf.readUInt32LE(92);
  const classCount = buf.readUInt32LE(96);
  const classOff = buf.readUInt32LE(100);

  const strings = [];
  const strUnits = [];
  for (let i = 0; i < strCount; i++) {
    const off = buf.readUInt32LE(strOff + i * 4);
    const decoded = decodeMutf8(buf, off);
    strings.push(decoded.str);
    strUnits.push(decoded.units);
    if (i > 0) {
      const a = strUnits[i - 1];
      const b = strUnits[i];
      let cmp = 0;
      for (let k = 0; k < Math.min(a.length, b.length); k++) {
        if (a[k] !== b[k]) { cmp = a[k] - b[k]; break; }
      }
      if (cmp === 0) cmp = a.length - b.length;
      assert.ok(cmp < 0, `string_ids unsorted at ${i}`);
    }
  }

  const types = [];
  for (let i = 0; i < typeCount; i++) {
    const sIdx = buf.readUInt32LE(typeOff + i * 4);
    types.push(strings[sIdx]);
    if (i > 0) assert.ok(buf.readUInt32LE(typeOff + (i - 1) * 4) < sIdx, `type_ids unsorted at ${i}`);
  }

  function readTypeList(off) {
    if (!off) return [];
    assert.equal(off & 3, 0, 'type_list must be 4-byte aligned');
    const cnt = buf.readUInt32LE(off);
    const out = [];
    for (let i = 0; i < cnt; i++) out.push(buf.readUInt16LE(off + 4 + i * 2));
    return out;
  }

  const protos = [];
  for (let i = 0; i < protoCount; i++) {
    const sh = buf.readUInt32LE(protoOff + i * 12);
    const retIdx = buf.readUInt32LE(protoOff + i * 12 + 4);
    const pOff = buf.readUInt32LE(protoOff + i * 12 + 8);
    const paramIdxs = readTypeList(pOff);
    protos.push({
      shorty: strings[sh],
      ret: types[retIdx],
      retIdx,
      paramIdxs,
      params: paramIdxs.map(t => types[t]),
    });
  }

  const fields = [];
  for (let i = 0; i < fieldCount; i++) {
    const clsIdx = buf.readUInt16LE(fieldOff + i * 8);
    const tyIdx = buf.readUInt16LE(fieldOff + i * 8 + 2);
    const nameIdx = buf.readUInt32LE(fieldOff + i * 8 + 4);
    fields.push({ clsIdx, cls: types[clsIdx], tyIdx, ty: types[tyIdx], nameIdx, name: strings[nameIdx] });
    if (i > 0) {
      const p = fields[i - 1];
      const ok = p.clsIdx < clsIdx || (p.clsIdx === clsIdx && (p.nameIdx < nameIdx || (p.nameIdx === nameIdx && p.tyIdx < tyIdx)));
      assert.ok(ok, `field_ids unsorted at ${i}`);
    }
  }

  const methods = [];
  for (let i = 0; i < methodCount; i++) {
    const clsIdx = buf.readUInt16LE(methodOff + i * 8);
    const protoIdx = buf.readUInt16LE(methodOff + i * 8 + 2);
    const nameIdx = buf.readUInt32LE(methodOff + i * 8 + 4);
    methods.push({
      clsIdx,
      cls: types[clsIdx],
      protoIdx,
      proto: protos[protoIdx],
      nameIdx,
      name: strings[nameIdx],
    });
    if (i > 0) {
      const p = methods[i - 1];
      const ok = p.clsIdx < clsIdx || (p.clsIdx === clsIdx && (p.nameIdx < nameIdx || (p.nameIdx === nameIdx && p.protoIdx < protoIdx)));
      assert.ok(ok, `method_ids unsorted at ${i}`);
    }
  }

  function readCodeItem(off) {
    assert.equal(off & 3, 0, 'code_item must be 4-byte aligned');
    const regs = buf.readUInt16LE(off);
    const ins = buf.readUInt16LE(off + 2);
    const outs = buf.readUInt16LE(off + 4);
    const triesSize = buf.readUInt16LE(off + 6);
    const insnsSize = buf.readUInt32LE(off + 12);
    const insns = new Uint16Array(insnsSize);
    for (let i = 0; i < insnsSize; i++) insns[i] = buf.readUInt16LE(off + 16 + i * 2);
    let pos = off + 16 + insnsSize * 2;
    const tries = [];
    if (triesSize > 0) {
      if (insnsSize & 1) pos += 2;
      const triesOff = pos;
      const handlersBase = triesOff + triesSize * 8;
      let prevEnd = 0;
      for (let i = 0; i < triesSize; i++) {
        const startAddr = buf.readUInt32LE(triesOff + i * 8);
        const insnCount = buf.readUInt16LE(triesOff + i * 8 + 4);
        const handlerOff = buf.readUInt16LE(triesOff + i * 8 + 6);
        assert.ok(insnCount > 0 && startAddr >= prevEnd, 'tries must be sorted and non-overlapping');
        prevEnd = startAddr + insnCount;
        const st = { off: handlersBase + handlerOff };
        const size = readSleb128(buf, st);
        const pairs = [];
        for (let j = 0; j < Math.abs(size); j++) {
          const typeIdx = readUleb128(buf, st);
          const addr = readUleb128(buf, st);
          pairs.push({ type: types[typeIdx], addr });
        }
        const catchAllAddr = size <= 0 ? readUleb128(buf, st) : null;
        tries.push({ startAddr, endAddr: startAddr + insnCount, pairs, catchAllAddr });
      }
    }
    return { regs, ins, outs, insns, tries };
  }

  const classes = new Map();
  for (let i = 0; i < classCount; i++) {
    const base = classOff + i * 32;
    const clsDesc = types[buf.readUInt32LE(base)];
    const cdOff = buf.readUInt32LE(base + 24);
    const clsInfo = { desc: clsDesc, directMethods: new Map(), virtualMethods: new Map() };
    if (cdOff) {
      const st = { off: cdOff };
      const sfSize = readUleb128(buf, st);
      const ifSize = readUleb128(buf, st);
      const dmSize = readUleb128(buf, st);
      const vmSize = readUleb128(buf, st);
      for (let k = 0; k < sfSize + ifSize; k++) {
        readUleb128(buf, st);
        readUleb128(buf, st);
      }
      for (const [cnt, map] of [[dmSize, clsInfo.directMethods], [vmSize, clsInfo.virtualMethods]]) {
        let idx = 0;
        for (let k = 0; k < cnt; k++) {
          idx += readUleb128(buf, st);
          const acc = readUleb128(buf, st);
          const cOff = readUleb128(buf, st);
          const m = methods[idx];
          const key = `${m.name}(${m.proto.params.join('')})${m.proto.ret}`;
          map.set(key, {
            method: m,
            isStatic: Boolean(acc & 0x8),
            code: cOff ? readCodeItem(cOff) : null,
          });
        }
      }
    }
    classes.set(clsDesc, clsInfo);
  }

  return { strings, types, protos, fields, methods, classes };
}

function insnLength(insns, pc) {
  const w0 = insns[pc];
  const op = w0 & 0xff;
  if (op === 0x00) {
    if (w0 === 0x0100) return 4 + insns[pc + 1] * 2;
    if (w0 === 0x0200) return 2 + insns[pc + 1] * 4;
    if (w0 === 0x0300) {
      const w = insns[pc + 1];
      const sz = insns[pc + 2] | (insns[pc + 3] << 16);
      return 4 + Math.floor((sz * w + 1) / 2);
    }
    return 1;
  }
  if ([0x01, 0x04, 0x07, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x12, 0x1d, 0x1e, 0x21, 0x27, 0x28, 0x7b, 0x7c, 0x7d, 0x7e, 0x7f].includes(op) || (op >= 0x80 && op <= 0x8f) || (op >= 0xb0 && op <= 0xcf)) {
    return 1;
  }
  if ([0x03, 0x06, 0x09, 0x14, 0x17, 0x1b, 0x24, 0x25, 0x26, 0x2a, 0x2b, 0x2c, 0x6e, 0x6f, 0x70, 0x71, 0x72, 0x74, 0x75, 0x76, 0x77, 0x78].includes(op)) {
    return 3;
  }
  if (op === 0x18) return 5;
  return 2;
}

function createDalvikRuntime(dex, framework) {
  const dv = new DataView(new ArrayBuffer(4));
  const f32ToI32 = f => { dv.setFloat32(0, f, true); return dv.getInt32(0, true); };
  const i32ToF32 = i => { dv.setInt32(0, i | 0, true); return dv.getFloat32(0, true); };
  const f64View = new DataView(new ArrayBuffer(8));
  const f64ToWords = d => { f64View.setFloat64(0, d, true); return [f64View.getInt32(0, true), f64View.getInt32(4, true)]; };
  const wordsToF64 = (lo, hi) => { f64View.setInt32(0, lo | 0, true); f64View.setInt32(4, hi | 0, true); return f64View.getFloat64(0, true); };
  const s8 = v => (v << 24) >> 24;
  const s16 = v => (v << 16) >> 16;

  function findMethod(clsDesc, name, params, ret, isStatic) {
    const cls = dex.classes.get(clsDesc);
    if (!cls) return null;
    const key = `${name}(${params.join('')})${ret}`;
    const bag = isStatic ? cls.directMethods : (cls.virtualMethods.has(key) ? cls.virtualMethods : cls.directMethods);
    return bag.get(key) || null;
  }

  function decodeArg(typeDesc, regs, idx) {
    if (typeDesc === 'F') return { val: i32ToF32(regs[idx]), next: idx + 1 };
    if (typeDesc === 'Z') return { val: Boolean(regs[idx] | 0), next: idx + 1 };
    if (typeDesc === 'I' || typeDesc === 'S' || typeDesc === 'B' || typeDesc === 'C') return { val: regs[idx] | 0, next: idx + 1 };
    if (typeDesc === 'J') {
      const lo = BigInt(regs[idx] >>> 0);
      const hi = BigInt.asIntN(32, BigInt(regs[idx + 1] | 0));
      return { val: Number((hi << 32n) | lo), next: idx + 2 };
    }
    if (typeDesc === 'D') {
      return { val: wordsToF64(regs[idx], regs[idx + 1]), next: idx + 2 };
    }
    if (typeDesc.startsWith('L') || typeDesc.startsWith('[')) {
      return { val: regs[idx] === 0 ? null : regs[idx], next: idx + 1 };
    }
    return { val: regs[idx], next: idx + 1 };
  }

  function encodeVal(typeDesc, val) {
    if (typeDesc === 'F') return f32ToI32(val);
    if (typeDesc === 'Z') return val ? 1 : 0;
    if (typeDesc === 'C') return (typeof val === 'string' ? val.charCodeAt(0) : val) | 0;
    if (typeDesc === 'I' || typeDesc === 'S' || typeDesc === 'B') return val | 0;
    if (typeDesc === 'D') return f64ToWords(val);
    if (typeDesc === 'J') {
      const b = BigInt(Math.trunc(val));
      return [Number(b & 0xffffffffn) | 0, Number((b >> 32n) & 0xffffffffn) | 0];
    }
    return val ?? null;
  }

  function invokeMethod(clsDesc, name, params, ret, isStatic, argVals) {
    const dexClassInit = findMethod(clsDesc, '<clinit>', [], 'V', true);
    if (dexClassInit && dexClassInit.code && !dexClassInit.__clinitRan) {
      dexClassInit.__clinitRan = true;
      execCode(dexClassInit, []);
    }
    const dexMethod = findMethod(clsDesc, name, params, ret, isStatic);
    if (dexMethod && dexMethod.code) {
      return execCode(dexMethod, argVals);
    }
    if (isStatic) {
      const handler = framework.get(clsDesc);
      assert.ok(handler, `Missing DEX/framework class for ${clsDesc}.${name}`);
      const fn = handler.staticMethods?.[name];
      assert.equal(typeof fn, 'function', `Missing static method ${clsDesc}.${name}(${params.join('')})${ret}`);
      return fn(...argVals);
    }
    const recv = argVals[0];
    const fn = recv && recv[name];
    assert.equal(typeof fn, 'function', `Missing virtual method ${clsDesc}.${name}(${params.join('')})${ret}`);
    return fn.apply(recv, argVals.slice(1));
  }

  function execCode(methodEntry, argVals) {
    const { regs: nRegs, ins, insns, tries } = methodEntry.code;
    const regs = new Array(nRegs).fill(0);
    const readLong = idx => (BigInt.asIntN(32, BigInt(regs[idx + 1] | 0)) << 32n) | BigInt(regs[idx] >>> 0);
    const writeLong = (idx, b) => {
      regs[idx] = Number(b & 0xffffffffn) | 0;
      regs[idx + 1] = Number((b >> 32n) & 0xffffffffn) | 0;
    };
    const readDouble = idx => wordsToF64(regs[idx], regs[idx + 1]);
    const writeDouble = (idx, val) => {
      const [lo, hi] = f64ToWords(val);
      regs[idx] = lo;
      regs[idx + 1] = hi;
    };
    const toInt32Sat = x => {
      if (Number.isNaN(x)) return 0;
      if (x >= 2147483647) return 2147483647;
      if (x <= -2147483648) return -2147483648;
      return Math.trunc(x) | 0;
    };
    const toInt64Sat = x => {
      if (Number.isNaN(x)) return 0n;
      if (x >= 9223372036854775808) return 9223372036854775807n;
      if (x <= -9223372036854775808) return -9223372036854775808n;
      return BigInt(Math.trunc(x));
    };
    const decodeFieldRead = (op, fld, v) => {
      if (fld.ty === 'F') return f32ToI32(v);
      if (fld.ty === 'Z' || op === 0x55 || op === 0x63) return v ? 1 : 0;
      if (fld.ty === 'B' || op === 0x56 || op === 0x64) return s8(v);
      if (fld.ty === 'C' || op === 0x57 || op === 0x65) return (typeof v === 'string' ? v.charCodeAt(0) : v) & 0xffff;
      if (fld.ty === 'S' || op === 0x58 || op === 0x66) return s16(v);
      return v;
    };
    const encodeFieldWrite = (op, fld, raw) => {
      if (fld.ty === 'F') return i32ToF32(raw);
      if (fld.ty === 'Z' || op === 0x5c || op === 0x6a) return Boolean(raw & 1);
      if (fld.ty === 'B' || op === 0x5d || op === 0x6b) return s8(raw);
      if (fld.ty === 'C' || op === 0x5e || op === 0x6c) return raw & 0xffff;
      if (fld.ty === 'S' || op === 0x5f || op === 0x6d) return s16(raw);
      return raw;
    };
    const execBinOp = (kind, d, a, b) => {
      if (kind <= 10) {
        const ia = regs[a] | 0;
        const ib = regs[b] | 0;
        switch (kind) {
          case 0: regs[d] = (ia + ib) | 0; break;
          case 1: regs[d] = (ia - ib) | 0; break;
          case 2: regs[d] = Math.imul(ia, ib); break;
          case 3: regs[d] = Math.trunc(ia / ib) | 0; break;
          case 4: regs[d] = (ia % ib) | 0; break;
          case 5: regs[d] = ia & ib; break;
          case 6: regs[d] = ia | ib; break;
          case 7: regs[d] = ia ^ ib; break;
          case 8: regs[d] = ia << (ib & 31); break;
          case 9: regs[d] = ia >> (ib & 31); break;
          case 10: regs[d] = (ia >>> (ib & 31)) | 0; break;
        }
      } else if (kind <= 21) {
        const la = readLong(a);
        if (kind >= 19) {
          const sh = BigInt(regs[b] & 63);
          if (kind === 19) writeLong(d, la << sh);
          else if (kind === 20) writeLong(d, la >> sh);
          else writeLong(d, BigInt.asUintN(64, la) >> sh);
        } else {
          const lb = readLong(b);
          switch (kind) {
            case 11: writeLong(d, la + lb); break;
            case 12: writeLong(d, la - lb); break;
            case 13: writeLong(d, la * lb); break;
            case 14: writeLong(d, la / lb); break;
            case 15: writeLong(d, la % lb); break;
            case 16: writeLong(d, la & lb); break;
            case 17: writeLong(d, la | lb); break;
            case 18: writeLong(d, la ^ lb); break;
          }
        }
      } else if (kind <= 26) {
        const fa = i32ToF32(regs[a]);
        const fb = i32ToF32(regs[b]);
        const rVal = kind === 22 ? fa + fb : (kind === 23 ? fa - fb : (kind === 24 ? fa * fb : (kind === 25 ? fa / fb : fa % fb)));
        regs[d] = f32ToI32(rVal);
      } else {
        const da = readDouble(a);
        const db = readDouble(b);
        const rVal = kind === 27 ? da + db : (kind === 28 ? da - db : (kind === 29 ? da * db : (kind === 30 ? da / db : da % db)));
        writeDouble(d, rVal);
      }
    };
    const execLitOp = (subOp, d, s, lit) => {
      const ia = regs[s] | 0;
      switch (subOp) {
        case 0: regs[d] = (ia + lit) | 0; break;
        case 1: regs[d] = (lit - ia) | 0; break;
        case 2: regs[d] = Math.imul(ia, lit); break;
        case 3: regs[d] = Math.trunc(ia / lit) | 0; break;
        case 4: regs[d] = (ia % lit) | 0; break;
        case 5: regs[d] = ia & lit; break;
        case 6: regs[d] = ia | lit; break;
        case 7: regs[d] = ia ^ lit; break;
        case 8: regs[d] = ia << (lit & 31); break;
        case 9: regs[d] = ia >> (lit & 31); break;
        case 10: regs[d] = (ia >>> (lit & 31)) | 0; break;
      }
    };

    const readS32 = idx => (insns[idx] | (insns[idx + 1] << 16)) | 0;
    const readArgRegs = (isRange, w0, pc) => {
      if (isRange) {
        const cnt = (w0 >> 8) & 0xff;
        const start = insns[pc + 2];
        return Array.from({ length: cnt }, (_, i) => start + i);
      }
      const cnt = (w0 >> 12) & 0xf;
      const w2 = insns[pc + 2];
      return [w2 & 0xf, (w2 >> 4) & 0xf, (w2 >> 8) & 0xf, (w2 >> 12) & 0xf, (w0 >> 8) & 0xf].slice(0, cnt);
    };
    const paramDescs = methodEntry.method.proto.params;
    let r = nRegs - ins;
    let aIdx = 0;
    if (!methodEntry.isStatic) {
      regs[r++] = argVals[aIdx++];
    }
    for (const p of paramDescs) {
      if (p === 'J') {
        writeLong(r, BigInt(Math.trunc(argVals[aIdx++])));
        r += 2;
      } else if (p === 'D') {
        writeDouble(r, argVals[aIdx++]);
        r += 2;
      } else {
        regs[r++] = encodeVal(p, argVals[aIdx++]);
      }
    }

    let pc = 0;
    let lastResult = null;
    let lastException = null;
    let steps = 0;

    while (true) {
      assert.ok(++steps < 200000, `Infinite loop guard in ${methodEntry.method.cls}.${methodEntry.method.name}`);
      const w0 = insns[pc];
      const op = w0 & 0xff;
      const len = insnLength(insns, pc);
      const curPc = pc;
      try {
        if (op >= 0x90 && op <= 0xaf) {
          execBinOp(op - 0x90, (w0 >> 8) & 0xff, insns[pc + 1] & 0xff, (insns[pc + 1] >> 8) & 0xff);
          pc += len;
          continue;
        }
        if (op >= 0xb0 && op <= 0xcf) {
          const d = (w0 >> 8) & 0xf;
          execBinOp(op - 0xb0, d, d, (w0 >> 12) & 0xf);
          pc += len;
          continue;
        }
        if (op >= 0xd0 && op <= 0xd7) {
          execLitOp(op - 0xd0, (w0 >> 8) & 0xf, (w0 >> 12) & 0xf, s16(insns[pc + 1]));
          pc += len;
          continue;
        }
        if (op >= 0xd8 && op <= 0xe2) {
          execLitOp(op - 0xd8, (w0 >> 8) & 0xff, insns[pc + 1] & 0xff, s8(insns[pc + 1] >> 8));
          pc += len;
          continue;
        }
        switch (op) {
          case 0x00: pc += len; break;
          case 0x01: case 0x07: regs[(w0 >> 8) & 0xf] = regs[(w0 >> 12) & 0xf]; pc += len; break;
          case 0x02: case 0x08: regs[(w0 >> 8) & 0xff] = regs[insns[pc + 1]]; pc += len; break;
          case 0x03: case 0x09: regs[insns[pc + 1]] = regs[insns[pc + 2]]; pc += len; break;
          case 0x04: case 0x05: case 0x06: {
            const d = op === 0x04 ? ((w0 >> 8) & 0xf) : (op === 0x06 ? insns[pc + 1] : ((w0 >> 8) & 0xff));
            const s = op === 0x04 ? ((w0 >> 12) & 0xf) : (op === 0x06 ? insns[pc + 2] : insns[pc + 1]);
            const lo = regs[s];
            const hi = regs[s + 1];
            regs[d] = lo;
            regs[d + 1] = hi;
            pc += len;
            break;
          }
          case 0x0a: case 0x0c: regs[(w0 >> 8) & 0xff] = lastResult; pc += len; break;
          case 0x0b: {
            const d = (w0 >> 8) & 0xff;
            regs[d] = lastResult[0];
            regs[d + 1] = lastResult[1];
            pc += len;
            break;
          }
          case 0x0d: regs[(w0 >> 8) & 0xff] = lastException; pc += len; break;
          case 0x0e: return undefined;
          case 0x0f: {
            const rVal = regs[(w0 >> 8) & 0xff];
            const ret = methodEntry.method.proto.ret;
            if (ret === 'Z') return Boolean(rVal);
            if (ret === 'F') return i32ToF32(rVal);
            return rVal | 0;
          }
          case 0x10: {
            const r = (w0 >> 8) & 0xff;
            return methodEntry.method.proto.ret === 'D' ? readDouble(r) : Number(readLong(r));
          }
          case 0x11: return regs[(w0 >> 8) & 0xff];
          case 0x12: regs[(w0 >> 8) & 0xf] = ((w0 >> 12) << 28) >> 28; pc += len; break;
          case 0x13: regs[(w0 >> 8) & 0xff] = s16(insns[pc + 1]); pc += len; break;
          case 0x14: regs[(w0 >> 8) & 0xff] = (insns[pc + 1] | (insns[pc + 2] << 16)) | 0; pc += len; break;
          case 0x15: regs[(w0 >> 8) & 0xff] = (insns[pc + 1] << 16) | 0; pc += len; break;
          case 0x16: writeLong((w0 >> 8) & 0xff, BigInt(s16(insns[pc + 1]))); pc += len; break;
          case 0x17: writeLong((w0 >> 8) & 0xff, BigInt((insns[pc + 1] | (insns[pc + 2] << 16)) | 0)); pc += len; break;
          case 0x18: {
            const d = (w0 >> 8) & 0xff;
            regs[d] = (insns[pc + 1] | (insns[pc + 2] << 16)) | 0;
            regs[d + 1] = (insns[pc + 3] | (insns[pc + 4] << 16)) | 0;
            pc += len;
            break;
          }
          case 0x19: {
            const d = (w0 >> 8) & 0xff;
            regs[d] = 0;
            regs[d + 1] = (insns[pc + 1] << 16) | 0;
            pc += len;
            break;
          }
          case 0x1a: regs[(w0 >> 8) & 0xff] = dex.strings[insns[pc + 1]]; pc += len; break;
          case 0x1b: regs[(w0 >> 8) & 0xff] = dex.strings[(insns[pc + 1] | (insns[pc + 2] << 16)) >>> 0]; pc += len; break;
          case 0x1c: regs[(w0 >> 8) & 0xff] = framework.get(dex.types[insns[pc + 1]])?.clsToken ?? dex.types[insns[pc + 1]]; pc += len; break;
          case 0x1d: case 0x1e: pc += len; break;
          case 0x1f: {
            const reg = (w0 >> 8) & 0xff;
            const targetDesc = dex.types[insns[pc + 1]];
            const val = regs[reg];
            if (val !== null && val !== 0) {
              const cls = framework.get(targetDesc)?.clsToken;
              if (cls && cls.isInstance && !cls.isInstance(val)) throw new TypeError(`ClassCastException to ${targetDesc}`);
            }
            pc += len;
            break;
          }
          case 0x20: {
            const d = (w0 >> 8) & 0xf;
            const s = (w0 >> 12) & 0xf;
            const targetDesc = dex.types[insns[pc + 1]];
            const val = regs[s];
            const cls = framework.get(targetDesc)?.clsToken;
            regs[d] = val && val !== 0 && cls && cls.isInstance(val) ? 1 : 0;
            pc += len;
            break;
          }
          case 0x21: regs[(w0 >> 8) & 0xf] = regs[(w0 >> 12) & 0xf].length; pc += len; break;
          case 0x22: {
            const d = (w0 >> 8) & 0xff;
            const desc = dex.types[insns[pc + 1]];
            const entry = framework.get(desc);
            assert.ok(entry && entry.ctor, `No ctor for ${desc}`);
            regs[d] = { __uninit: entry.ctor };
            pc += len;
            break;
          }
          case 0x23: {
            const d = (w0 >> 8) & 0xf;
            const l = (w0 >> 12) & 0xf;
            regs[d] = new Array(regs[l] | 0).fill(0);
            pc += len;
            break;
          }
          case 0x24: case 0x25: {
            lastResult = readArgRegs(op === 0x25, w0, pc).map(idx => regs[idx]);
            pc += len;
            break;
          }
          case 0x26: {
            const arr = regs[(w0 >> 8) & 0xff];
            const p = pc + readS32(pc + 1);
            assert.equal(insns[p], 0x0300, 'Expected fill-array-data payload');
            const width = insns[p + 1];
            const size = readS32(p + 2) >>> 0;
            const base = p + 4;
            for (let i = 0; i < size; i++) {
              if (width === 1) {
                const u = insns[base + (i >> 1)];
                arr[i] = s8((i & 1) ? (u >> 8) : (u & 0xff));
              } else if (width === 2) {
                arr[i] = insns[base + i];
              } else if (width === 4) {
                arr[i] = readS32(base + i * 2);
              } else if (width === 8) {
                arr[i] = [readS32(base + i * 4), readS32(base + i * 4 + 2)];
              } else {
                throw new Error(`Unsupported fill-array-data element width ${width}`);
              }
            }
            pc += len;
            break;
          }
          case 0x27: throw regs[(w0 >> 8) & 0xff];
          case 0x28: pc += s8((w0 >> 8) & 0xff); break;
          case 0x29: pc += s16(insns[pc + 1]); break;
          case 0x2a: pc += readS32(pc + 1); break;
          case 0x2b: {
            const val = regs[(w0 >> 8) & 0xff] | 0;
            const p = pc + readS32(pc + 1);
            assert.equal(insns[p], 0x0100, 'Expected packed-switch payload');
            const size = insns[p + 1];
            const idx = val - readS32(p + 2);
            pc += idx >= 0 && idx < size ? readS32(p + 4 + idx * 2) : len;
            break;
          }
          case 0x2c: {
            const val = regs[(w0 >> 8) & 0xff] | 0;
            const p = pc + readS32(pc + 1);
            assert.equal(insns[p], 0x0200, 'Expected sparse-switch payload');
            const size = insns[p + 1];
            let nextPc = pc + len;
            for (let i = 0; i < size; i++) {
              if (readS32(p + 2 + i * 2) === val) {
                nextPc = pc + readS32(p + 2 + size * 2 + i * 2);
                break;
              }
            }
            pc = nextPc;
            break;
          }
          case 0x2d: case 0x2e: {
            const d = (w0 >> 8) & 0xff;
            const a = insns[pc + 1] & 0xff;
            const b = (insns[pc + 1] >> 8) & 0xff;
            const fa = i32ToF32(regs[a]);
            const fb = i32ToF32(regs[b]);
            if (Number.isNaN(fa) || Number.isNaN(fb)) regs[d] = op === 0x2d ? -1 : 1;
            else regs[d] = fa < fb ? -1 : (fa > fb ? 1 : 0);
            pc += len;
            break;
          }
          case 0x2f: case 0x30: {
            const d = (w0 >> 8) & 0xff;
            const a = insns[pc + 1] & 0xff;
            const b = (insns[pc + 1] >> 8) & 0xff;
            const da = readDouble(a);
            const db = readDouble(b);
            if (Number.isNaN(da) || Number.isNaN(db)) regs[d] = op === 0x2f ? -1 : 1;
            else regs[d] = da < db ? -1 : (da > db ? 1 : 0);
            pc += len;
            break;
          }
          case 0x31: {
            const d = (w0 >> 8) & 0xff;
            const a = insns[pc + 1] & 0xff;
            const b = (insns[pc + 1] >> 8) & 0xff;
            const la = readLong(a);
            const lb = readLong(b);
            regs[d] = la < lb ? -1 : (la > lb ? 1 : 0);
            pc += len;
            break;
          }
          case 0x32: case 0x33: case 0x34: case 0x35: case 0x36: case 0x37: {
            const a = regs[(w0 >> 8) & 0xf] | 0;
            const b = regs[(w0 >> 12) & 0xf] | 0;
            const taken = (op === 0x32 && a === b) || (op === 0x33 && a !== b) || (op === 0x34 && a < b)
              || (op === 0x35 && a >= b) || (op === 0x36 && a > b) || (op === 0x37 && a <= b);
            pc += taken ? s16(insns[pc + 1]) : len;
            break;
          }
          case 0x38: case 0x39: case 0x3a: case 0x3b: case 0x3c: case 0x3d: {
            const raw = regs[(w0 >> 8) & 0xff];
            const isObjZero = raw === null || raw === 0 || raw === false;
            const n = typeof raw === 'number' ? (raw | 0) : (isObjZero ? 0 : 1);
            const taken = (op === 0x38 && isObjZero) || (op === 0x39 && !isObjZero) || (op === 0x3a && n < 0)
              || (op === 0x3b && n >= 0) || (op === 0x3c && n > 0) || (op === 0x3d && n <= 0);
            pc += taken ? s16(insns[pc + 1]) : len;
            break;
          }
          case 0x44: case 0x46: case 0x47: case 0x48: case 0x49: case 0x4a: {
            const d = (w0 >> 8) & 0xff;
            const arr = regs[insns[pc + 1] & 0xff];
            const idx = regs[(insns[pc + 1] >> 8) & 0xff] | 0;
            const val = arr[idx];
            if (op === 0x47) regs[d] = val ? 1 : 0;
            else if (op === 0x48) regs[d] = s8(val);
            else if (op === 0x49) regs[d] = val & 0xffff;
            else if (op === 0x4a) regs[d] = s16(val);
            else regs[d] = val;
            pc += len;
            break;
          }
          case 0x45: {
            const d = (w0 >> 8) & 0xff;
            const arr = regs[insns[pc + 1] & 0xff];
            const idx = regs[(insns[pc + 1] >> 8) & 0xff] | 0;
            const val = arr[idx];
            if (Array.isArray(val)) {
              regs[d] = val[0];
              regs[d + 1] = val[1];
            } else {
              writeDouble(d, val || 0);
            }
            pc += len;
            break;
          }
          case 0x4b: case 0x4d: case 0x4e: case 0x4f: case 0x50: case 0x51: {
            const s = (w0 >> 8) & 0xff;
            const arr = regs[insns[pc + 1] & 0xff];
            const idx = regs[(insns[pc + 1] >> 8) & 0xff] | 0;
            const raw = regs[s];
            if (op === 0x4e) arr[idx] = raw & 1;
            else if (op === 0x4f) arr[idx] = s8(raw);
            else if (op === 0x50) arr[idx] = raw & 0xffff;
            else if (op === 0x51) arr[idx] = s16(raw);
            else arr[idx] = raw;
            pc += len;
            break;
          }
          case 0x4c: {
            const s = (w0 >> 8) & 0xff;
            const arr = regs[insns[pc + 1] & 0xff];
            const idx = regs[(insns[pc + 1] >> 8) & 0xff] | 0;
            arr[idx] = [regs[s], regs[s + 1]];
            pc += len;
            break;
          }
          case 0x52: case 0x54: case 0x55: case 0x56: case 0x57: case 0x58: {
            const d = (w0 >> 8) & 0xf;
            const obj = regs[(w0 >> 12) & 0xf];
            const fld = dex.fields[insns[pc + 1]];
            regs[d] = decodeFieldRead(op, fld, obj[fld.name]);
            pc += len;
            break;
          }
          case 0x53: {
            const d = (w0 >> 8) & 0xf;
            const obj = regs[(w0 >> 12) & 0xf];
            const fld = dex.fields[insns[pc + 1]];
            const v = obj[fld.name] ?? 0;
            if (fld.ty === 'D') writeDouble(d, v);
            else writeLong(d, BigInt(Math.trunc(v)));
            pc += len;
            break;
          }
          case 0x59: case 0x5b: case 0x5c: case 0x5d: case 0x5e: case 0x5f: {
            const s = (w0 >> 8) & 0xf;
            const obj = regs[(w0 >> 12) & 0xf];
            const fld = dex.fields[insns[pc + 1]];
            obj[fld.name] = encodeFieldWrite(op, fld, regs[s]);
            pc += len;
            break;
          }
          case 0x5a: {
            const s = (w0 >> 8) & 0xf;
            const obj = regs[(w0 >> 12) & 0xf];
            const fld = dex.fields[insns[pc + 1]];
            obj[fld.name] = fld.ty === 'D' ? readDouble(s) : Number(readLong(s));
            pc += len;
            break;
          }
          case 0x60: case 0x62: case 0x63: case 0x64: case 0x65: case 0x66: {
            const d = (w0 >> 8) & 0xff;
            const fld = dex.fields[insns[pc + 1]];
            const v = framework.get(fld.cls)?.staticFields?.[fld.name];
            regs[d] = decodeFieldRead(op, fld, v);
            pc += len;
            break;
          }
          case 0x61: {
            const d = (w0 >> 8) & 0xff;
            const fld = dex.fields[insns[pc + 1]];
            const v = framework.get(fld.cls)?.staticFields?.[fld.name] ?? 0;
            if (fld.ty === 'D') writeDouble(d, v);
            else writeLong(d, BigInt(Math.trunc(v)));
            pc += len;
            break;
          }
          case 0x67: case 0x69: case 0x6a: case 0x6b: case 0x6c: case 0x6d: {
            const s = (w0 >> 8) & 0xff;
            const fld = dex.fields[insns[pc + 1]];
            let entry = framework.get(fld.cls);
            if (!entry) { entry = { staticFields: {} }; framework.set(fld.cls, entry); }
            entry.staticFields ||= {};
            entry.staticFields[fld.name] = encodeFieldWrite(op, fld, regs[s]);
            pc += len;
            break;
          }
          case 0x68: {
            const s = (w0 >> 8) & 0xff;
            const fld = dex.fields[insns[pc + 1]];
            let entry = framework.get(fld.cls);
            if (!entry) { entry = { staticFields: {} }; framework.set(fld.cls, entry); }
            entry.staticFields ||= {};
            entry.staticFields[fld.name] = fld.ty === 'D' ? readDouble(s) : Number(readLong(s));
            pc += len;
            break;
          }
          case 0x6e: case 0x6f: case 0x70: case 0x71: case 0x72:
          case 0x74: case 0x75: case 0x76: case 0x77: case 0x78: {
            const isRange = op >= 0x74;
            const isStatic = op === 0x71 || op === 0x77;
            const argRegs = readArgRegs(isRange, w0, pc);
            const m = dex.methods[insns[pc + 1]];
            const vals = [];
            let aPos = 0;
            if (!isStatic) {
              const recv = regs[argRegs[aPos++]];
              if (recv && recv.__uninit && m.name === '<init>') {
                const rest = [];
                for (const p of m.proto.params) {
                  const d = decodeArg(p, regs, argRegs[aPos]);
                  rest.push(d.val);
                  aPos += d.next - argRegs[aPos];
                }
                regs[argRegs[0]] = recv.__uninit(...rest);
                lastResult = null;
                pc += len;
                break;
              }
              vals.push(recv);
            }
            for (const p of m.proto.params) {
              const d = decodeArg(p, regs, argRegs[aPos]);
              vals.push(d.val);
              aPos += d.next - argRegs[aPos];
            }
            const res = invokeMethod(m.cls, m.name, m.proto.params, m.proto.ret, isStatic, vals);
            lastResult = m.proto.ret === 'V' ? null : encodeVal(m.proto.ret, res);
            pc += len;
            break;
          }
          case 0x7b: case 0x7c: case 0x7d: case 0x7e: case 0x7f:
          case 0x80: case 0x81: case 0x82: case 0x83: case 0x84:
          case 0x85: case 0x86: case 0x87: case 0x88: case 0x89:
          case 0x8a: case 0x8b: case 0x8c: case 0x8d: case 0x8e: case 0x8f: {
            const d = (w0 >> 8) & 0xf;
            const s = (w0 >> 12) & 0xf;
            switch (op) {
              case 0x7b: regs[d] = (-(regs[s] | 0)) | 0; break;
              case 0x7c: regs[d] = (~(regs[s] | 0)) | 0; break;
              case 0x7d: writeLong(d, -readLong(s)); break;
              case 0x7e: writeLong(d, ~readLong(s)); break;
              case 0x7f: regs[d] = f32ToI32(-i32ToF32(regs[s])); break;
              case 0x80: writeDouble(d, -readDouble(s)); break;
              case 0x81: writeLong(d, BigInt(regs[s] | 0)); break;
              case 0x82: regs[d] = f32ToI32(regs[s] | 0); break;
              case 0x83: writeDouble(d, regs[s] | 0); break;
              case 0x84: regs[d] = Number(BigInt.asIntN(32, readLong(s))) | 0; break;
              case 0x85: regs[d] = f32ToI32(Number(readLong(s))); break;
              case 0x86: writeDouble(d, Number(readLong(s))); break;
              case 0x87: regs[d] = toInt32Sat(i32ToF32(regs[s])); break;
              case 0x88: writeLong(d, toInt64Sat(i32ToF32(regs[s]))); break;
              case 0x89: writeDouble(d, i32ToF32(regs[s])); break;
              case 0x8a: regs[d] = toInt32Sat(readDouble(s)); break;
              case 0x8b: writeLong(d, toInt64Sat(readDouble(s))); break;
              case 0x8c: regs[d] = f32ToI32(readDouble(s)); break;
              case 0x8d: regs[d] = s8(regs[s]); break;
              case 0x8e: regs[d] = regs[s] & 0xffff; break;
              case 0x8f: regs[d] = s16(regs[s]); break;
            }
            pc += len;
            break;
          }
          default:
            throw new Error(`Unsupported Dalvik opcode 0x${op.toString(16)} at pc=${pc} in ${methodEntry.method.name}`);
        }
      } catch (err) {
        let caught = false;
        for (const t of tries) {
          if (curPc >= t.startAddr && curPc < t.endAddr && t.catchAllAddr !== null) {
            lastException = err;
            pc = t.catchAllAddr;
            caught = true;
            break;
          }
        }
        if (!caught) throw err;
      }
    }
  }

  return {
    invoke: (clsDesc, name, params, ret, isStatic, ...args) => invokeMethod(clsDesc, name, params, ret, isStatic, args),
  };
}

function createDexTestHarness(options = {}) {
  const density = options.density ?? 3.0;
  const dex = parseAndVerifyDex(extractDexBuffer());

  function defaultGlyphMetrics(ch) {
    switch (ch) {
      case 'у': case 'y':
        return { left: 1, top: -29, right: 27, bottom: 16, pathBottom: 17.5, adv: 28 };
      case 'д':
        return { left: -1, top: -29, right: 32, bottom: 16, adv: 30 };
      case 'ц': case 'щ':
        return { left: 2, top: -29, right: 33, bottom: 16, adv: 30 };
      case 'р': case 'ф': case 'p': case 'q':
        return { left: 2, top: -29, right: 26, bottom: 15, adv: 28 };
      case 'g':
        return { left: 1, top: -29, right: 26, bottom: 16, adv: 28 };
      case 'j':
        return { left: -4, top: -40, right: 14, bottom: 16, adv: 15 };
      case 'f':
        return { left: -2, top: -42, right: 22, bottom: 0, adv: 18 };
      case 'Й': case 'Ё':
        return { left: 2, top: -54, right: 27, bottom: 0, adv: 29 };
      case 'й': case 'ё':
        return { left: 2, top: -45, right: 25, bottom: 1, adv: 27 };
      case 'А': case 'Б': case 'Т':
        return { left: 1, top: -38, right: 27, bottom: 0, adv: 28 };
      case ' ':
        return { left: 0, top: 0, right: 0, bottom: 0, adv: 14 };
      default:
        return { left: 2, top: -29, right: 25, bottom: 1, adv: 27 };
    }
  }

  class TextPaint {
    constructor(src) {
      this.textSize = src?.textSize ?? 54;
      this.color = src?.color ?? 0xffffffff;
      this.alpha = src?.alpha ?? 255;
      this.baselineShift = src?.baselineShift ?? 0;
      this.underline = src?.underline ?? false;
      this.italicSkew = src?.italicSkew ?? 0;
      this.scale = src?.scale ?? 1;
      this.maskFilter = null;
      this.glyphMetrics = src?.glyphMetrics ?? defaultGlyphMetrics;
    }
    set(other) {
      this.textSize = other.textSize;
      this.color = other.color;
      this.alpha = other.alpha;
      this.baselineShift = other.baselineShift;
      this.underline = other.underline;
      this.italicSkew = other.italicSkew;
      this.scale = other.scale;
      this.glyphMetrics = other.glyphMetrics;
    }
    getColor() { return this.color; }
    setColor(c) { this.color = c; this.alpha = (c >>> 24) & 0xff; }
    getAlpha() { return this.alpha; }
    setAlpha(a) { this.alpha = a; }
    getTextSize() { return this.textSize * this.scale; }
    setMaskFilter(mf) { this.maskFilter = mf; return mf; }
    isUnderlineText() { return this.underline; }
    measureText(str, start, end) {
      const s = str.slice(start, end);
      let w = 0;
      for (const ch of s) w += (this.glyphMetrics(ch, this).adv ?? 28);
      return w * this.scale;
    }
    getFontMetrics(fm) {
      const s = this.scale;
      fm.top = -58 * s;
      fm.ascent = -50 * s;
      fm.descent = 13 * s;
      fm.bottom = 16 * s;
      return fm.bottom - fm.top;
    }
    _rawBox(str, start, end, usePath) {
      const s = str.slice(start, end);
      if (!s || /^\s+$/.test(s)) return null;
      let minL = Infinity;
      let minT = Infinity;
      let maxR = -Infinity;
      let maxB = -Infinity;
      let x = 0;
      for (const ch of s) {
        const m = this.glyphMetrics(ch, this);
        const l = x + ((usePath && m.pathLeft !== undefined ? m.pathLeft : m.left) * this.scale) + (this.italicSkew < 0 && m.top < -35 ? 2 : 0);
        const r = x + ((usePath && m.pathRight !== undefined ? m.pathRight : m.right) * this.scale) + (this.italicSkew < 0 ? 3 : 0);
        const t = (usePath && m.pathTop !== undefined ? m.pathTop : m.top) * this.scale;
        const b = (usePath && m.pathBottom !== undefined ? m.pathBottom : m.bottom) * this.scale;
        if (l < minL) minL = l;
        if (t < minT) minT = t;
        if (r > maxR) maxR = r;
        if (b > maxB) maxB = b;
        x += (m.adv ?? 28) * this.scale;
      }
      return { left: minL, top: minT, right: maxR, bottom: maxB };
    }
    getTextBounds(str, start, end, rect) {
      const b = this._rawBox(str, start, end, false);
      if (!b) { rect.left = 0; rect.top = 0; rect.right = 0; rect.bottom = 0; return; }
      rect.left = Math.floor(b.left);
      rect.top = Math.floor(b.top);
      rect.right = Math.ceil(b.right);
      rect.bottom = Math.ceil(b.bottom);
    }
    getTextPath(str, start, end, x, y, pathObj) {
      const b = this._rawBox(str, start, end, true);
      if (!b) { pathObj.reset(); return; }
      pathObj.bounds = { left: b.left + x, top: b.top + y, right: b.right + x, bottom: b.bottom + y };
      pathObj.empty = false;
    }
  }

  class Rect {
    constructor() { this.left = 0; this.top = 0; this.right = 0; this.bottom = 0; }
    isEmpty() { return this.left >= this.right || this.top >= this.bottom; }
  }
  class RectF { constructor() { this.left = 0; this.top = 0; this.right = 0; this.bottom = 0; } }
  class Path {
    constructor() { this.reset(); }
    reset() { this.bounds = { left: 0, top: 0, right: 0, bottom: 0 }; this.empty = true; }
    isEmpty() { return this.empty; }
    computeBounds(rectF) {
      rectF.left = this.bounds.left;
      rectF.top = this.bounds.top;
      rectF.right = this.bounds.right;
      rectF.bottom = this.bounds.bottom;
    }
  }
  class FontMetrics { constructor() { this.top = 0; this.ascent = 0; this.descent = 0; this.bottom = 0; } }
  class SpannedText {
    constructor(str, spans = []) { this.str = str; this.spans = spans; }
    toString() { return this.str; }
    length() { return this.str.length; }
    charAt(i) { return this.str.charCodeAt(i); }
    getSpans(start, end, cls) {
      return this.spans
        .filter(sp => sp.start < end && sp.end > start && (typeof cls.isInstance === 'function' ? cls.isInstance(sp.span) : sp.span instanceof cls))
        .map(sp => sp.span);
    }
  }
  class MetricAffectingSpan {}
  class ReplacementSpan extends MetricAffectingSpan {}
  class UnderlineSpan {}
  class ScaledItalicSpan extends MetricAffectingSpan {
    constructor(scale = 1.2, skew = -0.25, baselineShift = 0) {
      super();
      this.scale = scale;
      this.skew = skew;
      this.baselineShift = baselineShift;
    }
    updateMeasureState(p) {
      p.scale *= this.scale;
      p.italicSkew = this.skew;
      p.baselineShift += this.baselineShift;
    }
  }

  class MockLayout {
    constructor(text, paint, { includeFontPadding = false, rtl = false, lineSpacingExtra = 0, throwOnDraw = false } = {}) {
      this.text = text;
      this.paint = paint;
      this.throwOnDraw = throwOnDraw;
      const str = text.toString();
      const rawLines = str.split('\n');
      this.lines = [];
      let offset = 0;
      const fm = new FontMetrics();
      paint.getFontMetrics(fm);
      let y = 0;
      rawLines.forEach((ln, idx) => {
        const start = offset;
        const visEnd = offset + ln.length;
        const end = idx < rawLines.length - 1 ? visEnd + 1 : visEnd;
        const above = (includeFontPadding && idx === 0) ? fm.top : fm.ascent;
        const below = (includeFontPadding && idx === rawLines.length - 1) ? fm.bottom : fm.descent;
        const top = Math.round(y);
        const baseline = Math.round(y - above);
        const extra = idx < rawLines.length - 1 ? lineSpacingExtra : 0;
        const bottom = Math.round(baseline + below + extra);
        const xs = [];
        let curX = rtl ? 300 : 0;
        for (let i = 0; i <= ln.length; i++) {
          xs.push(curX);
          if (i < ln.length) {
            const w = paint.measureText(str, start + i, start + i + 1);
            curX += rtl ? -w : w;
          }
        }
        this.lines.push({ start, visEnd, end, top, baseline, bottom, left: Math.min(...xs), right: Math.max(...xs), xs });
        y = bottom;
        offset = end;
      });
      this.rtl = rtl;
    }
    getLineCount() { return this.lines.length; }
    getLineForOffset(off) {
      for (let i = 0; i < this.lines.length; i++) {
        if (off <= this.lines[i].visEnd || i === this.lines.length - 1) return i;
      }
      return 0;
    }
    getLineStart(line) { return this.lines[line].start; }
    getLineVisibleEnd(line) { return this.lines[line].visEnd; }
    getLineTop(line) { return this.lines[line].top; }
    getLineBottom(line) { return this.lines[line].bottom; }
    getLineBaseline(line) { return this.lines[line].baseline; }
    getLineLeft(line) { return this.lines[line].left; }
    getLineRight(line) { return this.lines[line].right; }
    getPrimaryHorizontal(off) {
      const line = this.getLineForOffset(off);
      const l = this.lines[line];
      return l.xs[Math.max(0, Math.min(l.xs.length - 1, off - l.start))];
    }
    getOffsetForHorizontal(line, x) {
      const l = this.lines[line];
      let best = l.start;
      let bestDist = Infinity;
      for (let i = 0; i < l.xs.length; i++) {
        const d = Math.abs(l.xs[i] - x);
        if (d < bestDist) { bestDist = d; best = l.start + i; }
      }
      return best;
    }
    isRtlCharAt() { return this.rtl; }
    draw(canvas) {
      if (this.throwOnDraw) throw new Error('Simulated Layout.draw failure');
      canvas.layoutDraws.push({
        alpha: this.paint.getAlpha(),
        translate: [...canvas.currentTranslate],
        clip: canvas.currentClip ? { ...canvas.currentClip } : null,
      });
    }
  }

  class MockCanvas {
    constructor() {
      this.stack = [];
      this.currentTranslate = [0, 0];
      this.currentClip = null;
      this.clipOuts = [];
      this.blurDraws = [];
      this.layoutDraws = [];
      this.__transforms = [];
      this.__pops = [];
    }
    save() {
      this.stack.push({ translate: [...this.currentTranslate], clip: this.currentClip ? { ...this.currentClip } : null });
      return this.stack.length;
    }
    restoreToCount(count) {
      while (this.stack.length >= count) {
        const s = this.stack.pop();
        this.currentTranslate = s.translate;
        this.currentClip = s.clip;
      }
    }
    translate(dx, dy) { this.currentTranslate[0] += dx; this.currentTranslate[1] += dy; }
    scale(sx, sy) {
      const pivot = { sx, sy, cx: this.currentTranslate[0], cy: this.currentTranslate[1] };
      this.__transforms.push(pivot);
      this.__pops.push(pivot);
    }
    rotate(deg, px = 0, py = 0) {
      this.__transforms.push({ deg, cx: px, cy: py });
    }
    clipOutRect(l, t, r, b) { this.clipOuts.push({ left: l, top: t, right: r, bottom: b }); }
    clipRect(l, t, r, b) { this.currentClip = { left: l, top: t, right: r, bottom: b }; return true; }
    drawText(text, x, y, paint) {
      this.blurDraws.push({ text, x, y, alpha: paint.getAlpha(), maskFilter: paint.maskFilter });
    }
  }

  const ArrayListCtor = () => {
    const arr = [];
    return {
      isEmpty: () => arr.length === 0,
      size: () => arr.length,
      get: i => arr[i],
      add: x => arr.push(x) > 0,
      remove: i => arr.splice(i, 1)[0],
      clear: () => { arr.length = 0; },
      _raw: arr,
    };
  };

  const BreakIterator = {
    getCharacterInstance() {
      let currentStr = '';
      return {
        setText(s) { currentStr = String(s); },
        preceding(offset) {
          if (offset <= 0) return -1;
          let i = offset - 1;
          const code = currentStr.charCodeAt(i);
          if (code >= 0xdc00 && code <= 0xdfff && i > 0) {
            const hi = currentStr.charCodeAt(i - 1);
            if (hi >= 0xd800 && hi <= 0xdbff) i--;
          }
          return i;
        },
        following(offset) {
          if (offset < 0 || offset >= currentStr.length) return -1;
          let i = offset + 1;
          const hi = currentStr.charCodeAt(offset);
          if (hi >= 0xd800 && hi <= 0xdbff && i < currentStr.length) {
            const lo = currentStr.charCodeAt(i);
            if (lo >= 0xdc00 && lo <= 0xdfff) i++;
          }
          return i;
        },
      };
    },
  };

  const framework = new Map([
    ['Ljava/lang/Math;', { staticMethods: { min: Math.min, max: Math.max, round: Math.round, pow: Math.pow, sin: Math.sin, cos: Math.cos, exp: Math.exp } }],
    ['Ljava/lang/Character;', {
      staticMethods: {
        isSpaceChar: cp => /\s/.test(String.fromCodePoint(cp)),
        isWhitespace: cp => /\s/.test(String.fromCodePoint(cp)),
        codePointAt: (cs, i) => String(cs).codePointAt(i),
        charCount: cp => (cp > 0xffff ? 2 : 1),
      },
    }],
    ['Ljava/lang/String;', { clsToken: { isInstance: x => typeof x === 'string' } }],
    ['Landroid/os/Build$VERSION;', { staticFields: { SDK_INT: options.sdkInt ?? 37 } }],
    ['Landroid/graphics/Region$Op;', { staticFields: { DIFFERENCE: 'DIFFERENCE' } }],
    ['Landroid/graphics/BlurMaskFilter;', { ctor: (r, s) => ({ radius: r, style: s }) }],
    ['Landroid/graphics/BlurMaskFilter$Blur;', { staticFields: { NORMAL: 'NORMAL' } }],
    ['Landroid/util/SparseArray;', {
      ctor: () => {
        const m = new Map();
        return { get: k => m.get(k) ?? null, put: (k, v) => m.set(k, v) };
      },
    }],
    ['Ljava/text/BreakIterator;', { staticMethods: { getCharacterInstance: () => BreakIterator.getCharacterInstance() } }],
    ['Ljava/util/ArrayList;', { ctor: ArrayListCtor }],
    ['Landroid/text/TextPaint;', { ctor: () => new TextPaint() }],
    ['Landroid/graphics/Paint$FontMetrics;', { ctor: () => new FontMetrics() }],
    ['Landroid/graphics/Rect;', { ctor: () => new Rect() }],
    ['Landroid/graphics/RectF;', { ctor: () => new RectF() }],
    ['Landroid/graphics/Path;', { ctor: () => new Path() }],
    ['Landroid/text/Spanned;', { clsToken: { isInstance: x => x instanceof SpannedText } }],
    ['Landroid/text/style/MetricAffectingSpan;', { clsToken: { isInstance: x => x instanceof MetricAffectingSpan } }],
    ['Landroid/text/style/ReplacementSpan;', { clsToken: { isInstance: x => x instanceof ReplacementSpan } }],
    ['Landroid/text/style/UnderlineSpan;', { clsToken: { isInstance: x => x instanceof UnderlineSpan } }],
  ]);

  const vmRt = createDalvikRuntime(dex, framework);

  function runDrawCycle(textValue, glyphSpecs, layoutOpts = {}, configOverrides = {}) {
    const paint = new TextPaint({ glyphMetrics: layoutOpts.glyphMetrics ?? defaultGlyphMetrics });
    const textObj = typeof textValue === 'string' ? new SpannedText(textValue, []) : textValue;
    const layout = new MockLayout(textObj, paint, layoutOpts);
    const padLeft = layoutOpts.padLeft ?? 0;
    const padTop = layoutOpts.padTop ?? 27;
    const view = {
      getLayout: () => layout,
      getText: () => textObj,
      getPaint: () => paint,
      getCompoundPaddingLeft: () => padLeft,
      getTotalPaddingTop: () => padTop,
      getResources: () => ({ getDisplayMetrics: () => ({ density }) }),
    };

    const items = ArrayListCtor();
    for (const spec of glyphSpecs) {
      items.add({
        start: spec.start,
        end: spec.end,
        text: textObj.toString().slice(spec.start, spec.end),
        emoji: Boolean(spec.emoji),
        time: spec.time ?? 1000,
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        baseline: 0,
        advLeft: 0,
        advRight: 0,
      });
    }
    const glyphs = { items, blurPaint: new TextPaint() };
    const config = {
      duration: 300,
      easing: 0,
      slide: true,
      blur: true,
      scale: true,
      tilt: false,
      pop: true,
      ...configOverrides,
    };
    const now = configOverrides.now ?? 1100;

    const measureRet = vmRt.invoke(
      'Lcom/textanimation/Glyphs;', 'measure',
      ['Landroid/widget/EditText;', 'Lcom/textanimation/Config;', 'J'], 'Z', false,
      glyphs, view, config, now,
    );

    const canvas = new MockCanvas();
    vmRt.invoke(
      'Lcom/textanimation/Glyphs;', 'clip',
      ['Landroid/graphics/Canvas;'], 'V', false,
      glyphs, canvas,
    );

    let drawRet = false;
    let drawErr = null;
    try {
      drawRet = vmRt.invoke(
        'Lcom/textanimation/Glyphs;', 'draw',
        ['Landroid/widget/EditText;', 'Landroid/graphics/Canvas;', 'Lcom/textanimation/Config;', 'J'], 'Z', false,
        glyphs, view, canvas, config, now,
      );
    } catch (err) {
      drawErr = err;
    }

    return { glyphs: { items: items._raw, blurPaint: glyphs.blurPaint }, layout, paint, canvas, measureRet, drawRet, drawErr, padLeft, padTop };
  }

  return { dex, runDrawCycle, SpannedText, ScaledItalicSpan, UnderlineSpan, ReplacementSpan };
}

test('embedded DEX verifies header, checksum, SHA-1, sorted IDs, and non-overlapping tries', { skip: SKIP_REASON }, () => {
  const { dex } = createDexTestHarness();
  const glyphs = dex.classes.get('Lcom/textanimation/Glyphs;');
  assert.ok(glyphs, 'DEX must contain com.textanimation.Glyphs');
  assert.ok(glyphs.directMethods.has('measureCluster(Ljava/lang/CharSequence;Ljava/lang/String;Landroid/text/Layout;Landroid/text/TextPaint;Landroid/text/TextPaint;Landroid/graphics/Paint$FontMetrics;Landroid/graphics/Rect;Landroid/graphics/Path;Landroid/graphics/RectF;ZIIIFFLandroid/graphics/RectF;[F)Z'));
  assert.ok(glyphs.directMethods.has('adjEdge(Ljava/lang/CharSequence;Ljava/lang/String;Landroid/text/Layout;Landroid/text/TextPaint;Landroid/text/TextPaint;Landroid/graphics/Paint$FontMetrics;Landroid/graphics/Rect;Landroid/graphics/Path;Landroid/graphics/RectF;Ljava/text/BreakIterator;ZIFFFFZLandroid/graphics/RectF;[F)F'));
});

test('Google Sans descenders beyond lineBottom and getTextBounds are covered without slicing', { skip: SKIP_REASON }, () => {
  const { runDrawCycle } = createDexTestHarness({ density: 3.0 });
  const descenders = ['у', 'д', 'ц', 'щ', 'р', 'ф', 'g', 'j', 'p', 'q', 'y'];

  for (const ch of descenders) {
    const { glyphs, layout, canvas, measureRet, drawRet, drawErr, padTop } = runDrawCycle(
      ch,
      [{ start: 0, end: 1 }],
      { includeFontPadding: false, padTop: 27 },
    );
    assert.equal(drawErr, null);
    assert.equal(measureRet, true);
    assert.equal(drawRet, true);

    const g = glyphs.items[0];
    const lineBottom = layout.getLineBottom(0) + padTop;
    const baseline = layout.getLineBaseline(0) + padTop;
    const expectedInkBottom = ch === 'у' || ch === 'y' ? baseline + 17.5 : baseline + 16;
    assert.ok(g.bottom >= expectedInkBottom + 4.5, `${ch}: g.bottom=${g.bottom} must exceed lineBottom=${lineBottom} and cover full path contour + pad`);
    assert.equal(canvas.clipOuts[0].bottom, g.bottom, `${ch}: base pass clipOutRect must match full descender bottom`);
    assert.equal(canvas.layoutDraws[0].clip.bottom, g.bottom, `${ch}: animated pass clipRect must match full descender bottom`);
    assert.equal(canvas.stack.length, 0, `${ch}: canvas save stack must restore cleanly`);
  }
});

test('Glyphs.draw progresses smoothly across duration without Long/Long truncation and restores Paint on error', { skip: SKIP_REASON }, () => {
  const { runDrawCycle } = createDexTestHarness({ density: 3.0 });
  const alphas = [];
  for (const now of [1050, 1150, 1270]) {
    const res = runDrawCycle('у', [{ start: 0, end: 1, time: 1000 }], { includeFontPadding: false }, { now, duration: 300 });
    assert.equal(res.drawRet, true);
    assert.equal(res.canvas.layoutDraws.length, 1, `sharp glyph must draw at now=${now}`);
    alphas.push(res.canvas.layoutDraws[0].alpha);
  }
  assert.ok(alphas[0] > 0 && alphas[0] < alphas[1] && alphas[1] < alphas[2], `alpha must increase smoothly over animation (${alphas.join(',')})`);

  const errRes = runDrawCycle('у', [{ start: 0, end: 1, time: 1000 }], { throwOnDraw: true }, { now: 1100 });
  assert.ok(errRes.drawErr, 'draw exception should propagate after finally cleanup');
  assert.equal(errRes.canvas.stack.length, 0, 'inner catch must restore canvas save');
  assert.equal(errRes.paint.getColor() >>> 0, 0xffffffff, 'outer catch must restore paint color');
  assert.equal(errRes.glyphs.blurPaint.maskFilter, null, 'outer catch must clear blurPaint maskFilter');
});

test('ascenders and diacritics (Й, Ё) above lineTop are never sliced', { skip: SKIP_REASON }, () => {
  const { runDrawCycle } = createDexTestHarness({ density: 3.0 });
  for (const ch of ['Й', 'Ё']) {
    const { glyphs, layout, canvas, padTop } = runDrawCycle(ch, [{ start: 0, end: 1 }], { includeFontPadding: false });
    const g = glyphs.items[0];
    const lineTop = layout.getLineTop(0) + padTop;
    const baseline = layout.getLineBaseline(0) + padTop;
    assert.ok(g.top <= baseline - 54, `${ch}: g.top=${g.top} must extend above lineTop=${lineTop} to cover diacritic`);
    assert.equal(canvas.clipOuts[0].top, g.top);
    assert.equal(canvas.layoutDraws[0].clip.top, g.top);
  }
});

test('horizontal overhangs keep blur drawText and transform pivot at exact advance origin', { skip: SKIP_REASON }, () => {
  const { runDrawCycle } = createDexTestHarness({ density: 3.0 });
  const { glyphs, canvas, padLeft } = runDrawCycle('jд', [
    { start: 0, end: 1 },
    { start: 1, end: 2 },
  ], { includeFontPadding: false, padLeft: 10 });

  const gJ = glyphs.items[0];
  const gD = glyphs.items[1];
  assert.ok(gJ.left <= 6, `j left overhang must be covered (gJ.left=${gJ.left})`);
  assert.ok(gD.right >= 57, `д right overhang must be covered (gD.right=${gD.right})`);
  assert.equal(canvas.blurDraws[0].x, padLeft + 0, 'blur drawText for j must stay at advLeft');
  assert.equal(canvas.blurDraws[1].x, padLeft + 15, 'blur drawText for д must stay at advLeft');
  assert.equal(canvas.__transforms[0].cx, 10 + 7.5);
  assert.equal(canvas.__transforms[1].cx, 25 + 15);
});

test('same-line horizontal neighbors clamp AA padding while preserving genuine overhangs', { skip: SKIP_REASON }, () => {
  const { runDrawCycle } = createDexTestHarness({ density: 3.0 });
  const res1 = runDrawCycle('ау', [{ start: 1, end: 2 }], { includeFontPadding: false });
  const gU = res1.glyphs.items[0];
  assert.ok(gU.left > 25 && gU.left < 28, `gU.left=${gU.left} must sit in gap between 'а' (25) and 'у' (28)`);

  const res2 = runDrawCycle('аj', [{ start: 1, end: 2 }], { includeFontPadding: false });
  const gJ = res2.glyphs.items[0];
  assert.ok(gJ.left <= 22.5, `gJ.left=${gJ.left} must cover genuine left hook overhang at 23`);
});

test('multi-line text preserves descenders/ascenders without corrupting adjacent lines', { skip: SKIP_REASON }, () => {
  const { runDrawCycle } = createDexTestHarness({ density: 3.0 });

  const r1 = runDrawCycle('привет у\nследующая', [{ start: 7, end: 8 }], { includeFontPadding: false, padTop: 0 });
  assert.ok(r1.glyphs.items[0].bottom >= 68);
  assert.ok(r1.glyphs.items[0].bottom < 84);

  const r2 = runDrawCycle('у\nа', [{ start: 2, end: 3 }], { includeFontPadding: false, padTop: 0 });
  assert.ok(r2.glyphs.items[0].top > 67.5);

  const r3 = runDrawCycle('аау\nа', [{ start: 2, end: 3 }], { includeFontPadding: false, padTop: 0 });
  assert.ok(r3.glyphs.items[0].bottom >= 68);

  const r4 = runDrawCycle('у\nЙ', [{ start: 2, end: 3 }], { includeFontPadding: false, padTop: 0 });
  assert.ok(r4.glyphs.items[0].top <= 58.5);

  const r5 = runDrawCycle('у\nй', [{ start: 0, end: 1 }], { includeFontPadding: false, padTop: 0 });
  assert.ok(r5.glyphs.items[0].bottom > 67.5 && r5.glyphs.items[0].bottom < 68);

  const longText = `${' '.repeat(75)}у\n${'a'.repeat(75)}Й${'a'.repeat(10)}`;
  const r6 = runDrawCycle(longText, [{ start: 75, end: 76 }], { includeFontPadding: false, padTop: 0 });
  assert.ok(r6.glyphs.items[0].bottom >= 67.5);
});

test('MetricAffectingSpan, UnderlineSpan, Emoji, and RTL bounds execute cleanly in DEX', { skip: SKIP_REASON }, () => {
  const { runDrawCycle, SpannedText, ScaledItalicSpan, UnderlineSpan, ReplacementSpan } = createDexTestHarness({ density: 3.0 });

  const sp = new SpannedText('у', [
    { start: 0, end: 1, span: new ScaledItalicSpan(1.5, -0.25, 0) },
    { start: 0, end: 1, span: new UnderlineSpan() },
  ]);
  const rSpan = runDrawCycle(sp, [{ start: 0, end: 1 }], { includeFontPadding: false, padTop: 0 });
  assert.ok(rSpan.glyphs.items[0].bottom >= 77);

  const spEmoji = new SpannedText('😀', [{ start: 0, end: 2, span: new ReplacementSpan() }]);
  const rEmoji = runDrawCycle(spEmoji, [{ start: 0, end: 2, emoji: true }], { includeFontPadding: false, padTop: 0 });
  assert.equal(rEmoji.canvas.__pops.length, 1);
  assert.ok(rEmoji.glyphs.items[0].bottom >= 66);

  const rRtl = runDrawCycle('اب', [{ start: 0, end: 1 }, { start: 1, end: 2 }], { includeFontPadding: false, rtl: true, padTop: 0 });
  assert.ok(rRtl.glyphs.items[1].left < rRtl.glyphs.items[0].left);
  assert.equal(rRtl.canvas.blurDraws[0].x, 300 - 27);
  assert.equal(rRtl.canvas.blurDraws[1].x, 300 - 54);
});

test('Dalvik VM handles extended opcodes, saturation, narrowing, and unsigned shifts', () => {
  const mkEntry = (name, params, ret, regs, ins, insns) => ({
    method: { cls: 'LTest;', name, proto: { params, ret } },
    isStatic: true,
    code: { regs, ins, outs: 0, insns: Uint16Array.from(insns), tries: [] },
  });
  const directMethods = new Map([
    ['subLong(JJ)J', mkEntry('subLong', ['J', 'J'], 'J', 6, 4, [0x009c, 0x0402, 0x0010])],
    ['addLong(JJ)J', mkEntry('addLong', ['J', 'J'], 'J', 6, 4, [0x009b, 0x0402, 0x0010])],
    ['addSubInt(III)I', mkEntry('addSubInt', ['I', 'I', 'I'], 'I', 5, 3, [0x0090, 0x0302, 0x0091, 0x0400, 0x000f])],
    ['dblOps(DD)D', mkEntry('dblOps', ['D', 'D'], 'D', 8, 4, [0x00ab, 0x0604, 0x00ac, 0x0600, 0x00ad, 0x0600, 0x00ae, 0x0600, 0x0010])],
    ['callIface(Ljava/lang/Object;I)I', mkEntry('callIface', ['Ljava/lang/Object;', 'I'], 'I', 3, 2, [0x0278, 0x0000, 0x0001, 0x000a, 0x000f])],
    ['constWide16()J', mkEntry('constWide16', [], 'J', 2, 0, [0x0016, 0xfffb, 0x0010])],
    ['constWide32()J', mkEntry('constWide32', [], 'J', 2, 0, [0x0017, 0x0000, 0x0001, 0x0010])],
    ['constStr()Ljava/lang/String;', mkEntry('constStr', [], 'Ljava/lang/String;', 1, 0, [0x001a, 0x0000, 0x0011])],
    ['cmpDbl(DD)I', mkEntry('cmpDbl', ['D', 'D'], 'I', 5, 4, [0x002f, 0x0301, 0x000f])],
    ['byteArr()I', mkEntry('byteArr', [], 'I', 3, 0, [0x1012, 0x0023, 0x0000, 0x0113, 0x00ff, 0x0212, 0x014f, 0x0200, 0x0248, 0x0200, 0x020f])],
    ['boolField(Ljava/lang/Object;)Z', mkEntry('boolField', ['Ljava/lang/Object;'], 'Z', 3, 1, [0x2012, 0x205c, 0x0000, 0x2055, 0x0000, 0x000f])],
    ['uninitLong(Ljava/lang/Object;)J', mkEntry('uninitLong', ['Ljava/lang/Object;'], 'J', 3, 1, [0x2053, 0x0001, 0x0010])],
    ['dblToIntSat(D)I', mkEntry('dblToIntSat', ['D'], 'I', 2, 2, [0x008a, 0x000f])],
    ['dblToLongSat(D)J', mkEntry('dblToLongSat', ['D'], 'J', 2, 2, [0x008b, 0x0010])],
    ['ushrZero(Ljava/lang/Object;I)I', mkEntry('ushrZero', ['Ljava/lang/Object;', 'I'], 'I', 3, 2, [0x0012, 0x02e2, 0x0002, 0x02ba, 0x1259, 0x0002, 0x020f])],
    ['litAnd2Addr(I)I', mkEntry('litAnd2Addr', ['I'], 'I', 2, 1, [0x11d0, 0x0005, 0x01d8, 0x0201, 0x11b0, 0x010f])],
    ['packedSwitch(I)I', mkEntry('packedSwitch', ['I'], 'I', 2, 1, [
      0x012b, 0x000c, 0x0000,
      0xf012, 0x000f,
      0x2012, 0x000f,
      0x3012, 0x000f,
      0x4012, 0x000f,
      0x0000,
      0x0100, 0x0003, 0xfffe, 0xffff, 0x0005, 0x0000, 0x0007, 0x0000, 0x0009, 0x0000,
    ])],
    ['sparseSwitch(I)I', mkEntry('sparseSwitch', ['I'], 'I', 2, 1, [
      0x012c, 0x000a, 0x0000,
      0xf012, 0x000f,
      0x6012, 0x000f,
      0x7012, 0x000f,
      0x0000,
      0x0200, 0x0002, 0xfffb, 0xffff, 0x002a, 0x0000, 0x0005, 0x0000, 0x0007, 0x0000,
    ])],
    ['fillByte(I)I', mkEntry('fillByte', ['I'], 'I', 3, 1, [0x3012, 0x0123, 0x0000, 0x0126, 0x0006, 0x0000, 0x0048, 0x0201, 0x000f, 0x0300, 0x0001, 0x0003, 0x0000, 0x05ff, 0x0080])],
    ['fillShort(I)I', mkEntry('fillShort', ['I'], 'I', 3, 1, [0x2012, 0x0123, 0x0000, 0x0126, 0x0006, 0x0000, 0x004a, 0x0201, 0x000f, 0x0300, 0x0002, 0x0002, 0x0000, 0xfff6, 0x1234])],
    ['fillInt(I)I', mkEntry('fillInt', ['I'], 'I', 3, 1, [0x2012, 0x0123, 0x0000, 0x0126, 0x0006, 0x0000, 0x0044, 0x0201, 0x000f, 0x0300, 0x0004, 0x0002, 0x0000, 0x7960, 0xfffe, 0x1170, 0x0001])],
    ['fillLong(I)J', mkEntry('fillLong', ['I'], 'J', 3, 1, [0x1012, 0x0123, 0x0000, 0x0126, 0x0006, 0x0000, 0x0045, 0x0201, 0x0010, 0x0300, 0x0008, 0x0001, 0x0000, 0xdef0, 0x9abc, 0x5678, 0x1234])],
    ['miscOps()I', mkEntry('miscOps', [], 'I', 6, 0, [
      0x4012, 0x7112,
      0x2024, 0x0000, 0x0010,
      0x020c,
      0x1312,
      0x0225, 0x0000, 0x0002,
      0x020c,
      0x0012,
      0x0246, 0x0002,
      0x1012,
      0x0044, 0x0002,
      0x0216, 0xfffb,
      0x001d,
      0x002a, 0x0004, 0x0000,
      0x0012,
      0x001e,
      0x2304,
      0x0006, 0x0004, 0x0003,
      0x0090, 0x0400,
      0x0090, 0x0500,
      0x000f,
    ])],
  ]);
  const obj = { flag: true, count: 0 };
  const rt = createDalvikRuntime({
    strings: ['hello-dex'],
    types: ['[B'],
    fields: [
      { cls: 'LObj;', ty: 'Z', name: 'flag' },
      { cls: 'LObj;', ty: 'J', name: 'uninit' },
      { cls: 'LObj;', ty: 'I', name: 'count' },
    ],
    methods: [{ cls: 'LIface;', name: 'ping', proto: { params: ['I'], ret: 'I' } }],
    classes: new Map([['LTest;', { directMethods, virtualMethods: new Map() }]]),
  }, new Map());

  assert.equal(rt.invoke('LTest;', 'subLong', ['J', 'J'], 'J', true, 1270, 1000), 270);
  assert.equal(rt.invoke('LTest;', 'addLong', ['J', 'J'], 'J', true, 1270, 1000), 2270);
  assert.equal(rt.invoke('LTest;', 'addSubInt', ['I', 'I', 'I'], 'I', true, 10, 7, 4), 13);
  assert.equal(rt.invoke('LTest;', 'dblOps', ['D', 'D'], 'D', true, 6, 2), 6);
  assert.equal(rt.invoke('LTest;', 'callIface', ['Ljava/lang/Object;', 'I'], 'I', true, { ping: x => x + 5 }, 37), 42);
  assert.equal(rt.invoke('LTest;', 'constWide16', [], 'J', true), -5);
  assert.equal(rt.invoke('LTest;', 'constWide32', [], 'J', true), 65536);
  assert.equal(rt.invoke('LTest;', 'constStr', [], 'Ljava/lang/String;', true), 'hello-dex');
  assert.equal(rt.invoke('LTest;', 'cmpDbl', ['D', 'D'], 'I', true, Number.NaN, 1), -1);
  assert.equal(rt.invoke('LTest;', 'byteArr', [], 'I', true), -1);
  assert.equal(rt.invoke('LTest;', 'boolField', ['Ljava/lang/Object;'], 'Z', true, obj), false);
  assert.equal(rt.invoke('LTest;', 'uninitLong', ['Ljava/lang/Object;'], 'J', true, obj), 0);
  assert.equal(rt.invoke('LTest;', 'dblToIntSat', ['D'], 'I', true, Number.NaN), 0);
  assert.equal(rt.invoke('LTest;', 'dblToIntSat', ['D'], 'I', true, Number.POSITIVE_INFINITY), 2147483647);
  assert.equal(rt.invoke('LTest;', 'dblToLongSat', ['D'], 'J', true, Number.NaN), 0);
  assert.equal(rt.invoke('LTest;', 'dblToLongSat', ['D'], 'J', true, Number.NEGATIVE_INFINITY), -9223372036854775808);
  assert.equal(rt.invoke('LTest;', 'ushrZero', ['Ljava/lang/Object;', 'I'], 'I', true, obj, -1), -1);
  assert.equal(obj.count, -1);
  assert.equal(rt.invoke('LTest;', 'litAnd2Addr', ['I'], 'I', true, 3), 20);
  assert.deepEqual([-3, -2, -1, 0, 1].map(x => rt.invoke('LTest;', 'packedSwitch', ['I'], 'I', true, x)), [-1, 2, 3, 4, -1]);
  assert.deepEqual([-5, 10, 42].map(x => rt.invoke('LTest;', 'sparseSwitch', ['I'], 'I', true, x)), [6, -1, 7]);
  assert.deepEqual([0, 1, 2].map(i => rt.invoke('LTest;', 'fillByte', ['I'], 'I', true, i)), [-1, 5, -128]);
  assert.deepEqual([0, 1].map(i => rt.invoke('LTest;', 'fillShort', ['I'], 'I', true, i)), [-10, 0x1234]);
  assert.deepEqual([0, 1].map(i => rt.invoke('LTest;', 'fillInt', ['I'], 'I', true, i)), [-100000, 70000]);
  assert.equal(rt.invoke('LTest;', 'fillLong', ['I'], 'J', true, 0), Number(0x123456789abcdef0n));
  assert.equal(rt.invoke('LTest;', 'miscOps', [], 'I', true), 1);
});
