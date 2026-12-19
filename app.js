/*
 * 工时簿 — app view layer.
 * Data lives in localStorage on the device; no network calls are made.
 */
(function () {
  'use strict';

  const C = window.WorkLogCore;
  if (!C) {
    throw new Error('WorkLogCore 未加载');
  }

  const { escapeHtml: esc, formatHours } = C;
  const APP_VERSION = '1.8.0';
  const DEFAULT_PROJECT_NAME = 'T584xxxyyyy';
  const INSTALL_TIP_KEY = 'worklog.installTipDismissed';
  const PERIOD_MODE_KEY = 'worklog.ui.periodMode';
  const CALENDAR_MODE_KEY = 'worklog.ui.calendarMode';
  const CALENDAR_VIEW_KEY = 'worklog.ui.calendarView';
  const LAYOUT_MODE_KEY = 'worklog.ui.layoutMode';
  const DESKTOP_LAYOUT_QUERY = '(min-width: 1024px)';
  const desktopLayoutMedia = typeof window.matchMedia === 'function'
    ? window.matchMedia(DESKTOP_LAYOUT_QUERY)
    : null;

  const els = {
    view: document.getElementById('view'),
    tabbar: document.getElementById('tabbar'),
    fab: document.getElementById('fab'),
    sheetRoot: document.getElementById('sheet-root'),
    confirmRoot: document.getElementById('confirm-root'),
    toastRoot: document.getElementById('toast-root')
  };

  const ui = {
    sheetReturnFocus: null,
    dateMode: readDateMode(),
    dateAnchor: null,
    calendarMode: readCalendarMode(),
    calendarAnchor: null,
    calendarView: readCalendarView(),
    layoutMode: readLayoutMode()
  };

  let loadWarning = '';
  let lastToday = C.todayString();
  let confirmState = null;
  let toastTimer = null;
  let midnightTimer = null;

  /* ------------------------------------------------------------------ */
  /* Storage                                                             */
  /* ------------------------------------------------------------------ */

  function loadState() {
    let raw = null;
    try {
      raw = localStorage.getItem(C.STORAGE_KEY);
    } catch (_) {
      loadWarning = '无法读取本地存储，本次记录可能无法保存。';
      return C.emptyState();
    }
    if (!raw) return C.emptyState();
    try {
      return C.coerceState(JSON.parse(raw));
    } catch (_) {
      try {
        localStorage.setItem(`${C.STORAGE_KEY}.corrupt.${Date.now()}`, raw);
      } catch (_) { /* ignore */ }
      loadWarning = '本地数据损坏，已保留副本并重新开始。';
      return C.emptyState();
    }
  }

  let state = loadState();

  function saveState() {
    try {
      localStorage.setItem(C.STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (_) {
      showToast('保存失败：浏览器存储不可用，请检查 Safari 设置');
      return false;
    }
  }

  state.projects.forEach(function (project) {
    if (!Array.isArray(project.subitems)) project.subitems = [];
  });
  if (!state.dayNotes || typeof state.dayNotes !== 'object' || Array.isArray(state.dayNotes)) {
    state.dayNotes = {};
  }
  if (!Array.isArray(state.subitemTemplates)) {
    state.subitemTemplates = C.defaultSubitemTemplates();
  }

  /* ------------------------------------------------------------------ */
  /* Date and calendar period state                                      */
  /* ------------------------------------------------------------------ */

  function readDateMode() {
    try {
      return localStorage.getItem(PERIOD_MODE_KEY) === 'month' ? 'month' : 'week';
    } catch (_) {
      return 'week';
    }
  }

  function readCalendarMode() {
    try {
      return localStorage.getItem(CALENDAR_MODE_KEY) === 'week' ? 'week' : 'month';
    } catch (_) {
      return 'month';
    }
  }

  function readCalendarView() {
    try {
      return localStorage.getItem(CALENDAR_VIEW_KEY) === 'list' ? 'list' : 'grid';
    } catch (_) {
      return 'grid';
    }
  }

  function readLayoutMode() {
    try {
      const value = localStorage.getItem(LAYOUT_MODE_KEY);
      return value === 'mobile' || value === 'desktop' ? value : 'auto';
    } catch (_) {
      return 'auto';
    }
  }

  function isDesktopViewport() {
    return desktopLayoutMedia ? desktopLayoutMedia.matches : window.innerWidth >= 1024;
  }

  function effectiveLayout() {
    if (ui.layoutMode === 'desktop') return 'desktop';
    if (ui.layoutMode === 'mobile') return 'mobile';
    return isDesktopViewport() ? 'desktop' : 'mobile';
  }

  function layoutStatusText() {
    const layout = effectiveLayout();
    const preference = ui.layoutMode === 'auto' ? '自动识别' : '手动固定';
    return `当前：${layout === 'desktop' ? '电脑版' : '手机版'} · ${preference}`;
  }

  function applyLayout() {
    const layout = effectiveLayout();
    document.documentElement.dataset.layout = layout;
    const label = document.getElementById('layout-effective-label');
    if (label) label.textContent = layoutStatusText();
  }

  function writeMode(page, mode) {
    try {
      localStorage.setItem(page === 'calendar' ? CALENDAR_MODE_KEY : PERIOD_MODE_KEY, mode);
    } catch (_) { /* UI preference only */ }
  }

  function getPageAnchor(page) {
    return page === 'calendar' ? ui.calendarAnchor : ui.dateAnchor;
  }

  function setPageAnchor(page, anchor) {
    if (page === 'calendar') ui.calendarAnchor = anchor;
    else ui.dateAnchor = anchor;
  }

  function getDisplayedPeriod(today = C.todayString(), page = 'dates') {
    const calendar = page === 'calendar';
    const mode = calendar
      ? (ui.calendarMode === 'week' ? 'week' : 'month')
      : (ui.dateMode === 'month' ? 'month' : 'week');
    const storedAnchor = getPageAnchor(page);
    const anchor = storedAnchor && C.isValidDateString(storedAnchor) ? storedAnchor : today;
    const range = C.getPeriodRange(mode, anchor);
    return {
      mode,
      range,
      current: C.isDateInRange(today, range.start, range.end)
    };
  }

  function periodRangeLabel(range, today) {
    if (range.mode === 'month') return C.monthTitle(range.start);
    return `${dateShortSmart(range.start, today)}–${dateShortSmart(range.end, today)}`;
  }

  function periodRangeTitle(range) {
    if (range.mode === 'month') return C.monthTitle(range.start);
    return `${C.formatDateCN(range.start)} 至 ${C.formatDateCN(range.end)}`;
  }

  function setPeriodMode(nextMode, page) {
    const calendar = page === 'calendar';
    const mode = nextMode === 'month' ? 'month' : 'week';
    const currentMode = calendar ? ui.calendarMode : ui.dateMode;
    if (currentMode === mode) return;
    if (calendar) ui.calendarMode = mode;
    else ui.dateMode = mode;
    writeMode(page, mode);
    const anchorValue = getPageAnchor(page);
    if (anchorValue && C.isValidDateString(anchorValue)) {
      const range = C.getPeriodRange(mode, anchorValue);
      setPageAnchor(page, C.isDateInRange(C.todayString(), range.start, range.end) ? null : range.start);
    }
    render();
    window.scrollTo(0, 0);
  }

  function shiftPeriod(direction, page) {
    const today = C.todayString();
    const period = getDisplayedPeriod(today, page);
    const range = period.range;
    const newAnchor = period.mode === 'week'
      ? C.addDays(range.start, direction * 7)
      : C.addMonths(range.start, direction);
    const newRange = C.getPeriodRange(period.mode, newAnchor);
    setPageAnchor(page, C.isDateInRange(today, newRange.start, newRange.end) ? null : newRange.start);
    render();
    window.scrollTo(0, 0);
  }

  function resetPeriod(page) {
    setPageAnchor(page, null);
    render();
    window.scrollTo(0, 0);
  }

  function periodPageForRoute(route) {
    return route && route.view === 'calendar' ? 'calendar' : 'dates';
  }

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function icon(name, extraClass) {
    return `<svg class="icon${extraClass ? ` ${extraClass}` : ''}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function findProject(id) {
    return state.projects.find(project => project.id === id) || null;
  }

  function findEntry(id) {
    return state.entries.find(entry => entry.id === id) || null;
  }

  function isNonProjectEntry(entry) {
    return Boolean(entry && entry.type === 'nonproject');
  }

  function projectInitial(name) {
    const chars = Array.from(String(name || '').trim());
    return chars.length ? chars[0].toUpperCase() : '项';
  }

  function kindInfo(kind) {
    return C.KIND_BY_ID[kind] || { id: 'Program', label: 'Program', title: '程序', color: '#7C5CFF' };
  }

  function kindIcon(kind) {
    if (kind === 'DB') return 'database';
    if (kind === 'Document') return 'file-text';
    if (kind === 'Custom') return 'edit';
    return 'code';
  }

  function kindIdForTemplateName(name) {
    const builtin = C.KINDS.find(kind => kind.label === name);
    return builtin ? builtin.id : 'Custom';
  }

  function kindBadgeHTML(kind, useTitle) {
    const info = kindInfo(kind);
    const label = useTitle ? info.title : info.label;
    return `<span class="kind-badge kind-${esc(info.id)}">${icon(kindIcon(info.id))}${esc(label)}</span>`;
  }

  function subitemTitle(subitem) {
    const info = kindInfo(subitem.kind);
    return subitem.name && subitem.name !== info.label ? subitem.name : info.title;
  }

  function subitemWithTitle(subitem) {
    return `${subitemTitle(subitem)}（${kindInfo(subitem.kind).label}）`;
  }

  function dateShortSmart(dateString, today) {
    if (!dateString) return '';
    if (dateString.slice(0, 4) === today.slice(0, 4)) return C.formatDateShort(dateString);
    return `${dateString.slice(0, 4)}/${C.formatDateShort(dateString)}`;
  }

  function dateMetaSmart(dateString, today) {
    if (!dateString) return '';
    if (dateString.slice(0, 4) === today.slice(0, 4)) return C.formatDateCompact(dateString, today);
    return `${dateString.slice(0, 4)}/${Number(dateString.slice(5, 7))}/${Number(dateString.slice(8, 10))}`;
  }

  function statusChip(status) {
    return `<span class="status-chip is-${status.key}">${esc(status.label)}</span>`;
  }

  function progressBarHTML(percent, over, extraClass) {
    const width = Math.max(0, Math.min(100, Number(percent) || 0));
    return `<span class="progress${over ? ' is-over' : ''}${extraClass ? ` ${extraClass}` : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${width}"><span style="width:${width}%"></span></span>`;
  }

  function progressText(stats) {
    if (stats.planned <= 0) return stats.actual > 0 ? '—' : '—';
    return `${Math.round(stats.ratio * 100)}%`;
  }

  function showToast(message) {
    if (!els.toastRoot) return;
    window.clearTimeout(toastTimer);
    els.toastRoot.innerHTML = `<div class="toast">${esc(message)}</div>`;
    const toast = els.toastRoot.firstElementChild;
    if (!toast) return;
    requestAnimationFrame(() => toast.classList.add('is-show'));
    toastTimer = window.setTimeout(() => {
      toast.classList.remove('is-show');
      window.setTimeout(() => {
        if (toast.isConnected) toast.remove();
      }, 220);
    }, 2500);
  }

  function hideToast() {
    window.clearTimeout(toastTimer);
    els.toastRoot.innerHTML = '';
  }

  function syncBodyLock() {
    const locked = els.sheetRoot.childElementCount > 0 || els.confirmRoot.childElementCount > 0;
    document.body.classList.toggle('sheet-open', locked);
  }

  /* ------------------------------------------------------------------ */
  /* Dialogs                                                             */
  /* ------------------------------------------------------------------ */

  function getFocusable(container) {
    return Array.from(container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter(item => item.getClientRects().length > 0);
  }

  function trapFocus(event, container) {
    const focusable = getFocusable(container);
    if (!focusable.length) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const activeIndex = focusable.indexOf(document.activeElement);
    if (event.shiftKey) {
      if (activeIndex === 0 || activeIndex === -1) {
        event.preventDefault();
        last.focus();
      }
    } else if (activeIndex === focusable.length - 1 || activeIndex === -1) {
      event.preventDefault();
      first.focus();
    }
  }

  function openSheet(options) {
    hideToast();
    if (!els.sheetRoot.childElementCount) {
      ui.sheetReturnFocus = document.activeElement;
    }
    const labelId = 'sheet-title';
    els.sheetRoot.innerHTML = `
      <div class="sheet-layer">
        <button class="sheet-backdrop" type="button" data-action="close-sheet" aria-label="关闭弹窗"></button>
        <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="${labelId}" tabindex="-1">
          <div class="sheet-grab" aria-hidden="true"></div>
          <header class="sheet-head">
            <h2 class="sheet-title" id="${labelId}">${esc(options.title || '')}</h2>
            <button class="icon-btn sheet-close" type="button" data-action="close-sheet" aria-label="关闭">${icon('close')}</button>
          </header>
          ${options.content || ''}
        </section>
      </div>`;
    syncBodyLock();
    const sheet = els.sheetRoot.querySelector('.sheet');
    if (sheet) sheet.focus({ preventScroll: true });
    if (typeof options.onMount === 'function') options.onMount(sheet);
  }

  function closeSheet(options) {
    if (!els.sheetRoot.childElementCount) return;
    els.sheetRoot.innerHTML = '';
    syncBodyLock();
    const returnFocus = ui.sheetReturnFocus;
    ui.sheetReturnFocus = null;
    if ((!options || options.restoreFocus !== false) && returnFocus && returnFocus.isConnected) {
      returnFocus.focus({ preventScroll: true });
    }
  }

  function settleConfirm(value) {
    if (!confirmState) return;
    const current = confirmState;
    confirmState = null;
    els.confirmRoot.innerHTML = '';
    syncBodyLock();
    if (current.returnFocus && current.returnFocus.isConnected) {
      current.returnFocus.focus({ preventScroll: true });
    }
    current.resolve(value);
  }

  function confirmAction(options) {
    if (confirmState) settleConfirm(false);
    hideToast();
    return new Promise(resolve => {
      const title = options.title || '请确认';
      const message = options.message || '';
      const confirmText = options.confirmText || '确定';
      const cancelText = options.cancelText || '取消';
      const danger = options.danger !== false;
      const iconName = options.icon || (danger ? 'trash' : 'info');
      els.confirmRoot.innerHTML = `
        <div class="confirm-layer">
          <div class="confirm-backdrop"></div>
          <div class="confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-message">
            <div class="confirm-icon${danger ? '' : ' is-info'}" aria-hidden="true">${icon(iconName)}</div>
            <h2 class="confirm-title" id="confirm-title">${esc(title)}</h2>
            <p class="confirm-message" id="confirm-message">${esc(message)}</p>
            <div class="confirm-actions">
              <button class="btn btn-secondary" type="button" data-confirm="cancel">${esc(cancelText)}</button>
              <button class="btn ${danger ? 'btn-danger-solid' : 'btn-primary'}" type="button" data-confirm="ok">${esc(confirmText)}</button>
            </div>
          </div>
        </div>`;
      confirmState = {
        resolve,
        returnFocus: document.activeElement
      };
      syncBodyLock();
      const card = els.confirmRoot.querySelector('.confirm-card');
      const backdrop = els.confirmRoot.querySelector('.confirm-backdrop');
      const cancelBtn = els.confirmRoot.querySelector('[data-confirm="cancel"]');
      const okBtn = els.confirmRoot.querySelector('[data-confirm="ok"]');
      if (backdrop) backdrop.addEventListener('click', () => settleConfirm(false));
      if (cancelBtn) cancelBtn.addEventListener('click', () => settleConfirm(false));
      if (okBtn) okBtn.addEventListener('click', () => settleConfirm(true));
      const focusTarget = danger ? cancelBtn : okBtn;
      if (focusTarget) focusTarget.focus({ preventScroll: true });
      if (card) card.setAttribute('tabindex', '-1');
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (confirmState) {
        event.preventDefault();
        settleConfirm(false);
        return;
      }
      if (els.sheetRoot.childElementCount) {
        event.preventDefault();
        closeSheet();
        return;
      }
    }
    if (event.key === 'Tab') {
      if (confirmState) {
        const card = els.confirmRoot.querySelector('.confirm-card');
        if (card) trapFocus(event, card);
      } else if (els.sheetRoot.childElementCount) {
        const sheet = els.sheetRoot.querySelector('.sheet');
        if (sheet) trapFocus(event, sheet);
      }
    }
  });

  /* ------------------------------------------------------------------ */
  /* Routing & rendering                                                 */
  /* ------------------------------------------------------------------ */

  function parseRoute() {
    const raw = (location.hash || '#/calendar').replace(/^#\/?/, '');
    const parts = raw.split('/').filter(Boolean);
    const base = parts[0] || 'calendar';
    if (base === 'projects') {
      if (parts[1]) {
        let projectId = parts[1];
        try { projectId = decodeURIComponent(parts[1]); } catch (_) { /* keep raw */ }
        return { view: 'project', projectId };
      }
      return { view: 'projects' };
    }
    if (base === 'settings') return { view: 'settings' };
    if (base === 'calendar' || base === 'dates') return { view: 'calendar' };
    if (base === 'day') {
      const date = parts[1] || '';
      let decoded = date;
      try { decoded = decodeURIComponent(date); } catch (_) { /* keep raw */ }
      return { view: 'day', date: C.isValidDateString(decoded) ? decoded : '' };
    }
    return { view: 'calendar' };
  }

  function navigateTo(hash) {
    if (location.hash === hash) {
      render();
      window.scrollTo(0, 0);
    } else {
      location.hash = hash;
    }
  }

  function updateChrome(route, fabMode) {
    let activeTab = 'calendar';
    if (route.view === 'calendar' || route.view === 'day') activeTab = 'calendar';
    else if (route.view === 'settings') activeTab = 'settings';
    else if (route.view === 'projects' || route.view === 'project') activeTab = 'projects';
    els.tabbar.querySelectorAll('.tab').forEach(tab => {
      const active = tab.dataset.tab === activeTab;
      tab.classList.toggle('is-active', active);
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    });
    const labels = {
      'entry-today': '记一笔工时',
      'new-project': '新建项目'
    };
    els.fab.hidden = !fabMode || fabMode === 'hidden';
    els.fab.dataset.mode = fabMode || '';
    if (fabMode && labels[fabMode]) els.fab.setAttribute('aria-label', labels[fabMode]);
  }

  function render() {
    if (!location.hash || location.hash === '#' || location.hash === '#/' || location.hash === '#/dates') {
      try {
        history.replaceState(null, '', '#/calendar');
      } catch (_) { /* keep the in-memory calendar route */ }
    }
    const route = parseRoute();
    const today = C.todayString();
    lastToday = today;
    let html = '';
    let title = '工时日历';
    let fabMode = 'hidden';

    if (route.view === 'calendar') {
      html = renderCalendarPage(today);
      title = '工时日历';
      fabMode = state.projects.length ? 'entry-today' : 'new-project';
    } else if (route.view === 'projects') {
      html = renderProjectsPage(today);
      title = '项目';
      fabMode = 'new-project';
    } else if (route.view === 'project') {
      const project = findProject(route.projectId);
      html = project ? renderProjectPage(project, today) : renderProjectNotFound();
      title = project ? project.name : '未找到项目';
      // The detail page already offers 记工时 on the project and every
      // subitem, so a floating button would only cover those controls.
      fabMode = 'hidden';
    } else if (route.view === 'day') {
      html = route.date ? renderDayPage(route.date, today) : renderDayNotFound();
      title = route.date ? C.formatDateCompact(route.date, today) : '日期未找到';
      fabMode = 'hidden';
    } else {
      html = renderSettingsPage(today);
      title = '设置';
      fabMode = 'hidden';
    }

    els.view.dataset.page = route.view;
    els.view.innerHTML = html;
    document.title = `${title} · 工时簿`;
    updateChrome(route, fabMode);
  }

  /* ------------------------------------------------------------------ */
  /* Date page                                                           */
  /* ------------------------------------------------------------------ */

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }

  function isIOS() {
    const ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function installTipDismissed() {
    try {
      return localStorage.getItem(INSTALL_TIP_KEY) === '1';
    } catch (_) {
      return true;
    }
  }

  function shouldShowInstallTip() {
    return isIOS() && !isStandalone() && !installTipDismissed();
  }

  function renderInstallTip() {
    return `
      <div class="install-tip" role="note">
        <span class="install-tip-icon" aria-hidden="true">${icon('share')}</span>
        <div class="install-tip-text">
          <strong>添加到主屏幕</strong>
          <span>在 Safari 点「分享」→「添加到主屏幕」，以后可全屏打开。</span>
        </div>
        <button class="icon-btn" type="button" data-action="dismiss-install-tip" aria-label="关闭提示">${icon('close')}</button>
      </div>`;
  }

  function renderCalendarPage(today) {
    const period = getDisplayedPeriod(today, 'calendar');
    const view = ui.calendarView === 'list' ? 'list' : 'grid';
    const range = period.range;
    const periodSummary = C.summarizePeriod(state.entries, range.start, range.end);
    const projectHours = C.projectHoursInRange(state.projects, state.entries, range.start, range.end);
    const headRight = period.current
      ? `<div class="page-mark" aria-hidden="true">${icon('clock')}</div>`
      : `<button class="page-today-btn" type="button" data-action="period-today" aria-label="回到今天">今天</button>`;
    const head = `
      <header class="page-head">
        <div class="page-head-main">
          <p class="eyebrow">按日预览</p>
          <h1 class="page-title">工时日历</h1>
          <p class="page-sub">${esc(C.formatDateCN(today, { includeYear: false, includeWeekday: true }))}</p>
        </div>
        ${headRight}
      </header>`;
    const tip = shouldShowInstallTip() ? renderInstallTip() : '';

    if (!state.projects.length && !state.entries.length) {
      return `
        ${head}
        ${tip}
        <section class="card empty-state">
          <div class="empty-icon" aria-hidden="true">${icon('calendar')}</div>
          <h2>还没有项目</h2>
          <p>先新建项目；日历会按日期显示工时，点某一天就能查看项目、子条目和工时明细。</p>
          <button class="btn btn-primary" type="button" data-action="new-project">${icon('plus')}新建项目</button>
        </section>`;
    }

    const periodBar = renderPeriodBar(period, today);
    const viewSwitch = renderCalendarViewSwitch(view);
    const calendar = view === 'list'
      ? renderCalendarList(period, today, periodSummary)
      : renderCalendar(period, today, periodSummary);
    const preview = projectHours.items.length
      ? renderPeriodProjects(projectHours.items, projectHours.total)
      : '';

    return `
      ${head}
      ${tip}
      ${periodBar}
      ${viewSwitch}
      ${calendar}
      ${preview}`;
  }

  function renderPeriodBar(period, today) {
    const mode = period.mode;
    const range = period.range;
    const prevLabel = mode === 'week' ? '上一周' : '上个月';
    const nextLabel = mode === 'week' ? '下一周' : '下个月';
    return `
      <div class="period-bar" role="group" aria-label="工时周期">
        <div class="period-tabs" role="group" aria-label="周期长度">
          <button class="period-tab${mode === 'week' ? ' is-active' : ''}" type="button" data-action="set-period" data-period="week" aria-pressed="${mode === 'week'}" title="按周查看（7日）">7日</button>
          <button class="period-tab${mode === 'month' ? ' is-active' : ''}" type="button" data-action="set-period" data-period="month" aria-pressed="${mode === 'month'}" title="按月查看（30日，当月）">30日</button>
        </div>
        <div class="period-nav">
          <button class="icon-btn period-arrow" type="button" data-action="period-prev" aria-label="${prevLabel}">${icon('chevron-left')}</button>
          <div class="period-range" title="${esc(periodRangeTitle(range))}">
            ${period.current ? `<span class="period-current">${mode === 'week' ? '本周' : '当月'}</span>` : ''}
            <strong>${esc(periodRangeLabel(range, today))}</strong>
          </div>
          <button class="icon-btn period-arrow" type="button" data-action="period-next" aria-label="${nextLabel}">${icon('chevron-right')}</button>
        </div>
      </div>`;
  }

  function renderPeriodProjects(items, total) {
    const max = items.reduce((highest, item) => Math.max(highest, item.hours), 0) || 1;
    return `
      <section class="card period-projects" aria-label="项目工时分布">
        <div class="period-projects-head">
          <h2>项目工时</h2>
          <span>本期 ${formatHours(total)}h · ${items.length} 个项目</span>
        </div>
        <div class="period-projects-list">
          ${items.map(item => {
            const width = Math.max(4, Math.round((item.hours / max) * 100));
            const label = `打开项目 ${item.project.name}，本期 ${formatHours(item.hours)} 小时`;
            return `
              <button class="period-project-row" type="button" data-action="open-project" data-project-id="${esc(item.project.id)}" aria-label="${esc(label)}">
                <span class="period-project-name"><span class="project-group-dot" style="--mark:${esc(item.project.color)}"></span>${esc(item.project.name)}</span>
                <span class="period-project-track"><span style="width:${width}%;background:${esc(item.project.color)}"></span></span>
                <span class="period-project-hours">${formatHours(item.hours)}h</span>
              </button>`;
          }).join('')}
        </div>
      </section>`;
  }

  function hoursByDateMap() {
    const totals = new Map();
    for (const entry of state.entries) {
      if (!entry || !C.isValidDateString(entry.date)) continue;
      const hours = Number(entry.hours);
      if (!Number.isFinite(hours) || hours <= 0) continue;
      totals.set(entry.date, C.round2((totals.get(entry.date) || 0) + hours));
    }
    return totals;
  }

  function buildCalendarCells(period) {
    const range = period.range;
    if (period.mode === 'week') {
      return Array.from({ length: 7 }, (_, index) => ({
        date: C.addDays(range.start, index),
        inPeriod: true
      }));
    }
    const dayCount = C.diffDays(range.start, range.end) + 1;
    const leading = C.weekdayMondayFirst(range.start);
    const cellCount = Math.ceil((leading + dayCount) / 7) * 7;
    const gridStart = C.addDays(range.start, -leading);
    return Array.from({ length: cellCount }, (_, index) => {
      const date = C.addDays(gridStart, index);
      return { date, inPeriod: C.isDateInRange(date, range.start, range.end) };
    });
  }

  function calendarMetaText(periodSummary) {
    const projectIds = new Set(
      periodSummary.entries
        .filter(entry => !isNonProjectEntry(entry) && entry.projectId)
        .map(entry => entry.projectId)
    );
    return !periodSummary.count
      ? '还没有记录'
      : (projectIds.size
        ? `${periodSummary.days} 天有记录 · ${projectIds.size} 个项目`
        : `${periodSummary.days} 天有记录 · 非项目时间`);
  }

  function renderCalendarHead(periodSummary) {
    return `
      <div class="calendar-head">
        <div class="calendar-head-main">
          <span class="calendar-head-label">本期工时</span>
          <strong class="calendar-head-value">${formatHours(periodSummary.total)}<small>h</small></strong>
        </div>
        <span class="calendar-head-meta">${esc(calendarMetaText(periodSummary))}</span>
      </div>`;
  }

  function renderCalendar(period, today, periodSummary) {
    const totals = hoursByDateMap();
    const cells = buildCalendarCells(period);
    return `
      <section class="card calendar-card" aria-label="工时日历">
        ${renderCalendarHead(periodSummary)}
        <div class="calendar-weekdays" aria-hidden="true">
          <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span>
        </div>
        <div class="calendar-grid${period.mode === 'week' ? ' is-week' : ''}" role="group" aria-label="${period.mode === 'week' ? '本周工时日历' : '当月工时日历'}">
          ${cells.map(cell => renderCalendarCell(cell, today, totals.get(cell.date) || 0)).join('')}
        </div>
        <p class="calendar-hint">点日期查看当天明细</p>
      </section>`;
  }

  function renderCalendarCell(cell, today, total) {
    const isToday = cell.date === today;
    const isFuture = cell.date > today;
    const hasHours = total > 0;
    const isOver = total > 8;
    const isWeekendDay = C.isWeekend(cell.date);
    const classes = ['calendar-day'];
    if (isToday) classes.push('is-today');
    if (isFuture) classes.push('is-future');
    if (hasHours) classes.push('has-hours');
    if (isOver) classes.push('is-over');
    if (isWeekendDay) classes.push('is-weekend');
    if (!cell.inPeriod) classes.push('is-outside');
    const dateLabel = C.formatDateCN(cell.date, { includeWeekday: true });
    const aria = `${dateLabel}，${hasHours ? `已填 ${formatHours(total)} 小时${isWeekendDay ? '，非工作日' : ''}${isOver ? '，超过 8 小时' : ''}` : '还没有记录'}`;
    return `
      <button class="${classes.join(' ')}" type="button" data-action="open-day" data-date="${esc(cell.date)}" aria-label="${esc(aria)}">
        <span class="calendar-day-num">${Number(cell.date.slice(8, 10))}</span>
        <span class="calendar-day-hours">${hasHours ? `${formatHours(total)}h` : ''}</span>
      </button>`;
  }

  function renderCalendarViewSwitch(view) {
    const isList = view === 'list';
    return `
      <div class="calendar-view-switch" role="group" aria-label="日历显示方式">
        <button class="view-switch-btn${isList ? '' : ' is-active'}" type="button" data-action="set-calendar-view" data-view="grid" aria-pressed="${!isList}" title="日历视图">${icon('calendar')}日历</button>
        <button class="view-switch-btn${isList ? ' is-active' : ''}" type="button" data-action="set-calendar-view" data-view="list" aria-pressed="${isList}" title="列表视图">${icon('list')}列表</button>
      </div>`;
  }

  function calendarDayLineItems(entries) {
    const lines = [];
    for (const group of groupEntriesByProject(entries)) {
      const bySubitem = new Map();
      for (const entry of group.entries) {
        const key = entry.subitemId || '';
        let bucket = bySubitem.get(key);
        if (!bucket) {
          bucket = { entries: [] };
          bySubitem.set(key, bucket);
        }
        bucket.entries.push(entry);
      }
      for (const [subitemId, bucket] of bySubitem) {
        lines.push({
          type: 'project',
          project: group.project,
          subitem: subitemId ? group.project.subitems.find(sub => sub.id === subitemId) || null : null,
          hours: C.sumEntryHours(bucket.entries)
        });
      }
    }
    const nonProjectByCategory = new Map();
    for (const entry of entries) {
      if (!isNonProjectEntry(entry)) continue;
      const category = nonProjectCategory(entry);
      let bucket = nonProjectByCategory.get(category);
      if (!bucket) {
        bucket = { entries: [] };
        nonProjectByCategory.set(category, bucket);
      }
      bucket.entries.push(entry);
    }
    for (const [category, bucket] of nonProjectByCategory) {
      lines.push({ type: 'nonproject', category, hours: C.sumEntryHours(bucket.entries) });
    }
    return lines;
  }

  function renderCalendarDayLine(line) {
    if (line.type === 'project') {
      const subitem = line.subitem
        ? `<span class="calendar-list-sep" aria-hidden="true">›</span><span class="calendar-list-sub">${esc(subitemTitle(line.subitem))}</span>`
        : '';
      return `
        <span class="calendar-list-line">
          <span class="calendar-list-main">
            <span class="calendar-list-dot" style="--mark:${esc(line.project.color)}"></span>
            <span class="calendar-list-name">${esc(line.project.name)}</span>
            ${subitem}
          </span>
          <span class="calendar-list-hours-cell">
            <span class="calendar-list-sep" aria-hidden="true">›</span>
            <span class="calendar-list-hours">${formatHours(line.hours)}h</span>
          </span>
        </span>`;
    }
    return `
      <span class="calendar-list-line is-nonproject">
        <span class="calendar-list-main">
          <span class="calendar-list-dot" style="--mark:var(--text-3)"></span>
          <span class="calendar-list-name">${esc(line.category)}</span>
        </span>
        <span class="calendar-list-hours-cell">
          <span class="calendar-list-sep" aria-hidden="true">›</span>
          <span class="calendar-list-hours">${formatHours(line.hours)}h</span>
        </span>
      </span>`;
  }

  function renderCalendarList(period, today, periodSummary) {
    const groups = C.groupEntriesByDate(periodSummary.entries, today)
      .filter(group => group.entries.length > 0);
    if (!groups.length) {
      return `
        <section class="card calendar-card calendar-list-card" aria-label="工时日历列表">
          ${renderCalendarHead(periodSummary)}
          <div class="calendar-list-empty">
            <h3>本期还没有记录</h3>
            <p>切回「日历」视图，可以按日期查看和记录工时。</p>
          </div>
        </section>`;
    }
    const rows = groups.map(group => {
      const date = group.date;
      const isToday = date === today;
      const isWeekendDay = C.isWeekend(date);
      const isOver = group.total > 8;
      const classes = ['calendar-list-day'];
      if (isToday) classes.push('is-today');
      if (isWeekendDay) classes.push('is-weekend');
      if (isOver) classes.push('is-over');
      const dateLabel = C.formatDateCN(date, { includeWeekday: true });
      return `
        <button class="${classes.join(' ')}" type="button" data-action="open-day" data-date="${esc(date)}" aria-label="${esc(dateLabel)}，共 ${formatHours(group.total)} 小时">
          <span class="calendar-list-date">
            <strong class="calendar-list-daynum">${Number(date.slice(8, 10))}</strong>
            <span class="calendar-list-month">${Number(date.slice(5, 7))}月</span>
            <span class="calendar-list-weekday">${esc(C.weekdayCN(date))}</span>
          </span>
          <span class="calendar-list-details">
            ${calendarDayLineItems(group.entries).map(renderCalendarDayLine).join('')}
          </span>
          <span class="calendar-list-chevron" aria-hidden="true">${icon('chevron-right')}</span>
        </button>`;
    }).join('');
    return `
      <section class="card calendar-card calendar-list-card" aria-label="工时日历列表">
        ${renderCalendarHead(periodSummary)}
        <div class="calendar-list">${rows}</div>
        <p class="calendar-list-hint">仅显示本期有记录的日期，点一行查看当天明细</p>
      </section>`;
  }

  function groupEntriesByProject(entries) {
    const groups = [];
    const index = new Map();
    for (const entry of entries || []) {
      const project = findProject(entry.projectId);
      if (!project) continue;
      let item = index.get(project.id);
      if (!item) {
        item = { project, entries: [] };
        index.set(project.id, item);
        groups.push(item);
      }
      item.entries.push(entry);
    }
    return groups;
  }

  function renderDateProjectGroup(project, entries) {
    const total = C.sumEntryHours(entries);
    return `
      <div class="project-group">
        <button class="project-group-head" type="button" data-action="open-project" data-project-id="${esc(project.id)}" aria-label="打开项目 ${esc(project.name)}，当天合计 ${formatHours(total)} 小时">
          <span class="project-group-dot" style="--mark:${esc(project.color)}"></span>
          <span class="project-group-name">${esc(project.name)}</span>
          <span class="project-group-total">${formatHours(total)}h</span>
          ${icon('chevron-right')}
        </button>
        <div class="entry-list">
          ${entries.map(entry => renderEntryRow(project, entry)).join('')}
        </div>
      </div>`;
  }

  function entryScopeHTML(project, entry, nameClass) {
    const subitem = entry.subitemId ? project.subitems.find(sub => sub.id === entry.subitemId) : null;
    if (!subitem) return '<span class="kind-badge kind-direct">项目整体</span>';
    return `${kindBadgeHTML(subitem.kind)}<span class="${nameClass}">${esc(subitemTitle(subitem))}</span>`;
  }

  function renderEntryRow(project, entry) {
    const subitem = entry.subitemId ? project.subitems.find(sub => sub.id === entry.subitemId) : null;
    const label = `编辑 ${C.formatDateCN(entry.date, { includeWeekday: true })} ${project.name} ${subitem ? subitemTitle(subitem) : '项目整体'} ${formatHours(entry.hours)} 小时`;
    return `
      <button class="entry-row" type="button" data-action="edit-entry" data-entry-id="${esc(entry.id)}" aria-label="${esc(label)}">
        <span class="entry-main">
          <span class="entry-line">${entryScopeHTML(project, entry, 'entry-name')}</span>
          ${entry.note ? `<span class="entry-note">${esc(entry.note)}</span>` : ''}
        </span>
        <span class="entry-hours">${formatHours(entry.hours)}h</span>
      </button>`;
  }

  function nonProjectCategory(entry) {
    return entry && entry.category ? entry.category : '其他';
  }

  function renderNonProjectEntryRow(entry, nameClass) {
    const category = nonProjectCategory(entry);
    const label = `编辑非项目时间 ${C.formatDateCN(entry.date, { includeWeekday: true })} ${category} ${formatHours(entry.hours)} 小时`;
    return `
      <button class="entry-row nonproject-row" type="button" data-action="edit-nonproject-entry" data-entry-id="${esc(entry.id)}" aria-label="${esc(label)}">
        <span class="entry-main">
          <span class="entry-line"><span class="kind-badge kind-nonproject">非项目</span><span class="${nameClass}">${esc(category)}</span></span>
          ${entry.note ? `<span class="entry-note">${esc(entry.note)}</span>` : ''}
        </span>
        <span class="entry-hours">${formatHours(entry.hours)}h</span>
      </button>`;
  }

  function renderNonProjectGroup(entries) {
    const total = C.sumEntryHours(entries);
    return `
      <div class="project-group nonproject-group">
        <div class="project-group-head nonproject-head">
          <span class="project-group-dot" style="--mark:var(--text-3)"></span>
          <span class="project-group-name">非项目时间</span>
          <span class="project-group-total">${formatHours(total)}h</span>
        </div>
        <div class="entry-list">
          ${entries.map(entry => renderNonProjectEntryRow(entry, 'entry-name')).join('')}
        </div>
      </div>`;
  }

  function renderDateEntriesHTML(entries) {
    const projectGroups = groupEntriesByProject(entries);
    const nonProjectEntries = (entries || []).filter(isNonProjectEntry);
    return projectGroups.map(item => renderDateProjectGroup(item.project, item.entries)).join('')
      + (nonProjectEntries.length ? renderNonProjectGroup(nonProjectEntries) : '');
  }

  function renderDayNoteCard(date) {
    const note = state.dayNotes && state.dayNotes[date] ? state.dayNotes[date] : '';
    return `
      <section class="card day-note-card" aria-label="工作琐事记录">
        <div class="day-note-head">
          <div>
            <h2>工作琐事记录</h2>
            <p>会议、休假、杂项工作等</p>
          </div>
          ${note ? '<span class="day-note-saved">已保存</span>' : ''}
        </div>
        <textarea class="textarea day-note-input" id="day-note-input" data-date="${esc(date)}" maxlength="2000" rows="3" placeholder="记下这一天的琐事……">${esc(note)}</textarea>
        <div class="day-note-foot">
          <span class="day-note-hint">只保存在本机，可随备份导出</span>
          <button class="btn btn-soft btn-small" type="button" data-action="save-day-note" data-date="${esc(date)}">${icon('check')}保存备注</button>
        </div>
      </section>`;
  }

  /* ------------------------------------------------------------------ */
  /* Day detail                                                          */
  /* ------------------------------------------------------------------ */

  function renderDayNotFound() {
    return `
      <div class="detail-topbar">
        <button class="back-btn" type="button" data-action="go-calendar">${icon('chevron-left')}日历</button>
      </div>
      <section class="card empty-state">
        <div class="empty-icon" aria-hidden="true">${icon('calendar')}</div>
        <h2>日期无法识别</h2>
        <p>请回到日历重新选择日期。</p>
        <button class="btn btn-primary" type="button" data-action="go-calendar">返回日历</button>
      </section>`;
  }

  function renderDayPage(date, today) {
    const entries = C.entriesForDate(state.entries, date);
    const groups = groupEntriesByProject(entries);
    const total = C.sumEntryHours(entries);
    const year = date.slice(0, 4);
    const month = Number(date.slice(5, 7));
    const day = Number(date.slice(8, 10));
    const isToday = date === today;
    const isFuture = date > today;
    const pill = isToday
      ? '<span class="today-pill">今天</span>'
      : (isFuture ? '<span class="today-pill future-pill">未来</span>' : '');
    const detail = entries.length
      ? `<div class="card day-detail-card">${renderDateEntriesHTML(entries)}</div>`
      : `<section class="card empty-state is-compact day-empty-state">
           <h3>这一天还没有工时记录</h3>
           <p>点上方按钮添加当天的项目工时或非项目时间。</p>
         </section>`;
    const countText = entries.length
      ? `${groups.length ? `${groups.length} 个项目 · ` : ''}${entries.length} 条记录`
      : '还没有记录';

    return `
      <div class="detail-topbar">
        <button class="back-btn" type="button" data-action="go-calendar">${icon('chevron-left')}日历</button>
      </div>

      <article class="card day-hero">
        <div class="day-hero-head">
          <div class="date-badge day-badge" aria-hidden="true">
            <strong>${day}</strong>
            <small>${month}月</small>
          </div>
          <div class="day-hero-main">
            <p class="eyebrow">${esc(year)}年</p>
            <h1 class="day-title">${month}月${day}日<span class="day-weekday">${esc(C.weekdayCN(date))}</span></h1>
            ${pill ? `<div class="badge-row">${pill}</div>` : ''}
          </div>
        </div>
        <div class="day-hero-summary">
          <div class="day-total">
            <span>当天合计</span>
            <strong>${formatHours(total)}<small>h</small></strong>
          </div>
          <span class="day-count">${countText}</span>
        </div>
        <div class="day-actions day-actions-stack">
          <button class="btn btn-primary" type="button" data-action="open-entry" data-date="${esc(date)}">${icon('plus')}记一笔工时</button>
          <button class="btn btn-secondary" type="button" data-action="open-nonproject-entry" data-date="${esc(date)}">${icon('clock')}记一笔非项目时间</button>
        </div>
      </article>

      <div class="section-head">
        <h2>当天明细</h2>
      </div>
      ${detail}
      ${renderDayNoteCard(date)}`;
  }

  /* ------------------------------------------------------------------ */
  /* Projects list                                                       */
  /* ------------------------------------------------------------------ */

  function renderProjectsPage(today) {
    const projects = C.sortProjects(state.projects, state.entries, today);
    const activeProjects = projects.filter(project => !C.isCompleted(project));
    const completedProjects = projects.filter(project => C.isCompleted(project));
    const summary = C.summarizeAll(state.projects, state.entries, today);
    const head = `
      <header class="page-head">
        <div class="page-head-main">
          <p class="eyebrow">全部项目</p>
          <h1 class="page-title">项目</h1>
          <p class="page-sub">${state.projects.length ? `共 ${state.projects.length} 个项目 · ${summary.ongoing} 个进行中` : '还没有项目'}</p>
        </div>
        <div class="page-mark" aria-hidden="true">${icon('folder')}</div>
      </header>`;

    if (!state.projects.length) {
      return `
        ${head}
        <section class="card empty-state">
          <div class="empty-icon" aria-hidden="true">${icon('folder')}</div>
          <h2>还没有项目</h2>
          <p>每个项目可以有自己的计划工时、日期和按需创建的自定义子条目。</p>
          <button class="btn btn-primary" type="button" data-action="new-project">${icon('plus')}新建项目</button>
        </section>`;
    }

    const stats = `
      <section class="stat-card" aria-label="项目工时汇总">
        <div class="stat">
          <span class="stat-label">计划工时</span>
          <strong class="stat-value">${formatHours(summary.planned)}<small>h</small></strong>
        </div>
        <div class="stat">
          <span class="stat-label">已用工时</span>
          <strong class="stat-value">${formatHours(summary.actual)}<small>h</small></strong>
        </div>
        <div class="stat">
          <span class="stat-label">剩余工时</span>
          <strong class="stat-value${summary.remaining < 0 ? ' is-negative' : ''}">${formatHours(summary.remaining)}<small>h</small></strong>
        </div>
      </section>`;

    const activeList = activeProjects.length
      ? `<div class="project-list">${activeProjects.map(project => renderProjectCard(project, today)).join('')}</div>`
      : '';
    const completedList = completedProjects.length
      ? `
        <details class="completed-projects">
          <summary class="completed-projects-summary">
            <span class="completed-projects-title">已完成项目</span>
            <span class="completed-projects-count">${completedProjects.length}</span>
            <span class="completed-projects-chevron" aria-hidden="true">${icon('chevron-right')}</span>
          </summary>
          <div class="project-list completed-projects-list">${completedProjects.map(project => renderProjectCard(project, today)).join('')}</div>
        </details>`
      : '';

    return `
      ${head}
      ${stats}
      ${activeList}
      ${completedList}`;
  }

  function renderProjectCard(project, today) {
    const stats = C.getProjectStats(project, state.entries);
    const status = C.getProjectStatus(project, state.entries, today);
    const dateBits = [];
    if (project.startDate) dateBits.push(`<span>开始 ${esc(dateShortSmart(project.startDate, today))}</span>`);
    if (project.dueDate) {
      const overdue = !C.isCompleted(project) && project.dueDate < today;
      dateBits.push(`<span class="${overdue ? 'is-overdue' : ''}">计划完成 ${esc(dateShortSmart(project.dueDate, today))}</span>`);
    }
    if (project.completedDate) dateBits.push(`<span>完成日期 ${esc(dateShortSmart(project.completedDate, today))}</span>`);
    if (!dateBits.length) dateBits.push('<span>未设置开始和完成日期</span>');

    const aria = `打开项目 ${project.name}，计划 ${formatHours(stats.planned)} 小时，已用 ${formatHours(stats.actual)} 小时，剩余 ${formatHours(stats.remaining)} 小时`;

    return `
      <button class="project-card" type="button" data-action="open-project" data-project-id="${esc(project.id)}" aria-label="${esc(aria)}">
        <span class="project-card-top">
          <span class="project-mark" style="--mark:${esc(project.color)}" aria-hidden="true">${esc(projectInitial(project.name))}</span>
          <span class="project-card-main">
            <span class="project-card-name">${esc(project.name)}</span>
            <span class="badge-row">
              ${statusChip(status)}
              ${stats.over ? `<span class="status-chip is-budget">超支 ${formatHours(stats.overBy)}h</span>` : ''}
            </span>
          </span>
          ${icon('chevron-right', 'project-chevron')}
        </span>
        <span class="project-stats">
          <span class="pstat"><span class="pstat-label">计划</span><span class="pstat-value">${formatHours(stats.planned)}<small>h</small></span></span>
          <span class="pstat"><span class="pstat-label">已用</span><span class="pstat-value">${formatHours(stats.actual)}<small>h</small></span></span>
          <span class="pstat"><span class="pstat-label">剩余</span><span class="pstat-value${stats.remaining < 0 ? ' is-negative' : ''}">${formatHours(stats.remaining)}<small>h</small></span></span>
        </span>
        <span class="project-card-foot">
          <span class="project-dates">${dateBits.join('')}</span>
          <span class="progress-wrap" aria-hidden="true">
            ${progressBarHTML(stats.progress, stats.over)}
            <span class="progress-label">${esc(progressText(stats))}</span>
          </span>
        </span>
      </button>`;
  }

  /* ------------------------------------------------------------------ */
  /* Project detail                                                      */
  /* ------------------------------------------------------------------ */

  function renderProjectNotFound() {
    return `
      <header class="page-head">
        <div class="page-head-main">
          <p class="eyebrow">项目</p>
          <h1 class="page-title">未找到项目</h1>
        </div>
      </header>
      <section class="card empty-state">
        <div class="empty-icon" aria-hidden="true">${icon('folder')}</div>
        <h2>这个项目不存在</h2>
        <p>它可能已被删除。返回项目列表看看其他项目。</p>
        <button class="btn btn-primary" type="button" data-action="go-projects">${icon('chevron-left')}返回项目列表</button>
      </section>`;
  }

  function renderProjectPage(project, today) {
    const stats = C.getProjectStats(project, state.entries);
    const status = C.getProjectStatus(project, state.entries, today);
    const subPlansTotal = C.round2(project.subitems.reduce((sum, sub) => sum + C.toNonNegative(sub.plannedHours, 0), 0));
    const subPlansOver = subPlansTotal > stats.planned + 0.0001;
    const projectEntries = C.sortEntriesNewestFirst(state.entries.filter(entry => entry.projectId === project.id));
    const recent = projectEntries.slice(0, 8);

    let deadlineHTML = '';
    if (!C.isCompleted(project) && project.dueDate) {
      const days = C.diffDays(today, project.dueDate);
      if (days !== null) {
        if (days < 0) {
          deadlineHTML = `<p class="detail-deadline is-overdue">已超过计划完成 ${Math.abs(days)} 天</p>`;
        } else if (days === 0) {
          deadlineHTML = '<p class="detail-deadline is-today">计划今天完成</p>';
        } else {
          deadlineHTML = `<p class="detail-deadline">距计划完成还有 ${days} 天</p>`;
        }
      }
    }

    const dueOverdue = !C.isCompleted(project) && project.dueDate && project.dueDate < today;
    const subitemsHTML = project.subitems.length
      ? `<div class="subitem-list">${project.subitems.map(sub => renderSubitemCard(project, sub, today)).join('')}</div>`
      : `<section class="card empty-state is-compact">
           <h3>还没有子条目</h3>
           <p>可以添加 DB、Program、Document 等子条目，分别记录工时。</p>
           <button class="btn btn-primary btn-small" type="button" data-action="open-subitem-form" data-project-id="${esc(project.id)}">${icon('plus')}添加子条目</button>
         </section>`;

    const recentHTML = recent.length
      ? `<div class="card recent-card">${recent.map(entry => renderRecentRow(project, entry)).join('')}</div>
         ${projectEntries.length > recent.length ? `<p class="recent-more">仅显示最近 ${recent.length} 条，其余记录可在日历页查看。</p>` : ''}`
      : `<section class="card empty-state is-compact">
           <h3>还没有工时记录</h3>
           <p>点「记工时」写下第一笔，项目已用和剩余工时就会更新。</p>
         </section>`;

    return `
      <div class="detail-topbar">
        <button class="back-btn" type="button" data-action="go-projects">${icon('chevron-left')}项目</button>
        <button class="icon-btn" type="button" data-action="edit-project" data-project-id="${esc(project.id)}" aria-label="编辑项目">${icon('edit')}</button>
      </div>

      <article class="card detail-hero">
        <div class="detail-title-row">
          <span class="project-mark is-large" style="--mark:${esc(project.color)}" aria-hidden="true">${esc(projectInitial(project.name))}</span>
          <div class="detail-title-main">
            <p class="eyebrow">项目</p>
            <h1 class="detail-name">${esc(project.name)}</h1>
            <div class="badge-row">
              ${statusChip(status)}
              ${stats.over ? `<span class="status-chip is-budget">超支 ${formatHours(stats.overBy)}h</span>` : ''}
            </div>
          </div>
        </div>

        <div class="detail-stats">
          <div class="detail-metric">
            <span class="detail-metric-label">计划工时</span>
            <span class="detail-metric-value">${formatHours(stats.planned)}<small>h</small></span>
          </div>
          <div class="detail-metric">
            <span class="detail-metric-label">已用工时</span>
            <span class="detail-metric-value">${formatHours(stats.actual)}<small>h</small></span>
          </div>
          <div class="detail-metric">
            <span class="detail-metric-label">剩余工时</span>
            <span class="detail-metric-value${stats.remaining < 0 ? ' is-negative' : ''}">${formatHours(stats.remaining)}<small>h</small></span>
          </div>
        </div>

        <div class="detail-progress">
          ${progressBarHTML(stats.progress, stats.over)}
          <span class="progress-label">${esc(progressText(stats))}</span>
        </div>
        ${deadlineHTML}

        <div class="detail-meta-grid">
          <div class="detail-meta">
            <span>开始</span>
            <strong class="${project.startDate ? '' : 'is-muted'}">${project.startDate ? esc(dateMetaSmart(project.startDate, today)) : '未设置'}</strong>
          </div>
          <div class="detail-meta">
            <span>计划完成</span>
            <strong class="${project.dueDate ? (dueOverdue ? 'is-overdue' : '') : 'is-muted'}">${project.dueDate ? esc(dateMetaSmart(project.dueDate, today)) : '未设置'}</strong>
          </div>
          <div class="detail-meta">
            <span>完成日期</span>
            <strong class="${project.completedDate ? '' : 'is-muted'}">${project.completedDate ? esc(dateMetaSmart(project.completedDate, today)) : '未设置'}</strong>
          </div>
        </div>

        <div class="detail-actions">
          <button class="btn btn-primary" type="button" data-action="open-entry" data-project-id="${esc(project.id)}" data-date="${today}">${icon('plus')}记工时</button>
          <button class="btn btn-secondary" type="button" data-action="toggle-project-done" data-project-id="${esc(project.id)}">${icon(C.isCompleted(project) ? 'clock' : 'check')}${C.isCompleted(project) ? '重新开启' : '标记完成'}</button>
        </div>
      </article>

      ${project.note ? `<section class="card note-card"><span>备注</span><p>${esc(project.note)}</p></section>` : ''}

      <div class="section-head">
        <h2>子条目</h2>
        <div class="section-tools">
          <span class="section-meta${subPlansOver ? ' is-warning' : ''}">计划合计 ${formatHours(subPlansTotal)}h${subPlansOver ? ' · 高于项目计划' : ''}</span>
          <button class="text-btn" type="button" data-action="open-subitem-form" data-project-id="${esc(project.id)}">${icon('plus')}添加</button>
        </div>
      </div>
      ${subitemsHTML}

      <div class="section-head">
        <h2>最近工时</h2>
        ${projectEntries.length ? `<span class="section-meta">共 ${projectEntries.length} 条</span>` : ''}
      </div>
      ${recentHTML}`;
  }

  function renderSubitemCard(project, subitem, today) {
    const stats = C.getSubitemStats(project, subitem, state.entries);
    const status = C.getSubitemStatus(project, subitem, state.entries, today);
    const title = subitemTitle(subitem);
    const dateBits = [];
    if (subitem.startDate) dateBits.push(`开始 ${esc(dateShortSmart(subitem.startDate, today))}`);
    if (subitem.dueDate) {
      const overdue = !C.isCompleted(subitem) && subitem.dueDate < today;
      dateBits.push(`<span class="${overdue ? 'is-overdue' : ''}">计划完成 ${esc(dateShortSmart(subitem.dueDate, today))}</span>`);
    }
    if (subitem.completedDate) dateBits.push(`完成日期 ${esc(dateShortSmart(subitem.completedDate, today))}`);
    const datesText = dateBits.length ? dateBits.join(' · ') : '尚未设置日期';
    const editLabel = `编辑子条目 ${title}，计划 ${formatHours(stats.planned)} 小时，已用 ${formatHours(stats.actual)} 小时，剩余 ${formatHours(stats.remaining)} 小时，状态${status.label}`;

    return `
      <article class="card subitem-card">
        <button class="subitem-main" type="button" data-action="open-subitem-form" data-project-id="${esc(project.id)}" data-subitem-id="${esc(subitem.id)}" aria-label="${esc(editLabel)}">
          <span class="subitem-head">
            ${kindBadgeHTML(subitem.kind)}
            <span class="subitem-name">${esc(title)}</span>
            ${statusChip(status)}
          </span>
          <span class="subitem-metrics">
            <span>计划 <b>${formatHours(stats.planned)}h</b></span>
            <span>已用 <b>${formatHours(stats.actual)}h</b></span>
            <span>剩余 <b class="${stats.remaining < 0 ? 'is-negative' : ''}">${formatHours(stats.remaining)}h</b></span>
          </span>
          ${progressBarHTML(stats.progress, stats.over, 'thin')}
        </button>
        <div class="subitem-foot">
          <span class="subitem-dates">${datesText}</span>
          <div class="subitem-actions">
            <button class="btn btn-soft btn-small" type="button" data-action="open-entry" data-project-id="${esc(project.id)}" data-subitem-id="${esc(subitem.id)}" data-date="${today}">${icon('plus')}记工时</button>
            <button class="btn btn-small toggle-done-btn${C.isCompleted(subitem) ? ' is-done' : ''}" type="button" data-action="toggle-subitem-done" data-project-id="${esc(project.id)}" data-subitem-id="${esc(subitem.id)}" aria-label="${C.isCompleted(subitem) ? '重新开启' : '标记完成'}子条目 ${esc(title)}" title="${C.isCompleted(subitem) ? '重新开启' : '标记完成'}">${icon('check')}</button>
          </div>
        </div>
      </article>`;
  }

  function renderRecentRow(project, entry) {
    const subitem = entry.subitemId ? project.subitems.find(sub => sub.id === entry.subitemId) : null;
    const label = `编辑 ${C.formatDateCN(entry.date, { includeWeekday: true })} ${project.name} ${subitem ? subitemTitle(subitem) : '项目整体'} ${formatHours(entry.hours)} 小时`;
    return `
      <button class="recent-row" type="button" data-action="edit-entry" data-entry-id="${esc(entry.id)}" aria-label="${esc(label)}">
        <span class="recent-date">${esc(C.formatDateShort(entry.date))}</span>
        <span class="recent-main">
          <span class="recent-line">${entryScopeHTML(project, entry, 'recent-name')}</span>
          ${entry.note ? `<span class="recent-note">${esc(entry.note)}</span>` : ''}
        </span>
        <span class="recent-hours">${formatHours(entry.hours)}h</span>
      </button>`;
  }

  /* ------------------------------------------------------------------ */
  /* Settings                                                            */
  /* ------------------------------------------------------------------ */

  function storageSizeLabel() {
    const json = JSON.stringify(state);
    let bytes = json.length;
    try { bytes = new Blob([json]).size; } catch (_) { /* keep approximate length */ }
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function renderSettingsPage() {
    const standalone = isStandalone();
    const layoutMode = ui.layoutMode === 'desktop' || ui.layoutMode === 'mobile' ? ui.layoutMode : 'auto';
    let installHTML;
    if (standalone) {
      installHTML = `
        <div class="rules-card">
          <p><strong>已作为主屏幕应用运行。</strong></p>
          <p>首次联网打开后，页面会被缓存；之后即使没有网络也能继续记录。需要更新版本时，联网重新打开一次即可。</p>
        </div>`;
    } else if (isIOS()) {
      installHTML = `
        <ol class="install-steps">
          <li>在 iPhone 上用 Safari 打开本页面。</li>
          <li>点底部工具栏的「分享」按钮。</li>
          <li>向下滑动，选择「添加到主屏幕」，再点「添加」。</li>
          <li>以后从主屏幕图标打开，即可全屏使用。</li>
        </ol>
        <p class="install-note">离线使用需要通过 HTTPS 访问（例如 GitHub Pages、Cloudflare Pages 等）。<br>Safari 标签页和主屏幕应用的数据可能相互独立，建议安装后固定从主屏幕图标打开；切换前先用「文本备份」保存数据。</p>`;
    } else {
      installHTML = `
        <ol class="install-steps">
          <li>在手机浏览器中打开本页面。</li>
          <li>打开浏览器菜单，选择「添加到主屏幕」或「安装应用」。</li>
          <li>从主屏幕图标打开即可全屏使用；首次联网后支持离线。</li>
        </ol>
        <p class="install-note">离线使用需要通过 HTTPS 访问（例如 GitHub Pages、Cloudflare Pages 等）。<br>如果浏览器标签页和主屏幕应用的数据相互独立，建议安装后固定从主屏幕图标打开；切换前先用「文本备份」保存数据。</p>`;
    }

    return `
      <header class="page-head">
        <div class="page-head-main">
          <p class="eyebrow">本机数据</p>
          <h1 class="page-title">设置</h1>
          <p class="page-sub">界面、备份与使用说明</p>
        </div>
        <div class="page-mark" aria-hidden="true">${icon('settings')}</div>
      </header>

      <div class="settings-stack">
        <section class="settings-group">
          <h2 class="section-title">数据与备份</h2>
          <div class="card settings-card">
            <div class="setting-row">
              <span class="setting-icon" aria-hidden="true">${icon('download')}</span>
              <span class="setting-text"><strong>导出备份</strong><span>下载 JSON 文件，可保存到“文件”或 iCloud。</span></span>
              <button class="btn btn-secondary" type="button" data-action="export-backup">导出</button>
            </div>
            <div class="setting-row">
              <span class="setting-icon" aria-hidden="true">${icon('upload')}</span>
              <span class="setting-text"><strong>导入备份</strong><span>从 JSON 文件恢复，会覆盖当前数据。</span></span>
              <button class="btn btn-secondary" type="button" data-action="import-backup">选择文件</button>
            </div>
            <div class="setting-row">
              <span class="setting-icon" aria-hidden="true">${icon('copy')}</span>
              <span class="setting-text"><strong>文本备份与恢复</strong><span>复制文本存到备忘录，或粘贴文本恢复。</span></span>
              <button class="btn btn-secondary" type="button" data-action="open-backup-text">打开</button>
            </div>
            <div class="setting-row">
              <span class="setting-icon is-danger" aria-hidden="true">${icon('trash')}</span>
              <span class="setting-text"><strong>清空所有数据</strong><span>删除全部项目、工时记录、非项目时间和每日备注，并恢复默认子条目模板。</span></span>
              <button class="btn btn-danger" type="button" data-action="clear-data">清空</button>
            </div>
          </div>
        </section>

        <section class="settings-group">
          <h2 class="section-title">界面布局</h2>
          <div class="card settings-card layout-card">
            <div class="setting-row">
              <span class="setting-icon" aria-hidden="true">${icon('monitor')}</span>
              <span class="setting-text"><strong>布局模式</strong><span id="layout-effective-label" aria-live="polite">${esc(layoutStatusText())}</span></span>
            </div>
            <div class="layout-options" role="group" aria-label="界面布局">
              <button class="layout-option${layoutMode === 'auto' ? ' is-active' : ''}" type="button" data-action="set-layout" data-layout-mode="auto" aria-pressed="${layoutMode === 'auto'}">自动</button>
              <button class="layout-option${layoutMode === 'mobile' ? ' is-active' : ''}" type="button" data-action="set-layout" data-layout-mode="mobile" aria-pressed="${layoutMode === 'mobile'}">手机版</button>
              <button class="layout-option${layoutMode === 'desktop' ? ' is-active' : ''}" type="button" data-action="set-layout" data-layout-mode="desktop" aria-pressed="${layoutMode === 'desktop'}">电脑版</button>
            </div>
            <p class="field-help layout-help">自动：窗口宽度达到 1024px 时使用电脑版，否则使用手机版。手动选择会覆盖自动判断并记住。</p>
          </div>
        </section>

        <section class="settings-group">
          <h2 class="section-title">计算规则</h2>
          <div class="card rules-card">
            <p><strong>项目已用工时</strong> = 项目整体直记的工时 + 该项目所有子条目的工时。</p>
            <p><strong>子条目已用工时</strong> = 该子条目下所有日期的工时之和。</p>
            <p><strong>剩余工时</strong> = 计划工时 − 已用工时；超出计划时会显示为负数。</p>
            <p>未来日期记录的工时同样计入已用工时和剩余工时；日历页可以按 7 日（周）或 30 日（当月）查看工时。</p>
            <p>日历页用月历/周历和列表视图查看每天的工时，点日期或列表行可以查看当天的项目、条目、工作琐事备注，并可记录非项目时间。</p>
            <p>非项目时间（休假、会议、培训等）计入当天合计和周期总工时，但不计入任何项目的已用工时和剩余工时。</p>
            <p>日历页中，周末（目前按周六、周日识别为非工作日）有工时会标红；工作日总工时超过 8 小时会标橙（正好 8 小时不触发）；周末优先显示红色。</p>
            <p>日历页可切换「日历」和「列表」视图；列表视图按日期竖排，显示“项目/其他类型 › 子项目（如有）› 工时数”。</p>
            <p>记录工时时，项目选择会按最近一次记录的时间排序，可按名称搜索；项目页里的已完成项目默认折叠。</p>
            <p>新建项目时可以修改、添加或删除子条目模板；模板名称会保存在本机并随备份导出，删除模板不会删除已有项目中的子条目。</p>
            <p>项目计划工时是项目的总预算，<strong>不会</strong>自动用子条目计划相加。子条目计划只用于拆分跟踪。</p>
            <p>项目完成状态由你手动确认；完成日期可以留空或选择未来日期，填写日期不会自动完成项目。</p>
          </div>
        </section>

        <section class="settings-group">
          <h2 class="section-title">添加到主屏幕</h2>
          <div class="card">
            ${installHTML}
          </div>
        </section>

        <section class="settings-group">
          <h2 class="section-title">本机存储</h2>
          <div class="card storage-card">
            <div class="storage-cell"><strong>${state.projects.length}</strong><span>项目</span></div>
            <div class="storage-cell"><strong>${state.entries.length}</strong><span>工时记录</span></div>
            <div class="storage-cell"><strong>${esc(storageSizeLabel())}</strong><span>占用空间</span></div>
          </div>
          <p class="about-line">工时簿 v${esc(APP_VERSION)} · 数据只保存在这台设备的浏览器中，不会上传到任何服务器。<br>更换网址或清除网站数据前，请先导出备份。</p>
        </section>
      </div>`;
  }

  /* ------------------------------------------------------------------ */
  /* Entry sheet                                                         */
  /* ------------------------------------------------------------------ */

  function ownershipOptions(project, selectedId) {
    const options = ['<option value="">项目</option>'];
    for (const subitem of project.subitems) {
      const info = kindInfo(subitem.kind);
      const label = `${info.label} · ${subitemTitle(subitem)}`;
      options.push(`<option value="${esc(subitem.id)}"${subitem.id === selectedId ? ' selected' : ''}>${esc(label)}</option>`);
    }
    return options.join('');
  }

  function defaultEntryProjectId() {
    const recent = C.sortEntriesNewestFirst(state.entries);
    for (const entry of recent) {
      if (state.projects.some(project => project.id === entry.projectId)) return entry.projectId;
    }
    const sorted = C.sortProjects(state.projects, state.entries, C.todayString());
    return sorted.length ? sorted[0].id : '';
  }

  function openEntrySheet(options) {
    const opts = options || {};
    if (!state.projects.length) {
      openProjectForm({
        onCreated: function (projectId) {
          openEntrySheet({
            date: opts.date || C.todayString(),
            projectId,
            subitemId: opts.subitemId || ''
          });
        }
      });
      return;
    }

    const today = C.todayString();
    const editing = opts.entryId ? findEntry(opts.entryId) : null;
    if (opts.entryId && !editing) {
      showToast('没有找到这条工时记录');
      return;
    }

    const initialProjectId = editing
      ? editing.projectId
      : (opts.projectId && findProject(opts.projectId) ? opts.projectId : defaultEntryProjectId());
    if (editing && isNonProjectEntry(editing)) {
      openNonProjectEntrySheet({ entryId: editing.id });
      return;
    }
    const project = findProject(initialProjectId);
    if (!project) {
      showToast('没有找到对应的项目');
      return;
    }

    let initialSubitemId = editing ? (editing.subitemId || '') : (opts.subitemId || '');
    if (initialSubitemId && !project.subitems.some(sub => sub.id === initialSubitemId)) initialSubitemId = '';
    const initialDate = editing ? editing.date : (opts.date && C.isValidDateString(opts.date) ? opts.date : today);
    const initialHours = editing ? formatHours(editing.hours) : '';
    const initialNote = editing ? (editing.note || '') : '';

    const sortedProjects = C.sortProjectsByRecentUse(state.projects, state.entries, today);
    const projectLastUsed = C.projectLastUsedMap(state.entries);
    const projectOptions = sortedProjects.map(item => `<option value="${esc(item.id)}"${item.id === project.id ? ' selected' : ''}>${esc(item.name)}</option>`).join('');
    const pickerOptions = sortedProjects.map(item => {
      const status = C.getProjectStatus(item, state.entries, today);
      const usage = projectLastUsed.get(item.id);
      const recentLabel = usage
        ? `最近 ${C.relativeDayLabel(usage.date, today) || C.formatDateShort(usage.date)}`
        : '尚未记工时';
      const selected = item.id === project.id;
      return `
        <button class="project-picker-option${selected ? ' is-selected' : ''}" type="button" role="option" aria-selected="${selected}" data-project-id="${esc(item.id)}">
          <span class="project-picker-option-dot" style="--mark:${esc(item.color)}"></span>
          <span class="project-picker-option-main">
            <span class="project-picker-option-name">${esc(item.name)}</span>
            <span class="project-picker-option-meta">${esc(status.label)} · ${esc(recentLabel)}</span>
          </span>
          <span class="project-picker-option-check" aria-hidden="true">${icon('check')}</span>
        </button>`;
    }).join('');
    const initialProjectStatus = C.getProjectStatus(project, state.entries, today);
    const projectTriggerMeta = `${initialProjectStatus.label} · 共 ${state.projects.length} 个项目`;
    const quickHours = ['0.5', '1', '1.5', '2', '4', '8'];

    const content = `
      <form class="sheet-form" id="entry-form" novalidate>
        <div class="sheet-body">
          <div class="form-error" role="alert"></div>

          <div class="field">
            <label class="field-label" for="entry-date">日期 <span class="required">*</span><span class="field-hint">可选未来日期</span></label>
            <input class="input" id="entry-date" name="date" type="date" value="${esc(initialDate)}" required>
          </div>

          <div class="field">
            <label class="field-label" for="entry-project-trigger">项目 <span class="required">*</span><span class="field-hint">最近使用优先，可搜索</span></label>
            <select class="visually-hidden" id="entry-project" name="projectId" tabindex="-1" aria-hidden="true">${projectOptions}</select>
            <div class="project-picker">
              <button class="project-picker-trigger" id="entry-project-trigger" type="button" aria-haspopup="listbox" aria-expanded="false">
                <span class="project-picker-trigger-main">
                  <span class="project-picker-current" id="entry-project-current">${esc(project.name)}</span>
                  <span class="project-picker-current-meta" id="entry-project-current-meta">${esc(projectTriggerMeta)}</span>
                </span>
                ${icon('chevron-right', 'project-picker-chevron')}
              </button>
              <div class="project-picker-panel" id="entry-project-panel" hidden>
                <input class="input project-picker-search" id="entry-project-search" type="search" placeholder="搜索项目名称" autocomplete="off" aria-label="搜索项目名称">
                <div class="project-picker-list" role="listbox" aria-label="项目列表">${pickerOptions}</div>
                <p class="project-picker-empty" id="entry-project-empty" hidden>没有找到匹配的项目</p>
              </div>
            </div>
          </div>

          <div class="field">
            <label class="field-label" for="entry-subitem">工时归属 <span class="field-hint">项目或某个子条目</span></label>
            <select class="select" id="entry-subitem" name="subitemId">${ownershipOptions(project, initialSubitemId)}</select>
          </div>

          <div class="field">
            <label class="field-label" for="entry-hours">工时 <span class="required">*</span></label>
            <div class="input-unit-wrap">
              <input class="input" id="entry-hours" name="hours" type="number" inputmode="decimal" step="0.25" min="0.01" max="24" value="${esc(initialHours)}" placeholder="例如 1.5" autocomplete="off" required>
              <span class="input-unit">小时</span>
            </div>
            <div class="quick-hours" aria-label="快捷填入工时">
              ${quickHours.map(hours => `<button class="chip-btn" type="button" data-action="quick-hours" data-hours="${hours}">${hours}h</button>`).join('')}
            </div>
          </div>

          <div class="field">
            <label class="field-label" for="entry-note">备注 <span class="field-hint">可选</span></label>
            <input class="input" id="entry-note" name="note" type="text" maxlength="120" value="${esc(initialNote)}" placeholder="做了什么？" autocomplete="off">
          </div>

          ${editing ? '' : `
            <div class="sheet-switch">
              <span class="sheet-switch-text">休假、会议、培训等不归属项目的时间？</span>
              <button class="btn btn-secondary btn-small" type="button" data-action="open-nonproject-entry" data-date="${esc(initialDate)}">${icon('clock')}记一笔非项目时间</button>
            </div>`}
        </div>
        <div class="sheet-foot">
          ${editing ? `<button class="btn btn-link-danger" type="button" data-action="delete-entry" data-entry-id="${esc(editing.id)}">${icon('trash')}删除</button>` : ''}
          <div class="foot-actions">
            <button class="btn btn-secondary" type="button" data-action="close-sheet">取消</button>
            <button class="btn btn-primary" type="submit">${editing ? '保存修改' : '保存记录'}</button>
          </div>
        </div>
      </form>`;

    openSheet({
      title: editing ? '编辑工时' : '记一笔工时',
      content,
      onMount: function (sheet) {
        const form = sheet.querySelector('#entry-form');
        const dateInput = form.elements.date;
        const projectSelect = form.elements.projectId;
        const subitemSelect = form.elements.subitemId;
        const hoursInput = form.elements.hours;
        const noteInput = form.elements.note;
        const errorBox = form.querySelector('.form-error');
        const projectPickerTrigger = form.querySelector('#entry-project-trigger');
        const projectPickerPanel = form.querySelector('#entry-project-panel');
        const projectPickerSearch = form.querySelector('#entry-project-search');
        const projectPickerEmpty = form.querySelector('#entry-project-empty');
        const projectPickerCurrent = form.querySelector('#entry-project-current');
        const projectPickerMeta = form.querySelector('#entry-project-current-meta');

        function clearError() {
          errorBox.textContent = '';
          errorBox.classList.remove('is-visible');
        }

        function showError(message, focusTarget) {
          errorBox.textContent = message;
          errorBox.classList.add('is-visible');
          errorBox.scrollIntoView({ block: 'nearest' });
          if (focusTarget) focusTarget.focus();
        }

        function syncQuickChips() {
          const value = Number(hoursInput.value);
          form.querySelectorAll('.chip-btn').forEach(button => {
            button.classList.toggle('is-active', button.dataset.hours === String(value) && hoursInput.value !== '');
          });
        }

        projectSelect.addEventListener('change', function () {
          const selectedProject = findProject(projectSelect.value);
          subitemSelect.innerHTML = ownershipOptions(selectedProject || { subitems: [] }, '');
          syncProjectPicker();
          clearError();
        });

        function syncProjectPicker() {
          const selectedProject = findProject(projectSelect.value);
          if (selectedProject) {
            const status = C.getProjectStatus(selectedProject, state.entries, today);
            projectPickerCurrent.textContent = selectedProject.name;
            projectPickerMeta.textContent = `${status.label} · 共 ${state.projects.length} 个项目`;
          }
          projectPickerPanel.querySelectorAll('.project-picker-option').forEach(option => {
            const selected = option.dataset.projectId === projectSelect.value;
            option.classList.toggle('is-selected', selected);
            option.setAttribute('aria-selected', String(selected));
          });
        }

        function filterProjectOptions(query) {
          const needle = String(query || '').trim().toLowerCase();
          let visible = 0;
          projectPickerPanel.querySelectorAll('.project-picker-option').forEach(option => {
            const nameNode = option.querySelector('.project-picker-option-name');
            const name = nameNode ? nameNode.textContent.toLowerCase() : '';
            const show = !needle || name.includes(needle);
            option.hidden = !show;
            if (show) visible += 1;
          });
          projectPickerEmpty.hidden = visible > 0;
        }

        function setProjectPickerOpen(open) {
          projectPickerPanel.hidden = !open;
          projectPickerTrigger.setAttribute('aria-expanded', String(open));
          projectPickerTrigger.classList.toggle('is-open', open);
          projectPickerSearch.value = '';
          filterProjectOptions('');
          if (open) {
            projectPickerPanel.scrollIntoView({ block: 'nearest' });
            projectPickerSearch.focus();
          }
        }

        projectPickerTrigger.addEventListener('click', function () {
          setProjectPickerOpen(projectPickerPanel.hidden);
        });
        projectPickerSearch.addEventListener('input', function () {
          filterProjectOptions(projectPickerSearch.value);
        });
        projectPickerSearch.addEventListener('keydown', function (event) {
          if (event.key === 'Enter') event.preventDefault();
        });
        projectPickerPanel.addEventListener('click', function (event) {
          const option = event.target.closest('.project-picker-option');
          if (!option) return;
          const nextProjectId = option.dataset.projectId;
          if (projectSelect.value !== nextProjectId) {
            projectSelect.value = nextProjectId;
            projectSelect.dispatchEvent(new Event('change', { bubbles: true }));
          }
          setProjectPickerOpen(false);
          projectPickerTrigger.focus();
          clearError();
        });
        form.addEventListener('click', function (event) {
          if (!projectPickerPanel.hidden && !event.target.closest('.project-picker')) {
            setProjectPickerOpen(false);
          }
        });
        form.addEventListener('keydown', function (event) {
          if (event.key === 'Escape' && !projectPickerPanel.hidden) {
            event.preventDefault();
            event.stopPropagation();
            setProjectPickerOpen(false);
            projectPickerTrigger.focus();
          }
        });
        syncProjectPicker();

        hoursInput.addEventListener('input', function () {
          syncQuickChips();
          clearError();
        });

        form.querySelectorAll('.chip-btn').forEach(button => {
          button.addEventListener('click', function () {
            hoursInput.value = button.dataset.hours;
            syncQuickChips();
            clearError();
          });
        });

        syncQuickChips();

        form.addEventListener('submit', function (event) {
          event.preventDefault();
          clearError();

          const date = dateInput.value;
          const projectId = projectSelect.value;
          const selectedProject = findProject(projectId);
          const subitemId = subitemSelect.value;
          const rawHours = String(hoursInput.value || '').trim();
          const hours = C.round2(rawHours);
          const note = noteInput.value.trim();

          if (!C.isValidDateString(date)) return showError('请选择日期。', dateInput);
          if (!selectedProject) return showError('请选择项目。', projectPickerTrigger);
          if (!rawHours || !Number.isFinite(Number(rawHours)) || hours <= 0) return showError('请输入大于 0 的工时，例如 1.5。', hoursInput);
          if (hours > 24) return showError('单条记录的工时不能超过 24 小时。', hoursInput);
          if (subitemId && !selectedProject.subitems.some(sub => sub.id === subitemId)) {
            return showError('所选的子条目不存在，请重新选择。', subitemSelect);
          }

          if (editing) {
            editing.type = 'project';
            editing.date = date;
            editing.projectId = projectId;
            editing.subitemId = subitemId || '';
            editing.hours = hours;
            editing.note = note;
          } else {
            state.entries.push({
              id: C.uid('e'),
              type: 'project',
              date,
              projectId,
              subitemId: subitemId || '',
              hours,
              note,
              createdAt: Date.now()
            });
          }

          const saved = saveState();
          closeSheet();
          render();
          if (saved) showToast(editing ? '工时记录已更新' : `已记录 ${formatHours(hours)} 小时`);
        });
      }
    });
  }

  function openNonProjectEntrySheet(options) {
    const opts = options || {};
    const today = C.todayString();
    const editing = opts.entryId ? findEntry(opts.entryId) : null;
    if (opts.entryId && (!editing || !isNonProjectEntry(editing))) {
      showToast('没有找到这条非项目时间');
      return;
    }
    const initialDate = editing
      ? editing.date
      : (opts.date && C.isValidDateString(opts.date) ? opts.date : today);
    const initialCategory = editing && C.NON_PROJECT_CATEGORIES.includes(editing.category)
      ? editing.category
      : '休假';
    const initialHours = editing ? formatHours(editing.hours) : '';
    const initialNote = editing ? (editing.note || '') : '';
    const quickHours = ['0.5', '1', '1.5', '2', '4', '8'];
    const categoryOptions = C.NON_PROJECT_CATEGORIES.map(category => `
      <label>
        <input type="radio" name="category" value="${esc(category)}"${category === initialCategory ? ' checked' : ''}>
        <span>${esc(category)}</span>
      </label>`).join('');

    const content = `
      <form class="sheet-form" id="nonproject-form" novalidate>
        <div class="sheet-body">
          <div class="form-error" role="alert"></div>

          <div class="field">
            <label class="field-label" for="nonproject-date">日期 <span class="required">*</span><span class="field-hint">可选未来日期</span></label>
            <input class="input" id="nonproject-date" name="date" type="date" value="${esc(initialDate)}" required>
          </div>

          <div class="field">
            <span class="field-label">类型 <span class="required">*</span></span>
            <div class="segmented four" role="radiogroup" aria-label="非项目时间类型">${categoryOptions}</div>
          </div>

          <div class="field">
            <label class="field-label" for="nonproject-hours">工时 <span class="required">*</span></label>
            <div class="input-unit-wrap">
              <input class="input" id="nonproject-hours" name="hours" type="number" inputmode="decimal" step="0.25" min="0.01" max="24" value="${esc(initialHours)}" placeholder="例如 1" autocomplete="off" required>
              <span class="input-unit">小时</span>
            </div>
            <div class="quick-hours" aria-label="快捷填入工时">
              ${quickHours.map(hours => `<button class="chip-btn" type="button" data-action="quick-hours" data-hours="${hours}">${hours}h</button>`).join('')}
            </div>
          </div>

          <div class="field">
            <label class="field-label" for="nonproject-note">备注 <span class="field-hint">可选</span></label>
            <input class="input" id="nonproject-note" name="note" type="text" maxlength="160" value="${esc(initialNote)}" placeholder="例如：年假、周会、安全培训" autocomplete="off">
          </div>
        </div>
        <div class="sheet-foot">
          ${editing ? `<button class="btn btn-link-danger" type="button" data-action="delete-nonproject-entry" data-entry-id="${esc(editing.id)}">${icon('trash')}删除</button>` : ''}
          <div class="foot-actions">
            <button class="btn btn-secondary" type="button" data-action="close-sheet">取消</button>
            <button class="btn btn-primary" type="submit">${editing ? '保存修改' : '保存记录'}</button>
          </div>
        </div>
      </form>`;

    openSheet({
      title: editing ? '编辑非项目时间' : '记一笔非项目时间',
      content,
      onMount: function (sheet) {
        const form = sheet.querySelector('#nonproject-form');
        const dateInput = form.elements.date;
        const hoursInput = form.elements.hours;
        const errorBox = form.querySelector('.form-error');

        function clearError() {
          errorBox.textContent = '';
          errorBox.classList.remove('is-visible');
        }

        function showError(message, focusTarget) {
          errorBox.textContent = message;
          errorBox.classList.add('is-visible');
          errorBox.scrollIntoView({ block: 'nearest' });
          if (focusTarget) focusTarget.focus();
        }

        function syncQuickChips() {
          const value = Number(hoursInput.value);
          form.querySelectorAll('.chip-btn').forEach(button => {
            button.classList.toggle('is-active', button.dataset.hours === String(value) && hoursInput.value !== '');
          });
        }

        hoursInput.addEventListener('input', function () {
          syncQuickChips();
          clearError();
        });
        form.querySelectorAll('.input').forEach(input => {
          input.addEventListener('input', clearError);
        });
        syncQuickChips();

        form.addEventListener('submit', function (event) {
          event.preventDefault();
          clearError();

          const date = dateInput.value;
          const categoryInput = form.querySelector('input[name="category"]:checked');
          const category = categoryInput ? categoryInput.value : '';
          const rawHours = String(hoursInput.value || '').trim();
          const hours = C.round2(rawHours);
          const note = form.elements.note.value.trim();

          if (!C.isValidDateString(date)) return showError('请选择日期。', dateInput);
          if (!C.NON_PROJECT_CATEGORIES.includes(category)) return showError('请选择非项目时间类型。');
          if (!rawHours || !Number.isFinite(Number(rawHours)) || hours <= 0) return showError('请输入大于 0 的工时，例如 1。', hoursInput);
          if (hours > 24) return showError('单条记录的工时不能超过 24 小时。', hoursInput);

          if (editing) {
            editing.type = 'nonproject';
            editing.date = date;
            editing.projectId = '';
            editing.subitemId = '';
            editing.category = category;
            editing.hours = hours;
            editing.note = note;
          } else {
            state.entries.push({
              id: C.uid('e'),
              type: 'nonproject',
              date,
              projectId: '',
              subitemId: '',
              category,
              hours,
              note,
              createdAt: Date.now()
            });
          }

          const saved = saveState();
          closeSheet();
          render();
          if (saved) showToast(editing ? '非项目时间已更新' : `已记录 ${formatHours(hours)} 小时非项目时间`);
        });
      }
    });
  }

  async function deleteNonProjectEntry(entryId) {
    const entry = findEntry(entryId);
    if (!entry || !isNonProjectEntry(entry)) {
      closeSheet();
      return;
    }
    const ok = await confirmAction({
      title: '删除这条非项目时间？',
      message: `${C.formatDateCN(entry.date, { includeWeekday: true })}\n${nonProjectCategory(entry)} · ${formatHours(entry.hours)}h\n删除后，当天和周期的工时统计会更新，项目工时不变。`,
      confirmText: '删除',
      cancelText: '保留',
      danger: true
    });
    if (!ok) return;
    state.entries = state.entries.filter(item => item.id !== entryId);
    const saved = saveState();
    closeSheet();
    render();
    if (saved) showToast('非项目时间已删除');
  }

  async function deleteEntry(entryId) {
    const entry = findEntry(entryId);
    if (!entry) {
      closeSheet();
      return;
    }
    const project = findProject(entry.projectId);
    const subitem = project && entry.subitemId ? project.subitems.find(sub => sub.id === entry.subitemId) : null;
    const scope = subitem ? `${kindInfo(subitem.kind).label} · ${subitemTitle(subitem)}` : '项目整体';
    const ok = await confirmAction({
      title: '删除这条工时记录？',
      message: `${C.formatDateCN(entry.date, { includeWeekday: true })}\n${project ? project.name : '项目'} · ${scope} · ${formatHours(entry.hours)}h\n删除后，项目和子条目的工时统计会立即更新。`,
      confirmText: '删除',
      cancelText: '保留',
      danger: true
    });
    if (!ok) return;
    state.entries = state.entries.filter(item => item.id !== entryId);
    const saved = saveState();
    closeSheet();
    render();
    if (saved) showToast('工时记录已删除');
  }

  function saveDayNote(date, text) {
    if (!C.isValidDateString(date)) return;
    if (!state.dayNotes || typeof state.dayNotes !== 'object') state.dayNotes = {};
    const cleaned = String(text || '').trim();
    if (cleaned) state.dayNotes[date] = cleaned;
    else delete state.dayNotes[date];
    const saved = saveState();
    render();
    if (saved) showToast(cleaned ? '备注已保存' : '备注已清空');
  }

  /* ------------------------------------------------------------------ */
  /* Project form                                                        */
  /* ------------------------------------------------------------------ */

  function openProjectForm(options) {
    const opts = options || {};
    const editing = opts.projectId ? findProject(opts.projectId) : null;
    if (opts.projectId && !editing) {
      showToast('没有找到这个项目');
      return;
    }
    const today = C.todayString();
    const project = editing || {
      name: DEFAULT_PROJECT_NAME,
      plannedHours: '',
      startDate: today,
      dueDate: '',
      completedDate: '',
      completed: false,
      note: '',
      subitems: []
    };
    function templateRowHTML(template, checked) {
      const id = esc(template.id);
      return `
        <div class="template-row" data-template-id="${id}">
          <input class="template-check" type="checkbox" id="template-${id}" value="${id}"${checked ? ' checked' : ''} aria-label="本次创建这个子条目">
          <input class="input template-name-input" type="text" maxlength="30" value="${esc(template.name || '')}" placeholder="子条目名称" autocomplete="off" aria-label="子条目模板名称">
          <span class="template-hours input-unit-wrap">
            <input class="input template-hours-input" id="template-hours-${id}" type="number" inputmode="decimal" min="0" step="0.25" placeholder="0" autocomplete="off" aria-label="子条目计划工时"${checked ? '' : ' disabled'}>
            <span class="input-unit">h</span>
          </span>
          <button class="template-remove" type="button" aria-label="删除这个子条目模板">${icon('close')}</button>
        </div>`;
    }
    const templates = Array.isArray(state.subitemTemplates)
      ? state.subitemTemplates
      : C.defaultSubitemTemplates();
    const templateRows = templates.map(template => templateRowHTML(template, false)).join('');

    const content = `
      <form class="sheet-form" id="project-form" novalidate>
        <div class="sheet-body">
          <div class="form-error" role="alert"></div>

          <div class="field">
            <label class="field-label" for="project-name">项目名称 <span class="required">*</span></label>
            <input class="input" id="project-name" name="name" type="text" maxlength="60" value="${esc(project.name)}" placeholder="例如：官网改版" autocomplete="off" required>
          </div>

          <div class="field">
            <label class="field-label" for="project-planned">计划工时 <span class="required">*</span></label>
            <div class="input-unit-wrap">
              <input class="input" id="project-planned" name="plannedHours" type="number" inputmode="decimal" min="0.01" step="0.25" value="${editing ? formatHours(project.plannedHours) : ''}" placeholder="例如 40" autocomplete="off" required>
              <span class="input-unit">小时</span>
            </div>
          </div>

          <div class="field-row">
            <div class="field">
              <label class="field-label" for="project-start">开始日期</label>
              <input class="input" id="project-start" name="startDate" type="date" value="${esc(project.startDate || '')}">
            </div>
            <div class="field">
              <label class="field-label" for="project-due">计划完成</label>
              <input class="input" id="project-due" name="dueDate" type="date" value="${esc(project.dueDate || '')}">
            </div>
          </div>

          <div class="field">
            <label class="field-label" for="project-completed">完成日期 <span class="field-hint">可留空，可选未来日期</span></label>
            <input class="input" id="project-completed" name="completedDate" type="date" value="${esc(project.completedDate || '')}">
            <span class="field-help">填写日期不会自动完成项目；完成状态请在项目详情手动确认。</span>
          </div>

          ${editing ? '' : `
            <div class="field">
              <span class="field-label">子条目模板 <span class="field-hint">可改名、添加或删除</span></span>
              <div class="template-list">${templateRows}</div>
              <button class="btn btn-secondary btn-small template-add" type="button">${icon('plus')}添加子条目</button>
              <div class="info-banner">
                ${icon('info')}
                <span>模板默认都不勾选；可修改名称或添加自己的子条目，勾选后创建项目时会按模板生成。创建项目后会记住这些模板，删除模板不会删除已有项目里的子条目。</span>
              </div>
            </div>`}

          <div class="field">
            <label class="field-label" for="project-note">备注 <span class="field-hint">可选</span></label>
            <textarea class="textarea" id="project-note" name="note" maxlength="500" placeholder="补充说明、交付范围等">${esc(project.note || '')}</textarea>
          </div>
        </div>
        <div class="sheet-foot">
          ${editing ? `<button class="btn btn-link-danger" type="button" data-action="delete-project" data-project-id="${esc(editing.id)}">${icon('trash')}删除</button>` : ''}
          <div class="foot-actions">
            <button class="btn btn-secondary" type="button" data-action="close-sheet">取消</button>
            <button class="btn btn-primary" type="submit">${editing ? '保存修改' : '创建项目'}</button>
          </div>
        </div>
      </form>`;

    openSheet({
      title: editing ? '编辑项目' : '新建项目',
      content,
      onMount: function (sheet) {
        const form = sheet.querySelector('#project-form');
        const nameInput = form.elements.name;
        const plannedInput = form.elements.plannedHours;
        const startInput = form.elements.startDate;
        const dueInput = form.elements.dueDate;
        const completedInput = form.elements.completedDate;
        const noteInput = form.elements.note;
        const errorBox = form.querySelector('.form-error');

        function clearError() {
          errorBox.textContent = '';
          errorBox.classList.remove('is-visible');
        }

        function showError(message, focusTarget) {
          errorBox.textContent = message;
          errorBox.classList.add('is-visible');
          errorBox.scrollIntoView({ block: 'nearest' });
          if (focusTarget) focusTarget.focus();
        }

        form.querySelectorAll('.input').forEach(input => {
          input.addEventListener('input', clearError);
        });

        function syncTemplateRows() {
          form.querySelectorAll('.template-row').forEach(row => {
            const check = row.querySelector('.template-check');
            const hoursInput = row.querySelector('.template-hours-input');
            const selected = Boolean(check && check.checked);
            row.classList.toggle('is-selected', selected);
            if (hoursInput) hoursInput.disabled = !selected;
          });
        }
        const templateList = form.querySelector('.template-list');
        if (templateList) {
          templateList.addEventListener('input', function (event) {
            if (event.target.closest('.template-name-input') || event.target.closest('.template-hours-input')) clearError();
          });
          templateList.addEventListener('change', function (event) {
            if (event.target.closest('.template-check')) {
              syncTemplateRows();
              clearError();
            }
          });
        }
        form.addEventListener('click', function (event) {
          const addButton = event.target.closest('.template-add');
          if (addButton && templateList) {
            const id = C.uid('tpl');
            templateList.insertAdjacentHTML('beforeend', templateRowHTML({ id, name: '' }, true));
            syncTemplateRows();
            clearError();
            const newRow = templateList.lastElementChild;
            const newName = newRow ? newRow.querySelector('.template-name-input') : null;
            if (newName) newName.focus();
            return;
          }
          const removeButton = event.target.closest('.template-remove');
          if (removeButton) {
            const row = removeButton.closest('.template-row');
            if (row) row.remove();
            clearError();
          }
        });
        syncTemplateRows();

        form.addEventListener('submit', function (event) {
          event.preventDefault();
          clearError();

          const name = nameInput.value.trim();
          const rawPlanned = String(plannedInput.value || '').trim();
          const plannedHours = C.round2(rawPlanned);
          const startDate = startInput.value;
          const dueDate = dueInput.value;
          const completedDate = completedInput.value;
          const note = noteInput.value.trim();

          if (!name) return showError('请填写项目名称。', nameInput);
          if (!rawPlanned || !Number.isFinite(Number(rawPlanned)) || plannedHours <= 0) return showError('请输入大于 0 的计划工时，例如 40。', plannedInput);
          if (plannedHours > 100000) return showError('计划工时看起来太大了，请检查输入。', plannedInput);
          if (startDate && !C.isValidDateString(startDate)) return showError('开始日期格式不正确。', startInput);
          if (dueDate && !C.isValidDateString(dueDate)) return showError('计划完成日期格式不正确。', dueInput);
          if (completedDate && !C.isValidDateString(completedDate)) return showError('完成日期格式不正确。', completedInput);
          if (startDate && dueDate && dueDate < startDate) return showError('计划完成日期不能早于开始日期。', dueInput);
          if (startDate && completedDate && completedDate < startDate) return showError('完成日期不能早于开始日期。', completedInput);

          let selectedTemplates = [];
          let templateLibrary = null;
          if (!editing) {
            templateLibrary = [];
            const seenTemplateNames = new Set();
            for (const row of form.querySelectorAll('.template-row')) {
              const check = row.querySelector('.template-check');
              const nameField = row.querySelector('.template-name-input');
              const hoursField = row.querySelector('.template-hours-input');
              const templateName = String(nameField && nameField.value || '').trim();
              const checked = Boolean(check && check.checked);
              if (!templateName) {
                if (checked) return showError('请填写子条目名称。', nameField);
                continue;
              }
              const nameKey = templateName.toLowerCase();
              if (seenTemplateNames.has(nameKey)) {
                return showError(`子条目「${templateName}」重复了，请改个名称。`, nameField);
              }
              seenTemplateNames.add(nameKey);
              templateLibrary.push({ id: row.dataset.templateId || C.uid('tpl'), name: templateName });
              if (!checked) continue;
              const raw = String(hoursField && hoursField.value || '').trim();
              if (raw !== '' && (!Number.isFinite(Number(raw)) || Number(raw) < 0)) {
                return showError(`「${templateName}」的计划工时应为不小于 0 的数字。`, hoursField);
              }
              selectedTemplates.push({
                kind: kindIdForTemplateName(templateName),
                name: templateName,
                plannedHours: C.round2(raw === '' ? 0 : raw)
              });
            }
          }

          if (editing) {
            editing.name = name;
            editing.plannedHours = plannedHours;
            editing.startDate = startDate;
            editing.dueDate = dueDate;
            editing.completedDate = completedDate;
            editing.note = note;
            const saved = saveState();
            closeSheet();
            render();
            if (saved) showToast('项目已更新');
            return;
          }

          const newProject = {
            id: C.uid('p'),
            name,
            plannedHours,
            startDate,
            dueDate,
            completedDate,
            completed: false,
            note,
            color: C.pickProjectColor(state.projects),
            subitems: selectedTemplates.map(item => ({
              id: C.uid('s'),
              kind: item.kind,
              name: item.name,
              plannedHours: item.plannedHours,
              startDate: '',
              dueDate: '',
              completedDate: '',
              completed: false,
              note: ''
            })),
            createdAt: Date.now()
          };
          state.subitemTemplates = templateLibrary;
          state.projects.push(newProject);
          const saved = saveState();
          closeSheet();

          if (typeof opts.onCreated === 'function') {
            render();
            opts.onCreated(newProject.id);
          } else {
            navigateTo(`#/projects/${encodeURIComponent(newProject.id)}`);
            if (saved) showToast('项目已创建');
          }
        });
      }
    });
  }

  async function deleteProject(projectId) {
    const project = findProject(projectId);
    if (!project) {
      closeSheet();
      return;
    }
    const entryCount = state.entries.filter(entry => entry.projectId === projectId).length;
    const ok = await confirmAction({
      title: '删除这个项目？',
      message: `「${project.name}」及其 ${project.subitems.length} 个子条目、${entryCount} 条工时记录将被永久删除，无法恢复。`,
      confirmText: '删除项目',
      cancelText: '保留',
      danger: true
    });
    if (!ok) return;

    state.projects = state.projects.filter(item => item.id !== projectId);
    state.entries = state.entries.filter(entry => entry.projectId !== projectId);
    const saved = saveState();
    closeSheet();
    navigateTo('#/projects');
    if (saved) showToast('项目已删除');
  }

  /* ------------------------------------------------------------------ */
  /* Subitem form                                                        */
  /* ------------------------------------------------------------------ */

  function openSubitemForm(options) {
    const opts = options || {};
    const project = findProject(opts.projectId);
    if (!project) {
      showToast('没有找到这个项目');
      return;
    }
    const editing = opts.subitemId ? project.subitems.find(sub => sub.id === opts.subitemId) : null;
    if (opts.subitemId && !editing) {
      showToast('没有找到这个子条目');
      return;
    }
    let defaultKind = 'Program';
    if (!editing) {
      const missing = C.KINDS.find(kind => !project.subitems.some(sub => sub.kind === kind.id));
      if (missing) defaultKind = missing.id;
    }
    const subitem = editing || {
      kind: defaultKind,
      name: '',
      plannedHours: 0,
      startDate: '',
      dueDate: '',
      completedDate: '',
      completed: false,
      note: ''
    };

    const subitemKinds = C.KINDS.concat([C.CUSTOM_KIND]);
    const segmented = subitemKinds.map(kind => `
      <label>
        <input type="radio" name="kind" value="${kind.id}"${subitem.kind === kind.id ? ' checked' : ''}>
        <span>${icon(kindIcon(kind.id))}${esc(kind.title)}</span>
      </label>`).join('');
    const nameValue = editing
      ? (editing.kind === 'Custom' ? (editing.name || '') : (editing.name !== kindInfo(editing.kind).label ? editing.name : ''))
      : '';

    const content = `
      <form class="sheet-form" id="subitem-form" novalidate>
        <div class="sheet-body">
          <div class="form-error" role="alert"></div>

          <div class="field">
            <span class="field-label">子条目类型</span>
            <div class="segmented two-col" role="radiogroup" aria-label="子条目类型">${segmented}</div>
          </div>

          <div class="field">
            <label class="field-label" for="subitem-name">名称 <span class="field-hint">自定义时必填</span></label>
            <input class="input" id="subitem-name" name="name" type="text" maxlength="40" value="${esc(nameValue)}" placeholder="例如：总体方案" autocomplete="off">
            <span class="field-help">选择「自定义」时需要填写名称；其他类型留空时会使用类型名称（如 Program）。</span>
          </div>

          <div class="field">
            <label class="field-label" for="subitem-planned">计划工时 <span class="required">*</span></label>
            <div class="input-unit-wrap">
              <input class="input" id="subitem-planned" name="plannedHours" type="number" inputmode="decimal" min="0" step="0.25" value="${formatHours(subitem.plannedHours)}" placeholder="0" autocomplete="off" required>
              <span class="input-unit">小时</span>
            </div>
          </div>

          <div class="field-row">
            <div class="field">
              <label class="field-label" for="subitem-start">开始日期</label>
              <input class="input" id="subitem-start" name="startDate" type="date" value="${esc(subitem.startDate || '')}">
            </div>
            <div class="field">
              <label class="field-label" for="subitem-due">计划完成</label>
              <input class="input" id="subitem-due" name="dueDate" type="date" value="${esc(subitem.dueDate || '')}">
            </div>
          </div>

          <div class="field">
            <label class="field-label" for="subitem-completed">完成日期 <span class="field-hint">可留空，可选未来日期</span></label>
            <input class="input" id="subitem-completed" name="completedDate" type="date" value="${esc(subitem.completedDate || '')}">
            <span class="field-help">填写日期不会自动完成子条目；完成状态请用子条目右侧的 ✓ 手动切换。</span>
          </div>

          <div class="field">
            <label class="field-label" for="subitem-note">备注 <span class="field-hint">可选</span></label>
            <textarea class="textarea" id="subitem-note" name="note" maxlength="300" placeholder="补充说明">${esc(subitem.note || '')}</textarea>
          </div>
        </div>
        <div class="sheet-foot">
          ${editing ? `<button class="btn btn-link-danger" type="button" data-action="delete-subitem" data-project-id="${esc(project.id)}" data-subitem-id="${esc(editing.id)}">${icon('trash')}删除</button>` : ''}
          <div class="foot-actions">
            <button class="btn btn-secondary" type="button" data-action="close-sheet">取消</button>
            <button class="btn btn-primary" type="submit">${editing ? '保存修改' : '添加子条目'}</button>
          </div>
        </div>
      </form>`;

    openSheet({
      title: editing ? '编辑子条目' : '添加子条目',
      content,
      onMount: function (sheet) {
        const form = sheet.querySelector('#subitem-form');
        const errorBox = form.querySelector('.form-error');

        function clearError() {
          errorBox.textContent = '';
          errorBox.classList.remove('is-visible');
        }

        function showError(message, focusTarget) {
          errorBox.textContent = message;
          errorBox.classList.add('is-visible');
          errorBox.scrollIntoView({ block: 'nearest' });
          if (focusTarget) focusTarget.focus();
        }

        form.querySelectorAll('.input').forEach(input => {
          input.addEventListener('input', clearError);
        });

        form.addEventListener('submit', function (event) {
          event.preventDefault();
          clearError();

          const kindInput = form.querySelector('input[name="kind"]:checked');
          const kind = kindInput ? kindInput.value : 'Program';
          if (!C.KIND_BY_ID[kind]) return showError('请选择子条目类型。');
          const nameRaw = form.elements.name.value.trim();
          const name = nameRaw || kindInfo(kind).label;
          const rawPlanned = String(form.elements.plannedHours.value || '').trim();
          const plannedHours = C.round2(rawPlanned === '' ? 0 : rawPlanned);
          const startDate = form.elements.startDate.value;
          const dueDate = form.elements.dueDate.value;
          const completedDate = form.elements.completedDate.value;
          const note = form.elements.note.value.trim();

          if (rawPlanned !== '' && (!Number.isFinite(Number(rawPlanned)) || Number(rawPlanned) < 0)) {
            return showError('计划工时应为不小于 0 的数字。', form.elements.plannedHours);
          }
          if (kind === 'Custom' && !nameRaw) return showError('请填写自定义子条目的名称。', form.elements.name);
          if (plannedHours > 100000) return showError('计划工时看起来太大了，请检查输入。', form.elements.plannedHours);
          if (startDate && !C.isValidDateString(startDate)) return showError('开始日期格式不正确。', form.elements.startDate);
          if (dueDate && !C.isValidDateString(dueDate)) return showError('计划完成日期格式不正确。', form.elements.dueDate);
          if (completedDate && !C.isValidDateString(completedDate)) return showError('完成日期格式不正确。', form.elements.completedDate);
          if (startDate && dueDate && dueDate < startDate) return showError('计划完成日期不能早于开始日期。', form.elements.dueDate);
          if (startDate && completedDate && completedDate < startDate) return showError('完成日期不能早于开始日期。', form.elements.completedDate);

          if (editing) {
            editing.kind = kind;
            editing.name = name;
            editing.plannedHours = plannedHours;
            editing.startDate = startDate;
            editing.dueDate = dueDate;
            editing.completedDate = completedDate;
            editing.note = note;
          } else {
            project.subitems.push({
              id: C.uid('s'),
              kind,
              name,
              plannedHours,
              startDate,
              dueDate,
              completedDate,
              completed: false,
              note
            });
          }

          const saved = saveState();
          closeSheet();
          render();
          if (saved) showToast(editing ? '子条目已更新' : '子条目已添加');
        });
      }
    });
  }

  async function deleteSubitem(projectId, subitemId) {
    const project = findProject(projectId);
    const subitem = project && project.subitems.find(sub => sub.id === subitemId);
    if (!project || !subitem) {
      closeSheet();
      return;
    }
    const count = state.entries.filter(entry => entry.projectId === projectId && entry.subitemId === subitemId).length;
    const ok = await confirmAction({
      title: '删除这个子条目？',
      message: `子条目「${subitemTitle(subitem)}」（${kindInfo(subitem.kind).label}）及其 ${count} 条工时记录将被永久删除。项目已用工时也会相应减少。`,
      confirmText: '删除子条目',
      cancelText: '保留',
      danger: true
    });
    if (!ok) return;

    project.subitems = project.subitems.filter(sub => sub.id !== subitemId);
    state.entries = state.entries.filter(entry => !(entry.projectId === projectId && entry.subitemId === subitemId));
    const saved = saveState();
    closeSheet();
    render();
    if (saved) showToast('子条目已删除');
  }

  /* ------------------------------------------------------------------ */
  /* Completion toggles                                                  */
  /* ------------------------------------------------------------------ */

  async function toggleProjectDone(projectId) {
    const project = findProject(projectId);
    if (!project) return;
    if (C.isCompleted(project)) {
      const ok = await confirmAction({
        title: '重新开启项目？',
        message: `「${project.name}」会恢复为进行中，完成日期不会改变。`,
        confirmText: '重新开启',
        cancelText: '取消',
        danger: false,
        icon: 'clock'
      });
      if (!ok) return;
      project.completed = false;
      const saved = saveState();
      render();
      if (saved) showToast('项目已重新开启');
    } else {
      project.completed = true;
      const saved = saveState();
      render();
      if (saved) showToast('项目已标记为完成');
    }
  }

  function toggleSubitemDone(projectId, subitemId) {
    const project = findProject(projectId);
    const subitem = project && project.subitems.find(sub => sub.id === subitemId);
    if (!project || !subitem) return;
    subitem.completed = !C.isCompleted(subitem);
    const saved = saveState();
    render();
    if (saved) showToast(subitem.completed ? '子条目已标记完成' : '子条目已重新开启');
  }

  /* ------------------------------------------------------------------ */
  /* Backup / restore                                                    */
  /* ------------------------------------------------------------------ */

  function exportBackup() {
    try {
      const json = JSON.stringify(C.buildBackup(state), null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `工时簿-备份-${C.todayString()}.json`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast('备份文件已生成');
    } catch (_) {
      showToast('导出失败，请改用「文本备份与恢复」');
    }
  }

  function chooseBackupFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json,text/plain';
    input.className = 'visually-hidden';
    document.body.appendChild(input);
    input.addEventListener('change', function () {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) return;
      if (file.size > 5 * 1024 * 1024) {
        showToast('备份文件过大，已取消导入');
        return;
      }
      const reader = new FileReader();
      reader.onload = function () {
        restoreFromText(String(reader.result || ''));
      };
      reader.onerror = function () {
        showToast('读取文件失败，请重试');
      };
      reader.readAsText(file);
    });
    input.click();
  }

  function openBackupTextSheet() {
    const json = JSON.stringify(C.buildBackup(state), null, 2);
    const content = `
      <div class="sheet-form">
        <div class="sheet-body">
          <div class="info-banner">
            ${icon('info')}
            <span>下方是当前数据的备份文本（含项目、工时、非项目时间、每日工作琐事和子条目模板）。复制保存到备忘录或聊天收藏；恢复时把备份文本粘贴进来，再点「恢复」。</span>
          </div>
          <textarea class="input textarea backup-textarea" id="backup-text" spellcheck="false" autocomplete="off" aria-label="备份文本">${esc(json)}</textarea>
        </div>
        <div class="sheet-foot">
          <div class="foot-actions">
            <button class="btn btn-secondary" type="button" data-action="copy-backup-text">${icon('copy')}复制</button>
            <button class="btn btn-primary" type="button" data-action="restore-backup-text">恢复</button>
          </div>
        </div>
      </div>`;
    openSheet({ title: '文本备份与恢复', content });
  }

  async function copyBackupText() {
    const textarea = document.getElementById('backup-text');
    if (!textarea) return;
    const text = textarea.value;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        showToast('备份文本已复制');
        return;
      }
    } catch (_) { /* fall through to legacy copy */ }
    try {
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      const copied = document.execCommand('copy');
      showToast(copied ? '备份文本已复制' : '复制失败，请长按文本框全选后复制');
    } catch (_) {
      showToast('复制失败，请长按文本框全选后复制');
    }
  }

  async function restoreFromText(text) {
    let nextState;
    try {
      nextState = C.parseBackup(text);
    } catch (error) {
      showToast(error && error.message ? error.message : '备份内容无法识别');
      return;
    }
    const noteCount = Object.keys(nextState.dayNotes || {}).length;
    const hasCurrent = state.projects.length > 0 || state.entries.length > 0 || Object.keys(state.dayNotes || {}).length > 0;
    const counts = `${nextState.projects.length} 个项目、${nextState.entries.length} 条工时记录${noteCount ? `、${noteCount} 天备注` : ''}`;
    const ok = await confirmAction({
      title: '恢复这份备份？',
      message: hasCurrent
        ? `将用备份中的 ${counts} 覆盖当前数据。当前数据不会保留，建议先导出备份。`
        : `将恢复 ${counts}。`,
      confirmText: '恢复',
      cancelText: '取消',
      danger: hasCurrent,
      icon: 'upload'
    });
    if (!ok) return;
    closeSheet();
    state = nextState;
    const saved = saveState();
    render();
    window.scrollTo(0, 0);
    if (saved) showToast(`已恢复 ${counts}`);
  }

  async function clearAllData() {
    const count = state.projects.length;
    const entries = state.entries.length;
    const ok = await confirmAction({
      title: '清空所有数据？',
      message: `将删除全部 ${count} 个项目和 ${entries} 条工时记录、每日工作琐事备注，并将子条目模板恢复默认，且无法恢复。建议先导出备份。`,
      confirmText: '确认清空',
      cancelText: '取消',
      danger: true
    });
    if (!ok) return;
    closeSheet();
    state = C.emptyState();
    ui.dateAnchor = null;
    ui.calendarAnchor = null;
    const saved = saveState();
    navigateTo('#/calendar');
    if (location.hash === '#/calendar') render();
    window.scrollTo(0, 0);
    if (saved) showToast('已清空所有数据');
  }

  /* ------------------------------------------------------------------ */
  /* Global events                                                       */
  /* ------------------------------------------------------------------ */

  document.addEventListener('input', function (event) {
    const target = event.target;
    if (!target || target.id !== 'day-note-input') return;
    const badge = target.closest('.day-note-card') && target.closest('.day-note-card').querySelector('.day-note-saved');
    if (badge) badge.remove();
  });

  document.addEventListener('click', function (event) {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;

    if (action === 'close-sheet') {
      closeSheet();
      return;
    }

    if (action === 'quick-hours') {
      const form = target.closest('form');
      const hoursInput = form && form.elements ? form.elements.hours : null;
      if (!hoursInput) return;
      hoursInput.value = target.dataset.hours;
      hoursInput.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }

    if (action === 'open-entry') {
      openEntrySheet({
        date: target.dataset.date || C.todayString(),
        projectId: target.dataset.projectId || '',
        subitemId: target.dataset.subitemId || ''
      });
      return;
    }

    if (action === 'edit-entry') {
      openEntrySheet({ entryId: target.dataset.entryId });
      return;
    }

    if (action === 'open-nonproject-entry') {
      const dateInput = document.getElementById('entry-date');
      const rawDate = (dateInput && dateInput.value) || target.dataset.date || C.todayString();
      openNonProjectEntrySheet({ date: C.isValidDateString(rawDate) ? rawDate : C.todayString() });
      return;
    }

    if (action === 'edit-nonproject-entry') {
      openNonProjectEntrySheet({ entryId: target.dataset.entryId });
      return;
    }

    if (action === 'save-day-note') {
      const input = document.getElementById('day-note-input');
      const date = target.dataset.date || (input && input.dataset.date) || '';
      if (input && C.isValidDateString(date)) saveDayNote(date, input.value);
      return;
    }

    if (action === 'open-day') {
      const date = target.dataset.date || '';
      if (C.isValidDateString(date)) navigateTo(`#/day/${date}`);
      return;
    }

    if (action === 'go-calendar') {
      navigateTo('#/calendar');
      return;
    }

    if (action === 'set-period') {
      setPeriodMode(target.dataset.period, periodPageForRoute(parseRoute()));
      return;
    }

    if (action === 'set-calendar-view') {
      const view = target.dataset.view === 'list' ? 'list' : 'grid';
      if (ui.calendarView !== view) {
        ui.calendarView = view;
        try {
          localStorage.setItem(CALENDAR_VIEW_KEY, view);
        } catch (_) { /* UI preference only */ }
        render();
      }
      return;
    }

    if (action === 'set-layout') {
      const mode = target.dataset.layoutMode;
      if (mode !== 'auto' && mode !== 'mobile' && mode !== 'desktop') return;
      if (ui.layoutMode !== mode) {
        ui.layoutMode = mode;
        try {
          localStorage.setItem(LAYOUT_MODE_KEY, mode);
        } catch (_) { /* UI preference only */ }
        applyLayout();
        render();
      }
      return;
    }

    if (action === 'period-prev') {
      shiftPeriod(-1, periodPageForRoute(parseRoute()));
      return;
    }

    if (action === 'period-next') {
      shiftPeriod(1, periodPageForRoute(parseRoute()));
      return;
    }

    if (action === 'period-today') {
      resetPeriod(periodPageForRoute(parseRoute()));
      return;
    }

    if (action === 'open-project') {
      const projectId = target.dataset.projectId;
      if (projectId && findProject(projectId)) navigateTo(`#/projects/${encodeURIComponent(projectId)}`);
      return;
    }

    if (action === 'go-projects') {
      navigateTo('#/projects');
      return;
    }

    if (action === 'new-project') {
      openProjectForm({});
      return;
    }

    if (action === 'edit-project') {
      openProjectForm({ projectId: target.dataset.projectId });
      return;
    }

    if (action === 'toggle-project-done') {
      toggleProjectDone(target.dataset.projectId);
      return;
    }

    if (action === 'open-subitem-form') {
      openSubitemForm({ projectId: target.dataset.projectId, subitemId: target.dataset.subitemId || '' });
      return;
    }

    if (action === 'toggle-subitem-done') {
      toggleSubitemDone(target.dataset.projectId, target.dataset.subitemId);
      return;
    }

    if (action === 'delete-entry') {
      deleteEntry(target.dataset.entryId);
      return;
    }

    if (action === 'delete-nonproject-entry') {
      deleteNonProjectEntry(target.dataset.entryId);
      return;
    }

    if (action === 'delete-project') {
      deleteProject(target.dataset.projectId);
      return;
    }

    if (action === 'delete-subitem') {
      deleteSubitem(target.dataset.projectId, target.dataset.subitemId);
      return;
    }

    if (action === 'dismiss-install-tip') {
      try { localStorage.setItem(INSTALL_TIP_KEY, '1'); } catch (_) { /* ignore */ }
      render();
      return;
    }

    if (action === 'export-backup') {
      exportBackup();
      return;
    }

    if (action === 'import-backup') {
      chooseBackupFile();
      return;
    }

    if (action === 'open-backup-text') {
      openBackupTextSheet();
      return;
    }

    if (action === 'copy-backup-text') {
      copyBackupText();
      return;
    }

    if (action === 'restore-backup-text') {
      const textarea = document.getElementById('backup-text');
      if (textarea) restoreFromText(textarea.value);
      return;
    }

    if (action === 'clear-data') {
      clearAllData();
    }
  });

  els.fab.addEventListener('click', function () {
    const mode = els.fab.dataset.mode;
    if (mode === 'entry-today') {
      openEntrySheet({ date: C.todayString() });
    } else if (mode === 'new-project') {
      openProjectForm({});
    }
  });

  els.tabbar.addEventListener('click', function (event) {
    const link = event.target.closest('.tab');
    if (!link) return;
    const href = link.getAttribute('href');
    const current = location.hash || '#/calendar';
    if (href === current) {
      event.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  window.addEventListener('hashchange', function () {
    if (els.sheetRoot.childElementCount) closeSheet({ restoreFocus: false });
    render();
    window.scrollTo(0, 0);
  });

  window.addEventListener('storage', function (event) {
    if (event.key === PERIOD_MODE_KEY) {
      ui.dateMode = readDateMode();
      if (!els.sheetRoot.childElementCount) render();
      return;
    }
    if (event.key === CALENDAR_MODE_KEY) {
      ui.calendarMode = readCalendarMode();
      if (!els.sheetRoot.childElementCount) render();
      return;
    }
    if (event.key === CALENDAR_VIEW_KEY) {
      ui.calendarView = readCalendarView();
      if (!els.sheetRoot.childElementCount) render();
      return;
    }
    if (event.key === LAYOUT_MODE_KEY) {
      ui.layoutMode = readLayoutMode();
      applyLayout();
      if (!els.sheetRoot.childElementCount) render();
      return;
    }
    if (event.key !== C.STORAGE_KEY) return;
    state = loadState();
    if (!els.sheetRoot.childElementCount) render();
  });

  /* ------------------------------------------------------------------ */
  /* Date rollover, service worker, boot                                 */
  /* ------------------------------------------------------------------ */

  function refreshIfDateChanged() {
    const today = C.todayString();
    if (today !== lastToday) {
      lastToday = today;
      render();
    }
  }

  function scheduleDateRefresh() {
    window.clearTimeout(midnightTimer);
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
    const delay = Math.max(1000, next.getTime() - now.getTime());
    midnightTimer = window.setTimeout(function () {
      refreshIfDateChanged();
      scheduleDateRefresh();
    }, delay);
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refreshIfDateChanged();
  });
  window.addEventListener('focus', refreshIfDateChanged);
  window.addEventListener('pageshow', refreshIfDateChanged);

  function handleLayoutMediaChange() {
    if (ui.layoutMode === 'auto') applyLayout();
  }
  if (desktopLayoutMedia) {
    if (typeof desktopLayoutMedia.addEventListener === 'function') {
      desktopLayoutMedia.addEventListener('change', handleLayoutMediaChange);
    } else if (typeof desktopLayoutMedia.addListener === 'function') {
      desktopLayoutMedia.addListener(handleLayoutMediaChange);
    }
  }
  window.addEventListener('resize', handleLayoutMediaChange);

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (!secure) return;
    const start = function () {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* offline support is optional */ });
    };
    if (document.readyState === 'complete') start();
    else window.addEventListener('load', start, { once: true });
  }

  applyLayout();
  render();
  scheduleDateRefresh();
  registerServiceWorker();
  if (loadWarning) {
    window.setTimeout(function () { showToast(loadWarning); }, 350);
  }
})();
