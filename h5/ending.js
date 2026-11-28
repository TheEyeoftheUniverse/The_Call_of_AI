/*
 * ending.js —— 结局演出工具箱 + 界面污染(ending-fx)
 *
 * 对外 window.EndingFx:
 *   quake(level, ms)              整屏不规则颤动 + 轻微旋转(level 1–3)
 *   montage(keys, opts)           走马灯闪回 → Promise;弱化时改为慢速褪色淡入
 *   corruptUI(level)              界面污染(污渍/撕裂条/文字乱码/轻微位移)
 *   clearCorruption()             撤掉全部污染与走马灯,恢复干净界面
 *   corruptMap(entries)           把地图节点名改写成污染文本(保留到 clear)
 *   fadeTo(color, ms) / fadeOut(ms) / warmGlow(ms) / doorGlow(ms)
 *   fall(soft)                    好结局的下坠黑幕 → Promise
 *   freeze(ms)                    定格
 *   recede(on)                    场景缓慢后退 + 去饱和(迷失结局)
 *   eraseParagraphs(list, opts)   逐段擦掉已打印的正文(字符截短,不是乱码)
 *   eraseMapLabels(ms)            地图节点名逐个变空白
 *   watchSan(san, sanMax)         低理智定时污染(12–25s 一次,150ms)
 *   stopLowSan()
 *
 * 纪律:reduced() 每次判断时现读;不缓存。所有失败静默降级,不挡正文。
 */
