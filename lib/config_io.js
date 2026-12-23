// lib/config_io.js — config.json 读写、默认值兜底与校验（供 ui.js 与测试复用）
'use strict';
var fs = require('fs');
var path = require('path');
var matchLib = require('./match');

function defaultConfig() {
  return {
    base: 'https://jwxt.example.edu.cn/jwglxt',
    indexPath: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
    gnmkdm: 'N253512',
    targets: { kch: '', jxb: '', kw: '', njdm_id: '', priorityMode: 'kch_first' },
    intervalSec: 2.5,
    maxSelect: 0,
    autoDropConflict: false,
    autoReplaceQuota: false,
    lockedCourses: [],
    kklxdm: ['10', '04', '01', '05', '06', '07', '08'],
    dryRun: true,
    headless: false,
    loginTimeoutMin: 5,
    waitOpenIntervalSec: 5,
    waitOpenTimeoutMin: 120,
    requestTimeoutSec: 10,
    login: { username: '', password: '' },
    logFile: 'grab.log',
    stateFile: 'state.json',
    templatesFile: 'templates.json',
    notify: { webhook: '', beep: true }
  };
}

function readJsonSafe(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (e) { return null; }
}

function mergeConfig(baseObj, raw) {
  var src = raw && typeof raw === 'object' ? raw : {};
  var out = JSON.parse(JSON.stringify(baseObj));
  Object.keys(src).forEach(function (k) {
    if (k === 'targets' && src.targets && typeof src.targets === 'object') {
      Object.assign(out.targets, src.targets);
    } else if (k === 'login' && src.login && typeof src.login === 'object') {
      Object.assign(out.login, src.login);
    } else if (k === 'notify' && src.notify && typeof src.notify === 'object') {
      Object.assign(out.notify, src.notify);
    } else if (src[k] !== undefined) {
      out[k] = src[k];
    }
  });
  return out;
}

function loadEffectiveConfig(rootDir) {
  var cfgPath = path.join(rootDir, 'config.json');
  var examplePath = path.join(rootDir, 'config.example.json');
  var exists = fs.existsSync(cfgPath);
  var raw = exists ? readJsonSafe(cfgPath) : readJsonSafe(examplePath);
  var merged = mergeConfig(defaultConfig(), raw);
  return { exists: exists, config: merged, parseError: exists && !raw };
}

function toNum(v, fallback, min) {
  var n = Number(v);
  if (!isFinite(n)) return fallback;
  return (min != null && n < min) ? min : n;
}

