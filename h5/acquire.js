/*
 * acquire.js —— 获得物品 / 线索的暗幕提示(2026-11-28)
 *
 * window.Acquire.show(list) → Promise：list 元素
 *   {kind:'clue'|'item', name, summary, icon, label?, hold?}。
 * 依次展示：全屏暗幕 + 中间一张卡(顶部小字 / 中央图标 / 物品名 / 概要)。
 * 淡入 300ms、停留 2600ms 自动淡出；点任意处立即跳到下一条 / 结束。
 * label：顶部小字改为指定文案(如「信任」)；缺省仍是「获得线索 / 获得物品」。
 * hold：查看详情用 —— 不自动淡出，只有点击才关闭，并显示「点击任意处关闭」。
 * 展示本身不改变游戏状态，只负责演出：失败不挡流程由调用方兜住。
 */
(() => {
  'use strict';

  const screen = document.getElementById('screen');
  if (!screen) return;

  const FADE_IN = 300;
  const HOLD = 2600;
  const FADE_OUT = 250;

  function wait(ms) { return new Promise((resolve) => window.setTimeout(resolve, ms)); }

  function build() {
    let root = document.getElementById('acq-overlay');
    if (root) return root;
    root = document.createElement('div');
    root.id = 'acq-overlay';
    root.innerHTML =
      '<div class="acq-veil"></div>' +
      '<div class="acq-stage">' +
      '  <div class="acq-card">' +
      '    <div class="acq-kind"></div>' +
      '    <div class="acq-icon"></div>' +
      '    <div class="acq-name"></div>' +
      '    <p class="acq-summary"></p>' +
      '    <div class="acq-hint">点击任意处关闭</div>' +
      '  </div>' +
      '</div>';
    screen.append(root);
    return root;
  }

  // 点任意处立即结束本条的停留；没人点就在 ms 后自动结束(超时后摘掉监听，避免残留)
  function clickOrTimeout(el, ms) {
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = () => {
        if (done) return;
        done = true;
        el.removeEventListener('click', onClick);
        if (timer !== null) window.clearTimeout(timer);
        resolve();
      };
      const onClick = (event) => { event.stopPropagation(); finish(); };
      if (Number.isFinite(ms)) timer = window.setTimeout(finish, ms);
      el.addEventListener('click', onClick);
    });
  }

  async function showOne(root, item) {
    const card = root.querySelector('.acq-card');
    const hold = !!item.hold;
    root.querySelector('.acq-kind').textContent = item.label
      || (item.kind === 'clue' ? '获得线索' : '获得物品');
    root.querySelector('.acq-hint').style.display = hold ? 'block' : 'none';
    card.classList.toggle('is-detail', hold);
    const icon = root.querySelector('.acq-icon');
    icon.style.backgroundImage = item.icon ? 'url("' + item.icon + '")' : 'none';
    icon.style.display = item.icon ? '' : 'none';
    root.querySelector('.acq-name').textContent = item.name || '';
    root.querySelector('.acq-summary').textContent = item.summary || '';
    if (window.Sfx) window.Sfx.play('ui_page');

    // 下一条也要重新淡入：先摘掉 is-in 并强制回流，过渡才会重新跑
    card.classList.remove('is-in');
    void card.offsetWidth;
    card.classList.add('is-in');
    await clickOrTimeout(root, hold ? Infinity : FADE_IN + HOLD);
    card.classList.remove('is-in');
    await wait(FADE_OUT);
  }

  async function show(list) {
    const items = (Array.isArray(list) ? list : []).filter((item) => item && item.name);
    if (!items.length) return;
    const root = build();
    root.classList.add('is-open');
    try {
      for (const item of items) await showOne(root, item);
    } finally {
      root.classList.add('is-closing');
      await wait(FADE_OUT);
      root.classList.remove('is-open', 'is-closing');
    }
  }

  window.Acquire = { show };
})();
