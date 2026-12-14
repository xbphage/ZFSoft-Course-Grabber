// lib/conflict.js — 冲突源定位 + 可退判定 + 退选重选（从 选课助手.user.js 移植）
//
// 安全铁律：只退"可退的选修课"（kklxdm=10 且 rwlx=2），其余一律只告警不动手。
// 依赖通过 deps 注入：{ api, templates, state, log, notify, markCooldown, handleSubmitResult, sleep }

var schedule = require('./schedule');
var params = require('./params');
var matchLib = require('./match');
var configIo = require('./config_io');
var vacancyProbe = require('./vacancy_probe');

function isDroppable(c) {
  var kl = String(c.kklxdm || '');
  var rw = String(c.rwlx || '');
  return kl === '10' && rw === '2';
}

async function fetchChoosed(deps) {
  if (!deps.templates.ctx) return [];
  var p = params.fetchChoosedParams(deps.templates);
  var res = await deps.api.post('/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', p);
  if (Array.isArray(res) && deps.onChoosedFetched) deps.onChoosedFetched(res);
  return res;
}

async function dropCourse(deps, c) {
  if (deps.state && configIo.isCourseLocked(deps.state.lockedCourses, c)) {
    deps.log('[锁定保护] 拒绝退选人工锁定课程: [' + c.kch + '] ' + c.kcmc, 'warn');
    return false;
  }
  var doJxb = c.do_jxb_id;
  if (!doJxb) {
    deps.log('[退选] 已选课缺少 do_jxb_id，无法退选: [' + c.kch + '] ' + c.kcmc, 'err');
    return false;
  }
  var p = params.dropCourseParams(deps.templates, c);
  deps.log('[退选] 提交退选: [' + c.kch + '] ' + c.kcmc + ' @ ' + (c.sksj || ''), 'warn');
  var res = await deps.api.post('/xsxk/zzxkyzb_tuikBcZzxkYzb.html', p);
  var ok = String(res) === '1' || res === 1;
  deps.log('[退选] ' + (ok ? '成功' : '失败(' + String(res) + ')'), ok ? 'ok' : 'err');
  if (ok && deps.onDropped) deps.onDropped(c);
  return ok;
}

async function resolveConflict(deps, course, detail, msg) {
  var state = deps.state;
  var kchKey = String(course.kch || course.kch_id);
  var desc = '[' + (course.kch || course.kch_id) + '] ' + course.kcmc;
  if (!state.autoDropConflict) {
    deps.log('[冲突] ' + desc + ' 时间冲突（已关闭自动退选，跳过该教学班以防误退已选课程）', 'warn');
    state.claim[kchKey] = false;
    deps.markCooldown(course, 60000, detail, 'conflict');
    return;
  }
  deps.log('[冲突] ' + desc + ' 时间冲突，尝试定位冲突源', 'warn');

  var tgtSched = schedule.parseSchedule(detail.sksj || course.sksj || '');
  if (!tgtSched) {
    deps.log('[冲突] 无法解析目标课时间，安全放弃', 'warn');
    state.claim[kchKey] = false;
    deps.markCooldown(course, 60000, detail, 'conflict');
    return;
  }

  var choosed = await fetchChoosed(deps);
  if (!Array.isArray(choosed)) choosed = [];
  var conflicts = choosed.filter(function (c) {
    if (String(c.kch_id || c.kch) === String(course.kch_id || course.kch)) return false;
    var s = schedule.parseSchedule(c.sksj || '');
    return s && schedule.schedulesOverlap(tgtSched, s);
  });

  if (!conflicts.length) {
    deps.log('[冲突] 未定位到重叠课程，安全放弃（可能服务端规则不同）', 'warn');
    deps.notify('选课冲突', desc + ' 无法自动解决');
    state.claim[kchKey] = false;
    deps.markCooldown(course, 60000, detail, 'conflict');
    return;
  }

  deps.log('[冲突] 定位到重叠课程: ' + conflicts.map(function (c) { return '[' + c.kch + ']' + c.kcmc; }).join(' / '), 'warn');
  var droppable = conflicts.filter(function (c) {
    if (!isDroppable(c)) return false;
    if (configIo.isCourseLocked(state.lockedCourses, c)) return false;
    var ck = String(c.kch || c.kch_id || '');
    if (state.selected && state.selected[ck]) return false;
    if (state.targets && matchLib.matchTarget(state.targets, c, state.njdm)) return false;
    return true;
  });
  if (!droppable.length) {
    deps.log('[冲突] 重叠课程均为必修/不可退/目标课程，安全放弃，请手动处理', 'warn');
    deps.notify('选课冲突', desc + ' 与必修课冲突，无法自动退选');
    state.claim[kchKey] = false;
    deps.markCooldown(course, 120000, detail, 'conflict');
    return;
  }

  var victim = droppable[0];
  deps.log('[冲突] 自动退选冲突源: [' + victim.kch + '] ' + victim.kcmc + '，随后重选 ' + desc, 'warn');
  deps.notify('自动退选冲突课', '[' + victim.kch + '] ' + victim.kcmc);
  var ok = await dropCourse(deps, victim);
  if (!ok) {
    state.claim[kchKey] = false;
    deps.markCooldown(course, 60000, detail, 'conflict');
    return;
  }
  await deps.sleep(500);
  deps.log('[冲突] 重试提交: ' + desc, 'info');
  var res2 = await deps.api.submit(course, detail);
  await deps.handleSubmitResult(course, detail, res2);
}

