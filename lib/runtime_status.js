// lib/runtime_status.js — 汇总抢课运行态快照（已选课程、轮询规则、命中课程人数与冷却状态）
'use strict';
var params = require('./params');
var matchLib = require('./match');
var liveQuery = require('./live_query');
var configIo = require('./config_io');
var conflictLib = require('./conflict');

function firstDefined() {
  for (var i = 0; i < arguments.length; i++) {
    if (arguments[i] != null && arguments[i] !== '') return arguments[i];
  }
  return null;
}

function normalizeChoosedList(rawChoosed, grabbedMap, lockedCourses) {
  var out = [];
  var seenJxb = {};
  var seenKch = {};
  (Array.isArray(rawChoosed) ? rawChoosed : []).forEach(function (c) {
    var item = (c && c.selectState === undefined && c.teacher === undefined)
      ? liveQuery.normalizeChoosedItem(c)
      : Object.assign({}, c);
    var grabbed = !!(grabbedMap && (grabbedMap[item.kch] || grabbedMap[item.kch_id] || (item.jxb_id && grabbedMap[item.jxb_id])));
    item.grabbedHere = grabbed;
    item.locked = configIo.isCourseLocked(lockedCourses, item);
    out.push(item);
    if (item.jxb_id) seenJxb[item.jxb_id] = true;
    if (item.kch) seenKch[item.kch] = true;
    if (item.kch_id) seenKch[item.kch_id] = true;
  });

  if (grabbedMap) {
    Object.keys(grabbedMap).forEach(function (key) {
      var g = grabbedMap[key];
      if (!g) return;
      if ((g.jxb_id && seenJxb[g.jxb_id]) || (g.kch && seenKch[g.kch])) return;
      seenKch[g.kch || key] = true;
      out.push({
        kch: String(g.kch || key),
        kch_id: String(g.kch_id || g.kch || key),
        jxb_id: String(g.jxb_id || ''),
        do_jxb_id: '',
        kcmc: String(g.kcmc || key),
        jxbmc: String(g.jxbmc || ''),
        teacher: liveQuery.formatTeacher(liveQuery.cleanText(g.jsxx || '')) || liveQuery.cleanText(g.teacher || ''),
        rawJsxx: liveQuery.cleanText(g.jsxx || ''),
        timeText: liveQuery.cleanText(g.sksj || g.timeText || ''),
        location: liveQuery.cleanText(g.jxdd || g.location || ''),
        credit: params.fmtXf(g.xf || g.credit),
        kklxdm: String(g.kklxdm || ''),
        rwlx: '',
        category: '',
        droppable: false,
        grabbedHere: true,
        locked: configIo.isCourseLocked(lockedCourses, g)
      });
    });
  }
  return out;
}

function pickCourseDetail(course, detailCache, detailByKch) {
  var jxbId = String((course && course.jxb_id) || '');
  var kch = String((course && (course.kch || course.kch_id)) || '');
  if (jxbId && detailCache && detailCache[jxbId]) return detailCache[jxbId];
  if (!jxbId && kch && detailByKch && detailByKch[kch]) return detailByKch[kch];
  if (kch && detailByKch && detailByKch[kch] && String(detailByKch[kch].jxb_id || '') === jxbId) {
    return detailByKch[kch];
  }
  return null;
}

