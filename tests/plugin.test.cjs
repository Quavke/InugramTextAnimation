const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PLUGIN_PATH = path.join(__dirname, '..', 'src', 'plugin.js');
const PLUGIN_SOURCE = fs.readFileSync(PLUGIN_PATH, 'utf8');

function extractRoutines(source) {
  const results = [];
  const needle = /inu\.(jvm|xposed)\.routine\s*\(\s*\{/g;
  let match;
  while ((match = needle.exec(source)) !== null) {
    const callee = `inu.${match[1]}.routine`;
    const start = match.index + match[0].length - 1;
    let i = start;
    let depth = 0;
    let quote = null;
    let lineComment = false;
    let blockComment = false;
    let templateExprDepth = 0;

    for (; i < source.length; i++) {
      const ch = source[i];
      const next = source[i + 1];

      if (lineComment) {
        if (ch === '\n') lineComment = false;
        continue;
      }
      if (blockComment) {
        if (ch === '*' && next === '/') {
          blockComment = false;
          i++;
        }
        continue;
      }
      if (quote) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (quote === '`' && ch === '$' && next === '{') {
          templateExprDepth++;
          i++;
          continue;
        }
        if (ch === quote && (quote !== '`' || templateExprDepth === 0)) {
          quote = null;
        }
        continue;
      }

      if (ch === '/' && next === '/') {
        lineComment = true;
        i++;
      } else if (ch === '/' && next === '*') {
        blockComment = true;
        i++;
      } else if (ch === '\'' || ch === '"' || ch === '`') {
        quote = ch;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        if (templateExprDepth > 0) {
          templateExprDepth--;
          if (templateExprDepth === 0) quote = '`';
        } else {
          depth--;
          if (depth === 0) {
            const literal = source.slice(start, i + 1);
            results.push({ callee, obj: vm.runInNewContext(`(${literal})`) });
            break;
          }
        }
      }
    }
    assert.equal(depth, 0, `Unclosed routine object literal for ${callee}`);
  }
  return results;
}

test('src/plugin.js keeps placeholder and zero embedded DEX blob', () => {
  assert.match(PLUGIN_SOURCE, /const DEX_BASE64 = '__DEX_BASE64__';/);
  assert.doesNotMatch(PLUGIN_SOURCE, /[A-Za-z0-9+/]{200,}=*/);
});

test('enforces real Inugram PluginJvm/PluginXposed contracts, QuoteClip routines, and unload', () => {
  const storage = new Map([['diagnosticLogging', 'true']]);
  const hooked = [];
  const definedClasses = [];
  let unloadedFn;

  const mkMethod = sig => ({ __kind: 'method', sig });
  const mkJvmClass = clsName => ({
    __kind: 'class',
    clsName,
    getStaticField(field) {
      if (clsName === 'com.textanimation.TextAnimationCore' && field === 'BRIDGE_API') return 1;
      if (clsName === 'de.robv.android.xposed.XposedBridge' && field === 'pendingHooks') {
        return {
          call: m => {
            if (m === 'size') return 1;
            if (m === 'get') {
              return {
                call: gm => (gm === 'getMethod'
                  ? mkMethod('EditTextBoldCursor.onDraw(Landroid/graphics/Canvas;)V')
                  : { __kind: 'callback', getField: () => ({}) }),
              };
            }
            return 0;
          },
        };
      }
      return { call: () => ({}) };
    },
    callStatic() { return {}; },
    getDeclaredField: f => ({ __kind: 'field', name: f }),
    getDeclaredMethod: sig => mkMethod(`${clsName}.${sig}`),
  });

  const fakeInu = {
    ui: {
      settingsPage: opts => ({ ...opts, invalidate() {} }),
      header: x => x,
      button: x => x,
      check: x => x,
      select: x => x,
      separator: x => x,
    },
    registerSettings() {},
    onUnload(fn) { unloadedFn = fn; },
    jvm: {
      runnable: f => f,
      routine(prog, captures = []) {
        assert.equal(prog.v, 1);
        assert.equal(captures.length, prog.captures.length);
        return { prog, captures };
      },
      defineClass(spec) {
        definedClasses.push(spec);
        return function Defined() { return {}; };
      },
      cls(name) {
        if (name === 'dalvik.system.InMemoryDexClassLoader') {
          return function () {
            return { call: (m, target) => (m === 'loadClass' ? mkJvmClass(target) : null) };
          };
        }
        if (name === 'android.os.Handler') return function () { return { call() {} }; };
        const Cls = function () { return { call() {} }; };
        return Object.assign(Cls, mkJvmClass(name));
      },
    },
    xposed: {
      routine(prog, captures = []) {
        assert.equal(prog.v, 1);
        assert.equal(captures.length, prog.captures.length);
        return { prog, captures };
      },
      hookMethod(method, hook) {
        assert.equal(method?.__kind, 'method', 'hookMethod target must be a Method handle');
        assert.ok(hook && (hook.before || hook.after));
        const rec = { method: method.sig, disposed: false };
        hooked.push(rec);
        return () => { rec.disposed = true; };
      },
    },
  };

  const logs = [];
  vm.runInNewContext(PLUGIN_SOURCE, {
    inu: fakeInu,
    console: {
      log: (...a) => logs.push(a.join(' ')),
      warn: (...a) => logs.push(a.join(' ')),
      error: (...a) => logs.push(a.join(' ')),
    },
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
    },
  }, { filename: 'plugin.js' });

  assert.equal(definedClasses.length, 1, `expected QuoteClip defined; logs:\n${logs.join('\n')}`);
  assert.deepEqual(Object.keys(definedClasses[0].methods).sort(), ['clip', 'defer', 'finish']);
  assert.ok(!hooked.some(h => h.method.includes('com.textanimation.Glyphs')), 'Glyphs must not rely on Xposed hooks');
  assert.equal(hooked.length, 2, 'EditTextBoldCursor.onDraw + TextView.onDraw hooks must be installed');

  const routines = extractRoutines(PLUGIN_SOURCE);
  assert.equal(routines.length, 8, 'expected exactly the 8 QuoteClip/bindHooks routines');
  for (const { callee, obj } of routines) {
    assert.equal(obj.v, 1);
    assert.ok(obj.code.length <= 1024);
    const hookMode = callee === 'inu.xposed.routine';
    for (let pc = 0; pc < obj.code.length; pc++) {
      const [op] = obj.code[pc];
      if (op === 'return' && hookMode && obj.code[pc].length > 1) {
        assert.fail(`${callee}: hook routine must not return a value`);
      }
      if (op === 'jump' || op.startsWith('jumpIf')) {
        const target = obj.code[pc][obj.code[pc].length - 1];
        assert.ok(target > pc && target <= obj.code.length, `${callee} at ${pc}: forward jump target ${target}`);
      }
      if (op === 'loop') {
        const target = obj.code[pc][1];
        assert.ok(target >= 0 && target <= pc, `${callee} at ${pc}: backward loop target ${target}`);
      }
    }
    for (const [s, e, h] of obj.tries) {
      assert.ok(s >= 0 && s < e && e <= obj.code.length);
      assert.ok(h >= e && h < obj.code.length && obj.code[h][0] === 'catch');
    }
  }

  unloadedFn();
  assert.ok(hooked.every(h => h.disposed), 'onUnload must dispose all hooks');
});

