// ==InuPlugin==
// @name         Text Animation
// @id           text_animation
// @author       @itskotovski & @mishabotov (ported to Inu)
// @version      1.0.3
// @description  Brings typing to life: letters smoothly appear, cursor flows, deleted symbols burst nicely
// @description:ru Оживи ввод текста: плавное появление букв, текучий курсор, разлёт при стирании
// @grant        unsafe.jvm
// @grant        unsafe.xposed
// @plugin-api   1
// @platform     android
// ==/InuPlugin==

(() => {
  'use strict';

  let logging = localStorage.getItem('diagnosticLogging') === 'true';
  const diagnosticLogs = [];
  const diagnostic = (level, ...args) => {
    if (!logging) return;
    console[level](...args);
    const message = args.map(arg => {
      try { return arg instanceof Error && arg.stack ? arg.stack : String(arg); }
      catch (_) { return '[не удалось прочитать значение]'; }
    }).join(' ');
    diagnosticLogs.push(`${new Date().toISOString()} ${level.toUpperCase()} ${message.slice(0, 1024)}`);
    if (diagnosticLogs.length > 200) diagnosticLogs.shift();
  };

  // ==========================================
  // 1. Compiled DEX Core (injected from src/java/** by scripts/build.py)
  // ==========================================
  const DEX_CLASS = 'com.textanimation.TextAnimationCore';
  const DEX_BASE64 = '__DEX_BASE64__';

  // ==========================================
  // 2. Constants & Settings Schema
  // ==========================================
  const SPEEDS = [180, 300, 450, 650];
  const PACES = [12, 25, 45, 70];
  const AMOUNTS = [3, 5, 8, 12];
  const CURVES = 6;
  const STYLES = 5;
  const SHAPES = 5;
  const TINTS = 3;

  const DEFAULTS = {
    speed: 1,
    easing_curve: 0,
    blur_enabled: true,
    slide_enabled: true,
    scale_enabled: false,
    rotate_enabled: false,
    delete_ghost_enabled: true,
    delete_anim_enabled: true,
    burst_style: 0,
    burst_amount: 1,
    send_burst_enabled: true,
    cursor_enabled: true,
    cursor_pace: 1,
    cursor_blink_enabled: true,
    liquid_cursor_enabled: false,
    liquid_selection_enabled: true,
    cursor_shape: 0,
    cursor_color: 0,
    cursor_trail_enabled: false,
    haptic_enabled: false,
  };

  const STORAGE_PREFIX = 'ta_';

  function getSetting(key, def) {
    try {
      const item = localStorage.getItem(STORAGE_PREFIX + key);
      if (item === null || item === undefined) return def;
      return JSON.parse(item);
    } catch (_) {
      return def;
    }
  }

  function setSetting(key, val) {
    try {
      localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(val));
    } catch (_) {}
  }

  function clamp(val, min, max) {
    const num = Number(val);
    if (isNaN(num)) return min;
    return Math.trunc(Math.max(min, Math.min(max, num)));
  }

  function getSnapshot() {
    const speed = getSetting('speed', DEFAULTS.speed);
    const pace = getSetting('cursor_pace', DEFAULTS.cursor_pace);
    const burstAmount = getSetting('burst_amount', DEFAULTS.burst_amount);

    return {
      duration: SPEEDS[clamp(speed, 0, SPEEDS.length - 1)],
      easing: clamp(getSetting('easing_curve', DEFAULTS.easing_curve), 0, CURVES - 1),
      blur: Boolean(getSetting('blur_enabled', DEFAULTS.blur_enabled)),
      slide: Boolean(getSetting('slide_enabled', DEFAULTS.slide_enabled)),
      scale: Boolean(getSetting('scale_enabled', DEFAULTS.scale_enabled)),
      rotate: Boolean(getSetting('rotate_enabled', DEFAULTS.rotate_enabled)),
      ghosts: Boolean(getSetting('delete_ghost_enabled', DEFAULTS.delete_ghost_enabled)),
      particles: Boolean(getSetting('delete_anim_enabled', DEFAULTS.delete_anim_enabled)),
      style: clamp(getSetting('burst_style', DEFAULTS.burst_style), 0, STYLES - 1),
      amount: AMOUNTS[clamp(burstAmount, 0, AMOUNTS.length - 1)],
      burst: Boolean(getSetting('send_burst_enabled', DEFAULTS.send_burst_enabled)),
      caret: Boolean(getSetting('cursor_enabled', DEFAULTS.cursor_enabled)),
      caret_speed: PACES[clamp(pace, 0, PACES.length - 1)],
      blink: Boolean(getSetting('cursor_blink_enabled', DEFAULTS.cursor_blink_enabled)),
      liquid: Boolean(getSetting('liquid_cursor_enabled', DEFAULTS.liquid_cursor_enabled)),
      selection: Boolean(getSetting('liquid_selection_enabled', DEFAULTS.liquid_selection_enabled)),
      caret_shape: clamp(getSetting('cursor_shape', DEFAULTS.cursor_shape), 0, SHAPES - 1),
      caret_color: clamp(getSetting('cursor_color', DEFAULTS.cursor_color), 0, TINTS - 1),
      trail: Boolean(getSetting('cursor_trail_enabled', DEFAULTS.cursor_trail_enabled)),
      haptic: Boolean(getSetting('haptic_enabled', DEFAULTS.haptic_enabled)),
    };
  }

  // ==========================================
  // 3. DEX Loader & Bridge Lifecycle
  // ==========================================
  let coreClass = null;
  let xposedBridge = null;
  const hookDisposers = [];

  function invokeBridge(cls, name, ...args) {
    if (!cls) return null;
    if (typeof cls.callStatic === 'function') {
      try {
        return cls.callStatic(name, ...args);
      } catch (err) {
        diagnostic('warn', `[TextAnimation] callStatic ${name} fallback:`, err);
      }
    }
    const StringCls = inu.jvm.cls('java.lang.String');
    const paramTypes = args.map(() => StringCls);
    const method = cls.call('getMethod', name, ...paramTypes);
    return method.call('invoke', null, ...args);
  }

  function syncSettings() {
    if (!coreClass) return;
    try {
      const json = JSON.stringify(getSnapshot());
      invokeBridge(coreClass, 'updateSettingsBridge', json);
    } catch (e) {
      diagnostic('error', '[TextAnimation] Failed to sync settings to DEX bridge:', e);
    }
  }

  function installQuoteClip(callback, useRoutines) {
    try {
      const core = callback.getField('this$0');
      const inputFor = coreClass.getDeclaredMethod('input(Landroid/widget/EditText;)Lcom/textanimation/Input;');
      const quoteSpan = inu.jvm.cls('org.telegram.ui.Components.QuoteSpan');
      let ignoreTopCount = null;
      let textHookInstalled = false;

      try {
        ignoreTopCount = inu.jvm.cls('org.telegram.ui.Components.EditTextBoldCursor').getDeclaredField('ignoreTopCount');
      } catch (_) {}

      const textDraw = inu.jvm.cls('android.widget.TextView').getDeclaredMethod('onDraw(Landroid/graphics/Canvas;)V');

      if (useRoutines) {
        const QuoteClip = inu.jvm.defineClass({
          fields: {
            view: 'android.view.View',
            canvas: 'android.graphics.Canvas',
            glyphs: 'java.lang.Object',
            top: 'int',
            clipped: 'boolean',
          },
          methods: {
            defer: {
              params: ['android.view.View', 'android.graphics.Canvas'],
              returns: 'void',
              body: inu.jvm.routine({
                v: 1,
                source: `function (view, canvas) {
                  this.view = null;
                  this.canvas = null;
                  this.glyphs = null;
                  this.top = 0;
                  this.clipped = false;
                  if (canvas === null) return;
                  const input = inputFor.invoke(core, [view]);
                  if (input === null) return;
                  const saveCount = input.clip;
                  if (saveCount < 0) return;
                  const text = view.getText();
                  if (text === null) return;
                  const quotes = text.getSpans(0, text.length(), quoteSpan);
                  if (quotes === null || quotes.length === 0) return;
                  const glyphs = input.glyphs;
                  const top = textHookInstalled && (ignoreTopCount === null || !ignoreTopCount.get(view)) ? view.getExtendedPaddingTop() : 0;
                  canvas.restoreToCount(saveCount);
                  this.view = view;
                  this.canvas = canvas;
                  this.glyphs = glyphs;
                  this.top = top;
                  this.clipped = false;
                }`,
                captures: ['inputFor', 'core', 'quoteSpan', 'textHookInstalled', 'ignoreTopCount'],
                slots: 2,
                code: [
                  ['capture', 0],
                  ['capture', 1],
                  ['capture', 2],
                  ['capture', 3],
                  ['capture', 4],
                  ['this'],
                  ['set', 5, ['view'], [null]],
                  ['set', 5, ['canvas'], [null]],
                  ['set', 5, ['glyphs'], [null]],
                  ['set', 5, ['top'], [0]],
                  ['set', 5, ['clipped'], [false]],
                  ['arg', [1]],
                  ['eq', 11, [null]],
                  ['jumpIfFalsy', 12, 15],
                  ['return'],
                  ['arg', [0]],
                  ['array', [15]],
                  ['call', 0, ['invoke'], [1, 16]],
                  ['eq', 17, [null]],
                  ['jumpIfFalsy', 18, 21],
                  ['return'],
                  ['get', 17, ['clip']],
                  ['lt', 21, [0]],
                  ['jumpIfFalsy', 22, 25],
                  ['return'],
                  ['call', 15, ['getText'], []],
                  ['eq', 25, [null]],
                  ['jumpIfFalsy', 26, 29],
                  ['return'],
                  ['call', 25, ['length'], []],
                  ['call', 25, ['getSpans'], [[0], 29, 2]],
                  ['eq', 30, [null]],
                  ['setSlot', 0, 31],
                  ['jumpIfTruthy', 31, 37],
                  ['get', 30, ['length']],
                  ['eq', 34, [0]],
                  ['setSlot', 0, 35],
                  ['getSlot', 0],
                  ['jumpIfFalsy', 37, 40],
                  ['return'],
                  ['get', 17, ['glyphs']],
                  ['setSlot', 0, 3],
                  ['jumpIfFalsy', 3, 51],
                  ['eq', 4, [null]],
                  ['setSlot', 1, 43],
                  ['jumpIfTruthy', 43, 49],
                  ['call', 4, ['get'], [15]],
                  ['not', 46],
                  ['setSlot', 1, 47],
                  ['getSlot', 1],
                  ['setSlot', 0, 49],
                  ['getSlot', 0],
                  ['jumpIfFalsy', 51, 56],
                  ['call', 15, ['getExtendedPaddingTop'], []],
                  ['setSlot', 0, 53],
                  ['jump', 57],
                  ['setSlot', 0, [0]],
                  ['getSlot', 0],
                  ['call', 11, ['restoreToCount'], [21]],
                  ['set', 5, ['view'], 15],
                  ['set', 5, ['canvas'], 11],
                  ['set', 5, ['glyphs'], 40],
                  ['set', 5, ['top'], 57],
                  ['set', 5, ['clipped'], [false]],
                ],
                tries: [],
              }, [inputFor, core, quoteSpan, true, ignoreTopCount]),
            },
            clip: {
              params: [],
              returns: 'void',
              body: inu.jvm.routine({
                v: 1,
                source: `function () {
                  if (this.clipped || this.canvas === null || this.glyphs === null) return;
                  this.canvas.translate(0, -this.top);
                  try {
                    this.glyphs.clip(this.canvas);
                  } finally {
                    this.canvas.translate(0, this.top);
                  }
                  this.clipped = true;
                }`,
                captures: [],
                slots: 1,
                code: [
                  ['this'],
                  ['get', 0, ['clipped']],
                  ['setSlot', 0, 1],
                  ['jumpIfTruthy', 1, 7],
                  ['get', 0, ['canvas']],
                  ['eq', 4, [null]],
                  ['setSlot', 0, 5],
                  ['getSlot', 0],
                  ['setSlot', 0, 7],
                  ['jumpIfTruthy', 7, 13],
                  ['get', 0, ['glyphs']],
                  ['eq', 10, [null]],
                  ['setSlot', 0, 11],
                  ['getSlot', 0],
                  ['jumpIfFalsy', 13, 16],
                  ['return'],
                  ['get', 0, ['canvas']],
                  ['get', 0, ['top']],
                  ['neg', 17],
                  ['call', 16, ['translate'], [[0], 18]],
                  ['get', 0, ['glyphs']],
                  ['get', 0, ['canvas']],
                  ['call', 20, ['clip'], [21]],
                  ['get', 0, ['canvas']],
                  ['get', 0, ['top']],
                  ['call', 23, ['translate'], [[0], 24]],
                  ['jump', 32],
                  ['catch'],
                  ['get', 0, ['canvas']],
                  ['get', 0, ['top']],
                  ['call', 28, ['translate'], [[0], 29]],
                  ['throw', 27],
                  ['set', 0, ['clipped'], [true]],
                ],
                tries: [[20, 23, 27]],
              }),
            },
            finish: {
              params: ['android.view.View'],
              returns: 'void',
              body: inu.jvm.routine({
                v: 1,
                source: `function (view) {
                  if (this.view !== view) return;
                  const clipped = this.clipped;
                  const glyphs = this.glyphs;
                  this.view = null;
                  this.canvas = null;
                  this.glyphs = null;
                  this.top = 0;
                  this.clipped = false;
                  if (!clipped && glyphs !== null) glyphs.clear();
                }`,
                captures: [],
                slots: 1,
                code: [
                  ['this'],
                  ['get', 0, ['view']],
                  ['arg', [0]],
                  ['ne', 1, 2],
                  ['jumpIfFalsy', 3, 6],
                  ['return'],
                  ['get', 0, ['clipped']],
                  ['get', 0, ['glyphs']],
                  ['set', 0, ['view'], [null]],
                  ['set', 0, ['canvas'], [null]],
                  ['set', 0, ['glyphs'], [null]],
                  ['set', 0, ['top'], [0]],
                  ['set', 0, ['clipped'], [false]],
                  ['not', 6],
                  ['setSlot', 0, 13],
                  ['jumpIfFalsy', 13, 18],
                  ['ne', 7, [null]],
                  ['setSlot', 0, 16],
                  ['getSlot', 0],
                  ['jumpIfFalsy', 18, 21],
                  ['call', 7, ['clear'], []],
                ],
                tries: [],
              }),
            },
          },
        });
        const state = new QuoteClip();
        try {
          const off = inu.xposed.hookMethod(textDraw, {
            before: inu.xposed.routine({
              v: 1,
              source: `(ctx) => {
                if (state.view !== ctx.thisObject) return;
                if (!state.clipped) state.clip();
              }`,
              captures: ['state'],
              slots: 0,
              code: [
                ['capture', 0],
                ['get', 0, ['view']],
                ['this'],
                ['ne', 1, 2],
                ['jumpIfFalsy', 3, 6],
                ['return'],
                ['get', 0, ['clipped']],
                ['not', 6],
                ['jumpIfFalsy', 7, 10],
                ['call', 0, ['clip'], []],
              ],
              tries: [],
            }, [state]),
          });
          if (typeof off === 'function') hookDisposers.push(off);
          return state;
        } catch (error) {
          diagnostic('warn', '[TextAnimation] Late text draw hook unavailable:', error);
          return null;
        }
      }

      // Minimal unit-test fallback when inu.xposed.routine is unavailable.
      const array = inu.jvm.cls('java.lang.reflect.Array');
      let activeView = null;
      let activeCanvas = null;
      let activeGlyphs = null;
      let activeTop = 0;
      let clipped = false;

      try {
        const off = inu.xposed.hookMethod(textDraw, {
          before(ctx) {
            if (!activeView || clipped) return;
            try {
              if (!activeView.call('equals', ctx.thisObject)) return;
              // TextView can receive a wrapper that suppresses clipping on the real canvas.
              activeCanvas.call('translate(FF)V', 0, -activeTop);
              try { activeGlyphs.call('clip(Landroid/graphics/Canvas;)V', activeCanvas); }
              finally { activeCanvas.call('translate(FF)V', 0, activeTop); }
              clipped = true;
            } catch (error) {
              diagnostic('warn', '[TextAnimation] Could not apply quote glyph clipping:', error);
            }
          },
        });
        if (typeof off === 'function') hookDisposers.push(off);
        textHookInstalled = true;
      } catch (error) {
        diagnostic('warn', '[TextAnimation] Late text draw hook unavailable:', error);
      }

      return {
        defer(view, canvas) {
          activeView = null;
          activeCanvas = null;
          activeGlyphs = null;
          activeTop = 0;
          clipped = false;
          if (!canvas) return;
          const input = inputFor.invoke(core, view);
          const saveCount = Number(input.getField('clip'));
          if (saveCount < 0) return;
          const text = view.call('getText()Landroid/text/Editable;');
          if (!text) return;
          const quotes = text.call('getSpans(IILjava/lang/Class;)[Ljava/lang/Object;', 0, text.call('length()I'), quoteSpan);
          if (array.callStatic('getLength(Ljava/lang/Object;)I', quotes) === 0) return;
          const glyphs = input.getField('glyphs');
          const top = textHookInstalled && !ignoreTopCount?.get(view) ? Number(view.call('getExtendedPaddingTop()I')) : 0;
          // Let Telegram paint the quote before masking the native glyphs.
          canvas.call('restoreToCount(I)V', saveCount);
          activeView = view;
          activeCanvas = canvas;
          activeGlyphs = glyphs;
          activeTop = top;
          clipped = false;
        },
        finish(view) {
          if (!activeView || !activeView.call('equals', view)) return;
          const wasClipped = clipped;
          const glyphs = activeGlyphs;
          activeView = null;
          activeCanvas = null;
          activeGlyphs = null;
          activeTop = 0;
          clipped = false;
          if (!wasClipped && glyphs) glyphs.call('clear()V');
        },
      };
    } catch (error) {
      diagnostic('warn', '[TextAnimation] Quote clipping unavailable:', error);
      return null;
    }
  }

  function bindHooks() {
    if (!xposedBridge) return;
    for (const off of hookDisposers) {
      try { off(); } catch (_) {}
    }
    hookDisposers.length = 0;

    let pendingHooks = null;
    try {
      pendingHooks = xposedBridge.getStaticField('pendingHooks');
    } catch (e) {
      diagnostic('warn', '[TextAnimation] Failed to access pendingHooks:', e);
    }

    if (!pendingHooks) return;

    const useRoutines = typeof inu.xposed?.routine === 'function'
      && typeof inu.jvm?.routine === 'function'
      && typeof inu.jvm?.defineClass === 'function';
    const size = Number(pendingHooks.call('size'));
    diagnostic('log', `[TextAnimation] Binding ${size} hooks to inu.xposed...`);

    for (let i = 0; i < size; i++) {
      const entry = pendingHooks.call('get', i);
      const method = entry.call('getMethod');
      const callback = entry.call('getCallback');
      if (!method || !callback) continue;

      try {
        // The embedded core registers its DrawHook before the cursor and send hooks.
        const quoteClip = i === 0 ? installQuoteClip(callback, useRoutines) : null;
        const off = useRoutines
          ? inu.xposed.hookMethod(method, quoteClip ? {
            before: inu.xposed.routine({
              v: 1,
              source: `(ctx) => {
                const n = ctx.args.length;
                const a0 = n > 0 ? ctx.args[0] : null;
                const a1 = n > 1 ? ctx.args[1] : null;
                const a2 = n > 2 ? ctx.args[2] : null;
                const newArg0 = xposedBridge.callBefore(callback, method, ctx.thisObject, a0, a1, a2);
                if (newArg0 !== null && n > 0) ctx.args[0] = newArg0;
                state.defer(ctx.thisObject, a0);
              }`,
              captures: ['xposedBridge', 'callback', 'method', 'state'],
              slots: 1,
              code: [
                ['capture', 0],
                ['capture', 1],
                ['capture', 2],
                ['capture', 3],
                ['argCount'],
                ['gt', 4, [0]],
                ['jumpIfFalsy', 5, 10],
                ['arg', [0]],
                ['setSlot', 0, 7],
                ['jump', 11],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['gt', 4, [1]],
                ['jumpIfFalsy', 12, 17],
                ['arg', [1]],
                ['setSlot', 0, 14],
                ['jump', 18],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['gt', 4, [2]],
                ['jumpIfFalsy', 19, 24],
                ['arg', [2]],
                ['setSlot', 0, 21],
                ['jump', 25],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['this'],
                ['call', 0, ['callBefore'], [1, 2, 26, 11, 18, 25]],
                ['ne', 27, [null]],
                ['setSlot', 0, 28],
                ['jumpIfFalsy', 28, 33],
                ['gt', 4, [0]],
                ['setSlot', 0, 31],
                ['getSlot', 0],
                ['jumpIfFalsy', 33, 36],
                ['setArg', [0], 27],
                ['call', 3, ['defer'], [26, 11]],
              ],
              tries: [],
            }, [xposedBridge, callback, method, quoteClip]),
            after: inu.xposed.routine({
              v: 1,
              source: `(ctx) => {
                const n = ctx.args.length;
                const a0 = n > 0 ? ctx.args[0] : null;
                const a1 = n > 1 ? ctx.args[1] : null;
                const a2 = n > 2 ? ctx.args[2] : null;
                try {
                  state.finish(ctx.thisObject);
                } finally {
                  xposedBridge.callAfter(callback, method, ctx.thisObject, a0, a1, a2, ctx.returnValue, ctx.throwable);
                }
              }`,
              captures: ['state', 'xposedBridge', 'callback', 'method'],
              slots: 1,
              code: [
                ['capture', 0],
                ['capture', 1],
                ['capture', 2],
                ['capture', 3],
                ['argCount'],
                ['gt', 4, [0]],
                ['jumpIfFalsy', 5, 10],
                ['arg', [0]],
                ['setSlot', 0, 7],
                ['jump', 11],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['gt', 4, [1]],
                ['jumpIfFalsy', 12, 17],
                ['arg', [1]],
                ['setSlot', 0, 14],
                ['jump', 18],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['gt', 4, [2]],
                ['jumpIfFalsy', 19, 24],
                ['arg', [2]],
                ['setSlot', 0, 21],
                ['jump', 25],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['this'],
                ['call', 0, ['finish'], [26]],
                ['result'],
                ['throwable'],
                ['call', 1, ['callAfter'], [2, 3, 26, 11, 18, 25, 28, 29]],
                ['jump', 38],
                ['catch'],
                ['this'],
                ['result'],
                ['throwable'],
                ['call', 1, ['callAfter'], [2, 3, 33, 11, 18, 25, 34, 35]],
                ['throw', 32],
              ],
              tries: [[26, 28, 32]],
            }, [quoteClip, xposedBridge, callback, method]),
          } : {
            before: inu.xposed.routine({
              v: 1,
              source: `(ctx) => {
                const n = ctx.args.length;
                const a0 = n > 0 ? ctx.args[0] : null;
                const a1 = n > 1 ? ctx.args[1] : null;
                const a2 = n > 2 ? ctx.args[2] : null;
                const newArg0 = xposedBridge.callBefore(callback, method, ctx.thisObject, a0, a1, a2);
                if (newArg0 !== null && n > 0) ctx.args[0] = newArg0;
              }`,
              captures: ['xposedBridge', 'callback', 'method'],
              slots: 1,
              code: [
                ['capture', 0],
                ['capture', 1],
                ['capture', 2],
                ['argCount'],
                ['gt', 3, [0]],
                ['jumpIfFalsy', 4, 9],
                ['arg', [0]],
                ['setSlot', 0, 6],
                ['jump', 10],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['gt', 3, [1]],
                ['jumpIfFalsy', 11, 16],
                ['arg', [1]],
                ['setSlot', 0, 13],
                ['jump', 17],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['gt', 3, [2]],
                ['jumpIfFalsy', 18, 23],
                ['arg', [2]],
                ['setSlot', 0, 20],
                ['jump', 24],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['this'],
                ['call', 0, ['callBefore'], [1, 2, 25, 10, 17, 24]],
                ['ne', 26, [null]],
                ['setSlot', 0, 27],
                ['jumpIfFalsy', 27, 32],
                ['gt', 3, [0]],
                ['setSlot', 0, 30],
                ['getSlot', 0],
                ['jumpIfFalsy', 32, 35],
                ['setArg', [0], 26],
              ],
              tries: [],
            }, [xposedBridge, callback, method]),
            after: inu.xposed.routine({
              v: 1,
              source: `(ctx) => {
                const n = ctx.args.length;
                const a0 = n > 0 ? ctx.args[0] : null;
                const a1 = n > 1 ? ctx.args[1] : null;
                const a2 = n > 2 ? ctx.args[2] : null;
                xposedBridge.callAfter(callback, method, ctx.thisObject, a0, a1, a2, ctx.returnValue, ctx.throwable);
              }`,
              captures: ['xposedBridge', 'callback', 'method'],
              slots: 1,
              code: [
                ['capture', 0],
                ['capture', 1],
                ['capture', 2],
                ['argCount'],
                ['gt', 3, [0]],
                ['jumpIfFalsy', 4, 9],
                ['arg', [0]],
                ['setSlot', 0, 6],
                ['jump', 10],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['gt', 3, [1]],
                ['jumpIfFalsy', 11, 16],
                ['arg', [1]],
                ['setSlot', 0, 13],
                ['jump', 17],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['gt', 3, [2]],
                ['jumpIfFalsy', 18, 23],
                ['arg', [2]],
                ['setSlot', 0, 20],
                ['jump', 24],
                ['setSlot', 0, [null]],
                ['getSlot', 0],
                ['this'],
                ['result'],
                ['throwable'],
                ['call', 0, ['callAfter'], [1, 2, 25, 10, 17, 24, 26, 27]],
              ],
              tries: [],
            }, [xposedBridge, callback, method]),
          })
          : inu.xposed.hookMethod(method, {
            before(ctx) {
              try {
                const a0 = ctx.args && ctx.args.length > 0 ? ctx.args[0] : null;
                const a1 = ctx.args && ctx.args.length > 1 ? ctx.args[1] : null;
                const a2 = ctx.args && ctx.args.length > 2 ? ctx.args[2] : null;
                const newArg0 = xposedBridge.callStatic('callBefore', callback, method, ctx.thisObject, a0, a1, a2);
                if (newArg0 !== null && newArg0 !== undefined && ctx.args && ctx.args.length > 0) {
                  ctx.args[0] = newArg0;
                }
                quoteClip?.defer(ctx.thisObject, a0);
              } catch (e) {
                diagnostic('warn', '[TextAnimation] Hook before error:', e);
              }
            },
            after(ctx) {
              try {
                const a0 = ctx.args && ctx.args.length > 0 ? ctx.args[0] : null;
                const a1 = ctx.args && ctx.args.length > 1 ? ctx.args[1] : null;
                const a2 = ctx.args && ctx.args.length > 2 ? ctx.args[2] : null;
                try { quoteClip?.finish(ctx.thisObject); }
                finally {
                  xposedBridge.callStatic('callAfter', callback, method, ctx.thisObject, a0, a1, a2, ctx.returnValue || null, ctx.throwable || null);
                }
              } catch (e) {
                diagnostic('warn', '[TextAnimation] Hook after error:', e);
              }
            },
          });

        if (typeof off === 'function') {
          hookDisposers.push(off);
        }
      } catch (hookErr) {
        diagnostic('error', '[TextAnimation] inu.xposed.hookMethod failed:', hookErr);
      }
    }
  }

  function startCore() {
    try {
      const AppLoader = inu.jvm.cls('org.telegram.messenger.ApplicationLoader');
      const context = AppLoader.getStaticField('applicationContext');
      if (!context) throw new Error('ApplicationLoader.applicationContext is null');

      const parentClassLoader = context.call('getClassLoader');
      const Base64 = inu.jvm.cls('android.util.Base64');
      const payload = Base64.callStatic('decode', DEX_BASE64, 0);

      let loader = null;

      // Primary: InMemoryDexClassLoader (API >= 26)
      try {
        const ByteBuffer = inu.jvm.cls('java.nio.ByteBuffer');
        let byteBuffer = null;
        try {
          byteBuffer = ByteBuffer.callStatic('wrap([B)Ljava/nio/ByteBuffer;', payload);
        } catch (_) {
          byteBuffer = ByteBuffer.callStatic('wrap', payload);
        }

        const InMemoryDexClassLoader = inu.jvm.cls('dalvik.system.InMemoryDexClassLoader');
        try {
          loader = new InMemoryDexClassLoader(byteBuffer, parentClassLoader);
        } catch (_) {
          const ctor = InMemoryDexClassLoader.getDeclaredConstructor('(Ljava/nio/ByteBuffer;Ljava/lang/ClassLoader;)V');
          loader = ctor.newInstance(byteBuffer, parentClassLoader);
        }
      } catch (inMemErr) {
        diagnostic('warn', '[TextAnimation] InMemoryDexClassLoader failed, trying DexClassLoader:', inMemErr);
      }

      // Fallback: DexClassLoader via code-cache dir
      if (!loader) {
        const codeCache = String(context.call('getCodeCacheDir').call('getAbsolutePath'));
        const File = inu.jvm.cls('java.io.File');
        const dexFile = new File(codeCache, 'text_animation_reborn.dex');
        const dexPath = String(dexFile.call('getAbsolutePath'));

        try {
          if (dexFile.call('exists')) {
            dexFile.call('setWritable', true);
            dexFile.call('delete');
          }
        } catch (_) {}

        const FileOutputStream = inu.jvm.cls('java.io.FileOutputStream');
        const fos = new FileOutputStream(dexFile);
        try { fos.call('write', payload); }
        finally { fos.call('close'); }

        try { dexFile.call('setReadOnly'); } catch (_) {}
        try { dexFile.call('setWritable', false); } catch (_) {}

        const DexClassLoader = inu.jvm.cls('dalvik.system.DexClassLoader');
        try {
          loader = new DexClassLoader(dexPath, codeCache, null, parentClassLoader);
        } catch (_) {
          const ctor = DexClassLoader.getDeclaredConstructor('(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/ClassLoader;)V');
          loader = ctor.newInstance(dexPath, codeCache, null, parentClassLoader);
        }
      }

      coreClass = loader.call('loadClass', DEX_CLASS);
      xposedBridge = loader.call('loadClass', 'de.robv.android.xposed.XposedBridge');

      const bridgeApi = Number(coreClass.getStaticField('BRIDGE_API'));
      if (bridgeApi !== 1) {
        throw new Error(`Incompatible DEX bridge API: ${bridgeApi}`);
      }

      invokeBridge(coreClass, 'startBridge');
      syncSettings();
      bindHooks();
      diagnostic('log', '[TextAnimation] Core bridge and hooks wired successfully');
    } catch (err) {
      diagnostic('error', '[TextAnimation] Failed to start core bridge:', err);
      stopCore();
    }
  }

  function stopCore() {
    for (const off of hookDisposers) {
      try { off(); } catch (_) {}
    }
    hookDisposers.length = 0;

    if (coreClass) {
      try {
        invokeBridge(coreClass, 'onUnloadBridge');
      } catch (e) {
        diagnostic('error', '[TextAnimation] Failed to unload bridge:', e);
      } finally {
        coreClass = null;
        xposedBridge = null;
      }
    }
  }

  // ==========================================
  // 4. Settings UI
  // ==========================================
  const icon = (name) => {
    try {
      if (inu.android && typeof inu.android.resourceIcon === 'function') {
        return inu.android.resourceIcon(name);
      }
    } catch (_) {}
    return undefined;
  };

  let preview = null;
  let previewEdit = null;
  let previewListener = null;
  let previewTimer = null;
  let previewGeneration = 0;
  const previewFrames = [];
  const sample = 'Печатаю красиво';
  const head = 'Печатаю\n';
  const secondLine = 'И вторую строку';
  for (let n = 0; n <= sample.length; n++) previewFrames.push([sample.slice(0, n), null, 190]);
  previewFrames.push([sample, null, 1080]);
  for (let n = sample.length - 1; n >= 7; n--) previewFrames.push([sample.slice(0, n), null, 210]);
  previewFrames.push([head, null, 720]);
  for (let n = 1; n <= secondLine.length; n++) previewFrames.push([head + secondLine.slice(0, n), null, 170]);
  previewFrames.push([head + secondLine, head.length, 2100], ['', null, 960]);

  let Looper = null;
  let mainHandler = null;
  try {
    Looper = inu.jvm.cls('android.os.Looper');
    const Handler = inu.jvm.cls('android.os.Handler');
    mainHandler = new Handler(Looper.callStatic('getMainLooper'));
  } catch (_) {}

  function stopPreview() {
    previewGeneration++;
    if (previewTimer !== null) clearTimeout(previewTimer);
    previewTimer = null;
  }

  function startPreview(edit) {
    stopPreview();
    const generation = previewGeneration;
    function tick(index) {
      if (generation !== previewGeneration) return;
      mainHandler.call('post', inu.jvm.runnable(() => {
        if (generation !== previewGeneration || !edit.call('isAttachedToWindow')) return;
        const [text, selection, delay] = previewFrames[index];
        edit.call('setText(Ljava/lang/CharSequence;)V', text);
        edit.call('setSelection(II)V', selection === null ? text.length : selection, text.length);
        edit.call('requestFocus');
        previewTimer = setTimeout(() => tick((index + 1) % previewFrames.length), delay);
      }));
    }
    previewTimer = setTimeout(() => tick(0), 350);
  }

  function createPreview() {
    const context = inu.jvm.cls('org.telegram.messenger.ApplicationLoader').getStaticField('applicationContext');
    const Theme = inu.jvm.cls('org.telegram.ui.ActionBar.Theme');
    const AndroidUtilities = inu.jvm.cls('org.telegram.messenger.AndroidUtilities');
    const dp = (n) => AndroidUtilities.callStatic('dp(F)I', n);
    const color = (key) => Theme.callStatic('getColor(I)I', Theme.getStaticField(key));
    const root = new (inu.jvm.cls('android.widget.LinearLayout'))(context);
    root.call('setOrientation', 1);
    root.call('setPadding', dp(21), dp(10), dp(21), dp(12));
    const EditText = inu.jvm.cls('org.telegram.ui.Components.EditTextCaption');
    const edit = EditText.getDeclaredConstructor('(Landroid/content/Context;Lorg/telegram/ui/ActionBar/Theme$ResourcesProvider;)V').newInstance(context, null);
    edit.call('setShowSoftInputOnFocus', false);
    edit.call('setSingleLine', false);
    edit.call('setMaxLines', 2);
    edit.call('setTextSize(IF)V', 1, 18);
    edit.call('setGravity', 19);
    edit.call('setPadding', 0, 0, 0, 0);
    edit.call('setBackground', null);
    edit.call('setTextColor(I)V', color('key_chat_messagePanelText'));
    edit.call('setCursorColor', color('key_chat_messagePanelCursor'));
    edit.call('setContentDescription', 'Предпросмотр анимации текста');
    const Params = inu.jvm.cls('android.widget.LinearLayout$LayoutParams');
    root.call('addView(Landroid/view/View;Landroid/view/ViewGroup$LayoutParams;)V', edit, new Params(-1, dp(80)));
    const AttachListener = inu.jvm.defineClass({
      interfaces: [inu.jvm.cls('android.view.View$OnAttachStateChangeListener')],
      methods: {
        onViewAttachedToWindow: { params: ['android.view.View'], returns: 'void', body: () => startPreview(edit) },
        onViewDetachedFromWindow: { params: ['android.view.View'], returns: 'void', body: () => stopPreview() },
      },
    });
    previewEdit = edit;
    previewListener = new AttachListener();
    edit.call('addOnAttachStateChangeListener', previewListener);
    preview = root;
  }

  const settingsPage = inu.ui.settingsPage({
    title: 'Text Animation',
    items: () => {
      if (!preview) {
        try { createPreview(); }
        catch (error) { diagnostic('error', '[TextAnimation] Preview failed:', error); }
      }
      return [
      inu.ui.check({
        id: 'diagnosticLogging',
        text: 'Диагностическое логирование',
        checked: logging,
        onChange: value => {
          localStorage.setItem('diagnosticLogging', String(value));
          logging = value;
          settingsPage.invalidate();
        },
      }),
      ...(logging ? [
        inu.ui.button({
          id: 'copyLogs',
          text: 'Скопировать журнал',
          icon: icon('msg_copy'),
          onClick: () => {
            if (!diagnosticLogs.length) return inu.ui.toast('Журнал пуст');
            try {
              inu.clipboard.write(diagnosticLogs.join('\n'));
            } catch (_) {
              return inu.ui.toast('Не удалось скопировать журнал');
            }
            inu.ui.toast('Журнал скопирован');
          },
        }),
        inu.ui.button({
          id: 'clearLogs',
          text: 'Очистить журнал',
          icon: icon('msg_clear'),
          onClick: () => {
            diagnosticLogs.length = 0;
            inu.ui.toast('Журнал очищен');
          },
        }),
      ] : []),
      inu.ui.header('Предпросмотр'),
      ...(preview ? [inu.android.nativeView(preview)] : []),
      // 1. Появление
      inu.ui.header('Появление'),
      inu.ui.select({
        id: 'speed',
        text: 'Скорость',
        icon: icon('msg_speed'),
        items: ['Быстро', 'Обычно', 'Плавно', 'Медленно'],
        selected: clamp(getSetting('speed', DEFAULTS.speed), 0, 3),
        onChange: (idx) => {
          setSetting('speed', idx);
          syncSettings();
        },
      }),
      inu.ui.select({
        id: 'easing_curve',
        text: 'Характер анимации',
        icon: icon('msg_photo_curve'),
        items: ['Мягко', 'Линейно', 'Плавно', 'С перелётом', 'Пружина', 'Отскок'],
        selected: clamp(getSetting('easing_curve', DEFAULTS.easing_curve), 0, 5),
        onChange: (idx) => {
          setSetting('easing_curve', idx);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'blur_enabled',
        text: 'Из размытия',
        icon: icon('msg_blur_radial'),
        checked: Boolean(getSetting('blur_enabled', DEFAULTS.blur_enabled)),
        onChange: (v) => {
          setSetting('blur_enabled', v);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'slide_enabled',
        text: 'Наплыв сверху',
        icon: icon('msg_download'),
        checked: Boolean(getSetting('slide_enabled', DEFAULTS.slide_enabled)),
        onChange: (v) => {
          setSetting('slide_enabled', v);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'scale_enabled',
        text: 'Рост из точки',
        icon: icon('msg_zoomin'),
        checked: Boolean(getSetting('scale_enabled', DEFAULTS.scale_enabled)),
        onChange: (v) => {
          setSetting('scale_enabled', v);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'rotate_enabled',
        text: 'Поворот',
        icon: icon('msg_retry'),
        checked: Boolean(getSetting('rotate_enabled', DEFAULTS.rotate_enabled)),
        onChange: (v) => {
          setSetting('rotate_enabled', v);
          syncSettings();
        },
      }),

      // 2. Удаление
      inu.ui.header('Удаление'),
      inu.ui.check({
        id: 'delete_ghost_enabled',
        text: 'Тень исчезновения',
        icon: icon('msg_delete'),
        checked: Boolean(getSetting('delete_ghost_enabled', DEFAULTS.delete_ghost_enabled)),
        onChange: (v) => {
          setSetting('delete_ghost_enabled', v);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'delete_anim_enabled',
        text: 'Осыпание',
        icon: icon('msg_clear'),
        checked: Boolean(getSetting('delete_anim_enabled', DEFAULTS.delete_anim_enabled)),
        onChange: (v) => {
          setSetting('delete_anim_enabled', v);
          syncSettings();
        },
      }),
      inu.ui.select({
        id: 'burst_style',
        text: 'Во что осыпаться',
        icon: icon('media_magic_cut'),
        items: ['Пыль', 'Снежинки', 'Лепестки сакуры', 'Буквы', 'Падающие буквы'],
        selected: clamp(getSetting('burst_style', DEFAULTS.burst_style), 0, 4),
        onChange: (idx) => {
          setSetting('burst_style', idx);
          syncSettings();
        },
      }),
      inu.ui.select({
        id: 'burst_amount',
        text: 'Количество частиц',
        icon: icon('msg_photo_settings'),
        items: ['Мало', 'Средне', 'Много', 'Максимум'],
        selected: clamp(getSetting('burst_amount', DEFAULTS.burst_amount), 0, 3),
        onChange: (idx) => {
          setSetting('burst_amount', idx);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'send_burst_enabled',
        text: 'Взрыв в кнопку отправки',
        icon: icon('msg_send'),
        checked: Boolean(getSetting('send_burst_enabled', DEFAULTS.send_burst_enabled)),
        onChange: (v) => {
          setSetting('send_burst_enabled', v);
          syncSettings();
        },
      }),

      // 3. Курсор
      inu.ui.header('Курсор'),
      inu.ui.check({
        id: 'cursor_enabled',
        text: 'Плавный курсор',
        icon: icon('msg_edit'),
        checked: Boolean(getSetting('cursor_enabled', DEFAULTS.cursor_enabled)),
        onChange: (v) => {
          setSetting('cursor_enabled', v);
          syncSettings();
        },
      }),
      inu.ui.select({
        id: 'cursor_pace',
        text: 'Скорость курсора',
        icon: icon('msg_speed'),
        items: ['Плавно', 'Обычно', 'Быстро', 'Очень быстро'],
        selected: clamp(getSetting('cursor_pace', DEFAULTS.cursor_pace), 0, 3),
        onChange: (idx) => {
          setSetting('cursor_pace', idx);
          syncSettings();
        },
      }),
      inu.ui.select({
        id: 'cursor_shape',
        text: 'Форма курсора',
        icon: icon('msg_photoeditor'),
        items: ['Обычный', 'Тонкий', 'Жирный', 'Блок', 'Подчёркивание'],
        selected: clamp(getSetting('cursor_shape', DEFAULTS.cursor_shape), 0, 4),
        onChange: (idx) => {
          setSetting('cursor_shape', idx);
          syncSettings();
        },
      }),
      inu.ui.select({
        id: 'cursor_color',
        text: 'Цвет курсора',
        icon: icon('msg_palette'),
        items: ['В тему', 'Акцентный', 'Переливающийся'],
        selected: clamp(getSetting('cursor_color', DEFAULTS.cursor_color), 0, 2),
        onChange: (idx) => {
          setSetting('cursor_color', idx);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'cursor_blink_enabled',
        text: 'Мягкое мигание',
        icon: icon('msg_autodelete'),
        checked: Boolean(getSetting('cursor_blink_enabled', DEFAULTS.cursor_blink_enabled)),
        onChange: (v) => {
          setSetting('cursor_blink_enabled', v);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'liquid_cursor_enabled',
        text: 'Жидкий курсор',
        icon: icon('msg_photo_curve'),
        checked: Boolean(getSetting('liquid_cursor_enabled', DEFAULTS.liquid_cursor_enabled)),
        onChange: (v) => {
          setSetting('liquid_cursor_enabled', v);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'liquid_selection_enabled',
        text: 'Жидкое выделение',
        icon: icon('msg_select'),
        checked: Boolean(getSetting('liquid_selection_enabled', DEFAULTS.liquid_selection_enabled)),
        onChange: (v) => {
          setSetting('liquid_selection_enabled', v);
          syncSettings();
        },
      }),
      inu.ui.check({
        id: 'cursor_trail_enabled',
        text: 'След курсора',
        icon: icon('msg_blur_linear'),
        checked: Boolean(getSetting('cursor_trail_enabled', DEFAULTS.cursor_trail_enabled)),
        onChange: (v) => {
          setSetting('cursor_trail_enabled', v);
          syncSettings();
        },
      }),

      // 4. Отклик
      inu.ui.header('Отклик'),
      inu.ui.check({
        id: 'haptic_enabled',
        text: 'Вибро-отклик',
        icon: icon('msg_notifications'),
        checked: Boolean(getSetting('haptic_enabled', DEFAULTS.haptic_enabled)),
        onChange: (v) => {
          setSetting('haptic_enabled', v);
          syncSettings();
        },
      }),

      // 5. Управление
      inu.ui.separator(),
      inu.ui.button({
        text: 'Сбросить настройки',
        icon: icon('msg_retry'),
        onClick: () => {
          for (const key of Object.keys(DEFAULTS)) {
            setSetting(key, DEFAULTS[key]);
          }
          syncSettings();
          if (typeof settingsPage.invalidate === 'function') {
            settingsPage.invalidate();
          }
        },
      }),
    ];
    },
  });

  // ==========================================
  // 5. Initialization & Disposal
  // ==========================================
  inu.registerSettings(settingsPage);
  startCore();

  inu.onUnload(() => {
    stopPreview();
    if (previewEdit || previewListener || preview) {
      const edit = previewEdit;
      const listener = previewListener;
      const root = preview;
      const disposePreview = () => {
        if (edit && listener) {
          try { edit.call('removeOnAttachStateChangeListener', listener); } catch (_) {}
        }
        if (root) {
          try { root.call('getParent')?.call('removeView', root); } catch (_) {}
        }
        previewEdit = null;
        previewListener = null;
        preview = null;
      };
      let onMain = false;
      try {
        const mainLooper = Looper?.callStatic('getMainLooper');
        onMain = Boolean(mainLooper && typeof mainLooper.call === 'function' && mainLooper.call('equals', Looper.callStatic('myLooper')));
      } catch (_) {}
      if (onMain) {
        disposePreview();
      } else {
        let posted = false;
        try {
          if (mainHandler) {
            const FutureTask = inu.jvm.cls('java.util.concurrent.FutureTask');
            const timeUnitMillis = inu.jvm.cls('java.util.concurrent.TimeUnit').getStaticField('MILLISECONDS');
            const cleanup = new FutureTask(inu.jvm.runnable(disposePreview), null);
            if (mainHandler.call('post', cleanup)) {
              posted = true;
              try {
                cleanup.call('get(JLjava/util/concurrent/TimeUnit;)Ljava/lang/Object;', 500, timeUnitMillis);
              } catch (err) {
                diagnostic('warn', '[TextAnimation] Preview unload wait failed:', err);
              }
            }
          }
        } catch (err) {
          diagnostic('warn', '[TextAnimation] Preview unload post failed:', err);
        }
        if (!posted) {
          disposePreview();
        } else {
          previewEdit = null;
          previewListener = null;
          preview = null;
        }
      }
    }
    stopCore();
  });
})();