function buildMatchedCourseItem(hit, ctx) {
  var course = hit.course || {};
  var kl = String(course.kklxdm || hit.kl || '10');
  var kch = String(course.kch || course.kch_id || '');
  var kchId = String(course.kch_id || course.kch || '');
  var detail = pickCourseDetail(course, ctx.detailCache, ctx.detailByKch);
  var d = detail || {};

  var jxbId = String(d.jxb_id || course.jxb_id || '');
  var jxbmc = String(d.jxbmc || course.jxbmc || '');
  var rawJsxx = liveQuery.cleanText(firstDefined(d.jsxx, course.jsxx, ''));
  var teacher = liveQuery.formatTeacher(rawJsxx) || liveQuery.cleanText(firstDefined(d.jsxm, course.jsxm, ''));
  var timeText = liveQuery.cleanText(firstDefined(d.sksj, course.sksj, ''));
  var location = liveQuery.cleanText(firstDefined(d.jxdd, course.jxdd, d.cdmc, course.cdmc, ''));
  var credit = params.fmtXf(firstDefined(d.xf, course.xf));

  var dEnrolled = liveQuery.toIntOrNull(firstDefined(d.yxzrs, d.yxrs));
  var dCapacity = liveQuery.toIntOrNull(firstDefined(d.jxbrl, d.kzrl));
  var lEnrolled = liveQuery.toIntOrNull(firstDefined(course.yxzrs, course.yxrs));
  var lCapacity = liveQuery.toIntOrNull(firstDefined(course.jxbrl, course.kzrl));
  var enrolled = dEnrolled != null ? dEnrolled : lEnrolled;
  var capacity = dCapacity != null ? dCapacity : lCapacity;
  var countSource = (dEnrolled != null || dCapacity != null) ? 'detail' : ((lEnrolled != null || lCapacity != null) ? 'list' : 'none');
  var remaining = (enrolled != null && capacity != null) ? Math.max(0, capacity - enrolled) : null;

  var selectState = liveQuery.resolveSelectState(kch, kchId, jxbId, jxbmc, ctx.choosedIdx);
  var choosedMatch = (selectState === 'exact' || selectState === 'course') && ctx.choosedIdx
    ? ((jxbId && ctx.choosedIdx.byJxb[jxbId]) || ctx.choosedIdx.byKch[kch] || ctx.choosedIdx.byKch[kchId] || null)
    : null;
  if (choosedMatch) {
    if (!teacher && choosedMatch.teacher) teacher = choosedMatch.teacher;
    if (!timeText && choosedMatch.timeText) timeText = choosedMatch.timeText;
    if (!location && choosedMatch.location) location = choosedMatch.location;
    if (!credit && choosedMatch.credit) credit = choosedMatch.credit;
  }
  var hasDetail = !!(detail || (choosedMatch && (choosedMatch.timeText || choosedMatch.teacher)));
  var grabbedHere = !!(ctx.grabbedMap && (ctx.grabbedMap[kch] || ctx.grabbedMap[kchId] || (jxbId && ctx.grabbedMap[jxbId])));
  var isLocked = configIo.isCourseLocked(ctx.lockedCourses, course, d);
  var cdJxb = (jxbId && ctx.cooldownMap && Number(ctx.cooldownMap[jxbId])) || 0;
  var cdKch = (kch && ctx.cooldownMap && Number(ctx.cooldownMap[kch])) || 0;
  var cooldownUntil = Math.max(cdJxb > ctx.now ? cdJxb : 0, cdKch > ctx.now ? cdKch : 0);
  var reasonMap = ctx.cooldownReasonMap || {};
  var cooldownReason = (cdJxb > ctx.now && reasonMap[jxbId]) || (cdKch > ctx.now && reasonMap[kch]) || '';
  var outcome = (jxbId && ctx.outcomeMap && ctx.outcomeMap[jxbId]) || (kch && ctx.outcomeMap && ctx.outcomeMap[kch]) || null;

  var actionState = 'ready';
  var actionLabel = '下轮尝试';
  if (selectState === 'exact' || selectState === 'course') {
    actionState = 'selected';
    actionLabel = (grabbedHere ? '本轮抢中' : '已选此班') + (isLocked ? '·已锁定' : '');
  } else if (isLocked) {
    actionState = 'locked';
    actionLabel = '已人工锁定(禁选)';
  } else if (selectState === 'other_class') {
    actionState = 'other_class';
    actionLabel = '同课已选他班';
  } else if (ctx.claimMap && ctx.claimMap[kch]) {
    actionState = 'selected';
    actionLabel = '本轮已选';
  } else if (ctx.serverQuotaFull) {
    var canSwap = ctx.autoReplaceQuota && !!conflictLib.findLowestVictim(ctx.choosedList, {
      targets: ctx.targets,
      njdm: ctx.njdm,
      lockedCourses: ctx.lockedCourses
    }, hit.prio, course, detail);
    if (!canSwap) {
      actionState = 'quota_stopped';
      actionLabel = '已达上限·已停轮报';
    } else if (cooldownUntil > ctx.now && cooldownReason && cooldownReason !== 'vacancy') {
      actionState = 'cooling';
      actionLabel = '冷却重试中';
    } else {
      actionState = 'cooling';
      cooldownReason = 'vacancy';
      actionLabel = '高优盯盘·等空位换选';
    }
  } else if (cooldownUntil > ctx.now) {
    actionState = (outcome && outcome.status === 'no_class') ? 'no_class' : 'cooling';
    if (cooldownReason === 'vacancy') {
      actionLabel = actionState === 'no_class' ? '无可选班·盯盘中' : '满员冷却·每轮盯盘';
    } else {
      actionLabel = actionState === 'no_class' ? '无可选班·冷却中' : '冷却重试中';
    }
  } else if (ctx.dryRun) {
    actionState = 'dry_run';
    actionLabel = '干跑监控中';
  }

  var rule = hit.rule || {};
  return {
    kch: kch,
    kch_id: kchId,
    jxb_id: jxbId,
    kcmc: String(course.kcmc || d.kcmc || ''),
    jxbmc: jxbmc,
    kl: kl,
    prio: typeof hit.prio === 'number' ? hit.prio : 0,
    ruleType: rule.type || '',
    ruleValue: rule.value || '',
    rawFilter: rule.rawFilter || '',
    teacher: teacher,
    timeText: timeText,
    location: location,
    credit: credit,
    enrolled: enrolled,
    capacity: capacity,
    remaining: remaining,
    countSource: countSource,
    hasDetail: hasDetail,
    selectState: selectState,
    grabbedHere: grabbedHere,
    locked: isLocked,
    cooldownUntil: cooldownUntil,
    cooldownReason: cooldownReason,
    actionState: actionState,
    actionLabel: actionLabel,
    lastMsg: outcome && outcome.msg ? String(outcome.msg) : '',
    lastAt: outcome && outcome.at ? outcome.at : 0
  };
}

