// lib/live_query.js — 复用抢课会话在线查询全校开课与实时剩余名额（不重新登录、不顶号）
'use strict';
var params = require('./params');
var matchLib = require('./match');
var catalogImport = require('./catalog_import');
var conflictLib = require('./conflict');
var notifyMod = require('./notify');
var configIo = require('./config_io');
var vacancyProbe = require('./vacancy_probe');
var schedule = require('./schedule');

function toIntOrNull(v) {
  if (v == null || v === '') return null;
  var n = Number(v);
  return isFinite(n) ? Math.floor(n) : null;
}

function cleanText(v) {
  var s = String(v == null ? '' : v).trim();
  return (s === '--' || s === '无') ? '' : s;
}

function formatTeacher(jsxx) {
  var s = cleanText(jsxx);
  if (!s) return '';
  // 正方常见格式："20080017/张老师/副教授" 或 "11180400/网络课/无"
  var parts = s.split('/').map(function (p) { return p.trim(); }).filter(function (p) { return p && p !== '无'; });
  if (parts.length >= 2 && /^\d+$/.test(parts[0])) return parts[1];
  return parts.join(' / ');
}

function getActiveKklxdms(templates, cfg) {
  var configured = matchLib.splitList((cfg && cfg.kklxdm) || '10');
  var out = [];
  var seen = {};
  function add(kl) {
    kl = String(kl || '').trim();
    if (!kl || seen[kl]) return;
    if (templates && templates.byKklx && Object.keys(templates.byKklx).length) {
      if (!templates.byKklx[kl] || !templates.byKklx[kl].query) return;
    }
    seen[kl] = true;
    out.push(kl);
  }
  configured.forEach(add);
  if (templates && templates.byKklx) {
    Object.keys(templates.byKklx).forEach(add);
  }
  if (!out.length && templates && templates.query) {
    out.push(String(templates.query.kklxdm || '10'));
  }
  return out;
}

async function runPool(items, concurrency, fn) {
  var limit = Math.max(1, Number(concurrency) || 3);
  var idx = 0;
  async function worker() {
    while (idx < items.length) {
      var cur = idx++;
      await fn(items[cur], cur);
    }
  }
  var workers = [];
  for (var i = 0; i < Math.min(limit, items.length); i++) workers.push(worker());
  await Promise.all(workers);
}

async function queryPartDisplayAll(apiPost, templates, cfg, kl) {
  var tpl = params.forKklx(templates, kl);
  var all = [];
  var pageSize = 50;
  var prevFirst = '';
  for (var page = 0; page < 6; page++) {
    var p = params.buildQueryParams(tpl, kl);
    if (!cfg || !cfg.keepCollegeFilter) delete p.kkbm_id_list;
    p.kspage = String(page * pageSize + 1);
    p.jspage = String((page + 1) * pageSize);
    var res = await apiPost('/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html', p);
    var batch = (res && res.tmpList) || [];
    if (!batch.length) break;
    var firstKey = String(batch[0].jxb_id || batch[0].kch_id || batch[0].kch || '');
    if (page > 0 && firstKey && firstKey === prevFirst) break;
    prevFirst = firstKey;
    for (var i = 0; i < batch.length; i++) all.push(batch[i]);
    var firstRow = parseInt(batch[0].kcrow, 10);
    var lastRow = parseInt(batch[batch.length - 1].kcrow, 10);
    var span = (!isNaN(firstRow) && !isNaN(lastRow)) ? (lastRow - firstRow + 1) : batch.length;
    if (span < pageSize && batch.length < pageSize) break;
  }
  return all;
}

function normalizeChoosedItem(c) {
  var kch = String(c.kch || c.kch_id || '');
  var kchId = String(c.kch_id || c.kch || '');
  var jxbId = String(c.jxb_id || '');
  var jxbmc = String(c.jxbmc || '');
  var rawJsxx = cleanText(c.jsxx || c.jsxm || c.zgxm || c.jsmc || '');
  var teacher = formatTeacher(rawJsxx);
  return {
    kch: kch,
    kch_id: kchId,
    jxb_id: jxbId,
    do_jxb_id: String(c.do_jxb_id || ''),
    kcmc: String(c.kcmc || ''),
    jxbmc: jxbmc,
    teacher: teacher,
    rawJsxx: rawJsxx,
    timeText: cleanText(c.sksj),
    location: cleanText(c.jxdd || c.cdmc),
    credit: params.fmtXf(c.xf),
    kklxdm: String(c.kklxdm || ''),
    rwlx: String(c.rwlx || ''),
    category: cleanText(c.kcgsmc || c.kcgs || ''),
    droppable: !!(conflictLib.isDroppable(c) && c.do_jxb_id)
  };
}

