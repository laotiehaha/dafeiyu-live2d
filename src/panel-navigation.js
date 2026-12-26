'use strict';

// 右键、页内跳转和侧栏共用 radio 的 change，保留离开陪看、刷新记忆等页面生命周期。
(() => {
  const pages = [...document.querySelectorAll('.page-choice')];
  const byId = id => document.getElementById(id);
  function display(selected) {
    for (const page of pages) {
      const active = page === selected;
      byId(page.getAttribute('aria-controls')).hidden = !active;
      const label = page.labels[0];
      if (active) label.setAttribute('aria-current', 'page');
      else label.removeAttribute('aria-current');
    }
    if (selected.id === 'pagePerformance') byId('chatPerformanceSettings').open = true;
    if (selected.id === 'pageChat') byId('chatText').focus({ preventScroll: true });
  }
  for (const page of pages) {
    page.addEventListener('change', () => { if (page.checked) display(page); });
    // 方向键切页时保持焦点在导航上。
    page.addEventListener('keydown', event => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        const step = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
        const next = pages[(pages.indexOf(page) + step + pages.length) % pages.length];
        next.click();
        next.focus();
        next.labels[0].scrollIntoView({ block: 'nearest' });
      }
    });
  }
  display(pages.find(page => page.checked));

  for (const group of document.querySelectorAll('.subnav')) {
    const tabs = group.querySelectorAll('button[aria-controls]');
    for (const tab of tabs) tab.addEventListener('click', () => {
      for (const other of tabs) {
        other.setAttribute('aria-pressed', String(other === tab));
        byId(other.getAttribute('aria-controls')).hidden = other !== tab;
      }
      const target = byId(tab.getAttribute('aria-controls'));
      const details = target.querySelector(':scope > details');
      if (details) details.open = true;
      group.closest('.page').scrollTop = 0;
    });
  }

  function navigate(id, section) {
    const page = pages.find(item => item.id === id);
    if (!page) return;
    page.click();
    page.labels[0].scrollIntoView({ block: 'nearest' });
    const view = byId(page.getAttribute('aria-controls'));
    if (section) {
      const tabs = view.querySelectorAll('.subnav button');
      [...tabs].find(tab => tab.getAttribute('aria-controls') === section)?.click();
    }
    if (id === 'pageChat') byId('chatText').focus();
    else view.scrollTop = 0;
  }
  for (const button of document.querySelectorAll('button[data-page]')) {
    button.addEventListener('click', () => navigate(button.dataset.page, button.dataset.section));
  }
  window.petManager.onNavigate(navigate);
})();
