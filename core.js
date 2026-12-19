/*
 * WorkLog core — pure data helpers shared by the app and Node tests.
 * Dates are stored as local calendar dates ("YYYY-MM-DD"), never as UTC timestamps.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WorkLogCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const APP_ID = 'worklog';
  const VERSION = 4;
  const STORAGE_KEY = 'worklog.v1';
  const PALETTE = [
    '#2F6BFF', '#7C5CFF', '#E08A1E', '#12A594',
    '#E8589A', '#F0643C', '#1E9BE0', '#5E7CE2'
  ];
  const KINDS = [
    { id: 'DB', label: 'DB', title: 'Design Basis', color: '#2F6BFF' },
    { id: 'Program', label: 'Program', title: '程序', color: '#7C5CFF' },
    { id: 'Document', label: 'Document', title: '文档', color: '#D98218' }
  ];
  const CUSTOM_KIND = { id: 'Custom', label: '自定义', title: '自定义', color: '#0F7A43' };
  const KIND_BY_ID = {
    ...Object.fromEntries(KINDS.map(k => [k.id, k])),
    Custom: CUSTOM_KIND
  };
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const NON_PROJECT_CATEGORIES = ['休假', '会议', '培训', '其他'];

  /* ------------------------------------------------------------------ */
  /* Basic values                                                        */
  /* ------------------------------------------------------------------ */

  function round2(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    const r = Math.round((n + (n >= 0 ? 1 : -1) * Number.EPSILON) * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  }

  function toNonNegative(value, fallback = 0) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return fallback;
    return round2(n);
  }

  function uid(prefix = 'id') {
    let random = '';
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(5);
        crypto.getRandomValues(bytes);
        random = Array.from(bytes, b => b.toString(36).padStart(2, '0')).join('').slice(0, 8);
      }
    } catch (_) { /* fall through */ }
    if (!random) random = Math.random().toString(36).slice(2, 10);
    return `${prefix}_${Date.now().toString(36)}_${random}`;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatHours(value) {
    const n = round2(value);
    if (!Number.isFinite(n)) return '0';
    return Number.isInteger(n) ? String(n) : String(parseFloat(n.toFixed(2)));
  }

  /* ------------------------------------------------------------------ */
  /* Calendar dates                                                      */
  /* ------------------------------------------------------------------ */

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function dateToString(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  /** Local "today", deliberately not using toISOString() (which is UTC). */
  function todayString(date = new Date()) {
    return dateToString(date);
  }

  function parseDateString(value) {
    if (typeof value !== 'string') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const date = new Date(year, month - 1, day);
    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) return null;
    return date;
  }

  function isValidDateString(value) {
    return parseDateString(value) !== null;
  }

  function addDays(dateString, amount) {
    const date = parseDateString(dateString);
    if (!date) return '';
    date.setDate(date.getDate() + Number(amount || 0));
    return dateToString(date);
  }

  /** Add calendar months, clamping to the last day of a shorter month. */
  function addMonths(dateString, amount) {
    const date = parseDateString(dateString);
    if (!date) return '';
    const targetDay = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + Number(amount || 0));
    const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(targetDay, lastDay));
    return dateToString(date);
  }

  /** Whole calendar days from `from` to `to` (positive when `to` is later). */
  function diffDays(from, to) {
    const a = parseDateString(from);
    const b = parseDateString(to);
    if (!a || !b) return null;
    const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((utcB - utcA) / 86400000);
  }

  function weekdayCN(dateString) {
    const date = parseDateString(dateString);
    return date ? WEEKDAYS[date.getDay()] : '';
  }

  /** 0 = Monday … 6 = Sunday, used by the calendar grid. */
  function weekdayMondayFirst(dateString) {
    const date = parseDateString(dateString);
    return date ? (date.getDay() + 6) % 7 : 0;
  }

  function isWeekend(dateString) {
    const date = parseDateString(dateString);
    return date ? date.getDay() === 0 || date.getDay() === 6 : false;
  }

  function formatDateCN(dateString, options = {}) {
    const date = parseDateString(dateString);
    if (!date) return '';
    const { includeYear = true, includeWeekday = false } = options;
    const core = includeYear
      ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
      : `${date.getMonth() + 1}月${date.getDate()}日`;
    return includeWeekday ? `${core} ${WEEKDAYS[date.getDay()]}` : core;
  }

  function formatDateCompact(dateString, relativeTo = '') {
    const date = parseDateString(dateString);
    if (!date) return '';
    const baseYear = parseDateString(relativeTo)?.getFullYear();
    if (baseYear && baseYear !== date.getFullYear()) {
      return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
    }
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function formatDateShort(dateString) {
    const date = parseDateString(dateString);
    return date ? `${date.getMonth() + 1}/${date.getDate()}` : '';
  }

  function relativeDayLabel(dateString, today = todayString()) {
    const delta = diffDays(today, dateString);
    if (delta === 0) return '今天';
    if (delta === -1) return '昨天';
    if (delta === 1) return '明天';
    return '';
  }

  function monthKey(dateString) {
    return isValidDateString(dateString) ? dateString.slice(0, 7) : '';
  }

  function monthTitle(dateString) {
    const date = parseDateString(dateString);
    if (!date) return '';
    return `${date.getFullYear()}年${date.getMonth() + 1}月`;
  }

  /**
   * Calendar range for the date overview. Weeks run Monday–Sunday; months run
   * from the 1st to the last day of the anchor's month.
   */
  function getPeriodRange(mode, anchorDate = todayString()) {
    const anchor = isValidDateString(anchorDate) ? anchorDate : todayString();
    const date = parseDateString(anchor);
    if (mode === 'month') {
      const start = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-01`;
      const end = dateToString(new Date(date.getFullYear(), date.getMonth() + 1, 0));
      return { mode: 'month', anchor, start, end };
    }
    const offset = date.getDay() === 0 ? -6 : 1 - date.getDay();
    const start = addDays(anchor, offset);
    return { mode: 'week', anchor, start, end: addDays(start, 6) };
  }

  function isDateInRange(dateString, start, end) {
    return isValidDateString(dateString) && isValidDateString(start) && isValidDateString(end)
      && dateString >= start && dateString <= end;
  }

  /* ------------------------------------------------------------------ */
  /* Data shape                                                          */
  /* ------------------------------------------------------------------ */

  function emptyState() {
    return {
      app: APP_ID,
      version: VERSION,
      projects: [],
      entries: [],
      dayNotes: {},
      subitemTemplates: defaultSubitemTemplates()
    };
  }

  function defaultSubitemTemplates() {
    return KINDS.map(kind => ({ id: kind.id, name: kind.label }));
  }

  function normalizeSubitemTemplates(raw) {
    if (!Array.isArray(raw)) return defaultSubitemTemplates();
    const result = [];
    const seenIds = new Set();
    const seenNames = new Set();
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const name = cleanText(item.name);
      if (!name) continue;
      const nameKey = name.toLowerCase();
      if (seenNames.has(nameKey)) continue;
      let id = typeof item.id === 'string' && item.id ? item.id : uid('tpl');
      if (seenIds.has(id)) id = uid('tpl');
      seenIds.add(id);
      seenNames.add(nameKey);
      result.push({ id, name });
    }
    return result;
  }

  function defaultSubitems(plans = {}) {
    return KINDS.map(kind => ({
      id: uid('s'),
      kind: kind.id,
      name: kind.label,
      plannedHours: toNonNegative(plans[kind.id], 0),
      startDate: '',
      dueDate: '',
      completedDate: '',
      completed: false,
      note: ''
    }));
  }

  function pickProjectColor(projects) {
    const counts = PALETTE.map(() => 0);
    for (const project of projects || []) {
      const index = PALETTE.indexOf(project && project.color);
      if (index >= 0) counts[index] += 1;
    }
    let best = 0;
    for (let i = 1; i < counts.length; i += 1) {
      if (counts[i] < counts[best]) best = i;
    }
    return PALETTE[best];
  }

  function cleanText(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function cleanOptionalDate(value) {
    return isValidDateString(value) ? value : '';
  }

  function normalizeColor(value, fallback) {
    return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : fallback;
  }

  function normalizeKind(value) {
    return Object.prototype.hasOwnProperty.call(KIND_BY_ID, value) ? value : 'Program';
  }

  function isNonProjectEntry(entry) {
    return Boolean(entry && entry.type === 'nonproject');
  }

  /**
   * Manual completion flag. Backups made before the flag existed stored only
   * a completion date, so a non-empty date keeps its old "done" meaning.
   */
  function isCompleted(item) {
    if (!item || typeof item !== 'object') return false;
    if (typeof item.completed === 'boolean') return item.completed;
    return Boolean(cleanOptionalDate(item.completedDate));
  }

  function normalizeSubitem(raw, projectId, index) {
    if (!raw || typeof raw !== 'object') return null;
    const kind = normalizeKind(raw.kind);
    const name = cleanText(raw.name) || KIND_BY_ID[kind].label;
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid('s'),
      kind,
      name,
      plannedHours: toNonNegative(raw.plannedHours, 0),
      startDate: cleanOptionalDate(raw.startDate),
      dueDate: cleanOptionalDate(raw.dueDate),
      completedDate: cleanOptionalDate(raw.completedDate),
      completed: isCompleted(raw),
      note: cleanText(raw.note)
    };
  }

  function normalizeProject(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const name = cleanText(raw.name);
    if (!name) return null;
    const subitems = (Array.isArray(raw.subitems) ? raw.subitems : [])
      .map((sub, subIndex) => normalizeSubitem(sub, raw.id, subIndex))
      .filter(Boolean);
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid('p'),
      name,
      plannedHours: toNonNegative(raw.plannedHours, 0),
      startDate: cleanOptionalDate(raw.startDate),
      dueDate: cleanOptionalDate(raw.dueDate),
      completedDate: cleanOptionalDate(raw.completedDate),
      completed: isCompleted(raw),
      note: cleanText(raw.note),
      color: normalizeColor(raw.color, PALETTE[index % PALETTE.length]),
      subitems,
      createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now() + index
    };
  }

  /**
   * Coerce arbitrary backup/storage content into a safe, internally consistent
   * state. Invalid entries are dropped instead of crashing the app.
   */
  function coerceState(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const projects = (Array.isArray(source.projects) ? source.projects : [])
      .map((project, index) => normalizeProject(project, index))
      .filter(Boolean);

    const projectById = new Map(projects.map(project => [project.id, project]));
    const subitemIds = new Map(
      projects.map(project => [project.id, new Set(project.subitems.map(sub => sub.id))])
    );

    const entries = [];
    for (const item of Array.isArray(source.entries) ? source.entries : []) {
      if (!item || typeof item !== 'object') continue;
      if (!isValidDateString(item.date)) continue;
      const hours = round2(item.hours);
      if (!Number.isFinite(hours) || hours <= 0) continue;
      const note = cleanText(item.note);
      const id = typeof item.id === 'string' && item.id ? item.id : uid('e');
      const createdAt = Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now();
      if (isNonProjectEntry(item)) {
        const category = NON_PROJECT_CATEGORIES.includes(item.category)
          ? item.category
          : (cleanText(item.category) || '其他');
        entries.push({
          id,
          date: item.date,
          type: 'nonproject',
          projectId: '',
          subitemId: '',
          category: NON_PROJECT_CATEGORIES.includes(category) ? category : '其他',
          hours,
          note,
          createdAt
        });
        continue;
      }
      if (!projectById.has(item.projectId)) continue;
      const validSubs = subitemIds.get(item.projectId);
      const subitemId = item.subitemId && validSubs.has(item.subitemId) ? item.subitemId : '';
      entries.push({
        id,
        date: item.date,
        type: 'project',
        projectId: item.projectId,
        subitemId,
        hours,
        note,
        createdAt
      });
    }

    const dayNotes = {};
    if (source.dayNotes && typeof source.dayNotes === 'object' && !Array.isArray(source.dayNotes)) {
      for (const [date, text] of Object.entries(source.dayNotes)) {
        const cleaned = cleanText(text);
        if (isValidDateString(date) && cleaned) dayNotes[date] = cleaned;
      }
    }

    return {
      app: APP_ID,
      version: VERSION,
      projects,
      entries,
      dayNotes,
      subitemTemplates: normalizeSubitemTemplates(source.subitemTemplates)
    };
  }

  function buildBackup(state, now = new Date()) {
    return {
      app: APP_ID,
      version: VERSION,
      exportedAt: now.toISOString(),
      projects: state.projects,
      entries: state.entries,
      dayNotes: state.dayNotes || {},
      subitemTemplates: state.subitemTemplates || defaultSubitemTemplates()
    };
  }

  /**
   * Parse a backup file/text or a previously exported object. Throws an Error
   * with a user-readable Chinese message when the payload is not a backup.
   */
  function parseBackup(input) {
    let raw = input;
    if (typeof input === 'string') {
      try {
        raw = JSON.parse(input);
      } catch (_) {
        throw new Error('备份内容不是有效的 JSON，无法恢复。');
      }
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('备份格式不正确，无法恢复。');
    }
    if (!Array.isArray(raw.projects) || !Array.isArray(raw.entries)) {
      throw new Error('备份中缺少项目或工时记录，无法恢复。');
    }
    if (raw.app && raw.app !== APP_ID) {
      throw new Error('这不是工时簿的备份文件。');
    }
    const state = coerceState(raw);
    if (raw.projects.length > 0 && state.projects.length === 0) {
      throw new Error('备份中没有可识别的项目，无法恢复。');
    }
    return state;
  }

  /* ------------------------------------------------------------------ */
  /* Derivations                                                         */
  /* ------------------------------------------------------------------ */

  function sumEntryHours(entries) {
    let total = 0;
    for (const entry of entries || []) {
      const hours = Number(entry && entry.hours);
      if (Number.isFinite(hours) && hours > 0) total += hours;
    }
    return round2(total);
  }

  function sortEntriesNewestFirst(entries) {
    return [...(entries || [])].sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      const ac = Number(a.createdAt) || 0;
      const bc = Number(b.createdAt) || 0;
      if (ac !== bc) return bc - ac;
      return String(b.id).localeCompare(String(a.id));
    });
  }

  function entriesForDate(entries, date) {
    return sortEntriesNewestFirst((entries || []).filter(entry => entry.date === date));
  }

  function entriesInRange(entries, start, end) {
    if (!isValidDateString(start) || !isValidDateString(end)) return [];
    return (entries || []).filter(entry => entry && isDateInRange(entry.date, start, end));
  }

  function summarizePeriod(entries, start, end) {
    const list = entriesInRange(entries, start, end);
    const days = new Set();
    let total = 0;
    for (const entry of list) {
      total += Number(entry.hours) || 0;
      days.add(entry.date);
    }
    return {
      start,
      end,
      entries: list,
      total: round2(total),
      count: list.length,
      days: days.size
    };
  }

  function projectHoursInRange(projects, entries, start, end) {
    const list = entriesInRange(entries, start, end);
    const totals = new Map();
    let total = 0;
    for (const entry of list) {
      if (isNonProjectEntry(entry) || !entry.projectId) continue;
      const hours = Number(entry.hours) || 0;
      totals.set(entry.projectId, (totals.get(entry.projectId) || 0) + hours);
      total += hours;
    }
    const items = (projects || [])
      .map(project => ({
        project,
        hours: round2(totals.get(project.id) || 0)
      }))
      .filter(item => item.hours > 0)
      .sort((a, b) => {
        if (b.hours !== a.hours) return b.hours - a.hours;
        return String(a.project.name).localeCompare(String(b.project.name), 'zh-Hans-CN');
      });
    return { items, total: round2(total) };
  }

  function groupEntriesByDate(entries, today = todayString(), options = {}) {
    const includeToday = options.includeToday !== false;
    const groups = new Map();
    for (const entry of entries || []) {
      if (!groups.has(entry.date)) groups.set(entry.date, []);
      groups.get(entry.date).push(entry);
    }
    const result = Array.from(groups, ([date, list]) => ({
      date,
      entries: sortEntriesNewestFirst(list),
      total: sumEntryHours(list)
    }));
    result.sort((a, b) => (a.date < b.date ? 1 : -1));

    // Today's card is always first when it belongs to the displayed range.
    if (includeToday) {
      const todayIndex = result.findIndex(group => group.date === today);
      if (todayIndex > 0) {
        const [todayGroup] = result.splice(todayIndex, 1);
        result.unshift(todayGroup);
      } else if (todayIndex === -1) {
        result.push({ date: today, entries: [], total: 0 });
        result.sort((a, b) => {
          if (a.date === today) return -1;
          if (b.date === today) return 1;
          return a.date < b.date ? 1 : -1;
        });
      }
    }
    return result;
  }

  function getProjectStats(project, entries) {
    const subitems = Array.isArray(project.subitems) ? project.subitems : [];
    const validSubIds = new Set(subitems.map(sub => sub.id));
    const bySubitem = Object.fromEntries(subitems.map(sub => [sub.id, 0]));
    let actual = 0;
    let direct = 0;

    for (const entry of entries || []) {
      if (!entry || isNonProjectEntry(entry) || entry.projectId !== project.id) continue;
      const hours = Number(entry.hours);
      if (!Number.isFinite(hours) || hours <= 0) continue;
      actual += hours;
      if (entry.subitemId && validSubIds.has(entry.subitemId)) {
        bySubitem[entry.subitemId] += hours;
      } else {
        direct += hours;
      }
    }

    actual = round2(actual);
    direct = round2(direct);
    for (const key of Object.keys(bySubitem)) bySubitem[key] = round2(bySubitem[key]);

    const planned = round2(toNonNegative(project.plannedHours, 0));
    const remaining = round2(planned - actual);
    const ratio = planned > 0 ? actual / planned : (actual > 0 ? 1 : 0);
    return {
      planned,
      actual,
      remaining,
      direct,
      bySubitem,
      ratio,
      progress: Math.max(0, Math.min(100, round2(ratio * 100))),
      over: remaining < -0.0001,
      overBy: remaining < -0.0001 ? round2(-remaining) : 0
    };
  }

  function getSubitemStats(project, subitem, entries) {
    const parent = getProjectStats(project, entries);
    const planned = round2(toNonNegative(subitem.plannedHours, 0));
    const actual = round2(parent.bySubitem[subitem.id] || 0);
    const remaining = round2(planned - actual);
    const ratio = planned > 0 ? actual / planned : (actual > 0 ? 1 : 0);
    return {
      planned,
      actual,
      remaining,
      ratio,
      progress: Math.max(0, Math.min(100, round2(ratio * 100))),
      over: remaining < -0.0001,
      overBy: remaining < -0.0001 ? round2(-remaining) : 0
    };
  }

  function getStatus(item, actual, today = todayString()) {
    if (isCompleted(item)) return { key: 'done', label: '已完成' };
    if (actual > 0) {
      if (item && item.dueDate && item.dueDate < today) return { key: 'overdue', label: '已超期' };
      return { key: 'active', label: '进行中' };
    }
    if (item && item.startDate && item.startDate > today) return { key: 'planned', label: '未开始' };
    if (item && item.dueDate && item.dueDate < today) return { key: 'overdue', label: '已超期' };
    if (item && item.startDate && item.startDate <= today) return { key: 'active', label: '进行中' };
    return { key: 'planned', label: '未开始' };
  }

  function getProjectStatus(project, entries, today = todayString()) {
    return getStatus(project, getProjectStats(project, entries).actual, today);
  }

  function getSubitemStatus(project, subitem, entries, today = todayString()) {
    return getStatus(subitem, getSubitemStats(project, subitem, entries).actual, today);
  }

  /** Projects that have started and are not completed (used by the headline). */
  function countOngoingProjects(projects, entries, today = todayString()) {
    let count = 0;
    for (const project of projects || []) {
      const status = getProjectStatus(project, entries, today);
      if (status.key === 'active' || status.key === 'overdue') count += 1;
    }
    return count;
  }

  function sortProjects(projects, entries, today = todayString()) {
    const rank = { overdue: 0, active: 1, planned: 2, done: 3 };
    return [...(projects || [])].sort((a, b) => {
      const sa = getProjectStatus(a, entries, today);
      const sb = getProjectStatus(b, entries, today);
      if (rank[sa.key] !== rank[sb.key]) return rank[sa.key] - rank[sb.key];

      if (sa.key === 'done' || sb.key === 'done') {
        const da = a.completedDate || '';
        const db = b.completedDate || '';
        if (da !== db) return da < db ? 1 : -1;
      } else {
        const da = a.dueDate || '9999-12-31';
        const db = b.dueDate || '9999-12-31';
        if (da !== db) return da < db ? -1 : 1;
      }
      const nameCompare = String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
      if (nameCompare !== 0) return nameCompare;
      return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    });
  }

  function projectLastUsedMap(entries) {
    const map = new Map();
    for (const entry of entries || []) {
      if (!entry || isNonProjectEntry(entry) || !entry.projectId) continue;
      const date = entry.date || '';
      const createdAt = Number(entry.createdAt) || 0;
      const current = map.get(entry.projectId);
      if (!current || date > current.date || (date === current.date && createdAt > current.createdAt)) {
        map.set(entry.projectId, { date, createdAt });
      }
    }
    return map;
  }

  function sortProjectsByRecentUse(projects, entries, today = todayString()) {
    const base = sortProjects(projects, entries, today);
    const lastUsed = projectLastUsedMap(entries);
    const baseIndex = new Map(base.map((project, index) => [project.id, index]));
    const used = base
      .filter(project => lastUsed.has(project.id))
      .sort((a, b) => {
        const ua = lastUsed.get(a.id);
        const ub = lastUsed.get(b.id);
        if (ua.date !== ub.date) return ua.date < ub.date ? 1 : -1;
        if (ua.createdAt !== ub.createdAt) return ub.createdAt - ua.createdAt;
        return baseIndex.get(a.id) - baseIndex.get(b.id);
      });
    const unused = base.filter(project => !lastUsed.has(project.id));
    return used.concat(unused);
  }

  function summarizeMonth(entries, today = todayString()) {
    const key = monthKey(today);
    const days = new Set();
    let total = 0;
    let count = 0;
    for (const entry of entries || []) {
      if (!entry || monthKey(entry.date) !== key) continue;
      total += Number(entry.hours) || 0;
      count += 1;
      days.add(entry.date);
    }
    return {
      month: key,
      title: monthTitle(today),
      total: round2(total),
      count,
      days: days.size
    };
  }

  function summarizeAll(projects, entries, today = todayString()) {
    let planned = 0;
    let actual = 0;
    const counts = { active: 0, overdue: 0, planned: 0, done: 0 };
    for (const project of projects || []) {
      const stats = getProjectStats(project, entries);
      planned += stats.planned;
      actual += stats.actual;
      counts[getProjectStatus(project, entries, today).key] += 1;
    }
    planned = round2(planned);
    actual = round2(actual);
    return {
      planned,
      actual,
      remaining: round2(planned - actual),
      counts,
      ongoing: counts.active + counts.overdue
    };
  }

  function subitemLabel(subitem) {
    if (!subitem) return '项目整体';
    const label = KIND_BY_ID[subitem.kind] ? KIND_BY_ID[subitem.kind].label : subitem.kind;
    return subitem.name && subitem.name !== label ? `${label} · ${subitem.name}` : label;
  }

  return {
    APP_ID,
    VERSION,
    STORAGE_KEY,
    PALETTE,
    KINDS,
    KIND_BY_ID,
    CUSTOM_KIND,
    NON_PROJECT_CATEGORIES,
    WEEKDAYS,
    round2,
    toNonNegative,
    uid,
    escapeHtml,
    formatHours,
    todayString,
    isValidDateString,
    addDays,
    addMonths,
    diffDays,
    weekdayCN,
    weekdayMondayFirst,
    isWeekend,
    formatDateCN,
    formatDateCompact,
    formatDateShort,
    relativeDayLabel,
    monthKey,
    monthTitle,
    getPeriodRange,
    isDateInRange,
    emptyState,
    defaultSubitems,
    defaultSubitemTemplates,
    normalizeSubitemTemplates,
    pickProjectColor,
    coerceState,
    isNonProjectEntry,
    buildBackup,
    parseBackup,
    sumEntryHours,
    sortEntriesNewestFirst,
    entriesForDate,
    entriesInRange,
    summarizePeriod,
    projectHoursInRange,
    groupEntriesByDate,
    getProjectStats,
    getSubitemStats,
    getStatus,
    isCompleted,
    getProjectStatus,
    getSubitemStatus,
    countOngoingProjects,
    sortProjects,
    projectLastUsedMap,
    sortProjectsByRecentUse,
    summarizeMonth,
    summarizeAll,
    subitemLabel
  };
});