function normalizeAndValidate(input, existing) {
  var baseCfg = mergeConfig(defaultConfig(), existing || {});
  var merged = mergeConfig(baseCfg, input || {});

  merged.base = String(merged.base || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/i.test(merged.base)) {
    return { error: '教务系统地址格式不正确，请以 http:// 或 https:// 开头' };
  }

  merged.indexPath = String(merged.indexPath || '/xsxk/zzxkyzb_cxZzxkYzbIndex.html').trim();
  if (merged.indexPath.charAt(0) !== '/') merged.indexPath = '/' + merged.indexPath;
  merged.gnmkdm = String(merged.gnmkdm || 'N253512').trim() || 'N253512';

  merged.targets = {
    kch: String((merged.targets && merged.targets.kch) || '').trim(),
    jxb: String((merged.targets && merged.targets.jxb) || '').trim(),
    kw: String((merged.targets && merged.targets.kw) || '').trim(),
    njdm_id: String((merged.targets && merged.targets.njdm_id) || '').trim(),
    priorityMode: (merged.targets && merged.targets.priorityMode === 'kw_first') ? 'kw_first' : 'kch_first'
  };

  var kklxList = matchLib.splitList(merged.kklxdm);
  if (!kklxList.length) kklxList = ['10'];
  merged.kklxdm = kklxList.length === 1 ? kklxList[0] : kklxList;

  merged.intervalSec = toNum(merged.intervalSec, 2.5, 1);
  merged.maxSelect = Math.floor(toNum(merged.maxSelect, 0, 0));
  merged.autoDropConflict = !!merged.autoDropConflict;
  merged.autoReplaceQuota = !!merged.autoReplaceQuota;
  merged.lockedCourses = normalizeLockedCourses(merged.lockedCourses);
  merged.loginTimeoutMin = toNum(merged.loginTimeoutMin, 5, 1);
  merged.waitOpenIntervalSec = toNum(merged.waitOpenIntervalSec, 5, 3);
  merged.waitOpenTimeoutMin = toNum(merged.waitOpenTimeoutMin, 120, 0);
  merged.requestTimeoutSec = toNum(merged.requestTimeoutSec, 10, 2);

  merged.dryRun = !!merged.dryRun;
  merged.headless = !!merged.headless;
  merged.login = {
    username: String((merged.login && merged.login.username) || '').trim(),
    password: String((merged.login && merged.login.password) || '')
  };
  merged.notify = {
    webhook: String((merged.notify && merged.notify.webhook) || '').trim(),
    beep: merged.notify ? !!merged.notify.beep : true
  };
  merged.logFile = String(merged.logFile || 'grab.log').trim() || 'grab.log';
  merged.stateFile = String(merged.stateFile || 'state.json').trim() || 'state.json';
  merged.templatesFile = String(merged.templatesFile || 'templates.json').trim() || 'templates.json';

  return { config: merged, targetsCount: matchLib.buildTargets(merged.targets).list.length };
}

function isPlaceholderBase(url) {
  return /(?:^|\/\/)(?:[^/]*\.)?example\.edu\.cn(?:[:/]|$)/i.test(String(url || '').trim());
}

