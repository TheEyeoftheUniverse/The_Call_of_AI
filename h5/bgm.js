/* h5/bgm.js — 背景音乐层（HTMLAudio 双轨交叉淡化）
 *
 * 曲目（主开发者 2026-11-28 提供，原文件无损压入，不转码）：
 *   explore = assets/bgm-explore.mp3（Shadows in the Dust）
 *   chase   = assets/bgm-chase.mp3（Following Close）：管家追逐激活期间循环
 *
 * 规则（主开发者 2026-11-28 定）：
 *   - 还没进游戏（主页等「外面」）就要开始播探索曲，进游戏后不断档续播；
 *     受浏览器自动播放策略限制，最早在用户第一次点击/按键后起播。
 *   - 管家追逐激活切追逐曲、结束切回，切换一律淡入淡出交叉过渡，不硬切。
 *   - 触发任何结局时淡出结束；回到主页后按「外面也要播」重新淡入。
 *   - 音量统一：两轨同一目标音量，且整体压在音效之下
 *     （Sfx 单次音效默认 0.8，本层主音量 0.3）。
 *   - 开关跟随 localStorage['ui-settings'].music（默认开），
 *     监听 storage 与自定义事件 tcoai:settings（与 sfx.js 同口径）。
 *
 * 对外 window.Bgm：enter() / setChase(bool) / end()。
 * 追逐同步与结局淡出由 wiring.js 在状态应用点调用 setChase / end。
 * 任何失败静默降级，不抛错、不阻塞页面。
 */
(function () {
  'use strict';

  var MASTER = 0.3;          // 统一目标音量（压在音效之下）
  var FADE_MS = 1600;        // 交叉淡化时长
  var END_FADE_MS = 2400;    // 结局淡出时长
  var TICK = 40;

  function makeTrack(src) {
    var el = new Audio();
    el.src = src;
    el.loop = true;
    el.preload = 'auto';
    el.volume = 0;
    return { el: el, target: 0, fadeMs: FADE_MS, resetOnStop: false };
  }

  var tracks = {
    explore: makeTrack('assets/bgm-explore.mp3'),
    chase: makeTrack('assets/bgm-chase.mp3')
  };
  var current = null;        // 'explore' | 'chase' | null
  var ended = false;         // 结局淡出后置真；回到主页/重新进游戏时清除
  var primed = false;
  var ticker = null;

  function musicEnabled() {
    try {
      var s = JSON.parse(localStorage.getItem('ui-settings') || '{}');
      return !s || s.music !== false;
    } catch (e) {
      return true;
    }
  }

  function ensureTicker() {
    if (!ticker) ticker = setInterval(tick, TICK);
  }

  function tick() {
    var busy = false;
    ['explore', 'chase'].forEach(function (name) {
      var t = tracks[name];
      var el = t.el;
      if (el.volume === t.target) return;
      busy = true;
      var step = MASTER * (TICK / t.fadeMs);
      var next = el.volume + (t.target > el.volume ? step : -step);
      if ((t.target > el.volume && next > t.target) || (t.target < el.volume && next < t.target)) next = t.target;
      el.volume = Math.max(0, Math.min(1, next));
      if (el.volume === 0 && t.target === 0 && !el.paused) {
        el.pause();
        if (t.resetOnStop) {
          try { el.currentTime = 0; } catch (e) { /* 忽略 */ }
          t.resetOnStop = false;
        }
      }
    });
    if (!busy) {
      clearInterval(ticker);
      ticker = null;
    }
  }

  function fadeTo(name, goal, ms, resetOnStop) {
    var t = tracks[name];
    t.target = goal;
    t.fadeMs = ms || FADE_MS;
    if (resetOnStop) t.resetOnStop = true;
    if (goal > 0 && t.el.paused) {
      var p = t.el.play();
      if (p && p.catch) p.catch(function () { /* 被自动播放策略拦下：等下一次手势重试 */ });
    }
    ensureTicker();
  }

  // 按当前状态把该响的轨淡入、该停的轨淡出（幂等，可反复调用）
  function refresh() {
    if (!musicEnabled()) {
      fadeTo('explore', 0);
      fadeTo('chase', 0);
      return;
    }
    if (ended) return;
    if (current === 'chase') {
      fadeTo('chase', MASTER);
    } else {
      current = 'explore';
      fadeTo('explore', MASTER);
    }
  }

  function enter() {
    ended = false;
    refresh();
  }

  function setChase(on) {
    if (ended || !musicEnabled()) return;
    if (on && current !== 'chase') {
      current = 'chase';
      fadeTo('explore', 0);
      fadeTo('chase', MASTER);
    } else if (!on && current === 'chase') {
      current = 'explore';
      fadeTo('chase', 0);
      fadeTo('explore', MASTER);
    }
  }

  function end() {
    ended = true;
    current = null;
    fadeTo('explore', 0, END_FADE_MS, true);
    fadeTo('chase', 0, END_FADE_MS, true);
  }

  function onSettings() {
    refresh();
  }

  // 自动播放解锁：首次手势时静音预热两轨（播一瞬即停），之后 play 不再被拦；
  // 此后每次手势都顺带 refresh——被策略拦下时靠下一次点击补上。
  function prime() {
    if (!primed) {
      primed = true;
      ['explore', 'chase'].forEach(function (name) {
        var t = tracks[name];
        var el = t.el;
        el.muted = true;
        var p = el.play();
        var settle = function () {
          el.muted = false;
          if (t.target === 0) {
            el.pause();
            try { el.currentTime = 0; } catch (e) { /* 忽略 */ }
          }
        };
        if (p && p.then) p.then(settle).catch(function () { el.muted = false; });
        else settle();
      });
    }
    refresh();
  }
  window.addEventListener('pointerdown', prime);
  window.addEventListener('keydown', prime);

  // 视图联动：结局后回到主页/重新进入游戏 → 清除 ended 并按「外面也要播」续上
  function watchView() {
    var screen = document.getElementById('screen');
    if (!screen) {
      setTimeout(watchView, 500);
      return;
    }
    var apply = function () {
      if (ended) ended = false;
      refresh();
    };
    new MutationObserver(apply).observe(screen, { attributes: true, attributeFilter: ['data-view'] });
    apply();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchView);
  else watchView();

  window.addEventListener('storage', onSettings);
  window.addEventListener('tcoai:settings', onSettings);

  window.Bgm = { enter: enter, setChase: setChase, end: end };
})();
