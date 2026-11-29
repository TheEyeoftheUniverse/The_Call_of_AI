/*
 * wiring.js —— 联调一期前端接线（在 pages.js 之后加载）
 *
 * 原则：
 *   1. 全部接口走同源 /trpg/api，credentials: same-origin；
 *   2. 接口不可达 / 未登录 / 返回非 JSON → 整体静默降级，页面退回 app.js + pages.js
 *      现有的样例演示行为（本文件此时什么都不接管）；
 *   3. 只换数据源，不改游戏页布局，不动 mapping / specs / sample-graph；
 *   4. 任何异常都不许把页面弄崩：对外入口一律 try/catch，失败即降级。
 */
(() => {
  'use strict';

  const API_PREFIX = '/trpg/api';
  const MODULE_KEYWORD = '门缝';
  const POLL_INTERVAL = 1000;      // 契约：1 秒轮询
  const POLL_TIMEOUT = 300000;     // 5 分钟，与引擎前端一致
  const BUSY_PLACEHOLDER = '故事正在展开……';

  const S = {
    online: false,      // API 是否可用（不可用 = 纯样例演示）
    modules: [],
    moduleIndex: 0,
    save: null,
    state: null,        // 最近一次 /state 的载荷
    gameState: null,    // state.game_state
    mapData: null,      // state.map_data
    busy: false,        // 等待态
    gameOver: false,    // 本局已结束：锁输入
    streamSkip: false,  // 玩家点了正文区：当前这段普通文字立即显示完
    fastStream: false,  // 本回合用快速档（纯移动且目的地去过）
    lastInput: '',      // 本回合玩家输入的文字（失败时放回输入框）
    prevClues: [],      // 本回合开始时的线索（Horror.snapshot 不含这两项，单独记）
    prevInventory: []   // 本回合开始时的持有物
  };

  // ── DOM 小工具 ────────────────────────────────────────────────
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

  function setText(node, value) {
    if (!node) return;
    const next = value === null || value === undefined ? '' : String(value);
    if (node.textContent !== next) node.textContent = next;
  }

  function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  function sleep(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  const REDUCE_MOTION = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function prefersReducedMotion() {
    return !!(REDUCE_MOTION && REDUCE_MOTION.matches);
  }

  // 图片「下载 + 解码」：进游戏入场门等这一批完成再揭盖
  function decodeImage(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => { (img.decode ? img.decode() : Promise.resolve()).then(resolve, resolve); };
      img.onerror = resolve;
      img.src = url;
    });
  }

  function absUrl(url) {
    try { return new URL(url, location.href).href; } catch (err) { return url; }
  }

  // 游戏页静态 DOM 直接挂在 #screen 下；主页/个人信息/弹窗层另有自己的显隐与预热，排除掉。
  function collectGameImageUrls() {
    const screen = document.getElementById('screen');
    const set = new Set();
    if (!screen) return set;
    const skip = { 'view-home': 1, 'view-profile': 1, 'pv-modal-layer': 1 };
    const roots = Array.from(screen.children).filter((el) => !skip[el.id]);
    const re = /url\(["']?([^"')]+)["']?\)/g;
    roots.forEach((root) => {
      [root].concat(Array.from(root.querySelectorAll('*'))).forEach((el) => {
        const bg = getComputedStyle(el).backgroundImage || '';
        let m;
        while ((m = re.exec(bg))) set.add(absUrl(m[1]));
        if (el.tagName === 'IMG' && el.src) set.add(absUrl(el.src));
        if (el.tagName === 'VIDEO' && el.poster) set.add(absUrl(el.poster));
      });
    });
    return set;
  }

  // 等游戏页背景图 / <img> / 当前地点场景插画 / 地图节点图标 / 正文字体全部就绪，再等两帧；
  // 8 秒兜底：任何一张图坏掉都不把玩家关在遮罩后面。
  async function waitForGameReady(payload, timeoutMs) {
    const urls = collectGameImageUrls();
    const current = payload && payload.map_data && payload.map_data.current_location;
    if (current) urls.add(absUrl('assets/scenes/' + current + '.webp'));
    const font = document.fonts && document.fonts.load
      ? Promise.all([
        document.fonts.load('500 16px "Noto Serif SC"', '调查员'),
        document.fonts.load('900 16px "Noto Serif SC"', '调查员')
      ]).catch(() => {})
      : Promise.resolve();
    const jobs = Array.from(urls).map(decodeImage);
    await Promise.race([Promise.all(jobs.concat([font])), sleep(timeoutMs || 8000)]);
    await nextFrame();
    await nextFrame();
  }

  // ── API 层 ───────────────────────────────────────────────────
  async function api(path, options) {
    const opt = Object.assign({ credentials: 'same-origin', cache: 'no-store' }, options || {});
    if (opt.body !== undefined && typeof opt.body !== 'string') {
      opt.body = JSON.stringify(opt.body);
      opt.headers = Object.assign({ 'Content-Type': 'application/json' }, opt.headers || {});
    }
    let resp;
    try {
      resp = await fetch(API_PREFIX + path, opt);
    } catch (err) {
      return { ok: false, status: 0, network: true, data: null };   // 静默：调用方自行降级
    }
    let text = '';
    try { text = await resp.text(); } catch (err) { text = ''; }
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch (err) { data = null; }
    }
    return { ok: resp.ok, status: resp.status, network: false, data: data };
  }

  // 玩家自带的 OpenAI 兼容接口（设置页写入 localStorage）；三项齐全才随请求发送，key 不进 console
  function customApiPayload() {
    let saved = null;
    try { saved = JSON.parse(window.localStorage.getItem('tcoai-custom-api') || 'null'); } catch (err) { return null; }
    if (!isPlainObject(saved)) return null;
    const entry = {
      base_url: String(saved.base_url || '').trim(),
      api_key: String(saved.api_key || '').trim(),
      model: String(saved.model || '').trim()
    };
    return entry.base_url && entry.api_key && entry.model ? { unified: entry } : null;
  }

  function withCustomApi(body) {
    const custom = customApiPayload();
    return custom ? Object.assign({}, body, { custom_api: custom }) : body;
  }

  // 试玩结束 / 额度用尽时的出路：打开「自定义模型接口」页（可填自己的接口，也可登录魔搭）
  // 次数用完 / 试玩结束时的两个快捷入口：登录魔搭（用自己的魔粒）、自定义模型接口
  function ownQuotaActions() {
    return [
      { label: '登录魔搭', onSelect: () => { try { window.open('/login', '_blank', 'noopener'); } catch (e) { location.href = '/login'; } } },
      { label: '自定义模型', onSelect: () => { if (typeof window.tcoaiOpenCustomApi === 'function') window.tcoaiOpenCustomApi(); } }
    ];
  }

  // BGM 追逐同步：任一 NPC 追逐激活 → 追逐曲，否则探索曲（bgm.js 内部交叉淡化）
  function syncBgm() {
    if (!window.Bgm) return;
    try {
      const npcs = (S.gameState && S.gameState.world_state && S.gameState.world_state.npcs) || {};
      const chasing = Object.keys(npcs).some((k) => npcs[k] && npcs[k].chase_state && npcs[k].chase_state.active);
      window.Bgm.setChase(chasing);
    } catch (err) { /* BGM 同步失败不挡游戏 */ }
  }

  function setGameOver(over) {
    S.gameOver = !!over;
    if (over && window.Bgm) window.Bgm.end();   // 任何结局：BGM 淡出结束
    const input = document.getElementById('action-input');
    const send = document.getElementById('send-button');
    if (input) {
      if (!input.dataset.placeholder) input.dataset.placeholder = input.placeholder || '';
      input.disabled = S.gameOver;
      input.placeholder = S.gameOver ? '本局已结束' : input.dataset.placeholder;
    }
    if (send) send.disabled = S.gameOver;
  }

  function showEnding(display) {
    if (window.Bgm) window.Bgm.end();   // 结局/试玩结束弹窗：BGM 淡出（与 setGameOver 双保险）
    const paragraphs = [String(display.overlay_text || '本局到此结束。')];
    if (display.trial_end) {
      dialog({
        title: String(display.display_name || '试玩结束'),
        paragraphs: paragraphs,
        actions: [{ label: '明天再来', onSelect: () => { setView('home'); loadHomeData(); } }].concat(ownQuotaActions())
      });
    } else {
      dialog({ title: String(display.display_name || '结局'), paragraphs: paragraphs });
    }
  }

  function payloadOf(res) {
    return res && isPlainObject(res.data) ? res.data : {};
  }

  // ── 通用弹窗（复用 pages.js 的设置页框） ──────────────────────
  function dialog(config) {
    const pages = window.__PAGES__;
    if (pages && typeof pages.openDialog === 'function') {
      try { return pages.openDialog(config); } catch (err) { /* 降级 */ }
    }
    // 极端兜底（pages.js 未就绪）：浏览器原生确认
    const actions = (config && config.actions) || [];
    if (actions.length > 1 && window.confirm(((config && config.paragraphs) || []).join('\n'))) {
      if (typeof actions[1].onSelect === 'function') actions[1].onSelect();
    }
    return null;
  }

  function setView(name) {
    const pages = window.__PAGES__;
    if (pages && typeof pages.setView === 'function') pages.setView(name);
  }

  // ── 等待态：FrameAnim + 输入禁用 ─────────────────────────────
  async function watchModelCall() {
    const token = {};
    S.watchToken = token;
    while (S.busy && S.watchToken === token) {
      await sleep(250);
      const r = await api('/progress');
      const pr = r.ok && isPlainObject(r.data) ? r.data.progress : null;
      const steps = pr && Array.isArray(pr.steps) ? pr.steps : [];
      const llm = pr && (pr.current_step_key === 'story' || steps.some((st) => st && st.key === 'story' && st.status === 'running'));
      if (llm && S.busy && S.watchToken === token) {
        S.sawLLM = true;
        try { window.FrameAnim.startWaiting(); } catch (e) { /* 忽略 */ }
        return;
      }
    }
  }

  // quiet=true：纯地图移动（不调用模型），只眨一下眼，不播发光的等待动画
  function setBusy(busy, quiet) {
    S.busy = !!busy;
    const input = document.getElementById('action-input');
    const send = document.getElementById('send-button');
    if (input) {
      if (!input.dataset.placeholder) input.dataset.placeholder = input.placeholder || '';
      input.disabled = !!busy || S.gameOver;
      input.placeholder = S.gameOver ? '本局已结束' : (busy ? BUSY_PLACEHOLDER : input.dataset.placeholder);
    }
    if (send) {
      send.disabled = !!busy || S.gameOver;
      send.setAttribute('aria-busy', busy ? 'true' : 'false');
    }
    const anim = window.FrameAnim;
    if (anim) {
      try {
        if (busy && quiet) {
          // 纯地图移动：只眨眼；若服务端这次其实调用了模型（再次惊动管家、被追逐等），
          // 由 watchModelCall 发现后排上发光（眨眼会先自然播完）
          if (anim.blinkNow) anim.blinkNow();
          watchModelCall();
        }
        else if (busy) { S.sawLLM = false; watchModelCall(); }   // 文字行动：发现模型调用才发光
        else {
          S.watchToken = null;
          anim.stopWaiting();
          if (S.textTurn && !S.sawLLM && anim.blinkNow) anim.blinkNow();   // 这次没调模型（如子节点关键词）：眨一下
        }
      } catch (err) { /* 动画失败不影响功能 */ }
    }
    const screen = document.getElementById('screen');
    if (screen) screen.classList.toggle('wiring-waiting', !!busy);
  }

  // 等待中的输入框占位文字:默认「故事正在展开……」;正在重试 / 等太久时给更具体的提示
  function updateWaitPlaceholder(started) {
    if (!S.busy || S.gameOver) return;
    const input = document.getElementById('action-input');
    if (!input) return;
    const progress = S.progress;
    const steps = progress && Array.isArray(progress.steps) ? progress.steps : [];
    const step = steps.find((st) => st && st.key === progress.current_step_key);
    const label = String((step && step.label) || (progress && progress.current_step_label) || '');
    let text = BUSY_PLACEHOLDER;
    if (label.indexOf('重试') >= 0) text = '第一次没成功，正在重试……';
    else if (Date.now() - started > 45000) text = '模型有点慢，再等等……';
    input.placeholder = text;
  }
  // ── 主页：GET /modules + /save-summary ────────────────────────
  function findHomeButton(labelPrefix) {
    const home = document.getElementById('view-home');
    if (!home) return null;
    return $$('button', home).find((btn) => {
      const label = btn.getAttribute('aria-label') || '';
      return label.indexOf(labelPrefix) === 0;
    }) || null;
  }

  // 门缝匹配：名字含「门缝」，否则 index 0
  function pickModuleIndex(list) {
    const arr = Array.isArray(list) ? list : [];
    if (!arr.length) return 0;
    const hit = arr.findIndex((mod) => String((mod && mod.name) || '').indexOf(MODULE_KEYWORD) >= 0);
    return hit >= 0 ? hit : 0;
  }

  async function loadHomeData() {
    const modRes = await api('/modules');
    if (!modRes.ok || !isPlainObject(modRes.data)) {
      S.online = false;
      return false;
    }
    S.modules = Array.isArray(modRes.data.modules) ? modRes.data.modules : [];
    S.moduleIndex = pickModuleIndex(S.modules);

    const saveRes = await api('/save-summary');
    S.save = (saveRes.ok && isPlainObject(saveRes.data) && saveRes.data.has_save)
      ? (isPlainObject(saveRes.data.save) ? saveRes.data.save : null)
      : null;

    S.online = true;
    applyHomeState();
    return true;
  }

  // 继续按钮：按 save.resumable 点亮 / 灰置（pages.js 默认就是灰置态）
  function applyHomeState() {
    const btn = findHomeButton('继续游戏');
    if (!btn) return;
    const group = btn.parentElement;
    const save = S.save;
    const sameModule = !!(save && Number(save.module_index) === Number(S.moduleIndex));
    const resumable = !!(sameModule && save.resumable !== false && !save.game_over);

    btn.disabled = !resumable;
    btn.setAttribute('aria-disabled', String(!resumable));
    if (resumable) {
      const where = save.current_location_name || save.current_location || '';
      btn.setAttribute('aria-label', '继续游戏');
      btn.title = save.round_count ? ('第 ' + Number(save.round_count || 0) + ' 回合 · ' + where) : '继续上次存档';
      if (group) group.classList.remove('is-disabled');
    } else {
      const reason = save && !sameModule ? '存档属于其他模组'
        : save && save.resumable === false ? (save.unresumable_reason || '存档无法继续')
          : '暂无存档';
      btn.setAttribute('aria-label', '继续游戏（' + reason + '，暂不可用）');
      btn.title = reason;
      if (group) group.classList.add('is-disabled');
    }
  }

  // 开始 → POST /start（不带 character_card）；409 → 通用弹窗问覆盖 → force_new 重发
  // 开局一律带上当前调查员卡（主页角色卡里看到的那张；没有就先随机一张），
  // 保证主页卡与局内个人信息是同一个人
  async function startGame(forceNew, card) {
    const body = { module_index: S.moduleIndex };
    if (forceNew) body.force_new = true;
    if (!card) {
      const pages = window.__PAGES__;
      try { card = pages && typeof pages.ensureCard === 'function' ? await pages.ensureCard() : null; } catch (err) { card = null; }
    }
    if (card) body.character_card = card;
    const res = await api('/start', { method: 'POST', body: withCustomApi(body) });

    if (res.status === 409 && !forceNew) {
      dialog({
        title: '继续游戏',
        paragraphs: ['检测到未完成的存档。开始新游戏会覆盖当前进度，是否继续？'],
        actions: [
          { label: '取消' },
          { label: '确认覆盖', onSelect: () => { startGame(true, card); } }
        ]
      });
      return;
    }
    if (!res.ok) {
      const err = payloadOf(res);
      const msg = err.error || ('开始游戏失败（HTTP ' + res.status + '）');
      if (err.quota_exhausted) {
        dialog({ title: '今日试玩已结束', paragraphs: [String(msg)], actions: [{ label: '知道了' }].concat(ownQuotaActions()) });
      } else {
        dialog({ title: '开始游戏', paragraphs: [String(msg)] });
      }
      return;
    }
    setGameOver(false);
    S.save = null;
    enterGame(payloadOf(res));
  }

  // 继续 → POST /resume → 切游戏页
  async function resumeGame() {
    const res = await api('/resume', { method: 'POST', body: {} });
    if (!res.ok) {
      const msg = payloadOf(res).error || ('恢复存档失败（HTTP ' + res.status + '）');
      dialog({ title: '继续游戏', paragraphs: [String(msg)] });
      return;
    }
    S.save = null;
    enterGame(payloadOf(res));
  }

  // ── 进游戏页 ─────────────────────────────────────────────────
  // 进游戏时先拉起开场同款遮罩（完全不透明落一帧），再切页渲染；
  // 等游戏页素材全部下载解码 + 两帧后，遮罩淡出 500ms 并播入场动效。
  async function enterGame(data) {
    const payload = isPlainObject(data) ? data : {};
    const boot = window.TcoaiBoot;
    const shownAt = Date.now();
    if (boot && typeof boot.show === 'function') boot.show('正在推开门……');
    if (boot) await nextFrame();          // 先让不透明遮罩落一帧，再让游戏页在它下面出现

    if (Array.isArray(payload.chat_messages)) renderMessages(payload.chat_messages);
    setView('game');
    applyState(payload);
    if (window.Horror && Array.isArray(payload.theatrical_effects) && payload.theatrical_effects.length) {
      window.Horror.playEffects(payload.theatrical_effects, (text, kind) =>
        streamLine(kind === 'system-echo' ? 'system-echo' : 'assistant', text, { effects: payload.theatrical_effects }));
    }
    // 契约：进入游戏页以 GET /state 为准（/start、/resume 的返回只作首屏预填）
    refreshState({ messages: true });

    try { await waitForGameReady(payload, 8000); } catch (err) { /* 等图失败也要揭盖 */ }
    // 从主页再进也至少盖 300ms，避免素材全在缓存时只闪一下
    const remain = 300 - (Date.now() - shownAt);
    if (remain > 0) await sleep(remain);

    const screen = document.getElementById('screen');
    if (boot && typeof boot.hide === 'function') {
      if (screen) {
        screen.classList.remove('is-entering');
        void screen.offsetWidth;
        if (!prefersReducedMotion()) screen.classList.add('is-entering');
      }
      boot.hide(500);
      if (screen) setTimeout(() => screen.classList.remove('is-entering'), 1500);   // 播完移除，避免重播
    }
  }

  // GET /state：地图 / 正文 / 个人信息 的唯一真相源
  async function refreshState(options) {
    const opt = options || {};
    const res = await api('/state');
    if (!res.ok || !isPlainObject(res.data)) return null;
    const data = res.data;
    if (data.game_started === false) {
      setView('home');
      loadHomeData();
      return null;
    }
    applyState(data);
    if (opt.messages && Array.isArray(data.chat_messages)) renderMessages(data.chat_messages);
    return data;
  }

  // 只换数据源：map_data → 地图；game_state → 个人信息
  function applyState(data) {
    if (!isPlainObject(data)) return;
    S.state = data;
    if (isPlainObject(data.map_data)) {
      S.mapData = data.map_data;
      try { renderMap(data.map_data); } catch (err) { /* 地图渲染失败不挡正文 */ }
    }
    if (isPlainObject(data.game_state)) {
      S.gameState = data.game_state;
      try { renderProfile(data.game_state); } catch (err) { /* 个人信息失败不挡页面 */ }
    }
    if (window.Horror) window.Horror.updateScene(S.gameState, S.mapData);
    syncBgm();
    if (Array.isArray(data.chat_messages)) S.messages = data.chat_messages;
  }
  // ── 正文区（#story-copy）：消息渲染 ──────────────────────────
  function proseNode() {
    return document.getElementById('story-copy');
  }

  // role: 'user' | 'assistant' | 'system-echo'；返回本段里的演出 span（乱码/渐进文字）
  function appendLine(role, content) {
    const prose = proseNode();
    if (!prose) return [];
    const p = document.createElement('p');
    p.className = role === 'user' ? 'player' : role === 'system-echo' ? 'system-echo' : 'host';
    // 不再加「你：」「主持人：」前缀：主持人已有铭牌，玩家发言靠右对齐区分
    const text = String(content === undefined || content === null ? '' : content);
    let spans = [];
    if (role !== 'user' && window.Horror) spans = window.Horror.renderMarked(p, text);
    else p.textContent = text;
    prose.append(p);
    prose.scrollTop = prose.scrollHeight;
    return spans;
  }

  function renderMessages(messages) {
    const prose = proseNode();
    if (!prose) return;
    prose.replaceChildren();
    (Array.isArray(messages) ? messages : []).forEach((msg) => {
      if (!isPlainObject(msg)) return;
      const content = msg.content;
      if (content === undefined || content === null || content === '') return;
      appendLine(msg.role || 'assistant', content);
    });
  }

  // ── 流式正文（打字机）：逐字显示，红字段等演出播完再继续 ──────
  const STREAM_MARKER = /%%(GLITCH|ECHO):(\d+)%%([\s\S]*?)%%\/\1%%/g;
  const STREAM_CHAR_MS = 28;   // 每个字约 28ms
  const STREAM_EXTRA = { '。': 220, '！': 220, '？': 220, '…': 220, '，': 80, '、': 80, '；': 80, '：': 80, '\n': 300 };

  function streamScroll() {
    const prose = proseNode();
    if (prose) prose.scrollTop = prose.scrollHeight;
  }

  // 把一段文本切成 普通文字 / 红字 / 回响 三类 token
  function streamTokens(str) {
    const text = String(str === undefined || str === null ? '' : str);
    const tokens = [];
    let last = 0, m;
    STREAM_MARKER.lastIndex = 0;
    while ((m = STREAM_MARKER.exec(text))) {
      if (m.index > last) tokens.push({ type: 'text', text: text.slice(last, m.index) });
      tokens.push({ type: m[1] === 'GLITCH' ? 'glitch' : 'echo', text: m[3], id: m[2] });
      last = STREAM_MARKER.lastIndex;
    }
    if (last < text.length) tokens.push({ type: 'text', text: text.slice(last) });
    return tokens;
  }

  // 逐字写入一个文本节点；玩家点了正文区（S.streamSkip）时把当前这段剩余文字一次性补上。
  // speed：速度系数（1 = 常规 28ms/字；0.2 = 快速档 ≈6ms/字，标点与换行同样按系数缩短）
  function typeText(node, text, speed) {
    const chars = Array.from(String(text === undefined || text === null ? '' : text));
    if (!chars.length) return Promise.resolve();
    const factor = typeof speed === 'number' && speed > 0 ? speed : 1;
    const host = node.appendChild(document.createTextNode(''));
    return new Promise((resolve) => {
      let i = 0;
      const step = () => {
        if (i >= chars.length) { streamScroll(); resolve(); return; }
        if (S.streamSkip) {
          host.appendData(chars.slice(i).join(''));
          i = chars.length;
          streamScroll();
          resolve();
          return;
        }
        const ch = chars[i++];
        host.appendData(ch);
        streamScroll();
        window.setTimeout(step, (STREAM_CHAR_MS + (STREAM_EXTRA[ch] || 0)) * factor);
      };
      step();
    });
  }

  // 一段主持人叙述：普通文字逐字；GLITCH 段一次性插入并 await Horror.glitchBeat；
  // ECHO 段一次性插入后照旧渐进、不阻塞后续文字。玩家发言不走这里。
  async function streamLine(role, content, options) {
    const prose = proseNode();
    if (!prose) return;
    const p = document.createElement('p');
    p.className = role === 'user' ? 'player' : role === 'system-echo' ? 'system-echo' : 'host';
    prose.append(p);
    const text = String(content === undefined || content === null ? '' : content);
    prose.scrollTop = prose.scrollHeight;

    const echoes = {};
    const effects = options && Array.isArray(options.effects) ? options.effects : [];
    effects.forEach((eff) => {
      if (eff && eff.type === 'echo_text') echoes[eff.inline_id] = eff.phases;
    });

    for (const token of streamTokens(text)) {
      if (token.type === 'text') {
        S.streamSkip = false;      // 每段普通文字重新接受点击加速
        await typeText(p, token.text, options && options.speed);
      } else if (token.type === 'echo') {
        const span = document.createElement('span');
        span.className = 'fx-echo-text';
        span.textContent = token.text;
        span.dataset.kind = 'ECHO';
        span.dataset.id = token.id;
        p.append(span);
        streamScroll();
        if (window.Horror && window.Horror.echoSpan) window.Horror.echoSpan(span, echoes[token.id]);
      } else {
        // 红字段：整段一次性插入，然后等糊脸 / 乱码演出播完再继续打字
        S.streamSkip = false;
        const span = document.createElement('span');
        span.className = 'fx-glitch-text';
        span.textContent = token.text;
        span.dataset.kind = 'GLITCH';
        span.dataset.id = token.id;
        p.append(span);
        streamScroll();
        if (window.Horror && window.Horror.glitchBeat) await window.Horror.glitchBeat(span, token.text);
        S.streamSkip = false;      // 点击不能跳过红字演出，但后续文字仍照常逐字
      }
    }
    streamScroll();
  }

  // ── 失败与重试：正文灰字 + 输入回填 + 弹窗 ────────────────────
  // 失败文案：server 用后端给玩家看的中文；timeout / network 用固定文案
  function failureDetail(kind, detail) {
    if (kind === 'timeout') return '模型太久没有回应。';
    if (kind === 'network') return '网络连接中断了。';
    const text = String(detail || '').trim();
    // 后端偶尔会把内部异常原文塞进 error：过长 / 带换行的不往玩家面前摆
    if (!text || text.length > 48 || text.indexOf('\n') >= 0) return '模型这一轮没有给出结果。';
    return text;
  }

  // 失败不再静默、不干等：正文留一行灰字，玩家这一轮的话放回输入框，弹窗给「重试 / 稍后再说」
  function showTurnFailed(kind, detail) {
    const prose = proseNode();
    if (prose) {
      const line = document.createElement('p');
      line.className = 'turn-failed';
      line.textContent = '这一轮没有生效，世界停在原处。';
      prose.append(line);
      prose.scrollTop = prose.scrollHeight;
    }
    const input = document.getElementById('action-input');
    if (input && S.lastInput && !S.gameOver) input.value = S.lastInput;

    const actions = [
      { label: '重试', onSelect: () => { retryTurn(); } },
      { label: '稍后再说' }
    ];
    // 玩家在用自定义接口时多给一个入口（接口挂了可以自己检查 / 更换）
    if (customApiPayload()) {
      actions.push({ label: '检查接口', onSelect: () => { if (typeof window.tcoaiOpenCustomApi === 'function') window.tcoaiOpenCustomApi(); } });
    }
    dialog({
      title: '这一轮没能完成',
      paragraphs: [failureDetail(kind, detail), '这一轮不会消耗试玩轮数。'],
      actions: actions
    });
  }

  // 「重试」：/retry 用服务端缓存的这一轮输入重跑，成功后把回填的文字清掉
  async function retryTurn() {
    if (S.busy) return;
    setBusy(true);
    try {
      const res = await api('/retry', { method: 'POST', body: withCustomApi({}) });
      if (!res.ok) {
        if (res.network) showTurnFailed('network');
        else showTurnFailed('server', payloadOf(res).error);
        return;
      }
      const result = await pollResult();
      if (!result) return;
      await handleResult(result);
      const input = document.getElementById('action-input');
      if (input && S.lastInput && input.value === S.lastInput) input.value = '';
      S.lastInput = '';
    } finally {
      setBusy(false);
    }
  }

  // ── 发送行动 → 202 + 轮询 /progress → /action/result ─────────
  async function sendAction(payload) {
    if (S.busy) return;
    const body = isPlainObject(payload) ? payload : {};
    const input = document.getElementById('action-input');

    S.lastMove = null; S.lastMicro = false;
    if (body.input !== undefined) {
      const text = String(body.input || '').trim();
      if (!text) return;
      body.input = text;
      appendLine('user', text);
      if (input) { input.value = ''; input.blur(); }
    } else if (body.move_to) {
      S.lastMove = body.move_to;
      S.lastMicro = !!(S.mapData && S.mapData.locations && S.mapData.locations[body.move_to] && S.mapData.locations[body.move_to].is_micro_scene);
      const room = (S.mapData && S.mapData.locations && S.mapData.locations[body.move_to]) || null;
      const known = room && room.display_name && room.display_name !== '?' && room.visited !== false;
      const going = known ? '（前往' + room.display_name + '）' : '（走向未知的房间）';
      // 点地图时输入框里有字：一并交给主持人写移动与描写；没有字则只移动、不调用模型
      const text = input ? String(input.value || '').trim() : '';
      if (text) {
        body.input = text;
        if (input) input.value = '';
      }
      appendLine('user', going + text);
    } else {
      return;
    }

    S.textTurn = !(body.move_to && !body.input);
    // 纯地图移动、且目的地这次移动之前已经去过 → 本回合用快速档（走熟路不逐字等）
    const dest = body.move_to && S.mapData && S.mapData.locations ? S.mapData.locations[body.move_to] : null;
    S.fastStream = !S.textTurn && !!dest && !!dest.visited;
    S.lastInput = body.input ? String(body.input) : '';
    S.prevClues = cluesOf(S.gameState);
    S.prevInventory = inventoryOf(S.gameState);
    setBusy(true, !S.textTurn);
    S.before = window.Horror ? window.Horror.snapshot(S.gameState, S.mapData) : null;
    try {
      const res = await api('/action', { method: 'POST', body: withCustomApi(body) });
      if (!res.ok) {
        const err = payloadOf(res);
        // 429 / 额度用尽沿用原有做法：正文一行提示，不弹重试（重试也过不去）
        if (res.status === 429 || err.quota_exhausted) {
          appendLine('assistant', err.error || ('行动失败（HTTP ' + res.status + '）'));
          return;
        }
        showTurnFailed(res.network ? 'network' : 'server', err.error);
        return;
      }
      const result = await pollResult();
      if (!result) return;      // pollResult 里已经给出失败弹窗
      await handleResult(result);
    } catch (err) {
      try { console.error('[action]', err); } catch (e) { /* 忽略 */ }
      showTurnFailed('network');
    } finally {
      setBusy(false);
      // 发送后不自动重新聚焦：输入框回到外框之下（玩家点一下即可继续输入）
    }
  }

  // 1 秒轮询：先看 /progress（等待期可见性），/action/result 非 202 即落地
  async function pollResult() {
    const started = Date.now();
    while (Date.now() - started < POLL_TIMEOUT) {
      await sleep(POLL_INTERVAL);
      const progressRes = await api('/progress');
      if (progressRes.ok && isPlainObject(progressRes.data) && isPlainObject(progressRes.data.progress)) {
        const progress = progressRes.data.progress;
        if (progress.status === 'running') S.progress = progress;
      }
      updateWaitPlaceholder(started);
      const res = await api('/action/result');
      if (res.status === 202) continue;
      if (!res.ok) {
        if (res.network) continue;    // 瞬时网络抖动：继续轮询
        showTurnFailed('server', payloadOf(res).error || '服务端没有给出结果。');
        return null;
      }
      if (isPlainObject(res.data) && Object.keys(res.data).length) return res.data;
      return null;
    }
    showTurnFailed('timeout');
    return null;
  }

  // ── 获得提示：对比本回合前后的线索 / 持有物 ──────────────────
  function stringList(value) {
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item) : [];
  }
  function cluesOf(gameState) {
    return stringList(gameState && gameState.world_state && gameState.world_state.clues_found);
  }
  function inventoryOf(gameState) {
    return stringList(gameState && gameState.player && gameState.player.inventory);
  }

  // 本回合新增的线索 / 物品（Horror.snapshot 不含这两项 → 用 sendAction 里记的 prev*）
  function acquiredList(data, before) {
    const gs = isPlainObject(data.game_state) ? data.game_state : {};
    const prevClues = before && Array.isArray(before.clues) ? before.clues : (S.prevClues || []);
    const prevInventory = before && Array.isArray(before.inventory) ? before.inventory : (S.prevInventory || []);
    const catalog = isPlainObject(gs.catalog) ? gs.catalog : {};
    const summaryOf = (name) => (isPlainObject(catalog[name]) && typeof catalog[name].summary === 'string')
      ? catalog[name].summary : '';
    const pages = window.__PAGES__;
    const list = [];
    cluesOf(gs).filter((name) => prevClues.indexOf(name) < 0).forEach((name) => {
      list.push({ kind: 'clue', name, summary: summaryOf(name), icon: 'assets/pages/profile/icons/icon_tab_clue.png' });
    });
    inventoryOf(gs).filter((name) => prevInventory.indexOf(name) < 0).forEach((name) => {
      list.push({
        kind: 'item', name, summary: summaryOf(name),
        icon: pages && typeof pages.itemIconUrl === 'function' ? pages.itemIconUrl(name) : ''
      });
    });
    return list;
  }

  // 照引擎前端 handleActionSuccessResponse 的同款逻辑落地结果
  async function handleResult(data) {
    if (!isPlainObject(data)) return;
    if (data.error) {
      showTurnFailed('server', String(data.error));
    } else {
      const before = S.before;
      const speed = S.fastStream ? 0.2 : 1;   // 熟地快速档：≈6ms/字，标点与换行同样缩短
      // 先让玩家自己掷骰（骰点早已定好，这里只是展示），再放出叙述
      if (window.Dice && Array.isArray(data.dice_rolls) && data.dice_rolls.length) {
        try { await window.Dice.show(data.dice_rolls); } catch (e) { /* 展示失败不挡叙述 */ }
      }
      // 先把新状态落进 S（不渲染），才能算出 after 快照；演出第一拍在流式之前
      if (isPlainObject(data.map_data)) S.mapData = data.map_data;
      if (isPlainObject(data.game_state)) S.gameState = data.game_state;
      const after = window.Horror ? window.Horror.snapshot(S.gameState, S.mapData) : null;
      if (window.Horror && before && after) window.Horror.prepareTurn(before, after);
      // BGM 与演出同拍：追逐态在叙述流出前就已落进 S.gameState，此刻切歌才是
      // 「追逐正式开始」的时点；等流式播完再切会慢一整轮（2026-11-28 主开发者报障）。
      // 结局同理：本轮已定结局就先淡出，setGameOver 处会再收一次（幂等）。
      if (data.game_over) { if (window.Bgm) window.Bgm.end(); } else syncBgm();

      const narrative = data.narrative;
      const effects = Array.isArray(data.theatrical_effects) ? data.theatrical_effects : [];
      // 叙述逐字流出；打到红字时 await glitchBeat，糊脸/乱码播完才继续后续文字
      if (narrative !== undefined && narrative !== null && narrative !== '') {
        await streamLine('assistant', String(narrative), { effects, speed });
      }
      // 叙述播完，再按顺序播 effects（段落同样流式，幽灵打字在最后）
      let effectsDone = Promise.resolve();
      if (window.Horror) {
        effectsDone = window.Horror.playEffects(effects, (text, kind) =>
          streamLine(kind === 'system-echo' ? 'system-echo' : 'assistant', text, { effects, speed }));
      }
      await effectsDone;

      // 叙述与 effects 播完，再弹「获得线索 / 物品」暗幕（有新增才弹）
      const acquired = acquiredList(data, before);
      if (acquired.length && window.Acquire && typeof window.Acquire.show === 'function') {
        try { await window.Acquire.show(acquired); } catch (err) { /* 展示失败不挡后续 */ }
      }

      if (isPlainObject(data.map_data)) {
        S.mapData = data.map_data;
        try { renderMap(data.map_data); } catch (err) { /* 忽略 */ }
      }
      if (isPlainObject(data.game_state)) {
        S.gameState = data.game_state;
        try { renderProfile(data.game_state); } catch (err) { /* 忽略 */ }
      }
      if (window.Horror) {
        if (S.lastMove && before && S.lastMicro) window.Horror.enterMicro(S.lastMove);
        window.Horror.updateScene(S.gameState, S.mapData);
        syncBgm();
        // 收尾拍：理智/生命、地图染红、敲门；红字没出现时在这里补糊脸
        if (before) await window.Horror.finishTurn(before, window.Horror.snapshot(S.gameState, S.mapData));
      }
      if (data.game_over) setGameOver(true);
      if (isPlainObject(data.ending_display) && data.ending_display.display_name) {
        const display = data.ending_display;
        const show = () => {
          const screen = document.getElementById('screen');
          if (screen && screen.dataset.view === 'game' && S.gameOver !== false) showEnding(display);
        };
        Promise.all([effectsDone, window.Horror ? window.Horror.settle() : Promise.resolve()]).then(() => setTimeout(show, 1200));
      }
    }
    // 契约：结果落地后再 GET /state 刷新地图与个人信息（正文不重排）
    await refreshState({ messages: false });
  }
  // ── 地图：#map-inner，按楼层分页、自动缩放铺满可见区 ───────────
  // 只画玩家所在楼层；跨楼层的连接画成楼梯标记（可点）。节点按本层坐标范围等比缩放到
  // 「地图」标签右侧的可见区，不需要拖动。可见区取自 .map::before 的裁剪多边形。
  const NS = 'http://www.w3.org/2000/svg';
  const MAP_AREA = { left: 0.30, right: 0.90, top: 0.25, bottom: 0.93 };   // 占 #map-inner 的比例
  const NODE_FRACTION = 0.30;   // 节点直径 = 地图高度 × 此比例
  const FLOOR_NAMES = { '-1': '地下', 0: '地面', 1: '一楼', 2: '二楼', 3: '三楼' };
  let mapNodes = {};
  let mapWorld = null;
  let mapLayer = null;            // 当前地图内容层（每次渲染替换）
  let mapPrev = null;             // 上一次渲染的 { floor, current }，FLIP 用
  let lastMapSig = '';            // 上次渲染的布局签名：完全相同就跳过重建（避免同回合二次刷新打断动画）
  let mapGhost = null;            // 消失节点 / 旧连线的临时克隆层
  let mapAnimToken = 0;           // 每次渲染自增；旧的 rAF / 定时器看到不一致就停
  let mapTimers = [];

  function floorName(floor) {
    return FLOOR_NAMES[floor] || (floor + '层');
  }

  function ensureMapWorld(host) {
    if (mapWorld) return;
    mapWorld = document.createElement('div');
    mapWorld.className = 'map-world';
    mapWorld.style.backgroundImage = host.style.getPropertyValue('--map-texture');
    host.append(mapWorld);
    new ResizeObserver(() => { if (S.mapData) renderMap(S.mapData); }).observe(host);
  }

  function mappingItem(id) {
    const mapping = window.__MAPPING__;
    const items = (mapping && Array.isArray(mapping.items)) ? mapping.items : [];
    return items.find((item) => item.id === id) || null;
  }

  // 真实 /state 的 map_position 是 {col,row}；样例 sample-graph 是 [col,row]。
  function colRowOf(location) {
    const pos = location && location.map_position;
    if (Array.isArray(pos)) return [Number(pos[0]) || 0, Number(pos[1]) || 0];
    if (isPlainObject(pos)) return [Number(pos.col) || 0, Number(pos.row) || 0];
    return [0, 0];
  }

  function floorOf(location) {
    const floor = Number(location && location.floor);
    return Number.isFinite(floor) ? floor : 0;
  }

  // 结局已触发（或本局已结束）：地图整体锁死，任何地点都不能再点
  function endingReached() {
    const flags = S.gameState && S.gameState.world_state && S.gameState.world_state.flags;
    return !!S.gameOver || !!(flags && flags.ending_phase);
  }

  function reachableSet(mapData) {
    const set = new Set();
    if (endingReached()) return set;
    const current = mapData && mapData.current_location;
    if (Array.isArray(mapData && mapData.reachable)) {
      mapData.reachable.forEach((key) => set.add(key));
    } else {
      (Array.isArray(mapData && mapData.edges) ? mapData.edges : []).forEach((edge) => {
        if (!edge || edge.locked) return;
        if (edge.from === current) set.add(edge.to);
        if (edge.to === current) set.add(edge.from);
      });
    }
    set.delete(current);
    return set;
  }

  // 接线渲染前先藏掉 app.js 的样例节点/连线/光环/名牌
  function hideSampleMap() {
    const host = document.getElementById('map-inner');
    if (!host) return;
    // app.js 的样例底纹层（小块平移底图）整层藏掉，只留接线后的 .map-world
    host.querySelectorAll('.map-world').forEach((layer) => { if (layer !== mapWorld) layer.style.display = 'none'; });
    ['#routes', '#selection-ring', '#room-nameplate'].forEach((sel) => {
      const node = host.querySelector(sel);
      if (node) node.style.display = 'none';
    });
    $$('.component.node', host).forEach((node) => {
      if (!node.hasAttribute('data-wiring-map')) node.style.display = 'none';
    });
  }

  // 把本层地点的 col/row 等比映射进可见区（像素，相对 #map-inner）
  function layoutFloor(keys, locations, width, height, nodeSize) {
    const area = {
      x0: width * MAP_AREA.left + nodeSize / 2, x1: width * MAP_AREA.right - nodeSize / 2,
      y0: height * MAP_AREA.top + nodeSize / 2, y1: height * MAP_AREA.bottom - nodeSize / 2
    };
    const coords = keys.map((key) => colRowOf(locations[key]));
    const minC = Math.min(...coords.map((c) => c[0])), maxC = Math.max(...coords.map((c) => c[0]));
    const minR = Math.min(...coords.map((c) => c[1])), maxR = Math.max(...coords.map((c) => c[1]));
    const spanC = Math.max(maxC - minC, 1e-6), spanR = Math.max(maxR - minR, 1e-6);
    // 节点少时别拉到两端：相邻格最多隔 2.4 个节点直径
    const scale = Math.min((area.x1 - area.x0) / spanC, (area.y1 - area.y0) / spanR, nodeSize * 2.4);
    const offX = area.x0 + ((area.x1 - area.x0) - spanC * scale) / 2;
    const offY = area.y0 + ((area.y1 - area.y0) - spanR * scale) / 2;
    const points = {};
    keys.forEach((key, i) => {
      points[key] = {
        x: keys.length === 1 ? (area.x0 + area.x1) / 2 : offX + (coords[i][0] - minC) * scale,
        y: keys.length === 1 ? (area.y0 + area.y1) / 2 : offY + (coords[i][1] - minR) * scale
      };
    });
    return points;
  }

  function makeNode(key, label, point, size, options) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'component node' + (options.extraClass ? ' ' + options.extraClass : '');
    node.setAttribute('data-wiring-map', 'node');
    node.dataset.key = key;
    Object.assign(node.style, {
      left: point.x + 'px', top: point.y + 'px', width: size + 'px', height: size + 'px',
      transform: 'translate(-50%,-50%)', backgroundImage: 'url("assets/node-circle.webp")'
    });
    if (options.icon) {
      const ic = document.createElement('span');
      ic.className = 'node-icon';
      ic.style.backgroundImage = 'url("assets/mapicons/' + options.icon + '.webp")';
      const tx = document.createElement('span');
      tx.className = 'node-label';
      tx.textContent = label;
      node.append(ic, tx);
    } else {
      node.textContent = label;
    }
    node.setAttribute('aria-label', options.ariaLabel || label);
    node.setAttribute('aria-disabled', String(!options.reachable));
    node.classList.toggle('unreachable', !options.current && !options.reachable);
    node.addEventListener('click', () => {
      if (S.busy || options.current) return;
      if (!reachableSet(S.mapData || {}).has(key)) return;
      sendAction({ move_to: key });
    });
    return node;
  }

  // 地点图标：优先按地点键，其次按模组里写的 mdi 图标名
  const ICON_BY_KEY = { black_pit: 'pit', emily_exit: 'pit', outside: 'flag', ritual_chamber: 'ritual' };
  const ICON_BY_MDI = { 'mdi-bed-empty': 'bed', 'mdi-bookshelf': 'bookshelf', 'mdi-television-classic': 'telephone',
    'mdi-pot-steam': 'pot', 'mdi-door-open': 'door', 'mdi-stairs-down': 'stairs_down', 'mdi-fire': 'ritual',
    'mdi-flag': 'flag', 'mdi-stairs': 'stairs_up' };
  function iconOf(key, room) {
    if (ICON_BY_KEY[key]) return ICON_BY_KEY[key];
    if (/hallway|corridor/.test(key)) return 'corridor';
    return ICON_BY_MDI[room && room.icon] || '';
  }

  // ── 地图移动动效（FLIP / 换层 / 描线）辅助 ────────────────────
  // 取消上一次渲染还在跑的动画（连续快点击时直接跳最新布局）。
  function cancelMapAnim() {
    mapAnimToken += 1;
    mapTimers.forEach((id) => clearTimeout(id));
    mapTimers = [];
    // 换层过渡时旧层可能还挂在 DOM 上等淡出；新一轮渲染直接把它清掉
    if (mapWorld) mapWorld.querySelectorAll('.map-layer').forEach((layer) => { if (layer !== mapLayer) layer.remove(); });
    if (mapGhost && mapGhost.parentNode) mapGhost.remove();
    mapGhost = null;
  }
  function mapTimer(fn, ms) {
    const token = mapAnimToken;
    const id = setTimeout(() => { if (token === mapAnimToken) fn(); }, ms);
    mapTimers.push(id);
    return id;
  }
  // 读旧内容层里每个节点的当前落位（inline left/top，像素）
  function collectOldGeometry() {
    const geo = {};
    if (!mapLayer) return geo;
    mapLayer.querySelectorAll('[data-wiring-map="node"]').forEach((node) => {
      const key = node.dataset.key;
      const x = parseFloat(node.style.left), y = parseFloat(node.style.top);
      if (key && isFinite(x) && isFinite(y)) geo[key] = { x: x, y: y, node: node };
    });
    return geo;
  }
  function ensureGhost() {
    if (!mapGhost) {
      mapGhost = document.createElement('div');
      mapGhost.className = 'map-ghost';
      mapWorld.append(mapGhost);
    }
    return mapGhost;
  }
  // 同 key 节点：从旧落位平移到新落位（用独立 translate 属性，450ms）
  function animateNodeMove(node, dx, dy) {
    node.style.translate = dx + 'px ' + dy + 'px';
    node.classList.add('map-flip');
    void node.offsetWidth;
    requestAnimationFrame(() => { node.style.translate = '0px 0px'; });
    mapTimer(() => { node.classList.remove('map-flip'); node.style.translate = ''; }, 480);
  }
  // 新节点：0.6 倍 + 透明，延迟 150ms 淡入 300ms（Web Animations，避免盖掉 danger/micro 自己的 CSS 动画）
  function animateNodeIn(node) {
    let target = parseFloat(getComputedStyle(node).opacity);
    if (!isFinite(target)) target = 1;
    try {
      node.animate(
        [{ opacity: 0, scale: 0.6 }, { opacity: target, scale: 1 }],
        { duration: 300, delay: 150, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' }
      );
    } catch (err) { /* 不支持 scale 关键帧：直接出现 */ }
  }
  // 新连线描画：把终点从 a 拉到 b（400ms），虚线 4 4 外观不变，只是「画出来」
  function drawRoutes(lines, delay, duration) {
    if (!lines.length) return;
    const token = mapAnimToken;
    lines.forEach(({ el, a }) => { el.setAttribute('x2', a.x); el.setAttribute('y2', a.y); });
    const start = performance.now() + delay;
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    const tick = (now) => {
      if (token !== mapAnimToken) return;
      const t = duration <= 0 ? 1 : Math.max(0, Math.min(1, (now - start) / duration));
      const e = ease(t);
      lines.forEach(({ el, a, b }) => {
        el.setAttribute('x2', a.x + (b.x - a.x) * e);
        el.setAttribute('y2', a.y + (b.y - a.y) * e);
      });
      if (t < 1) requestAnimationFrame(tick);
      else lines.forEach(({ el, b }) => { el.setAttribute('x2', b.x); el.setAttribute('y2', b.y); });
    };
    requestAnimationFrame(tick);
  }
  function makeRing(point, size) {
    const ring = document.createElement('div');
    ring.className = 'map-ring';
    ring.setAttribute('aria-hidden', 'true');
    const d = Math.round(size * 1.9);
    Object.assign(ring.style, {
      left: point.x + 'px', top: point.y + 'px', width: d + 'px', height: d + 'px',
      backgroundImage: 'url("assets/selection-ring.webp")', mixBlendMode: 'screen'
    });
    return ring;
  }

  function renderMap(mapData) {
    const host = document.getElementById('map-inner');
    if (!host || !isPlainObject(mapData) || !isPlainObject(mapData.locations)) return false;
    const locations = mapData.locations;
    const current = mapData.current_location;
    if (!locations[current]) return false;
    const width = host.clientWidth, height = host.clientHeight;
    if (!width || !height) return false;

    hideSampleMap();
    ensureMapWorld(host);

    const floor = floorOf(locations[current]);
    // 子节点（micro_scenes，如「门缝」「以刀自尽」）不参与房间排版，挂在父地点旁边单独画
    const isMicro = (key) => !!(locations[key] && locations[key].is_micro_scene);
    const keys = Object.keys(locations).filter((key) => !isMicro(key) && floorOf(locations[key]) === floor);
    const nodeSize = Math.round(height * NODE_FRACTION);
    const points = layoutFloor(keys, locations, width, height, nodeSize);
    const reach = reachableSet(mapData);
    const edges = Array.isArray(mapData.edges) ? mapData.edges : [];

    // 跨楼层连接 → 楼梯标记：优先放在连接点下方（下楼）/上方（上楼），放不下换另一侧，仍与节点重叠就横向错开
    // 楼梯标记更小，允许用到可见区的真实上下边界（.map::before 裁剪多边形 23%–96%）
    const top = height * 0.22 + nodeSize * 0.4, bottom = height * 0.95 - nodeSize * 0.4;
    const taken = Object.values(points);
    const clear = (pt) => taken.every((q) => Math.hypot(q.x - pt.x, q.y - pt.y) >= nodeSize * 0.9);
    const placeStairs = (origin, down) => {
      const dy = nodeSize * 0.75;
      const tries = [];
      [down ? dy : -dy, down ? -dy : dy].forEach((offY) => {
        [0.55, 1.1, -0.55, -1.1].forEach((k) => tries.push({ x: origin.x + nodeSize * k, y: origin.y + offY }));
      });
      [1.1, -1.1].forEach((k) => tries.push({ x: origin.x + nodeSize * k, y: origin.y }));
      const fit = tries.find((pt) => pt.y >= top && pt.y <= bottom && clear(pt));
      const pick = fit || tries[0];
      taken.push(pick);
      return pick;
    };
    const stairs = [];
    edges.forEach((edge) => {
      if (!edge) return;
      [[edge.from, edge.to], [edge.to, edge.from]].forEach(([here, there]) => {
        if (points[here] && locations[there] && floorOf(locations[there]) !== floor) {
          const down = floorOf(locations[there]) < floor;
          stairs.push({ key: there, from: here, locked: edge.locked, down: down, point: placeStairs(points[here], down) });
        }
      });
    });

    // ── 布局签名：数据没变就不重建（同一回合 applyState 之后 refreshState 会再渲染一次，
    //    不能让这次空渲染把刚起跑的移动动画掐断）。签名含位置/当前地点/危险与 NPC 标注/可达性/楼梯。
    const microKeys = Object.keys(locations).filter(isMicro);
    const sig = [
      floor, current, Math.round(width), Math.round(height),
      keys.map((key) => {
        const p = points[key]; const room = locations[key] || {};
        const dg = (mapData.danger_locations || []).indexOf(key) >= 0 ? 1 : 0;
        const np = (mapData.npc_locations || []).indexOf(key) >= 0 ? 1 : 0;
        return [key, Math.round(p.x), Math.round(p.y), room.visited ? 1 : 0, dg, np, reach.has(key) ? 1 : 0].join(',');
      }).join(';'),
      stairs.map((st) => [st.key, st.from, Math.round(st.point.x), Math.round(st.point.y), st.locked ? 1 : 0, st.down ? 1 : 0].join(',')).join(';'),
      edges.map((e) => [e && e.from, e && e.to, e && e.locked ? 1 : 0].join(',')).join(';'),
      microKeys.map((key) => {
        const room = locations[key] || {};
        return [key, room.parent_location || '', room.visited ? 1 : 0, reach.has(key) ? 1 : 0].join(',');
      }).join(';'),
      [...reach].sort().join(',')
    ].join('|');
    if (mapLayer && sig === lastMapSig) {
      const plateSkip = document.getElementById('map-nameplate');
      if (plateSkip) plateSkip.textContent = '地图·' + floorName(floor);
      return true;
    }
    lastMapSig = sig;

    // ── 动效准备：先记旧布局，再决定这次是「移动 / 新增 / 换层 / 首帧」 ──
    cancelMapAnim();
    const oldGeo = collectOldGeometry();
    const oldLayer = mapLayer;
    const oldFloor = mapPrev ? mapPrev.floor : null;
    const oldCurrent = mapPrev ? mapPrev.current : null;
    const firstRender = !mapPrev;
    const floorChanged = !firstRender && oldFloor !== floor;
    const reduced = prefersReducedMotion();

    // 内容层：每次渲染都新建一层，节点/连线/光环都在里面；旧层按需淡出或直接移除
    const layer = document.createElement('div');
    layer.className = 'map-layer';
    const newNodeByKey = {};
    mapNodes = {};

    // 1) 路线（本层 + 通往楼梯标记）
    const routes = document.createElementNS(NS, 'svg');
    routes.setAttribute('data-wiring-map', 'routes');
    routes.classList.add('component', 'routes');
    routes.setAttribute('viewBox', `0 0 ${width} ${height}`);
    Object.assign(routes.style, { left: 0, top: 0, width: width + 'px', height: height + 'px' });
    const newLines = [];
    const line = (a, b, locked) => {
      const el = document.createElementNS(NS, 'line');
      Object.entries({
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: '#d3b471', 'stroke-width': 1.5, 'stroke-dasharray': '4 4', 'stroke-linecap': 'round'
      }).forEach(([k, v]) => el.setAttribute(k, v));
      if (locked) el.classList.add('locked');
      routes.append(el);
      newLines.push({ el: el, a: a, b: b });
    };
    edges.forEach((edge) => {
      if (edge && points[edge.from] && points[edge.to]) line(points[edge.from], points[edge.to], edge.locked);
    });
    stairs.forEach((st) => line(points[st.from], st.point, st.locked));
    layer.append(routes);

    // 2) 节点
    keys.forEach((key) => {
      const room = locations[key] || {};
      const isCurrent = key === current;
      const known = isCurrent || !!room.visited;
      const name = String(room.display_name || key);
      // 危险（已知危险实体所在）填红、有 NPC 填绿：沿用旧前端的地图标注机制
      const danger = (mapData.danger_locations || []).indexOf(key) >= 0;
      const npc = (mapData.npc_locations || []).indexOf(key) >= 0;
      const node = makeNode(key, known ? name : '?', points[key], nodeSize, {
        current: isCurrent, reachable: reach.has(key), ariaLabel: (known ? name : '未探索地点') + (danger ? '（危险）' : npc ? '（有人）' : ''),
        icon: known ? iconOf(key, room) : '',
        extraClass: [isCurrent ? 'is-current' : (known ? '' : 'is-unknown'), name.length >= 4 && known ? 'is-long' : '',
          danger ? 'is-danger' : '', !danger && npc ? 'is-npc' : ''].join(' ').trim()
      });
      node.setAttribute('aria-current', isCurrent ? 'location' : 'false');
      mapNodes[key] = node;
      newNodeByKey[key] = node;
      layer.append(node);
    });
    stairs.forEach((st) => {
      const room = locations[st.key] || {};
      const name = room.visited ? String(room.display_name || st.key) : '?';
      const node = makeNode(st.key, (st.down ? '↓' : '↑') + name, st.point, Math.round(nodeSize * 0.8), {
        reachable: reach.has(st.key), ariaLabel: (st.down ? '下楼：' : '上楼：') + name, extraClass: 'is-stairs'
      });
      newNodeByKey[st.key] = node;
      layer.append(node);
    });

    // 3) 子节点：挂在父地点右上方的小菱形节点，用细线连回父节点；点击进入（不调用模型，由引擎硬规则处理，
    //    多数是通往结局的危险选择，首次进入会先给警告）
    Object.keys(locations).filter(isMicro).forEach((key) => {
      const room = locations[key];
      const parent = points[room.parent_location];
      if (!parent) return;
      const size = Math.round(nodeSize * 0.74);
      const tries = [[0.78, -0.62], [-0.78, -0.62], [0.95, 0.1], [-0.95, 0.1], [0.78, 0.62], [-0.78, 0.62]];
      const pick = tries.map(([kx, ky]) => ({ x: parent.x + nodeSize * kx, y: parent.y + nodeSize * ky }))
        .find((pt) => pt.y >= top - nodeSize * 0.2 && pt.y <= bottom && clear(pt)) || { x: parent.x + nodeSize * 0.78, y: parent.y - nodeSize * 0.62 };
      taken.push(pick);
      line(parent, pick, false);
      const name = String(room.display_name || key);
      const node = makeNode(key, name, pick, size, {
        reachable: reach.has(key), ariaLabel: '子节点：' + name, extraClass: 'is-micro', icon: 'eye'
      });
      newNodeByKey[key] = node;
      layer.append(node);
    });

    // 4) 当前地点光环：放在节点下面（z-index 2），跟随当前节点
    const ring = makeRing(points[current], nodeSize);
    layer.append(ring);

    // 提交：接上新层
    mapWorld.append(layer);
    mapLayer = layer;

    // ── 计算这次要不要动，以及怎么动 ──
    const newKeys = keys.filter((key) => !oldGeo[key]);
    const goneKeys = Object.keys(oldGeo).filter((key) => !newNodeByKey[key]);
    const moved = keys.some((key) => oldGeo[key] &&
      (Math.abs(oldGeo[key].x - points[key].x) > 0.5 || Math.abs(oldGeo[key].y - points[key].y) > 0.5));
    const currentChanged = !firstRender && oldCurrent !== current;
    const shouldAnimate = !reduced && !firstRender && !floorChanged &&
      (moved || newKeys.length > 0 || goneKeys.length > 0 || currentChanged);

    if (floorChanged && oldLayer) {
      if (reduced) {
        oldLayer.remove();
      } else {
        // 换楼层：整层淡出 + 微横移，新层淡入；不逐个飞
        oldLayer.classList.add('map-floor-out');
        layer.classList.add('map-floor-in');
        mapTimer(() => { if (oldLayer.parentNode) oldLayer.remove(); }, 240);
        mapTimer(() => layer.classList.remove('map-floor-in'), 380);
      }
    } else {
      if (oldLayer) {
        if (shouldAnimate) {
          // 旧虚线先淡出（克隆一份到临时的 ghost 层，旧层本体随即移除）
          const oldRoutes = oldLayer.querySelector('svg.routes');
          if (oldRoutes) {
            const clone = oldRoutes.cloneNode(true);
            clone.classList.add('map-routes-out');
            ensureGhost().append(clone);
          }
          // 消失的节点：克隆到 ghost 层原位淡出缩小，随后移除
          goneKeys.forEach((key) => {
            const old = oldGeo[key];
            if (!old || !old.node) return;
            const clone = old.node.cloneNode(true);
            clone.disabled = true;
            clone.classList.add('map-node-gone');
            ensureGhost().append(clone);
          });
          if (mapGhost) mapTimer(() => { if (mapGhost) { mapGhost.remove(); mapGhost = null; } }, 420);
        }
        oldLayer.remove();
      }

      if (shouldAnimate) {
        // 同 key 节点平移；新节点淡入缩小
        Object.keys(newNodeByKey).forEach((key) => {
          const node = newNodeByKey[key];
          const old = oldGeo[key];
          if (!old) { animateNodeIn(node); return; }
          const dx = old.x - points[key].x;
          const dy = old.y - points[key].y;
          if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
          animateNodeMove(node, dx, dy);
        });
        // 新连线描画（节点移动中开始，400ms）
        drawRoutes(newLines, 120, 400);
      }
    }

    // 光环跟随：从旧当前节点位置平滑移到新当前节点
    if (shouldAnimate) {
      const fromKey = (oldCurrent && oldGeo[oldCurrent]) ? oldCurrent : current;
      const from = oldGeo[fromKey];
      if (from) {
        ring.style.left = from.x + 'px';
        ring.style.top = from.y + 'px';
        ring.classList.add('is-following');
        void ring.offsetWidth;
        requestAnimationFrame(() => {
          ring.style.left = points[current].x + 'px';
          ring.style.top = points[current].y + 'px';
        });
        mapTimer(() => ring.classList.remove('is-following'), 520);
      }
    }

    // 5) 楼层名：并进左侧「地图」铭牌（右上角会被外框藤蔓挡住）
    const plate = document.getElementById('map-nameplate');
    if (plate) plate.textContent = '地图·' + floorName(floor);

    mapPrev = { floor: floor, current: current };
    return true;
  }
  // ── 个人信息页：game_state → 现有文本槽 ──────────────────────
  // 字段映射（照真实 state-sample.json）：
  //   姓名     game_state.player.name
  //   职业     game_state.player.profession_name || player.profession
  //   阵营     player.faction（缺失回退演示值）
  //   状态     player.status || 由 hp/san 推「正常 / 受伤 / 重伤 / 失常」
  //   理智      player.san / san_max
  //   生命      player.hp / hp_max
  //   行动      (player.ap || player.action_points) / ap_max
  //   幸运      player.luck
  //   主要技能   player.skills（数值降序取前三）
  //   持有物     player.inventory[]
  //   线索      game_state.world_state.clues_found[]
  const PROFILE_SLOT_ORDER = ['modalTitle', 'characterName', 'jobTagText', 'jobValueText',
    'factionTagText', 'factionValueText', 'statusTagText', 'statusValueText', 'introBio'];

  function profileSlot(id) {
    const index = PROFILE_SLOT_ORDER.indexOf(id);
    if (index < 0) return null;
    const nodes = $$('#view-profile > .pv-text');
    return nodes[index] || null;
  }

  function num(value) {
    return typeof value === 'number' && isFinite(value) ? value : null;
  }

  function ratio(cur, max) {
    if (cur === null && max === null) return null;
    if (cur === null) return String(max);
    if (max === null) return String(cur);
    return cur + '/' + max;
  }

  function deriveStatus(player) {
    if (!isPlainObject(player)) return null;
    if (typeof player.status === 'string' && player.status.trim()) return player.status.trim();
    const hp = num(player.hp);
    const hpMax = num(player.hp_max);
    const san = num(player.san);
    if (hp !== null && hpMax !== null && hpMax > 0) {
      if (hp <= 0) return '倒下';
      if (hp < hpMax * 0.34) return '重伤';
      if (hp < hpMax) return '受伤';
    }
    if (san !== null && san <= 0) return '失常';
    return '正常';
  }

  function skillList(skills) {
    if (!isPlainObject(skills)) return [];
    return Object.entries(skills)
      .filter(([, value]) => typeof value === 'number' && isFinite(value))
      .sort((a, b) => b[1] - a[1]);
  }

  function renderProfile(gameState) {
    const state = isPlainObject(gameState) ? gameState : null;
    if (!state) return;
    const player = isPlainObject(state.player) ? state.player : {};

    // pages.js 未导出 renderProfileContent：让当前标签按钮重渲染一次占位，
    // 随后同一帧内填真实值（无可见闪烁）。
    const tabBtn = $$('#view-profile [data-tab]').find((n) => n.getAttribute('aria-current') === 'true');
    if (tabBtn) {
      try { tabBtn.click(); } catch (err) { /* 忽略 */ }
    }

    setText(profileSlot('characterName'), player.name || null);
    setText(profileSlot('jobValueText'), player.profession_name || player.profession || null);
    setText(profileSlot('factionValueText'), player.faction || player.occupation || null);
    setText(profileSlot('statusValueText'), deriveStatus(player));
    setText(profileSlot('introBio'),
      typeof player.bio === 'string' && player.bio.trim() ? player.bio.trim() : null);

    renderCoreCells(state);
    renderClueRows(state);
    renderLargeTab(state);
  }

  // 总览：前四格核心属性 + 后三格技能；缺数据保留现有「--」占位
  function renderCoreCells(state) {
    const player = isPlainObject(state.player) ? state.player : {};
    const cells = $$('#view-profile .pv-cell');
    if (!cells.length) return;

    const ap = num(player.ap) !== null ? num(player.ap) : num(player.action_points);
    const core = [
      ratio(num(player.san), num(player.san_max)),
      ratio(num(player.hp), num(player.hp_max)),
      ratio(ap, num(player.ap_max)),
      num(player.luck) !== null ? String(player.luck) : null
    ];
    const skills = skillList(player.skills).slice(0, 3);

    cells.forEach((cell, index) => {
      const valueEl = cell.querySelector('.pv-cell-value');
      if (!valueEl) return;
      let value = null;
      let name = null;
      if (index < 4) {
        value = core[index];
      } else if (skills[index - 4]) {
        value = String(skills[index - 4][1]);
        name = skills[index - 4][0];
      }
      if (value === null || value === undefined) return;   // 保留占位
      setText(valueEl, value);
      const tag = (cell.getAttribute('aria-label') || '').split('：')[0] || '';
      cell.setAttribute('aria-label', (name || tag) + '：' + value);
    });

    // 持有物四格是示例物品图：按真实持有物改 aria / title
    const inventory = Array.isArray(player.inventory)
      ? player.inventory.filter((item) => typeof item === 'string' && item)
      : [];
    $$('#view-profile .pv-layer[role="img"]').forEach((node, index) => {
      if (!inventory[index]) return;
      node.setAttribute('aria-label', inventory[index]);
      node.title = inventory[index];
    });
  }

  // 线索三行：把 pages.js 的「线索占位 N」换成真实线索
  function renderClueRows(state) {
    const world = isPlainObject(state.world_state) ? state.world_state : {};
    const clues = Array.isArray(world.clues_found)
      ? world.clues_found.filter((item) => typeof item === 'string' && item)
      : [];
    if (!clues.length) return;
    const rows = $$('#view-profile .pv-group > .pv-text')
      .filter((node) => /^线索占位/.test(node.textContent || ''));
    rows.forEach((node, index) => {
      if (clues[index]) setText(node, clues[index]);
    });
  }

  function activeTab() {
    const btn = $$('#view-profile [data-tab]').find((node) => node.getAttribute('aria-current') === 'true');
    return btn ? btn.dataset.tab : 'overview';
  }

  // 技能 / 持有物 / 线索 / 信息 大面板：安全区内按真实数据重排
  function renderLargeTab(state) {
    const inner = $('#view-profile .pv-large-inner');
    if (!inner) return;
    const tab = activeTab();
    const player = isPlainObject(state.player) ? state.player : {};
    const world = isPlainObject(state.world_state) ? state.world_state : {};
    const lines = [];

    if (tab === 'skills') {
      skillList(player.skills).forEach(([name, value]) => lines.push(name + ' ' + value));
    } else if (tab === 'inventory') {
      (Array.isArray(player.inventory) ? player.inventory : []).forEach((item) => lines.push(String(item)));
    } else if (tab === 'clues') {
      (Array.isArray(world.clues_found) ? world.clues_found : []).forEach((clue) => lines.push(String(clue)));
    } else if (tab === 'info') {
      const here = (state.map_data && state.map_data.current_location) || state.current_location;
      [
        ['姓名', player.name],
        ['职业', player.profession_name || player.profession],
        ['阵营', player.faction],
        ['状态', deriveStatus(player)],
        ['地点', here]
      ].forEach(([label, value]) => {
        if (value !== undefined && value !== null && String(value).trim()) lines.push(label + '：' + value);
      });
    } else {
      return;   // 总览由 renderCoreCells 负责
    }

    if (!lines.length) return;    // 无数据 → 保留现有占位，不崩页
    inner.replaceChildren();
    lines.forEach((line) => {
      const p = document.createElement('p');
      p.textContent = line;
      inner.append(p);
    });
  }
  // ── 设置页：重新开始 → 确认 → POST /reset → 回主页 ───────────
  function wireRestart() {
    const host = document.getElementById('view-settings');
    if (!host) return;
    const btn = $$('button', host).find((node) => (node.getAttribute('aria-label') || '') === '重新开始');
    if (!btn) return;
    // pages.js 已挂了一个只关弹窗的壳：在捕获阶段先拦下，做真实重置
    btn.addEventListener('click', (event) => {
      event.stopImmediatePropagation();
      event.preventDefault();
      dialog({
        title: '重新开始',
        paragraphs: ['确认要重新开始本局吗？当前进度将丢失。'],
        actions: [
          { label: '取消' },
          { label: '确认', onSelect: () => { doReset(); } }
        ]
      });
    }, true);
  }

  async function doReset() {
    const pages = window.__PAGES__;
    if (pages && typeof pages.closeSettings === 'function') {
      try { pages.closeSettings(); } catch (err) { /* 忽略 */ }
    }
    const res = await api('/reset', { method: 'POST', body: {} });
    if (!res.ok) {
      dialog({
        title: '重新开始',
        paragraphs: ['重置失败' + (res.network ? '（服务不可达）' : '（HTTP ' + res.status + '）')]
      });
    }
    S.state = null;
    S.gameState = null;
    S.mapData = null;
    S.save = null;
    renderMessages([]);
    if (window.Horror) window.Horror.hideScene();
    setView('home');
    await loadHomeData();      // 回主页并刷新主页数据
  }

  // ── 接管游戏页交互（联网时才拦，离线保持原有样例行为） ───────
  function bindGame() {
    const input = document.getElementById('action-input');
    const send = document.getElementById('send-button');
    if (send) {
      send.addEventListener('click', (event) => {
        if (!S.online) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        if (S.busy) return;
        sendAction({ input: input ? input.value : '' });
      }, true);
    }
    if (input) {
      input.addEventListener('keydown', (event) => {
        if (!S.online) return;
        if (event.key !== 'Enter' || event.isComposing) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        if (S.busy) return;
        sendAction({ input: input.value });
      }, true);
    }
    // 点正文区：当前这段普通文字立即显示完（红字演出不跳过，由 streamLine 自行处理）
    const prose = proseNode();
    if (prose && !prose.dataset.streamWired) {
      prose.dataset.streamWired = '1';
      prose.addEventListener('click', () => { S.streamSkip = true; });
    }
    setBusy(false);
  }

  // ── 视图切换钩子：进游戏页 / 个人信息页先拉 /state ────────────
  function wrapSetView() {
    const pages = window.__PAGES__;
    if (!pages || typeof pages.setView !== 'function' || pages.setView.__wired) return;
    const original = pages.setView;
    const wrapped = function wrappedSetView(name) {
      original.apply(this, arguments);
      try {
        if (!S.online) return;
        if (name === 'game') {
          refreshState({ messages: true });
        } else if (name === 'profile') {
          if (S.gameState) renderProfile(S.gameState);
          else refreshState({ messages: false });
        }
      } catch (err) { /* 钩子绝不挡视图切换 */ }
    };
    wrapped.__wired = true;
    pages.setView = wrapped;
  }

  // ── 主页按钮：开始 / 继续 ────────────────────────────────────
  function bindHome() {
    const startBtn = findHomeButton('开始游戏');
    if (startBtn) {
      startBtn.addEventListener('click', (event) => {
        if (!S.online) return;              // 离线 → pages.js 原行为
        event.stopImmediatePropagation();
        event.preventDefault();
        if (S.busy) return;
        startGame(false);
      }, true);
    }
    const continueBtn = findHomeButton('继续游戏');
    if (continueBtn) {
      continueBtn.addEventListener('click', (event) => {
        if (!S.online) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        if (continueBtn.disabled) return;
        resumeGame();
      }, true);
    }
  }

  // ── 启动：先探活；探不通就整体不接管（页面保持样例演示） ──────
  async function boot() {
    try {
      wireRestart();
      wrapSetView();
      bindGame();
      let ready = false;
      try { ready = await loadHomeData(); } catch (err) { ready = false; }
      if (!ready) { S.online = false; return; }
      bindHome();
      applyHomeState();
    } catch (err) {
      S.online = false;    // 静默降级，绝不挡页
    }
  }

  // 自检 / 手工排障用（不参与渲染逻辑）
  window.__WIRING__ = {
    get state() { return S; },
    loadHomeData,
    refreshState,
    renderMap,
    renderProfile,
    sendAction,
    handleResult,
    startGame,
    resumeGame,
    doReset
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { boot(); });
  } else {
    boot();
  }
})();