function planQuotaSwap(choosed, state, targetPrio, targetCourse, targetDetail) {
  var list = Array.isArray(choosed) ? choosed : [];
  var myPrio = (typeof targetPrio === 'number' && targetPrio >= 0) ? targetPrio : Infinity;
  function isEligible(c) {
    if (!c || !isDroppable(c) || !c.do_jxb_id) return false;
    if (state && configIo.isCourseLocked(state.lockedCourses, c)) return false;
    if (targetCourse && String(c.kch_id || c.kch) === String(targetCourse.kch_id || targetCourse.kch)) return false;
    var vp = (state && state.targets) ? matchLib.matchPriority(state.targets, c, state.njdm) : -1;
    if (myPrio === Infinity) return vp === -1;
    if (vp > -1 && vp <= myPrio) return false;
    return true;
  }

  var sksjStr = (targetDetail && targetDetail.sksj) || (targetCourse && (targetCourse.sksj || targetCourse.timeText)) || '';
  var tgtSched = schedule.parseSchedule(sksjStr);
  if (tgtSched && tgtSched.length) {
    var overlaps = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c || (targetCourse && String(c.kch_id || c.kch) === String(targetCourse.kch_id || targetCourse.kch))) continue;
      var cSched = schedule.parseSchedule(c.sksj || c.timeText || '');
      if (cSched && cSched.length && schedule.schedulesOverlap(tgtSched, cSched)) {
        if (!isEligible(c)) {
          return {
            victim: null,
            conflictBlocked: true,
            abortReason: '目标课程与受保护/更高优/不可退课程 [' + (c.kch || '') + '] ' + (c.kcmc || '') + ' 上课时间冲突，安全跳过换选'
          };
        }
        overlaps.push(c);
      }
    }
    if (overlaps.length >= 2) {
      return {
        victim: null,
        conflictBlocked: true,
        abortReason: '目标课程同时与多门已选课程时间冲突（' + overlaps.map(function (x) { return x.kcmc || x.kch; }).join('、') + '），单退一门无法解决，安全跳过'
      };
    }
    if (overlaps.length === 1) {
      return { victim: overlaps[0], conflictBlocked: false, conflictTargeted: true, abortReason: '' };
    }
  }

  var candidates = list.filter(isEligible).map(function (c) {
    var vp = (state && state.targets) ? matchLib.matchPriority(state.targets, c, state.njdm) : -1;
    return { course: c, prio: vp === -1 ? Infinity : vp };
  }).sort(function (a, b) {
    return b.prio - a.prio;
  });
  if (!candidates.length) {
    return { victim: null, conflictBlocked: false, abortReason: '已选课程均为更高优先级/人工锁定或不可退课程' };
  }
  return { victim: candidates[0].course, conflictBlocked: false, conflictTargeted: false, abortReason: '' };
}