function buildPollingRules(targets, njdm, choosed, matchedCourses, missingTabs, hasScanned, now) {
  return (Array.isArray(targets) ? targets : []).map(function (rule, idx) {
    var selHits = choosed.filter(function (c) { return !!matchLib.matchTargetRule([rule], c, njdm); });
    var liveHits = matchedCourses.filter(function (m) {
      return m.prio === idx || !!matchLib.matchTargetRule([rule], m, njdm);
    });
    var cooldowns = liveHits
      .map(function (m) { return m.cooldownUntil; })
      .filter(function (t) { return t > now; });
    var minCooldownUntil = cooldowns.length ? Math.min.apply(null, cooldowns) : 0;

    var status = 'waiting';
    var cooldownReason = '';
    var statusLabel = hasScanned ? '暂未放出（在选列表暂无）' : '等待首轮扫描…';
    if (selHits.length) {
      status = 'selected';
      var names = selHits.slice(0, 2).map(function (x) { return x.kcmc || x.kch; }).join('、');
      statusLabel = '已选上（' + names + '）';
    } else if (liveHits.length) {
      var anyReady = liveHits.some(function (m) { return m.actionState === 'ready' || m.actionState === 'dry_run'; });
      var allLocked = liveHits.every(function (m) { return !!m.locked; });
      if (allLocked) {
        status = 'locked';
        statusLabel = '命中 · 已人工锁定（禁选/禁退）';
      } else {
        var anyVacancyProbe = liveHits.some(function (m) { return m.cooldownReason === 'vacancy'; });
        status = anyReady ? 'ready' : 'cooling';
        cooldownReason = anyVacancyProbe ? 'vacancy' : ((liveHits.find(function (m) { return m.cooldownReason; }) || {}).cooldownReason || '');
        if (anyReady) statusLabel = '命中 ' + liveHits.length + ' 项 · 轮询尝试中';
        else statusLabel = '命中 ' + liveHits.length + ' 项 · ' + (anyVacancyProbe ? '每轮盯盘空位中' : '冷却等待重试');
      }
    } else if (hasScanned && missingTabs.length) {
      status = 'missing_tab';
      statusLabel = '未命中（类别 ' + missingTabs.join(',') + ' 暂未开放）';
    }

    return {
      prio: idx + 1,
      type: rule.type,
      value: rule.value,
      rawFilter: rule.rawFilter || '',
      matchedCount: liveHits.length,
      selectedCount: selHits.length,
      cooldownUntil: status === 'cooling' ? minCooldownUntil : 0,
      cooldownReason: cooldownReason,
      status: status,
      statusLabel: statusLabel
    };
  });
}