function buildChoosedIndex(choosedList) {
  var byJxb = {};
  var byJxbmc = {};
  var byKch = {};
  var anyExactIdentity = false;
  (choosedList || []).forEach(function (c) {
    if (c.jxb_id) { byJxb[c.jxb_id] = c; anyExactIdentity = true; }
    if (c.jxbmc) {
      if (c.kch) byJxbmc[c.kch + '::' + c.jxbmc] = c;
      if (c.kch_id && c.kch_id !== c.kch) byJxbmc[c.kch_id + '::' + c.jxbmc] = c;
      anyExactIdentity = true;
    }
    if (c.kch) byKch[c.kch] = c;
    if (c.kch_id) byKch[c.kch_id] = c;
  });
  return { byJxb: byJxb, byJxbmc: byJxbmc, byKch: byKch, anyExactIdentity: anyExactIdentity };
}

function resolveSelectState(kch, kchId, jxbId, jxbmc, choosedIdx) {
  if (!choosedIdx) return 'none';
  if (jxbId && choosedIdx.byJxb[jxbId]) return 'exact';
  var matchedCourse = choosedIdx.byKch[kch] || choosedIdx.byKch[kchId];
  if (!matchedCourse) return 'none';
  if (jxbmc && ((kch && choosedIdx.byJxbmc[kch + '::' + jxbmc]) || (kchId && choosedIdx.byJxbmc[kchId + '::' + jxbmc]))) {
    return 'exact';
  }
  if (matchedCourse.jxb_id && jxbId) return 'other_class';
  if (matchedCourse.jxbmc && jxbmc) return 'other_class';
  return 'course';
}

function buildLiveRow(course, detail, kl, choosedIdx) {
  var d = detail || {};
  var kch = String(course.kch || course.kch_id || '');
  var kchId = String(course.kch_id || course.kch || '');
  var jxbId = String(d.jxb_id || course.jxb_id || '');
  var jxbmc = String(d.jxbmc || course.jxbmc || '');
  var sksj = cleanText(d.sksj != null ? d.sksj : course.sksj);
  var jxdd = cleanText(d.jxdd != null ? d.jxdd : course.jxdd);
  var rawJsxx = cleanText(d.jsxx != null ? d.jsxx : course.jsxx);
  var teacher = formatTeacher(rawJsxx) || cleanText(course.jsxm || '');
  var category = cleanText(d.kcgsmc || course.kcgsmc || course.kcgs || '');
  var college = cleanText(d.kkxymc || course.kkxymc || '');
  var campus = cleanText(d.xqumc || course.xqumc || '');
  var nature = cleanText(d.kcxzmc || course.kcxzmc || '');
  var credit = params.fmtXf(d.xf != null ? d.xf : course.xf);

  var enrolled = toIntOrNull(d.yxzrs != null ? d.yxzrs : (d.yxrs != null ? d.yxrs : (course.yxzrs != null ? course.yxzrs : course.yxrs)));
  var capacity = toIntOrNull(d.jxbrl != null ? d.jxbrl : (d.kzrl != null ? d.kzrl : (course.jxbrl != null ? course.jxbrl : course.kzrl)));
  var remaining = (enrolled != null && capacity != null) ? Math.max(0, capacity - enrolled) : null;

  var status = 'unknown';
  if (!detail) status = 'unavailable';
  else if (remaining != null) status = remaining > 0 ? 'open' : 'full';

  var parsedTime = catalogImport.parseScheduleSlots(sksj);
  var isOnline = !sksj || /在线课程|网络课|超星/.test(String(course.kcmc || '') + ' ' + rawJsxx);
  var isMicroMajor = /微专业/.test(category) || String(course.fxbj || '') === '1';
  var selectState = resolveSelectState(kch, kchId, jxbId, jxbmc, choosedIdx);

  return {
    kch: kch,
    kch_id: kchId,
    jxb_id: jxbId,
    kcmc: String(course.kcmc || ''),
    jxbmc: jxbmc,
    kklxdm: String(course.kklxdm || kl || '10'),
    fxbj: String(course.fxbj != null ? course.fxbj : '0'),
    cxbj: String(course.cxbj != null ? course.cxbj : '0'),
    credit: credit,
    college: college,
    category: category,
    nature: nature,
    campus: campus,
    teacher: teacher,
    rawJsxx: rawJsxx,
    timeText: sksj,
    location: jxdd,
    enrolled: enrolled,
    capacity: capacity,
    remaining: remaining,
    status: status,
    selectState: selectState,
    alreadySelected: selectState === 'exact' || selectState === 'course',
    days: parsedTime.days,
    slots: parsedTime.slots,
    timeSpecs: parsedTime.timeSpecs,
    isOnline: isOnline,
    isMicroMajor: isMicroMajor
  };
}