function findLowestVictim(choosed, state, targetPrio, targetCourse, targetDetail) {
  return planQuotaSwap(choosed, state, targetPrio, targetCourse, targetDetail).victim;
}

async function rollbackDroppedCourse(deps, victim, newCourseDesc) {
  var state = deps.state || {};
  var vk = String(victim.kch || victim.kch_id || '');
  var vDesc = '[' + vk + '] ' + (victim.kcmc || vk);
  var victimKl = String(victim.kklxdm || '10');
  var submitFn = deps.submitCourse || deps.api.submit;
  var candidateDetails = [];

  try {
    var victimTpl = deps.allTemplates ? params.forKklx(deps.allTemplates, victimKl) : deps.templates;
    var jxbRes = await deps.api.post('/xsxk/zzxkyzbjk_cxJxbWithKchZzxkYzb.html', params.fetchJxbParams(victimTpl, victim, victimKl));
    if (Array.isArray(jxbRes) && jxbRes.length) {
      var targetJxbId = victim.jxb_id ? String(victim.jxb_id).toUpperCase() : '';
      var matchedDet = (targetJxbId && jxbRes.find(function (d) { return d && d.do_jxb_id && String(d.jxb_id || '').toUpperCase() === targetJxbId; }))
        || jxbRes.find(function (d) { return d && d.do_jxb_id; });
      if (matchedDet) candidateDetails.push(matchedDet);
    }
  } catch (eDet) {}

  if (victim.do_jxb_id) {
    var dup = candidateDetails.some(function (d) { return String(d.do_jxb_id) === String(victim.do_jxb_id); });
    if (!dup) {
      candidateDetails.push({
        jxb_id: victim.jxb_id || '',
        do_jxb_id: victim.do_jxb_id,
        xf: victim.xf,
        kklxdm: victimKl,
        rwlx: victim.rwlx
      });
    }
  }

  var lastMsg = '';
  for (var i = 0; i < candidateDetails.length; i++) {
    try {
      var rbRes = await submitFn(victim, candidateDetails[i]);
      if (rbRes && String(rbRes.flag) === '1') {
        if (state.selected && vk) state.selected[vk] = victim.kcmc || vk;
        if (state.claim && vk) state.claim[vk] = true;
        if (deps.onRollback) deps.onRollback(victim);
        deps.log('[回滚成功] ' + newCourseDesc + ' 换选失败，已将退掉的原课程 ' + vDesc + ' 重新报回课表！', 'ok');
        deps.notify('换选失败已保底回滚', '未抢到 ' + newCourseDesc + '，已重新报回 ' + vDesc);
        return true;
      }
      lastMsg = (rbRes && rbRes.msg) ? String(rbRes.msg) : ('flag=' + (rbRes && rbRes.flag));
    } catch (eRb) {
      lastMsg = (eRb && eRb.message) || '回滚提交异常';
    }
  }

  state.serverQuotaFull = false;
  deps.log('[回滚失败] 退掉的原课程 ' + vDesc + ' 报回失败（' + (lastMsg || '未知原因') + '），请尽快在控制台手动重选！', 'err');
  deps.notify('高优换选回滚失败', vDesc + ' 报回失败，请人工确认');
  return false;
}

