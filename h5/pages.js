/*
 * 三页拼装：主页（home）/ 设置弹窗（settings overlay）/ 个人信息页（profile）
 * —— 单页宿主上的叠加视图，与既有游戏页共用同一个 9:16 stage。
 *
 * 渲染方式沿用既有 mapping.json 模式：读 spec（运行时来自 index.html 内嵌的
 * application/json 数据块，file:// 下无需 fetch）→ 逐层贴图 → 文本槽填字。
 * 坐标一律取 spec 的 leftPct/topPct/widthPct/heightPct；素材一律 background-size:contain
 * 等比缩放，禁止非等比拉伸。本文件除首页登录状态行（fetch /oauth/status，见
 * agent_notes/oauth-design.md）外不接任何后端接口、不调 /trpg/api。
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
    '策划：待定稿',
    '程序：待定稿',
    '美术：待定稿',
    '名单待定稿'
  ];
  // TODO(定稿)：玩法说明三段文案（面向没玩过 CoC 跑团的评委/玩家）
  const HOWTO_PARAGRAPHS = [
    '这是一个由 AI 主持的文字跑团游戏。',
    '在输入框写下你想做的事并发送，主持人会推进剧情。',
    '行动有成功率，理智与生命会随剧情变化，小心行事。'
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
  // TODO(联调)：线索占位行
  const profileCluePlaceholder = (index) => '线索占位 ' + index + '（联调阶段接入）';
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

  const SETTINGS_KEY = 'ui-settings';  // 设置偏好 localStorage 键
  const SETTINGS_DEFAULTS = { music: true, sound: true, vibrate: false, reduceHorror: false };
  const TOGGLE_KEYS = {
    toggle_music: 'music',
    toggle_sound: 'sound',
    toggle_vibrate: 'vibrate',
    toggle_reduce_horror: 'reduceHorror'
  };
  const TOGGLE_LABELS = { music: '音乐', sound: '音效', vibrate: '震动', reduceHorror: '弱化恐怖' };
  const HOWTO_KEY = 'seen-howto';      // 玩法说明只弹一次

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
    'panel_core.png': { srcW: 1217, srcH: 256, slice: 40 },
    'panel_skills.png': { srcW: 1216, srcH: 569, slice: 45 },
    'panel_inventory.png': { srcW: 1622, srcH: 320, slice: 34 },
    'panel_clues.png': { srcW: 1624, srcH: 438, slice: 36 },
    'panel_large.png': { srcW: 1624, srcH: 1920, slice: 48 }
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
    screen.dataset.view = name;
    if (name === 'game' && !howtoShown()) showHowTo();
  }

  // -------------------------------------------------------------------------
  // §2 主页（home）：打开即见此页
  // -------------------------------------------------------------------------
  function buildHome() {
    const spec = specs.homepage;
    const canvasWidth = spec.canvas.width;
    // 标题已烘焙进 home_bg.png —— 不再叠标题文字
    const bgUrl = assetUrl('homepage', spec.background.asset);
    homeView.style.backgroundImage = 'url("' + bgUrl + '")';
    homeView.dataset.asset = bgUrl;

    // 背景视频：倒放往返版（正放+倒放，首尾同帧零跳帧）。挂机节奏（主开发者 2026-11-22 定）：
    // 播完一趟往返后停在静止帧休息 45–75 秒（随机），再播下一趟；不连续循环。
    // poster 与兜底 = 包内 home_bg.png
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
    video.src = assetUrl('homepage', 'idle-bg-pingpong.mp4');
    video.dataset.asset = video.src;
    // 浏览器不支持该编码（HEVC）时移掉视频层，露出 home_bg.png 兜底背景
    video.addEventListener('error', () => video.remove());
    homeView.append(video);
    const tryPlay = () => {
      const promise = video.play();
      if (promise && typeof promise.catch === 'function') promise.catch(() => {});
    };
    let restTimer = null;
    const scheduleRest = () => {
      if (restTimer) clearTimeout(restTimer);
      const restMs = 45000 + Math.random() * 30000; // 45–75 秒随机，避免节拍器感
      restTimer = setTimeout(() => {
        restTimer = null;
        if (document.hidden) { scheduleRest(); return; }
        try { video.currentTime = 0; } catch (e) {}
        tryPlay();
      }, restMs);
    };
    video.addEventListener('ended', scheduleRest);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && video.paused && !restTimer) scheduleRest();
    });
    video.addEventListener('loadeddata', tryPlay);
    tryPlay();

    // 开始游戏（大钮 + ACT 1 副标）
    const primary = spec.primaryButton;
    const startGroup = make('div', 'pv-group');
    homeView.append(startGroup);
    const startBtn = canvasButton(startGroup, primary.frame, {
      pack: 'homepage', label: primary.titleSlot.defaultText, zIndex: 1
    });
    startBtn.addEventListener('click', () => setView('game'));
    layer(startGroup, 'homepage', primary.icon.asset, primary.icon, { zIndex: 2 });
    text(startGroup, primary.titleSlot, {
      fontSizePx: HOME_FONT.start, color: HOME_COLOR.start, canvasWidth, zIndex: 3
    });
    text(startGroup, primary.subtitleSlot, {
      fontSizePx: HOME_FONT.act, color: HOME_COLOR.act, canvasWidth, zIndex: 3
    });

    // 继续游戏：演示态 = 无存档，按 spec 注记整体降透明禁用
    const secondary = spec.secondaryButton;
    const continueGroup = make('div', 'pv-group is-disabled');
    homeView.append(continueGroup);
    const continueBtn = canvasButton(continueGroup, secondary.frame, {
      pack: 'homepage',
      label: secondary.titleSlot.defaultText + '（演示态无存档，暂不可用）',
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
      layer(group, 'homepage', item.icon.asset, item.icon, { zIndex: 2 });
      text(group, item.labelSlot, {
        fontSizePx: HOME_FONT.menu, color: HOME_COLOR.menu, canvasWidth, zIndex: 3
      });
      btn.addEventListener('click', () => onMenuButton(item));
    }
  }

  function onMenuButton(item) {
    if (item.id === 'settings') { openSettings(); return; }
    if (item.id === 'credits') {
      // TODO(定稿)：制作人员名单 + 开源许可 / AI 使用披露
      openDialog({ title: item.label, paragraphs: CREDITS_PARAGRAPHS });
      return;
    }
    // 角色卡 / 模组 / 回顾：标题为按钮名，正文单行占位（联调阶段接入真功能）
    openDialog({ title: item.label, paragraphs: [PLACEHOLDER_LINE] });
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

    // 标题飘带（素材本身空白）+ 参数化标题文字
    const ribbon = settingsLayer('ribbon_settings_title');
    layer(node, 'settings', ribbon.asset, ribbon, { shadow: !!ribbon.shadow, zIndex: ZOFF + (ribbon.zIndex || 0) });
    text(node, ribbon, {
      value: opt.title || '',
      fontSizePx: DIALOG_TITLE_FONT,
      color: '#2B1D12',
      align: 'center',
      canvasWidth,
      zIndex: ZOFF + (ribbon.zIndex || 0) + 1
    });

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
        node.classList.remove('is-open');
        node.setAttribute('aria-hidden', 'true');
      } else {
        node.remove();
      }
      if (typeof opt.onClose === 'function') opt.onClose();
    }
    function open() {
      closed = false;
      node.classList.add('is-open');
      node.setAttribute('aria-hidden', 'false');
    }
    closeBtn.addEventListener('click', close);

    // 可选按钮行：复用 spec 的 btn_action_blank 操作钮坐标（1 个居中，2 个并排）
    const actions = opt.actions || [];
    if (actions.length) {
      const leftSlot = settingsLayer('btn_restart_bg');
      const rightSlot = settingsLayer('btn_home_bg');
      const slots = actions.length === 1
        ? [Object.assign({}, leftSlot, { leftPct: Math.round((100 - leftSlot.widthPct) / 2 * 1000) / 1000 })]
        : [leftSlot, rightSlot];
      actions.slice(0, 2).forEach((action, index) => {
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
    const frame = createModalFrame({
      className: 'pv-dialog',
      title: config.title,
      paragraphs: config.paragraphs,
      actions: config.actions,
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
    modalLayer.append(frame.node);
    activeDialog = frame;
    frame.open();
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
  }

  // 设置弹窗 = 通用弹窗框的第一个使用者：标题「设置」，正文容器整画布，
  // 里面按 spec 的 modalBounds 逐层摆开关/分隔/操作钮。
  const settingsFrame = createModalFrame({
    id: 'view-settings',
    title: specs.settings.textSlots[0].text, // spec 的 "设置" 标题
    bodyBox: FULL_STAGE_BOX,
    persistent: true,
    className: 'pv-settings'
  });
  modalLayer.append(settingsFrame.node);

  function buildSettings() {
    const spec = specs.settings;
    const canvasWidth = spec.canvas.width;
    const host = settingsFrame.body;

    for (const item of spec.layers) {
      // 底框/装饰/关闭钮已由通用弹窗框渲染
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
        host.append(btn);
        toggleNodes[key] = btn;
        toggleStates[key] = item.states || {};
        continue;
      }
      // 重新开始 → 通用弹窗二次确认壳（演示不执行重置）
      if (item.id === 'btn_restart_bg') {
        const btn = canvasButton(host, item, {
          pack: 'settings', label: '重新开始', zIndex: ZOFF + item.zIndex, className: 'pv-shadow'
        });
        btn.addEventListener('click', openRestartConfirm);
        continue;
      }
      // 回到主页 → 关弹窗并切回主页视图
      if (item.id === 'btn_home_bg') {
        const btn = canvasButton(host, item, {
          pack: 'settings', label: '回到主页', zIndex: ZOFF + item.zIndex, className: 'pv-shadow'
        });
        btn.addEventListener('click', () => { closeSettings(); setView('home'); });
        continue;
      }
      // 其余图层（装饰/分隔线/图标）静态叠加；icon_help_q 本单未要求接线，按装饰保留
      const node = layer(host, 'settings', item.asset, item, {
        shadow: !!item.shadow,
        zIndex: ZOFF + (item.zIndex || 0)
      });
      node.setAttribute('aria-hidden', 'true');
    }

    // 文本槽：四个开关名 + 两个操作钮名（标题由弹窗框负责）
    for (const slot of spec.textSlots) {
      if (slot.id === 'title') continue;
      text(host, slot, {
        fontSizePx: slot.fontSizePx, color: slot.color, canvasWidth, value: slot.text,
        zIndex: ZOFF + (slot.zIndex || 0)
      });
    }

    syncToggles();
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

  function openSettings() {
    settingsFrame.open();
  }

  function closeSettings() {
    settingsFrame.close();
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
  // §2 个人信息页（profile）：整页覆盖视图
  // -------------------------------------------------------------------------
  const profileDynamic = make('div', 'pv-group');
  let activeTab = 'overview';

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
      if (item.id === 'close_btn_bg') {
        const btn = canvasButton(profileView, item, {
          pack: 'profile', label: '关闭个人信息', zIndex: item.zIndex, className: 'pv-shadow'
        });
        btn.addEventListener('click', () => setView('game'));
        continue;
      }
      layer(profileView, 'profile', item.asset, item, { zIndex: item.zIndex }).setAttribute('aria-hidden', 'true');
    }

    // 常驻头部文本：全部用 spec 的 defaultText 占位
    for (const id of Object.keys(header.textSlots)) {
      const slot = header.textSlots[id];
      text(profileView, slot, {
        fontSizePx: PROFILE_HEADER_FONT[id] || 30,
        color: PROFILE_HEADER_COLOR,
        canvasWidth,
        zIndex: 4,
        wrap: id === 'introBio'
      });
    }

    // 左侧五标签：当前标签叠 tab_glow_mask_rgba（方式 A：rgba 直叠）
    for (const tab of spec.navigationTabs) {
      const glow = layer(profileView, 'profile', tab.activeGlowOverlay.asset, tab.activeGlowOverlay, {
        zIndex: 3, className: 'pv-tab-glow'
      });
      glow.dataset.glowFor = tab.id;
      glow.setAttribute('aria-hidden', 'true');
      layer(profileView, 'profile', tab.icon.asset, tab.icon, { zIndex: 4 }).setAttribute('aria-hidden', 'true');
      text(profileView, tab.labelTextArea, {
        fontSizePx: 26, color: PROFILE_HEADER_COLOR, align: 'center', canvasWidth, zIndex: 5, value: tab.label
      });
      const btn = canvasButton(profileView, tab.hitArea, { label: tab.label, zIndex: 6 });
      btn.dataset.tab = tab.id;
      btn.addEventListener('click', () => selectTab(tab.id));
    }

    profileView.append(profileDynamic);
    selectTab('overview');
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

    // 总览 = spec 的四区
    if (activeTab === 'overview') {
      renderOverview(spec, canvasWidth);
      return;
    }

    // 其余四标签 = largePanelTemplate（panel_large + ribbon 标题 + 安全区内一行占位）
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
    const line = make('p');
    line.textContent = PROFILE_LARGE_PLACEHOLDER; // TODO(联调)：接真实列表数据
    inner.append(line);
    profileDynamic.append(inner);
  }

  function tabLabelOf(id) {
    const found = specs.profile.navigationTabs.find((tab) => tab.id === id);
    return found ? found.label : '';
  }

  function renderOverview(spec, canvasWidth) {
    for (const panel of spec.tabViews.overview.panels) {
      panelLayer(profileDynamic, panel.panelFrame.asset, panel.panelFrame, { zIndex: panel.panelFrame.zIndex, canvas: spec.canvas });
      layer(profileDynamic, 'profile', panel.sectionRibbon.asset, panel.sectionRibbon, { zIndex: panel.sectionRibbon.zIndex });
      text(profileDynamic, panel.sectionTitleSlot, {
        fontSizePx: 26, color: PROFILE_RIBBON_TEXT_COLOR, canvasWidth, zIndex: 4,
        value: panel.sectionTitleSlot.defaultText
      });

      if (panel.moreButtonArea) addMoreButton(panel);

      // 核心属性四格 / 主要技能三格：数值占位「--」
      for (const item of panel.items || []) {
        if (item.icon) {
          layer(profileDynamic, 'profile', item.icon.asset, item.icon, { zIndex: item.icon.zIndex })
            .setAttribute('aria-hidden', 'true');
        }
        if (item.textArea) profileDynamic.append(cell(item.textArea, item.label, PROFILE_VALUE_PLACEHOLDER));
      }

      // 持有物四格：包内示例物品图；技能三格：方格框 + 图标 + 占位数值
      for (const slot of panel.slots || []) {
        if (slot.slotFrame) {
          layer(profileDynamic, 'profile', slot.slotFrame.asset, slot.slotFrame, { zIndex: slot.slotFrame.zIndex });
        }
        if (slot.itemImage) {
          const image = layer(profileDynamic, 'profile', slot.itemImage.asset, slot.itemImage, { zIndex: slot.itemImage.zIndex });
          image.setAttribute('role', 'img');
          image.setAttribute('aria-label', ITEM_NAMES[slot.id] || slot.id);
          image.title = ITEM_NAMES[slot.id] || slot.id;
          continue;
        }
        if (slot.icon) {
          layer(profileDynamic, 'profile', slot.icon.asset, slot.icon, { zIndex: slot.icon.zIndex })
            .setAttribute('aria-hidden', 'true');
        }
        if (slot.textArea) profileDynamic.append(cell(slot.textArea, slot.label, PROFILE_VALUE_PLACEHOLDER));
      }

      // 线索三行：占位文案
      for (const [index, row] of (panel.rows || []).entries()) {
        layer(profileDynamic, 'profile', row.bulletIcon.asset, row.bulletIcon, { zIndex: row.bulletIcon.zIndex })
          .setAttribute('aria-hidden', 'true');
        text(profileDynamic, row.textArea, {
          fontSizePx: 24, color: PROFILE_PANEL_TEXT_COLOR, canvasWidth, zIndex: 4,
          value: profileCluePlaceholder(index + 1)
        });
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

  // 「更多」：文案 + 箭头（spec 的 moreButtonArea / moreArrowIcon），点了切到对应标签
  function addMoreButton(panel) {
    const target = panel.id === 'main_skills' ? 'skills'
      : panel.id === 'inventory_preview' ? 'inventory' : 'clues';
    const btn = canvasButton(profileDynamic, panel.moreButtonArea, {
      label: '更多' + tabLabelOf(target), zIndex: 4
    });
    btn.addEventListener('click', () => selectTab(target));
    const label = make('span', 'pv-more-label');
    label.textContent = panel.moreButtonArea.defaultText;
    btn.append(label);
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

  function showHowTo() {
    if (activeDialog) return;
    // TODO(定稿)：玩法说明三段文案（见 HOWTO_PARAGRAPHS）
    openDialog({
      title: '玩法说明',
      paragraphs: HOWTO_PARAGRAPHS,
      onClose: () => lsSet(HOWTO_KEY, '1') // 看过后记下，不再自动弹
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

  // 供联调/自检复用（不参与渲染逻辑）
  window.__PAGES__ = { setView, openSettings, closeSettings, openDialog, closeDialog, settingsState, buildOAuthRow };

})();