function statusRank(st) {
  if (st === 'open') return 0;
  if (st === 'unknown') return 1;
  if (st === 'full') return 2;
  return 3;
}

async function fetchChoosedOnly(opts) {
  var apiPost = opts.apiPost;
  var templates = opts.templates;
  if (!templates || !templates.ctx) {
    throw new Error('模板尚未采集，无法查询已选课程');
  }
  var choosedRes = await apiPost('/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', params.fetchChoosedParams(templates));
  var choosedList = Array.isArray(choosedRes) ? choosedRes.map(normalizeChoosedItem) : [];
  return { fetchedAt: new Date().toISOString(), choosed: choosedList };
}

async function dropChoosedCourse(opts) {
  var apiPost = opts.apiPost;
  var templates = opts.templates;
  var item = opts.item || {};
  if (!templates || !templates.ctx) {
    throw new Error('模板尚未采集，无法退课');
  }
  if (!conflictLib.isDroppable(item)) {
    throw new Error('安全限制：仅允许在控制台退选可退选修课（kklxdm=10 且 rwlx=2），必修/不可退课程不可退');
  }
  if (!item.do_jxb_id) {
    throw new Error('缺少加密选课 ID (do_jxb_id)，请先刷新已选课程后再试');
  }
  var p = params.dropCourseParams(templates, item);
  var res = await apiPost('/xsxk/zzxkyzb_tuikBcZzxkYzb.html', p);
  var ok = String(res) === '1' || res === 1;
  if (!ok) {
    throw new Error('退选失败，教务返回: ' + (typeof res === 'object' ? JSON.stringify(res) : String(res)));
  }
  return { ok: true };
}

function toCourseObjForApi(item, kl) {
  return {
    kch: String(item.kch || item.kch_id || ''),
    kch_id: String(item.kch_id || item.kch || ''),
    jxb_id: String(item.jxb_id || ''),
    kcmc: String(item.kcmc || ''),
    jxbmc: String(item.jxbmc || ''),
    xf: item.credit != null ? item.credit : item.xf,
    kklxdm: kl,
    fxbj: item.fxbj != null ? item.fxbj : '0',
    cxbj: item.cxbj != null ? item.cxbj : '0'
  };
}

async function fetchSingleItemDetail(apiPost, templates, item) {
  var kl = String(item.kklxdm || item.kl || (templates.query && templates.query.kklxdm) || '10');
  var tpl = params.forKklx(templates, kl);
  var courseObj = toCourseObjForApi(item, kl);
  var jxbRes = await apiPost('/xsxk/zzxkyzbjk_cxJxbWithKchZzxkYzb.html', params.fetchJxbParams(tpl, courseObj, kl));
  if (!Array.isArray(jxbRes) || !jxbRes.length) {
    return { kl: kl, tpl: tpl, courseObj: courseObj, detail: null };
  }
  var detail = courseObj.jxb_id
    ? jxbRes.find(function (d) { return String(d.jxb_id || '').toUpperCase() === courseObj.jxb_id.toUpperCase(); })
    : jxbRes[0];
  return { kl: kl, tpl: tpl, courseObj: courseObj, detail: detail || null };
}

