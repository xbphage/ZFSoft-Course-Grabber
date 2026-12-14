// lib/vacancy_probe.js — 冷却原因分类、详情余量探测唤醒与空余目标匹配工具
'use strict';
var matchLib = require('./match');
var configIo = require('./config_io');

function toIntOrNull(v) {
  if (v == null || v === '') return null;
  var n = Number(v);
  return isFinite(n) ? Math.floor(n) : null;
}

function getDetailSeatInfo(detail) {
  var d = detail || {};
  var enrolled = toIntOrNull(d.yxzrs != null ? d.yxzrs : d.yxrs);
  var capacity = toIntOrNull(d.jxbrl != null ? d.jxbrl : d.kzrl);
  var hasVacancy = capacity != null && capacity > 0 && enrolled != null && enrolled < capacity;
  var remaining = (capacity != null && enrolled != null) ? Math.max(0, capacity - enrolled) : null;
  return { enrolled: enrolled, capacity: capacity, remaining: remaining, hasVacancy: hasVacancy };
}

function canWakeSubmitDetail(detail) {
  return !!(detail && detail.do_jxb_id && getDetailSeatInfo(detail).hasVacancy);
}

function isConfirmedFullDetail(detail) {
  var seat = getDetailSeatInfo(detail);
  return seat.capacity != null && seat.capacity > 0 && seat.enrolled != null && seat.enrolled >= seat.capacity;
}

function jitterCooldownMs(baseMs, randVal) {
  var base = Math.max(1000, Number(baseMs) || 30000);
  var r = (typeof randVal === 'number' && isFinite(randVal)) ? randVal : Math.random();
  // 在 -15% ~ +25% 区间随机错峰，避免多门课永远同一秒同步触发重试
  return Math.max(3000, Math.round(base * (0.85 + r * 0.40)));
}

/**
 * 区分提交失败原因：只有明确因名额满引发的失败才标记为 'vacancy'（允许每轮盯盘详情并在有空余时跳过冷却），
 * 时间冲突、未开自动换选的门次上限及其他非余量拒绝则保留原冷却，避免无意义反复报错。
 */
function classifyFailureReason(flag, msg, detail) {
  var m = String(msg || '').trim();
  if (/冲突/.test(m)) return 'conflict';
  if (/最高选课门次|选课门数超限|学分上限/.test(m)) return 'quota_limit';
  var seat = getDetailSeatInfo(detail);
  if (seat.capacity != null && seat.capacity > 0 && seat.enrolled != null && seat.enrolled >= seat.capacity) {
    return 'vacancy';
  }
  if (/无操作权限|不在选课|不可选|非本专业|不允许|未开放|已修读|已选/.test(m)) {
    return 'other';
  }
  if (/^0,/.test(m) || /已满|名额满|人数已满|人数已达上限|无余|没有空余|名额不足/.test(m)) {
    return 'vacancy';
  }
  return 'other';
}

function setCooldownEntry(state, key, ms, reason) {
  if (!state || !key) return;
  var k = String(key);
  if (!state.cooldown) state.cooldown = {};
  if (!state.cooldownReason) state.cooldownReason = {};
  state.cooldown[k] = Date.now() + ms;
  state.cooldownReason[k] = reason || 'other';
}

function clearCooldownKeys(state, keys) {
  if (!state) return;
  (Array.isArray(keys) ? keys : []).forEach(function (key) {
    if (!key) return;
    var k = String(key);
    if (state.cooldown) delete state.cooldown[k];
    if (state.cooldownReason) delete state.cooldownReason[k];
  });
}

function activeReasonForKey(state, key, now) {
  if (!state || !key || !state.cooldown) return '';
  var k = String(key);
  var until = Number(state.cooldown[k]) || 0;
  if (!(until > now)) return '';
  return (state.cooldownReason && state.cooldownReason[k]) || 'other';
}

/**
 * 判断课程当前冷却态：
 * - active=false：未冷却，正常走抢课流程；
 * - active=true 且 canProbe=true：因满员/无可用班进入软冷却，允许每轮查详情并在 yxzrs < jxbrl 时立即唤醒；
 * - active=true 且 canProbe=false：非空余阻断（冲突/门次上限等），保持静默冷却。
 */
