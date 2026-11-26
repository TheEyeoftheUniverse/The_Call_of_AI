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

  const S = {
    online: false,      // API 是否可用（不可用 = 纯样例演示）
    modules: [],
    moduleIndex: 0,
    save: null,
    state: null,        // 最近一次 /state 的载荷
    gameState: null,    // state.game_state
    mapData: null,      // state.map_data
    busy: false         // 等待态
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
  function setBusy(busy) {
    S.busy = !!busy;
    const input = document.getElementById('action-input');
    const send = document.getElementById('send-button');
    if (input) input.disabled = !!busy;
    if (send) {
      send.disabled = !!busy;
      send.setAttribute('aria-busy', busy ? 'true' : 'false');
    }
    const anim = window.FrameAnim;
    if (anim) {
      try {
        if (busy) anim.startWaiting();
        else anim.stopWaiting();
      } catch (err) { /* 动画失败不影响功能 */ }
    }
    const screen = document.getElementById('screen');
    if (screen) screen.classList.toggle('wiring-waiting', !!busy);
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
  async function startGame(forceNew) {
    const body = { module_index: S.moduleIndex };
    if (forceNew) body.force_new = true;
    const res = await api('/start', { method: 'POST', body: body });

    if (res.status === 409 && !forceNew) {
      dialog({
        title: '继续游戏',
        paragraphs: ['检测到未完成的存档。开始新游戏会覆盖当前进度，是否继续？'],
        actions: [
          { label: '取消' },
          { label: '确认覆盖', onSelect: () => { startGame(true); } }
        ]
      });
      return;
    }
    if (!res.ok) {
      const msg = payloadOf(res).error || ('开始游戏失败（HTTP ' + res.status + '）');
      dialog({ title: '开始游戏', paragraphs: [String(msg)] });
      return;
    }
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
  function enterGame(data) {
    const payload = isPlainObject(data) ? data : {};
    if (Array.isArray(payload.chat_messages)) renderMessages(payload.chat_messages);
    setView('game');
    applyState(payload);
    // 契约：进入游戏页以 GET /state 为准（/start、/resume 的返回只作首屏预填）
    refreshState({ messages: true });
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
    if (Array.isArray(data.chat_messages)) S.messages = data.chat_messages;
  }
  // ── 正文区（#story-copy）：消息渲染 ──────────────────────────
  function proseNode() {
    return document.getElementById('story-copy');
  }

  function speakerOf(role) {
    return role === 'user' ? '你' : '主持人';
  }

  function appendLine(role, content) {
    const prose = proseNode();
    if (!prose) return;
    const p = document.createElement('p');
    p.className = role === 'user' ? 'player' : 'host';
    p.textContent = speakerOf(role) + '：' + String(content === undefined || content === null ? '' : content);
    prose.append(p);
    prose.scrollTop = prose.scrollHeight;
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

  // ── 发送行动 → 202 + 轮询 /progress → /action/result ─────────
  async function sendAction(payload) {
    if (S.busy) return;
    const body = isPlainObject(payload) ? payload : {};
    const input = document.getElementById('action-input');

    if (body.input !== undefined) {
      const text = String(body.input || '').trim();
      if (!text) return;
      body.input = text;
      appendLine('user', text);
      if (input) input.value = '';
    } else if (body.move_to) {
      const room = (S.mapData && S.mapData.locations && S.mapData.locations[body.move_to]) || null;
      appendLine('user', '（前往' + ((room && room.display_name) || body.move_to) + '）');
    } else {
      return;
    }

    setBusy(true);
    try {
      const res = await api('/action', { method: 'POST', body: body });
      if (!res.ok) {
        const err = payloadOf(res);
        appendLine('assistant', err.error || ('行动失败（HTTP ' + res.status + '）'));
        return;
      }
      const result = await pollResult();
      if (!result) return;
      await handleResult(result);
    } catch (err) {
      appendLine('assistant', '网络错误，请稍后重试。');
    } finally {
      setBusy(false);
      if (input && !input.disabled) input.focus();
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
      const res = await api('/action/result');
      if (res.status === 202) continue;
      if (!res.ok) {
        if (res.network) continue;    // 瞬时网络抖动：继续轮询
        return null;
      }
      if (isPlainObject(res.data) && Object.keys(res.data).length) return res.data;
      return null;
    }
    appendLine('assistant', '等待超时，请稍后重试。');
    return null;
  }

  // 照引擎前端 handleActionSuccessResponse 的同款逻辑落地结果
  async function handleResult(data) {
    if (!isPlainObject(data)) return;
    if (data.error) {
      appendLine('assistant', '处理出错: ' + String(data.error));
    } else {
      const narrative = data.narrative;
      if (narrative !== undefined && narrative !== null && narrative !== '') {
        appendLine('assistant', String(narrative));
      }
      if (isPlainObject(data.map_data)) {
        S.mapData = data.map_data;
        try { renderMap(data.map_data); } catch (err) { /* 忽略 */ }
      }
      if (isPlainObject(data.game_state)) {
        S.gameState = data.game_state;
        try { renderProfile(data.game_state); } catch (err) { /* 忽略 */ }
      }
    }
    // 契约：结果落地后再 GET /state 刷新地图与个人信息（正文不重排）
    await refreshState({ messages: false });
  }
  // ── 地图：#map-inner 只换数据源（样例图仅离线保留） ───────────
  const NS = 'http://www.w3.org/2000/svg';
  let mapNodes = {};
  const MAP_U = 170, MAP_W = 1520.64, MAP_H = 476.16, DESIGN_W = 1584;
  let mapWorld = null, mapOffset = { x: 0, y: 0 }, mapPointer = null, suppressMapClick = false;
  let mapCenterPoint = null;

  function designPx(value) { return (value / DESIGN_W * 100) + 'cqw'; }

  function ensureMapWorld(host) {
    if (mapWorld) return;
    mapWorld = document.createElement('div');
    mapWorld.className = 'map-world';
    mapWorld.style.backgroundImage = host.style.getPropertyValue('--map-texture');
    host.append(mapWorld);
    new ResizeObserver(() => {
      const view = host.getBoundingClientRect();
      if (view.width > 0 && view.height > 0 && mapCenterPoint) {
        centerMap(host, mapWorld, mapCenterPoint, mapOffset.width, mapOffset.height);
      }
    }).observe(host);
    host.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      mapPointer = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: mapOffset.x, startY: mapOffset.y };
      suppressMapClick = false;
      if (event.target.setPointerCapture) event.target.setPointerCapture(event.pointerId);
    });
    host.addEventListener('pointermove', (event) => {
      if (!mapPointer || mapPointer.id !== event.pointerId) return;
      const dx = event.clientX - mapPointer.x, dy = event.clientY - mapPointer.y;
      if (Math.hypot(dx, dy) > 6) suppressMapClick = true;
      if (suppressMapClick) setMapOffset(host, mapWorld, mapOffset.width, mapOffset.height, mapPointer.startX + dx, mapPointer.startY + dy);
    });
    const end = (event) => {
      if (!mapPointer || mapPointer.id !== event.pointerId) return;
      mapPointer = null;
      window.setTimeout(() => { suppressMapClick = false; }, 0);
    };
    host.addEventListener('pointerup', end);
    host.addEventListener('pointercancel', end);
    host.addEventListener('click', (event) => {
      if (!suppressMapClick) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  function setMapOffset(host, world, worldWidth, worldHeight, x, y) {
    const view = host.getBoundingClientRect(), scale = document.getElementById('screen').getBoundingClientRect().width / DESIGN_W;
    const width = worldWidth * scale, height = worldHeight * scale;
    mapOffset.width = worldWidth; mapOffset.height = worldHeight;
    mapOffset.x = width <= view.width ? (view.width - width) / 2 : Math.max(view.width - width, Math.min(0, x));
    mapOffset.y = height <= view.height ? (view.height - height) / 2 : Math.max(view.height - height, Math.min(0, y));
    world.style.transform = `translate(${mapOffset.x}px,${mapOffset.y}px)`;
  }

  function centerMap(host, world, point, worldWidth, worldHeight) {
    if (!point) return;
    const view = host.getBoundingClientRect(), scale = document.getElementById('screen').getBoundingClientRect().width / DESIGN_W;
    setMapOffset(host, world, worldWidth, worldHeight, view.width / 2 - point.x * scale, view.height / 2 - point.y * scale);
  }

  function mappingItem(id) {
    const mapping = window.__MAPPING__;
    const items = (mapping && Array.isArray(mapping.items)) ? mapping.items : [];
    return items.find((item) => item.id === id) || null;
  }

  // 真实 /state 的 map_position 是 {col,row}；样例 sample-graph 是 [col,row]。
  // 两种都吃，缺坐标的地点退回中心，绝不因数据形状差异崩图。
  function colRowOf(location) {
    const pos = location && location.map_position;
    if (Array.isArray(pos)) return [Number(pos[0]) || 0, Number(pos[1]) || 0];
    if (isPlainObject(pos)) return [Number(pos.col) || 0, Number(pos.row) || 0];
    return [0, 0];
  }

  // 两条渲染路径共用绝对网格投影；不依据本次可见地点重新归一化。
  function project(locations) {
    const keys = Object.keys(locations);
    const points = {};
    keys.forEach((key) => { const [col, row] = colRowOf(locations[key]); points[key] = { x: (col + 0.6) * MAP_U, y: (row + 0.6) * MAP_U }; });
    return points;
  }

  function reachableSet(mapData) {
    const set = new Set();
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
    ['#routes', '#selection-ring', '#room-nameplate'].forEach((sel) => {
      const node = host.querySelector(sel);
      if (node) node.style.display = 'none';
    });
    $$('.component.node', host).forEach((node) => {
      if (!node.hasAttribute('data-wiring-map')) node.style.display = 'none';
    });
  }

  function renderMap(mapData) {
    const host = document.getElementById('map-inner');
    if (!host || !isPlainObject(mapData) || !isPlainObject(mapData.locations)) return false;
    const locations = mapData.locations;
    const keys = Object.keys(locations);
    if (!keys.length) return false;

    hideSampleMap();
    ensureMapWorld(host);
    mapWorld.replaceChildren();
    mapNodes = {};

    const nodeModel = mappingItem('node-1');
    const nodeLocal = (nodeModel && nodeModel.target && nodeModel.target.local) || { y: 50.31, w: 7.03, h: 22.45 };
    const plateModel = mappingItem('room-nameplate');
    const plateLocal = (plateModel && plateModel.target && plateModel.target.local) || null;
    const ringModel = mappingItem('selection-ring');
    const ringLocal = (ringModel && ringModel.target && ringModel.target.local) || null;

    const points = project(locations);
    const coords = keys.map((key) => colRowOf(locations[key]));
    const maxCol = Math.max(0, ...coords.map((pos) => pos[0]));
    const maxRow = Math.max(0, ...coords.map((pos) => pos[1]));
    const worldWidth = (maxCol + 1.2) * MAP_U;
    const worldHeight = (maxRow + 1.2) * MAP_U;
    mapWorld.style.width = designPx(worldWidth);
    mapWorld.style.height = designPx(worldHeight);
    mapWorld.style.backgroundSize = designPx(worldWidth) + ' ' + designPx(worldHeight);
    mapOffset.width = worldWidth; mapOffset.height = worldHeight;
    const reach = reachableSet(mapData);
    const current = mapData.current_location;
    const here = current && points[current] ? points[current] : null;
    mapCenterPoint = here;

    // 1) 路线
    const routes = document.createElementNS(NS, 'svg');
    routes.id = 'wiring-routes';
    routes.setAttribute('data-wiring-map', 'routes');
    routes.classList.add('component', 'routes');
    routes.setAttribute('viewBox', `0 0 ${worldWidth} ${worldHeight}`);
    Object.assign(routes.style, { left: 0, top: 0, width: designPx(worldWidth), height: designPx(worldHeight) });
    (Array.isArray(mapData.edges) ? mapData.edges : []).forEach((edge) => {
      if (!edge) return;
      const a = points[edge.from];
      const b = points[edge.to];
      if (!a || !b) return;
      const line = document.createElementNS(NS, 'line');
      Object.entries({
        x1: a.x, y1: a.y,
        x2: b.x, y2: b.y,
        stroke: '#d3b471', 'stroke-width': 3, 'stroke-dasharray': '9 8', 'stroke-linecap': 'round'
      }).forEach(([key, value]) => line.setAttribute(key, value));
      if (edge.locked) line.classList.add('locked');
      routes.append(line);
    });
    mapWorld.append(routes);

    // 2) 选中光环
    if (ringLocal && here) {
      const ring = document.createElement('div');
      ring.id = 'wiring-selection-ring';
      ring.setAttribute('data-wiring-map', 'ring');
      ring.className = 'component selection-indicator';
      Object.assign(ring.style, {
        left: designPx(here.x), top: designPx(here.y),
        width: designPx(ringLocal.w * MAP_W / 100), height: designPx(ringLocal.h * MAP_H / 100),
        transform: 'translate(-50%,-50%)', mixBlendMode: 'screen', zIndex: 2,
        backgroundImage: 'url("assets/selection-ring.png")'
      });
      ring.setAttribute('aria-hidden', 'true');
      mapWorld.append(ring);
    }

    // 3) 房间名牌（纵向偏移沿用 mapping 的 local.y 差）
    if (plateLocal && here) {
      const plate = document.createElement('div');
      plate.id = 'wiring-room-nameplate';
      plate.setAttribute('data-wiring-map', 'plate');
      plate.className = 'component nameplate';
      const dy = plateLocal.y - nodeLocal.y;
      Object.assign(plate.style, {
        left: designPx(here.x), top: designPx(here.y + dy * MAP_H / 100),
        width: designPx(plateLocal.w * MAP_W / 100), height: designPx(plateLocal.h * MAP_H / 100),
        transform: 'translate(-50%,-50%)',
        backgroundImage: 'url("assets/nameplate.png")',
        fontSize: ((plateModel.target.h || 0) * 2816 / 1584 * 0.52) + 'cqw',
        zIndex: 5
      });
      plate.textContent = String((locations[current] && locations[current].display_name) || '');
      mapWorld.append(plate);
    }

    // 4) 节点（点击相邻未锁 → move_to）
    keys.forEach((key) => {
      const room = locations[key] || {};
      const point = points[key];
      if (!point) return;
      const isCurrent = key === current;
      const known = isCurrent || !!room.visited;
      const isReach = reach.has(key);

      const node = document.createElement('button');
      node.type = 'button';
      node.className = 'component node';
      node.setAttribute('data-wiring-map', 'node');
      node.dataset.key = key;
      Object.assign(node.style, {
        left: designPx(point.x), top: designPx(point.y),
        width: designPx(nodeLocal.w * MAP_W / 100), height: designPx(nodeLocal.h * MAP_H / 100),
        transform: 'translate(-50%,-50%)',
        backgroundImage: 'url("assets/node-circle.png")'
      });
      node.textContent = isCurrent ? '' : (known ? String(room.display_name || key) : '?');
      node.setAttribute('aria-label', known ? String(room.display_name || key) : '未探索地点');
      node.setAttribute('aria-current', isCurrent ? 'location' : 'false');
      node.setAttribute('aria-disabled', String(!isReach));
      node.classList.toggle('unreachable', !isCurrent && !isReach);
      node.addEventListener('click', () => {
        if (S.busy || isCurrent) return;
        if (!reachableSet(S.mapData || {}).has(key)) return;
        sendAction({ move_to: key });
      });
      mapNodes[key] = node;
      mapWorld.append(node);
    });

    if (here) centerMap(host, mapWorld, here, worldWidth, worldHeight);
    else setMapOffset(host, mapWorld, worldWidth, worldHeight, mapOffset.x, mapOffset.y);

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