async function manualSelectCourse(opts) {
  var apiPost = opts.apiPost;
  var templates = opts.templates;
  var item = opts.item || {};
  if (!templates || !templates.ctx || (!templates.query && !templates.byKklx)) {
    throw new Error('模板尚未采集，请先登录采集一次模板');
  }
  var fetched = await fetchSingleItemDetail(apiPost, templates, item);
  var detail = fetched.detail;
  if (!detail) {
    throw new Error(fetched.courseObj.jxb_id ? '指定的教学班当前已不可选（可能已满或限选）' : '该课当前无可手动选的教学班（可能已满员或限选）');
  }
  if (!detail.do_jxb_id) {
    throw new Error('教学班未返回有效加密选课 ID，暂时无法手动提交');
  }
  var subRes = await apiPost('/xsxk/zzxkyzbjk_xkBcZyZzxkYzb.html', params.buildSubmitParams(fetched.tpl, fetched.courseObj, detail, fetched.kl));
  var flag = subRes && subRes.flag != null ? String(subRes.flag) : '';
  var msg = subRes && subRes.msg ? String(subRes.msg) : '';
  if (flag !== '1') {
    throw new Error(notifyMod.formatSubmitFailure(flag, msg, detail));
  }
  var synced = await fetchChoosedOnly({ apiPost: apiPost, templates: templates });
  return {
    ok: true,
    detail: detail,
    choosed: synced.choosed || [],
    fetchedAt: synced.fetchedAt
  };
}

/**
 * 在抢课主程序未启动时，若「当前空余课程」发现匹配 targets 的未满课程，直接触发报名：
 * 提交前再次核实教学班 yxzrs < jxbrl 且未锁，保留时间冲突与未开启换选的门次冷却保护。
 */
