/*
 * dice.js —— 骰点展示（2026-11-28）
 *
 * 引擎在调用模型前就已经掷好骰（结果随回合结果下发为 dice_rolls），这里只负责「展示」：
 * 暗幕落下 → 中央一对骨骰 → 玩家自己点骰子 → 数字翻滚后定格 → 显示成败 → 点一下继续，
 * 然后才把主持人的叙述放出来。多次检定依次展示。
 *
 * 对外：window.Dice.show(rolls) → Promise，全部展示完（玩家点过继续）后 resolve。
 */
(() => {
  'use strict';

  const screen = document.getElementById('screen');
  if (!screen) return;

  const reduced = () => typeof window.tcoaiReduceHorror === 'function' && window.tcoaiReduceHorror();
  function vibrate(p) {
    try {
      if (JSON.parse(localStorage.getItem('ui-settings') || '{}').vibrate === false) return;
      if (navigator.vibrate) navigator.vibrate(p);
    } catch (e) { /* 忽略 */ }
  }

  function verdict(r) {
    if (r.critical_success) return { text: '大成功', tone: 'crit' };
    if (r.critical_failure) return { text: '大失败', tone: 'fumble' };
    return r.success ? { text: '成功', tone: 'ok' } : { text: '失败', tone: 'fail' };
  }

  function build() {
    let root = document.getElementById('dice-overlay');
    if (root) return root;
    root = document.createElement('div');
    root.id = 'dice-overlay';
    root.innerHTML =
      '<div class="dice-veil"></div>' +
      '<div class="dice-stage">' +
      '  <div class="dice-label"></div>' +
      '  <button type="button" class="dice-icon" aria-label="掷骰"></button>' +
      '  <div class="dice-hint">点击骰子</div>' +
      '  <div class="dice-number" aria-live="polite"></div>' +
      '  <div class="dice-detail"></div>' +
      '  <div class="dice-verdict"></div>' +
      '  <div class="dice-continue">点击继续</div>' +
      '</div>';
    screen.append(root);
    return root;
  }

  function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function clickOnce(el) {
    return new Promise((resolve) => {
      const h = (e) => { e.stopPropagation(); el.removeEventListener('click', h); resolve(); };
      el.addEventListener('click', h);
    });
  }

  async function showOne(root, r, index, total) {
    const $ = (sel) => root.querySelector(sel);
    root.dataset.phase = 'ready';
    root.dataset.tone = '';
    $('.dice-label').textContent = (total > 1 ? '（' + (index + 1) + '/' + total + '）' : '') + (r.label || '检定');
    $('.dice-number').textContent = '';
    $('.dice-detail').textContent = '';
    $('.dice-verdict').textContent = '';
    await clickOnce($('.dice-icon'));

    // 翻滚：数字快速乱跳，逐渐放慢，最后定格在真实骰点
    root.dataset.phase = 'rolling';
    vibrate([20, 30, 20, 30, 20]);
    if (window.Sfx) window.Sfx.play('dice_roll');
    const num = $('.dice-number');
    const steps = reduced() ? 10 : 18;
    for (let i = 0; i < steps; i++) {
      num.textContent = String(1 + Math.floor(Math.random() * 100));
      await wait(40 + i * i * 0.6);
    }
    num.textContent = String(r.roll);
    if (window.Sfx) window.Sfx.play('dice_land');
    const v = verdict(r);
    root.dataset.phase = 'result';
    root.dataset.tone = v.tone;
    $('.dice-detail').textContent = '骰出 ' + r.roll + ' · 需要 ≤ ' + r.threshold;
    $('.dice-verdict').textContent = v.text;
    if (v.tone === 'fumble' || v.tone === 'fail') vibrate(v.tone === 'fumble' ? [120, 60, 220] : [60]);
    else vibrate([30]);
    await wait(500);
    root.dataset.phase = 'done';
    await clickOnce(root);
  }

  // 自动成功等条目的 roll 为 null（difficulty 为「自动」），没有骰点可展示：直接跳过，
  // 过滤后为空就立刻 resolve（不出暗幕）。真正掷了骰的（含自动退化）照常展示。
  async function show(rolls) {
    const list = (Array.isArray(rolls) ? rolls : [])
      .filter((r) => r && r.roll !== null && r.roll !== undefined && Number.isFinite(Number(r.roll)));
    if (!list.length) return;
    const root = build();
    root.classList.add('is-open');
    try {
      for (let i = 0; i < list.length; i++) await showOne(root, list[i], i, list.length);
    } finally {
      root.classList.remove('is-open');
      await wait(350);
    }
  }

  window.Dice = { show };
})();
