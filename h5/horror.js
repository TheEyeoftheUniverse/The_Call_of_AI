/*
 * horror.js —— 恐怖演出与场景插画（2026-11-28）
 *
 * 一、场景插画：每个地点一张手绘场景图（assets/scenes/<地点键>.webp），铺在正文区底下，
 *    换地点时交叉淡入；危险实体被激活时，所在场景换成「激活态」插画。
 * 二、恐怖演出：画面震动 / 持续颤抖 / 暗角脉冲 / 激活态闪现 / 手机震动 / 乱码闪烁 /
 *    渐进文字 / 伪系统消息 / 往输入框里「替你」打字。
 *    由 wiring.js 在回合结果落地后调用（理智、生命变化，危险实体激活，模组演出标签）。
 * 三、弱化恐怖：惊吓类演出直接跳过（不震屏 / 不手机震动 / 不闪暗角），背景用温和版本，
 *    红字只「醒来」不闪烁；非弱化模式行为不变。手机震动另受设置里的「震动」开关控制。
 *
 * 全部静默降级：任何一步出错都不挡正文。
 */
(() => {
  'use strict';

  const screen = document.getElementById('screen');
  if (!screen) return;

  // 场景图清单（模组「门缝」）；没有图的地点不显示插画
  const SCENES = new Set(['master_bedroom', 'second_floor_hallway', 'guest_bedroom', 'study',
    'first_floor_hallway', 'living_room', 'kitchen', 'outside', 'basement', 'ritual_chamber',
    'black_pit', 'emily_exit']);
  // 危险实体激活后换用的场景图：地点键 → 激活态图
  // 追逐中客厅背景用「异常态」（身体明显折断）；「激活态」只用来在惊动那一刻整屏闪现
  const ACTIVE_VARIANT = { living_room: 'living_room_abnormal' };
  const FLASH_ART = { living_room: 'living_room_active' };
  // 子节点（micro_scenes）进入时的背景图
  const MICRO_ART = { master_bedroom_peek: 'peek', guest_bedroom_peek: 'peek', study_peek: 'peek', kitchen_suicide: 'kitchen_knife' };
  // 弱化恐怖时换用的温和版本（同一场景：远/低机位、暖光、无畸形与血色；管家的头始终在画框外）
  const SOFT_VARIANT = { living_room: 'living_room_soft', living_room_active: 'living_room_soft', living_room_abnormal: 'living_room_soft' };
  const soften = (key) => (key && reduced() && SOFT_VARIANT[key]) || key;
  const sceneUrl = (key) => 'assets/scenes/' + key + '.webp';

  const reduced = () => typeof window.tcoaiReduceHorror === 'function' && window.tcoaiReduceHorror();
  const k = () => (reduced() ? 0.35 : 1);   // 弱化系数

  function vibrateAllowed() {
    try {
      const s = JSON.parse(localStorage.getItem('ui-settings') || '{}');
      return s.vibrate !== false;
    } catch (e) { return true; }
  }

  // ── 图层 ────────────────────────────────────────────────────
  function el(id, className, parent) {
    let node = document.getElementById(id);
    if (!node) {
      node = document.createElement('div');
      node.id = id;
      node.className = className;
      node.setAttribute('aria-hidden', 'true');
      (parent || screen).append(node);
    }
    return node;
  }

  // 场景插画：两层交替淡入，放在正文暗底之上、故事框之下
  let sceneLayers = null, sceneFront = 0, sceneKey = '';
  function ensureScene() {
    if (sceneLayers) return sceneLayers;
    const bg = document.getElementById('content-bg');
    const host = el('scene-art', 'scene-art');
    if (bg && bg.parentElement) bg.after(host);
    host.innerHTML = '<div class="scene-layer"></div><div class="scene-layer"></div><div class="scene-shade"></div>';
    sceneLayers = host.querySelectorAll('.scene-layer');
    return sceneLayers;
  }

  function showScene(key) {
    if (!key || key === sceneKey) return;
    const layers = ensureScene();
    sceneKey = key;
    const url = sceneUrl(key);
    const img = new Image();
    img.onload = () => {
      if (sceneKey !== key) return;
      const next = layers[1 - sceneFront];
      if (reduced()) next.style.transitionDuration = '1200ms';
      else next.style.removeProperty('transition-duration');
      next.style.backgroundImage = 'url("' + url + '")';
      next.classList.add('is-on');
      layers[sceneFront].classList.remove('is-on');
      sceneFront = 1 - sceneFront;
    };
    img.src = url;
  }

  function hideScene() {
    if (!sceneLayers) return;
    sceneKey = '';
    sceneLayers.forEach((l) => l.classList.remove('is-on'));
  }

  // ── 状态快照：判断这一回合发生了什么 ───────────────────────────
  function snapshot(gs, mapData) {
    const g = gs && typeof gs === 'object' ? gs : {};
    const p = g.player || {};
    const ws = g.world_state || {};
    const npcs = ws.npcs || {};
    const active = Object.keys(npcs).filter((n) => npcs[n] && npcs[n].chase_state && npcs[n].chase_state.active);
    const flags = ws.flags || {};
    // 只认「危险实体」造成的标记：引擎把被惊动 / 激活的实体所在地点放进 danger_locations。
    // （以前按 *_warning_shown 旗标判断，后门的「迷失平原」警告也会误触发管家演出）
    const warned = Array.isArray(mapData && mapData.danger_locations) ? mapData.danger_locations.slice() : [];
    return {
      doorOpen: !!flags.door_unlocked,
      knocked: !!flags.guest_bedroom_first_knock_shown,
      san: typeof p.san === 'number' ? p.san : null,
      hp: typeof p.hp === 'number' ? p.hp : null,
      active,
      warned,
      loc: (mapData && mapData.current_location) || g.current_location || ''
    };
  }

  // 临时场景：玩家敲了次卧的门但人还在走廊——这一处停留期间显示「门关着」那张
  let sceneOverride = null;
  function sceneFor(snap) {
    if (!snap.loc) return '';
    if (sceneOverride && (sceneOverride.loc === snap.loc || sceneOverride.loc === '*')) return sceneOverride.key;
    sceneOverride = null;
    // 艾米莉：门锁着时是关着的门（门缝下有她的脚影），开门后才看得到她
    if (snap.loc === 'guest_bedroom' && !snap.doorOpen) return 'guest_bedroom_closed';
    if (snap.active.length && ACTIVE_VARIANT[snap.loc]) return soften(ACTIVE_VARIANT[snap.loc]);
    return SCENES.has(snap.loc) ? soften(snap.loc) : '';
  }

  // ── 基础演出 ────────────────────────────────────────────────
  // 播一次就撤掉标记：元素被隐藏再显示时，浏览器会把还挂着的 CSS 动画从头重播
  // （切到个人信息页再回来会重播管家演出，就是这个原因）
  function restartClass(node, cls) {
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
    const done = (e) => {
      if (e.target !== node) return;
      node.removeEventListener('animationend', done);
      node.classList.remove(cls);
    };
    node.addEventListener('animationend', done);
  }

  // 画面震动：amp 为幅度（cqw），ms 为时长
  function shake(amp, ms) {
    if (reduced()) return;
    screen.style.setProperty('--fx-amp', (amp * k()).toFixed(2) + 'cqw');
    screen.style.setProperty('--fx-dur', Math.round(ms * (reduced() ? 0.6 : 1)) + 'ms');
    restartClass(screen, 'fx-shake');
    setTimeout(() => screen.classList.remove('fx-shake'), ms + 50);
  }

  // 危险实体追逐期间：不再持续晃动（晃眼），改为每隔 7–14 秒随机抖一下；地图染红
  let threatTimer = 0;
  function tremble(on) {
    const map = document.getElementById('map-inner');
    if (map) map.classList.toggle('is-threat', !!on);   // 染红保留
    const trembling = !!on && !reduced();               // 弱化时不颤抖
    if (trembling && !threatTimer) {
      const tick = () => {
        threatTimer = setTimeout(() => {
          if (!threatTimer) return;
          if (reduced()) { threatTimer = 0; return; }
          shake(0.4, 280);
          buzz([35]);
          tick();
        }, 7000 + Math.random() * 7000);
      };
      tick();
    } else if (!trembling && threatTimer) {
      clearTimeout(threatTimer);
      threatTimer = 0;
    }
  }

  // 暗角脉冲：color = 'blood' | 'void'
  function pulse(color, ms) {
    if (reduced()) return;
    const v = el('fx-vignette', 'fx-vignette');
    v.dataset.tone = color;
    v.style.setProperty('--fx-peak', String(reduced() ? 0.45 : 0.95));
    v.style.setProperty('--fx-dur', ms + 'ms');
    restartClass(v, 'is-pulse');
  }

  // 整屏闪现一张插画（激活态）
  function flashArt(key, ms, text) {
    // 红字压在糊脸大图之上，和大图同时出现
    if (text) {
      const t = el('fx-flash-text', 'fx-flash-text');
      t.textContent = text;
      t.dataset.text = text;
      t.style.setProperty('--fx-dur', ms + 'ms');
      restartClass(t, 'is-on');
      glitchSpan(t, Math.max(2, Math.round(ms / 1300)));
    }
    const f = el('fx-flash', 'fx-flash');
    f.style.backgroundImage = 'url("' + sceneUrl(key) + '")';
    f.style.setProperty('--fx-peak', String(reduced() ? 0.5 : 1));
    f.style.setProperty('--fx-dur', ms + 'ms');
    restartClass(f, 'is-on');
  }

  function buzz(pattern) {
    if (reduced()) return;
    if (!vibrateAllowed() || !navigator.vibrate) return;
    const p = reduced() ? pattern.slice(0, 1).map((t) => Math.round(t * 0.5)) : pattern;
    try { navigator.vibrate(p); } catch (e) { /* 不支持就算了 */ }
  }

  function blink() {
    try { if (window.FrameAnim && window.FrameAnim.blinkNow) window.FrameAnim.blinkNow(); } catch (e) { /* 忽略 */ }
  }

  // ── 文字演出 ────────────────────────────────────────────────
  const GLITCH_CHARS = '█▓▒░╫╬╪╩╦╠╣╚╗╔║═─│┤┐└┘┌├';
  // bursts：连闪几轮；每轮 6 次乱码替换（原项目参数），轮与轮之间停一下。
  // 返回 Promise：全部 burst 结束时 resolve，流式正文要等它再继续。
  function glitchSpan(span, bursts) {
    if (reduced()) {
      // 弱化：不替换字符、不闪烁，只让红字以「醒来」的暗红色出现
      if (!span) return Promise.resolve();
      span.classList.add('is-awake');
      return new Promise((resolve) => setTimeout(resolve, 600));
    }
    if (window.Sfx) window.Sfx.play('glitch', { volume: 0.45 });
    if (!span) return Promise.resolve();
    const original = span.dataset.text || span.textContent;
    span.dataset.text = original;
    let left = Math.max(1, bursts || 1);
    return new Promise((resolve) => {
      const burst = () => {
        span.classList.add('glitching');
        let n = 0;
        const step = () => {
          if (n >= (reduced() ? 3 : 6)) {
            span.textContent = original;
            span.classList.remove('glitching');
            left -= 1;
            if (left > 0) setTimeout(burst, reduced() ? 900 : 550);
            else resolve();
            return;
          }
          n += 1;
          span.textContent = Array.from(original).map((ch) =>
            (Math.random() < (reduced() ? 0.15 : 0.3) ? GLITCH_CHARS[Math.floor(Math.random() * GLITCH_CHARS.length)] : ch)).join('');
          setTimeout(step, 100 + Math.random() * 100);
        };
        step();
      };
      burst();
    });
  }

  function echoSpan(span, phases) {
    if (!phases || phases.length < 2) return;
    let i = 0;
    const timer = setInterval(() => {
      i += 1;
      span.classList.remove('fx-echo-in');
      void span.offsetWidth;
      span.textContent = phases[i];
      span.classList.add('fx-echo-in');
      if (i >= phases.length - 1) clearInterval(timer);
    }, reduced() ? 1400 : 1000);
  }

  // 把正文里的 %%GLITCH:n%%…%%/GLITCH%% / %%ECHO:n%%…%%/ECHO%% 标记变成可动画的 span
  const MARKER = /%%(GLITCH|ECHO):(\d+)%%([\s\S]*?)%%\/\1%%/g;
  function renderMarked(node, text) {
    const str = String(text == null ? '' : text);
    let last = 0, m;
    const spans = [];
    MARKER.lastIndex = 0;
    while ((m = MARKER.exec(str))) {
      if (m.index > last) node.append(document.createTextNode(str.slice(last, m.index)));
      const span = document.createElement('span');
      span.className = m[1] === 'GLITCH' ? 'fx-glitch-text' : 'fx-echo-text';
      span.textContent = m[3];
      span.dataset.kind = m[1];
      span.dataset.id = m[2];
      node.append(span);
      spans.push(span);
      last = MARKER.lastIndex;
    }
    if (last < str.length) node.append(document.createTextNode(str.slice(last)));
    return spans;
  }

  // 往输入框里一个字一个字「替你」打字
  function injectInput(text) {
    const input = document.getElementById('action-input');
    if (!input || !text) return Promise.resolve();
    return new Promise((resolve) => {
    const chars = Array.from(String(text));
    let i = 0;
    input.classList.add('fx-possessed');
    const timer = setInterval(() => {
      input.value += chars[i];
      i += 1;
      if (i >= chars.length) {
        clearInterval(timer);
        setTimeout(() => input.classList.remove('fx-possessed'), 1200);
        resolve();
      }
    }, reduced() ? 90 : 55);
    buzz([30, 40, 30, 40, 30]);
    });
  }

  // ── 对外：一回合结果的演出编排（事件驱动，不再用固定定时器） ──
  // appendParagraph(text, kind) 由 wiring 提供；现在它返回流式打字完成后的 Promise，
  // 所以段落 / 系统回响都等这段逐字打完再播下一段。
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const FLASH_MS = 4500;   // 糊脸大图持续时间

  async function playEffects(effects, appendParagraph) {
    let prev = null;
    let prevParagraph = null;
    for (const eff of (Array.isArray(effects) ? effects : [])) {
      if (!eff || typeof eff !== 'object') continue;
      if (!['paragraph', 'system_echo', 'inject_input'].includes(eff.type)) continue;
      let wait = Number.isFinite(eff.delay_ms) && eff.delay_ms >= 0 ? eff.delay_ms
        : (prev === 'paragraph' && eff.type === 'paragraph' ? 500 : 800);
      if (eff.type === 'paragraph') {
        // 弱化:与上一段完全相同的段落不再重复刷屏(疯狂结局的连发「看见你了。」)
        if (reduced() && eff.content === prevParagraph) continue;
        prevParagraph = eff.content;
        if (reduced()) wait = Math.max(600, wait);   // 段落之间至少停 600ms
      }
      await sleep(wait);
      if (eff.type === 'paragraph') await appendParagraph(eff.content, 'host');
      else if (eff.type === 'system_echo') {
        await appendParagraph(eff.content, 'system-echo');
        if (!reduced()) { if (window.Sfx) window.Sfx.play('whisper', { volume: 0.6 }); shake(0.35, 260); buzz([25]); }
      }
      else if (eff.type === 'inject_input') await injectInput(eff.content);
      prev = eff.type;
    }
  }

  // ── 回合演出：prepareTurn → 正文流式（红字处 await glitchBeat）→ finishTurn ──
  // 危险实体首次被惊动时记下的「待糊脸」目标；由 glitchBeat 或 finishTurn 消费
  let pendingThreat = null;

  // 这一回合是否「首次惊动 / 激活」了一个有糊脸大图的危险实体；是则返回它的房间
  function threatRoom(prev, next) {
    const newlyDanger = next.warned.filter((r) => prev.warned.indexOf(r) < 0);
    const newlyActive = next.active.filter((n) => prev.active.indexOf(n) < 0);
    const hit = newlyDanger.find((r) => FLASH_ART[r]);
    if (hit) return hit;
    if (newlyActive.length) return Object.keys(FLASH_ART).find((r) => next.warned.indexOf(r) >= 0 || r === next.loc || r === prev.loc) || null;
    return null;
  }

  // 第一拍：叙述开始流式之前调用。只把背景切到静止的客厅（弱化恐怖用温和版），
  // 不再定时糊脸——糊脸时机由正文里红字实际打到的时刻决定。
  function prepareTurn(prev, next) {
    if (!prev || !next) return;
    const room = threatRoom(prev, next);
    if (!room) return;
    pendingThreat = { room, loc: next.loc };
    sceneOverride = { loc: next.loc, key: soften(room) };
    showScene(soften(room));
  }

  // 正文流式打到红字：就在这一刻糊脸 + 乱码，等乱码和大图都播完再 resolve，
  // 让后续文字接着打。没有待糊脸目标时只让这段红字「醒来」轻闪。
  async function glitchBeat(span, text) {
    const threat = pendingThreat;
    if (threat && !reduced()) {
      pendingThreat = null;
      flashArt(FLASH_ART[threat.room], FLASH_MS, text);
      if (window.Sfx) window.Sfx.play('sting_threat', { volume: 0.9 });
      shake(1.6, 1300);
      pulse('blood', 3200);
      buzz([90, 60, 220, 80, 420]);
      setTimeout(blink, 500);
      if (span) span.classList.add('is-awake');
      await Promise.all([sleep(FLASH_MS), glitchSpan(span, 4)]);
      // 糊脸之后背景停在异常态
      sceneOverride = { loc: threat.loc, key: ACTIVE_VARIANT[threat.room] || threat.room };
      showScene(sceneOverride.key);
      return;
    }
    if (threat) {
      // 弱化恐怖：不糊脸，只把背景淡入温和的激活态
      pendingThreat = null;
      sceneOverride = { loc: threat.loc, key: SOFT_VARIANT[FLASH_ART[threat.room]] || soften(threat.room) };
      showScene(sceneOverride.key);
      shake(0.6, 500);
      buzz([60]);
      if (span) span.classList.add('is-awake');
      await glitchSpan(span, 2);
      return;
    }
    if (span) {
      span.classList.add('is-awake');
      shake(0.3, 300);
      await glitchSpan(span, 3);
    }
  }

  // 叙述 / effects 全部播完后的收尾：理智·生命变化、地图染红、敲门换图；
  // 若整段叙述没有红字承接糊脸，在这里补一次（不带红字文本）。
  async function finishTurn(prev, next) {
    if (!prev || !next) return;
    if (!threatRoom(prev, next)) {
      const sanLoss = prev.san !== null && next.san !== null ? prev.san - next.san : 0;
      const hpLoss = prev.hp !== null && next.hp !== null ? prev.hp - next.hp : 0;
      if (sanLoss > 0) {
        shake(0.45 + Math.min(sanLoss, 8) * 0.12, 520 + sanLoss * 40);
        pulse('void', 1400 + sanLoss * 80);
        buzz([40, 50, 90]);
        if (!reduced()) {
          if (window.Sfx) window.Sfx.play('heartbeat', { volume: 0.8 });
          if (sanLoss >= 5) setTimeout(blink, 300);
        }
      }
      if (hpLoss > 0) {
        shake(0.7 + Math.min(hpLoss, 5) * 0.15, 600);
        pulse('blood', 1200);
        buzz([160]);
      }
    }
    if (pendingThreat) {
      const threat = pendingThreat;
      pendingThreat = null;
      if (reduced()) {
        sceneOverride = { loc: threat.loc, key: SOFT_VARIANT[FLASH_ART[threat.room]] || soften(threat.room) };
        showScene(sceneOverride.key);
        shake(0.6, 500);
        buzz([60]);
      } else {
        flashArt(FLASH_ART[threat.room], FLASH_MS, '');
        shake(1.6, 1300);
        pulse('blood', 3200);
        buzz([90, 60, 220, 80, 420]);
        setTimeout(blink, 500);
        await sleep(FLASH_MS);
        sceneOverride = { loc: threat.loc, key: ACTIVE_VARIANT[threat.room] || threat.room };
        showScene(sceneOverride.key);
      }
    }
    tremble(next.active.length > 0);
    if (next.knocked && !prev.knocked && !next.doorOpen) {
      sceneOverride = { loc: next.loc, key: 'guest_bedroom_closed' };
      showScene('guest_bedroom_closed');
      buzz([25, 60, 25]);   // 敲门的手感
      if (window.Sfx) window.Sfx.play('knock');
    }
  }

  // 游戏中途切换「弱化恐怖」：立刻换成对应版本的场景图
  let lastState = null;
  window.addEventListener('tcoai:reduce-horror', () => {
    if (lastState) window.Horror.updateScene(lastState[0], lastState[1]);
  });

  window.Horror = {
    snapshot,
    prepareTurn,
    glitchBeat,
    finishTurn,
    renderMarked,
    echoSpan,
    playEffects,
    updateScene(gs, mapData) {
      try {
        lastState = [gs, mapData];
        const snap = snapshot(gs, mapData);
        const key = sceneFor(snap);
        if (key) showScene(key); else hideScene();
        tremble(snap.active.length > 0);
      } catch (e) { /* 忽略 */ }
    },
    hideScene,
    // 等本回合演出播完（结局弹窗用）；正文与 effects 已由 wiring 逐段 await，
    // 这里再留一小段余量给余震 / 淡出。
    settle() { return sleep(300); },
    // 进入子节点（门缝 / 以刀自尽）：背景换成对应插画
    enterMicro(key) {
      const art = MICRO_ART[key];
      if (!art) return;
      sceneOverride = { loc: '*', key: art };
      showScene(art);
      shake(0.5, 400);
      buzz([40, 60, 40]);
    },
    // 手动调试用
    test(kind) {
      const base = { san: 50, hp: 10, active: [], warned: [], loc: 'living_room' };
      if (kind === 'threat') {
        const next = { san: 50, hp: 10, active: ['管家'], warned: [], loc: 'living_room' };
        prepareTurn(base, next);
        const span = document.createElement('span');
        span.className = 'fx-glitch-text';
        span.textContent = '脊椎中段的某个位置，朝一个不该存在的方向弯折了一寸。';
        glitchBeat(span, span.textContent).then(() => finishTurn(base, next));
      } else if (kind === 'san') {
        finishTurn(base, { san: 44, hp: 10, active: [], warned: [], loc: '' });
      } else if (kind === 'hp') {
        finishTurn(base, { san: 50, hp: 7, active: [], warned: [], loc: '' });
      }
    }
  };
})();