async function autoSelectMatchedTargets(opts) {
  var apiPost = opts.apiPost;
  var templates = opts.templates;
  var cfg = opts.cfg || {};
  var matchedOpenTargets = Array.isArray(opts.matchedOpenTargets) ? opts.matchedOpenTargets : [];
  var logFn = typeof opts.log === 'function' ? opts.log : function () {};
  var notifyFn = typeof opts.notify === 'function' ? opts.notify : function () {};
  if (!matchedOpenTargets.length || cfg.dryRun) {
    return { selected: [], choosed: opts.choosed || [] };
  }
  if (!templates || !templates.ctx || (!templates.query && !templates.byKklx)) {
    return { selected: [], choosed: opts.choosed || [] };
  }

  var built = matchLib.buildTargets(cfg.targets || {});
  var locked = configIo.normalizeLockedCourses(cfg.lockedCourses);
  var maxSelect = cfg.maxSelect != null ? Math.max(0, Math.floor(Number(cfg.maxSelect) || 0)) : 0;
  var cdStore = opts.cooldownState || { cooldown: {}, cooldownReason: {} };
  if (!cdStore.cooldown) cdStore.cooldown = {};
  if (!cdStore.cooldownReason) cdStore.cooldownReason = {};

  var runtimeState = {
    targets: built.list,
    njdm: built.njdm,
    autoDropConflict: !!cfg.autoDropConflict,
    autoReplaceQuota: !!cfg.autoReplaceQuota,
    serverQuotaFull: !!cdStore.serverQuotaFull,
    lockedCourses: locked,
    cooldown: cdStore.cooldown,
    cooldownReason: cdStore.cooldownReason,
    selected: {},
    claim: {}
  };
  var choosedLatest = Array.isArray(opts.choosed) ? opts.choosed.slice() : [];
  choosedLatest.forEach(function (c) {
    var ck = String(c.kch || c.kch_id || '');
    if (ck) runtimeState.claim[ck] = true;
    if (ck && matchLib.matchTargetRule(built.list, c, built.njdm)) {
      runtimeState.selected[ck] = c.kcmc || ck;
    }
  });

  var selectedList = [];
  var touchedChoosed = false;

  for (var i = 0; i < matchedOpenTargets.length; i++) {
    if (maxSelect > 0 && Object.keys(runtimeState.selected).length >= maxSelect) break;
    var it = matchedOpenTargets[i];
    if (!it || configIo.isCourseLocked(locked, it)) continue;
    var kch = String(it.kch || it.kch_id || '');
    if (!kch || runtimeState.claim[kch]) continue;
    var myPrio = typeof it.matchedPrio === 'number' ? it.matchedPrio : Infinity;
    if (runtimeState.serverQuotaFull) {
      if (!runtimeState.autoReplaceQuota) break;
      if (!conflictLib.findLowestVictim(choosedLatest, runtimeState, myPrio, it)) continue;
    }
    var cdInfo = vacancyProbe.inspectCourseCooldown(runtimeState, it, Date.now());
    if (cdInfo.active && !cdInfo.canProbe) continue;

    var fetched = await fetchSingleItemDetail(apiPost, templates, it);
    var detail = fetched.detail;
    if (!vacancyProbe.canWakeSubmitDetail(detail)) {
      vacancyProbe.setCooldownEntry(runtimeState, kch, 30000, 'vacancy');
      continue;
    }
    if (runtimeState.serverQuotaFull) {
      var prePlan = conflictLib.planQuotaSwap(choosedLatest, runtimeState, myPrio, it, detail);
      if (!prePlan.victim) {
        if (prePlan.conflictBlocked) vacancyProbe.setCooldownEntry(runtimeState, kch, 60000, 'conflict');
        continue;
      }
    }

    var seat = vacancyProbe.getDetailSeatInfo(detail);
    var submitOne = async function (courseArg, detailArg) {
      var klSubmit = String((courseArg && courseArg.kklxdm) || fetched.kl || '10');
      var tplSubmit = params.forKklx(templates, klSubmit);
      var cObjSubmit = (courseArg && courseArg.kch) ? courseArg : fetched.courseObj;
      return await apiPost('/xsxk/zzxkyzbjk_xkBcZyZzxkYzb.html', params.buildSubmitParams(tplSubmit, cObjSubmit, detailArg, klSubmit));
    };

    var handleOne = async function (courseArg, detailArg, subRes, noQuotaRetry) {
      var flag = subRes && subRes.flag != null ? String(subRes.flag) : '';
      var msg = subRes && subRes.msg ? String(subRes.msg) : '';
      if (flag === '1') {
        vacancyProbe.clearCooldownKeys(runtimeState, [kch, it.jxb_id, detailArg && detailArg.jxb_id]);
        runtimeState.claim[kch] = true;
        runtimeState.selected[kch] = it.kcmc || kch;
        selectedList.push({ kch: kch, kcmc: it.kcmc || '', jxb_id: String((detailArg && detailArg.jxb_id) || it.jxb_id || '') });
        touchedChoosed = true;
        logFn('[空余直选] 选课成功: [' + kch + '] ' + (it.kcmc || ''), 'ok');
        notifyFn('空余直选成功', (it.kcmc || kch) + ' 已选上');
        return true;
      }
      var reasonText = notifyMod.formatSubmitFailure(flag, msg, detailArg);
      logFn('[空余直选] 失败 [' + kch + '] ' + (it.kcmc || '') + ' — ' + reasonText, 'err');
      var conflictDeps = makeConflictDeps(fetched, it, kch, myPrio, submitOne, handleOne);
      if (/冲突/.test(msg)) {
        await conflictLib.resolveConflict(conflictDeps, fetched.courseObj, detailArg, msg);
      } else if (!noQuotaRetry && /最高选课门次|选课门数超限|学分上限/.test(msg)) {
        runtimeState.serverQuotaFull = true;
        await conflictLib.resolveQuotaLimit(conflictDeps, fetched.courseObj, detailArg, msg, myPrio);
      } else {
        var r = vacancyProbe.classifyFailureReason(flag, msg, detailArg);
        vacancyProbe.setCooldownEntry(runtimeState, String((detailArg && detailArg.jxb_id) || kch), 30000, r);
      }
      return !!runtimeState.claim[kch];
    };

    function makeConflictDeps(fObj, itemObj, codeKey, prioIdx, subFn, hdlFn) {
      return {
        api: { post: apiPost, submit: subFn },
        submitCourse: subFn,
        templates: fObj.tpl,
        allTemplates: templates,
        state: runtimeState,
        log: logFn,
        notify: notifyFn,
        markCooldown: function (cObj, ms, dObj, reason) {
          vacancyProbe.setCooldownEntry(runtimeState, String((dObj && dObj.jxb_id) || (cObj && cObj.jxb_id) || codeKey), ms, reason || 'other');
        },
        onChoosedFetched: function (list) {
          if (Array.isArray(list)) { choosedLatest = list.map(normalizeChoosedItem); touchedChoosed = true; }
        },
        onDropped: function () { touchedChoosed = true; },
        onRollback: function () { touchedChoosed = true; },
        handleSubmitResult: function (cObj, dObj, rObj, noRetryFlag) {
          return hdlFn(cObj, dObj, rObj, noRetryFlag);
        },
        sleep: params.sleep
      };
    }

    if (runtimeState.serverQuotaFull) {
      logFn('[空余直选] 已达门次上限，发现高优空位 [' + kch + '] ' + (it.kcmc || '') + ' (' + seat.enrolled + '/' + seat.capacity + '人)，先退低优再报新…', 'warn');
      var directDeps = makeConflictDeps(fetched, it, kch, myPrio, submitOne, handleOne);
      await conflictLib.resolveQuotaLimit(directDeps, fetched.courseObj, detail, '高优空位直换', myPrio);
    } else {
      logFn('[空余直选] 发现目标空余课程 [' + kch + '] ' + (it.kcmc || '') + ' (' + seat.enrolled + '/' + seat.capacity + '人)，立即提交选课…', 'info');
      var firstRes = await submitOne(fetched.courseObj, detail);
      await handleOne(fetched.courseObj, detail, firstRes, false);
    }
  }

  cdStore.serverQuotaFull = !!runtimeState.serverQuotaFull;

  if (touchedChoosed) {
    try {
      var synced = await fetchChoosedOnly({ apiPost: apiPost, templates: templates });
      choosedLatest = synced.choosed || choosedLatest;
    } catch (eSync) {}
  }
  return { selected: selectedList, choosed: choosedLatest };
}