test('normalizes saved fractional setting indices before syncing DEX', () => {
  let snapshot;
  const core = {
    getStaticField: () => 1,
    callStatic(name, value) {
      if (name === 'updateSettingsBridge') snapshot = JSON.parse(value);
    },
  };
  const bridge = { getStaticField: () => ({ call: () => 0 }) };
  const context = { call: () => ({}) };
  const storage = new Map([
    ['ta_speed', '1.5'],
    ['ta_cursor_pace', '2.7'],
    ['ta_burst_amount', '0.2'],
  ]);
  const ui = new Proxy({}, {
    get: (_, name) => (...args) => ({ type: name, args }),
  });

  vm.runInNewContext(PLUGIN_SOURCE, {
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
    },
    inu: {
      ui,
      registerSettings() {},
      onUnload() {},
      jvm: {
        runnable: f => f,
        cls: name => {
          if (name === 'android.os.Handler') return function () { return { call() {} }; };
          if (name === 'dalvik.system.InMemoryDexClassLoader') {
            return function () {
              return { call: (_, target) => (target === 'com.textanimation.TextAnimationCore' ? core : bridge) };
            };
          }
          return { getStaticField: () => context, callStatic: () => ({}) };
        },
      },
    },
  }, { filename: 'plugin.js' });

  assert.equal(snapshot.duration, 300);
  assert.equal(snapshot.caret_speed, 45);
  assert.equal(snapshot.amount, 3);
});

