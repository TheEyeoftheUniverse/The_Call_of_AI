/* h5/sfx.js — 程序生成音效的播放层(Web Audio API)
 *
 * 用法:
 *   Sfx.play('ui_tap', { volume: 0.8, rate: 1 });
 *   Sfx.loop('ambience_house', { fadeIn: 2000, volume: 0.35 });
 *   Sfx.stop('ambience_house', 1500);
 *   Sfx.setEnabled(false);
 *
 * 约定:
 *   - 音效名 = assets/sfx/<name>.m4a 去掉扩展名。
 *   - 首次用户交互(pointerdown / keydown)时创建并 resume AudioContext;此前只预取字节。
 *   - 开关跟随 localStorage['ui-settings'].sound(默认 true),监听 storage 与
 *     自定义事件 tcoai:settings;关掉时停掉正在循环的声音。
 *   - 弱化恐怖开关(window.tcoaiReduceHorror())为真时,惊吓类音效完全不播放,
 *     环境音音量 ×0.5;其余音效照常。
 *   - 任何失败静默降级,不抛错,也不阻塞页面。
 */
(function () {
  'use strict';

  var BASE = 'assets/sfx/';
  var NAMES = [
    'ui_tap', 'ui_page', 'ambience_house', 'heartbeat', 'sting_threat',
    'whisper', 'dice_roll', 'dice_land', 'knock', 'glitch'
  ];

  // 弱化恐怖时完全不播放的惊吓音效
  var SILENT_WHEN_REDUCED = { sting_threat: 1, whisper: 1, heartbeat: 1, knock: 1, glitch: 1 };
  // 弱化恐怖时降低音量的其余音效(倍数)
  var QUIET_WHEN_REDUCED = { ambience_house: 0.5 };

  var DEFAULT_VOLUME = 0.8;
  var LOOP_FADE_IN = 2000;   // loop 默认淡入 ms
  var STOP_FADE = 1000;      // stop 默认淡出 ms
  var FADE_IN = 0.006;       // 单次播放的起音(秒),防止起点爆音
  var FADE_OUT = 0.030;      // 单次播放的收尾(秒)

  var ctx = null;
  var buffers = {};      // name -> AudioBuffer
  var raw = {};          // name -> ArrayBuffer(还没解码的预取字节)
  var loading = {};      // name -> Promise
  var loops = {};        // name -> handle
  var wantedLoops = {};  // name -> opts：业务层「想要循环」的登记。设置关音效时只挂起
                         // 正在响的循环（不销登记），重新开音效时按登记恢复——否则
                         // 设置里开关一次，环境音就永远回不来（2026-11-28 主开发者报障）
  var overrideEnabled = null;  // setEnabled() 显式覆盖;null 表示跟随设置
  var resumeHooked = false;
  var preloaded = false;

  // ---------------------------------------------------------------- 设置
  function settingsSound() {
    try {
      var s = JSON.parse(localStorage.getItem('ui-settings') || '{}');
      return !s || s.sound !== false;
    } catch (e) {
      return true;
    }
  }

  function enabled() {
    return overrideEnabled === null ? settingsSound() : overrideEnabled;
  }

  function reduceHorror() {
    try {
      return typeof window.tcoaiReduceHorror === 'function' && !!window.tcoaiReduceHorror();
    } catch (e) {
      return false;
    }
  }

  function normVolume(v) {
    if (typeof v !== 'number' || !isFinite(v)) return DEFAULT_VOLUME;
    return Math.max(0, Math.min(1, v));
  }

  function gainFor(name, opts) {
    var v = normVolume(opts && opts.volume);
    if (QUIET_WHEN_REDUCED[name] && reduceHorror()) v *= QUIET_WHEN_REDUCED[name];
    return v;
  }

  function rateFor(opts) {
    var r = opts && opts.rate;
    if (typeof r !== 'number' || !isFinite(r) || r <= 0) return 1;
    return Math.max(0.25, Math.min(4, r));
  }

  // ---------------------------------------------------------------- 上下文
  function ensureContext() {
    if (ctx) return ctx;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    } catch (e) {
      ctx = null;
      return null;
    }
    // 上下文就绪后把预取到的字节解码成 AudioBuffer
    for (var i = 0; i < NAMES.length; i++) {
      if (raw[NAMES[i]]) load(NAMES[i]);
    }
    return ctx;
  }

  function resume() {
    try {
      if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        var p = ctx.resume();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) { /* 忽略 */ }
  }

  // ---------------------------------------------------------------- 加载
  function fetchRaw(name) {
    return fetch(BASE + name + '.m4a').then(function (res) {
      if (!res || (res.ok === false)) throw new Error('sfx fetch failed: ' + name);
      return res.arrayBuffer();
    }).then(function (ab) {
      raw[name] = ab;
      return ab;
    });
  }

  function preload() {
    if (preloaded) return;
    preloaded = true;
    for (var i = 0; i < NAMES.length; i++) {
      (function (n) {
        if (!raw[n] && !buffers[n]) fetchRaw(n).catch(function () {});
      })(NAMES[i]);
    }
  }

  function load(name) {
    if (buffers[name]) return Promise.resolve(buffers[name]);
    if (loading[name]) return loading[name];
    var c = ctx;
    if (!c) return Promise.resolve(null);

    var p = (raw[name] ? Promise.resolve(raw[name]) : fetchRaw(name))
      .then(function (ab) {
        delete raw[name];
        return new Promise(function (resolve, reject) {
          try {
            c.decodeAudioData(ab, resolve, reject);
          } catch (e) {
            reject(e);
          }
        });
      })
      .then(function (buf) {
        if (buf) buffers[name] = buf;
        return buf || null;
      })
      .catch(function () {
        return null;  // 缺文件 / 解码失败:静默
      });

    loading[name] = p;
    p.then(function () { delete loading[name]; });
    return p;
  }

  // ---------------------------------------------------------------- 播放
  function start(name, buf, gainValue, rate, isLoop, fadeInMs) {
    var c = ctx;
    if (!c || !buf) return null;

    var src = c.createBufferSource();
    src.buffer = buf;
    try { src.playbackRate.value = rate; } catch (e) { /* 某些浏览器会在特定取值报错 */ }

    var node = c.createGain();
    src.connect(node);
    node.connect(c.destination);

    var handle = {
      name: name,
      source: src,
      gain: node,
      loop: !!isLoop,
      stopped: false,
      stop: function (fadeMs) { stopHandle(handle, fadeMs); }
    };

    var now = c.currentTime;
    try {
      if (isLoop) {
        src.loop = true;
        var fi = Math.max(0.01, (fadeInMs || 0) / 1000);
        node.gain.setValueAtTime(0, now);
        node.gain.linearRampToValueAtTime(gainValue, now + fi);
        src.start(now);
        loops[name] = handle;
      } else {
        var dur = buf.duration / (rate > 0 ? rate : 1);
        var inSec = Math.min(FADE_IN, dur * 0.2);
        var tail = Math.min(FADE_OUT, Math.max(0.002, dur * 0.25));
        node.gain.setValueAtTime(0, now);
        node.gain.linearRampToValueAtTime(gainValue, now + inSec);
        node.gain.setValueAtTime(gainValue, now + Math.max(inSec + 0.001, dur - tail));
        node.gain.linearRampToValueAtTime(0, now + dur);
        src.start(now);
        src.stop(now + dur + 0.02);
        src.onended = function () {
          try { src.disconnect(); node.disconnect(); } catch (e) { /* 忽略 */ }
        };
      }
    } catch (e) {
      try { node.disconnect(); src.disconnect(); } catch (e2) { /* 忽略 */ }
      return null;
    }
    return handle;
  }

  function stopHandle(handle, fadeMs) {
    if (!handle || handle.stopped) return;
    handle.stopped = true;
    if (!ctx) return;
    var ms = (typeof fadeMs === 'number' && isFinite(fadeMs) && fadeMs >= 0) ? fadeMs : STOP_FADE;
    var sec = ms / 1000;
    var now = ctx.currentTime;
    try {
      var g = handle.gain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0, now + Math.max(0.001, sec));
      handle.source.stop(now + Math.max(0.001, sec) + 0.02);
    } catch (e) {
      try { handle.source.stop(); } catch (e2) { /* 已经停了 */ }
    }
  }

  function play(name, opts) {
    try {
      if (NAMES.indexOf(name) < 0) return null;
      if (reduceHorror() && SILENT_WHEN_REDUCED[name]) return null;
      if (!enabled()) return null;
      var c = ensureContext();
      if (!c) return null;
      resume();

      var gainValue = gainFor(name, opts);
      if (gainValue <= 0) return null;
      var rate = rateFor(opts);

      if (buffers[name]) return start(name, buffers[name], gainValue, rate, false, 0);

      load(name).then(function (buf) {
        if (!buf || !enabled()) return;
        start(name, buf, gainFor(name, opts), rate, false, 0);
      });
      return null;
    } catch (e) {
      return null;
    }
  }

  function loop(name, opts) {
    try {
      if (NAMES.indexOf(name) < 0) return null;
      wantedLoops[name] = opts || {};
      if (reduceHorror() && SILENT_WHEN_REDUCED[name]) return null;
      if (loops[name]) return loops[name];      // 幂等:同一名字不叠两层
      if (!enabled()) return null;
      var c = ensureContext();
      if (!c) return null;
      resume();

      var gainValue = gainFor(name, opts);
      if (gainValue <= 0) return null;
      var rate = rateFor(opts);
      var fadeIn = (opts && typeof opts.fadeIn === 'number' && isFinite(opts.fadeIn))
        ? Math.max(0, opts.fadeIn) : LOOP_FADE_IN;

      if (buffers[name]) return start(name, buffers[name], gainValue, rate, true, fadeIn);

      load(name).then(function (buf) {
        if (!buf || !enabled() || loops[name]) return;
        start(name, buf, gainFor(name, opts), rate, true, fadeIn);
      });
      return null;
    } catch (e) {
      return null;
    }
  }

  function stop(name, fadeMs) {
    try {
      if (name) {
        delete wantedLoops[name];
        var h = loops[name];
        if (h) {
          delete loops[name];
          stopHandle(h, fadeMs);
        }
        return;
      }
      // 不传名字:停掉全部循环（登记一并销掉）
      wantedLoops = {};
      var keys = Object.keys(loops);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var handle = loops[k];
        delete loops[k];
        stopHandle(handle, fadeMs);
      }
    } catch (e) { /* 忽略 */ }
  }

  // 挂起：只停正在响的循环，保留 wantedLoops 登记（设置关音效专用）
  function suspendLoops(fadeMs) {
    var keys = Object.keys(loops);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var handle = loops[k];
      delete loops[k];
      stopHandle(handle, fadeMs);
    }
  }

  // 恢复：按登记把被挂起的循环重新拉起来（设置重开音效专用）
  function resumeLoops() {
    var keys = Object.keys(wantedLoops);
    for (var i = 0; i < keys.length; i++) {
      if (!loops[keys[i]]) loop(keys[i], wantedLoops[keys[i]]);
    }
  }

  function setEnabled(v) {
    try {
      overrideEnabled = !!v;
      if (!overrideEnabled) {
        suspendLoops(400);
      } else {
        ensureContext();
        resume();
        resumeLoops();
      }
    } catch (e) { /* 忽略 */ }
  }

  // ---------------------------------------------------------------- 事件
  function hookEvents() {
    // 设置变化:关掉时挂起循环声（保留登记），重新打开时按登记恢复
    function onSettings() {
      try {
        if (!enabled()) suspendLoops(400);
        else resumeLoops();
      } catch (e) { /* 忽略 */ }
    }
    try {
      window.addEventListener('storage', onSettings);
      window.addEventListener('tcoai:settings', onSettings);
    } catch (e) { /* 忽略 */ }

    if (resumeHooked) return;
    resumeHooked = true;
    // 首次真实交互:建上下文、resume,并把全部音效解码进缓存(预取没赶上也没关系,load 自己会补)
    function unlock() {
      ensureContext();
      resume();
      for (var i = 0; i < NAMES.length; i++) load(NAMES[i]);
    }
    try {
      window.addEventListener('pointerdown', unlock, { capture: true, once: true });
      window.addEventListener('keydown', unlock, { capture: true, once: true });
    } catch (e) {
      try { window.addEventListener('pointerdown', unlock, true); } catch (e2) { /* 忽略 */ }
    }
  }

  hookEvents();
  preload();

  window.Sfx = {
    play: play,
    loop: loop,
    stop: stop,
    setEnabled: setEnabled
  };
})();