(() => {
  'use strict';

  const screen = document.getElementById('screen');
  if (!screen) return;

  const reduced = () => typeof window.tcoaiReduceHorror === 'function' && window.tcoaiReduceHorror();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const sceneUrl = (key) => 'assets/scenes/' + key + '.webp';

  function vibrateAllowed() {
    try {
      const s = JSON.parse(localStorage.getItem('ui-settings') || '{}');
      return s.vibrate !== false;
    } catch (e) { return true; }
  }

  function buzz(pattern) {
    if (reduced() || !vibrateAllowed() || !navigator.vibrate) return;
    try { navigator.vibrate(pattern); } catch (e) { /* 忽略 */ }
  }

  function layer(id, className) {
    let node = document.getElementById(id);
    if (!node) {
      node = document.createElement('div');
      node.id = id;
      node.className = className;
      node.setAttribute('aria-hidden', 'true');
      screen.append(node);
    }
    return node;
  }

  // ── 整屏颤动 ────────────────────────────────────────────────
  let quakeTimer = 0;
  function quake(level, ms) {
    if (reduced()) return;
    const lv = Math.max(1, Math.min(3, level || 1));
    const amp = lv === 1 ? 0.35 : lv === 2 ? 0.85 : 1.5;
    const rot = lv === 1 ? 0.12 : lv === 2 ? 0.28 : 0.45;
    const dur = Math.round(ms || 700);
    screen.style.setProperty('--eq-amp', amp.toFixed(2) + 'cqw');
    screen.style.setProperty('--eq-rot', rot.toFixed(2) + 'deg');
    screen.style.setProperty('--eq-dur', dur + 'ms');
    screen.classList.remove('fx-quake');
    void screen.offsetWidth;
    screen.classList.add('fx-quake');
    if (quakeTimer) clearTimeout(quakeTimer);
    quakeTimer = setTimeout(() => { screen.classList.remove('fx-quake'); quakeTimer = 0; }, dur + 60);
    if (lv >= 2) buzz(lv === 3 ? [70, 50, 120] : [45, 40, 80]);
  }

  // ── 走马灯闪回 ──────────────────────────────────────────────
  const FILTERS = ['f-invert', 'f-red', 'f-hard', 'f-blur', 'f-shift'];
  const pick = (list) => list[Math.floor(Math.random() * list.length)];

  function montage(keys, opts) {
    opts = opts || {};
    const list = (Array.isArray(keys) ? keys : []).filter(Boolean);
    if (reduced()) return montageSoft(list, opts);
    return montageHard(list, opts);
  }

  // 弱化:每张 1.5s 缓慢淡入,模糊、褪色、不透明度 ≤0.4;不闪、不糊脸
  function montageSoft(list, opts) {
    const root = layer('ending-montage', 'ending-montage');
    root.dataset.soft = '1';
    root.style.setProperty('--em-op', String(opts.opacity == null ? 1 : opts.opacity));
    root.replaceChildren();
    root.classList.add('is-on');
    const art = document.createElement('div');
    art.className = 'em-art';
    root.append(art);
    const frames = list.slice(0, opts.max || 3);
    if (!frames.length) frames.push('living_room');
    return new Promise((resolve) => {
      let i = 0;
      const step = () => {
        if (i >= frames.length) { resolve(); return; }
        art.style.backgroundImage = 'url("' + sceneUrl(frames[i]) + '")';
        art.classList.remove('is-on');
        void art.offsetWidth;
        art.classList.add('is-on');
        i += 1;
        setTimeout(step, opts.frameMs || 1500);
      };
      step();
    });
  }

  function montageHard(list, opts) {
    const root = layer('ending-montage', 'ending-montage');
    root.dataset.soft = '0';
    root.style.setProperty('--em-op', String(opts.opacity == null ? 1 : opts.opacity));
    root.replaceChildren();
    root.classList.remove('is-black');
    root.classList.add('is-on');
    const a = document.createElement('div'); a.className = 'em-art em-fast';
    const b = document.createElement('div'); b.className = 'em-art em-fast';
    const tear1 = document.createElement('div'); tear1.className = 'em-tear';
    const tear2 = document.createElement('div'); tear2.className = 'em-tear';
    root.append(a, b, tear1, tear2);

    const slow = !!opts.slow;
    const seq = list.slice(0, opts.max || 6);
    if (opts.face) seq.push(opts.face);
    if (!seq.length) seq.push('living_room_active');

    const burst = opts.burstMs || opts.totalMs || 4200;
    const faceHold = (opts.face && !slow) ? Math.min(1400, Math.round(burst * 0.3)) : 0;
    const framesMs = Math.max(400, burst - faceHold - 250);
    const n = seq.length;
    const weights = [];
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      const w = slow ? 1 : (1 - 0.62 * (n > 1 ? i / (n - 1) : 0));
      weights.push(w); sum += w;
    }
    const frameDur = (i) => {
      const raw = Math.round(framesMs * weights[i] / sum);
      return slow ? Math.max(400, raw) : Math.max(80, Math.min(420, raw));
    };

    let i = 0;
    const showFrame = (idx) => {
      const el = idx % 2 ? b : a;
      const other = idx % 2 ? a : b;
      el.style.backgroundImage = 'url("' + sceneUrl(seq[idx]) + '")';
      el.className = 'em-art em-fast' + (slow ? '' : ' ' + (Math.random() < 0.8 ? pick(FILTERS) : '')); 
      root.classList.remove('is-black');
      el.classList.add('is-on');
      other.classList.remove('is-on');
      if (!slow) {
        tear1.style.top = (6 + Math.random() * 86) + '%';
        tear2.style.top = (6 + Math.random() * 86) + '%';
        tear1.style.opacity = String(0.2 + Math.random() * 0.7);
        tear2.style.opacity = String(0.15 + Math.random() * 0.6);
      }
    };

    return new Promise((resolve) => {
      const finish = () => {
        if (slow) { resolve(); return; }
        if (faceHold) {
          setTimeout(() => {
            root.classList.remove('is-on');
            setTimeout(() => {
              if (opts.endBlack) root.classList.add('is-black');
              resolve();
            }, 420);
          }, faceHold);
        } else {
          if (opts.endBlack) root.classList.add('is-black');
          resolve();
        }
      };
      const tick = () => {
        if (i >= n) { finish(); return; }
        showFrame(i);
        const d = frameDur(i);
        i += 1;
        setTimeout(tick, d);
      };
      tick();
    });
  }

  // ── 界面污染 ────────────────────────────────────────────────
  const GLITCH_CHARS = '█▓▒░╫╬╪╩╦╠╣╚╗╔║═─│┤┐└┘┌├';

  function glitchString(str) {
    const arr = Array.from(String(str));
    const hits = Math.max(1, Math.round(arr.length * 0.28));
    for (let i = 0; i < hits; i += 1) {
      const idx = Math.floor(Math.random() * arr.length);
      if (arr[idx] && arr[idx] !== ' ') arr[idx] = GLITCH_CHARS[Math.floor(Math.random() * GLITCH_CHARS.length)];
    }
    return arr.join('');
  }

  let flickerJobs = [];
  function addFlicker(job, ms) {
    job.timer = setTimeout(() => {
      if (job.restore) job.restore();
      flickerJobs = flickerJobs.filter((j) => j !== job);
    }, ms || 150);
    flickerJobs.push(job);
  }

  function flickerText(node, ms, custom) {
    if (!node || !node.isConnected) return;
    const original = node.nodeValue;
    if (!original || !original.trim()) return;
    if (flickerJobs.some((j) => j.node === node)) return;
    node.nodeValue = custom || glitchString(original);
    addFlicker({ node, restore() { if (node.isConnected) node.nodeValue = original; } }, ms);
  }

  function flickerLabel(el, ms, custom) {
    if (!el || !el.isConnected) return;
    if (flickerJobs.some((j) => j.el === el)) return;
    const original = el.textContent;
    if (!original) return;
    el.textContent = custom || glitchString(original);
    addFlicker({ el, restore() { if (el.isConnected) el.textContent = original; } }, ms);
  }

  // 正文里已经打印完的段落(最后一段可能正在逐字打字,不动它)
  function storyTextNodes() {
    const root = document.getElementById('story-copy');
    if (!root) return [];
    const ps = Array.from(root.querySelectorAll('p'));
    const done = ps.slice(0, Math.max(0, ps.length - 1));
    const out = [];
    done.forEach((p) => {
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let t;
      while ((t = walker.nextNode())) {
        if (t.nodeValue && t.nodeValue.trim() && !t.parentElement?.closest('.glitching')) out.push(t);
      }
    });
    return out;
  }

  function labelNodes() {
    return Array.from(document.querySelectorAll('#map-inner .node-label'));
  }

  // count 处字符/标签闪成乱码,100–200ms 后恢复
  function flickerOnce(count, ms) {
    const texts = storyTextNodes();
    const labels = labelNodes();
    const pool = texts.concat(labels);
    if (!pool.length) return;
    const n = Math.min(count || 2, pool.length);
    for (let i = 0; i < n; i += 1) {
      const target = pool[Math.floor(Math.random() * pool.length)];
      if (target.nodeType === 3) flickerText(target, ms);
      else flickerLabel(target, ms);
    }
  }

  let corruptRoot = null;
  let corruptLevel = 0;
  let corruptTimer = 0;
  let mapOverrides = [];
  let placeholderSaved = null;

  function setPlaceholder(text) {
    const input = document.getElementById('action-input');
    if (!input) return;
    if (placeholderSaved === null) placeholderSaved = input.placeholder || '';
    input.placeholder = text;
  }

  function restorePlaceholder() {
    if (placeholderSaved === null) return;
    const input = document.getElementById('action-input');
    if (input && !input.disabled) input.placeholder = placeholderSaved;
    placeholderSaved = null;
  }

  function ensureTears(root) {
    if (root.querySelector('.ec-tear')) return;
    for (let i = 0; i < 3; i += 1) {
      const tear = document.createElement('div');
      tear.className = 'ec-tear';
      tear.style.top = (12 + i * 28 + Math.random() * 8) + '%';
      root.append(tear);
    }
  }

  function applyMapCorrupt() {
    if (!mapOverrides.length) return;
    mapOverrides.forEach((entry) => {
      const key = String(entry.key).replace(/"/g, '\\"');
      const nodes = document.querySelectorAll('#map-inner .node[data-key="' + key + '"]');
      nodes.forEach((node) => {
        const label = node.querySelector('.node-label') || node;
        if (!label || flickerJobs.some((j) => j.el === label)) return;
        if (!label.dataset.ecOrig) label.dataset.ecOrig = label.textContent;
        label.textContent = entry.content;
      });
    });
  }

  function scheduleCorruptTick(delay) {
    if (corruptTimer) clearTimeout(corruptTimer);
    corruptTimer = 0;
    if (!corruptLevel) return;
    const base = corruptLevel >= 3 ? 300 : corruptLevel >= 2 ? 520 : 900;
    const wait = delay == null ? base + Math.random() * base * 0.7 : delay;
    corruptTimer = setTimeout(() => {
      corruptTimer = 0;
      if (!corruptLevel) return;
      if (reduced()) { clearCorruption(); return; }
      flickerOnce(corruptLevel >= 3 ? 5 : corruptLevel >= 2 ? 3 : 2, 100 + Math.random() * 100);
      applyMapCorrupt();
      scheduleCorruptTick();
    }, wait);
  }

  function corruptUI(level) {
    if (reduced()) { clearCorruption(); return; }
    const lv = Math.max(1, Math.min(3, level || 1));
    corruptLevel = Math.max(corruptLevel, lv);
    corruptRoot = layer('ending-corrupt', 'ending-corrupt');
    corruptRoot.hidden = false;
    corruptRoot.dataset.level = String(corruptLevel);
    ensureTears(corruptRoot);
    screen.classList.add('is-ending-corrupt');
    if (corruptLevel >= 2) setPlaceholder('看见你了');
    scheduleCorruptTick(0);
  }

  function clearCorruption() {
    if (corruptTimer) { clearTimeout(corruptTimer); corruptTimer = 0; }
    corruptLevel = 0;
    flickerJobs.forEach((job) => {
      if (job.timer) clearTimeout(job.timer);
      if (job.restore) job.restore();
    });
    flickerJobs = [];
    if (corruptRoot) { corruptRoot.remove(); corruptRoot = null; }
    const montageRoot = document.getElementById('ending-montage');
    if (montageRoot) montageRoot.remove();
    const glow = document.getElementById('ending-door-glow');
    if (glow) { glow.classList.remove('is-on'); glow.remove(); }
    document.querySelectorAll('#map-inner [data-ec-orig]').forEach((el) => {
      if (el.dataset.ecOrig != null) el.textContent = el.dataset.ecOrig;
      delete el.dataset.ecOrig;
    });
    mapOverrides = [];
    screen.classList.remove('is-ending-corrupt', 'is-ending-frozen', 'is-ending-recede');
    restorePlaceholder();
    stopLowSan();
  }

  // 结局收束:撤掉污染与全部覆盖层(可保留暖光),回到干净界面。
  function reset(opts) {
    opts = opts || {};
    clearCorruption();
    const fall = document.getElementById('ending-fall');
    if (fall) fall.remove();
    if (!opts.keepFade) {
      const fade = document.getElementById('ending-fade');
      if (fade) fade.remove();
    }
    if (!opts.keepWarm) {
      const warm = document.getElementById('ending-warm');
      if (warm) warm.remove();
    }
  }

  // ── 黑/白/灰屏 · 暖光 · 开门暖光 ────────────────────────────
  function fadeTo(color, ms) {
    const root = layer('ending-fade', 'ending-fade');
    const dur = ms || 700;
    root.style.background = color || '#000';
    root.style.transitionDuration = dur + 'ms';
    root.classList.remove('is-on');
    void root.offsetWidth;
    root.classList.add('is-on');
    return sleep(dur + 40);
  }

  function fadeOut(ms) {
    const root = document.getElementById('ending-fade');
    if (!root) return Promise.resolve();
    const dur = ms || 700;
    root.style.transitionDuration = dur + 'ms';
    root.classList.remove('is-on');
    return sleep(dur + 40);
  }

  function warmGlow(ms) {
    const root = layer('ending-warm', 'ending-warm');
    const dur = ms || 1600;
    root.style.transitionDuration = dur + 'ms';
    root.classList.add('is-on');
    return sleep(dur + 40);
  }

  function doorGlow(ms) {
    const root = layer('ending-door-glow', 'ending-door-glow');
    root.classList.remove('is-on');
    void root.offsetWidth;
    root.classList.add('is-on');
    setTimeout(() => root.classList.remove('is-on'), (ms || 1600) + 80);
  }

  // ── 下坠(好结局) ────────────────────────────────────────────
  function fall(soft) {
    const root = layer('ending-fall', 'ending-fall');
    root.classList.remove('is-on', 'is-soft');
    void root.offsetWidth;
    if (soft) root.classList.add('is-soft');
    root.classList.add('is-on');
    if (!soft) quake(3, 900);
    return sleep(soft ? 2200 : 1050);
  }

  function freeze(ms) {
    screen.classList.add('is-ending-frozen');
    if (!reduced()) quake(1, Math.min(ms || 800, 900));
    return sleep(ms || 800).then(() => screen.classList.remove('is-ending-frozen'));
  }

  function recede(on) {
    screen.classList.toggle('is-ending-recede', !!on);
  }

  // ── 文字被擦掉(amnesia) ─────────────────────────────────────
  function eraseParagraph(p, ms) {
    const nodes = [];
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let t;
    while ((t = walker.nextNode())) if (t.nodeValue) nodes.push(t);
    const total = nodes.reduce((n, node) => n + node.nodeValue.length, 0);
    const saved = nodes.map((node) => ({ node, value: node.nodeValue }));
    p.classList.add('is-erasing');
    if (!total) return sleep(ms);
    const start = performance.now();
    return new Promise((resolve) => {
      const step = () => {
        const ratio = Math.min(1, (performance.now() - start) / ms);
        let remain = Math.round(total * (1 - ratio));
        saved.forEach((item) => {
          if (!item.node.isConnected) return;
          const len = Math.min(item.value.length, Math.max(0, remain));
          item.node.nodeValue = item.value.slice(0, len);
          remain -= len;
        });
        if (ratio < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  async function eraseParagraphs(paras, opts) {
    opts = opts || {};
    const list = (paras || []).slice();
    const charMs = opts.charMs || 1800;
    const gap = opts.gap == null ? 240 : opts.gap;
    for (let i = 0; i < list.length; i += 1) {
      const p = list[i];
      if (!p || !p.isConnected) continue;
      await eraseParagraph(p, charMs);
      await sleep(gap);
    }
  }

  async function eraseMapLabels(ms) {
    const labels = labelNodes();
    const each = Math.max(60, Math.round((ms || 1200) / Math.max(1, labels.length)));
    for (let i = 0; i < labels.length; i += 1) {
      const el = labels[i];
      if (!el.isConnected) continue;
      if (!el.dataset.ecOrig) el.dataset.ecOrig = el.textContent;
      el.textContent = '';
      await sleep(each);
    }
  }

  function corruptMap(entries) {
    mapOverrides = (Array.isArray(entries) ? entries : [])
      .filter((e) => e && e.key)
      .map((e) => ({ key: e.key, content: e.content || '' }));
    applyMapCorrupt();
  }

  // ── SAN 数字乱跳(结局回合 SAN 下降时) ────────────────────────
  // 找到个人信息页显示 SAN 的格子,先快速乱跳几下再落到新值;弱化时不动(平滑递减)。
  function sanNode() {
    return document.querySelector('#view-profile .pv-cell .pv-cell-value');
  }

  function jitterSan(from, to) {
    const node = sanNode();
    if (!node) return Promise.resolve();
    if (reduced()) return Promise.resolve();
    const start = typeof from === 'number' ? from : null;
    const end = typeof to === 'number' ? to : 0;
    const steps = 10;
    return new Promise((resolve) => {
      let i = 0;
      const tick = () => {
        if (i >= steps) { node.textContent = String(end); resolve(); return; }
        const base = start === null ? 0 : start + (end - start) * (i / steps);
        const val = Math.max(0, Math.round(base + (Math.random() - 0.5) * 7));
        node.textContent = String(val);
        i += 1;
        setTimeout(tick, 65 + Math.random() * 55);
      };
      tick();
    });
  }

  // ── 低理智定时污染(12–25s 一次,150ms) ─────────────────────
  const sanWatch = { timer: 0, san: null, max: null };
  function sanLow(san, max) {
    if (typeof san !== 'number') return false;
    return san < 20 || (typeof max === 'number' && max > 0 && san < max * 0.3);
  }

  function watchSan(san, sanMax) {
    sanWatch.san = san;
    sanWatch.max = sanMax;
    if (!sanLow(san, sanMax) || reduced()) { stopLowSan(); return; }
    if (sanWatch.timer) return;
    const tick = () => {
      sanWatch.timer = 0;
      if (!sanLow(sanWatch.san, sanWatch.max) || reduced() || corruptLevel) { stopLowSan(); return; }
      flickerOnce(3, 150);
      sanWatch.timer = setTimeout(tick, 12000 + Math.random() * 13000);
    };
    sanWatch.timer = setTimeout(tick, 12000 + Math.random() * 13000);
  }

  function stopLowSan() {
    if (sanWatch.timer) { clearTimeout(sanWatch.timer); sanWatch.timer = 0; }
  }

  // ── 走马灯期间满屏乱闪的字（「你看见了」「看见你了」……）──────────────
  // 每 90–220ms 在随机位置冒出一个字块：随机大小、角度、颜色，夹杂乱码，存活 120–520ms；
  // 期间偶尔整屏反相一下、心跳越来越密。返回 Promise（durationMs 后结束并清场）。
  function flashWords(words, durationMs) {
    if (reduced()) return Promise.resolve();
    const list = (Array.isArray(words) && words.length) ? words : ['看见你了'];
    const root = layer('ending-words', 'ending-words');
    root.replaceChildren();
    const started = Date.now();
    const total = durationMs || 9000;
    let beat = 0;
    return new Promise((resolve) => {
      const spawn = () => {
        const t = Date.now() - started;
        if (t >= total || !root.isConnected) {
          root.remove();
          screen.classList.remove('is-ending-invert');
          resolve();
          return;
        }
        const k = t / total;                       // 0 → 1，越往后越密、越大
        const n = 1 + (Math.random() < 0.35 + k * 0.5 ? 1 : 0) + (k > 0.6 && Math.random() < 0.5 ? 1 : 0);
        for (let i = 0; i < n; i += 1) {
          const w = document.createElement('span');
          w.className = 'ew-word tone-' + Math.floor(Math.random() * 3);
          const raw = list[Math.floor(Math.random() * list.length)];
          w.textContent = Math.random() < 0.3 ? glitchString(raw) : raw;
          const size = 5 + Math.random() * (9 + k * 14);   // cqw
          w.style.fontSize = size.toFixed(1) + 'cqw';
          w.style.left = (Math.random() * 82 - 4).toFixed(1) + '%';
          w.style.top = (Math.random() * 90 - 2).toFixed(1) + '%';
          w.style.rotate = ((Math.random() - 0.5) * (30 + k * 40)).toFixed(1) + 'deg';
          if (Math.random() < 0.25) w.style.writingMode = 'vertical-rl';
          root.append(w);
          setTimeout(() => w.remove(), 120 + Math.random() * 400);
        }
        if (Math.random() < 0.06 + k * 0.08) {
          screen.classList.add('is-ending-invert');
          setTimeout(() => screen.classList.remove('is-ending-invert'), 70 + Math.random() * 60);
        }
        if (t >= beat) {
          if (window.Sfx) window.Sfx.play('heartbeat', { volume: 0.7 + k * 0.3 });
          buzz([40, 40, 60]);
          beat = t + Math.max(380, 1300 - k * 950);
        }
        setTimeout(spawn, Math.max(60, 220 - k * 150) * (0.6 + Math.random() * 0.6));
      };
      spawn();
    });
  }

  // ── 疯狂之后：界面文字长期掺着乱码（地图名、节点名、输入框、结局弹窗），
  // 每 350ms 换一次乱码位置；玩家离开游戏页（回主页 / 新开局）时自动复原并停止。
  let taintTimer = 0;
  let taintJobs = [];
  function taintTargets() {
    const sel = '#map-nameplate, #map-inner .node-label, .pv-dialog-title, .pv-dialog-body p, #view-profile .pv-text';
    return Array.from(screen.querySelectorAll(sel)).filter((el) => el.childElementCount === 0 && el.textContent.trim());
  }
  function taintUI(ratio) {
    if (reduced()) return;
    const r = ratio || 0.22;
    untaintUI();
    const input = document.getElementById('action-input');
    const tick = () => {
      if (reduced() || (screen.dataset.view && screen.dataset.view !== 'game' && screen.dataset.view !== 'profile')) {
        untaintUI();
        return;
      }
      taintTargets().forEach((el) => {
        let job = taintJobs.find((j) => j.el === el);
        if (!job) { job = { el, original: el.textContent }; taintJobs.push(job); }
        const arr = Array.from(job.original);
        el.textContent = arr.map((ch) => (ch.trim() && Math.random() < r
          ? GLITCH_CHARS[Math.floor(Math.random() * GLITCH_CHARS.length)] : ch)).join('');
      });
      if (input) input.placeholder = glitchString('你看见了');
      taintTimer = setTimeout(tick, 350);
    };
    tick();
  }
  function untaintUI() {
    if (taintTimer) { clearTimeout(taintTimer); taintTimer = 0; }
    taintJobs.forEach((j) => { if (j.el.isConnected) j.el.textContent = j.original; });
    taintJobs = [];
  }

  // 游戏中切到弱化:立刻撤掉污染
  window.addEventListener('tcoai:reduce-horror', () => {
    if (reduced()) { clearCorruption(); untaintUI(); }
  });

  window.EndingFx = {
    quake,
    buzz,
    montage,
    corruptUI,
    clearCorruption,
    reset,
    corruptMap,
    jitterSan,
    fadeTo,
    fadeOut,
    warmGlow,
    doorGlow,
    fall,
    freeze,
    recede,
    eraseParagraphs,
    eraseMapLabels,
    watchSan,
    stopLowSan,
    flashWords,
    taintUI,
    untaintUI
  };
})();