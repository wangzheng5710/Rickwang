'use strict';

const assert = require('node:assert/strict');
const C = require('../core.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
}

const today = '2026-12-15';

function sampleState() {
  const project = {
    id: 'p1',
    name: '官网改版',
    plannedHours: 40,
    startDate: '2026-12-01',
    dueDate: '2026-12-31',
    completedDate: '',
    note: '',
    color: '#2F6BFF',
    subitems: [
      { id: 's_db', kind: 'DB', name: 'DB', plannedHours: 8, startDate: '2026-12-01', dueDate: '2026-12-10', completedDate: '', note: '' },
      { id: 's_prog', kind: 'Program', name: '接口开发', plannedHours: 20, startDate: '2026-12-02', dueDate: '2026-12-25', completedDate: '', note: '' },
      { id: 's_doc', kind: 'Document', name: 'Document', plannedHours: 6, startDate: '', dueDate: '', completedDate: '', note: '' }
    ],
    createdAt: 1
  };
  const entries = [
    { id: 'e1', date: '2026-12-15', projectId: 'p1', subitemId: 's_prog', hours: 2.5, note: '接口联调', createdAt: 10 },
    { id: 'e2', date: '2026-12-15', projectId: 'p1', subitemId: '', hours: 1, note: '', createdAt: 11 },
    { id: 'e3', date: '2026-12-14', projectId: 'p1', subitemId: 's_db', hours: 1.5, note: '', createdAt: 9 },
    { id: 'e4', date: '2026-12-14', projectId: 'p1', subitemId: 's_prog', hours: 1, note: '', createdAt: 8 },
    { id: 'e5', date: '2026-11-30', projectId: 'p1', subitemId: 's_doc', hours: 0.5, note: '', createdAt: 7 }
  ];
  return { app: 'worklog', version: 1, projects: [project], entries };
}