function annotateConflictsWithChoosed(items, choosedList) {
  var parsedChoosed = (Array.isArray(choosedList) ? choosedList : []).map(function (c) {
    var sched = schedule.parseSchedule((c && (c.timeText || c.sksj)) || '');
    return sched && sched.length ? { kch: String(c.kch || c.kch_id || ''), name: String(c.kcmc || c.kch || ''), sched: sched } : null;
  }).filter(Boolean);

  (Array.isArray(items) ? items : []).forEach(function (it) {
    if (!it) return;
    it.conflictWithChoosed = false;
    it.conflictCourses = [];
    if (!parsedChoosed.length || !it.timeText) return;
    if (it.selectState === 'exact' || it.selectState === 'course') return;
    var itemSched = schedule.parseSchedule(it.timeText);
    if (!itemSched || !itemSched.length) return;
    var seen = {};
    parsedChoosed.forEach(function (ch) {
      if (ch.kch && it.kch && ch.kch === String(it.kch)) return;
      if (schedule.schedulesOverlap(itemSched, ch.sched)) {
        if (!seen[ch.name]) {
          seen[ch.name] = true;
          it.conflictCourses.push(ch.name);
        }
      }
    });
    it.conflictWithChoosed = it.conflictCourses.length > 0;
  });
  return items;
}