test('settings preview handles typing, deletion, second line, selection, detach, reattach, and unload', () => {
  const posts = [];
  const timers = new Map();
  const unload = [];
  let nextTimer = 0;
  let edit;
  let listener;
  const context = { call: () => null };

  function view() {
    return {
      attached: false,
      text: '',
      call(method, ...args) {
        if (method === 'isAttachedToWindow') return this.attached;
        if (method.startsWith('setText(')) this.text = args[0];
        if (method.startsWith('setSelection(')) this.selection = args;
        if (method === 'addOnAttachStateChangeListener') listener = args[0].spec;
        return null;
      },
    };
  }

  function cls(name) {
    const C = function () {
      if (name === 'android.os.Handler') return { call: (_, task) => posts.push(task) };
      return view();
    };
    C.callStatic = (method, ...args) => {
      if (name === 'android.util.Base64') throw new Error('DEX omitted from UI-only test');
      if (method === 'dp(F)I') return args[0];
      return null;
    };
    C.getStaticField = field => (field === 'applicationContext' ? context : 1);
    C.getDeclaredConstructor = () => ({ newInstance: () => (edit = view()) });
    return C;
  }

  let page;
  const ui = new Proxy({}, {
    get: (_, name) => (...args) => {
      if (name === 'settingsPage') {
        page = { ...args[0], invalidate() {} };
        return page;
      }
      return { type: name, args };
    },
  });
  const storage = new Map();

  vm.runInNewContext(PLUGIN_SOURCE, {
    console: { error() {}, warn() {}, log() {} },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, v) => storage.set(key, v),
    },
    setTimeout(fn) {
      const id = ++nextTimer;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    inu: {
      jvm: {
        cls,
        runnable: fn => fn,
        defineClass: spec => function () { this.spec = spec; },
      },
      android: {
        resourceIcon: () => null,
        nativeView: v => ({ type: 'native', view: v }),
      },
      ui,
      registerSettings() {},
      onUnload: fn => unload.push(fn),
    },
  }, { filename: 'plugin.js' });

  function flush() {
    while (posts.length) posts.shift()();
  }
  function step() {
    const first = timers.entries().next().value;
    if (!first) return false;
    timers.delete(first[0]);
    first[1]();
    flush();
    return true;
  }

  flush();
  assert(page.items().some(item => item.type === 'native'));
  while (timers.size) step();

  edit.attached = true;
  listener.methods.onViewAttachedToWindow.body();
  const seen = new Set();
  let selected = false;
  for (let i = 0; i < 65; i++) {
    assert(step());
    seen.add(edit.text);
    if (edit.selection?.[0] !== edit.selection?.[1]) selected = true;
  }
  assert(seen.has('Печатаю красиво'));
  assert(seen.has('Печатаю\nИ вторую строку'));
  assert(selected);

  listener.methods.onViewDetachedFromWindow.body();
  edit.attached = false;
  assert.equal(timers.size, 0);
  const oldText = edit.text;
  flush();
  assert.equal(edit.text, oldText);

  edit.attached = true;
  listener.methods.onViewAttachedToWindow.body();
  assert.equal(timers.size, 1);

  unload.forEach(fn => fn());
  assert.equal(timers.size, 0);
});
