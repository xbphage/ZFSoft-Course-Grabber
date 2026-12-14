// lib/match.js — 目标解析与模糊匹配（逻辑源自 选课助手.user.js，纯逻辑无副作用）
//
// config.targets 用字段分别声明类型，kch/jxb/kw 至少填一个：
//   kch     = 课程号（与列表 kch 完全相等，支持 @星期-起节-止节，如 9988080@2-7-8 表示周二7-8节）
//   jxb     = 教学班 ID（32位十六进制，与列表 jxb_id 完全相等，忽略大小写）
//   kw      = 关键词（课程名 kcmc 或 教学班名 jxbmc 包含该词，同样支持 @星期-起节-止节）
//   njdm_id = 年级过滤（可选，作用于所有目标；留空则不按年级过滤）
// 每个字段支持：单个字符串 / 逗号或换行分隔的多个值 / 数组。

var schedule = require('./schedule');

function isKch(v) { return /^\d+$/.test(String(v)); }

function isJxb(v) { return /^[0-9A-Fa-f]{32}$/.test(String(v)); }

// 字段值（字符串 / 数组）拆成条目列表，逗号、中文逗号、换行皆可分隔
function splitList(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  return String(v).split(/[,，\r\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
}

// 解析时间过滤串：2-7-8 -> {day:2, start:7, end:8}；2-7 -> {day:2, start:7, end:7}；2 -> {day:2, start:null, end:null}
function parseTimeFilter(spec) {
  var s = String(spec || '').trim();
  var m = s.match(/^([1-7])(?:-(\d+)(?:-(\d+))?)?$/);
  if (!m) return null;
  var day = parseInt(m[1], 10);
  var start = m[2] != null ? parseInt(m[2], 10) : null;
  var end = m[3] != null ? parseInt(m[3], 10) : start;
  return { day: day, start: start, end: end };
}

function parseEntry(type, raw) {
  var s = String(raw || '').trim();
  var at = s.indexOf('@');
  var val = at > -1 ? s.slice(0, at).trim() : s;
  var filter = at > -1 ? s.slice(at + 1).trim() : '';
  if (type === 'jxb') val = val.toUpperCase();
  var item = { type: type, value: val };
  if (filter) {
    item.rawFilter = filter;
    var tf = parseTimeFilter(filter);
    if (tf) item.time = tf;
  }
  return item;
}

// 从 config.targets = {kch, jxb, kw, njdm_id, priorityMode} 生成目标列表
// 返回 { list: [目标...], njdm: [年级过滤值...] }
function buildTargets(fields) {
  fields = fields || {};
  var kchList = splitList(fields.kch).map(function (v) { return parseEntry('kch', v); });
  var jxbList = splitList(fields.jxb).map(function (v) { return parseEntry('jxb', v); });
  var kwList = splitList(fields.kw).map(function (v) { return parseEntry('kw', v); });
  var out = fields.priorityMode === 'kw_first'
    ? kwList.concat(kchList, jxbList)
    : kchList.concat(jxbList, kwList);
  return { list: out, njdm: splitList(fields.njdm_id) };
}

function matchTimeSlot(sksj, tf) {
  if (!sksj || !tf) return false;
  var segs = schedule.parseSchedule(sksj);
  if (segs && segs.length) {
    return segs.some(function (seg) {
      if (seg.day !== tf.day) return false;
      if (tf.start == null) return true;
      return seg.start === tf.start && seg.end === tf.end;
    });
  }
  // 兜底：部分接口返回的 sksj 不带 {1-17周}
  var parts = String(sksj).split(/<br\s*\/?>/i);
  for (var i = 0; i < parts.length; i++) {
    var m = parts[i].match(/星期([一二三四五六日天])第(\d+)(?:-(\d+))?节/);
    if (!m) continue;
    var day = schedule.DAY_MAP[m[1]];
    var start = parseInt(m[2], 10);
    var end = m[3] ? parseInt(m[3], 10) : start;
    if (day === tf.day && (tf.start == null || (start === tf.start && end === tf.end))) return true;
  }
  return false;
}

function matchDetailFilter(rule, detail) {
  if (!rule || (!rule.time && !rule.rawFilter)) return true;
  if (!detail) return false;
  if (rule.time) return matchTimeSlot(detail.sksj || '', rule.time);
  var hay = (String(detail.sksj || '') + ' ' + String(detail.jxdd || '') + ' ' + String(detail.jsxx || '')).toLowerCase();
  return hay.indexOf(String(rule.rawFilter).toLowerCase()) > -1;
}

// 返回首个命中的目标 { index, rule }；未命中返回 null。
// 配置了年级过滤 njdm 时，课程须属于该年级；宽松处理：课程无年级字段时不过滤。
function matchTargetRule(targets, course, njdm) {
  if (njdm && njdm.length) {
    var cg = String(course.njdm_id || '');
    if (cg) {
      var grades = splitList(cg);
      var gradeHit = grades.some(function (g) { return njdm.indexOf(g) > -1; });
      if (!gradeHit) return null;
    }
  }
  var kcmc = String(course.kcmc || '');
  var jxbmc = String(course.jxbmc || '');
  var kcgs = String(course.kcgsmc || course.kcgs || course.zyfxmc || '');
  var kcmcLower = kcmc.toLowerCase();
  var jxbmcLower = jxbmc.toLowerCase();
  var kcgsLower = kcgs.toLowerCase();
  var kch = String(course.kch || course.kch_id || '');
  var jxb = String(course.jxb_id || '').toUpperCase();
  for (var i = 0; i < targets.length; i++) {
    var t = targets[i];
    var hit = false;
    if (t.type === 'kch' && kch === t.value) hit = true;
    else if (t.type === 'jxb' && jxb === t.value) hit = true;
    else if (t.type === 'kw') {
      var kw = String(t.value || '').toLowerCase();
      if (kcmcLower.indexOf(kw) > -1 || jxbmcLower.indexOf(kw) > -1 || (kcgsLower && kcgsLower.indexOf(kw) > -1)) hit = true;
    }
    if (!hit) continue;
    // 若列表项本身已带 sksj 且规则要求时间过滤，提前过滤不匹配的平行班
    if ((t.time || t.rawFilter) && course.sksj && !matchDetailFilter(t, course)) continue;
    return { index: i, rule: t };
  }
  return null;
}

function matchPriority(targets, course, njdm) {
  var r = matchTargetRule(targets, course, njdm);
  return r ? r.index : -1;
}

function matchTarget(targets, course, njdm) {
  return matchPriority(targets, course, njdm) > -1;
}

module.exports = {
  isKch: isKch,
  isJxb: isJxb,
  splitList: splitList,
  parseTimeFilter: parseTimeFilter,
  buildTargets: buildTargets,
  matchTimeSlot: matchTimeSlot,
  matchDetailFilter: matchDetailFilter,
  matchTargetRule: matchTargetRule,
  matchPriority: matchPriority,
  matchTarget: matchTarget
};