function buildRuntimeSnapshot(input) {
  var d = input || {};
  var now = d.now || Date.now();
  var lockedCourses = configIo.normalizeLockedCourses(d.lockedCourses);
  var choosed = normalizeChoosedList(d.rawChoosed, d.grabbedMap, lockedCourses);
  var choosedIdx = liveQuery.buildChoosedIndex(choosed);

  var tabs = (Array.isArray(d.kklxdms) ? d.kklxdms : []).map(function (kl) {
    var hasTpl = !d.tabTemplates || !Object.keys(d.tabTemplates).length || !!(d.tabTemplates[kl] && d.tabTemplates[kl].query);
    return {
      kl: String(kl),
      hasTemplate: hasTpl,
      count: (d.tabCounts && d.tabCounts[kl] != null) ? d.tabCounts[kl] : null
    };
  });
  var missingTabs = tabs.filter(function (t) { return !t.hasTemplate; }).map(function (t) { return t.kl; });

  var matchedCourses = (Array.isArray(d.lastHits) ? d.lastHits : []).map(function (hit) {
    return buildMatchedCourseItem(hit, {
      detailCache: d.detailCache || {},
      detailByKch: d.detailByKch || {},
      choosedIdx: choosedIdx,
      choosedList: choosed,
      targets: d.targets || [],
      njdm: d.njdm || [],
      serverQuotaFull: !!d.serverQuotaFull,
      autoReplaceQuota: !!d.autoReplaceQuota,
      grabbedMap: d.grabbedMap || {},
      lockedCourses: lockedCourses,
      cooldownMap: d.cooldownMap || {},
      cooldownReasonMap: d.cooldownReasonMap || {},
      outcomeMap: d.outcomeMap || {},
      claimMap: d.claimMap || {},
      dryRun: !!d.dryRun,
      now: now
    });
  });

  var pollingRules = buildPollingRules(
    d.targets || [],
    d.njdm || [],
    choosed,
    matchedCourses,
    missingTabs,
    (Number(d.scanCount) || 0) > 0,
    now
  );

  return {
    phase: d.phase || 'idle',
    phaseText: d.phaseText || '',
    dryRun: !!d.dryRun,
    intervalSec: Number(d.intervalSec) || 2.5,
    maxSelect: Number(d.maxSelect) || 0,
    autoDropConflict: !!d.autoDropConflict,
    autoReplaceQuota: !!d.autoReplaceQuota,
    serverQuotaFull: !!d.serverQuotaFull,
    scanCount: Number(d.scanCount) || 0,
    lastScanAt: d.lastScanAt || 0,
    choosedSynced: !!d.choosedSynced,
    updatedAt: now,
    tabs: tabs,
    missingTabs: missingTabs,
    lockedCourses: lockedCourses,
    choosed: choosed,
    grabbedCount: d.grabbedMap ? Object.keys(d.grabbedMap).length : 0,
    pollingRules: pollingRules,
    matchedCourses: matchedCourses
  };
}

function findMatchingRuleForSnapshot(list, m, njdm) {
  var pseudoDetail = {
    sksj: m.timeText || '',
    jsxx: m.teacher || '',
    jxdd: m.location || ''
  };
  for (var i = 0; i < list.length; i++) {
    var rule = list[i];
    if (!matchLib.matchTargetRule([rule], m, njdm)) continue;
    if ((rule.time || rule.rawFilter) && m.hasDetail && !matchLib.matchDetailFilter(rule, pseudoDetail)) continue;
    return { index: i, rule: rule };
  }
  return null;
}