async function fetchLiveCatalog(opts) {
  var apiPost = opts.apiPost;
  var templates = opts.templates;
  var cfg = opts.cfg || {};
  var includeDetails = opts.includeDetails !== false;
  var concurrency = opts.concurrency || 3;

  if (!templates || !templates.ctx || (!templates.query && !templates.byKklx)) {
    throw new Error('模板尚未采集，无法查询实时课程');
  }

  var tabs = getActiveKklxdms(templates, cfg);
  if (!tabs.length) {
    throw new Error('未找到可用的选课类别模板');
  }

  // 1. 拉取已选课程（失败不阻断，但会话异常继续上抛）
  var choosedList = [];
  try {
    choosedList = (await fetchChoosedOnly({ apiPost: apiPost, templates: templates })).choosed;
  } catch (e) {
    if (e && e.name === 'SessionError') throw e;
  }
  var choosedIdx = buildChoosedIndex(choosedList);

  // 2. 拉取各页签课程列表
  var rawCourseEntries = [];
  for (var t = 0; t < tabs.length; t++) {
    var kl = tabs[t];
    var list = await queryPartDisplayAll(apiPost, templates, cfg, kl);
    for (var i = 0; i < list.length; i++) {
      rawCourseEntries.push({ kl: kl, course: list[i] });
    }
  }

  // 3. 按 (kl + kch_id) 去重后并发查 JxbWithKch 实时余量
  var uniqueGroups = [];
  var seenKey = {};
  rawCourseEntries.forEach(function (ent) {
    var c = ent.course;
    var key = ent.kl + ':' + String(c.kch_id || c.kch || '');
    if (seenKey[key]) return;
    seenKey[key] = true;
    uniqueGroups.push(ent);
  });

  var detailMap = {};
  var detailNote = {};
  if (includeDetails && uniqueGroups.length) {
    await runPool(uniqueGroups, concurrency, async function (ent) {
      var kl = ent.kl;
      var c = ent.course;
      var key = kl + ':' + String(c.kch_id || c.kch || '');
      var tpl = params.forKklx(templates, kl);
      var p = params.fetchJxbParams(tpl, c, kl);
      try {
        var res = await apiPost('/xsxk/zzxkyzbjk_cxJxbWithKchZzxkYzb.html', p);
        if (Array.isArray(res) && res.length) {
          detailMap[key] = res;
        } else {
          detailMap[key] = [];
          detailNote[key] = '无可用教学班(限选或未放开)';
        }
      } catch (e) {
        if (e && e.name === 'SessionError') throw e;
        detailMap[key] = [];
        detailNote[key] = e.message || '详情查询失败';
      }
    });
  }

  var items = [];
  var rawDetails = [];
  var emittedJxb = {};
  uniqueGroups.forEach(function (ent) {
    var kl = ent.kl;
    var c = ent.course;
    var key = kl + ':' + String(c.kch_id || c.kch || '');
    if (!includeDetails) {
      var rowNoDet = buildLiveRow(c, c, kl, choosedIdx);
      rowNoDet.status = rowNoDet.remaining != null ? (rowNoDet.remaining > 0 ? 'open' : 'full') : 'unknown';
      items.push(rowNoDet);
      return;
    }
    var details = detailMap[key];
    if (Array.isArray(details) && details.length) {
      details.forEach(function (d) {
        var jKey = key + ':' + String(d.jxb_id || '');
        if (emittedJxb[jKey]) return;
        emittedJxb[jKey] = true;
        rawDetails.push({
          kch: String(c.kch || c.kch_id || ''),
          detail: d
        });
        items.push(buildLiveRow(c, d, kl, choosedIdx));
      });
    } else {
      var rowUnavail = buildLiveRow(c, null, kl, choosedIdx);
      if (detailNote[key]) rowUnavail.detailNote = detailNote[key];
      items.push(rowUnavail);
    }
  });

  annotateConflictsWithChoosed(items, choosedList);

  items.sort(function (a, b) {
    var ra = statusRank(a.status);
    var rb = statusRank(b.status);
    if (ra !== rb) return ra - rb;
    if (a.status === 'open' && b.status === 'open' && b.remaining !== a.remaining) {
      return b.remaining - a.remaining;
    }
    return String(a.kch).localeCompare(String(b.kch));
  });

  var openCount = 0, fullCount = 0, unavailableCount = 0;
  items.forEach(function (it) {
    if (it.status === 'open') openCount++;
    else if (it.status === 'full') fullCount++;
    else if (it.status === 'unavailable') unavailableCount++;
  });

  return {
    fetchedAt: new Date().toISOString(),
    tabs: tabs,
    rawCount: rawCourseEntries.length,
    uniqueCourses: uniqueGroups.length,
    count: items.length,
    openCount: openCount,
    fullCount: fullCount,
    unavailableCount: unavailableCount,
    choosed: choosedList,
    items: items,
    rawDetails: rawDetails
  };
}

module.exports = {
  cleanText: cleanText,
  toIntOrNull: toIntOrNull,
  fetchLiveCatalog: fetchLiveCatalog,
  fetchChoosedOnly: fetchChoosedOnly,
  dropChoosedCourse: dropChoosedCourse,
  manualSelectCourse: manualSelectCourse,
  autoSelectMatchedTargets: autoSelectMatchedTargets,
  annotateConflictsWithChoosed: annotateConflictsWithChoosed,
  normalizeChoosedItem: normalizeChoosedItem,
  buildChoosedIndex: buildChoosedIndex,
  resolveSelectState: resolveSelectState,
  buildLiveRow: buildLiveRow,
  formatTeacher: formatTeacher,
  getActiveKklxdms: getActiveKklxdms
};
