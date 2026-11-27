/* 新手引导:暗幕 + 高亮区域 + 纸片提示(2026-11-28)
   对外接口(仅两处):
     window.Tutorial.start() -> Promise  引导结束(淡出移除)后 resolve,并写 localStorage['seen-howto']='1'
     window.Tutorial.seen()  -> boolean  是否已看过
   只依赖 #screen / #map / #action-input 三个既有元素,不改动 pages.js。 */
(function () {
  'use strict';

  var LS_KEY = 'seen-howto';
  var RETRY_MAX = 10;    // 进入引导时若 #map 还没有尺寸,等 RETRY_MS 重试最多 10 次
  var RETRY_MS = 300;
  var SLIP_SWAP_MS = 170; // 换步时旧纸片淡出的时长

  function lsGet(key) {
    try { return window.localStorage.getItem(key); } catch (error) { return null; }
  }
  function lsSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (error) { /* 隐私模式或禁用存储时忽略 */ }
  }

  function seen() { return lsGet(LS_KEY) === '1'; }

  var screenEl = null;
  var layer = null, hl = null, slip = null;
  var step = 0;
  var running = false;
  var busy = false;           // 换步动画期间为 true,期间到达的点击排队一次
  var pending = false;
  var resizeBound = false;
  var currentPromise = null;
  var resolveCurrent = null;

  function ensureScreen() {
    if (!screenEl) screenEl = document.getElementById('screen');
    return screenEl;
  }

  // cqw → px(#screen 是 container-type:inline-size,1cqw = 屏宽/100)
  function cqwPx(v) {
    var w = screenEl ? screenEl.getBoundingClientRect().width : 0;
    return (w / 100) * v;
  }

  function buildLayer() {
    layer = document.createElement('div');
    layer.className = 'tut-layer';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-label', '新手引导');
    hl = document.createElement('div');
    hl.className = 'tut-hl';
    slip = document.createElement('div');
    slip.className = 'tut-slip';
    layer.appendChild(hl);
    layer.appendChild(slip);
    layer.addEventListener('click', onClick, true);
    screenEl.appendChild(layer);
  }

  function targetOf(i) {
    return i === 0 ? document.getElementById('map') : document.getElementById('action-input');
  }

  // 相对 #screen 的矩形(绝对定位都以 #screen 为参照)
  function relRect(el) {
    var s = screenEl.getBoundingClientRect();
    var r = el.getBoundingClientRect();
    return { left: r.left - s.left, top: r.top - s.top, width: r.width, height: r.height };
  }

  function placeHl(i) {
    var el = targetOf(i);
    if (!el || !hl) return;
    var r = relRect(el);
    var pad = i === 1 ? cqwPx(1.2) : 0;   // 第二步:高亮框四周外扩 1.2cqw
    hl.style.left = (r.left - pad) + 'px';
    hl.style.top = (r.top - pad) + 'px';
    hl.style.width = (r.width + pad * 2) + 'px';
    hl.style.height = (r.height + pad * 2) + 'px';
  }

  function placeSlip(i) {
    var el = targetOf(i);
    if (!el || !slip) return;
    var r = relRect(el);
    var cx = r.left + r.width / 2;
    slip.style.left = cx + 'px';
    if (i === 0) {
      slip.className = 'tut-slip tut-slip--below';
      slip.style.top = (r.top + r.height + cqwPx(1.8)) + 'px';
    } else {
      slip.className = 'tut-slip tut-slip--above';
      slip.style.top = (r.top - cqwPx(1.4)) + 'px';
    }
  }

  function fillSlip(i) {
    slip.innerHTML = i === 0
      ? '<b>点击地图中的节点进行移动</b><small>轻触任意处继续</small>'
      : '<b>在此输入任意行动</b><small>也可以向主持人提问 · 轻触任意处开始</small>';
  }

  function showStep(i) {
    if (!layer) return;
    busy = true;
    step = i;
    slip.classList.remove('is-open');   // 旧纸片先淡出,再换位换字重新落下
    window.setTimeout(function () {
      if (!layer) return;
      placeHl(i);                       // 高亮框靠 transition 平滑移动(left/top/width/height 350ms)
      fillSlip(i);
      placeSlip(i);
      // 双 rAF:先让 translate 初值生效,再加 is-open 触发淡入 + 下落
      window.requestAnimationFrame(function () {
        window.requestAnimationFrame(function () {
          if (slip) slip.classList.add('is-open');
          window.setTimeout(function () {
            busy = false;
            if (pending) { pending = false; advance(); }
          }, 180);
        });
      });
    }, step === 0 ? 0 : SLIP_SWAP_MS);
  }

  function advance() {
    if (!running) return;
    if (step === 0) showStep(1);
    else finish();
  }

  function onClick(event) {
    event.preventDefault();
    event.stopPropagation();
    if (busy) { pending = true; return; }   // 动画期间的点击排队一次,不丢
    advance();
  }

  function onResize() {
    if (!running) return;
    placeHl(step);
    placeSlip(step);
  }

  function finish() {
    if (!running) return;
    running = false;
    pending = false;
    if (resizeBound) { window.removeEventListener('resize', onResize); resizeBound = false; }
    lsSet(LS_KEY, '1');
    var done = resolveCurrent;
    resolveCurrent = null;
    var l = layer;
    layer = null; hl = null; slip = null;
    if (l) {
      l.classList.add('is-out');
      window.setTimeout(function () { if (l.parentNode) l.parentNode.removeChild(l); }, 360);
    }
    if (done) done();
  }

  function mapReady() {
    var m = document.getElementById('map');
    if (!m) return false;
    var r = m.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function boot(attempt) {
    if (!running) return;
    if (!mapReady() && attempt < RETRY_MAX) {
      window.setTimeout(function () { boot(attempt + 1); }, RETRY_MS);
      return;
    }
    ensureScreen();
    buildLayer();
    if (!resizeBound) { window.addEventListener('resize', onResize); resizeBound = true; }
    showStep(0);
  }

  function start() {
    ensureScreen();
    if (!screenEl) return Promise.resolve();
    if (running) return currentPromise;
    running = true;
    busy = true;                 // #map 尺寸未就绪的重试窗口内也不放行点击
    currentPromise = new Promise(function (resolve) { resolveCurrent = resolve; });
    boot(0);
    return currentPromise;
  }

  window.Tutorial = { start: start, seen: seen };
})();