async function resolveQuotaLimit(deps, course, detail, msg, targetPrio) {
  var state = deps.state;
  state.serverQuotaFull = true;
  var kchKey = String(course.kch || course.kch_id);
  var desc = '[' + kchKey + '] ' + course.kcmc;
  if (!state.autoReplaceQuota) {
    deps.markCooldown(course, 60000, detail, 'quota_limit');
    state.claim[kchKey] = false;
    return false;
  }

  var enrolled = Number(detail && (detail.yxzrs != null ? detail.yxzrs : detail.yxrs));
  var capacity = Number(detail && (detail.jxbrl != null ? detail.jxbrl : detail.kzrl));
  if (!(isFinite(capacity) && capacity > 0 && isFinite(enrolled) && enrolled < capacity)) {
    deps.log('[换选] ' + desc + ' 已达门次上限且目标当前无明确空余名额 (' + enrolled + '/' + capacity + ')，停止轮报并仅盯盘空位', 'warn');
    deps.markCooldown(course, 30000, detail, 'vacancy');
    state.claim[kchKey] = false;
    return false;
  }

  var choosed = await fetchChoosed(deps);
  if (!Array.isArray(choosed)) choosed = [];
  var plan = planQuotaSwap(choosed, state, targetPrio, course, detail);
  var victim = plan.victim;

  if (!victim) {
    deps.log('[换选] ' + (plan.abortReason || '无可退换选低优课') + '，停止换选并跳过 ' + desc, 'warn');
    deps.markCooldown(course, 60000, detail, plan.conflictBlocked ? 'conflict' : 'quota_limit');
    state.claim[kchKey] = false;
    return false;
  }

  deps.log('[换选] ' + desc + ' 确认有空余 (' + enrolled + '/' + capacity + ')' + (plan.conflictTargeted ? '，优先退掉时间冲突低优课' : '，退低优课') + ' [' + victim.kch + '] ' + victim.kcmc + ' 后立即报名', 'warn');
  deps.notify('自动换选高优课', '退 [' + victim.kch + '] ' + victim.kcmc + ' 换 ' + desc);
  var ok = await dropCourse(deps, victim);
  if (!ok) {
    deps.markCooldown(course, 60000, detail, 'quota_limit');
    state.claim[kchKey] = false;
    return false;
  }
  if (state.selected) delete state.selected[String(victim.kch || victim.kch_id || '')];
  if (state.claim) state.claim[String(victim.kch || victim.kch_id || '')] = false;
  var delayMs = deps.swapDelayMs != null ? Number(deps.swapDelayMs) : 150;
  if (delayMs > 0) await deps.sleep(delayMs);

  var res2 = null;
  var submitErr = null;
  try {
    res2 = await deps.api.submit(course, detail);
  } catch (eSub) {
    submitErr = eSub;
  }

  if (res2 && String(res2.flag) === '1') {
    await deps.handleSubmitResult(course, detail, res2, true);
    return true;
  }

  var failMsg = submitErr ? (submitErr.message || '提交异常') : String((res2 && res2.msg) || ('flag=' + (res2 && res2.flag)));
  deps.log('[换选] ' + desc + ' 提交未成功（' + failMsg + '），立即把退掉的 [' + victim.kch + '] ' + victim.kcmc + ' 报回来！', 'warn');
  await rollbackDroppedCourse(deps, victim, desc);
  var failReason = submitErr ? 'other' : vacancyProbe.classifyFailureReason(res2 && res2.flag, failMsg, detail);
  deps.markCooldown(course, 30000, detail, failReason);
  state.claim[kchKey] = false;
  if (deps.onSwapFailed) deps.onSwapFailed(course, detail, res2, failMsg);
  return false;
}

module.exports = {
  isDroppable: isDroppable,
  fetchChoosed: fetchChoosed,
  dropCourse: dropCourse,
  planQuotaSwap: planQuotaSwap,
  findLowestVictim: findLowestVictim,
  rollbackDroppedCourse: rollbackDroppedCourse,
  resolveConflict: resolveConflict,
  resolveQuotaLimit: resolveQuotaLimit
};