function saveConfigFile(rootDir, cfg) {
  var cfgPath = path.join(rootDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
}

function normalizeLockedEntry(item) {
  if (!item || typeof item !== 'object') return null;
  var kch = String(item.kch || item.kch_id || '').trim();
  var kchId = String(item.kch_id || item.kch || '').trim();
  var jxbId = String(item.jxb_id || '').trim().toUpperCase();
  if (!kch && !kchId && !jxbId) return null;
  return {
    kch: kch,
    kch_id: kchId,
    jxb_id: jxbId,
    kcmc: String(item.kcmc || '').trim(),
    jxbmc: String(item.jxbmc || '').trim(),
    teacher: String(item.teacher || '').trim(),
    timeText: String(item.timeText || item.sksj || '').trim(),
    location: String(item.location || item.jxdd || '').trim(),
    kl: String(item.kl || item.kklxdm || '').trim(),
    reason: String(item.reason || 'manual').trim(),
    lockedAt: item.lockedAt || new Date().toISOString()
  };
}

function normalizeLockedCourses(arr) {
  var list = Array.isArray(arr) ? arr : [];
  var out = [];
  var seen = {};
  list.forEach(function (raw) {
    var ent = normalizeLockedEntry(raw);
    if (!ent) return;
    var key = (ent.kch || ent.kch_id) + '|' + ent.jxb_id;
    if (seen[key]) return;
    seen[key] = true;
    out.push(ent);
  });
  return out;
}

function isCourseLocked(lockedList, course, detail) {
  if (!Array.isArray(lockedList) || !lockedList.length || !course) return false;
  var cKch = String(course.kch || '').trim();
  var cKchId = String(course.kch_id || '').trim();
  var cJxb = String(course.jxb_id || '').trim().toUpperCase();
  var dJxb = detail && detail.jxb_id ? String(detail.jxb_id).trim().toUpperCase() : '';
  return lockedList.some(function (l) {
    if (!l) return false;
    var lJxb = String(l.jxb_id || '').trim().toUpperCase();
    var lKch = String(l.kch || '').trim();
    var lKchId = String(l.kch_id || '').trim();
    if (lJxb && ((cJxb && lJxb === cJxb) || (dJxb && lJxb === dJxb))) return true;
    if (lKch && ((cKch && lKch === cKch) || (cKchId && lKch === cKchId))) return true;
    if (lKchId && ((cKch && lKchId === cKch) || (cKchId && lKchId === cKchId))) return true;
    return false;
  });
}

function upsertLockedCourse(lockedList, item, shouldLock) {
  var norm = normalizeLockedEntry(item);
  var cur = normalizeLockedCourses(lockedList);
  if (!norm) return cur;
  var rest = cur.filter(function (l) {
    return !isCourseLocked([l], norm);
  });
  if (shouldLock) rest.push(norm);
  return rest;
}

function normalizeTargetBlock(targets) {
  var t = targets && typeof targets === 'object' ? targets : {};
  return {
    kch: String(t.kch || '').trim(),
    jxb: String(t.jxb || '').trim(),
    kw: String(t.kw || '').trim(),
    njdm_id: String(t.njdm_id || '').trim(),
    priorityMode: t.priorityMode === 'kw_first' ? 'kw_first' : 'kch_first'
  };
}

function diffHotConfig(prevCfg, rawNext) {
  if (!rawNext || typeof rawNext !== 'object') {
    return { ok: false, error: '配置格式无效（非 JSON 对象）' };
  }
  var prev = prevCfg || {};
  var prevTargets = normalizeTargetBlock(prev.targets);
  var nextTargets = normalizeTargetBlock(rawNext.targets);
  var builtNext = matchLib.buildTargets(nextTargets);
  if (!builtNext.list.length) {
    return { ok: false, error: '目标课程为空，暂保持原配置继续抢课' };
  }

  var prevKklx = matchLib.splitList(prev.kklxdm || '10');
  if (!prevKklx.length) prevKklx = ['10'];
  var nextKklx = matchLib.splitList(rawNext.kklxdm !== undefined ? rawNext.kklxdm : (prev.kklxdm || '10'));
  if (!nextKklx.length) nextKklx = ['10'];

  var prevInterval = prev.intervalSec >= 1 ? Number(prev.intervalSec) : 2.5;
  var nextInterval = toNum(rawNext.intervalSec, prevInterval, 1);
  var prevMax = prev.maxSelect != null ? Math.max(0, Math.floor(Number(prev.maxSelect) || 0)) : 0;
  var nextMax = rawNext.maxSelect != null ? Math.floor(toNum(rawNext.maxSelect, prevMax, 0)) : prevMax;
  var prevDry = !!prev.dryRun;
  var nextDry = rawNext.dryRun !== undefined ? !!rawNext.dryRun : prevDry;
  var prevAutoDrop = !!prev.autoDropConflict;
  var nextAutoDrop = rawNext.autoDropConflict !== undefined ? !!rawNext.autoDropConflict : prevAutoDrop;
  var prevAutoReplace = !!prev.autoReplaceQuota;
  var nextAutoReplace = rawNext.autoReplaceQuota !== undefined ? !!rawNext.autoReplaceQuota : prevAutoReplace;
  var prevTimeout = toNum(prev.requestTimeoutSec, 10, 2);
  var nextTimeout = toNum(rawNext.requestTimeoutSec, prevTimeout, 2);
  var prevKeepCollege = !!prev.keepCollegeFilter;
  var nextKeepCollege = rawNext.keepCollegeFilter !== undefined ? !!rawNext.keepCollegeFilter : prevKeepCollege;

  var prevNotify = {
    webhook: String((prev.notify && prev.notify.webhook) || '').trim(),
    beep: prev.notify ? !!prev.notify.beep : true
  };
  var rawNotify = rawNext.notify && typeof rawNext.notify === 'object' ? rawNext.notify : prevNotify;
  var nextNotify = {
    webhook: String(rawNotify.webhook != null ? rawNotify.webhook : prevNotify.webhook).trim(),
    beep: rawNotify.beep !== undefined ? !!rawNotify.beep : prevNotify.beep
  };

  var changes = [];
  var targetsChanged = JSON.stringify(prevTargets) !== JSON.stringify(nextTargets);
  if (targetsChanged) changes.push('目标规则=' + builtNext.list.length + '条(' + nextTargets.priorityMode + ')');
  if (JSON.stringify(prevKklx) !== JSON.stringify(nextKklx)) changes.push('选课类别=' + nextKklx.join(','));
  if (prevDry !== nextDry) changes.push('模式=' + (nextDry ? '干跑' : '实跑'));
  if (prevInterval !== nextInterval) changes.push('间隔=' + nextInterval + 's');
  if (prevMax !== nextMax) changes.push('上限=' + (nextMax > 0 ? nextMax + '门' : '不限'));
  if (prevAutoDrop !== nextAutoDrop) changes.push('冲突自动退选=' + (nextAutoDrop ? '开' : '关'));
  if (prevAutoReplace !== nextAutoReplace) changes.push('上限自动换选=' + (nextAutoReplace ? '开' : '关'));
  if (prevTimeout !== nextTimeout) changes.push('请求超时=' + nextTimeout + 's');
  if (prevKeepCollege !== nextKeepCollege) changes.push('保留学院筛选=' + (nextKeepCollege ? '开' : '关'));
  if (prevNotify.webhook !== nextNotify.webhook || prevNotify.beep !== nextNotify.beep) changes.push('通知设置已更新');

  var prevLocked = normalizeLockedCourses(prev.lockedCourses);
  var nextLocked = normalizeLockedCourses(rawNext.lockedCourses !== undefined ? rawNext.lockedCourses : prev.lockedCourses);
  if (JSON.stringify(prevLocked.map(function (x) { return (x.kch || x.kch_id) + '|' + x.jxb_id; })) !==
      JSON.stringify(nextLocked.map(function (x) { return (x.kch || x.kch_id) + '|' + x.jxb_id; }))) {
    changes.push('人工锁定=' + nextLocked.length + '门');
  }

  var restartWarnings = [];
  var nextBase = String(rawNext.base || prev.base || '').trim().replace(/\/+$/, '');
  if (nextBase && prev.base && nextBase !== String(prev.base).trim().replace(/\/+$/, '')) {
    restartWarnings.push('教务地址 base');
  }
  ['stateFile', 'templatesFile', 'logFile'].forEach(function (k) {
    if (rawNext[k] && prev[k] && String(rawNext[k]).trim() !== String(prev[k]).trim()) {
      restartWarnings.push(k);
    }
  });

  var mergedNext = mergeConfig(prev, rawNext);
  mergedNext.targets = nextTargets;
  mergedNext.kklxdm = nextKklx.length === 1 ? nextKklx[0] : nextKklx;
  mergedNext.intervalSec = nextInterval;
  mergedNext.maxSelect = nextMax;
  mergedNext.dryRun = nextDry;
  mergedNext.autoDropConflict = nextAutoDrop;
  mergedNext.autoReplaceQuota = nextAutoReplace;
  mergedNext.lockedCourses = nextLocked;
  mergedNext.requestTimeoutSec = nextTimeout;
  mergedNext.keepCollegeFilter = nextKeepCollege;
  mergedNext.notify = nextNotify;

  var resetCooldowns = targetsChanged ||
    (prevDry && !nextDry) ||
    (!prevAutoDrop && nextAutoDrop) ||
    (!prevAutoReplace && nextAutoReplace) ||
    (JSON.stringify(prevKklx) !== JSON.stringify(nextKklx));

  return {
    ok: true,
    config: mergedNext,
    targets: builtNext.list,
    njdm: builtNext.njdm,
    kklxdms: nextKklx,
    changes: changes,
    resetCooldowns: resetCooldowns,
    restartWarnings: restartWarnings
  };
}

function addTargetEntry(cfg, opts) {
  var baseCfg = mergeConfig(defaultConfig(), cfg || {});
  var kch = String((opts && opts.kch) || '').trim();
  if (!kch) return { error: '缺少课程号，无法加入目标' };
  var timeSpec = String((opts && opts.timeSpec) || '').trim();
  var token = timeSpec ? (kch + '@' + timeSpec) : kch;
  var t = normalizeTargetBlock(baseCfg.targets);
  var kchList = matchLib.splitList(t.kch);
  var exists = kchList.some(function (x) { return x === token || x === kch; });
  if (!exists) kchList.push(token);
  t.kch = kchList.join(', ');

  var kklxList = matchLib.splitList(baseCfg.kklxdm || '10');
  if (!kklxList.length) kklxList = ['10'];
  var kl = String((opts && opts.kklxdm) || '').trim();
  if (kl && kklxList.indexOf(kl) === -1) kklxList.push(kl);

  var next = Object.assign({}, baseCfg, {
    targets: t,
    kklxdm: kklxList.length === 1 ? kklxList[0] : kklxList
  });
  var checked = normalizeAndValidate(next, baseCfg);
  if (checked.error) return { error: checked.error };
  return { ok: true, config: checked.config, token: token, alreadyExists: exists };
}

function promoteTargetRule(cfg, opts) {
  var baseCfg = mergeConfig(defaultConfig(), cfg || {});
  var ruleType = String((opts && opts.ruleType) || '').trim();
  var ruleValue = String((opts && opts.ruleValue) || '').trim();
  var rawFilter = String((opts && opts.rawFilter) || '').trim();
  var mode = (opts && opts.mode === 'top') ? 'top' : 'up';
  if (['kch', 'jxb', 'kw'].indexOf(ruleType) === -1 || !ruleValue) {
    return { error: '无效的目标规则参数' };
  }
  var t = normalizeTargetBlock(baseCfg.targets);
  var arr = matchLib.splitList(t[ruleType]);
  var normVal = ruleType === 'jxb' ? ruleValue.toUpperCase() : ruleValue;
  var idx = arr.findIndex(function (raw) {
    var at = raw.indexOf('@');
    var v = (at > -1 ? raw.slice(0, at) : raw).trim();
    var f = (at > -1 ? raw.slice(at + 1) : '').trim();
    if (ruleType === 'jxb') v = v.toUpperCase();
    return v === normVal && f === rawFilter;
  });
  if (idx === -1) return { error: '当前目标配置中未找到规则: ' + ruleValue };

  if (mode === 'top') {
    if (idx > 0) {
      var pickedTop = arr.splice(idx, 1)[0];
      arr.unshift(pickedTop);
    }
    if (ruleType === 'kw') t.priorityMode = 'kw_first';
    else if (ruleType === 'kch' || ruleType === 'jxb') t.priorityMode = 'kch_first';
  } else {
    if (idx > 0) {
      var tmp = arr[idx - 1];
      arr[idx - 1] = arr[idx];
      arr[idx] = tmp;
    } else if (ruleType === 'kw' && t.priorityMode !== 'kw_first') {
      t.priorityMode = 'kw_first';
    } else if ((ruleType === 'kch' || ruleType === 'jxb') && t.priorityMode === 'kw_first') {
      t.priorityMode = 'kch_first';
    }
  }

  t[ruleType] = arr.join(', ');
  var next = Object.assign({}, baseCfg, { targets: t });
  var checked = normalizeAndValidate(next, baseCfg);
  if (checked.error) return { error: checked.error };
  return { ok: true, config: checked.config, targetsCount: checked.targetsCount };
}

module.exports = {
  defaultConfig: defaultConfig,
  loadEffectiveConfig: loadEffectiveConfig,
  isPlaceholderBase: isPlaceholderBase,
  normalizeAndValidate: normalizeAndValidate,
  saveConfigFile: saveConfigFile,
  diffHotConfig: diffHotConfig,
  normalizeLockedCourses: normalizeLockedCourses,
  isCourseLocked: isCourseLocked,
  upsertLockedCourse: upsertLockedCourse,
  addTargetEntry: addTargetEntry,
  promoteTargetRule: promoteTargetRule
};
