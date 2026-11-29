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

  function showScene(key, dur) {
    if (!key || key === sceneKey) return;
    const layers = ensureScene();
    sceneKey = key;
    const url = sceneUrl(key);
    const img = new Image();
    img.onload = () => {
      if (sceneKey !== key) return;
      const next = layers[1 - sceneFront];
      if (dur) next.style.transitionDuration = dur + 'ms';
      else if (reduced()) next.style.transitionDuration = '1200ms';
      else next.style.removeProperty('transition-duration');
      next.style.backgroundImage = 'url("' + url + '")';
      next.dataset.key = key;   // 个别图需要单独裁切（管家激活态只露到肩膀）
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
    const locs = (mapData && mapData.locations) || {};
    const visited = Object.keys(locs).filter((key) => locs[key] && locs[key].visited);
    return {
      doorOpen: !!flags.door_unlocked,
      knocked: !!flags.guest_bedroom_first_knock_shown,
      san: typeof p.san === 'number' ? p.san : null,
      sanMax: typeof p.san_max === 'number' ? p.san_max : null,
      hp: typeof p.hp === 'number' ? p.hp : null,
      active,
      warned,
      loc: (mapData && mapData.current_location) || g.current_location || '',
      // 结局回合:after 有 ending、before 没有 → 本回合触发结局
      ending: flags.ending_id || '',
      endingVariant: flags.ending_variant || '',
      endingPhase: flags.ending_phase || '',
      visited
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
      if (!['paragraph', 'system_echo', 'inject_input', 'map_corrupt'].includes(eff.type)) continue;
      let wait = Number.isFinite(eff.delay_ms) && eff.delay_ms >= 0 ? eff.delay_ms
        : (prev === 'paragraph' && eff.type === 'paragraph' ? 500 : 800);
      if (eff.type === 'map_corrupt') wait = 40;      // 地图污染瞬间铺开,不拖节奏
      if (eff.type === 'paragraph') {
        // 弱化:与上一段完全相同的段落不再重复刷屏(疯狂结局的连发「看见你了。」)
        if (reduced() && eff.content === prevParagraph) continue;
        prevParagraph = eff.content;
        if (reduced()) wait = Math.max(600, wait);   // 段落之间至少停 600ms
      }
      await sleep(wait);
      if (eff.type === 'paragraph') {
        endingParagraph(eff);
        await appendParagraph(eff.content, 'host');
      }
      else if (eff.type === 'system_echo') {
        await appendParagraph(eff.content, 'system-echo');
        if (!reduced()) { if (window.Sfx) window.Sfx.play('whisper', { volume: 0.6 }); shake(0.35, 260); buzz([25]); }
        // getlost:「欢迎光临。」出现时一次强 quake + glitch 音
        if (endingRun && endingRun.kind === 'getlost' && !reduced()) {
          if (Fx()) Fx().quake(3, 1400);
          if (window.Sfx) window.Sfx.play('glitch', { volume: 0.7 });
        }
      }
      else if (eff.type === 'inject_input') {
        await injectInput(eff.content);
        // san_zero:幽灵打字时定格 + 轻微抖动
        if (endingRun && endingRun.kind === 'san_zero' && !reduced() && Fx()) {
          Fx().freeze(1200);
          Fx().quake(2, 1100);
        }
      }
      else if (eff.type === 'map_corrupt') {
        // 收集起来,等 renderMap 之后在 finishTurn 里统一铺到地图上
        if (endingRun && !reduced()) endingRun.mapCorrupt.push({ key: eff.target, content: eff.content });
      }
      prev = eff.type;
    }
  }

  // ── 回合演出：prepareTurn → 正文流式（红字处 await glitchBeat）→ finishTurn ──
  // 危险实体首次被惊动时记下的「待糊脸」目标；由 glitchBeat 或 finishTurn 消费
  let pendingThreat = null;

  // ── 结局演出编排（ending-fx）──────────────────────────────────
  // prepareTurn 起手 → playEffects 按段落推进 → settle() 收尾后才让结局弹窗出现。
  // 所有判断都现读 reduced()，不缓存。工具层见 ending.js 的 window.EndingFx。
  const Fx = () => window.EndingFx;
  let endingRun = null;

  function endingKind(snap) {
    const id = snap.ending || '';
    if (!id) return '';
    if (id === 'door_peek_gaze') return 'peek';
    if (id === 'insane') return snap.endingVariant === 'san_zero' ? 'san_zero' : 'gaze';
    if (id === 'amnesia') return 'amnesia';
    if (id === 'getlost') return 'getlost';
    if (id === 'escaped' || id === 'emily_escaped') return 'escape';
    return 'generic';
  }

  function visitedKeys(snap) {
    return (Array.isArray(snap.visited) ? snap.visited : []).filter((key) => key && key !== snap.loc);
  }

  function endingBg(kind, snap) {
    // 弱化：不出现管家的身形，停在玩家所在房间 / 温和版客厅
    if (kind === 'peek') return reduced() ? (SCENES.has(snap.loc) ? snap.loc : '') : 'peek';
    if (kind === 'gaze') return reduced() ? 'living_room_soft' : 'living_room_abnormal';
    if (kind === 'amnesia') return reduced() ? 'kitchen' : 'kitchen_knife';
    if (kind === 'getlost') return 'outside';
    if (kind === 'escape') return snap.ending === 'emily_escaped' ? 'emily_exit' : 'black_pit';
    return '';
  }

  function storyParagraphs() {
    const root = document.getElementById('story-copy');
    return root ? Array.from(root.querySelectorAll('p')) : [];
  }

  // 弱化:对视 / 理智归零的慢速闪回(去过的 2–3 个地点,每张 1.5s、模糊、半透明)
  function startSoftMontage(run) {
    const eff = Fx();
    if (!eff || run.montageStarted) return;
    run.montageStarted = true;
    const frames = visitedKeys(run.next).slice(0, 3);
    ['second_floor_hallway', 'first_floor_hallway', 'living_room'].forEach((key) => {
      if (frames.length < 3 && frames.indexOf(key) < 0) frames.push(key);
    });
    run.montage = eff.montage(frames.map(soften), { max: 3, frameMs: 1500, opacity: 0.4 });
  }

  function beginEnding(prev, next) {
    const kind = endingKind(next);
    if (!kind) return;
    const eff = Fx();
    const soft = reduced();
    endingRun = {
      kind, prev, next, level: 0, montage: null, montageStarted: false,
      last: null, paragraphs: 0, timers: [], mapCorrupt: []
    };
    const bg = endingBg(kind, next);
    if (bg) { sceneOverride = { loc: '*', key: bg }; showScene(bg); }
    if (!eff) return;
    if (kind === 'gaze' || kind === 'peek') {
      if (soft) startSoftMontage(endingRun);            // 弱化:慢速闪回
      else { eff.corruptUI(1); endingRun.level = 1; eff.quake(1, 900); buzz([35]); }
    } else if (kind === 'san_zero') {
      startSoftMontage(endingRun);                       // 较轻的闪回（慢放、褪色）
      if (!soft) {
        eff.corruptUI(1); endingRun.level = 1;
        endingRun.timers.push(
          setTimeout(() => { if (endingRun) { eff.corruptUI(2); endingRun.level = Math.max(endingRun.level, 2); } }, 3200),
          setTimeout(() => { if (endingRun) { eff.corruptUI(3); endingRun.level = 3; eff.quake(2, 1400); } }, 6400)
        );
      }
    } else if (kind === 'getlost') {
      eff.recede(true);                                  // 慢慢去饱和、后退
      if (!soft) { eff.corruptUI(2); endingRun.level = 2; }
    } else if (kind === 'amnesia') {
      if (!soft) { eff.corruptUI(1); endingRun.level = 1; }
    }
    // escape（好结局）:无开场污染,收尾在下坠时
  }

  // 对视类:正文进入重复段落（「看见你了。」连发）→ 快闪 montage + 升级污染
  function endingParagraph(eff) {
    const run = endingRun;
    if (!run || eff.type !== 'paragraph') return;
    run.paragraphs += 1;
    if ((run.kind === 'gaze' || run.kind === 'peek') && !run.montageStarted
      && run.last !== null && eff.content === run.last) {
      run.montageStarted = true;
      // 走马灯：去过的地点轮两遍，每隔一张插一帧糊脸 / 门缝 / 异常态，越闪越快，最后停在脸上
      const visited = visitedKeys(run.next).slice(0, 8);
      const horrors = ['living_room_active', 'peek', 'living_room_abnormal', 'living_room_active', 'kitchen_knife'];
      const seq = [];
      let h = 0;
      for (let round = 0; round < 2; round += 1) {
        visited.forEach((key, i) => {
          seq.push(key);
          if (i % 2 === 1) { seq.push(horrors[h % horrors.length]); h += 1; }
        });
      }
      if (!visited.length) seq.push('living_room_abnormal', 'peek', 'living_room_active');
      const face = run.kind === 'peek' ? 'peek' : 'living_room_active';
      const e = Fx();
      // 闪图的同时，「你看见了」「看见你了」满屏乱闪（任意位置、大小、角度）
      const words = run.kind === 'peek'
        ? ['它看见你了', '看见你了', '你看见了', '门缝', '看见']
        : ['你看到了', '看见你了', '你看见了', '它在看', '看见'];
      run.montage = e ? Promise.all([
        e.montage(seq, { face, max: seq.length, burstMs: 9500 }),
        e.flashWords ? e.flashWords(words, 9500) : null
      ]) : null;
      if (e) {
        e.corruptUI(2); run.level = 2;
        // 走马灯期间整屏一阵接一阵地抖（单次 quake 拉长会变成慢摇，所以连续触发）
        for (let t = 0; t < 9500; t += 950) {
          run.timers.push(setTimeout(() => { if (endingRun === run) e.quake(t < 3500 ? 2 : 3, 900); }, t));
        }
        run.timers.push(setTimeout(() => { if (endingRun === run) { e.corruptUI(3); run.level = 3; } }, 3500));
      }
      if (window.Sfx) window.Sfx.play('sting_threat', { volume: 0.85 });
      buzz([90, 60, 220, 80, 420]);
    }
    run.last = eff.content;
  }

  // 结局收尾:全部演出播完后才 resolve,结局弹窗自然延后。
  async function settle() {
    const run = endingRun;
    const eff = Fx();
    if (!run) { await sleep(300); return; }
    const soft = reduced();
    // refreshState 会重画地图节点,getlost 的污染要保持到黑屏前,这里补铺一次
    if (run.mapCorrupt.length && eff) eff.corruptMap(run.mapCorrupt);
    if (run.montage) { try { await run.montage; } catch (e) { /* 忽略 */ } }
    run.timers.forEach((t) => clearTimeout(t));
    if (!eff) { endingRun = null; return; }

    if (run.kind === 'gaze' || run.kind === 'peek') {
      await eff.fadeTo('#000', soft ? 1500 : 700);
      await sleep(soft ? 1200 : 1500);
    } else if (run.kind === 'san_zero') {
      await eff.fadeTo('#000', soft ? 1500 : 900);
      await sleep(1000);
    } else if (run.kind === 'amnesia') {
      await eff.eraseParagraphs(storyParagraphs(), { charMs: soft ? 3600 : 1800, gap: soft ? 400 : 240 });
      await eff.eraseMapLabels(soft ? 1600 : 1200);
      await eff.fadeTo('#fff', soft ? 1400 : 800);
      await sleep(700);
    } else if (run.kind === 'getlost') {
      if (!soft) eff.quake(3, 1200);
      // 让被染污的地图在灰屏盖上来之前被看见一会儿
      await sleep(soft ? 600 : 900);
      await eff.fadeTo('#8b8b86', 1200);
      await sleep(900);
    } else if (run.kind === 'escape') {
      await eff.fall(soft);                              // 向下坠落 + 颤动（弱化:只淡出）
      await eff.fadeTo('#000', soft ? 1200 : 500);
      await sleep(soft ? 1200 : 1000);
      await eff.fadeOut(soft ? 1800 : 1200);
      await eff.warmGlow(soft ? 2000 : 1600);            // 黑屏后慢慢亮起暖光
    } else {
      await sleep(300);
    }
    eff.reset({ keepWarm: run.kind === 'escape' });      // 结局弹窗前恢复干净界面
    // 疯了之后界面文字不再可靠：地图名、节点、弹窗里长期掺着乱码，回主页时复原
    if (!soft && eff.taintUI && (run.kind === 'gaze' || run.kind === 'peek' || run.kind === 'san_zero')) eff.taintUI();
    endingRun = null;
    sceneOverride = null;
  }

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
    // 结局回合:本回合起了新的结局 → 起手编排
    if (next.ending && !prev.ending) beginEnding(prev, next);
    const room = threatRoom(prev, next);
    if (!room) return;
    pendingThreat = { room, loc: next.loc };
    sceneOverride = { loc: next.loc, key: soften(room) };
    showScene(soften(room));
  }

  // 正文流式打到红字：就在这一刻糊脸 + 乱码，等乱码和大图都播完再 resolve，
  // 让后续文字接着打。没有待糊脸目标时只让这段红字「醒来」轻闪。
  async function glitchBeat(span, text) {
    // 结局回合:红字出现处把污染升到第 2 档
    if (endingRun && (endingRun.kind === 'gaze' || endingRun.kind === 'peek') && !reduced() && endingRun.level < 2) {
      endingRun.level = 2;
      if (Fx()) { Fx().corruptUI(2); Fx().quake(2, 1200); }
    }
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
        // 结局回合 SAN 下降:让 SAN 数字快速乱跳几下再落到新值(弱化时平滑递减)
        if (Fx() && prev.san !== null && next.san !== null) Fx().jitterSan(prev.san, next.san);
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
    // 艾米莉开门:门锁从关到开的这一回合播「信任边界」演出(弱化与否都一样)
    if (next.doorOpen && !prev.doorOpen) await doorReveal(next);
    // getlost:把后端给的地图污染铺到已渲染好的地图节点上
    if (endingRun && endingRun.mapCorrupt.length && Fx()) Fx().corruptMap(endingRun.mapCorrupt);
    // 低理智时的界面污染(平时监测:12–25s 一次乱码闪烁)
    if (Fx()) Fx().watchSan(next.san, next.sanMax);
  }

  // 艾米莉开门:背景 1800ms 从「门关着」交叉淡入到「门开了」,暖光晕开 + ui_page,
  // 再弹「信任」卡片。玩家还在二楼走廊时用 sceneOverride 保持这张,直到离开。
  async function doorReveal(next) {
    sceneOverride = { loc: next.loc, key: 'guest_bedroom' };
    showScene('guest_bedroom', 1800);
    const eff = Fx();
    if (eff) eff.doorGlow(1600);
    if (window.Sfx) window.Sfx.play('ui_page');
    await sleep(1800);
    if (window.Acquire && typeof window.Acquire.show === 'function') {
      try {
        await window.Acquire.show([{
          label: '信任', name: '艾米莉打开了门',
          summary: '她愿意相信你了。从现在起,你们可以一起行动。',
          icon: 'assets/pages/profile/icons/icon_heart.png'
        }]);
      } catch (e) { /* 展示失败不挡后续 */ }
    }
  }

  // 游戏中途切换「弱化恐怖」：立刻换成对应版本的场景图
  let lastState = null;
  window.addEventListener('tcoai:reduce-horror', () => {
    if (lastState) window.Horror.updateScene(lastState[0], lastState[1]);
  });

  // 开场加载门用：所有场景插画（含激活态 / 温和版 / 子节点图）
  function allSceneUrls() {
    const keys = new Set(SCENES);
    [ACTIVE_VARIANT, FLASH_ART, SOFT_VARIANT, MICRO_ART].forEach((m) => Object.values(m).forEach((k) => keys.add(k)));
    keys.add('guest_bedroom_closed');
    return Array.from(keys).map(sceneUrl);
  }

  window.Horror = {
    allSceneUrls,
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
        if (Fx()) Fx().watchSan(snap.san, snap.sanMax);
      } catch (e) { /* 忽略 */ }
    },
    hideScene,
    // 等本回合演出播完（结局弹窗用）；正文与 effects 已由 wiring 逐段 await，
    // 这里再留一小段余量给余震 / 淡出。
    settle,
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
