/*
 * 三页拼装：主页（home）/ 设置弹窗（settings overlay）/ 个人信息页（profile）
 * —— 单页宿主上的叠加视图，与既有游戏页共用同一个 9:16 stage。
 *
 * 渲染方式沿用既有 mapping.json 模式：读 spec（运行时来自 index.html 内嵌的
 * application/json 数据块，file:// 下无需 fetch）→ 逐层贴图 → 文本槽填字。
 * 坐标一律取 spec 的 leftPct/topPct/widthPct/heightPct；素材一律 background-size:contain
 * 等比缩放，禁止非等比拉伸。后端接口只碰 /oauth/status（见 agent_notes/oauth-design.md）
 * 与 /trpg/api（§6：个人信息页真实状态 + 主页角色卡）；失败一律静默回落占位演示。
 */
(() => {
  'use strict';

  // =========================================================================
  // TODO（占位文案集中于此，定稿/联调时只改这一段）
  // =========================================================================
  // TODO(联调)：首页登录状态行（玩家魔粒路线，见 agent_notes/oauth-design.md）。
  // fetch /oauth/status：enabled=false → 整行不渲染（本地/未启用环境无痕）；
  // 未登录 → 按钮「用魔搭账号登录（使用你自己的魔粒）」新窗口开 /login（创空间
  // 在 iframe 里，必须跳出）；已登录 → 「已用魔搭账号连接 · 退出」小字。
  const OAUTH_LOGIN_LABEL = '用魔搭账号登录（使用你自己的魔粒）';
  const OAUTH_LOGGED_IN_TEXT = '已用魔搭账号连接';
  const OAUTH_LOGOUT_TEXT = '退出';
  const OAUTH_NOTICE_TEXT = '需魔搭账号已绑定实名阿里云账号才能调用额度。';
  // TODO(定稿)：角色卡 / 模组 / 回顾 三钮的占位正文
  const PLACEHOLDER_LINE = '该功能在联调阶段接入。';
  // TODO(定稿)：制作人员名单；开源许可（引擎 AGPL）与 AI 使用披露口径待与创作手记对齐
  const CREDITS_PARAGRAPHS = [
    '— 策划 —', 'salmonrun',
    '— 程序 —', 'DeepSeek V4.1 Flash　GLM-5.3 Flash　Qwen3.8 27B　Kimi K3.1 Pro　GPT-6.2 Sol　Muse Wonder　Claude Opus 5.5　Claude Opus 4.7　GPT 5.6',
    '— 美术 —', 'GPT Image 2.5　Gemini 3 Pro Image　Claude Opus 5.5　MiniMax H3',
    '— 音乐 / 音效 —', 'ACE-Step v1.5 XL　Claude Opus 5.5',
    '剧情主持由大语言模型实时生成'
  ];
  // TODO(定稿)：玩法说明三段文案（面向没玩过 CoC 跑团的评委/玩家）
  const HOWTO_PARAGRAPHS = [
    '主持人由 AI 担任。点地图节点移动，在输入框里写下任何想做的事。',
    '关键时刻要掷骰，成败由骰子决定；理智与生命会随剧情消耗。',
    '免费试玩：每人每天 1 局，每局 10 轮。登录魔搭或接入自己的模型接口则不限。'
  ];
  // TODO(定稿)：重置二次确认文案
  const RESTART_PARAGRAPHS = [
    '确认要重新开始本局吗？当前进度将丢失。',
    '演示版本只展示二次确认壳，不会真正重置进度。'
  ];
  // TODO(联调)：个人信息页大面板（技能/持有物/线索/信息）占位行
  const PROFILE_LARGE_PLACEHOLDER = '联调阶段接入真实数据。';
  // TODO(联调)：核心属性与技能数值占位
  const PROFILE_VALUE_PLACEHOLDER = '--';
  // TODO(联调)：持有物图 ↔ 物品名映射表（包内 4 张示例物品图）
  const ITEM_NAMES = { notebook: '笔记本', watch: '怀表', flashlight: '手电筒', bottle: '药瓶' };
  // TODO(定稿)：spec 未给字号的主页文本槽，字号按槽高推算
  const HOME_FONT = { start: 66, act: 31, continue: 55, menu: 40 };
  const HOME_COLOR = { start: '#221810', act: '#36281C', continue: '#CBB38B', menu: '#261B12' };
  // TODO(定稿)：个人信息页常驻头部字号
  const PROFILE_HEADER_FONT = {
    modalTitle: 56, characterName: 44, jobTagText: 24, jobValueText: 26,
    factionTagText: 24, factionValueText: 26, statusTagText: 24, statusValueText: 26,
    introBio: 30
  };
  const PROFILE_HEADER_COLOR = '#231912';   // 羊皮纸底上的深焦棕墨字
  const PROFILE_PANEL_TEXT_COLOR = '#D8BE94'; // 暗色底框上的暖羊皮纸米黄
  const PROFILE_RIBBON_TEXT_COLOR = '#231912';
  const DIALOG_TITLE_FONT = 58;              // TODO(定稿)：通用弹窗标题字号
  // 2026-11-28：主页「开源」钮跳 GitHub 仓库；个人信息页姓名行右侧留羽毛笔
  const GITHUB_URL = 'https://github.com/TheEyeoftheUniverse/The_Call_of_AI';
  const PROFILE_NAME_ROW_WIDTH = 33.5;       // 姓名行宽度 %（左端同 spec，右端 83.8%，给 20 字姓名留位）
  const PROFILE_SUMMARY_COLOR = 'rgba(200, 176, 136, 0.78)'; // 线索概要：暗底上的灰米黄，比线索名轻
  const PROFILE_CLUE_ICON = 'assets/pages/profile/icons/icon_tab_clue.png'; // 线索详情暗幕用图标
  const NAME_EDIT_FIELD_MAX = { personal_description: 400, default: 40 }; // 与后端 sanitize 上限一致
  // =========================================================================

  const PACKS = {
    homepage: 'assets/pages/homepage/',
    settings: 'assets/pages/settings/',
    profile: 'assets/pages/profile/'
  };
  const SPEC_IDS = {
    homepage: 'spec-homepage-data',
    settings: 'spec-settings-data',
    profile: 'spec-profile-data'
  };

  const ZOFF = 10;                     // 弹窗内部图层相对蒙层的 z-index 偏移
  const MODAL_CLOSE_MS = 180;          // 弹窗淡出过渡时长（与 pages.css .pv-modal 一致）

  const SETTINGS_KEY = 'ui-settings';  // 设置偏好 localStorage 键
  const SETTINGS_DEFAULTS = { music: true, sound: true, vibrate: true, reduceHorror: false };
  const TOGGLE_KEYS = {
    toggle_music: 'music',
    toggle_sound: 'sound',
    toggle_vibrate: 'vibrate',
    toggle_reduce_horror: 'reduceHorror'
  };
  const TOGGLE_LABELS = { music: '音乐', sound: '音效', vibrate: '震动', reduceHorror: '弱化恐怖' };
  const HOWTO_KEY = 'seen-howto';      // 玩法说明只弹一次
  const API_PREFIX = '/trpg/api';      // 引擎同源接口（cookie 会话，见 §6）

  async function api(path, options) {
    const opt = Object.assign({ credentials: 'same-origin', cache: 'no-store' }, options || {});
    if (opt.body !== undefined && typeof opt.body !== 'string') {
      opt.body = JSON.stringify(opt.body);
      opt.headers = Object.assign({ 'Content-Type': 'application/json' }, opt.headers || {});
    }
    let resp;
    try {
      resp = await fetch(API_PREFIX + path, opt);
    } catch (error) {
      return { ok: false, status: 0, network: true, data: null };   // 离线：调用方回落占位
    }
    let data = null;
    try { data = await resp.json(); } catch (error) { data = null; }
    return { ok: resp.ok, status: resp.status, network: false, data };
  }

  const screen = document.getElementById('screen');
  const homeView = document.getElementById('view-home');
  const profileView = document.getElementById('view-profile');
  const modalLayer = document.getElementById('pv-modal-layer');
  if (!screen || !homeView || !profileView || !modalLayer) throw new Error('缺少三页视图容器');

  const specs = {
    homepage: readSpec('homepage'),
    settings: readSpec('settings'),
    profile: readSpec('profile')
  };
  // 2026-11-28：设置页给「自定义模型接口」腾出位置——分隔线与两个操作钮整体下移
  (function shiftSettingsButtons() {
    const DY = 2.6;
    const move = ['divider_diamond', 'btn_restart_bg', 'icon_refresh', 'btn_home_bg', 'icon_home'];
    for (const item of specs.settings.layers || []) if (move.indexOf(item.id) >= 0) item.topPct += DY;
    for (const slot of specs.settings.textSlots || []) if (slot.id === 'btn_restart_label' || slot.id === 'btn_home_label') slot.topPct += DY;
  })();

  // -------------------------------------------------------------------------
  // 通用小工具
  // -------------------------------------------------------------------------
  function readSpec(name) {
    const node = document.getElementById(SPEC_IDS[name]);
    if (!node) throw new Error('缺少内嵌规范数据块：' + SPEC_IDS[name]);
    return JSON.parse(node.textContent);
  }

  function make(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  // spec 百分比直接落到元素上（父容器与 stage 同尺寸，故百分比即画布百分比）
  function box(node, spec) {
    node.style.left = spec.leftPct + '%';
    node.style.top = spec.topPct + '%';
    node.style.width = spec.widthPct + '%';
    node.style.height = spec.heightPct + '%';
    return node;
  }

  // spec 的 fontSizePx 以各自画布宽度为基准 → stage 内 cqw（stage 是 inline-size 容器）
  function cqw(px, canvasWidth) {
    return (px / (canvasWidth || 1536)) * 100 + 'cqw';
  }

  function assetUrl(pack, rel) {
    return PACKS[pack] + String(rel).replace(/^assets\//, '');
  }

  // 图片图层：百分比框取自 spec；素材一律等比缩放（contain 内嵌 / cover 铺满），
  // 绝不非等比拉伸。data-asset 供自检脚本核对素材真实存在。
  function layer(parent, pack, rel, spec, options) {
    const opt = options || {};
    const fit = opt.fit === 'cover' ? ' pv-cover' : '';
    const node = make(opt.tag || 'div', 'pv-layer' + fit + (opt.shadow ? ' pv-shadow' : '') + (opt.className ? ' ' + opt.className : ''));
    box(node, spec);
    const url = assetUrl(pack, rel);
    node.style.backgroundImage = 'url("' + url + '")';
    node.dataset.asset = url;
    const zIndex = opt.zIndex !== undefined ? opt.zIndex : spec.zIndex;
    if (zIndex !== undefined) node.style.zIndex = zIndex;
    if (spec.opacity !== undefined) node.style.opacity = spec.opacity;
    parent.append(node);
    return node;
  }

  // 文本槽：颜色/字号/对齐按 spec 与各包 README 建议
  function text(parent, spec, options) {
    const opt = options || {};
    const node = make('div', 'pv-text' + (opt.wrap ? ' pv-text--wrap' : ''));
    box(node, spec);
    const zIndex = opt.zIndex !== undefined ? opt.zIndex : spec.zIndex;
    if (zIndex !== undefined) node.style.zIndex = zIndex;
    node.style.fontSize = cqw(opt.fontSizePx || 40, opt.canvasWidth || 1536);
    const color = opt.color || spec.color;
    if (color) node.style.color = color;
    const align = opt.align || spec.align || 'left';
    node.style.textAlign = align;
    node.style.justifyContent = align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start';
    node.style.whiteSpace = opt.wrap ? 'normal' : 'nowrap';
    node.textContent = opt.value !== undefined ? opt.value : (spec.text || spec.defaultText || '');
    parent.append(node);
    return node;
  }

  // 点击区：百分比框即命中区，素材 contain 铺入
  function canvasButton(parent, spec, options) {
    const opt = options || {};
    const node = make('button', 'pv-layer pv-btn' + (opt.className ? ' ' + opt.className : ''));
    node.type = 'button';
    box(node, spec);
    if (opt.pack && spec.asset) {
      const url = assetUrl(opt.pack, spec.asset);
      node.style.backgroundImage = 'url("' + url + '")';
      node.dataset.asset = url;
    }
    const zIndex = opt.zIndex !== undefined ? opt.zIndex : spec.zIndex;
    if (zIndex !== undefined) node.style.zIndex = zIndex;
    if (opt.label) node.setAttribute('aria-label', opt.label);
    if (opt.title) node.title = opt.title;
    parent.append(node);
    return node;
  }

  // 暗色底框（panel_*）的等比渲染：spec 给的框是方形化过的，与素材原生比例不一致。
  // 为同时满足「按 spec 百分比定位」与「禁止非等比拉伸」，用九宫格边框：
  // 四边/四角的边框像素按等比缩放因子缩放，只有内部均匀纸纹随框铺开。
  // slice / 素材像素为离线实测值（透明外边距 6px + 装饰边线厚度）。
  const PANEL_METRICS = {
    'panel_core.webp': { srcW: 1217, srcH: 256, slice: 40 },
    'panel_skills.webp': { srcW: 1216, srcH: 569, slice: 45 },
    'panel_inventory.webp': { srcW: 1622, srcH: 320, slice: 34 },
    'panel_clues.webp': { srcW: 1624, srcH: 438, slice: 36 },
    'panel_large.webp': { srcW: 1624, srcH: 1920, slice: 48 }
  };

  function panelLayer(parent, rel, spec, options) {
    const opt = options || {};
    const file = String(rel).split('/').pop();
    const metrics = PANEL_METRICS[file];
    if (!metrics) throw new Error('未登记的九宫格底框：' + file);
    const canvas = opt.canvas || { width: 1152, height: 2048 };
    const node = make('div', 'pv-layer pv-panel');
    box(node, spec);
    const url = assetUrl(opt.pack || 'profile', rel);
    // 等比缩放因子按框宽 / 素材宽取（stage 锁 9:16，故两个方向一致）
    const scale = (spec.widthPct / 100 * canvas.width) / metrics.srcW;
    const thickPx = (metrics.slice * scale) / (spec.widthPct / 100 * canvas.width) * 100; // 相对框宽 %
    const thickPxV = (metrics.slice * scale) / (spec.heightPct / 100 * canvas.height) * 100; // 相对框高 %
    node.style.borderStyle = 'solid';
    node.style.borderWidth = '0';
    node.style.borderImageSource = 'url("' + url + '")';
    node.style.borderImageSlice = metrics.slice + ' fill';
    node.style.borderImageWidth = thickPxV.toFixed(3) + '% ' + thickPx.toFixed(3) + '%';
    node.style.borderImageRepeat = 'stretch';
    node.dataset.asset = url;
    if (spec.zIndex !== undefined) node.style.zIndex = spec.zIndex;
    if (opt.zIndex !== undefined) node.style.zIndex = opt.zIndex;
    parent.append(node);
    return node;
  }

  function lsGet(key) {
    try { return window.localStorage.getItem(key); } catch (error) { return null; }
  }
  function lsSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (error) { /* 隐私模式或禁用存储时忽略 */ }
  }

  // 视图切换：游戏页 / 主页 / 个人信息页（同一 stage 内切换显隐，不动游戏页布局）
  const VIEWS = ['home', 'game', 'profile'];
  function setView(name) {
    if (VIEWS.indexOf(name) < 0) throw new Error('未知视图：' + name);
    if (window.Sfx) { if (name === 'game') window.Sfx.loop('ambience_house', { volume: 0.3, fadeIn: 3000 }); else if (name === 'home') window.Sfx.stop('ambience_house', 1500); }
    screen.dataset.view = name;
    if (name === 'home') { refreshSaveState(); if (typeof playHomeEntrance === 'function') playHomeEntrance(); }   // 回主页时刷新继续按钮态
    if (name === 'profile') { if (cardPreview) exitCardPreview(); refreshProfileState(); }   // 进个人信息页拉最新 /state
    if (name === 'game' && !howtoShown()) showHowTo();
  }

  // 继续游戏 → POST /resume；失败弹通用弹窗提示并重查存档。成功时不自行切页：
  // wiring.js 在捕获阶段拦下原 click 自己走 resumeGame（见其 bindHome），
  // 离线（wiring 未接管）才落到本函数，此时接口多半也不可达，弹窗兜底即可。
  function resumeGame() {
    api('/resume', { method: 'POST', body: {} }).then((res) => {
      if (!res.ok) {
        const payload = res.data && typeof res.data === 'object' ? res.data : {};
        openDialog({
          title: '继续游戏',
          paragraphs: [String(payload.error || ('恢复存档失败（HTTP ' + res.status + '）'))]
        });
        refreshSaveState();
        return;
      }
      // 在线但 wiring 未接管（罕见）：进游戏页，wiring 的 setView 钩子会拉 /state
      setView('game');
    });
  }

  // -------------------------------------------------------------------------
  // §2 主页（home）：打开即见此页
  // -------------------------------------------------------------------------
  function buildHome() {
    const spec = specs.homepage;
    const canvasWidth = spec.canvas.width;
    // 标题已烘焙进 home_bg.webp —— 不再叠标题文字
    const bgUrl = assetUrl('homepage', spec.background.asset);
    homeView.style.backgroundImage = 'url("' + bgUrl + '")';
    homeView.dataset.asset = bgUrl;

    // 背景视频：正放一次 → 淡出停在静态背景 → 休息 20–30 秒（随机）→ 再正放一趟。
    // 播放前后各做一次透明度淡入/淡出：视频帧与 home_bg.webp 在时钟区等处仍有色差，
    // 直接切会跳变，淡入淡出让每次起播/收播都无突变（主开发者 2026-11-27 定）。
    // poster 与兜底 = 包内 home_bg.webp
    const video = make('video', 'pv-video');
    video.muted = true;
    video.loop = false;
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute('muted', '');
    video.setAttribute('autoplay', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('preload', 'auto');
    video.setAttribute('poster', bgUrl);
    video.setAttribute('aria-hidden', 'true');
    video.src = assetUrl('homepage', 'idle-bg-h264.mp4');   // H.264：原片 HEVC Main10 在多数桌面浏览器放不了
    video.dataset.asset = video.src;
    video.classList.add('is-fading');
    // 浏览器不支持该编码（HEVC）时移掉视频层，露出 home_bg.webp 兜底背景
    video.addEventListener('error', () => video.remove());
    homeView.append(video);
    const tryPlay = () => {
      const promise = video.play();
      if (promise && typeof promise.catch === 'function') promise.catch(() => {});
    };
    let restTimer = null;
    let fadeTimer = null;
    // 淡出在视频自然结束前 ~0.7 秒开始（CSS 过渡 700ms），结束时正好回到静态背景。
    // 元数据未就绪（duration 还是 NaN）时不排，等 loadeddata 事件里再排。
    const scheduleFadeOut = () => {
      if (fadeTimer) clearTimeout(fadeTimer);
      const duration = video.duration;
      if (!isFinite(duration) || duration <= 0) return;
      fadeTimer = setTimeout(() => video.classList.add('is-fading'), Math.max(0, duration - 0.7) * 1000);
    };
    const scheduleRest = () => {
      if (restTimer) clearTimeout(restTimer);
      const restMs = 20000 + Math.random() * 10000; // 20–30 秒随机，避免节拍器感
      restTimer = setTimeout(() => {
        restTimer = null;
        if (document.hidden) { scheduleRest(); return; }
        try { video.currentTime = 0; } catch (e) {}
        video.classList.add('is-fading');   // 起播从透明淡入，不与静态图硬切
        tryPlay();
      }, restMs);
    };
    video.addEventListener('play', () => {
      // 首帧已渲染再淡入，避免「透明期看到静态图、突然露帧」的双跳
      requestAnimationFrame(() => video.classList.remove('is-fading'));
      scheduleFadeOut();
    });
    video.addEventListener('ended', () => {
      video.classList.add('is-fading');
      scheduleRest();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && video.paused && !restTimer) scheduleRest();
    });
    video.addEventListener('loadeddata', () => {
      scheduleFadeOut();
      tryPlay();
    });
    tryPlay();

    // 开始游戏（大钮 + ACT 1 副标）
    const primary = spec.primaryButton;
    const startGroup = make('div', 'pv-group');
    homeView.append(startGroup);
    const startBtn = canvasButton(startGroup, primary.frame, {
      pack: 'homepage', label: primary.titleSlot.defaultText, zIndex: 1
    });
    startBtn.dataset.noCenter = '1';
    startBtn.addEventListener('click', () => setView('game'));
    layer(startGroup, 'homepage', primary.icon.asset, primary.icon, { zIndex: 2 });
    text(startGroup, primary.titleSlot, {
      fontSizePx: HOME_FONT.start, color: HOME_COLOR.start, canvasWidth, zIndex: 3
    });
    text(startGroup, primary.subtitleSlot, {
      fontSizePx: HOME_FONT.act, color: HOME_COLOR.act, canvasWidth, zIndex: 3
    });

    // 继续游戏：初始灰置；有无存档由 refreshSaveState() 按 /save-summary 点亮/灰置
    //（本文件自查自管，不依赖 wiring.js 的 applyHomeState——根因见 REPORT）
    const secondary = spec.secondaryButton;
    const continueGroup = make('div', 'pv-group is-disabled');
    homeView.append(continueGroup);
    const continueBtn = canvasButton(continueGroup, secondary.frame, {
      pack: 'homepage',
      label: secondary.titleSlot.defaultText + '（暂无存档，暂不可用）',
      title: '暂无存档',
      zIndex: 1
    });
    continueBtn.disabled = true;
    layer(continueGroup, 'homepage', secondary.icon.asset, secondary.icon, { zIndex: 2 });
    text(continueGroup, secondary.titleSlot, {
      fontSizePx: HOME_FONT.continue, color: HOME_COLOR.continue, canvasWidth, zIndex: 3
    });

    // 小钮 3+2：角色卡 / 模组 / 回顾 / 设置 / 制作人员
    for (const item of spec.menuButtons) {
      const group = make('div', 'pv-group');
      homeView.append(group);
      const btn = canvasButton(group, item.frame, { pack: 'homepage', label: item.label, zIndex: 1 });
      if (item.id === 'review') {
        // 开源钮：GitHub Octocat 标记。SVG 走 CSS mask，颜色/尺寸/位置与相邻墨色图标一致
        const mark = make('div', 'pv-layer pv-github-mark');
        box(mark, item.icon);
        mark.style.zIndex = item.icon.zIndex;
        mark.setAttribute('aria-hidden', 'true');
        group.append(mark);
      } else {
        layer(group, 'homepage', item.icon.asset, item.icon, { zIndex: 2 });
      }
      text(group, item.labelSlot, {
        fontSizePx: HOME_FONT.menu, color: HOME_COLOR.menu, canvasWidth, zIndex: 3
      });
      btn.addEventListener('click', () => onMenuButton(item));
    }

    // 继续游戏：点亮后点击 → POST /resume（在线时 wiring 捕获拦截，见 resumeGame 注）
    continueBtn.addEventListener('click', () => {
      if (continueBtn.disabled) return;
      resumeGame();
    });
  }

  function onMenuButton(item) {
    if (item.id === 'review') { window.open(GITHUB_URL, '_blank', 'noopener'); return; }
    if (item.id === 'settings') { openSettings(); return; }
    if (item.id === 'credits') {
      // TODO(定稿)：制作人员名单 + 开源许可 / AI 使用披露
      const node = openDialog({ title: item.label, paragraphs: CREDITS_PARAGRAPHS, className: 'pv-credits' });
      // 字号自适应：铺满正文区、不出现滚动
      requestAnimationFrame(() => {
        const body = node && node.querySelector('.pv-dialog-body');
        if (!body) return;
        let size = 3.8;
        body.style.setProperty('--cr', size + 'cqw');
        while (body.scrollHeight > body.clientHeight + 1 && size > 1.8) { size -= 0.1; body.style.setProperty('--cr', size.toFixed(2) + 'cqw'); }
      });
      return;
    }
    if (item.id === 'character_card') { openCharacterCard(); return; }
    if (item.id === 'mods' || item.label === '模组') { openModuleCard(); return; }
    openDialog({ title: item.label, paragraphs: ['敬请期待。'] });
  }

  // -------------------------------------------------------------------------
  // §2.2 主页数据自查：继续游戏按钮点亮/灰置（不依赖 wiring.js，根因见 REPORT）
  //   GET /save-summary：has_save + save.resumable/module_index/game_over → 按钮态。
  //   接口不可达 → 保持灰置（页面仍在，不影响演示）。
  // -------------------------------------------------------------------------
  let savePollTimer = null;

  function refreshSaveState() {
    api('/save-summary').then((res) => {
      const btn = findHomeButton('继续游戏');
      if (!btn) return;
      const group = btn.parentElement;
      const payload = res.ok && res.data && typeof res.data === 'object' ? res.data : {};
      const save = payload.has_save && payload.save && typeof payload.save === 'object' ? payload.save : null;
      // 存档属于其他模组（本包只带「门缝」）或已终局 → 视为不可继续
      const resumable = !!(save && save.resumable !== false && save.game_over !== true
        && (!save.module_name || save.module_name === '门缝'));
      btn.disabled = !resumable;
      btn.setAttribute('aria-disabled', String(!resumable));
      if (resumable) {
        const where = save.current_location_name || save.current_location || '';
        btn.setAttribute('aria-label', '继续游戏');
        btn.title = save.round_count ? '第 ' + Number(save.round_count || 0) + ' 回合 · ' + where : '继续上次存档';
        group.classList.remove('is-disabled');
      } else {
        const reason = save ? '存档无法继续' : '暂无存档';
        btn.setAttribute('aria-label', '继续游戏（' + reason + '，暂不可用）');
        btn.title = reason;
        group.classList.add('is-disabled');
      }
    });
  }

  function findHomeButton(labelPrefix) {
    return Array.from(homeView.querySelectorAll('button')).find((btn) => {
      const label = btn.getAttribute('aria-label') || '';
      return label.indexOf(labelPrefix) === 0;
    }) || null;
  }

  function scheduleSavePolling() {
    if (savePollTimer) clearInterval(savePollTimer);
    // 低频轮询兜底：页面长开时存档可能被其他标签页改变
    savePollTimer = setInterval(() => {
      if (!document.hidden && screen.dataset.view === 'home') refreshSaveState();
    }, 30000);
  }

  // -------------------------------------------------------------------------
  // §2.5 首页登录状态行（玩家魔粒路线）：页面加载时 fetch /oauth/status。
  //   enabled=false / fetch 失败 → 整行不渲染（本地/未启用环境无痕）；
  //   未登录 → 按钮「用魔搭账号登录（使用你自己的魔粒）」，window.open('/login')
  //   新窗口打开（创空间在 iframe 里，必须跳出）；已登录 → 「已用魔搭账号连接 ·
  //   退出」小字，退出走 /logout。样式沿用首页小字/按钮风格（内联样式，不新引
  //   资源、不动 pages.css）；token 只在服务器端，前端永远拿不到。
  // -------------------------------------------------------------------------
  function buildOAuthRow() {
    const row = make('div', 'pv-group pv-oauth-row');
    row.style.position = 'absolute';
    row.style.left = '8%';
    row.style.right = '8%';
    row.style.bottom = '2.2%';
    row.style.zIndex = '6';
    row.style.display = 'flex';
    row.style.flexDirection = 'column';
    row.style.alignItems = 'center';
    row.style.gap = '0.6cqw';
    row.style.pointerEvents = 'none';

    const loginBtn = make('button', 'pv-btn pv-oauth-login');
    loginBtn.type = 'button';
    loginBtn.textContent = OAUTH_LOGIN_LABEL;
    loginBtn.style.pointerEvents = 'auto';
    loginBtn.style.maxWidth = '92%';
    loginBtn.style.padding = '0.9cqw 2.4cqw';
    loginBtn.style.fontSize = cqw(30, specs.homepage.canvas.width);
    loginBtn.style.lineHeight = '1.25';
    loginBtn.style.color = '#F0E3C8';
    loginBtn.style.background = 'rgba(24, 16, 9, 0.72)';
    loginBtn.style.border = '1px solid rgba(203, 179, 139, 0.55)';
    loginBtn.style.borderRadius = '999px';
    loginBtn.style.cursor = 'pointer';
    loginBtn.style.fontFamily = 'inherit';
    loginBtn.addEventListener('click', () => {
      // 创空间把页面嵌在 iframe 里，登录必须跳出（oauth-design：target=_blank）
      window.open('/login', '_blank', 'noopener');
    });

    const loggedIn = make('div', 'pv-oauth-logged-in');
    loggedIn.style.display = 'none';
    loggedIn.style.pointerEvents = 'auto';
    loggedIn.style.fontSize = cqw(26, specs.homepage.canvas.width);
    loggedIn.style.color = '#CBB38B';
    loggedIn.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.6)';
    const loggedInText = make('span');
    loggedInText.textContent = OAUTH_LOGGED_IN_TEXT;
    const logoutLink = make('a', 'pv-oauth-logout');
    logoutLink.href = '/logout';
    logoutLink.textContent = OAUTH_LOGOUT_TEXT;
    logoutLink.style.marginLeft = '0.8cqw';
    logoutLink.style.color = '#E8D5A8';
    logoutLink.style.textDecoration = 'underline';
    logoutLink.style.cursor = 'pointer';
    logoutLink.addEventListener('click', (event) => {
      event.preventDefault();
      fetch('/logout', { credentials: 'same-origin' })
        .catch(() => {})
        .then(() => { window.location.reload(); });
    });
    loggedIn.append(loggedInText, logoutLink);

    const notice = make('div', 'pv-oauth-notice');
    notice.textContent = OAUTH_NOTICE_TEXT;
    notice.style.fontSize = cqw(20, specs.homepage.canvas.width);
    notice.style.color = 'rgba(203, 179, 139, 0.85)';
    notice.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.6)';
    notice.style.textAlign = 'center';

    row.append(loginBtn, loggedIn, notice);
    homeView.append(row);

    fetch('/oauth/status', { credentials: 'same-origin' })
      .then((resp) => (resp.ok ? resp.json() : null))
      .then((data) => {
        if (!data || !data.enabled) { row.remove(); return; } // 未启用：整行不渲染
        if (data.logged_in) {
          loginBtn.style.display = 'none';
          loggedIn.style.display = 'block';
        }
      })
      .catch(() => { row.remove(); }); // fetch 失败：静默当作未启用
  }

  // -------------------------------------------------------------------------
  // §5 通用弹窗框（先于设置弹窗定义）：复用 settings 包的弹窗框素材 ——
  //   settings_base_calibrated（底框，全画布）+ ribbon_settings_title（标题飘带，
  //   参数化标题文字）+ btn_close_settings / icon_close_x（关闭钮）。
  // 参数：title（标题）/ bodyBox（正文区，可省）/ paragraphs（正文段落）/
  //       actions（可选按钮行）/ onClose。设置弹窗是它的第一个使用者（见下），
  //       玩法说明 / 制作人员 / 占位提示 / 二次确认都走它。
  // -------------------------------------------------------------------------
  function settingsLayer(id) {
    const found = specs.settings.layers.find((item) => item.id === id);
    if (!found) throw new Error('settings spec 缺少图层：' + id);
    return found;
  }

  // 正文区不另造坐标：横向沿用 divider_swirl（分隔纸片）的左右边界，
  // 纵向从该分隔纸片下方到 divider_diamond（菱形分隔线）上方。
  function dialogBodyBox() {
    const topLine = settingsLayer('divider_swirl');
    const bottomLine = settingsLayer('divider_diamond');
    const top = topLine.topPct + topLine.heightPct + 1.2;
    const bottom = Math.max(top + 6, bottomLine.topPct - 1.2);
    return {
      leftPct: topLine.leftPct,
      widthPct: topLine.widthPct,
      topPct: top,
      heightPct: bottom - top
    };
  }

  const FULL_STAGE_BOX = { leftPct: 0, topPct: 0, widthPct: 100, heightPct: 100 };

  // 统一构造弹窗框：底框 + 眼睛装饰 + 标题飘带（可换标题）+ 正文容器 + 关闭钮
  function createModalFrame(config) {
    const opt = config || {};
    const canvasWidth = specs.settings.canvas.width;
    const node = make('div', 'pv-modal' + (opt.className ? ' ' + opt.className : ''));
    if (opt.id) node.id = opt.id;
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-modal', 'true');
    node.setAttribute('aria-label', opt.title || '提示');
    node.setAttribute('aria-hidden', 'true');

    const scrim = make('div', 'pv-scrim');
    scrim.setAttribute('aria-hidden', 'true');
    node.append(scrim);

    // 弹窗底框（settings 包 settings_base_calibrated，全画布）
    const base = settingsLayer('modal_base');
    layer(node, 'settings', base.asset, base, { fit: 'cover', zIndex: ZOFF });

    // 装饰：眼睛圆章
    const eye = settingsLayer('decor_eye_circle');
    layer(node, 'settings', eye.asset, eye, { zIndex: ZOFF + (eye.zIndex || 0) })
      .setAttribute('aria-hidden', 'true');

    // 标题飘带（素材本身空白）+ 参数化标题文字（设置弹窗会换字/清空，打标记区分）
    const ribbon = settingsLayer('ribbon_settings_title');
    layer(node, 'settings', ribbon.asset, ribbon, { shadow: !!ribbon.shadow, zIndex: ZOFF + (ribbon.zIndex || 0) });
    const frameTitle = text(node, ribbon, {
      value: opt.title || '',
      fontSizePx: DIALOG_TITLE_FONT,
      color: '#2B1D12',
      align: 'center',
      canvasWidth,
      zIndex: ZOFF + (ribbon.zIndex || 0) + 1
    });
    frameTitle.dataset.modalTitleText = '1';

    // 正文容器（设置弹窗用整画布摆 spec 图层；其余弹窗用 spec 的正文区）
    const body = make('div', 'pv-modal-body');
    box(body, opt.bodyBox || dialogBodyBox());
    body.style.zIndex = ZOFF + 6;
    node.append(body);

    // 关闭钮（btn_close_settings + icon_close_x）
    const closeSlot = settingsLayer('btn_close_settings');
    const closeBtn = canvasButton(node, closeSlot, {
      pack: 'settings', label: '关闭', zIndex: ZOFF + (closeSlot.zIndex || 0), className: 'pv-shadow'
    });
    const closeIcon = settingsLayer('icon_close_x');
    layer(node, 'settings', closeIcon.asset, closeIcon, { zIndex: ZOFF + (closeIcon.zIndex || 0) })
      .setAttribute('aria-hidden', 'true');

    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      if (opt.persistent) {
        // 先淡出（is-closing 触发 pv-modal-out 过渡），走完再摘 is-open 复位
        node.classList.add('is-closing');
        setTimeout(() => {
          node.classList.remove('is-open', 'is-closing');
          node.setAttribute('aria-hidden', 'true');
        }, MODAL_CLOSE_MS);
      } else {
        node.remove();
      }
      if (typeof opt.onClose === 'function') opt.onClose();
    }
    function open() {
      closed = false;
      node.classList.remove('is-closing');
      node.classList.add('is-open');
      node.setAttribute('aria-hidden', 'false');
    }
    closeBtn.addEventListener('click', close);

    // 可选按钮行：复用 spec 的 btn_action_blank 操作钮坐标（1 个居中，2 个并排）
    const actions = opt.actions || [];
    if (actions.length) {
      const leftSlot = settingsLayer('btn_restart_bg');
      const rightSlot = settingsLayer('btn_home_bg');
      let slots;
      if (actions.length === 1) {
        slots = [Object.assign({}, leftSlot, { leftPct: Math.round((100 - leftSlot.widthPct) / 2 * 1000) / 1000 })];
      } else if (actions.length === 2) {
        slots = [leftSlot, rightSlot];
      } else {
        // 三个按钮：第一个居中在上，后两个并排在下（按钮等比缩小一点）
        const k = 0.86, w = leftSlot.widthPct * k, h = leftSlot.heightPct * k;
        const top2 = leftSlot.topPct + 1.2, top1 = top2 - h - 0.8;
        slots = [
          Object.assign({}, leftSlot, { leftPct: (100 - w) / 2, topPct: top1, widthPct: w, heightPct: h }),
          Object.assign({}, leftSlot, { leftPct: 50 - w - 1, topPct: top2, widthPct: w, heightPct: h }),
          Object.assign({}, rightSlot, { leftPct: 51, topPct: top2, widthPct: w, heightPct: h })
        ];
      }
      actions.slice(0, 3).forEach((action, index) => {
        const slot = slots[index] || slots[slots.length - 1];
        const btn = make('button', 'pv-layer pv-btn pv-dialog-btn pv-shadow');
        btn.type = 'button';
        box(btn, slot);
        btn.setAttribute('aria-label', action.label);
        btn.style.zIndex = ZOFF + 8;
        const url = assetUrl('settings', slot.asset);
        btn.style.backgroundImage = 'url("' + url + '")';
        btn.dataset.asset = url;
        const span = make('span', 'pv-dialog-btn-label');
        span.textContent = action.label;
        btn.append(span);
        btn.addEventListener('click', () => {
          const onSelect = action.onSelect;
          close();
          if (typeof onSelect === 'function') onSelect();
        });
        node.append(btn);
      });
    }

    return { node, body, open, close };
  }

  // 通用弹窗：标题 + 正文段落 + 可选按钮行
  let activeDialog = null;

  function openDialog(config) {
    if (activeDialog) closeDialog();
    if (window.Sfx) window.Sfx.play('ui_page', { volume: 0.5 });
    const frame = createModalFrame({
      className: 'pv-dialog' + (config.className ? ' ' + config.className : ''),
      title: config.title,
      paragraphs: config.paragraphs,
      actions: config.actions,
      bodyBox: config.bodyBox,
      onClose: () => {
        if (activeDialog && activeDialog.node === frame.node) activeDialog = null;
        if (typeof config.onClose === 'function') config.onClose();
      }
    });
    for (const para of config.paragraphs || []) {
      const p = make('p');
      p.textContent = para;
      frame.body.append(p);
    }
    frame.body.classList.add('pv-dialog-body', 'pv-scroll');
    if ((config.actions || []).length >= 3) frame.body.style.height = 'calc(' + frame.body.style.height + ' - 6%)';
    modalLayer.append(frame.node);
    activeDialog = frame;
    frame.open();
    // 正文放不下就缩小字号，不出现滚动条
    requestAnimationFrame(() => {
      const body = frame.body;
      let fs = parseFloat(getComputedStyle(body).fontSize) || 14;
      const min = fs * 0.62;
      while (body.scrollHeight > body.clientHeight + 1 && fs > min) { fs -= 0.5; body.style.fontSize = fs + 'px'; }
    });
    return frame.node;
  }

  function closeDialog() {
    if (!activeDialog) return;
    const frame = activeDialog;
    activeDialog = null;
    frame.close();
  }

  // -------------------------------------------------------------------------
  // §2 设置弹窗（settings overlay）：通用弹窗框 + spec 的 modalBounds 与各图层
  // -------------------------------------------------------------------------
  let settingsState = readSettings();
  if (screen) screen.dataset.reduceHorror = settingsState.reduceHorror ? '1' : '0';
  const toggleNodes = {};   // settings key -> button
  const toggleStates = {};  // settings key -> spec states 映射

  function readSettings() {
    const state = Object.assign({}, SETTINGS_DEFAULTS);
    const raw = lsGet(SETTINGS_KEY);
    if (!raw) return state;
    let stored = null;
    try { stored = JSON.parse(raw); } catch (error) { return state; }
    if (stored && typeof stored === 'object') {
      for (const key of Object.keys(SETTINGS_DEFAULTS)) {
        if (typeof stored[key] === 'boolean') state[key] = stored[key];
      }
    }
    return state;
  }

  function writeSettings() {
    lsSet(SETTINGS_KEY, JSON.stringify(settingsState));
    applyReduceHorror();
  }

  // 弱化恐怖：写到 #screen[data-reduce-horror]，恐怖演出（眨眼、之后的惊吓特效等）
  // 读 window.tcoaiReduceHorror() 或 CSS 属性选择器自行减弱/跳过
  function applyReduceHorror() {
    screen.dataset.reduceHorror = settingsState && settingsState.reduceHorror ? '1' : '0';
    window.dispatchEvent(new Event('tcoai:reduce-horror'));
    window.dispatchEvent(new Event('tcoai:settings'));
  }
  window.tcoaiReduceHorror = () => !!(settingsState && settingsState.reduceHorror);

  // 设置弹窗 = 通用弹窗框的第一个使用者：标题「设置」，正文容器整画布，
  // 里面按 spec 的 modalBounds 逐层摆开关/分隔/操作钮（双页结构见 §5.1）。
  const settingsFrame = createModalFrame({
    id: 'view-settings',
    title: specs.settings.textSlots[0].text, // spec 的 "设置" 标题
    bodyBox: FULL_STAGE_BOX,
    persistent: true,
    className: 'pv-settings'
  });
  modalLayer.append(settingsFrame.node);

  function buildSettings() {
    buildSettingsPages();
  }

  function syncToggles() {
    for (const key of Object.keys(toggleNodes)) {
      const btn = toggleNodes[key];
      const on = !!settingsState[key];
      const states = toggleStates[key] || {};
      const rel = on ? states.on : states.off;
      btn.dataset.state = on ? 'on' : 'off';
      btn.setAttribute('aria-pressed', String(on));
      if (rel) {
        const url = assetUrl('settings', rel);
        btn.style.backgroundImage = 'url("' + url + '")';
        btn.dataset.asset = url;
      }
    }
  }

  // -------------------------------------------------------------------------
  // §5.1 设置弹窗双页：主设置页（spec 原图层）/ 自定义模型接口页（追加任务 A）。
  //   spec 图层挂在 pageMain，自定义 API 表单挂在 pageApi，切换只改两页显隐；
  //   底框/标题/关闭钮由通用弹窗框负责，两页共用。标题换文字以区分页。
  // -------------------------------------------------------------------------
  const CUSTOM_API_KEY = 'tcoai-custom-api';   // {base_url, api_key, model}，只存浏览器

  function openSettingsPage(name) {
    const pageMain = document.getElementById('pv-settings-page-main');
    const pageApi = document.getElementById('pv-settings-page-api');
    if (!pageMain || !pageApi) return;
    pageMain.style.display = name === 'main' ? '' : 'none';
    pageApi.style.display = name === 'custom-api' ? '' : 'none';
    const title = specs.settings.textSlots.find((slot) => slot.id === 'title');
    const titleNode = settingsFrame.node.querySelector('[data-settings-title]');
    if (title && titleNode) {
      titleNode.textContent = name === 'custom-api' ? '自定义模型' : title.text;
    }
  }

  function switchSettingsPage(name) {
    openSettingsPage(name);
  }

  function buildSettingsPages() {
    const host = settingsFrame.body;

    // 主设置页：spec 图层与文本槽都挪进来（原 buildSettings 逻辑，宿主换成 pageMain）
    const pageMain = make('div', 'pv-settings-page');
    pageMain.id = 'pv-settings-page-main';
    host.append(pageMain);
    const spec = specs.settings;
    const canvasWidth = spec.canvas.width;

    for (const item of spec.layers) {
      // 底框/装饰/关闭钮已由通用弹窗框渲染；标题 ribbon+文字只由 pageMain 渲染一份，
      // 通用框里的参数化标题文字清空，避免双标题
      if (['modal_base', 'decor_eye_circle', 'ribbon_settings_title', 'btn_close_settings', 'icon_close_x'].indexOf(item.id) >= 0) continue;

      // 四个开关：点击切换 on/off 图并存 localStorage
      if (TOGGLE_KEYS[item.id]) {
        const key = TOGGLE_KEYS[item.id];
        const btn = make('button', 'pv-layer pv-btn pv-toggle');
        btn.type = 'button';
        box(btn, item);
        btn.style.zIndex = ZOFF + item.zIndex;
        btn.dataset.toggle = key;
        btn.setAttribute('aria-label', TOGGLE_LABELS[key]);
        btn.addEventListener('click', () => {
          settingsState[key] = !settingsState[key];
          writeSettings();
          syncToggles();
        });
        pageMain.append(btn);
        toggleNodes[key] = btn;
        toggleStates[key] = item.states || {};
        continue;
      }
      // 重新开始 → 通用弹窗二次确认壳（演示不执行重置）
      if (item.id === 'btn_restart_bg') {
        const btn = canvasButton(pageMain, item, {
          pack: 'settings', label: '重新开始', zIndex: ZOFF + item.zIndex, className: 'pv-shadow'
        });
        btn.addEventListener('click', openRestartConfirm);
        continue;
      }
      // 回到主页 → 关弹窗并切回主页视图
      if (item.id === 'btn_home_bg') {
        const btn = canvasButton(pageMain, item, {
          pack: 'settings', label: '回到主页', zIndex: ZOFF + item.zIndex, className: 'pv-shadow'
        });
        btn.addEventListener('click', () => { closeSettings(); setView('home'); });
        continue;
      }
      // 「弱化恐怖」旁的问号：点一下在这一行下方钉出一张小纸片说明，再点（或点别处）收起
      if (item.id === 'icon_help_q') {
        const btn = canvasButton(pageMain, item, { pack: 'settings', label: '弱化恐怖说明', zIndex: ZOFF + (item.zIndex || 0) });
        const slip = make('div', 'pv-help-slip');
        slip.style.zIndex = ZOFF + 20;
        slip.innerHTML = '<b>弱化恐怖</b><br>恐怖演出照常发生，但会减弱：震动与闪烁更轻、颜色更淡，某些演出会换成温和的画面。剧情、检定与结局不受影响。';
        pageMain.append(slip);
        btn.addEventListener('click', (e) => { e.stopPropagation(); slip.classList.toggle('is-open'); });
        pageMain.addEventListener('click', (e) => { if (e.target !== btn) slip.classList.remove('is-open'); });
        continue;
      }
      // 其余图层（装饰/分隔线/图标）静态叠加
      const node = layer(pageMain, 'settings', item.asset, item, {
        shadow: !!item.shadow,
        zIndex: ZOFF + (item.zIndex || 0)
      });
      node.setAttribute('aria-hidden', 'true');
    }

    // 文本槽：四个开关名 + 两个操作钮名；标题不放 pageMain —— 标题节点挂在两页
    // 之外的宿主上（openSettingsPage 换字），两页共用
    for (const slot of spec.textSlots) {
      if (slot.id === 'title') continue;
      text(pageMain, slot, {
        fontSizePx: slot.fontSizePx, color: slot.color, canvasWidth, value: slot.text,
        zIndex: ZOFF + (slot.zIndex || 0)
      });
    }

    // 「自定义模型接口」入口行：借用「弱化恐怖」行下方的 divider_row_3 与 diamond 之间空间，
    // 放一行文字 + 右侧小箭头（复用 icon_more_arrows 语义，素材来自 settings 包）
    const entry = make('button', 'pv-layer pv-btn pv-settings-entry');
    entry.type = 'button';
    entry.setAttribute('aria-label', '自定义模型');
    entry.style.left = '24%';
    entry.style.top = '61.6%';
    entry.style.width = '52%';
    entry.style.height = '4.2%';
    entry.style.zIndex = ZOFF + 5;
    entry.addEventListener('click', () => openSettingsPage('custom-api'));
    const entryLabel = make('span', 'pv-settings-entry-label');
    entryLabel.textContent = '自定义模型 ›';
    entry.append(entryLabel);
    pageMain.append(entry);

    syncToggles();

    // 设置弹窗标题：挂在宿主（不在任何一页里），openSettingsPage 按页换字；
    // 长标题「自定义模型接口」超出了飘带素材宽度，放宽文字槽并居中
    const titleSlot = spec.textSlots.find((slot) => slot.id === 'title');
    if (titleSlot) {
      const titleBox = Object.assign({}, titleSlot, {
        leftPct: 20, widthPct: 44, align: 'center'
      });
      const titleNode = text(host, titleBox, {
        fontSizePx: titleSlot.fontSizePx, color: titleSlot.color, canvasWidth, value: titleSlot.text,
        zIndex: ZOFF + (titleSlot.zIndex || 0)
      });
      titleNode.dataset.settingsTitle = '1';
    }
    // 通用弹窗框自带的参数化标题文字清空（设置弹窗的标题由 data-settings-title 那份负责）
    const frameTitle = settingsFrame.node.querySelector('[data-modal-title-text]');
    if (frameTitle) frameTitle.textContent = '';

    // 自定义模型接口页（追加任务 A）
    const pageApi = make('div', 'pv-settings-page pv-settings-page--api');
    pageApi.id = 'pv-settings-page-api';
    pageApi.style.display = 'none';
    host.append(pageApi);
    buildCustomApiPage(pageApi);
    openSettingsPage('main');
  }

  function customApiPrefs() {
    let stored = null;
    try { stored = JSON.parse(lsGet(CUSTOM_API_KEY) || 'null'); } catch (error) { stored = null; }
    return stored && typeof stored === 'object' ? stored : null;
  }
  function buildCustomApiPage(page) {
    const canvasWidth = specs.settings.canvas.width;
    const label = (value, fontSizePx, topPct, className) => {
      const node = make('div', 'pv-text pv-api-label' + (className ? ' ' + className : ''));
      node.style.left = '27%';
      node.style.top = topPct;
      node.style.width = '46%';
      node.style.height = '3.4%';
      node.style.zIndex = ZOFF + 2;
      node.style.fontSize = cqw(fontSizePx, canvasWidth);
      node.textContent = value;
      page.append(node);
      return node;
    };

    // 双标签二选一（主开发者 2026-11-28 定）：「自定义模型」与「魔搭登录」分开
    // 两个标签页，页面不再挤成一团。两组元素都是相对页面绝对定位，容器只
    // 切换 display 负责显隐，不参与布局。
    const tabBar = make('div', 'pv-api-tabs');
    tabBar.style.zIndex = ZOFF + 3;
    // 按钮统一挂游戏自有美术（btn_action_blank 羊皮牌），不用程序化暗底
    const ART_BTN_BG = 'url("' + assetUrl('settings', 'assets/frames/btn_action_blank.webp') + '")';
    const tabCustom = make('button', 'pv-btn pv-api-btn pv-api-tab pv-art-btn');
    tabCustom.type = 'button';
    tabCustom.textContent = '自定义模型';
    tabCustom.style.backgroundImage = ART_BTN_BG;
    const tabMs = make('button', 'pv-btn pv-api-btn pv-api-tab pv-art-btn');
    tabMs.type = 'button';
    tabMs.textContent = '魔搭登录';
    tabMs.style.backgroundImage = ART_BTN_BG;
    tabBar.append(tabCustom, tabMs);
    page.append(tabBar);
    const customGroup = make('div', 'pv-api-group');
    const msGroup = make('div', 'pv-api-group');
    page.append(customGroup, msGroup);

    // 魔搭登录按钮行：未登录 →「登录魔搭」跳 /login；已登录 →「已登录魔搭 · 退出」。
    // enabled=false（本地未配 OAuth）→ 整行隐藏。
    const oauthRow = make('div', 'pv-api-oauth-row');
    oauthRow.style.zIndex = ZOFF + 2;
    oauthRow.style.top = '48.5%';
    const oauthNote = make('span', 'pv-api-note');
    oauthNote.textContent = '也可以登录魔搭，用你自己的魔搭额度游玩（不限次数）。';
    oauthRow.append(oauthNote);
    const oauthActions = make('span', 'pv-api-oauth-actions');
    oauthRow.append(oauthActions);
    msGroup.append(oauthRow);
    const renderOauth = (logged_in) => {
      oauthActions.replaceChildren();
      if (logged_in) {
        const done = make('span', 'pv-api-oauth-state');
        done.textContent = '已登录魔搭';
        const logout = make('a', 'pv-api-oauth-link');
        logout.href = '/logout';
        logout.textContent = '退出';
        logout.addEventListener('click', (event) => {
          event.preventDefault();
          fetch('/logout', { credentials: 'same-origin' })
            .catch(() => {})
            .then(() => { renderOauth(false); msSelect.disabled = true; showMsNotice(''); });
        });
        oauthActions.append(done, logout);
      } else {
        const login = make('a', 'pv-btn pv-api-oauth-login');
        login.href = '/login';
        login.target = '_blank';
        login.rel = 'noopener';
        login.textContent = '登录魔搭';
        oauthActions.append(login);
      }
    };
    fetch('/oauth/status', { credentials: 'same-origin' })
      .then((resp) => (resp.ok ? resp.json() : null))
      .then((data) => {
        if (!data || !data.enabled) { oauthRow.style.display = 'none'; return; }
        renderOauth(!!data.logged_in);
        if (data.logged_in) {
          loadMsModels();
          // 没存过标签偏好、也没存自定义接口时，默认落在魔搭标签
          if (!storedTab && !customApiPrefs()) showTab('modelscope');
        }
      })
      .catch(() => { oauthRow.style.display = 'none'; });

    const labelUrl = label('接口地址', 34, '44%');
    const labelKey = label('API Key', 34, '53%');
    const labelModel = label('模型名', 34, '62%');

    const field = (topPct, opt) => {
      const o = opt || {};
      const wrap = make('div', 'pv-api-field');
      wrap.style.top = topPct;
      wrap.style.zIndex = ZOFF + 3;   // 必须压过全画布底框（ZOFF）
      const input = make('input', 'pv-api-input');
      input.type = o.password ? 'password' : 'text';
      if (o.placeholder) input.placeholder = o.placeholder;
      input.autocomplete = 'off';
      input.spellcheck = false;
      wrap.append(input);
      if (o.eye) {
        const eye = make('button', 'pv-btn pv-api-eye');
        eye.type = 'button';
        eye.setAttribute('aria-label', '显示 / 隐藏 API Key');
        const eyeUrl = assetUrl('settings', 'assets/icons/icon_eye_slash.png');
        eye.style.backgroundImage = 'url("' + eyeUrl + '")';
        eye.dataset.asset = eyeUrl;
        eye.addEventListener('click', () => {
          input.type = input.type === 'password' ? 'text' : 'password';
          eye.classList.toggle('is-showing', input.type === 'text');
        });
        wrap.append(eye);
      }
      page.append(wrap);
      return input;
    };

    const urlInput = field('46.6%', { placeholder: 'https://api.deepseek.com/v1' });
    const keyInput = field('55.6%', { password: true, eye: true, placeholder: 'sk-…' });
    const modelInput = field('64.6%', { placeholder: 'deepseek-chat' });

    // 回填已存配置
    const saved = customApiPrefs();
    if (saved) {
      urlInput.value = saved.base_url || '';
      keyInput.value = saved.api_key || '';
      modelInput.value = saved.model || '';
    }

    // key 安全口径：只保存在浏览器 localStorage，随行动请求转发给游戏服务器代调
    const keyNote = label('Key 只保存在你的浏览器里；随行动发送给本游戏服务器转发给你的接口，服务器不保存。', 24, '70.8%', 'pv-api-note');
    keyNote.style.height = '4%';

    // 反馈行与 keyNote 同槽：有反馈时暂时盖住小字，免得为一行提示硬挤版面
    const notice = make('div', 'pv-text pv-api-notice');
    notice.style.left = '27%';
    notice.style.top = '70.8%';
    notice.style.width = '46%';
    notice.style.height = '3.4%';
    notice.style.zIndex = ZOFF + 2;
    notice.style.fontSize = cqw(28, canvasWidth);
    page.append(notice);

    const showNotice = (message) => {
      notice.textContent = message;
      keyNote.style.visibility = message ? 'hidden' : 'visible';
    };

    const btnRow = make('div', 'pv-api-actions');
    btnRow.style.zIndex = ZOFF + 3;
    const saveBtn = make('button', 'pv-btn pv-api-btn pv-art-btn');
    saveBtn.type = 'button';
    saveBtn.textContent = '保存';
    saveBtn.style.backgroundImage = ART_BTN_BG;
    saveBtn.addEventListener('click', () => {
      const baseUrl = urlInput.value.trim();
      const apiKey = keyInput.value.trim();
      const model = modelInput.value.trim();
      if (!baseUrl || !apiKey || !model) { showNotice('三项都要填写才能保存。'); return; }
      if (baseUrl.indexOf('https://') !== 0) { showNotice('接口地址要以 https:// 开头。'); return; }
      lsSet(CUSTOM_API_KEY, JSON.stringify({ base_url: baseUrl, api_key: apiKey, model: model }));
      showNotice('已保存。之后的行动会用这个接口调用。');
    });
    const clearBtn = make('button', 'pv-btn pv-api-btn pv-art-btn');
    clearBtn.type = 'button';
    clearBtn.textContent = '清除';
    clearBtn.style.backgroundImage = ART_BTN_BG;
    clearBtn.addEventListener('click', () => {
      try { window.localStorage.removeItem(CUSTOM_API_KEY); } catch (error) { /* 隐私模式忽略 */ }
      urlInput.value = ''; keyInput.value = ''; modelInput.value = '';
      showNotice('已清除，恢复默认额度。');
    });
    btnRow.append(saveBtn, clearBtn);
    page.append(btnRow);

    // ── 分组归拢与魔搭模型选择 ──────────────────────────────────────────
    customGroup.append(labelUrl, labelKey, labelModel, urlInput.parentElement, keyInput.parentElement, modelInput.parentElement, keyNote, notice, btnRow);

    const msModelLabel = label('使用模型', 34, '57%');
    const msField = make('div', 'pv-api-field');
    msField.style.top = '59.7%';
    msField.style.zIndex = ZOFF + 3;
    const msSelect = make('select', 'pv-api-input pv-api-select');
    msSelect.disabled = true;
    msSelect.append(new Option('默认模型', ''));
    msField.append(msSelect);
    const msNote = label('用你自己的魔搭额度调用所选模型；不选则用默认模型。已保存自定义接口时，优先使用自定义接口。', 24, '66.3%', 'pv-api-note');
    msNote.style.height = '5%';
    // 反馈行与 msNote 同槽（同自定义页口径）
    const msNotice = make('div', 'pv-text pv-api-notice');
    msNotice.style.left = '27%';
    msNotice.style.top = '66.3%';
    msNotice.style.width = '46%';
    msNotice.style.height = '3.4%';
    msNotice.style.zIndex = ZOFF + 2;
    msNotice.style.fontSize = cqw(28, canvasWidth);
    msGroup.append(msModelLabel, msField, msNote, msNotice);
    const showMsNotice = (message) => {
      msNotice.textContent = message;
      msNote.style.visibility = message ? 'hidden' : 'visible';
    };

    const loadMsModels = () => {
      fetch('/oauth/models', { credentials: 'same-origin' })
        .then((resp) => (resp.ok ? resp.json() : null))
        .then((data) => {
          if (!data || !data.logged_in) { msSelect.disabled = true; return; }
          msSelect.replaceChildren();
          msSelect.append(new Option('默认（' + data.default + '）', ''));
          (data.models || []).forEach((id) => msSelect.append(new Option(id, id)));
          msSelect.value = data.selected || '';
          msSelect.disabled = false;
          if (customApiPrefs()) showMsNotice('你已保存自定义接口，当前优先使用它；清除后魔搭登录生效。');
        })
        .catch(() => { msSelect.disabled = true; });
    };
    msSelect.addEventListener('change', () => {
      const model = msSelect.value;
      fetch('/oauth/model', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: model })
      })
        .then((resp) => (resp.ok ? resp.json() : null))
        .then((res) => {
          showMsNotice(res && res.ok
            ? '已切换，后续行动将使用：' + (model || ('默认（' + res.effective + '）'))
            : '切换失败，请稍后再试。');
        })
        .catch(() => { showMsNotice('切换失败，请稍后再试。'); });
    });

    let storedTab = null;
    try { storedTab = window.localStorage.getItem('tcoai-api-tab'); } catch (error) { storedTab = null; }
    const showTab = (name) => {
      try { window.localStorage.setItem('tcoai-api-tab', name); } catch (error) { /* 隐私模式忽略 */ }
      customGroup.style.display = name === 'custom' ? '' : 'none';
      msGroup.style.display = name === 'modelscope' ? '' : 'none';
      tabCustom.classList.toggle('is-active', name === 'custom');
      tabMs.classList.toggle('is-active', name === 'modelscope');
    };
    tabCustom.addEventListener('click', () => showTab('custom'));
    tabMs.addEventListener('click', () => showTab('modelscope'));
    showTab(storedTab === 'modelscope' ? 'modelscope' : 'custom');
  }

  function openSettings() {
    settingsFrame.open();
    openSettingsPage('main');
    requestAnimationFrame(() => {
      const page = document.getElementById('pv-settings-page-main');
      if (page && !page.dataset.centered) { page.dataset.centered = '1'; centerAllButtons(page); }
    });
  }

  function closeSettings() {
    settingsFrame.close();
  }

  // -------------------------------------------------------------------------
  // 预热弹窗 / 个人信息页（2026-11-29 进游戏入场优化）
  //   display:none 的子树里，浏览器不会为背景图做布局与光栅；第一次真正打开时才开始
  //   拉图、解码、建层，网络慢时会一块块冒出来。这里让它们以 opacity:0、不可点的
  //   「热态」真实显示两帧：此时布局、图片解码和图层光栅都会完成，再撤掉用户看不到，
  //   也不播任何动画、不碰 Sfx、不改 settingsState / 存档状态。
  // -------------------------------------------------------------------------
  let warmPromise = null;
  function warmOverlays() {
    if (warmPromise) return warmPromise;
    warmPromise = new Promise((resolve) => {
      settingsFrame.node.classList.add('is-warming');
      settingsFrame.open();

      // 通用弹窗（带两枚操作钮）：单独造一份临时实例，走与真实弹窗相同的构造路径
      const dialog = createModalFrame({
        className: 'pv-dialog',
        title: '提示',
        actions: [{ label: '取消' }, { label: '确认' }]
      });
      dialog.node.classList.add('is-warming');
      const para = make('p');
      para.textContent = '……';
      dialog.body.append(para);
      dialog.body.classList.add('pv-dialog-body', 'pv-scroll');
      modalLayer.append(dialog.node);
      dialog.open();

      // 个人信息页：临时显示；顺带把 /state 的面板与物品图标也构建出来（未开局时是占位）
      profileView.classList.add('is-warming');
      profileView.setAttribute('aria-hidden', 'false');

      const built = Promise.race([
        refreshProfileState().catch(() => {}),
        new Promise((r) => setTimeout(r, 1500))
      ]);
      built.then(() => requestAnimationFrame(() => requestAnimationFrame(() => {
        settingsFrame.node.classList.remove('is-open', 'is-closing', 'is-warming');
        settingsFrame.node.setAttribute('aria-hidden', 'true');
        dialog.node.remove();
        profileView.classList.remove('is-warming');
        profileView.setAttribute('aria-hidden', 'true');
        warmPromise = null;
        resolve();
      })));
    });
    return warmPromise;
  }

  // 重新开始 → 通用弹窗二次确认壳；确认钮只关弹窗，不执行重置
  function openRestartConfirm() {
    openDialog({
      title: '重新开始',
      paragraphs: RESTART_PARAGRAPHS,
      actions: [
        { label: '取消' },
        { label: '确认' } // TODO(联调)：接 /trpg/api/reset 后在此挂真实重置
      ]
    });
  }

  // -------------------------------------------------------------------------
  // §6 主页角色卡：随机生成一张 COC7 卡，开局 POST /start 带上 character_card。
  //   接口均为引擎同源（cookie 会话）：GET /character-card/random、
  //   POST /character-card/validate（校验器按公式重算 derived 并净化文本，
  //   前端不做数值规则，只收集字段）。
  // -------------------------------------------------------------------------
  let characterCard = null;            // 当前卡（validate 返回的 normalized 版本）
  let professionNames = null;          // profession key → 中文名（/character-card/professions）

  function professionNameOf(key) {
    return (professionNames && professionNames[key]) || key || '';
  }

  // 当前调查员：主页角色卡与「开始游戏」用的是同一张卡（存在浏览器里，换一张才会变）
  const CARD_KEY = 'tcoai-card';
  function storedCard() {
    try { const c = JSON.parse(lsGet(CARD_KEY) || 'null'); return c && typeof c === 'object' && c.name ? c : null; }
    catch (error) { return null; }
  }
  function saveCard(card) { characterCard = card; lsSet(CARD_KEY, JSON.stringify(card)); }
  async function loadProfessionNames() {
    if (professionNames) return;
    const res = await api('/character-card/professions');
    if (res.ok && res.data && Array.isArray(res.data.professions)) {
      professionNames = {};
      res.data.professions.forEach((prof) => { professionNames[prof.key] = prof.name; });
    }
  }
  // 随机一张并交给服务端校验（重算衍生值、净化文本），通过后存为当前卡
  async function rollCard() {
    const res = await api('/character-card/random');
    if (!(res.ok && res.data && res.data.card)) return null;
    const checked = await api('/character-card/validate', { method: 'POST', body: res.data.card });
    const card = checked.ok && checked.data && checked.data.ok ? checked.data.normalized : res.data.card;
    saveCard(card);
    return card;
  }
  async function ensureCard() {
    const card = characterCard || storedCard();
    if (card) { characterCard = card; return card; }
    return rollCard();
  }

  let cardPreview = null;   // 非空 = 个人信息页正在以「角色卡」模式展示这张卡

  function cardToState(card) {
    const d = card.derived || {};
    return {
      game_started: true,
      map_data: null,
      game_state: {
        world_state: { clues_found: [] },
        player: {
          name: card.name, age: card.age, profession: card.profession,
          profession_name: professionNameOf(card.profession),
          san: d.san_current, san_max: 99, hp: d.hp_max, hp_max: d.hp_max,
          mp: d.mp_max, mp_max: d.mp_max, luck: d.luck,
          skills: card.skills || {}, inventory: card.inventory || [], background: card.background || {}
        }
      }
    };
  }

  async function openCharacterCard() {
    await loadProfessionNames();
    const card = await ensureCard();
    if (!card) { openDialog({ title: '角色卡', paragraphs: ['随机生成失败，请稍后再试。'] }); return; }
    showCardPreview(card);
  }

  function setClueTabLabel(label) {
    const tab = specs.profile.navigationTabs.find((t) => t.id === 'clues');
    profileView.querySelectorAll('.pv-text').forEach((n) => { if (n.textContent === (label === '背景' ? tab.label : '背景')) n.textContent = label; });
  }

  function showCardPreview(card) {
    cardPreview = card;
    setClueTabLabel('背景');
    profileState = cardToState(card);
    profileView.classList.add('is-card-preview');
    if (profileSlots.modalTitle) profileSlots.modalTitle.textContent = '角色卡';
    screen.dataset.view = 'profile';   // 不走 setView：那条路会拉 /state 覆盖预览
    activeTab = 'overview';
    selectTab('overview');
    renderProfileHeader();
  }

  function exitCardPreview() {
    cardPreview = null;
    setClueTabLabel(specs.profile.navigationTabs.find((t) => t.id === 'clues').label);
    profileState = null;
    profileView.classList.remove('is-card-preview');
    if (profileSlots.modalTitle) profileSlots.modalTitle.textContent = '个人信息';
  }

  // -------------------------------------------------------------------------
  // 姓名 / 背景编辑(2026-11-28)
  // 只有开局前的角色卡预览(本地卡 tcoai-card)能改;对局中不再提供编辑入口。
  // 保存只写 localStorage（开局前的本地卡），不再有服务端改卡分支。
  // -------------------------------------------------------------------------
  function profileEditSource() {
    if (cardPreview) return { name: cardPreview.name || '', background: cardPreview.background || {} };
    const gs = (profileState && profileState.game_state) || {};
    // /state 里 character_card 比 player（开局快照）更新时，以 character_card 为准；
    // 编辑弹窗回显以 character_card 为准，缺失时回落到 player。
    const card = gs.character_card;
    const src = (card && typeof card === 'object') ? card : (gs.player || {});
    return { name: src.name || '', background: src.background || {} };
  }

  // 编辑表单要放 7 个字段:自定义正文区(比通用弹窗的正文条更高),仍在弹窗底框内
  const PROFILE_EDIT_BODY_BOX = { leftPct: 19.4, topPct: 37.4, widthPct: 61.2, heightPct: 32 };

  function openProfileEdit() {
    if (!cardPreview) return;   // 对局中不允许再改角色卡：只有开局前的本地卡预览能编辑
    const src = profileEditSource();
    const fields = {};
    const frame = openDialog({
      title: '编辑姓名与背景',
      paragraphs: [],
      className: 'pv-profile-edit',
      bodyBox: PROFILE_EDIT_BODY_BOX,
      // 保存 / 取消用弹窗自带的底部按钮，始终可见，不用滚到表单底部
      actions: [
        { label: '保存', onSelect: () => submitProfileEdit(fields, src) },
        { label: '取消' }
      ]
    });
    const body = frame.querySelector('.pv-dialog-body');
    if (!body) return;
    body.classList.add('pv-edit-body');
    body.replaceChildren();

    const addField = (key, label, value, max, multiline) => {
      const wrap = make('label', 'pv-edit-field' + (multiline ? ' pv-edit-field--area' : ''));
      const caption = make('span', 'pv-edit-label');
      caption.textContent = label;
      const input = make(multiline ? 'textarea' : 'input', multiline ? 'pv-edit-area' : 'pv-edit-input');
      if (!multiline) input.type = 'text';
      input.name = key;
      input.maxLength = max;
      input.value = value || '';
      if (multiline) input.rows = 2;
      wrap.append(caption, input);
      body.append(wrap);
      fields[key] = input;
    };

    addField('name', '姓名', src.name, 20, false);
    BG_LABELS.forEach(([key, label]) => addField(
      key, label, src.background[key],
      NAME_EDIT_FIELD_MAX[key] || NAME_EDIT_FIELD_MAX.default,
      key === 'personal_description'
    ));

    const note = make('p', 'pv-edit-note');
    note.textContent = '背景会告诉主持人,它会在合适的时候用进故事里。';
    body.append(note);

    // 通用弹窗会按内容收字号:这里是表单,重设基础字号并允许滚动(滚动条已全局隐藏)
    requestAnimationFrame(() => { body.style.fontSize = ''; fields.name.focus(); });
  }

  function submitProfileEdit(fields, src) {
    // 弹窗按钮点下即关窗：姓名留空时沿用原名，不丢其余修改
    const name = String(fields.name.value || '').trim() || String(src.name || '');
    const background = {};
    BG_LABELS.forEach(([key]) => { background[key] = String(fields[key].value || '').trim(); });

    if (cardPreview) {   // 开局前:只改本地卡并重绘预览
      cardPreview.name = name;
      cardPreview.background = Object.assign({}, cardPreview.background, background);
      saveCard(cardPreview);
      profileState = cardToState(cardPreview);
      closeDialog();
      renderProfileHeader();
      renderProfileContent();
      return;
    }
  }

  // 线索一句话概要:game_state.catalog[名字].summary(后端按模组生成);没有就留空
  function clueSummaryOf(name) {
    const catalog = profileState && profileState.game_state && profileState.game_state.catalog;
    const entry = catalog && catalog[name];
    const value = entry && entry.summary;
    return value ? String(value) : '';
  }

  // 线索行单行排版:线索名在左、一句话概要在右(概要缺失则只留名字)。
  // 名字与概要都在自身宽度内单行省略,整体不换行、不越出 textArea。
  function clueRowText(parent, spec, name, summary, fontSizePx, canvasWidth) {
    const node = make('div', 'pv-text pv-clue-row' + (summary ? ' has-summary' : ''));
    box(node, spec);
    node.style.zIndex = 4;
    node.style.fontSize = cqw(fontSizePx, canvasWidth);
    node.style.justifyContent = 'flex-start';
    node.style.color = PROFILE_PANEL_TEXT_COLOR;
    const nameEl = make('span', 'pv-clue-row-name');
    nameEl.textContent = name;
    node.append(nameEl);
    if (summary) {
      const sumEl = make('span', 'pv-clue-row-summary');
      sumEl.textContent = summary;
      sumEl.style.color = PROFILE_SUMMARY_COLOR;
      node.append(sumEl);
    }
    parent.append(node);
    return node;
  }

  // -------------------------------------------------------------------------
  // 线索 / 物品「点开看详情」(2026-11-28)
  // 点击总览线索行、线索/物品分页的每一行或物品格 → 用获得时的同款暗幕展示这一条,
  // 带 hold:不自动淡出,点任意处才关。空占位行不加标记(不可点、无按压)。
  // wiring.js 会重写这些行(甚至换成纯 <p>),所以标记在每次 DOM 变化后重做,
  // 点击统一委托在稳定的 profileDynamic 上,不重复绑监听。
  // -------------------------------------------------------------------------
  function openProfileDetail(kind, name) {
    if (!name || !window.Acquire) return;
    if (window.Sfx) window.Sfx.play('ui_tap');
    window.Acquire.show([{
      kind,
      name,
      summary: clueSummaryOf(name),
      icon: kind === 'clue' ? PROFILE_CLUE_ICON : itemIconUrl(name),
      label: kind === 'clue' ? '线索' : '物品',
      hold: true
    }]);
  }

  const DETAIL_PLACEHOLDER = /^(尚未发现线索|线索占位|（|\(没有)/;
  function detailNameFrom(row, nameSelector) {
    const nameEl = nameSelector ? row.querySelector(nameSelector) : null;
    const name = String((nameEl || row).textContent || '').trim();
    return name && !DETAIL_PLACEHOLDER.test(name) ? name : '';
  }

  function markDetail(node, kind, name) {
    node.classList.add('pv-clickable');
    if (node.dataset.detailKind !== kind) node.dataset.detailKind = kind;
    if (node.dataset.detailName !== name) node.dataset.detailName = name;
    if (!node.hasAttribute('role')) node.setAttribute('role', 'button');
    const label = name + ' · 查看详情';
    if (node.getAttribute('aria-label') !== label) node.setAttribute('aria-label', label);
    return node;
  }

  function decorateDetailRows() {
    if (cardPreview) return;   // 角色卡预览不提供详情
    for (const row of profileDynamic.querySelectorAll('.pv-clue-row')) {
      const name = detailNameFrom(row, '.pv-clue-row-name');
      if (name) markDetail(row, 'clue', name);
    }
    if (activeTab === 'clues') {
      for (const row of profileDynamic.querySelectorAll('.pv-large-inner p')) {
        const name = detailNameFrom(row, '.pv-clue-line-name');
        if (name) markDetail(row, 'clue', name);
      }
    } else if (activeTab === 'inventory') {
      for (const row of profileDynamic.querySelectorAll('.pv-large-inner p')) {
        const name = detailNameFrom(row, '.pv-list-name');
        if (name) markDetail(row, 'item', name);
      }
    }
    // 总览的持有物格:图与名称标签分别可点
    for (const img of profileDynamic.querySelectorAll('.pv-item-image[role="img"]')) {
      // 标记过的图 aria-label 已带「· 查看详情」后缀：优先用记下的名字，避免后缀越叠越长
      const name = String(img.dataset.detailName || img.getAttribute('aria-label') || '').replace(/ · 查看详情$/, '').trim();
      if (name) markDetail(img, 'item', name);
    }
    for (const label of profileDynamic.querySelectorAll('.pv-item-label')) {
      const name = String(label.textContent || '').trim();
      if (name) markDetail(label, 'item', name);
    }
  }

  function onProfileDetailClick(event) {
    const tagged = event.target.closest('[data-detail-kind][data-detail-name]');
    let kind = tagged ? tagged.dataset.detailKind : '';
    let name = tagged ? tagged.dataset.detailName : '';
    if (!tagged) {
      // wiring 重写后的纯 <p> 没有标记:按当前标签从行文字里取名字
      const row = event.target.closest('.pv-large-inner p');
      if (!row) return;
      if (activeTab === 'clues') { kind = 'clue'; name = detailNameFrom(row, '.pv-clue-line-name'); }
      else if (activeTab === 'inventory') { kind = 'item'; name = detailNameFrom(row, '.pv-list-name'); }
    }
    if (!kind || !name) return;
    event.stopPropagation();
    openProfileDetail(kind, name);
  }

  // ---- COC7 角色卡经典信息（只用于展示；检定数值以服务端为准） ----
  const ATTR_ORDER = [['STR', '力量'], ['CON', '体质'], ['SIZ', '体型'], ['DEX', '敏捷'],
    ['APP', '外貌'], ['INT', '智力'], ['POW', '意志'], ['EDU', '教育']];
  const BG_LABELS = [['personal_description', '个人描述'], ['ideology_beliefs', '思想与信念'],
    ['significant_people', '重要之人'], ['meaningful_locations', '意义非凡之地'],
    ['treasured_possessions', '宝贵之物'], ['traits', '特质']];
  const ERA_NAMES = { modern: '现代', '1920s': '1920 年代' };
  function cocDerived(attrs, age) {
    const str = +attrs.STR || 0, siz = +attrs.SIZ || 0, dex = +attrs.DEX || 0, sum = str + siz;
    const table = [[64, '-2', -2], [84, '-1', -1], [124, '0', 0], [164, '+1D4', 1], [204, '+1D6', 2], [284, '+2D6', 3], [364, '+3D6', 4]];
    const row = table.find((t) => sum <= t[0]) || ['', '+4D6', 5];
    let mov = (dex > siz && str > siz) ? 9 : (dex >= siz || str >= siz) ? 8 : 7;
    const a = +age || 0;
    if (a >= 40) mov -= Math.min(5, Math.floor((a - 30) / 10));
    return { db: row[1], build: row[2], mov };
  }

  function renderCardAttributes(spec, card) {
    const core = spec.tabViews.overview.panels.find((p) => p.id === 'core_attributes');
    const ribbon = core.sectionRibbon, frame = Object.assign({}, core.panelFrame, { heightPct: 14 });
    panelLayer(profileDynamic, 'assets/frames/panel_skills.webp', frame, { zIndex: core.panelFrame.zIndex, canvas: spec.canvas });
    layer(profileDynamic, 'profile', ribbon.asset, ribbon, { zIndex: ribbon.zIndex });
    text(profileDynamic, core.sectionTitleSlot, { fontSizePx: 26, color: PROFILE_RIBBON_TEXT_COLOR, canvasWidth: spec.canvas.width, zIndex: 4, value: '属性' });
    const attrs = card.attributes || {}, d = card.derived || {};
    const extra = cocDerived(attrs, card.age);
    const grid = make('div', 'pv-attr-grid');
    grid.style.left = (frame.leftPct + 2.2) + '%';
    grid.style.top = (frame.topPct + 1.1) + '%';
    grid.style.width = (frame.widthPct - 4.4) + '%';
    grid.style.height = (frame.heightPct - 2.2) + '%';
    const cellOf = (name, value, sub) => {
      const c = make('div', 'pv-attr-cell');
      const n = make('span', 'pv-attr-name'); n.textContent = name;
      const v = make('span', 'pv-attr-value'); v.textContent = value;
      c.append(n, v);
      if (sub) { const t = make('span', 'pv-attr-sub'); t.textContent = sub; c.append(t); }
      grid.append(c);
    };
    ATTR_ORDER.forEach(([key, name]) => {
      const v = +attrs[key] || 0;
      cellOf(name, v || '--', v ? Math.floor(v / 2) + '/' + Math.floor(v / 5) : '');
    });
    cellOf('生命', d.hp_max || '--');
    cellOf('理智', d.san_current || '--');
    cellOf('魔法', d.mp_max || '--');
    cellOf('幸运', d.luck || attrs.LUCK || '--');
    cellOf('移动', extra.mov);
    cellOf('伤害加值', extra.db);
    cellOf('体格', extra.build);
    cellOf('年代', ERA_NAMES[card.era] || card.era_custom || card.era || '--');
    profileDynamic.append(grid);
  }

  // 深拷贝并整体下移（%），用来把 spec 的面板挪到属性面板下面
  function shiftDeep(obj, dy) {
    if (Array.isArray(obj)) return obj.map((v) => shiftDeep(v, dy));
    if (!obj || typeof obj !== 'object') return obj;
    const out = {};
    for (const k of Object.keys(obj)) out[k] = k === 'topPct' && typeof obj[k] === 'number' ? obj[k] + dy : shiftDeep(obj[k], dy);
    return out;
  }

  // ---- 模组卡片：空白大框 + 封面 + 名称标签 + 简介小面板 + 左右切换（模组多了就能翻） ----
  const MODULE_COVERS = { default_module: 'assets/scenes/second_floor_hallway.webp' };
  async function openModuleCard() {
    const res = await api('/modules');
    const modules = res.ok && res.data && Array.isArray(res.data.modules) && res.data.modules.length
      ? res.data.modules : [{ name: '门缝', module_type: '单人短模', description: '', filename: 'default_module' }];
    const W = window.__WIRING__;
    let idx = W && W.state && typeof W.state.moduleIndex === 'number' ? W.state.moduleIndex : 0;
    if (idx >= modules.length) idx = 0;

    const overlay = make('div', 'pv-module-overlay');
    const scrim = make('div', 'pv-module-scrim');
    const card = make('div', 'pv-module-card');
    overlay.append(scrim, card);
    const close = () => { overlay.classList.add('is-closing'); setTimeout(() => overlay.remove(), 220); };
    scrim.addEventListener('click', close);

    const P = (l, t, w, h) => ({ leftPct: l, topPct: t, widthPct: w, heightPct: h });
    const frameH = 86 * 1499 / 996 * 9 / 16;
    layer(card, 'profile', 'assets/frames/modal_frame_blank.webp', P(7, 10, 86, frameH), { zIndex: 1 });
    const title = text(card, P(35, 10.3, 30, 3.4), { value: '模组', fontSizePx: 52, align: 'center', color: '#2b1d12', zIndex: 3, canvasWidth: 1152 });
    title.classList.add('pv-module-title');
    const closeBtn = canvasButton(card, P(80.5, 9.2, 10, 5.4), { pack: 'profile', label: '关闭模组', zIndex: 4, className: 'pv-shadow' });
    closeBtn.style.backgroundImage = 'url("' + assetUrl('profile', 'assets/frames/btn_close_blank.webp') + '")';
    closeBtn.style.backgroundSize = 'contain';
    const x = make('span', 'pv-module-x'); x.textContent = '✕'; closeBtn.append(x);
    closeBtn.addEventListener('click', close);

    // 封面：相框（素材 1105×1220）+ 框内插画
    const coverBox = P(27, 15.6, 46, 46 / (1105 / 1220) * 9 / 16);
    // 相框中间是不透明的深色底：插画叠在相框之上，按实测镂空位置内缩
    const art = make('div', 'pv-layer pv-module-art');
    box(art, coverBox);
    art.style.zIndex = 3;
    card.append(art);
    layer(card, 'profile', 'assets/frames/photo_frame_blank.webp', coverBox, { zIndex: 2 });

    const prev = canvasButton(card, P(12, 27, 10, 6), { label: '上一个模组', zIndex: 4 });
    const next = canvasButton(card, P(78, 27, 10, 6), { label: '下一个模组', zIndex: 4 });
    prev.classList.add('pv-module-arrow'); prev.textContent = '‹';
    next.classList.add('pv-module-arrow'); next.textContent = '›';
    const counter = text(card, P(20, 45.4, 60, 2.2), { value: '', fontSizePx: 22, align: 'center', color: '#5a3f26', zIndex: 3, canvasWidth: 1152 });

    const name = text(card, P(15, 47.6, 70, 4.4), { value: '', fontSizePx: 64, align: 'center', color: '#2b1d12', zIndex: 3, canvasWidth: 1152 });
    name.classList.add('pv-module-name');
    const tags = text(card, P(15, 52.2, 70, 2.4), { value: '', fontSizePx: 24, align: 'center', color: '#5a3f26', zIndex: 3, canvasWidth: 1152 });

    panelLayer(card, 'assets/frames/panel_clues.webp', P(13, 56.2, 74, 13.6), { zIndex: 2 });
    layer(card, 'profile', 'assets/frames/ribbon_section.webp', P(13, 55.0, 23, 3.0), { zIndex: 3 });
    text(card, P(14.3, 55.2, 19, 2.4), { value: '简介', fontSizePx: 26, color: PROFILE_RIBBON_TEXT_COLOR, zIndex: 4, canvasWidth: 1152 });
    const desc = make('div', 'pv-module-desc');
    box(desc, P(16.5, 59.0, 67, 9.6));
    desc.style.zIndex = 5;
    card.append(desc);

    const go = make('button', 'pv-layer pv-btn pv-shadow pv-card-action');
    go.type = 'button';
    box(go, P(31, 71.4, 38, 38 * (388 / 1049) * 9 / 16));
    go.style.zIndex = 4;
    go.style.backgroundImage = 'url("' + assetUrl('settings', 'assets/frames/btn_action_blank.webp') + '")';
    const goLabel = make('span', 'pv-card-action-label'); goLabel.textContent = '以此模组开始';
    go.append(goLabel);
    card.append(go);

    function render() {
      const m = modules[idx];
      art.style.backgroundImage = 'url("' + (MODULE_COVERS[m.filename] || 'assets/manor.webp') + '")';
      name.textContent = '《' + (m.name || '未命名模组') + '》';
      tags.textContent = [m.module_type, m.target_rounds ? '约 ' + m.target_rounds + ' 轮' : '', m.era === '1920s' ? '1920 年代' : ''].filter(Boolean).join(' · ') || '单人短模';
      desc.textContent = m.description || '';
      counter.textContent = (idx + 1) + ' / ' + modules.length + (modules.length === 1 ? '　更多模组敬请期待' : '');
      prev.disabled = next.disabled = modules.length < 2;
    }
    prev.addEventListener('click', () => { idx = (idx - 1 + modules.length) % modules.length; render(); });
    next.addEventListener('click', () => { idx = (idx + 1) % modules.length; render(); });
    go.addEventListener('click', () => {
      if (W && W.state) W.state.moduleIndex = idx;
      close();
      if (W && typeof W.startGame === 'function') W.startGame(false); else setView('game');
    });
    render();
    modalLayer.append(overlay);
    requestAnimationFrame(() => centerAllButtons(card));
  }

  // 角色卡模式下，线索区换成两个操作钮（与设置页同款羊皮按钮）
  function renderCardActions(panelBox) {
    const actions = [
      { label: '换一张', run: async () => { const card = await rollCard(); if (card) showCardPreview(card); } },
      { label: '用它开始游戏', run: () => { const card = cardPreview; exitCardPreview(); startWithCard(card); } }
    ];
    const w = 31, h = w * (388 / 1049) * (9 / 16) * (16 / 9) * (1152 / 2048);   // 按钮素材 1049×388，等比
    actions.forEach((action, i) => {
      const btn = make('button', 'pv-layer pv-btn pv-shadow pv-card-action');
      btn.type = 'button';
      btn.style.left = (panelBox.leftPct + panelBox.widthPct / 2 + (i === 0 ? -w - 1.5 : 1.5)) + '%';
      btn.style.top = (panelBox.topPct + 1.6) + '%';
      btn.style.width = w + '%';
      btn.style.height = h + '%';
      btn.style.zIndex = 6;
      btn.style.backgroundImage = 'url("' + assetUrl('settings', 'assets/frames/btn_action_blank.webp') + '")';
      const label = make('span', 'pv-card-action-label');
      label.textContent = action.label;
      btn.append(label);
      btn.addEventListener('click', action.run);
      profileDynamic.append(btn);
    });
  }

  function openCharacterCardLegacy() {
    const frame = createModalFrame({
      className: 'pv-dialog pv-card-dialog',
      title: '角色卡',
      bodyBox: Object.assign({}, dialogBodyBox(), { topPct: 36.8, heightPct: 35 })
    });
    // 拉一次职业表做 key → 中文名映射（失败时直接显示 key）
    if (!professionNames) {
      api('/character-card/professions').then((res) => {
        if (res.ok && res.data && Array.isArray(res.data.professions)) {
          professionNames = {};
          res.data.professions.forEach((prof) => { professionNames[prof.key] = prof.name; });
          const nameNode = frame.body.querySelector('.pv-card-name');
          if (nameNode && characterCard) {
            nameNode.textContent = cardTitleLine(characterCard);
          }
        }
      });
    }
    const body = frame.body;
    body.classList.add('pv-dialog-body', 'pv-scroll');
    const list = make('div', 'pv-card-list');
    body.append(list);

    function render() {
      list.replaceChildren();
      if (!characterCard) {
        const p = make('p', 'pv-card-hint');
        p.textContent = '正在请求一张随机调查员……';
        list.append(p);
        return;
      }
      const card = characterCard;
      const title = make('p', 'pv-card-name');
      title.textContent = cardTitleLine(card);
      list.append(title);
      // 属性：整齐两列网格（主控 2026-11-27 定）
      const grid = make('div', 'pv-card-grid');
      Object.entries(card.attributes || {}).forEach(([key, value]) => {
        const span = make('span');
        span.textContent = key + ' ' + value;
        grid.append(span);
      });
      list.append(grid);
      const derived = card.derived || {};
      const derivedLine = make('p', 'pv-card-attrs');
      derivedLine.textContent = 'HP ' + (derived.hp_max || '--') + ' · SAN ' + (derived.san_current || '--')
        + ' · MP ' + (derived.mp_max || '--') + ' · 幸运 ' + (derived.luck || '--');
      list.append(derivedLine);
      const skills = Object.entries(card.skills || {})
        .filter(([, value]) => typeof value === 'number' && value > 0)
        .sort((a, b) => b[1] - a[1]).slice(0, 5);
      const skillLine = make('p', 'pv-card-attrs');
      skillLine.textContent = '技能：' + skills.map(([name, value]) => name + ' ' + value).join('、');
      list.append(skillLine);
      const invLine = make('p', 'pv-card-attrs');
      invLine.textContent = '携带：' + (card.inventory || []).join('、');
      list.append(invLine);
    }

    function cardTitleLine(card) {
      return [card.name, card.age ? card.age + ' 岁' : '', professionNameOf(card.profession)]
        .filter(Boolean).join(' · ');
    }

    function roll() {
      characterCard = null;
      render();
      api('/character-card/random').then((res) => {
        if (res.ok && res.data && res.data.card) {
          characterCard = res.data.card;
          render();
        } else {
          list.replaceChildren();
          const p = make('p', 'pv-card-hint');
          p.textContent = '随机生成失败，请稍后再试。';
          list.append(p);
        }
      });
    }

    const btnRow = make('div', 'pv-card-actions');
    const rerollBtn = make('button', 'pv-btn pv-card-btn');
    rerollBtn.type = 'button';
    rerollBtn.textContent = '换一张';
    rerollBtn.addEventListener('click', roll);
    const useBtn = make('button', 'pv-btn pv-card-btn');
    useBtn.type = 'button';
    useBtn.textContent = '用它开始游戏';
    useBtn.addEventListener('click', () => {
      if (!characterCard) return;
      frame.close();
      startWithCard(characterCard);
    });
    btnRow.append(rerollBtn, useBtn);
    body.append(btnRow);

    // 挂进 activeDialog 管理：closeDialog/openDialog 能正确关掉它，避免叠层
    if (activeDialog) closeDialog();
    modalLayer.append(frame.node);
    activeDialog = frame;
    frame.open();
    roll();
  }

  // 用卡开局：先 validate（服务端重算 derived），再 POST /start 带 character_card。
  // 已有可继续存档时引擎 409 → 弹确认，确认后 force_new 覆盖重开。
  function startWithCard(card) {
    api('/character-card/validate', { method: 'POST', body: card }).then((res) => {
      const payload = res.ok && res.data && typeof res.data === 'object' ? res.data : {};
      if (!res.ok || !payload.ok) {
        openDialog({ title: '角色卡', paragraphs: ['校验失败：' + (payload.errors || ['服务不可达']).join('；')] });
        return;
      }
      characterCard = payload.normalized;
      const W = window.__WIRING__;
      if (W && typeof W.startGame === 'function') { W.startGame(false, characterCard); return; }
      api('/start', { method: 'POST', body: { module_index: 0, force_new: false, character_card: characterCard } })
        .then((startRes) => {
          if (startRes.status === 409) {   // 有可继续存档：确认后覆盖
            openDialog({
              title: '开始新游戏',
              paragraphs: ['检测到未完成的存档。开始新游戏会覆盖当前进度，是否继续？'],
              actions: [
                { label: '取消' },
                { label: '确认覆盖', onSelect: () => { startWithCardForce(characterCard); } }
              ]
            });
            return;
          }
          if (!startRes.ok) {
            const payload = startRes.data && typeof startRes.data === 'object' ? startRes.data : {};
            openDialog({ title: '开始游戏', paragraphs: [String(payload.error || ('开始失败（HTTP ' + startRes.status + '）'))] });
            return;
          }
          setView('game');   // wiring 的 setView 钩子拉 /state 接管游戏页
        });
    });
  }

  function startWithCardForce(card) {
    api('/start', { method: 'POST', body: { module_index: 0, force_new: true, character_card: card } })
      .then((startRes) => {
        if (!startRes.ok) {
          const payload = startRes.data && typeof startRes.data === 'object' ? startRes.data : {};
          openDialog({ title: '开始游戏', paragraphs: [String(payload.error || ('开始失败（HTTP ' + startRes.status + '）'))] });
          return;
        }
        setView('game');
      });
  }

  // -------------------------------------------------------------------------
  // §2 个人信息页（profile）：整页覆盖视图。头部与总览数据来自 GET /state
  // （§6 profileState，同源 cookie 会话）；接口不可达/未开局时保留 spec 占位。
  // -------------------------------------------------------------------------
  const profileDynamic = make('div', 'pv-group');
  profileDynamic.addEventListener('click', onProfileDetailClick);
  let activeTab = 'overview';
  let profileState = null;             // 最近一次 /state（null = 用 spec 占位）
  const profileSlots = {};             // 头部文本槽 id → 文字节点
  let profileNameRow = null;           // 姓名行节点(对局中隐藏羽毛笔、不可点)

  function buildProfile() {
    const spec = specs.profile;
    const canvasWidth = spec.canvas.width;

    // z0 相框镂空下方的立绘/头像：暂无图（wiring notes：无图时留空，框体本身完整）
    const portrait = make('div', 'pv-layer pv-portrait');
    box(portrait, spec.baseLayers.portraitBehindFrame);
    portrait.style.zIndex = spec.baseLayers.portraitBehindFrame.zIndex || 0;
    portrait.setAttribute('aria-hidden', 'true');
    profileView.append(portrait);

    const baseFrame = spec.baseLayers.mainBaseFrame;
    layer(profileView, 'profile', baseFrame.asset, baseFrame, { zIndex: baseFrame.zIndex || 1, fit: 'cover' });

    const header = spec.persistentHeaderAndProfile;
    for (const item of header.decor) {
      layer(profileView, 'profile', item.asset, item, { zIndex: item.zIndex }).setAttribute('aria-hidden', 'true');
    }

    for (const item of header.elements) {
      if (item.id === 'profile_quill') continue;   // 羽毛笔改挂到姓名行(姓名右侧),见下
      if (item.id === 'close_btn_bg') {
        const btn = canvasButton(profileView, item, {
          pack: 'profile', label: '关闭个人信息', zIndex: item.zIndex, className: 'pv-shadow'
        });
        btn.addEventListener('click', () => {
          if (cardPreview) { exitCardPreview(); setView('home'); return; }
          setView('game');
        });
        continue;
      }
      layer(profileView, 'profile', item.asset, item, { zIndex: item.zIndex }).setAttribute('aria-hidden', 'true');
    }

    // 常驻头部文本：文字节点存到 profileSlots，refreshProfileState() 填真实值。
    // 槽包在 inset:0 的中间容器里：坐标不变，但不在 #view-profile > .pv-text
    // 直接子级列表中，wiring.js 的 renderProfile 按 Index 覆写时找不到这些槽，
    // 不会把阵营/简介清空（真实数据由本文件 §6 填）。
    const headerHost = make('div', 'pv-group');
    profileView.append(headerHost);
    for (const id of Object.keys(header.textSlots)) {
      if (id === 'characterName') continue;   // 姓名单独组装(右侧带编辑羽毛笔),见下
      const slot = header.textSlots[id];
      // 真实姓名/职业常比 spec 占位长（「陈旧」两字）：这些槽适当加宽防截断
      const widen = { characterName: 18, jobValueText: 16, factionValueText: 16, statusValueText: 20 };
      const slotBox = widen[id] ? Object.assign({}, slot, { widthPct: widen[id] }) : slot;
      profileSlots[id] = text(headerHost, slotBox, {
        fontSizePx: PROFILE_HEADER_FONT[id] || 30,
        color: PROFILE_HEADER_COLOR,
        canvasWidth,
        zIndex: 4,
        wrap: id === 'introBio'
      });
    }

    // 左侧五标签：当前标签叠 tab_glow_mask_rgba（方式 A：rgba 直叠）。
    // tab 文字也收进容器：#view-profile 下不残留任何直接 .pv-text 子级，
    // wiring.renderProfile 按 index 覆写 profileSlot() 找不到目标 → 全部 no-op，
    // profile 文本一律由本文件管理（真实数据），杜绝错位覆写。
    // 姓名行(2026-11-28):姓名文本 + 右侧编辑羽毛笔,整行可点开编辑弹窗。
    // 框左端同 spec,右端放宽到 PROFILE_NAME_ROW_WIDTH;flex 让羽毛笔紧贴姓名右侧,
    // 姓名过长时 flex 先收窄、fitText 再缩字号 —— 不裁字、不压到笔上。
    const nameSlot = header.textSlots.characterName;
    const nameRow = make('button', 'pv-btn pv-name-row');
    nameRow.type = 'button';
    nameRow.setAttribute('aria-label', '编辑姓名与背景');
    box(nameRow, Object.assign({}, nameSlot, { widthPct: PROFILE_NAME_ROW_WIDTH }));
    nameRow.style.zIndex = 5;
    const nameText = make('span', 'pv-text pv-name-text');
    nameText.style.fontSize = cqw(PROFILE_HEADER_FONT.characterName, canvasWidth);
    nameText.style.color = PROFILE_HEADER_COLOR;
    nameText.textContent = nameSlot.defaultText;
    nameRow.append(nameText);
    profileSlots.characterName = nameText;
    const quillSlot = header.elements.find((item) => item.id === 'profile_quill');
    if (quillSlot) {
      const quillUrl = assetUrl('profile', quillSlot.asset);
      const quill = make('span', 'pv-layer pv-quill-edit');
      quill.style.backgroundImage = 'url("' + quillUrl + '")';
      quill.dataset.asset = quillUrl;
      quill.setAttribute('aria-hidden', 'true');
      nameRow.append(quill);
    }
    nameRow.addEventListener('click', openProfileEdit);
    profileNameRow = nameRow;
    headerHost.append(nameRow);

    const tabHost = make('div', 'pv-group');
    profileView.append(tabHost);
    // 底图上五张页签纸片的实测上下沿（%，从 user_base_yellow.webp 量出）。spec 的框按等距排，
    // 越往下越偏离纸片（线索/信息偏上约 1%），这里按实测纸片重新居中光效、图标与文字。
    const TAB_PAPER = { overview: [15.53, 21.92], skills: [24.37, 31.05], inventory: [32.76, 39.55],
      clues: [41.55, 48.93], info: [50.78, 57.47] };
    for (const tab of spec.navigationTabs) {
      const paper = TAB_PAPER[tab.id];
      let glowSpec = tab.activeGlowOverlay, iconSpec = tab.icon, labelSpec = tab.labelTextArea;
      if (paper) {
        const mid = (paper[0] + paper[1]) / 2;
        const glowH = glowSpec.heightPct * (paper[1] - paper[0]) / tab.paperBounds.heightPct;
        glowSpec = Object.assign({}, glowSpec, { topPct: mid - glowH / 2, heightPct: glowH });
        const gap = 0.55;
        const groupTop = mid - (iconSpec.heightPct + gap + labelSpec.heightPct) / 2;
        iconSpec = Object.assign({}, iconSpec, { topPct: groupTop });
        labelSpec = Object.assign({}, labelSpec, { topPct: groupTop + iconSpec.heightPct + gap });
      }
      const glow = layer(profileView, 'profile', glowSpec.asset, glowSpec, {
        zIndex: 3, className: 'pv-tab-glow'
      });
      glow.dataset.glowFor = tab.id;
      glow.setAttribute('aria-hidden', 'true');
      layer(profileView, 'profile', iconSpec.asset, iconSpec, { zIndex: 4 }).setAttribute('aria-hidden', 'true');
      text(tabHost, labelSpec, {
        fontSizePx: 26, color: PROFILE_HEADER_COLOR, align: 'center', canvasWidth, zIndex: 5, value: tab.label
      });
      const btn = canvasButton(profileView, tab.hitArea, { label: tab.label, zIndex: 6 });
      btn.dataset.tab = tab.id;
      btn.addEventListener('click', () => selectTab(tab.id));
    }

    profileView.append(profileDynamic);
    // wiring.js 可能把线索 / 物品行重写成纯 <p>:DOM 一变就重新标可点,
    // 只观察子节点增删(标记只改 class/属性),不会自激。
    new MutationObserver(decorateDetailRows).observe(profileDynamic, { childList: true, subtree: true });
    selectTab('overview');
    refreshProfileState();
  }

  // GET /state → profileState → 重涂头部与当前标签。失败保留现有内容（占位或旧值）
  function refreshProfileState() {
    if (cardPreview) { renderProfileHeader(); renderProfileContent(); return Promise.resolve(); }
    return api('/state').then((res) => {
      if (res.ok && res.data && typeof res.data === 'object' && res.data.game_started) {
        profileState = res.data;
      } else if (res.network || res.status === 400) {
        profileState = null;   // 未开局/无会话 → 回落 spec 占位
      }
      renderProfileHeader();
      renderProfileContent();
    });
  }

  const AVATAR_PROFS = ['detective', 'doctor', 'journalist', 'professor', 'private_bodyguard', 'antiquarian'];
  function avatarUrl(profession, sex) {
    const prof = AVATAR_PROFS.indexOf(profession) >= 0 ? profession : 'detective';
    return assetUrl('profile', 'assets/avatars/' + prof + '_' + (sex === '女' ? 'f' : 'm') + '.webp');
  }
  // 文字放不下就缩小字号，直到装进自己的框
  function fitText(node, minScale) {
    if (!node || !node.isConnected) return;
    node.style.fontSize = '';
    const base = parseFloat(getComputedStyle(node).fontSize) || 12;
    let size = base;
    const floor = base * (minScale || 0.6);
    while ((node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1) && size > floor) {
      size -= 0.5;
      node.style.fontSize = size + 'px';
    }
  }

  // 只有开局前的角色卡预览可编辑:对局中姓名行不可点、羽毛笔隐藏、姓名左对齐。
  function syncNameEditMode() {
    if (!profileNameRow) return;
    const editable = !!cardPreview;
    profileNameRow.classList.toggle('is-preview', editable);
    profileNameRow.setAttribute('aria-disabled', String(!editable));
    if (editable) profileNameRow.setAttribute('aria-label', '编辑姓名与背景');
    else profileNameRow.removeAttribute('aria-label');
  }

  function renderProfileHeader() {
    syncNameEditMode();
    const player = profileState && profileState.game_state && profileState.game_state.player
      ? profileState.game_state.player : null;
    if (!player) {   // 无数据：恢复 spec 默认占位
      for (const id of Object.keys(profileSlots)) {
        const slot = specs.profile.persistentHeaderAndProfile.textSlots[id];
        if (profileSlots[id] && slot) profileSlots[id].textContent = slot.defaultText;
      }
      return;
    }
    const setSlot = (id, value) => {
      if (profileSlots[id] && value !== null && value !== undefined && String(value).trim()) {
        profileSlots[id].textContent = String(value).trim();
      }
    };
    setSlot('characterName', player.name);
    setSlot('jobValueText', player.profession_name || player.profession);
    if (cardPreview) {
      setSlot('factionTagText', '年龄');
      setSlot('factionValueText', [cardPreview.age ? cardPreview.age + ' 岁' : '', cardPreview.sex].filter(Boolean).join(' · '));
      setSlot('statusTagText', '出身');
      setSlot('statusValueText', cardPreview.birthplace || cardPreview.residence || '—');
    } else {
      setSlot('factionTagText', '阵营');
      setSlot('statusTagText', '状态');
      setSlot('factionValueText', '调查者');
      setSlot('statusValueText', deriveProfileStatus(player));
    }
    // 简介与编辑弹窗同源:游戏中服务端只改 character_card(player 是开局快照),
    // 若读 player.background,编辑保存后的新简介不会在头部出现。
    setSlot('introBio', profileEditSource().background.personal_description);
    const portrait = profileView.querySelector('.pv-portrait');
    if (portrait) {
      const card = cardPreview || {};
      portrait.style.backgroundImage = 'url("' + avatarUrl(card.profession || player.profession, card.sex || player.sex) + '")';
    }
    requestAnimationFrame(() => Object.keys(profileSlots).forEach((id) => {
      // 姓名槽最长 20 字:允许缩得更小,保证不裁字;简介固定两行截断(见 CSS),
      // 字号保持 spec 值不缩,避免长背景被压成小字。
      const minScale = id === 'characterName' ? 0.34 : id === 'introBio' ? 1 : 0.6;
      fitText(profileSlots[id], minScale);
    }));
  }

  // 状态行：hp/san 比例 → 正常/受伤/重伤/倒下/失常（与旧前端口径一致）
  function deriveProfileStatus(player) {
    const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
    const hp = num(player.hp); const hpMax = num(player.hp_max);
    const san = num(player.san);
    if (hp !== null && hpMax !== null && hpMax > 0) {
      if (hp <= 0) return '倒下';
      if (hp < hpMax * 0.34) return '重伤';
      if (hp < hpMax) return '受伤';
    }
    if (san !== null && san <= 0) return '失常';
    return '正常';
  }

  function selectTab(id) {
    activeTab = id;
    for (const glow of profileView.querySelectorAll('[data-glow-for]')) {
      glow.classList.toggle('is-active', glow.dataset.glowFor === id);
    }
    for (const btn of profileView.querySelectorAll('[data-tab]')) {
      btn.setAttribute('aria-current', String(btn.dataset.tab === id));
    }
    renderProfileContent();
  }

  function renderProfileContent() {
    const spec = specs.profile;
    const canvasWidth = spec.canvas.width;
    profileDynamic.replaceChildren();

    // 总览 = spec 的四区（数据来自 profileState，无则占位）
    if (activeTab === 'overview') {
      renderOverview(spec, canvasWidth);
      decorateDetailRows();
      return;
    }

    // 其余四标签 = largePanelTemplate（panel_large + ribbon 标题 + 安全区真实数据）
    const tpl = spec.tabViews.largePanelTemplate;
    panelLayer(profileDynamic, tpl.panelFrame.asset, tpl.panelFrame, { zIndex: tpl.panelFrame.zIndex, canvas: spec.canvas });
    layer(profileDynamic, 'profile', tpl.sectionRibbon.asset, tpl.sectionRibbon, { zIndex: tpl.sectionRibbon.zIndex });
    text(profileDynamic, tpl.sectionTitleSlot, {
      value: tabLabelOf(activeTab),
      fontSizePx: 28,
      color: PROFILE_RIBBON_TEXT_COLOR,
      canvasWidth,
      zIndex: 4
    });
    const inner = make('div', 'pv-large-inner pv-scroll');
    box(inner, tpl.safeInnerContentArea);
    const lines = largeTabLines(activeTab);
    const withIcons = (activeTab === 'skills' || activeTab === 'inventory') && lines.length && !/^（/.test(lines[0]);
    if (withIcons) inner.classList.add('pv-icon-list');
    // 线索大面板:每行左侧线索名、右侧一句话概要(概要取 game_state.catalog;没有就只留名字)
    const clueLines = activeTab === 'clues' && !cardPreview;
    for (const line of lines.length ? lines : [PROFILE_LARGE_PLACEHOLDER]) {
      const p = make('p');
      const summary = clueLines ? clueSummaryOf(line) : '';
      if (summary) {
        p.classList.add('pv-clue-line');
        const nameEl = make('span', 'pv-clue-line-name');
        nameEl.textContent = line;
        const sumEl = make('span', 'pv-clue-line-summary');
        sumEl.textContent = summary;
        sumEl.style.color = PROFILE_SUMMARY_COLOR;
        p.append(nameEl, sumEl);
      } else if (withIcons) {
        const name = activeTab === 'skills' ? line.replace(/\s+\d+$/, '') : line;
        const img = make('img', 'pv-list-icon');
        img.src = activeTab === 'skills' ? skillIconUrl(name) : itemIconUrl(name);
        img.alt = '';
        const label = make('span', 'pv-list-name');
        label.textContent = name;
        p.append(img, label);
        if (activeTab === 'skills') {
          const value = make('span', 'pv-list-value');
          value.textContent = line.slice(name.length).trim();
          p.append(value);
        }
      } else {
        p.textContent = line;
      }
      inner.append(p);
    }
    profileDynamic.append(inner);
    decorateDetailRows();
  }

  // 技能 / 持有物图标（2026-11-28 出图）：按名称关键字匹配，对不上的用通用图标
  const SKILL_ICON_RULES = [
    ['侦查', 'spot'], ['聆听', 'listen'], ['图书馆', 'library'], ['教育', 'education'],
    ['心理学', 'psychology'], ['说服', 'persuade'], ['话术', 'fasttalk'], ['魅惑', 'charm'],
    ['恐吓', 'intimidate'], ['潜行', 'stealth'], ['斗殴', 'brawl'], ['格斗', 'brawl'],
    ['闪避', 'dodge'], ['驾驶', 'drive'], ['急救', 'firstaid'], ['医学', 'medicine'],
    ['历史', 'history'], ['母语', 'language'], ['外语', 'language'], ['语言', 'language'],
    ['法律', 'law'], ['操作', 'operate'], ['机械', 'operate'], ['攀爬', 'climb'],
    ['跳跃', 'jump'], ['神秘学', 'occult'], ['克苏鲁', 'occult'], ['投掷', 'throw']
  ];
  const ITEM_ICON_RULES = [
    ['皮面笔记本', 'notebook'], ['处方', 'prescription'], ['记事本', 'pocketbook'], ['笔记本', 'notebook'],
    ['钢笔', 'pen'], ['怀表', 'watch'], ['口袋表', 'watch'], ['手表', 'watch'], ['手电', 'flashlight'],
    ['驾驶证', 'license'], ['听诊器', 'stethoscope'], ['急救包', 'firstaid'], ['纱布', 'gauze'],
    ['绷带', 'gauze'], ['相机', 'camera'], ['记者证', 'pressbadge'], ['眼镜', 'glasses'],
    ['书', 'oldbook'], ['鉴定手套', 'cottongloves'], ['手套', 'workgloves'], ['棍', 'club'],
    ['放大镜', 'magnifier'], ['刀', 'knife'], ['打火机', 'lighter'], ['火柴', 'lighter'], ['药', 'bottle']
  ];
  function iconFor(rules, name, prefix) {
    const text = String(name || '');
    const hit = rules.find(([key]) => text.includes(key));
    return 'assets/' + (prefix === 'skill' ? 'skills/skill_' : 'items/item_') + (hit ? hit[1] : 'generic') + '.webp';
  }
  function skillIconUrl(name) { return assetUrl('profile', iconFor(SKILL_ICON_RULES, name, 'skill')); }
  function itemIconUrl(name) { return assetUrl('profile', iconFor(ITEM_ICON_RULES, name, 'item')); }

  // 大面板四标签的行数据（取自 profileState；空数组 → 调用方回落占位行）
  function largeTabLines(tab) {
    const state = profileState && profileState.game_state ? profileState.game_state : null;
    const player = state ? state.player : null;
    const lines = [];
    if (tab === 'skills' && player && player.skills && typeof player.skills === 'object') {
      Object.entries(player.skills)
        .filter(([, value]) => typeof value === 'number' && isFinite(value))
        .sort((a, b) => b[1] - a[1])
        .forEach(([name, value]) => lines.push(name + ' ' + value));
    } else if (tab === 'inventory' && player && Array.isArray(player.inventory)) {
      player.inventory.length
        ? player.inventory.forEach((item) => lines.push(String(item)))
        : lines.push('（没有持有物品）');
    } else if (tab === 'clues' && cardPreview) {
      BG_LABELS.forEach(([key, label]) => {
        const v = cardPreview.background && cardPreview.background[key];
        if (v) lines.push(label + '：' + v);
      });
    } else if (tab === 'clues' && state && state.world_state && Array.isArray(state.world_state.clues_found)) {
      state.world_state.clues_found.length
        ? state.world_state.clues_found.forEach((clue) => lines.push(String(clue)))
        : lines.push('尚未发现线索');
    } else if (tab === 'info' && player) {
      const location = profileState.map_data && profileState.map_data.current_location;
      const locEntry = location && profileState.map_data.locations
        ? profileState.map_data.locations[location] : null;
      const hereName = locEntry && locEntry.display_name && locEntry.display_name !== '?'
        ? locEntry.display_name : (location || '');
      const card = cardPreview || {};
      [
        ['姓名', player.name],
        ['性别', card.sex || player.sex],
        ['年龄', card.age || player.age],
        ['职业', player.profession_name || player.profession],
        ['年代', ERA_NAMES[card.era] || card.era_custom || ''],
        ['出生地', card.birthplace || player.birthplace],
        ['居住地', card.residence || player.residence],
        ['状态', cardPreview ? '' : deriveProfileStatus(player)],
        ['地点', cardPreview ? '' : hereName]
      ].forEach(([label, value]) => {
        if (value !== undefined && value !== null && String(value).trim()) lines.push(label + '：' + value);
      });
      const attrs = (cardPreview && cardPreview.attributes) || player.attributes || {};
      const attrLine = ATTR_ORDER.filter(([k]) => attrs[k]).map(([k, n]) => n + ' ' + attrs[k]).join('　');
      if (attrLine) lines.push('属性：' + attrLine);
    }
    return lines;
  }

  function tabLabelOf(id) {
    if (id === 'clues' && cardPreview) return '背景';
    const found = specs.profile.navigationTabs.find((tab) => tab.id === id);
    return found ? found.label : '';
  }

  function renderOverview(spec, canvasWidth) {
    const state = profileState && profileState.game_state ? profileState.game_state : null;
    const player = state ? state.player : null;
    const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
    const ratio = (cur, max) => {
      const c = num(cur); const m = num(max);
      if (c === null && m === null) return null;
      if (c === null) return String(m);
      if (m === null) return String(c);
      return c + '/' + m;
    };
    // 核心四格：HP/SAN/MP/幸运（主控 2026-11-27 定：attributes 为空也显示这四项）
    const core = [
      ratio(player && player.san, player && player.san_max),
      ratio(player && player.hp, player && player.hp_max),
      ratio(player && player.mp, player && player.mp_max),
      num(player && player.luck) !== null ? String(player.luck) : null
    ];
    const skillList = player && player.skills && typeof player.skills === 'object'
      ? Object.entries(player.skills)
        .filter(([, value]) => typeof value === 'number' && isFinite(value))
        .sort((a, b) => b[1] - a[1])
      : [];
    const inventory = player && Array.isArray(player.inventory) ? player.inventory : [];
    const clues = state && state.world_state && Array.isArray(state.world_state.clues_found)
      ? state.world_state.clues_found.filter((item) => typeof item === 'string' && item) : [];

    let panels = spec.tabViews.overview.panels;
    if (cardPreview) {
      // 角色卡：属性（八项 + 衍生）→ 主要技能 → 持有物 → 操作钮
      renderCardAttributes(spec, cardPreview);
      const byId = Object.fromEntries(panels.map((p) => [p.id, p]));
      panels = [shiftDeep(byId.main_skills, 6.7), shiftDeep(byId.inventory_preview, 6.8)];
      renderCardActions({ leftPct: 20.4, topPct: 75.6, widthPct: 72.3, heightPct: 9 });
    }
    for (const panel of panels) {
      panelLayer(profileDynamic, panel.panelFrame.asset, panel.panelFrame, { zIndex: panel.panelFrame.zIndex, canvas: spec.canvas });
      layer(profileDynamic, 'profile', panel.sectionRibbon.asset, panel.sectionRibbon, { zIndex: panel.sectionRibbon.zIndex });
      text(profileDynamic, panel.sectionTitleSlot, {
        fontSizePx: 26, color: PROFILE_RIBBON_TEXT_COLOR, canvasWidth, zIndex: 4,
        value: panel.sectionTitleSlot.defaultText
      });

      if (panel.moreButtonArea) addMoreButton(panel);

      // 核心属性四格 / 主要技能三格：真实值，缺数据保留「--」占位
      for (const [itemIndex, item] of (panel.items || []).entries()) {
        if (item.icon) {
          layer(profileDynamic, 'profile', item.icon.asset, item.icon, { zIndex: item.icon.zIndex })
            .setAttribute('aria-hidden', 'true');
        }
        if (item.textArea) {
          const value = panel.id === 'core_attributes' ? core[itemIndex] : null;
          profileDynamic.append(cell(item.textArea, item.label,
            value !== null && value !== undefined ? value : PROFILE_VALUE_PLACEHOLDER));
        }
      }

      // 持有物四格：文字标签为主（真实物品名）；包内示例物品图只在与实物对得上时
      // 才展示（绝不用与实物不符的样例图冒充）；技能三格：图标 + 真实数值
      for (const [slotIndex, slot] of (panel.slots || []).entries()) {
        if (slot.slotFrame) {
          layer(profileDynamic, 'profile', slot.slotFrame.asset, slot.slotFrame, { zIndex: slot.slotFrame.zIndex });
        }
        if (slot.itemImage) {
          const name = inventory[slotIndex];
          if (!name) continue;   // 该格没有真实物品：留空格子，不放样例图
          // 每件物品都有图：按名称匹配专属图标，对不上的用通用皮袋图标
          {
            const imageSpec = Object.assign({}, slot.itemImage, { asset: iconFor(ITEM_ICON_RULES, name, 'item') });
            const image = layer(profileDynamic, 'profile', imageSpec.asset, imageSpec, { zIndex: imageSpec.zIndex });
            image.classList.add('pv-item-image');
            image.setAttribute('role', 'img');
            image.setAttribute('aria-label', name);
            image.title = name;
          }
          // 物品名文字标签（贴图或不贴图都显示，主控要求以文字为准）
          profileDynamic.append(itemLabel(slot.slotFrame, name));
          continue;
        }
        const skill = panel.id === 'main_skills' ? skillList[slotIndex] : null;
        // 技能格的示例图标（放大镜/书/说话）对不上真实技能，有真实技能时改为直接写技能名
        if (slot.icon && !skill) {
          layer(profileDynamic, 'profile', slot.icon.asset, slot.icon, { zIndex: slot.icon.zIndex })
            .setAttribute('aria-hidden', 'true');
        }
        if (skill && slot.slotFrame) {
          // 整格排版：图标在上，技能名与数值在下，整体在格内居中
          const node = cell(slot.slotFrame, skill[0], String(skill[1]));
          node.classList.add('pv-skill-cell');
          const img = make('img', 'pv-skill-icon');
          img.src = skillIconUrl(skill[0]);
          img.alt = '';
          const nameEl = make('span', 'pv-cell-label');
          nameEl.textContent = skill[0];
          node.prepend(img, nameEl);
          profileDynamic.append(node);
        } else if (slot.textArea) {
          profileDynamic.append(cell(slot.textArea, slot.label, PROFILE_VALUE_PLACEHOLDER));
        }
      }

      // 线索三行：真实线索；空时明确显示「尚未发现线索」（主控 2026-11-27 定）
      for (const [index, row] of (panel.rows || []).entries()) {
        const clueText = clues.length
          ? (clues[index] || '')
          : (index === 0 ? '尚未发现线索' : '');
        if (!clueText) continue;   // 线索不足三条：多出的行留空，不放占位
        layer(profileDynamic, 'profile', row.bulletIcon.asset, row.bulletIcon, { zIndex: row.bulletIcon.zIndex })
          .setAttribute('aria-hidden', 'true');
        // 线索名在左、一句话概要在右(概要缺失则只显示线索名);整行单行省略
        const area = row.textArea;
        const summary = clueSummaryOf(clueText);
        clueRowText(profileDynamic, area, clueText, summary, 24, canvasWidth);
      }
    }
  }

  // 小暗色格子里的占位数值：位置取 spec 的 textArea，不另造坐标；
  // 名称（理智/调查…）已由 spec 的图标表达，文字槽只放数值，名称走 aria-label。
  function cell(textArea, label, value) {
    const node = make('div', 'pv-cell');
    box(node, textArea);
    node.setAttribute('aria-label', (label || '') + '：' + value);
    const valueEl = make('span', 'pv-cell-value');
    valueEl.textContent = value;
    node.append(valueEl);
    return node;
  }

  // 持有物格里的物品名标签：以格子框（slotFrame）底部为基准，居中一行小字。
  // 不引入新坐标体系：直接用 slotFrame 的百分比框算出底部条带。
  function itemLabel(slotFrame, name) {
    const node = make('div', 'pv-item-label');
    node.style.left = slotFrame.leftPct + '%';
    node.style.top = (slotFrame.topPct + slotFrame.heightPct - 2.6) + '%';
    node.style.width = slotFrame.widthPct + '%';
    node.style.height = '2.6%';
    node.style.zIndex = 5;
    node.textContent = name;
    return node;
  }

  // 「更多」：文案 + 箭头（spec 的 moreButtonArea / moreArrowIcon），点了切到对应标签
  function addMoreButton(panel) {
    const target = panel.id === 'main_skills' ? 'skills'
      : panel.id === 'inventory_preview' ? 'inventory' : 'clues';
    // 点击区放大：覆盖「更多 + 箭头」并向四周外扩（原框只有 1.8% 高，手机上很难点中）
    const m = panel.moreButtonArea, ar = panel.moreArrowIcon;
    const hit = { leftPct: m.leftPct - 2.5, topPct: m.topPct - 1.2,
      widthPct: (ar.leftPct + ar.widthPct) - m.leftPct + 4.5, heightPct: m.heightPct + 2.6 };
    const btn = canvasButton(profileDynamic, hit, {
      label: '更多' + tabLabelOf(target), zIndex: 6
    });
    btn.classList.add('pv-more-hit');
    btn.addEventListener('click', () => selectTab(target));
    const label = make('span', 'pv-more-label');
    label.textContent = panel.moreButtonArea.defaultText;
    label.style.display = 'none';
    text(profileDynamic, m, { value: m.defaultText, fontSizePx: 22, color: '#D8BE94', zIndex: 5 });
    layer(profileDynamic, 'profile', panel.moreArrowIcon.asset, panel.moreArrowIcon, {
      zIndex: panel.moreArrowIcon.zIndex
    }).setAttribute('aria-hidden', 'true');
  }

  // -------------------------------------------------------------------------
  // §3 游戏页接线（仅限三处，不改游戏页布局与 mapping 渲染）
  // -------------------------------------------------------------------------
  // 人像 → 个人信息页；齿轮 → 设置弹窗；月亮保持禁用占位。
  // app.js 生成的三颗图标默认 disabled，这里只对前两颗解除禁用并挂点击，月亮不动。
  function wireGameHeader() {
    const person = document.getElementById('icon-person');
    const gear = document.getElementById('icon-gear');
    const moon = document.getElementById('icon-moon');
    if (moon) { // 月亮：保持禁用占位，只补一条说明文案
      moon.disabled = true;
      moon.title = '月相（占位，尚未接入）';
    }
    if (person) {
      person.disabled = false;
      person.title = '个人信息';
      person.setAttribute('aria-label', '个人信息');
      person.addEventListener('click', () => setView('profile'));
    }
    if (gear) {
      gear.disabled = false;
      gear.title = '设置';
      gear.setAttribute('aria-label', '设置');
      gear.addEventListener('click', openSettings);
    }
  }

  // 首次进入游戏页弹一次玩法说明；看过后写 localStorage seen-howto=1，不再自动弹
  function howtoShown() {
    return lsGet(HOWTO_KEY) === '1';
  }

  // 首次进入：先一张简短的玩法与次数说明，关掉后进入暗幕高亮引导（tutorial.js）
  function showHowTo() {
    if (activeDialog) return;
    lsSet(HOWTO_KEY, '1');
    openDialog({
      title: '玩法说明',
      paragraphs: HOWTO_PARAGRAPHS,
      onClose: () => { setTimeout(() => { if (window.Tutorial) window.Tutorial.start(); }, 250); }
    });
  }

  // -------------------------------------------------------------------------
  // 启动
  // -------------------------------------------------------------------------
  buildHome();
  buildOAuthRow();
  buildSettings();
  buildProfile();
  wireGameHeader();
  setView('home'); // 打开即见主页；游戏页改为点「开始游戏」后进入
  refreshSaveState();          // 立即按存档情况点亮/灰置继续按钮
  scheduleSavePolling();

  // -------------------------------------------------------------------------
  // 按钮联动（2026-11-28）：按钮底图、图标、文字是三个独立图层，以前只有底图在动。
  // 这里把「中心落在按钮框内」的同级图层认作按钮内容，悬停/按下时一起位移、缩放，
  // 缩放中心统一取按钮中心；并把「图标 + 文字」作为一个整体在按钮里水平居中。
  // -------------------------------------------------------------------------
  const btnContent = new WeakMap();
  function pctBox(el) {
    const st = el.style;
    const v = (x) => (String(x).endsWith('%') ? parseFloat(x) : NaN);
    const b = { l: v(st.left), t: v(st.top), w: v(st.width), h: v(st.height) };
    return [b.l, b.t, b.w, b.h].every(isFinite) ? b : null;
  }
  function contentOf(btn) {
    if (btnContent.has(btn)) return btnContent.get(btn);
    const box = pctBox(btn), list = [];
    if (btn.dataset.tab) { btnContent.set(btn, list); return list; }   // 页签纸片画在底图上，不跟动
    const parent = btn.parentElement;
    if (box && parent) {
      const scope = parent.classList.contains('pv-group') && parent !== profileDynamic ? parent : parent;
      for (const el of scope.children) {
        if (el === btn || el.classList.contains('pv-btn') || !(el.classList.contains('pv-layer') || el.classList.contains('pv-text'))) continue;
        const b = pctBox(el);
        if (!b) continue;
        const cx = b.l + b.w / 2, cy = b.t + b.h / 2;
        if (cx > box.l && cx < box.l + box.w && cy > box.t && cy < box.t + box.h && b.w * b.h < box.w * box.h) {
          el.style.transformOrigin = ((box.l + box.w / 2 - b.l) / b.w * 100) + '% ' + ((box.t + box.h / 2 - b.t) / b.h * 100) + '%';
          el.classList.add('pv-btn-content');
          list.push(el);
        }
      }
    }
    btnContent.set(btn, list);
    return list;
  }
  // 统一按钮反馈：所有可点的东西（主页卡片、弹窗按钮、设置开关、游戏页右上图标、
  // 发送钮、地图节点）都走同一套 is-hover / is-press 状态，样式见 pages.css「按钮动效」
  const BTN_SELECTOR = '.pv-btn, .header-icon, #send-button, #map-inner .node, .pv-card-btn, .pv-api-btn';
  function feedbackTarget(btn) {
    // 右上角图标是羊皮小牌上的一张图：让整块牌子动（图标是它的子元素，会跟着走）
    return btn.classList.contains('header-icon') && btn.parentElement ? btn.parentElement : btn;
  }
  function setBtnState(btn, cls, on) {
    if (on && (btn.disabled || btn.classList.contains('unreachable') || btn.getAttribute('aria-disabled') === 'true' && !btn.classList.contains('pv-btn'))) return;
    const target = feedbackTarget(btn);
    if (!target.classList.contains('fx-btn')) {
      // 墨迹沿按钮自己的形状洇开：用按钮底图当遮罩（开始游戏这类宽按钮不再出现方块）
      const bg = getComputedStyle(target).backgroundImage;
      if (bg && bg !== 'none') target.style.setProperty('--fx-mask', bg.split(/,\s*(?=url\()/)[0]);
    }
    target.classList.add('fx-btn');
    target.classList.toggle(cls, on);
    if (btn.classList.contains('pv-btn')) contentOf(btn).forEach((el) => el.classList.toggle(cls, on));
  }
  const closestBtn = (node) => (node && node.closest ? node.closest(BTN_SELECTOR) : null);
  screen.addEventListener('pointerover', (e) => { const b = closestBtn(e.target); if (b && e.pointerType !== 'touch') setBtnState(b, 'is-hover', true); });
  screen.addEventListener('pointerout', (e) => {
    const b = closestBtn(e.target);
    if (b && !b.contains(e.relatedTarget)) { setBtnState(b, 'is-hover', false); setBtnState(b, 'is-press', false); }
  });
  screen.addEventListener('pointerdown', (e) => {
    const b = closestBtn(e.target);
    if (!b) return;
    setBtnState(b, 'is-press', true);
    if (!b.disabled && window.Sfx) window.Sfx.play('ui_tap', { volume: 0.55 });
  });
  ['pointerup', 'pointercancel'].forEach((type) => screen.addEventListener(type, () => {
    screen.querySelectorAll('.is-press').forEach((el) => el.classList.remove('is-press'));
    if (type === 'pointerup') screen.querySelectorAll('.is-hover').forEach((el) => {
      // 触屏没有悬停：按完就清掉
      if (!matchMedia('(hover: hover)').matches) el.classList.remove('is-hover');
    });
  }));

  // 主页入场：卡片从黑暗里依次浮现（每次回到主页都重播）
  function playHomeEntrance() {
    const groups = Array.from(homeView.querySelectorAll(':scope > .pv-group'));
    groups.forEach((g, i) => {
      g.classList.remove('fx-enter');
      g.style.setProperty('--fx-i', i);
      void g.offsetWidth;
      g.classList.add('fx-enter');
    });
  }
  window.addEventListener('tcoai:revealed', playHomeEntrance);

  // 图标 + 文字整体居中：量出文字真实宽度，与图标并排后放到按钮正中
  function centerButtonContent(btn) {
    if (btn.dataset.noCenter) return;
    const items = contentOf(btn);
    const icon = items.find((el) => el.classList.contains('pv-layer'));
    const label = items.find((el) => el.classList.contains('pv-text'));
    if (!icon || !label || items.length !== 2) return;
    const host = btn.parentElement.getBoundingClientRect();
    if (!host.width) return;
    const range = document.createRange();
    range.selectNodeContents(label);
    const textW = range.getBoundingClientRect().width / host.width * 100;
    if (!textW) return;
    const box = pctBox(btn), ib = pctBox(icon);
    const gap = ib.w * 0.25;
    const total = ib.w + gap + textW;
    const start = box.l + (box.w - total) / 2;
    icon.style.left = start + '%';
    label.style.left = (start + ib.w + gap) + '%';
    label.style.width = (textW + 1) + '%';
    label.style.textAlign = 'left';
    label.style.justifyContent = 'flex-start';
    btnContent.delete(btn);   // 位置变了，重算缩放中心
  }
  function centerAllButtons(root) {
    (root || screen).querySelectorAll('.pv-btn').forEach(centerButtonContent);
  }
  const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  fontsReady.then(() => requestAnimationFrame(() => centerAllButtons(homeView)));

  // 供联调/自检复用（不参与渲染逻辑）
  window.__PAGES__ = {
    setView, openSettings, closeSettings, openDialog, closeDialog, settingsState,
    refreshSaveState, openCharacterCard, refreshProfileState, buildOAuthRow, ensureCard, itemIconUrl,
    openProfileEdit, warmOverlays
  };
  // 供结局弹窗等外部入口直接打开「自定义模型接口」设置（追加任务 A）
  window.tcoaiOpenCustomApi = () => { openSettings(); openSettingsPage('custom-api'); };

})();