console.log('date helpers');
test('local date string and arithmetic', () => {
  assert.equal(C.todayString(new Date(2026, 11, 15, 23, 59)), '2026-12-15');
  assert.equal(C.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(C.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(C.diffDays('2026-12-01', '2026-12-15'), 14);
  assert.equal(C.diffDays('2026-12-15', '2026-12-01'), -14);
});
test('invalid calendar dates are rejected', () => {
  assert.equal(C.isValidDateString('2026-02-30'), false);
  assert.equal(C.isValidDateString('2026-2-3'), false);
  assert.equal(C.isValidDateString('not-a-date'), false);
  assert.equal(C.isValidDateString('2028-02-29'), true);
});
test('date formatting', () => {
  assert.equal(C.weekdayCN('2026-12-15'), '周二');
  assert.equal(C.formatDateCN('2026-12-15', { includeYear: false, includeWeekday: true }), '12月15日 周二');
  assert.equal(C.formatDateCompact('2025-12-15', today), '2025年12月15日');
  assert.equal(C.formatDateCompact('2026-12-15', today), '12月15日');
  assert.equal(C.relativeDayLabel('2026-12-15', today), '今天');
  assert.equal(C.relativeDayLabel('2026-12-14', today), '昨天');
  assert.equal(C.monthTitle(today), '2026年12月');
});
test('calendar columns start on Monday', () => {
  assert.equal(C.weekdayMondayFirst('2026-12-14'), 0);
  assert.equal(C.weekdayMondayFirst('2026-12-15'), 1);
  assert.equal(C.weekdayMondayFirst('2026-12-20'), 6);
  assert.equal(C.weekdayMondayFirst('not-a-date'), 0);
});
test('month arithmetic clamps to the last day of shorter months', () => {
  assert.equal(C.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(C.addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(C.addMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(C.addMonths('2026-12-15', 1), '2027-01-15');
});
test('week and month ranges', () => {
  assert.deepEqual(C.getPeriodRange('week', '2026-12-15'), {
    mode: 'week', anchor: '2026-12-15', start: '2026-12-14', end: '2026-12-20'
  });
  assert.deepEqual(C.getPeriodRange('week', '2026-12-13'), {
    mode: 'week', anchor: '2026-12-13', start: '2026-12-07', end: '2026-12-13'
  });
  assert.deepEqual(C.getPeriodRange('week', '2026-12-14'), {
    mode: 'week', anchor: '2026-12-14', start: '2026-12-14', end: '2026-12-20'
  });
  assert.deepEqual(C.getPeriodRange('month', '2028-02-10'), {
    mode: 'month', anchor: '2028-02-10', start: '2028-02-01', end: '2028-02-29'
  });
  assert.equal(C.isDateInRange('2026-12-20', '2026-12-14', '2026-12-20'), true);
  assert.equal(C.isDateInRange('2026-12-21', '2026-12-14', '2026-12-20'), false);
});

console.log('defaults');
test('default subitems are DB, Program and Document', () => {
  const subs = C.defaultSubitems({ DB: 8, Program: 20, Document: 6 });
  assert.deepEqual(subs.map(sub => sub.kind), ['DB', 'Program', 'Document']);
  assert.deepEqual(subs.map(sub => sub.name), ['DB', 'Program', 'Document']);
  assert.deepEqual(subs.map(sub => sub.plannedHours), [8, 20, 6]);
  assert.ok(subs.every(sub => sub.id && sub.startDate === '' && sub.completedDate === '' && sub.completed === false));
  assert.equal(C.KIND_BY_ID.DB.title, 'Design Basis');
  assert.equal(C.KIND_BY_ID.Program.title, '程序');
  assert.equal(C.KIND_BY_ID.Document.title, '文档');
});
test('subitem templates are editable, deduplicated and can be empty', () => {
  const empty = C.emptyState();
  assert.deepEqual(empty.subitemTemplates.map(template => template.name), ['DB', 'Program', 'Document']);
  const raw = { projects: [], entries: [], subitemTemplates: [
    { id: 'DB', name: ' 设计基础 ' },
    { id: 'x1', name: '需求分析' },
    { id: 'x1', name: '测试' },
    { id: '', name: '' },
    { name: '需求分析' },
    { id: 'x2', name: ' program ' }
  ] };
  const state = C.coerceState(raw);
  assert.deepEqual(state.subitemTemplates.map(template => template.name), ['设计基础', '需求分析', '测试', 'program']);
  assert.equal(new Set(state.subitemTemplates.map(template => template.id)).size, state.subitemTemplates.length);
  assert.equal(C.KIND_BY_ID.Custom.label, '自定义');
  assert.deepEqual(C.parseBackup(JSON.stringify(C.buildBackup(state))).subitemTemplates, state.subitemTemplates);
  assert.deepEqual(C.coerceState({ projects: [], entries: [], subitemTemplates: [] }).subitemTemplates, []);
  assert.deepEqual(C.coerceState({ projects: [], entries: [] }).subitemTemplates.map(template => template.name), ['DB', 'Program', 'Document']);
});
test('custom subitem kind keeps its custom name', () => {
  const state = C.coerceState({
    projects: [{ id: 'p', name: 'P', plannedHours: 1, subitems: [{ id: 's', kind: 'Custom', name: '需求分析', plannedHours: 2 }] }],
    entries: []
  });
  const subitem = state.projects[0].subitems[0];
  assert.equal(subitem.kind, 'Custom');
  assert.equal(subitem.name, '需求分析');
  assert.equal(C.subitemLabel(subitem), '自定义 · 需求分析');
});
test('formatHours trims trailing zeros and rounds to 2 decimals', () => {
  assert.equal(C.formatHours(2), '2');
  assert.equal(C.formatHours(2.5), '2.5');
  assert.equal(C.formatHours(1.256), '1.26');
  assert.equal(C.formatHours(-0.0001), '0');
});

console.log('project and subitem rollups');
test('project actual = direct + every subitem; remaining = plan - actual', () => {
  const state = sampleState();
  const stats = C.getProjectStats(state.projects[0], state.entries);
  assert.equal(stats.actual, 6.5);
  assert.equal(stats.direct, 1);
  assert.equal(stats.bySubitem.s_db, 1.5);
  assert.equal(stats.bySubitem.s_prog, 3.5);
  assert.equal(stats.bySubitem.s_doc, 0.5);
  assert.equal(stats.planned, 40);
  assert.equal(stats.remaining, 33.5);
  assert.equal(stats.over, false);
  assert.equal(stats.progress, 16.25);
});
test('subitem actual only counts its own entries', () => {
  const state = sampleState();
  const project = state.projects[0];
  const db = C.getSubitemStats(project, project.subitems[0], state.entries);
  const program = C.getSubitemStats(project, project.subitems[1], state.entries);
  assert.equal(db.actual, 1.5);
  assert.equal(db.remaining, 6.5);
  assert.equal(program.actual, 3.5);
  assert.equal(program.remaining, 16.5);
});
test('over-budget values stay signed and report overBy', () => {
  const state = sampleState();
  state.projects[0].plannedHours = 5;
  const stats = C.getProjectStats(state.projects[0], state.entries);
  assert.equal(stats.actual, 6.5);
  assert.equal(stats.remaining, -1.5);
  assert.equal(stats.over, true);
  assert.equal(stats.overBy, 1.5);
  assert.equal(stats.progress, 100);
});
test('unknown subitem references count as direct hours instead of being lost', () => {
  const state = sampleState();
  state.entries.push({ id: 'e9', date: '2026-12-15', projectId: 'p1', subitemId: 'missing', hours: 0.5, note: '', createdAt: 12 });
  const stats = C.getProjectStats(state.projects[0], state.entries);
  assert.equal(stats.actual, 7);
  assert.equal(stats.direct, 1.5);
});

console.log('status');
test('project status: planned, active, overdue, done', () => {
  const state = sampleState();
  const project = state.projects[0];
  assert.equal(C.getProjectStatus(project, [], '2026-12-15').key, 'active');
  assert.equal(C.getProjectStatus({ ...project, startDate: '2026-12-20' }, [], '2026-12-15').key, 'planned');
  assert.equal(C.getProjectStatus({ ...project, dueDate: '2026-12-10' }, [], '2026-12-15').key, 'overdue');
  assert.equal(C.getProjectStatus(project, state.entries, '2026-12-15').key, 'active');
  assert.equal(C.getProjectStatus({ ...project, dueDate: '2026-12-10' }, state.entries, '2026-12-15').key, 'overdue');
  assert.equal(C.getProjectStatus({ ...project, completedDate: '2026-12-14', dueDate: '2026-12-10' }, state.entries, '2026-12-15').key, 'done');
  assert.equal(C.getProjectStatus({ ...project, startDate: '', dueDate: '', plannedHours: 0 }, [], '2026-12-15').key, 'planned');
});
test('actual hours make a project active even without dates', () => {
  const project = { id: 'x', name: 'X', plannedHours: 1, startDate: '', dueDate: '', completedDate: '', subitems: [] };
  assert.equal(C.getProjectStatus(project, [{ projectId: 'x', hours: 1 }], today).key, 'active');
});
test('ongoing count excludes planned and completed projects', () => {
  const state = sampleState();
  const planned = { ...state.projects[0], id: 'p2', name: '未来项目', startDate: '2026-12-20', dueDate: '', completedDate: '', subitems: [], color: '#12A594' };
  const done = { ...state.projects[0], id: 'p3', name: '已完成', completedDate: '2026-12-14', dueDate: '', subitems: [], color: '#E08A1E' };
  assert.equal(C.countOngoingProjects([...state.projects, planned, done], state.entries, today), 1);
});
test('completion is a manual flag independent of the completion date', () => {
  const project = { id: 'x', name: 'X', plannedHours: 1, startDate: '2026-12-01', dueDate: '2026-12-31', completedDate: '', subitems: [] };
  assert.equal(C.getProjectStatus(project, [], today).key, 'active');
  assert.equal(C.getProjectStatus({ ...project, completed: true }, [], today).key, 'done');
  assert.equal(C.getProjectStatus({ ...project, completed: true, completedDate: '' }, [], today).key, 'done');
  assert.equal(C.getProjectStatus({ ...project, completed: true, completedDate: '2027-02-01' }, [], today).key, 'done');
  assert.equal(C.getProjectStatus({ ...project, completed: false, completedDate: '2027-02-01' }, [], today).key, 'active');
  assert.equal(C.getProjectStatus({ ...project, completed: false, completedDate: '2027-02-01', dueDate: '2026-12-10' }, [], today).key, 'overdue');
});

console.log('date grouping and summaries');
test('today card is first even with future-dated entries', () => {
  const entries = [
    { id: 'a', date: '2026-12-15', projectId: 'p1', hours: 1 },
    { id: 'b', date: '2026-12-20', projectId: 'p1', hours: 2 },
    { id: 'c', date: '2026-12-14', projectId: 'p1', hours: 3 },
    { id: 'd', date: '2026-12-14', projectId: 'p1', hours: 0.5 }
  ];
  const groups = C.groupEntriesByDate(entries, today);
  assert.deepEqual(groups.map(g => g.date), ['2026-12-15', '2026-12-20', '2026-12-14']);
  assert.equal(groups[2].total, 3.5);
  assert.equal(groups[2].entries.length, 2);
});
test('today card is added when it has no entries', () => {
  const groups = C.groupEntriesByDate([{ id: 'a', date: '2026-12-14', projectId: 'p1', hours: 1 }], today);
  assert.deepEqual(groups.map(g => g.date), ['2026-12-15', '2026-12-14']);
  assert.equal(groups[0].entries.length, 0);
});
test('range grouping can omit the empty today card', () => {
  const groups = C.groupEntriesByDate(
    [{ id: 'a', date: '2026-12-20', projectId: 'p1', hours: 1 }],
    today,
    { includeToday: false }
  );
  assert.deepEqual(groups.map(group => group.date), ['2026-12-20']);
});
test('period summaries and project preview ignore dates outside the range', () => {
  const entries = [
    { id: 'a', date: '2026-12-13', projectId: 'p1', hours: 9 },
    { id: 'b', date: '2026-12-14', projectId: 'p1', hours: 1.5 },
    { id: 'c', date: '2026-12-15', projectId: 'p2', hours: 2 },
    { id: 'd', date: '2026-12-15', projectId: 'p1', hours: 1 },
    { id: 'e', date: '2026-12-31', projectId: 'p2', hours: 8 }
  ];
  const range = C.getPeriodRange('week', '2026-12-15');
  const summary = C.summarizePeriod(entries, range.start, range.end);
  assert.equal(summary.total, 4.5);
  assert.equal(summary.count, 3);
  assert.equal(summary.days, 2);

  const projects = [
    { id: 'p1', name: '项目一' },
    { id: 'p2', name: '项目二' },
    { id: 'p3', name: '项目三' }
  ];
  const preview = C.projectHoursInRange(projects, entries, range.start, range.end);
  assert.equal(preview.total, 4.5);
  assert.deepEqual(preview.items.map(item => [item.project.id, item.hours]), [['p1', 2.5], ['p2', 2]]);
  assert.equal(preview.items.some(item => item.project.id === 'p3'), false);
});
test('month summary only counts the current month', () => {
  const state = sampleState();
  const month = C.summarizeMonth(state.entries, today);
  assert.equal(month.total, 6);
  assert.equal(month.days, 2);
  assert.equal(month.count, 4);
});
test('overall summary uses project plans and counts statuses', () => {
  const state = sampleState();
  const summary = C.summarizeAll(state.projects, state.entries, today);
  assert.equal(summary.planned, 40);
  assert.equal(summary.actual, 6.5);
  assert.equal(summary.remaining, 33.5);
  assert.equal(summary.ongoing, 1);
  assert.equal(summary.counts.active, 1);
});
test('project sorting puts overdue/active before planned/done', () => {
  const state = sampleState();
  const base = state.projects[0];
  const active = base;
  const overdue = { ...base, id: 'p2', name: '超期项目', dueDate: '2026-12-01', subitems: [], color: '#E08A1E' };
  const planned = { ...base, id: 'p3', name: '未开始项目', startDate: '2026-12-20', dueDate: '', subitems: [], color: '#12A594' };
  const done = { ...base, id: 'p4', name: '完成项目', completedDate: '2026-12-14', subitems: [], color: '#E8589A' };
  const sorted = C.sortProjects([active, planned, done, overdue], [], today);
  assert.deepEqual(sorted.map(item => item.id), ['p2', 'p1', 'p3', 'p4']);
});
test('weekend detection marks Saturday and Sunday', () => {
  assert.equal(C.isWeekend('2026-12-19'), true);
  assert.equal(C.isWeekend('2026-12-20'), true);
  assert.equal(C.isWeekend('2026-12-18'), false);
  assert.equal(C.isWeekend('not-a-date'), false);
});
test('project picker sorting puts the most recently recorded projects first', () => {
  const projects = [
    { id: 'a', name: 'A', plannedHours: 10, startDate: '2026-12-01', subitems: [] },
    { id: 'b', name: 'B', plannedHours: 10, startDate: '2026-12-01', subitems: [] },
    { id: 'c', name: 'C', plannedHours: 10, startDate: '2026-12-01', subitems: [] },
    { id: 'd', name: 'D', plannedHours: 10, startDate: '2026-12-01', completed: true, subitems: [] }
  ];
  const entries = [
    { type: 'project', projectId: 'b', date: '2026-12-18', createdAt: 1, hours: 1 },
    { type: 'project', projectId: 'c', date: '2026-12-10', createdAt: 99, hours: 2 },
    { type: 'project', projectId: 'b', date: '2026-12-10', createdAt: 100, hours: 3 },
    { type: 'nonproject', projectId: '', date: '2026-12-19', hours: 9, category: '会议' }
  ];
  const used = C.projectLastUsedMap(entries);
  assert.equal(used.get('b').date, '2026-12-18');
  assert.equal(used.get('c').date, '2026-12-10');
  const sorted = C.sortProjectsByRecentUse(projects, entries, '2026-12-19');
  assert.deepEqual(sorted.map(project => project.id), ['b', 'c', 'a', 'd']);
});

console.log('backup, import and coercion');
test('valid import round-trips projects and entries', () => {
  const state = sampleState();
  const backup = C.buildBackup(state, new Date('2026-12-15T00:00:00Z'));
  const restored = C.parseBackup(JSON.stringify(backup));
  assert.equal(restored.projects.length, 1);
  assert.equal(restored.entries.length, 5);
  assert.equal(restored.projects[0].subitems.length, 3);
  assert.equal(C.getProjectStats(restored.projects[0], restored.entries).actual, 6.5);
});
test('invalid imports throw friendly errors', () => {
  assert.throws(() => C.parseBackup('{bad json'), /JSON/);
  assert.throws(() => C.parseBackup({ projects: [] }), /缺少项目或工时记录/);
  assert.throws(() => C.parseBackup({ app: 'other', projects: [], entries: [] }), /不是工时簿/);
  assert.throws(() => C.parseBackup({ projects: [{ id: 'p', name: '' }], entries: [] }), /没有可识别的项目/);
});
test('coerceState drops invalid entries, orphaned projects and fixes subitem refs', () => {
  const raw = {
    projects: [{ id: 'p1', name: ' P ', plannedHours: '12.345', subitems: [{ id: 's1', kind: 'Nope', name: '' }] }],
    entries: [
      { id: 'e1', date: '2026-12-15', projectId: 'p1', subitemId: 's1', hours: '1.234' },
      { id: 'e2', date: '2026-12-15', projectId: 'p1', subitemId: 'gone', hours: 1 },
      { id: 'e3', date: 'not-a-date', projectId: 'p1', hours: 1 },
      { id: 'e4', date: '2026-12-15', projectId: 'missing', hours: 1 },
      { id: 'e5', date: '2026-12-15', projectId: 'p1', hours: -2 },
      { id: 'e6', date: '2026-12-15', projectId: 'p1', hours: 0 }
    ]
  };
  const state = C.coerceState(raw);
  assert.equal(state.projects.length, 1);
  assert.equal(state.projects[0].name, 'P');
  assert.equal(state.projects[0].plannedHours, 12.35);
  assert.equal(state.projects[0].subitems[0].kind, 'Program');
  assert.equal(state.projects[0].subitems[0].name, 'Program');
  assert.equal(state.entries.length, 2);
  assert.equal(state.entries[0].hours, 1.23);
  assert.equal(state.entries[1].subitemId, '');
});
test('coerceState handles a completely empty or broken object', () => {
  assert.deepEqual(C.coerceState(null), C.emptyState());
  assert.deepEqual(C.coerceState({ projects: 'x', entries: {} }), C.emptyState());
});
test('older backups without a completed flag keep their completion meaning', () => {
  const legacy = C.coerceState({
    projects: [
      { id: 'p1', name: '旧项目已完成', plannedHours: 5, completedDate: '2026-12-10', subitems: [] },
      { id: 'p2', name: '旧项目未完成', plannedHours: 5, completedDate: '', subitems: [] }
    ],
    entries: []
  });
  assert.equal(legacy.projects[0].completed, true);
  assert.equal(legacy.projects[1].completed, false);

  const explicit = C.coerceState({
    projects: [
      {
        id: 'p3', name: '未来完成日期但未完成', plannedHours: 5, completed: false, completedDate: '2027-01-10', subitems: [
          { id: 's1', kind: 'DB', name: 'DB', completedDate: '2027-01-10' }
        ]
      }
    ],
    entries: []
  });
  assert.equal(explicit.projects[0].completed, false);
  assert.equal(explicit.projects[0].completedDate, '2027-01-10');
  assert.equal(explicit.projects[0].subitems[0].completed, true);
});
test('non-project entries are normalized and excluded from project totals', () => {
  const state = C.coerceState({
    projects: [
      { id: 'p1', name: '项目一', plannedHours: 10, subitems: [] }
    ],
    entries: [
      { id: 'e1', date: '2026-12-15', projectId: 'p1', hours: 2 },
      { id: 'e2', date: '2026-12-15', type: 'nonproject', category: '休假', hours: 8, note: '年假' },
      { id: 'e3', date: '2026-12-16', type: 'nonproject', category: '会议', hours: 1.5 },
      { id: 'e4', date: '2026-12-16', type: 'nonproject', category: '自定义', hours: 0.5 }
    ]
  });
  assert.equal(state.entries.length, 4);
  const leave = state.entries.find(entry => entry.id === 'e2');
  assert.equal(leave.type, 'nonproject');
  assert.equal(leave.projectId, '');
  assert.equal(leave.subitemId, '');
  assert.equal(leave.category, '休假');
  assert.equal(state.entries.find(entry => entry.id === 'e4').category, '其他');
  assert.equal(C.isNonProjectEntry(leave), true);
  assert.equal(C.isNonProjectEntry(state.entries.find(entry => entry.id === 'e1')), false);

  const projectStats = C.getProjectStats(state.projects[0], state.entries);
  assert.equal(projectStats.actual, 2);
  assert.equal(projectStats.remaining, 8);

  const period = C.summarizePeriod(state.entries, '2026-12-15', '2026-12-16');
  assert.equal(period.total, 12);
  assert.equal(period.count, 4);
  assert.equal(period.days, 2);

  const preview = C.projectHoursInRange(state.projects, state.entries, '2026-12-15', '2026-12-16');
  assert.equal(preview.total, 2);
  assert.deepEqual(preview.items.map(item => [item.project.id, item.hours]), [['p1', 2]]);
});
test('day notes survive coercion and backup round-trips', () => {
  const state = C.coerceState({
    projects: [{ id: 'p1', name: '项目一', plannedHours: 1, subitems: [] }],
    entries: [],
    dayNotes: {
      '2026-12-15': '  处理邮件\n下午周会  ',
      'not-a-date': '丢弃',
      '2026-12-16': '   '
    }
  });
  assert.deepEqual(state.dayNotes, { '2026-12-15': '处理邮件\n下午周会' });

  state.entries.push({ id: 'e1', date: '2026-12-15', type: 'nonproject', category: '会议', hours: 1, note: '周会' });
  const backup = C.buildBackup(state);
  assert.equal(backup.dayNotes['2026-12-15'], '处理邮件\n下午周会');
  const restored = C.parseBackup(JSON.stringify(backup));
  assert.equal(restored.dayNotes['2026-12-15'], '处理邮件\n下午周会');
  assert.equal(restored.entries[0].type, 'nonproject');
});
test('HTML escaping covers text and attributes', () => {
  assert.equal(C.escapeHtml('<img src=x onerror="alert(1)">&\''), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;');
});
test('pickProjectColor prefers unused palette colors', () => {
  const used = [{ color: C.PALETTE[0] }, { color: C.PALETTE[1] }];
  assert.equal(C.pickProjectColor(used), C.PALETTE[2]);
  assert.equal(C.pickProjectColor([]), C.PALETTE[0]);
});

console.log(`\n${passed} tests passed.`);