/**
 * 配置热修改 / 快捷调整顺位 / 锁课后，立即将新配置重新映射回当前展示的运行态快照，
 * 避免抢课进程停止或未完成下一轮扫描前，监控页继续显示旧顺位、旧锁定态或旧策略。
 */
function reapplyConfigToSnapshot(snapshot, cfg, opts) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  var o = opts || {};
  var now = o.now || Date.now();
  var c = cfg || {};
  var built = matchLib.buildTargets(c.targets || {});
  var lockedCourses = configIo.normalizeLockedCourses(c.lockedCourses);
  var dryRun = c.dryRun != null ? !!c.dryRun : !!snapshot.dryRun;
  var autoDropConflict = c.autoDropConflict != null ? !!c.autoDropConflict : !!snapshot.autoDropConflict;
  var autoReplaceQuota = c.autoReplaceQuota != null ? !!c.autoReplaceQuota : !!snapshot.autoReplaceQuota;
  var serverQuotaFull = o.resetCooldowns ? false : !!snapshot.serverQuotaFull;

  var choosed = (Array.isArray(snapshot.choosed) ? snapshot.choosed : []).map(function (item) {
    return Object.assign({}, item, { locked: configIo.isCourseLocked(lockedCourses, item) });
  });

  var matchedCourses = [];
  (Array.isArray(snapshot.matchedCourses) ? snapshot.matchedCourses : []).forEach(function (item) {
    var mHit = findMatchingRuleForSnapshot(built.list, item, built.njdm);
    if (!mHit) return;
    var lockedNow = configIo.isCourseLocked(lockedCourses, item);
    var nextItem = Object.assign({}, item, {
      prio: mHit.index,
      ruleType: mHit.rule.type,
      ruleValue: mHit.rule.value,
      rawFilter: mHit.rule.rawFilter || '',
      locked: lockedNow
    });
    if (o.resetCooldowns) {
      nextItem.cooldownUntil = 0;
      nextItem.cooldownReason = '';
      if (nextItem.actionState === 'cooling' || nextItem.actionState === 'quota_stopped' || nextItem.actionState === 'no_class') {
        nextItem.actionState = dryRun ? 'dry_run' : 'ready';
        nextItem.actionLabel = dryRun ? '干跑监控中' : '下轮尝试';
      }
    }
    if (lockedNow && nextItem.actionState !== 'selected') {
      nextItem.actionState = 'locked';
      nextItem.actionLabel = '已人工锁定(禁选)';
    } else if (!lockedNow && nextItem.actionState === 'locked') {
      nextItem.actionState = dryRun ? 'dry_run' : 'ready';
      nextItem.actionLabel = dryRun ? '干跑监控中' : '下轮尝试';
    }
    matchedCourses.push(nextItem);
  });

  matchedCourses.sort(function (a, b) {
    if (a.prio !== b.prio) return a.prio - b.prio;
    return String(a.kch || '').localeCompare(String(b.kch || ''));
  });

  var pollingRules = buildPollingRules(
    built.list,
    built.njdm,
    choosed,
    matchedCourses,
    snapshot.missingTabs || [],
    (Number(snapshot.scanCount) || 0) > 0,
    now
  );

  return Object.assign({}, snapshot, {
    dryRun: dryRun,
    autoDropConflict: autoDropConflict,
    autoReplaceQuota: autoReplaceQuota,
    serverQuotaFull: serverQuotaFull,
    intervalSec: c.intervalSec != null ? (Number(c.intervalSec) || 2.5) : snapshot.intervalSec,
    maxSelect: c.maxSelect != null ? (Math.max(0, Math.floor(Number(c.maxSelect) || 0))) : snapshot.maxSelect,
    updatedAt: now,
    lockedCourses: lockedCourses,
    choosed: choosed,
    pollingRules: pollingRules,
    matchedCourses: matchedCourses
  });
}

module.exports = {
  buildRuntimeSnapshot: buildRuntimeSnapshot,
  reapplyConfigToSnapshot: reapplyConfigToSnapshot
};