function inspectCourseCooldown(state, course, now) {
  var ts = now || Date.now();
  var kch = String((course && (course.kch || course.kch_id)) || '');
  var jxb = (course && course.jxb_id) ? String(course.jxb_id) : '';
  var kchReason = activeReasonForKey(state, kch, ts);
  var jxbReason = activeReasonForKey(state, jxb, ts);
  if (!kchReason && !jxbReason) {
    return { active: false, canProbe: false, reason: '' };
  }
  if (kchReason && kchReason !== 'vacancy') {
    return { active: true, canProbe: false, reason: kchReason };
  }
  if (jxbReason && jxbReason !== 'vacancy') {
    return { active: true, canProbe: false, reason: jxbReason };
  }
  return { active: true, canProbe: true, reason: 'vacancy' };
}

/**
 * 从教学班详情列表中筛选满足“未锁定 + 无非空余硬冷却 + 有加密ID且 yxzrs < jxbrl”的唤醒候选班。
 */
function selectWakeCandidates(detailList, state, course, lockedCourses, now) {
  var ts = now || Date.now();
  var kch = String((course && (course.kch || course.kch_id)) || '');
  var kchReason = activeReasonForKey(state, kch, ts);
  if (kchReason && kchReason !== 'vacancy') return [];
  return (Array.isArray(detailList) ? detailList : []).filter(function (d) {
    if (!d || configIo.isCourseLocked(lockedCourses, course, d)) return false;
    var jxbReason = d.jxb_id ? activeReasonForKey(state, d.jxb_id, ts) : '';
    if (jxbReason && jxbReason !== 'vacancy') return false;
    return canWakeSubmitDetail(d);
  });
}

/**
 * 对实况目录条目匹配配置中的目标规则（含 @星期-节次 / @教师 过滤与年级限制），
 * 同时汇总所有当前有空余名额且未选、未锁定的命中课程（按配置优先级升序）。
 */
function matchOpenItemsToTargets(items, cfg) {
  var built = matchLib.buildTargets((cfg && cfg.targets) || {});
  var lockedCourses = configIo.normalizeLockedCourses(cfg && cfg.lockedCourses);
  var matchedOpenTargets = [];

  (Array.isArray(items) ? items : []).forEach(function (it) {
    if (!it) return;
    it.matchesTarget = false;
    it.matchedPrio = -1;
    it.matchedRule = '';
    if (!built.list.length) return;

    var pseudoDetail = {
      sksj: it.timeText || '',
      jsxx: it.rawJsxx || it.teacher || '',
      jxdd: it.location || ''
    };
    for (var i = 0; i < built.list.length; i++) {
      var rule = built.list[i];
      if (!matchLib.matchTargetRule([rule], it, built.njdm)) continue;
      if ((rule.time || rule.rawFilter) && !matchLib.matchDetailFilter(rule, pseudoDetail)) continue;
      it.matchesTarget = true;
      it.matchedPrio = i;
      it.matchedRule = rule.value + (rule.rawFilter ? '@' + rule.rawFilter : '');
      if (it.status === 'open' && Number(it.remaining) > 0 && it.selectState === 'none' && !configIo.isCourseLocked(lockedCourses, it)) {
        matchedOpenTargets.push(it);
      }
      break;
    }
  });

  matchedOpenTargets.sort(function (a, b) {
    return a.matchedPrio - b.matchedPrio;
  });
  return { matchedOpenTargets: matchedOpenTargets };
}

module.exports = {
  toIntOrNull: toIntOrNull,
  getDetailSeatInfo: getDetailSeatInfo,
  canWakeSubmitDetail: canWakeSubmitDetail,
  isConfirmedFullDetail: isConfirmedFullDetail,
  jitterCooldownMs: jitterCooldownMs,
  classifyFailureReason: classifyFailureReason,
  setCooldownEntry: setCooldownEntry,
  clearCooldownKeys: clearCooldownKeys,
  inspectCourseCooldown: inspectCourseCooldown,
  selectWakeCandidates: selectWakeCandidates,
  matchOpenItemsToTargets: matchOpenItemsToTargets
};
