/*
 * anim.js —— 等待 / 眨眼动画播放器（WebGL packed-alpha）
 *
 * 素材 frame-waiting.mp4 / frame-blink.mp4 为「打包 alpha」编码：左半幅是 RGB，
 * 右半幅的 R 通道是 alpha。下面两个 shader 就是解包 + 直通的一对（
 * 与 agent_notes/record_frame_anim.py 在真浏览器里验证过的播放器数学一致，不许改）。
 *
 * 几何：canvas 绝对定位盖住游戏页外框组件（#outer-frame）同一矩形，
 * 视频按 contain 适配（信箱式居中），pointer-events:none，
 * z 序在外框之上（z-index 1000）、发送按钮之下（1001）。
 *
 * 对外接口：window.FrameAnim.startWaiting() / stopWaiting()
 * 眨眼：空闲（无 waiting）时每 25–50 秒随机播一遍；页面隐藏不播。
 * WebGL 不可用 / 素材缺失 → 静默跳过，绝不抛错挡页。
 */
(() => {
  'use strict';

  const ASSET = {
    waiting: 'assets/frame-waiting.mp4?v=20261129b',
    blink: 'assets/frame-blink.mp4'
  };
  // 以下两行 shader 为已实测版本，逐字照用
  const VERT = 'attribute vec2 p;varying vec2 v;void main(){v=p*0.5+0.5;gl_Position=vec4(p,0.,1.);}';
  // 2026-11-28：素材是绿幕出的，边缘与半透明处有绿色溢色 → 片元里去绿（G 不超过 max(R,B)）。
  // 外框是金棕色系（G 约为 R 的 0.7–0.85），把 G 压到 R×0.86 以内：绿/黄绿光变回金色，正常颜色基本不变。
  const FRAG = 'precision mediump float;varying vec2 v;uniform sampler2D t;void main(){vec3 c=texture2D(t,vec2(v.x*0.5,v.y)).rgb;float a=texture2D(t,vec2(0.5+v.x*0.5,v.y)).r;c.g=min(c.g,max(c.r*0.86,c.b));gl_FragColor=vec4(c,a);}';

  // 视频与静态外框（assets/outer-frame-video.webp，取自 frame-waiting 首帧）之间用透明度过渡，避免起停跳变
  const FADE_MS = 450;

  const BLINK_MIN = 25000;
  const BLINK_MAX = 50000;

  const S = {
    canvas: null,
    gl: null,
    program: null,
    tex: null,
    videos: {},        // name -> HTMLVideoElement
    broken: {},        // name -> true（素材加载失败）
    mode: 'idle',      // idle | waiting | blink
    fading: null,      // stop() 后淡出期间继续绘制的片名
    pendingStop: null, // stopWaiting() 后等当前一遍播完
    hideTimer: 0,
    queueWaiting: false, // 眨眼还没播完时来了「开始发光」：等眨眼自然播完再接上
    sfx: null,
    fadeTimer: 0,
    raf: 0,
    blinkTimer: 0,
    failed: false,
    booted: false
  };

  function isHidden() {
    return !!document.hidden;
  }

  // ── GL 初始化（失败即静默降级） ────────────────────────────────
  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('shader: ' + log);
    }
    return sh;
  }

  function initGL() {
    const screen = document.getElementById('screen');
    if (!screen) return false;
    const canvas = document.createElement('canvas');
    canvas.id = 'frame-anim';
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, {
      opacity: '0',
      transition: `opacity ${FADE_MS}ms ease`,
      position: 'absolute',
      left: '0',
      top: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      zIndex: '1000',      // 外框(1000)之上、发送按钮(1001)之下
      display: 'none'
    });
    screen.append(canvas);

    const opts = { alpha: true, premultipliedAlpha: false, antialias: false, depth: false, stencil: false };
    const gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
    if (!gl) { canvas.remove(); return false; }

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('link: ' + gl.getProgramInfoLog(program));
    }
    gl.useProgram(program);

    // 全屏四边形（两三角形）
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.uniform1i(gl.getUniformLocation(program, 't'), 0);

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    S.canvas = canvas;
    S.gl = gl;
    S.program = program;
    S.tex = tex;
    return true;
  }

  // ── 视频素材 ──────────────────────────────────────────────────
  function ensureVideo(name) {
    if (S.videos[name]) return S.videos[name];
    if (S.broken[name]) return null;
    const video = document.createElement('video');
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.loop = false;
    video.preload = 'auto';
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('aria-hidden', 'true');
    video.style.display = 'none';
    video.addEventListener('error', () => {
      // 素材缺失 / 编码不支持：标记坏掉，静默跳过
      S.broken[name] = true;
      if (S.mode === name) stop();
    });
    video.src = (window.TcoaiMedia && window.TcoaiMedia[ASSET[name]]) || ASSET[name];   // 开场已整段下载的优先
    document.body.append(video);
    S.videos[name] = video;
    return video;
  }

  // canvas 与 #outer-frame 同一矩形；无有效 frame 时完整回退到 stage。
  function layoutCanvas() {
    const canvas = S.canvas;
    const screen = document.getElementById('screen');
    if (!canvas || !screen) return;
    const base = screen.getBoundingClientRect();
    const frame = document.getElementById('outer-frame');
    const candidate = frame ? frame.getBoundingClientRect() : null;
    const box = candidate && candidate.width > 0 && candidate.height > 0 ? candidate : base;
    const w = Math.max(1, Math.round(box.width));
    const h = Math.max(1, Math.round(box.height));
    canvas.style.left = Math.round(box.left - base.left) + 'px';
    canvas.style.top = Math.round(box.top - base.top) + 'px';
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
  }

  // 每帧：上传视频帧到纹理 → 按 contain 设视口 → 画全屏四边形
  function draw(video) {
    const gl = S.gl;
    if (!gl || !video) return;
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
    layoutCanvas();
    const cw = S.canvas.width;
    const ch = S.canvas.height;
    const vw = video.videoWidth / 2;
    const vh = video.videoHeight;
    const scale = Math.min(cw / vw, ch / vh);           // contain：等比，不拉伸
    const dw = Math.max(1, Math.round(vw * scale));
    const dh = Math.max(1, Math.round(vh * scale));
    const dx = Math.round((cw - dw) / 2);
    const dy = Math.round((ch - dh) / 2);

    gl.viewport(0, 0, cw, ch);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.viewport(dx, dy, dw, dh);
    gl.bindTexture(gl.TEXTURE_2D, S.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); // 视频纹理默认首行在下，不翻转则画面上下颠倒
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch (err) {
      return; // 视频尚未可作纹理源
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  }

  function tick() {
    S.raf = 0;
    const name = S.mode === 'idle' ? S.fading : S.mode;
    if (name !== 'waiting' && name !== 'blink') return;
    const video = S.videos[name];
    if (video) draw(video);
    S.raf = window.requestAnimationFrame(tick);
  }

  function startLoop(name) {
    if (S.raf) window.cancelAnimationFrame(S.raf);
    S.raf = window.requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (S.raf) window.cancelAnimationFrame(S.raf);
    S.raf = 0;
    const gl = S.gl;
    if (gl) {
      gl.viewport(0, 0, S.canvas.width, S.canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }

  // 发光音效：取自原动效视频的音轨，受设置里「音效」开关控制
  function sfxAllowed() {
    try { return JSON.parse(localStorage.getItem('ui-settings') || '{}').sound !== false; } catch (e) { return true; }
  }
  function playSfx() {
    if (!sfxAllowed()) return;
    if (!S.sfx) { S.sfx = new Audio('assets/glow-sfx.m4a'); S.sfx.preload = 'auto'; }
    try { S.sfx.currentTime = 0; S.sfx.volume = 0.8; const p = S.sfx.play(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* 忽略 */ }
  }
  // 眨眼音效：黏糊糊的湿声（主开发者 2026-11-28 定），比发光音效轻
  function playBlinkSfx() {
    if (!sfxAllowed()) return;
    if (!S.blinkSfx) { S.blinkSfx = new Audio((window.TcoaiMedia && window.TcoaiMedia['assets/blink-sfx.m4a?v=20261129']) || 'assets/blink-sfx.m4a?v=20261129'); S.blinkSfx.preload = 'auto'; }
    try { S.blinkSfx.currentTime = 0; S.blinkSfx.volume = 0.55; const p = S.blinkSfx.play(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* 忽略 */ }
  }
  function fadeSfx() {
    const a = S.sfx;
    if (!a || a.paused) return;
    const t = setInterval(() => { a.volume = Math.max(0, a.volume - 0.08); if (a.volume <= 0) { clearInterval(t); a.pause(); } }, 40);
  }

  // 视频完全淡入后把底下的静态外框藏起来（视频首帧就是静帧，叠着画是多余的一层）；
  // 收尾前先把静帧放回来，再淡出视频，两者末帧/首帧一致，切换无缝
  function staticFrame(show) {
    const el = document.getElementById('outer-frame');
    if (el) el.style.visibility = show ? '' : 'hidden';
  }

  function play(name) {
    if (!S.booted) boot();
    if (!S.gl) return;
    const video = ensureVideo(name);
    if (!video || S.broken[name]) return;
    if (S.fadeTimer) { window.clearTimeout(S.fadeTimer); S.fadeTimer = 0; }
    S.fading = null;
    S.mode = name;
    layoutCanvas();
    video.loop = (name === 'waiting');
    if (name === 'waiting' && !video.__sfxHooked) {
      video.__sfxHooked = true;
      let last = 0;
      video.addEventListener('timeupdate', () => { if (S.mode === 'waiting' && video.currentTime < last) playSfx(); last = video.currentTime; });
    }
    if (name === 'waiting') playSfx(); // 等待片 8 秒必须循环：真回合等待以分钟计，播一遍就冻住等于没有动画（2026-11-27 线上验收实测）
    if (name === 'blink') playBlinkSfx();
    try { video.currentTime = 0; } catch (err) { /* 元数据未到，忽略 */ }
    const promise = video.play();
    if (promise && typeof promise.catch === 'function') promise.catch(() => {});
    startLoop(name);
    S.canvas.style.display = 'block';
    void S.canvas.offsetWidth;   // 先落定 display，透明度过渡才会生效
    S.canvas.style.opacity = '1';
    if (S.hideTimer) window.clearTimeout(S.hideTimer);
    // 视频真的有画面了才藏静态外框；视频还没缓冲好时外框一直留着，不会出现「外框消失」的空档
    const hideWhenReady = () => {
      S.hideTimer = 0;
      if (S.mode !== name) return;
      if (video.readyState >= 2 && video.currentTime > 0.04) staticFrame(false);
      else S.hideTimer = window.setTimeout(hideWhenReady, 60);
    };
    S.hideTimer = window.setTimeout(hideWhenReady, FADE_MS + 30);
  }

  // 淡出后再停：淡出期间视频继续播放并绘制，静态外框从下面逐渐露出
  function stop() {
    const name = S.mode;
    S.mode = 'idle';
    if (!S.canvas || (name !== 'waiting' && name !== 'blink')) { staticFrame(true); stopLoop(); return; }
    S.fading = name;
    if (name === 'waiting') fadeSfx();
    if (S.hideTimer) { window.clearTimeout(S.hideTimer); S.hideTimer = 0; }
    staticFrame(true);
    S.canvas.style.opacity = '0';
    if (S.fadeTimer) window.clearTimeout(S.fadeTimer);
    S.fadeTimer = window.setTimeout(() => {
      S.fadeTimer = 0;
      if (S.mode !== 'idle') return;   // 淡出期间又开始播放
      S.fading = null;
      stopLoop();
      S.canvas.style.display = 'none';
      const video = S.videos[name];
      if (video) {
        try { video.pause(); } catch (err) { /* 忽略 */ }
      }
    }, FADE_MS);
  }

  // ── 眨眼：空闲时随机 25–50 秒播一遍，页面隐藏不播 ──────────────
  function scheduleBlink() {
    if (S.blinkTimer) window.clearTimeout(S.blinkTimer);
    const delay = BLINK_MIN + Math.random() * (BLINK_MAX - BLINK_MIN);
    S.blinkTimer = window.setTimeout(() => {
      S.blinkTimer = 0;
      if (S.failed || isHidden() || S.mode === 'waiting' || S.broken.blink) {
        scheduleBlink();
        return;
      }
      const video = ensureVideo('blink');
      if (!video) { scheduleBlink(); return; }
      const token = {};
      S.blinkToken = token;
      const once = () => {
        video.removeEventListener('ended', once);
        if (S.blinkToken !== token) { scheduleBlink(); return; }
        S.blinkToken = null;
        if (S.mode === 'blink') {
          if (S.queueWaiting) { S.queueWaiting = false; play('waiting'); } else stop();
        }
        scheduleBlink();
      };
      video.loop = false;
      video.addEventListener('ended', once);
      play('blink');
      // 兜底：视频 ended 不触发（后台标签页）时按素材时长收尾
      const ms = (video.duration && isFinite(video.duration) ? video.duration * 1000 : 2300) + 400;
      window.setTimeout(() => {
        if (S.blinkToken !== token) return;
        S.blinkToken = null;
        if (S.mode === 'blink') { if (S.queueWaiting) { S.queueWaiting = false; play('waiting'); } else stop(); }
      }, ms);
    }, delay);
  }

  // 开场加载门把视频整段下载成 blob 后通知过来：还没在播放的视频换成本地 blob，之后播放不再走网络
  window.addEventListener('tcoai:media', (e) => {
    Object.keys(ASSET).forEach((name) => {
      const video = S.videos[name];
      if (ASSET[name] !== e.detail || !video || S.mode === name) return;
      video.src = window.TcoaiMedia[e.detail];
      try { video.load(); } catch (err) { /* 忽略 */ }
    });
  });

  function boot() {
    if (S.booted) return;
    S.booted = true;
    try {
      if (!initGL()) { S.failed = true; return; }
    } catch (err) {
      S.failed = true;
      if (S.canvas) S.canvas.remove();
      return;
    }
    layoutCanvas();
    const observed = document.getElementById('outer-frame') || document.getElementById('screen');
    if (observed && typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(layoutCanvas).observe(observed);
    }
    ensureVideo('waiting');
    ensureVideo('blink');
    window.addEventListener('resize', layoutCanvas);
    document.addEventListener('visibilitychange', () => {
      if (isHidden()) {
        // 页面隐藏：停掉动画，回来再重新排眨眼
        if (S.mode !== 'idle') stop();
        if (S.blinkTimer) { window.clearTimeout(S.blinkTimer); S.blinkTimer = 0; }
      } else if (!S.blinkTimer && !S.failed) {
        scheduleBlink();
      }
    });
    scheduleBlink();
  }

  // ── 对外接口 ─────────────────────────────────────────────────
  window.FrameAnim = {
    startWaiting() {
      try {
        if (!S.booted) boot();
        if (S.failed) return;
        if (S.mode === 'blink') { S.queueWaiting = true; return; }   // 眨眼播完再发光
        if (S.pendingStop && S.mode === 'waiting' && S.videos.waiting) {
          // 上一遍还没播完又开始等待：接着循环，不从头重播
          S.pendingStop = null;
          S.videos.waiting.loop = true;
          return;
        }
        play('waiting');
      } catch (err) { /* 静默降级 */ }
    },
    // 出结果时不硬切：关掉循环，让当前这一遍自然播完（末帧与静态外框一致）再淡出
    stopWaiting() {
      try {
        S.queueWaiting = false;
        if (S.mode !== 'waiting') return;
        const video = S.videos.waiting;
        if (!video || video.paused || !isFinite(video.duration) || !video.duration) { stop(); return; }
        video.loop = false;
        const token = {};
        S.pendingStop = token;
        const finish = () => {
          video.removeEventListener('ended', finish);
          if (S.pendingStop !== token) return;
          S.pendingStop = null;
          if (S.mode === 'waiting') stop();
        };
        video.addEventListener('ended', finish);
        // 兜底：ended 不触发（后台标签页等）时按剩余时长收尾
        window.setTimeout(finish, Math.max(0, (video.duration - video.currentTime) * 1000) + 600);
      } catch (err) { /* 静默降级 */ }
    },
    // 恐怖演出用：空闲时立刻眨一次眼（等待动画播放中则跳过）
    blinkNow() {
      try {
        if (!S.booted) boot();
        if (S.failed || S.mode !== 'idle' || S.broken.blink) return;
        const video = ensureVideo('blink');
        if (!video) return;
        const token = {};
        S.blinkToken = token;
        const once = () => {
          video.removeEventListener('ended', once);
          if (S.mode !== 'blink' || S.blinkToken !== token) return;   // 旧的兜底计时器不许打断新的眨眼
          S.blinkToken = null;
          if (S.queueWaiting) { S.queueWaiting = false; play('waiting'); }
          else stop();
        };
        video.loop = false;
        video.addEventListener('ended', once);
        play('blink');
        const ms = (video.duration && isFinite(video.duration) ? video.duration * 1000 : 2300) + 400;
        window.setTimeout(once, ms);
      } catch (err) { /* 静默降级 */ }
    },
    // 诊断用（不参与渲染逻辑）
    get state() {
      return { booted: S.booted, failed: S.failed, mode: S.mode };
    }
  };

  // DOM 就绪后预热（视频 preload + GL 上下文），失败一律静默
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { try { boot(); } catch (err) {} });
  } else {
    try { boot(); } catch (err) {}
  }
})();
