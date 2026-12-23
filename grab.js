// grab.js — 选课抢课独立工具主流程
//
// 流程：载入配置/模板/会话 → （无会话则）弹出浏览器手动登录+网络层抓模板 →
// 保存会话 → 用纯 HTTP 请求（带 JSESSIONID/route cookie）跑抢课循环。
//
// 安全约束（用户确认）：绝不自动登录（登录偶发验证码，用户人手处理）；
// 冲突自动退选仅限 kklxdm=10 且 rwlx=2 的可退选修课，且默认关闭（需显式开启 autoDropConflict）。
'use strict';
var fs = require('fs');
var path = require('path');
var configIo = require('./lib/config_io');
var playwright;
try { playwright = require('playwright'); }
catch (e) {
  console.error('缺少依赖 playwright。请在 grabber 目录运行: npm install');
  process.exit(1);
}

var cfg = loadConfig();
var notifyMod = require('./lib/notify');
var logger = notifyMod.makeLogger(cfg);
var log = logger.log;
var trace = logger.trace || function () {};
var notify = logger.notify;
var errSummary = notifyMod.formatErrorSummary;
var beep = notifyMod.beep;
var params = require('./lib/params');
var matchLib = require('./lib/match');
var conflictLib = require('./lib/conflict');
var runtimeStatusLib = require('./lib/runtime_status');
var vacancyProbe = require('./lib/vacancy_probe');

var templates = { ctx: null, query: null, submit: null, jxb: null, xkkz: null, byKklx: {}, tabs: null };
function resetTemplates() {
  templates = { ctx: null, query: null, submit: null, jxb: null, xkkz: null, byKklx: {}, tabs: null };
}
var kklxList = matchLib.splitList(cfg.kklxdm || '10');
if (!kklxList.length) kklxList = ['10'];
var state = {
  targets: [],
  njdm: [],      // 年级过滤（来自 targets.njdm_id）
  querying: false,
  dryRun: !!cfg.dryRun,
  interval: cfg.intervalSec >= 1 ? cfg.intervalSec : 2.5,
  maxSelect: cfg.maxSelect != null ? Math.max(0, Math.floor(Number(cfg.maxSelect) || 0)) : 0,
  autoDropConflict: !!cfg.autoDropConflict,
  autoReplaceQuota: !!cfg.autoReplaceQuota,
  lockedCourses: configIo.normalizeLockedCourses(cfg.lockedCourses),
  kklxdm: kklxList[0],
  kklxdms: kklxList,
  warnedMissingKklx: {},
  warnedClearedCollege: false,
  warnedMaxLimit: false,
  serverQuotaFull: false,
  partSnapSig: {},
  lastTabCounts: {},
  lastHitSig: '',
  selected: {},   // kch -> kcmc（已确认选中的目标课，用于上限计数）
  claim: {},      // kch -> true（已抢成，永久停）
  cooldown: {},   // kch 或 jxb_id -> 时间戳（冷却到点后再试）
  cooldownReason: {}, // kch 或 jxb_id -> 'vacancy' | 'conflict' | 'quota_limit' | 'other'
  phase: 'starting',
  phaseText: '正在初始化配置…',
  scanCount: 0,
  lastScanAt: 0,
  choosedSynced: false,
  rawChoosed: [],
  grabbed: {},
  tabCounts: {},
  lastHits: [],
  detailCache: {},
  detailByKch: {},
  outcomes: {},
  forceConfigCheck: false,
  pendingWake: false,
  wakeTimerResolve: null,
  lastCfgStatSig: '',
  lastCfgErrSig: ''
};

var CONFIG_FILE_PATH = resolveConfigPath();
try {
  var st0 = fs.statSync(CONFIG_FILE_PATH);
  state.lastCfgStatSig = st0.mtimeMs + ':' + st0.size;
} catch (eStat0) {}

function triggerWake() {
  state.pendingWake = true;
  if (typeof state.wakeTimerResolve === 'function') {
    var fn = state.wakeTimerResolve;
    state.wakeTimerResolve = null;
    fn();
  }
}

function waitNextCycle(ms) {
  if (state.pendingWake) {
    state.pendingWake = false;
    return Promise.resolve();
  }
  return new Promise(function (resolve) {
    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      state.wakeTimerResolve = null;
      resolve();
    }, ms);
    state.wakeTimerResolve = function () {
      if (done) return;
      done = true;
      clearTimeout(timer);
      state.pendingWake = false;
      resolve();
    };
  });
}

if (typeof process.on === 'function') {
  process.on('message', function (msg) {
    if (!msg) return;
    if (msg.type === 'reload_config') {
      state.forceConfigCheck = true;
      triggerWake();
    } else if (msg.type === 'vacancy_wake') {
      var list = Array.isArray(msg.items) ? msg.items : [];
      var nowTs = Date.now();
      var wokeAny = false;
      list.forEach(function (it) {
        if (!it || configIo.isCourseLocked(state.lockedCourses, it)) return;
        var kch = String(it.kch || it.kch_id || '');
        if (!kch || state.claim[kch]) return;
        var cdInfo = vacancyProbe.inspectCourseCooldown(state, it, nowTs);
        if (cdInfo.active && !cdInfo.canProbe) return;
        if (cdInfo.active && cdInfo.canProbe) {
          vacancyProbe.clearCooldownKeys(state, [kch, it.jxb_id]);
        }
        wokeAny = true;
      });
      if (wokeAny && !state.dryRun) triggerWake();
    } else if (msg.type === 'clear_hard_cooldowns') {
      state.serverQuotaFull = false;
      state.warnedMaxLimit = false;
      Object.keys(state.cooldownReason || {}).forEach(function (k) {
        var r = state.cooldownReason[k];
        if (r === 'conflict' || r === 'quota_limit') {
          delete state.cooldown[k];
          delete state.cooldownReason[k];
        }
      });
      triggerWake();
    } else if (msg.type === 'live_snapshot') {
      var dets = Array.isArray(msg.details) ? msg.details : [];
      for (var li = 0; li < dets.length; li++) {
        var entry = dets[li];
        if (!entry || !entry.detail) continue;
        var det = entry.detail;
        if (det.jxb_id) state.detailCache[String(det.jxb_id)] = det;
        if (entry.kch && !state.detailByKch[String(entry.kch)]) state.detailByKch[String(entry.kch)] = det;
      }
      if (dets.length && state.lastHits.length) emitRuntimeStatus();
    }
  });
}

function maybeHotReloadConfig(opts) {
  var force = !!(opts && opts.force) || state.forceConfigCheck;
  state.forceConfigCheck = false;
  var stNow;
  try {
    stNow = fs.statSync(CONFIG_FILE_PATH);
  } catch (eStat) {
    return false;
  }
  var statSig = stNow.mtimeMs + ':' + stNow.size;
  if (!force && statSig === state.lastCfgStatSig) return false;
  state.lastCfgStatSig = statSig;

  var rawNext;
  try {
    rawNext = JSON.parse(fs.readFileSync(CONFIG_FILE_PATH, 'utf8'));
  } catch (eParse) {
    if (state.lastCfgErrSig !== statSig) {
      state.lastCfgErrSig = statSig;
      log('[热重载] 读取 config.json 失败（保留原配置继续运行）: ' + eParse.message, 'warn');
    }
    return false;
  }
  var diff = configIo.diffHotConfig(cfg, rawNext);
  if (!diff.ok) {
    if (state.lastCfgErrSig !== statSig) {
      state.lastCfgErrSig = statSig;
      log('[热重载] 跳过本次配置变更: ' + diff.error, 'warn');
    }
    return false;
  }
  state.lastCfgErrSig = '';

  var prevBase = cfg.base;
  Object.assign(cfg, diff.config);
  cfg.base = prevBase; // base/文件路径热切可能破坏已有会话与日志流，保持当前值仅告警提示
  state.targets = diff.targets;
  state.njdm = diff.njdm;
  state.kklxdms = diff.kklxdms;
  state.kklxdm = diff.kklxdms[0];
  state.interval = diff.config.intervalSec;
  state.maxSelect = diff.config.maxSelect;
  state.dryRun = !!diff.config.dryRun;
  state.autoDropConflict = !!diff.config.autoDropConflict;
  state.autoReplaceQuota = !!diff.config.autoReplaceQuota;
  state.lockedCourses = configIo.normalizeLockedCourses(diff.config.lockedCourses);

  if (Array.isArray(state.lastHits) && state.lastHits.length) {
    var remappedHits = [];
    for (var hi = 0; hi < state.lastHits.length; hi++) {
      var oldHit = state.lastHits[hi];
      if (!oldHit || !oldHit.course) continue;
      var newMatch = matchLib.matchTargetRule(state.targets, oldHit.course, state.njdm);
      if (newMatch) {
        remappedHits.push({
          course: oldHit.course,
          kl: oldHit.kl,
          prio: newMatch.index,
          rule: newMatch.rule
        });
      }
    }
    remappedHits.sort(function (a, b) { return a.prio - b.prio; });
    state.lastHits = remappedHits;
  }

  if (diff.changes.length) {
    if (diff.resetCooldowns) {
      state.cooldown = {};
      state.cooldownReason = {};
      state.serverQuotaFull = false;
      state.warnedMaxLimit = false;
      state.warnedMissingKklx = {};
      state.warnedClearedCollege = false;
    }
    if (!(opts && opts.quiet)) {
      log('[热重载] 检测到配置更新，已无缝生效: ' + diff.changes.join(' | '), 'ok');
    }
    if (diff.restartWarnings.length && !(opts && opts.quiet)) {
      log('[热重载] 提示：以下基础连接项修改需重启抢课后生效: ' + diff.restartWarnings.join(', '), 'warn');
    }
    trace('config_reloaded', { changes: diff.changes, resetCooldowns: diff.resetCooldowns });
    emitRuntimeStatus();
    return true;
  }
  return false;
}

function emitRuntimeStatus() {
  if (typeof process.send !== 'function') return;
  try {
    var snap = runtimeStatusLib.buildRuntimeSnapshot({
      phase: state.phase,
      phaseText: state.phaseText,
      dryRun: state.dryRun,
      intervalSec: state.interval,
      maxSelect: state.maxSelect,
      autoDropConflict: state.autoDropConflict,
      autoReplaceQuota: state.autoReplaceQuota,
      serverQuotaFull: state.serverQuotaFull,
      scanCount: state.scanCount,
      lastScanAt: state.lastScanAt,
      choosedSynced: state.choosedSynced,
      kklxdms: state.kklxdms,
      tabTemplates: templates.byKklx,
      tabCounts: state.tabCounts,
      targets: state.targets,
      njdm: state.njdm,
      rawChoosed: state.rawChoosed,
      grabbedMap: state.grabbed,
      lockedCourses: state.lockedCourses,
      lastHits: state.lastHits,
      detailCache: state.detailCache,
      detailByKch: state.detailByKch,
      outcomeMap: state.outcomes,
      cooldownMap: state.cooldown,
      cooldownReasonMap: state.cooldownReason,
      claimMap: state.claim,
      now: Date.now()
    });
    process.send({ type: 'runtime_status', status: snap });
  } catch (e) {}
}

function setPhase(phase, phaseText) {
  state.phase = phase;
  state.phaseText = phaseText || '';
  emitRuntimeStatus();
}

function recordOutcome(course, detail, status, msg) {
  var item = { status: status || '', msg: String(msg || ''), at: Date.now() };
  var jxb = (detail && detail.jxb_id) ? String(detail.jxb_id) : (course && course.jxb_id ? String(course.jxb_id) : '');
  var kch = course ? String(course.kch || course.kch_id || '') : '';
  if (jxb) state.outcomes[jxb] = item;
  if (!detail && kch) state.outcomes[kch] = item;
  else if (kch && !state.outcomes[kch]) state.outcomes[kch] = item;
}

function cacheDetailList(course, rawArr) {
  var kch = String((course && (course.kch || course.kch_id)) || '');
  if (Array.isArray(rawArr) && rawArr.length) {
    for (var i = 0; i < rawArr.length; i++) {
      var d = rawArr[i];
      if (d && d.jxb_id) state.detailCache[String(d.jxb_id)] = d;
    }
    if (kch) state.detailByKch[kch] = rawArr[0];
  }
}

async function refreshChoosedSnapshot(rc) {
  if (!templates || !templates.ctx) return;
  try {
    var list = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', params.fetchChoosedParams(templates));
    if (Array.isArray(list)) {
      state.rawChoosed = list;
      state.choosedSynced = true;
      emitRuntimeStatus();
    }
  } catch (e) {
    if (e instanceof SessionError) throw e;
  }
}

function selectedCount() {
  return Object.keys(state.selected).length;
}

function isQuotaFull() {
  return state.maxSelect > 0 && selectedCount() >= state.maxSelect;
}

function markSelected(course) {
  var kch = String(course.kch || course.kch_id);
  if (!state.selected[kch]) {
    state.selected[kch] = course.kcmc || kch;
  }
  if (state.maxSelect > 0) {
    var cnt = selectedCount();
    log('[进度] 已选目标课 ' + cnt + '/' + state.maxSelect + ' 门（' + Object.keys(state.selected).map(function (k) { return state.selected[k]; }).join(' / ') + '）', 'ok');
    if (cnt >= state.maxSelect) {
      log('[完成] 已达到选课上限（' + state.maxSelect + ' 门），自动停止抢课！', 'ok');
      notify('选课已完成', '已选满 ' + cnt + ' 门目标课程，脚本自动停止');
    }
  }
}

function SessionError(message) { this.name = 'SessionError'; this.message = message || '会话失效'; }
SessionError.prototype = Object.create(Error.prototype);
SessionError.prototype.constructor = SessionError;

function NoClassError(message) { this.name = 'NoClassError'; this.message = message || '无可用教学班'; }
NoClassError.prototype = Object.create(Error.prototype);
NoClassError.prototype.constructor = NoClassError;

/* ---------------------------- 配置/状态读写 ---------------------------- */

function resolveConfigPath() {
  var argIdx = process.argv.indexOf('--config');
  var raw = (argIdx > -1 && process.argv[argIdx + 1]) ? process.argv[argIdx + 1] : (process.env.GRAB_CONFIG || '');
  if (!raw) return path.join(__dirname, 'config.json');
  return path.isAbsolute(raw) ? raw : path.resolve(__dirname, raw);
}

function loadConfig() {
  var file = resolveConfigPath();
  var cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    console.error('无法读取配置文件 ' + file + ': ' + e.message);
    process.exit(1);
  }
  cfg.base = String(cfg.base || '').replace(/\/+$/, '');
  if (!cfg.base) { console.error('config.json 缺少 base'); process.exit(1); }
  if (configIo.isPlaceholderBase(cfg.base)) {
    console.error('请先将配置文件中的 base 修改为你所在学校的真实正方教务网址（当前仍为示例地址: ' + cfg.base + '）');
    process.exit(1);
  }
  return cfg;
}

function loadJson(file) {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf8')); } catch (e) { return null; }
}

function saveJson(file, obj) {
  try { fs.writeFileSync(path.join(__dirname, file), JSON.stringify(obj, null, 2), 'utf8'); } catch (e) {}
}

function loadState() { return loadJson(cfg.stateFile || 'state.json'); }

function apiHeaders() {
  var origin = cfg.base;
  try { origin = new URL(cfg.base).origin; } catch (e) {}
  return {
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest',
    'Origin': origin,
    'Referer': cfg.base + cfg.indexPath + '?gnmkdm=' + cfg.gnmkdm
  };
}

// 用会话 cookie 建一个独立的请求上下文（抢课循环走纯 HTTP，不依赖页面）
// 用 storageState 选项加载 state.json 的 cookie（APIRequestContext 无 addCookies）
async function makeRequestContext() {
  var opts = { extraHTTPHeaders: apiHeaders() };
  var st = loadState();
  if (st && Array.isArray(st.cookies) && st.cookies.length) {
    opts.storageState = cfg.stateFile || 'state.json';
  }
  return await playwright.request.newContext(opts);
}

/* ---------------------------- 请求与响应解析 ---------------------------- */

function parseRes(text) {
  var t = String(text || '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch (e) { return t; }
}

function withTimeout(promise, ms, msg) {
  var timer;
  var p = Promise.resolve(promise);
  p.catch(function () {});
  return Promise.race([
    p.then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; }),
    new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error(msg || ('操作超时 (' + ms + 'ms)'))); }, ms);
    })
  ]);
}

function requestTimeoutMs() {
  return (cfg.requestTimeoutSec && Number(cfg.requestTimeoutSec) >= 1) ? Number(cfg.requestTimeoutSec) * 1000 : 10000;
}

async function apiPost(rc, pathname, obj) {
  var form = params.flatten(obj || {});
  var timeoutMs = requestTimeoutMs();
  var reqPath = pathname;
  if (cfg.gnmkdm && reqPath.indexOf('gnmkdm=') === -1) {
    reqPath += (reqPath.indexOf('?') > -1 ? '&' : '?') + 'gnmkdm=' + encodeURIComponent(cfg.gnmkdm);
  }
  var t0 = Date.now();
  var res, status, text, finalUrl;
  try {
    res = await rc.post(cfg.base + reqPath, { form: form, timeout: timeoutMs });
    status = res.status();
    finalUrl = typeof res.url === 'function' ? String(res.url() || '') : '';
    text = await withTimeout(res.text(), timeoutMs, '读取响应超时');
  } catch (e) {
    trace('api_error', { pathname: pathname, ms: Date.now() - t0, kklxdm: obj && obj.kklxdm, kch_id: obj && obj.kch_id, error: e.message });
    if (/login_slogin|kickout=/i.test(String((e && e.message) || ''))) {
      throw new SessionError('请求被重定向到登录页/被踢下线: ' + e.message);
    }
    throw e;
  }
  var ms = Date.now() - t0;
  if (/login_slogin|kickout=/i.test(finalUrl)) {
    trace('api_http_error', { pathname: pathname, ms: ms, status: status, finalUrl: finalUrl, kklxdm: obj && obj.kklxdm });
    throw new SessionError('会话已跳转至登录页（可能被踢下线）');
  }
  if (status === 901 || status === 401) {
    trace('api_http_error', { pathname: pathname, ms: ms, status: status, kklxdm: obj && obj.kklxdm, kch_id: obj && obj.kch_id, bodyHead: String(text || '').slice(0, 800) });
    throw new SessionError('HTTP ' + status + '（教务会话失效或被另一处登录挤下线）');
  }
  if (status < 200 || status >= 300) {
    trace('api_http_error', { pathname: pathname, ms: ms, status: status, kklxdm: obj && obj.kklxdm, kch_id: obj && obj.kch_id, bodyHead: String(text || '').slice(0, 800) });
    throw new Error('HTTP ' + status);
  }
  var t = String(text || '').trim();
  if (t.charAt(0) === '<') {
    trace('api_html_session', { pathname: pathname, ms: ms, status: status, len: t.length, bodyHead: t.slice(0, 800) });
    throw new SessionError('收到HTML响应（可能登录失效/会话过期），长度' + t.length);
  }
  var parsed = parseRes(t);
  if (pathname.indexOf('PartDisplay') === -1) {
    var traceRes = parsed;
    if (pathname.indexOf('ChoosedDisplay') > -1 && Array.isArray(parsed)) {
      traceRes = parsed.map(function (c) {
        return { kch: c.kch, kch_id: c.kch_id, kcmc: c.kcmc, kklxdm: c.kklxdm, rwlx: c.rwlx, sksj: c.sksj };
      });
    }
    trace('api_ok', {
      pathname: pathname,
      ms: ms,
      status: status,
      req: { kklxdm: obj && obj.kklxdm, kch_id: obj && obj.kch_id, fxbj: obj && obj.fxbj, cxbj: obj && obj.cxbj, rwlx: obj && obj.rwlx, sxbj: obj && obj.sxbj, xkkz_id: obj && obj.xkkz_id },
      res: traceRes
    });
  }
  return parsed;
}

/* ---------------------------- 模板采集（网络层） ---------------------------- */

var XH_KINDS = [
  ['jxb', /JxbWithKch/],
  ['part', /PartDisplay/],
  ['choosed', /ChoosedDisplay/],
  ['batch', /xkBcZypx/],
  ['submit', /xkBcZyZzxkYzb/],
  ['title', /cxXkTitleMsg/],
  ['tuik', /tuikBc/],
  ['checkwin', /xkJcInXksj/]
];

function classify(url) {
  for (var i = 0; i < XH_KINDS.length; i++) {
    if (XH_KINDS[i][1].test(url)) return XH_KINDS[i][0];
  }
  return null;
}

function observe(kind, o) {
  if (!o) return;
  if (!templates.byKklx) templates.byKklx = {};
  var kl = o.kklxdm ? String(o.kklxdm) : '';
  var xk = params.pickXkkzFromObj(o);

  if (o.bh_id && (!templates.ctx || !templates.ctx.jg_id)) {
    templates.ctx = params.deepCopy(o);
    log('✓ 学期与学籍上下文已采集', 'ok');
  }
  if (kind === 'part') {
    templates.query = params.deepCopy(o);
    if (kl) {
      var qEntry = templates.byKklx[kl] || (templates.byKklx[kl] = {});
      qEntry.query = params.deepCopy(o);
      if (xk) qEntry.xkkz = xk;
    }
    log('✓ 查询模板已采集' + (kl ? ' [类别 ' + kl + ']' : ''), 'ok');
    if (!templates.ctx && o.bh_id) { templates.ctx = params.deepCopy(o); log('✓ 学期与学籍上下文已采集', 'ok'); }
  }
  if (kind === 'submit') {
    templates.submit = params.deepCopy(o);
    if (kl) {
      var sEntry = templates.byKklx[kl] || (templates.byKklx[kl] = {});
      sEntry.submit = params.deepCopy(o);
      if (xk) sEntry.xkkz = xk;
    }
    log('✓ 提交模板已采集（真实选课参数）', 'ok');
  }
  if (kind === 'jxb') {
    templates.jxb = params.deepCopy(o);
    if (kl) {
      var jEntry = templates.byKklx[kl] || (templates.byKklx[kl] = {});
      jEntry.jxb = params.deepCopy(o);
      if (xk && !jEntry.xkkz) jEntry.xkkz = xk;
    }
    log('✓ 教学班详情模板已采集' + (kl ? ' [类别 ' + kl + ']' : ''), 'ok');
    trace('jxb_template_observed', o);
  }
  if (xk && !templates.xkkz) { templates.xkkz = xk; log('✓ xkkz_id 已采集', 'ok'); }
  if (xk && kl) {
    var xEntry = templates.byKklx[kl] || (templates.byKklx[kl] = {});
    if (!xEntry.xkkz) xEntry.xkkz = xk;
  }
}

function attachCapture(page) {
  var target = (page && typeof page.context === 'function') ? page.context() : page;
  target.on('request', function (req) {
    try {
      var u = req.url();
      var kind = classify(u);
      var body = req.postData();
      if (u.indexOf('/xsxk/') > -1 && req.method() === 'POST') {
        var qs = body ? params.qsParse(body) : null;
        trace('capture_req', {
          url: u,
          kind: kind || 'other',
          keys: qs ? Object.keys(qs) : [],
          kklxdm: qs && qs.kklxdm,
          xkkz_id: qs ? params.pickXkkzFromObj(qs) : null
        });
      }
      if (!kind || !body) return;
      observe(kind, params.qsParse(body));
    } catch (e) {}
  });
}

// 用 config 里 login.username/password 预填登录表单。
// 正方登录框常见选择器：#yhm 用户名 / #mm 密码 / #dl 登录按钮；有验证码(#yzm)则停手等用户补。
async function autoFillLogin(page) {
  var user = cfg.login && cfg.login.username;
  var pass = cfg.login && cfg.login.password;
  if (!user && !pass) return;
  try {
    await page.waitForLoadState('domcontentloaded', { timeout: 15000 });
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(function () {});
    var filled = await page.evaluate(function (creds) {
      var u = creds.u;
      var p = creds.p;
      function find(selectors) {
        for (var i = 0; i < selectors.length; i++) {
          var el = document.querySelector(selectors[i]);
          if (el) return el;
        }
        return null;
      }
      function setVal(el, v) {
        el.value = v;
        try {
          var evt = document.createEvent('HTMLEvents');
          evt.initEvent('input', true, true);
          el.dispatchEvent(evt);
        } catch (e) {}
      }
      var un = find(['#yhm', 'input[name*="yhm"]', 'input[placeholder*="用户名"]', 'input[placeholder*="账号"]']);
      var pw = find(['#mm', 'input[type="password"]']);
      if (u && un) setVal(un, u);
      if (p && pw) setVal(pw, p);
      return { user: !!(u && un), pass: !!(p && pw) };
    }, { u: user || '', p: pass || '' });
    log('登录表单自动填充: 用户名' + (filled.user ? '✓' : '✗') + ' 密码' + (filled.pass ? '✓' : '✗'),
        filled.user && filled.pass ? 'ok' : 'warn');
    var hasCap = await page.evaluate(function () {
      var els = document.querySelectorAll('#yzm, input[name*="yzm"], input[placeholder*="验证码"]');
      for (var i = 0; i < els.length; i++) {
        var st = window.getComputedStyle(els[i]);
        if (els[i].offsetParent !== null && st.display !== 'none' && st.visibility !== 'hidden') return true;
      }
      return false;
    });
    if (hasCap) {
      log('检测到验证码，请在浏览器里填验证码后点登录', 'warn');
    } else if (filled.user && filled.pass) {
      var clicked = await page.evaluate(function () {
        var el = document.querySelector('#dl, input[value*="登录"]');
        if (!el) {
          var btns = document.querySelectorAll('button, a, input[type="submit"], input[type="button"]');
          for (var i = 0; i < btns.length; i++) {
            var txt = (btns[i].textContent || btns[i].value || '').replace(/\s+/g, '');
            if (txt.indexOf('登录') > -1) { el = btns[i]; break; }
          }
        }
        if (!el) return false;
        el.click();
        return true;
      });
      if (clicked) log('已自动点击登录按钮（若后续停在验证码页，补一下验证码即可）', 'info');
      else log('找不到登录按钮，请手动点登录', 'warn');
    }
  } catch (e) {
    log('自动填充登录表单失败（忽略，手动填即可）: ' + e.message, 'warn');
  }
}

// 登录后若页面没自动发查询请求，优先触发 searchBox 或点查询按钮逼出 PartDisplay
async function tryTriggerQuery(page) {
  try {
    var found = await page.evaluate(function () {
      if (window.jQuery && window.jQuery('#searchBox').length) {
        window.jQuery('#searchBox').trigger('searchResult');
        return 'searchBox';
      }
      var els = document.querySelectorAll('#searchBox button, #searchBox a, button[name="query"], input[type=button], input[type=submit]');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        var txt = (el.textContent || el.value || '') + '';
        if (txt.indexOf('查询') > -1 && el.offsetParent !== null) { el.click(); return 'button'; }
      }
      return '';
    });
    if (found) log('已自动触发页面课程查询', 'dim');
  } catch (e) {}
}

function formatElapsed(sec) {
  sec = Math.max(0, Math.floor(sec));
  if (sec < 60) return sec + 's';
  var m = Math.floor(sec / 60);
  var s = sec % 60;
  return m + 'm' + (s ? s + 's' : '');
}

/* ---------------------------- 登录与会话 ---------------------------- */

function hasAllConfiguredTemplates() {
  if (state.kklxdms.length <= 1 && (!templates.tabs || !templates.byKklx || !Object.keys(templates.byKklx).length)) {
    return true;
  }
  if (!templates.byKklx || !Object.keys(templates.byKklx).length) return false;
  for (var i = 0; i < state.kklxdms.length; i++) {
    var kl = state.kklxdms[i];
    if (Array.isArray(templates.tabs) && templates.tabs.indexOf(kl) === -1) continue;
    if (!templates.byKklx[kl] || !templates.byKklx[kl].query) return false;
  }
  return true;
}

async function ensureLogin() {
  // 1) 已有模板 + 会话 → 先探测是否仍有效
  var savedTpl = loadJson(cfg.templatesFile || 'templates.json');
  if (savedTpl) {
    if (savedTpl.ctx) templates.ctx = params.deepCopy(savedTpl.ctx);
    if (savedTpl.query) templates.query = params.deepCopy(savedTpl.query);
    if (savedTpl.submit) templates.submit = params.deepCopy(savedTpl.submit);
    if (savedTpl.xkkz) templates.xkkz = savedTpl.xkkz;
    if (savedTpl.byKklx) templates.byKklx = params.deepCopy(savedTpl.byKklx);
    if (Array.isArray(savedTpl.tabs)) templates.tabs = savedTpl.tabs.slice();
  }
  var skipSavedState = false;
  if (savedTpl && savedTpl.jxb) templates.jxb = params.deepCopy(savedTpl.jxb);
  if (templates.ctx && templates.query && hasAllConfiguredTemplates() && loadState()) {
    log('发现已保存模板与会话，探测会话有效性…', 'info');
    var rc = await makeRequestContext();
    for (var probe = 1; probe <= 3; probe++) {
      try {
        await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', params.fetchChoosedParams(templates));
        log('✓ 会话有效，直接进入抢课循环', 'ok');
        return rc;
      } catch (e) {
        if (e instanceof SessionError) {
          log('会话已过期，需要重新登录', 'warn');
          skipSavedState = true;
          break;
        }
        log('会话探测失败（第 ' + probe + '/3 次）: ' + errSummary(e), 'warn');
        if (probe < 3) await params.sleep(2000);
      }
    }
    try { await rc.dispose(); } catch (e2) {}
  }
  resetTemplates();
  return doLogin(skipSavedState);
}

async function launchBrowser(headless) {
  var attempts = [
    { headless: headless },
    { headless: headless, channel: 'chromium' },
    { headless: headless, channel: 'chrome' },
    { headless: headless, channel: 'msedge' }
  ];
  var lastErr;
  for (var i = 0; i < attempts.length; i++) {
    try { return await playwright.chromium.launch(attempts[i]); }
    catch (e) { lastErr = e; }
  }
  throw lastErr;
}

async function closeBrowserSafe(browser) {
  if (!browser) return;
  await Promise.race([
    browser.close().catch(function () {}),
    params.sleep(5000)
  ]);
}

async function captureMissingTabs(page, deadline) {
  var info = await withTimeout(page.evaluate(function () {
    var out = [];
    var seen = {};
    var els = document.querySelectorAll('#nav_tab a, .nav-tabs a, a[onclick*="queryCourse"], li[onclick*="queryCourse"]');
    for (var i = 0; i < els.length; i++) {
      var oc = els[i].getAttribute('onclick') || '';
      var m = oc.match(/queryCourse\([^,]+,\s*['"]([^'"]+)['"]/);
      var kl = m ? m[1] : (els[i].getAttribute('data-kklxdm') || '');
      if (kl && !seen[kl]) {
        seen[kl] = true;
        out.push({ kklxdm: kl, text: (els[i].textContent || '').trim() });
      }
    }
    var nav = document.querySelector('#nav_tab') || document.querySelector('.nav-tabs');
    return { tabs: out, navHtmlHead: nav ? String(nav.innerHTML || '').slice(0, 800) : '' };
  }), 5000, '读取页签超时').catch(function () { return { tabs: [], navHtmlHead: '' }; });
  var tabs = info.tabs || [];
  trace('tabs_detected', { tabs: tabs, configured: state.kklxdms, captured: Object.keys(templates.byKklx || {}), navHtmlHead: tabs.length ? '' : info.navHtmlHead });
  if (!tabs.length) return;
  templates.tabs = tabs.map(function (t) { return t.kklxdm; });
  log('检测到选课页签: ' + tabs.map(function (t) { return t.kklxdm + '(' + t.text + ')'; }).join(' / '), 'info');

  for (var i = 0; i < state.kklxdms.length; i++) {
    var kl = state.kklxdms[i];
    if (templates.byKklx[kl] && templates.byKklx[kl].query) continue;
    var found = tabs.some(function (t) { return t.kklxdm === kl; });
    if (!found) {
      log('当前页面无 kklxdm=' + kl + ' 页签（如微专业需先报名或尚未开放，运行中将跳过此类别）', 'warn');
      continue;
    }
    var waitStart = Date.now();
    while (Date.now() < deadline && Date.now() - waitStart < 15000) {
      var ready = await withTimeout(page.evaluate(function () {
        if (typeof window.tabChangeFlag !== 'undefined' && window.tabChangeFlag === 1) {
          return (Date.now() - (window.tabChangeTime || 0)) >= 5200;
        }
        return (Date.now() - (window.tabChangeTime || 0)) >= 1200;
      }), 5000, '读取页签冷却超时').catch(function () { return true; });
      if (ready) break;
      await params.sleep(500);
    }
    await withTimeout(page.evaluate(function (targetKl) {
      var els = document.querySelectorAll('#nav_tab a, .nav-tabs a, a[onclick*="queryCourse"], li[onclick*="queryCourse"]');
      for (var j = 0; j < els.length; j++) {
        var oc = els[j].getAttribute('onclick') || '';
        var m = oc.match(/queryCourse\([^,]+,\s*['"]([^'"]+)['"]/);
        var kl = m ? m[1] : (els[j].getAttribute('data-kklxdm') || '');
        if (kl === targetKl) { els[j].click(); return true; }
      }
      return false;
    }, kl), 5000, '切换页签超时').catch(function () {});
    var capEnd = Math.min(deadline, Date.now() + 10000);
    while (Date.now() < capEnd) {
      if (templates.byKklx[kl] && templates.byKklx[kl].query) break;
      await params.sleep(300);
    }
  }
}

async function doLogin(skipSavedState) {
  setPhase('logging_in', '正在打开浏览器登录并采集模板…');
  log('== 需要登录 ==', 'info');
  log('即将弹出浏览器打开选课页。', 'info');
  if (cfg.login && cfg.login.username) {
    log('已配置账号 ' + cfg.login.username + '，将自动填充登录表单。', 'info');
  } else {
    log('未配置账号（config.json 的 login），请手动登录。', 'info');
  }
  log('若登录页有验证码，请在浏览器里补上并点登录。', 'info');
  log('登录后页面会自动发初始化请求，脚本在后台采集请求参数。', 'info');
  log('检测到模板就绪后，本工具自动进入抢课循环。', 'info');

  var browser = await launchBrowser(!!cfg.headless);
  var st = skipSavedState ? null : loadState();
  var context = await browser.newContext(st && st.cookies && st.cookies.length ? { storageState: cfg.stateFile || 'state.json' } : {});
  var page = await context.newPage();
  attachCapture(page);
  var indexUrl = cfg.base + cfg.indexPath + '?gnmkdm=' + cfg.gnmkdm + '&layout=default';
  var initialOk = true;
  try {
    await page.goto(indexUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
  } catch (e) {
    initialOk = false;
    log('打开选课页超时/失败（官网可能拥堵，将自动重试）: ' + errSummary(e), 'warn');
  }
  if (initialOk) await autoFillLogin(page);

  var loginDeadline = Date.now() + (cfg.loginTimeoutMin || 5) * 60000;
  var waitOpenSec = cfg.waitOpenIntervalSec >= 3 ? Number(cfg.waitOpenIntervalSec) : 5;
  var waitOpenMin = cfg.waitOpenTimeoutMin != null ? Number(cfg.waitOpenTimeoutMin) : 120;
  var waitDeadline = waitOpenMin > 0 ? Date.now() + waitOpenMin * 60000 : Infinity;

  var triggered = 0;
  var lastTriggerAt = 0;
  var notedIndex = false;
  var seenLoginPage = false;
  var reloggingIn = false;
  var waitingOpen = false;
  var announcedOpen = false;
  var waitStart = 0;
  var nextRefreshAt = 0;
  var nextRetryNetAt = initialOk ? 0 : Date.now() + waitOpenSec * 1000;
  var checkCount = 0;
  var netRetryCount = 0;
  var stuckAt = 0;
  var recoverCount = 0;
  var lastLoginTip = '';
  var lastPageSig = '';

  while (true) {
    if (templates.ctx && templates.query) break;
    if (Date.now() >= waitDeadline) break;
    if (!notedIndex && seenLoginPage && Date.now() >= loginDeadline) break;

    var pageState = await withTimeout(page.evaluate(function () {
      var u = location.href || '';
      var val = function (sel) { var el = document.querySelector(sel); return el ? el.value : ''; };
      var tips = document.querySelector('#tips');
      var tipTxt = (tips && tips.offsetParent !== null) ? (tips.textContent || '').trim() : '';
      var bodyTxt = document.body ? (document.body.innerText || '') : '';
      var sysj = document.querySelector('#sysj');
      return {
        url: u,
        iskxk: val('#iskxk'),
        isinxksj: val('#isinxksj'),
        isInylsj: val('#isInylsj'),
        xksjxskz: val('#xksjxskz'),
        xkkssj: val('#xkkssj'),
        xkjssj: val('#xkjssj'),
        sysj: sysj ? (sysj.textContent || '').trim() : '',
        hasSearchBox: !!document.querySelector('#searchBox'),
        hasClosedMsg: bodyTxt.indexOf('不属于选课阶段') > -1 || bodyTxt.indexOf('当前时间不可选课') > -1,
        hasHttpErr: /\b(500|502|503|504)\s+(Bad Gateway|Service|Gateway|Internal Server)|\bHTTP\s*(500|502|503|504)\b|Bad Gateway|Service Unavailable|Gateway Time-?out|系统繁忙|服务不可用/i.test(bodyTxt),
        tip: tipTxt
      };
    }), 5000, '读取页面状态超时').catch(function () { return null; });

    if (pageState) {
      var pageSig = [pageState.url, pageState.iskxk, pageState.isinxksj, pageState.isInylsj, pageState.xksjxskz, pageState.hasSearchBox, pageState.hasClosedMsg, pageState.hasHttpErr, pageState.tip].join('|');
      if (pageSig !== lastPageSig) {
        lastPageSig = pageSig;
        trace('login_page_state', pageState);
      }
      var onIndex = pageState.url.indexOf(cfg.indexPath) > -1;
      var isLoginPage = pageState.url.indexOf('login_slogin') > -1;
      var isErrorOrBlank = !pageState.url || pageState.url === 'about:blank' || pageState.url.indexOf('chrome-error://') === 0;
      if (!onIndex) {
        var allPages = page.context().pages();
        var baseHost = '';
        try { baseHost = new URL(cfg.base).host; } catch (eHost) {}
        for (var pi = allPages.length - 1; pi >= 0; pi--) {
          var cand = allPages[pi];
          if (cand === page || cand.isClosed()) continue;
          var cu = cand.url() || '';
          if (!cu || cu === 'about:blank' || cu.indexOf('chrome-error://') === 0) continue;
          if (cu.indexOf(cfg.indexPath) > -1 || cu.indexOf('login_slogin') > -1 || (baseHost && cu.indexOf(baseHost) > -1)) {
            page = cand;
            log('检测到已在其他标签页打开教务页面，自动切换监听: ' + cu, 'info');
            nextRetryNetAt = 0;
            break;
          }
        }
        if (page.url() !== pageState.url) continue;
      }
      if (isErrorOrBlank) {
        if (!nextRetryNetAt) nextRetryNetAt = Date.now() + waitOpenSec * 1000;
        if (Date.now() >= nextRetryNetAt) {
          netRetryCount++;
          log('[等待恢复 #' + netRetryCount + '] 官网暂时无法访问，正在重新连接…', 'warn');
          try {
            await page.goto(indexUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
            await autoFillLogin(page);
          } catch (e) {
            log('[等待恢复 #' + netRetryCount + '] 仍无法访问，' + waitOpenSec + 's 后重试: ' + errSummary(e), 'warn');
          }
          nextRetryNetAt = Date.now() + waitOpenSec * 1000;
          continue;
        }
      } else if (isLoginPage) {
        stuckAt = 0;
        if (!seenLoginPage) {
          seenLoginPage = true;
          loginDeadline = Date.now() + (cfg.loginTimeoutMin || 5) * 60000;
        }
        if (pageState.tip && pageState.tip !== lastLoginTip) {
          lastLoginTip = pageState.tip;
          log('登录页提示: ' + pageState.tip, 'warn');
        }
        if (notedIndex && !reloggingIn) {
          reloggingIn = true;
          log('等待期间登录态失效，正在自动重新登录…', 'warn');
          await autoFillLogin(page);
        }
      } else if (onIndex) {
        reloggingIn = false;
        netRetryCount = 0;
        if (!notedIndex) {
          notedIndex = true;
          log('✓ 已登录并进入选课页', 'ok');
        }
        var isNotOpen = pageState.iskxk === '0' || pageState.hasClosedMsg ||
          (pageState.isinxksj === '0' && pageState.isInylsj === '0' && pageState.xksjxskz === '0');
        if (isNotOpen) {
          stuckAt = 0;
          waitingOpen = true;
          if (!waitStart) {
            waitStart = Date.now();
            nextRefreshAt = Date.now() + waitOpenSec * 1000;
            var timeHint = (pageState.xkkssj && pageState.xkjssj)
              ? ('（开放时段: ' + pageState.xkkssj + ' ~ ' + pageState.xkjssj + '）')
              : (pageState.sysj ? '（' + pageState.sysj + '）' : '');
            log('当前尚未开放选课' + timeHint + '，已开启自动蹲守：每 ' + waitOpenSec + 's 自动刷新检查，开放即响铃提示并抢课', 'warn');
            setPhase('waiting_open', '尚未开放选课' + timeHint + '，自动蹲守刷新中…');
          } else if (Date.now() >= nextRefreshAt) {
            checkCount++;
            var elapsed = formatElapsed((Date.now() - waitStart) / 1000);
            log('[等待开选 #' + checkCount + ' | 已蹲守 ' + elapsed + '] 自动刷新检查中…', 'info');
            setPhase('waiting_open', '蹲守等待开选（第 ' + checkCount + ' 次 · 已蹲守 ' + elapsed + '）');
            try {
              await page.goto(indexUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
              await params.sleep(800);
            } catch (e) {
              log('[等待开选 #' + checkCount + '] 刷新超时/异常（将在下轮自动重试）: ' + errSummary(e), 'warn');
            }
            nextRefreshAt = Date.now() + waitOpenSec * 1000;
            continue;
          }
        } else {
          var displayReady = pageState.hasSearchBox || !!templates.ctx || !!templates.query;
          if (displayReady) {
            stuckAt = 0;
            recoverCount = 0;
            if (waitingOpen && !announcedOpen) {
              announcedOpen = true;
              log('🎉 检测到选课已开放！正在采集选课模板并进入抢课…', 'ok');
              notify('选课已开放', '检测到教务系统已开始选课，正在自动采集模板');
            }
            if ((templates.ctx || pageState.hasSearchBox) && !templates.query && triggered < 4 && Date.now() - lastTriggerAt >= 4000) {
              await tryTriggerQuery(page);
              lastTriggerAt = Date.now();
              triggered++;
            }
          } else {
            if (!stuckAt) stuckAt = Date.now();
            var needRecover = (pageState.hasHttpErr && Date.now() >= nextRefreshAt) || (Date.now() - stuckAt >= 10000);
            if (needRecover) {
              recoverCount++;
              var reason = pageState.hasHttpErr
                ? '检测到教务系统返回 502/504/繁忙错页（高峰期常见，无需慌张）'
                : '选课页已超过 10 秒未加载出内容（可能高峰期白屏或卡顿，无需手动重启）';
              log('[页面异常恢复 #' + recoverCount + '] ' + reason + '，正在自动刷新重连…', 'warn');
              try {
                await page.goto(indexUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
                await params.sleep(800);
              } catch (e) {
                log('[页面异常恢复 #' + recoverCount + '] 本次刷新超时/失败，稍后继续自动重试: ' + errSummary(e), 'warn');
              }
              stuckAt = Date.now();
              nextRefreshAt = Date.now() + waitOpenSec * 1000;
              continue;
            }
          }
        }
      }
    }
    await params.sleep(1000);
  }

  if (!templates.ctx || !templates.query) {
    log('超时未检测到模板：请确认已登录并进入选课页、页面能正常加载选课数据。', 'err');
    await closeBrowserSafe(browser);
    process.exit(1);
  }
  await captureMissingTabs(page, Math.max(waitDeadline, Date.now() + 60000));
  trace('templates_saved', {
    tabs: templates.tabs,
    xkkz: templates.xkkz,
    byKklxKeys: Object.keys(templates.byKklx || {}),
    ctxSummary: templates.ctx ? {
      xkxnm: templates.ctx.xkxnm,
      xkxqm: templates.ctx.xkxqm,
      njdm_id: templates.ctx.njdm_id,
      zyh_id: templates.ctx.zyh_id,
      jg_id: templates.ctx.jg_id
    } : null
  });
  log('模板已就绪，保存会话…', 'ok');
  await context.storageState({ path: cfg.stateFile || 'state.json' });
  saveJson(cfg.templatesFile || 'templates.json', templates);
  var rc = await makeRequestContext();
  await closeBrowserSafe(browser);
  log('会话已保存（' + (cfg.stateFile || 'state.json') + '）。下次运行可跳过登录直接复用。', 'ok');
  return rc;
}

/* ---------------------------- 抢课循环 ---------------------------- */

function cooldownKey(course, detail) {
  return String((detail && detail.jxb_id) || course.jxb_id || course.kch || course.kch_id);
}

function isCoolingDown(key) {
  var cd = state.cooldown[key];
  return !!(cd && Date.now() < cd);
}

function markCooldown(course, ms, detail, reason) {
  vacancyProbe.setCooldownEntry(state, cooldownKey(course, detail), vacancyProbe.jitterCooldownMs(ms), reason || 'other');
}

async function doQuery(rc, kklxdm) {
  var kl = String(kklxdm || state.kklxdm);
  var tpl = params.forKklx(templates, kl);
  var all = [];
  var pageSize = 50;
  var prevFirst = '';
  for (var page = 0; page < 6; page++) {
    var p = params.buildQueryParams(tpl, kl);
    if (!cfg.keepCollegeFilter && Array.isArray(p.kkbm_id_list) && p.kkbm_id_list.length) {
      if (!state.warnedClearedCollege) {
        state.warnedClearedCollege = true;
        log('[查询] 已自动清除模板自带学院筛选 kkbm_id_list=' + JSON.stringify(p.kkbm_id_list) + '，扫描全校所有学院课程', 'info');
      }
      delete p.kkbm_id_list;
    }
    p.kspage = String(page * pageSize + 1);
    p.jspage = String((page + 1) * pageSize);
    var res = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html', p);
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

function hasTabTemplate(kl) {
  if (!templates.byKklx || !Object.keys(templates.byKklx).length) return true;
  return !!(templates.byKklx[kl] && templates.byKklx[kl].query);
}

async function scanOnce(rc) {
  if (state.querying) return [];
  state.querying = true;
  var allHitItems = [];
  try {
    // 先收集所有配置的选课类别命中课程，再跨页签按全局优先级统一排序提交
    for (var k = 0; k < state.kklxdms.length; k++) {
      var kl = state.kklxdms[k];
      if (!hasTabTemplate(kl)) {
        if (!state.warnedMissingKklx[kl]) {
          state.warnedMissingKklx[kl] = true;
          log('[查询][' + kl + '] 未采集到该类别页签模板，跳过（若该类别现已开放，请删掉 templates.json 重登采集）', 'warn');
        }
        continue;
      }
      try {
        var list = await doQuery(rc, kl);
        var prevTabCnt = state.lastTabCounts[kl];
        state.lastTabCounts[kl] = list.length;
        state.tabCounts[kl] = list.length;
        var prefix = state.kklxdms.length > 1 ? '[查询][' + kl + '] ' : '[查询] ';
        if (prevTabCnt !== list.length || state.scanCount === 0 || (state.scanCount % 6 === 0)) {
          log(prefix + '第 ' + (state.scanCount + 1) + ' 轮扫描返回 ' + list.length + ' 门课', 'dim');
        }
        var snapSig = list.length + '|' + (list[0] ? (list[0].kch || list[0].kch_id) : '') + '|' + (list[list.length - 1] ? (list[list.length - 1].kch || list[list.length - 1].kch_id) : '');
        if (state.partSnapSig[kl] !== snapSig) {
          state.partSnapSig[kl] = snapSig;
          trace('part_snapshot', {
            kl: kl,
            count: list.length,
            courses: list.map(function (item) {
              return {
                kch: item.kch,
                kch_id: item.kch_id,
                jxb_id: item.jxb_id,
                kcmc: item.kcmc,
                jxbmc: item.jxbmc,
                kcgsmc: item.kcgsmc || item.kcgs || item.zyfxmc || '',
                kklxdm: item.kklxdm,
                fxbj: item.fxbj,
                cxbj: item.cxbj,
                njdm_id: item.njdm_id,
                yxrs: item.yxrs,
                jxbrl: item.jxbrl,
                sksj: item.sksj
              };
            })
          });
        }
        for (var idx = 0; idx < list.length; idx++) {
          var c = list[idx];
          var m = matchLib.matchTargetRule(state.targets, c, state.njdm);
          if (m) allHitItems.push({ course: c, kl: kl, prio: m.index, rule: m.rule });
        }
      } catch (e) {
        if (e instanceof SessionError) throw e;
        log('[查询]' + (state.kklxdms.length > 1 ? '[' + kl + '] ' : ' ') + '失败: ' + errSummary(e), 'err');
      }
    }

    allHitItems.sort(function (a, b) {
      return a.prio - b.prio;
    });
    state.scanCount++;
    state.lastScanAt = Date.now();
    state.lastHits = allHitItems;
    if (state.dryRun) {
      state.phase = 'dry_run';
      state.phaseText = '干跑监控中 · 第 ' + state.scanCount + ' 轮扫描';
    } else if (state.serverQuotaFull) {
      var anySwapCandidate = state.autoReplaceQuota && allHitItems.some(function (h) {
        var hk = String((h.course && (h.course.kch || h.course.kch_id)) || '');
        if (!hk || state.claim[hk] || configIo.isCourseLocked(state.lockedCourses, h.course)) return false;
        var cachedDet = (h.course.jxb_id && state.detailCache[String(h.course.jxb_id)]) || state.detailByKch[hk] || null;
        return !!conflictLib.findLowestVictim(state.rawChoosed, state, h.prio, h.course, cachedDet);
      });
      state.phase = 'server_quota_full';
      state.phaseText = anySwapCandidate
        ? ('已达门次上限 · 已停轮报，仅盯盘高优空位换选 · 第 ' + state.scanCount + ' 轮')
        : ('已达教务门次上限 · 已停止轮报（退课或开启自动换选后恢复）');
    } else {
      state.phase = 'scanning';
      state.phaseText = '实跑抢课中 · 第 ' + state.scanCount + ' 轮扫描';
    }
    emitRuntimeStatus();
    if (allHitItems.length) {
      trace('scan_hits', {
        hits: allHitItems.map(function (x) {
          return { prio: x.prio, kl: x.kl, kch: x.course.kch, kcmc: x.course.kcmc, rule: x.rule && x.rule.value };
        })
      });
      var hitSig = allHitItems.map(function (x) {
        return (x.course.kch || '') + ':' + (x.course.jxb_id || '');
      }).join(',');
      if (hitSig !== state.lastHitSig || state.scanCount === 1 || (state.scanCount % 6 === 0)) {
        state.lastHitSig = hitSig;
        log('[命中] ' + allHitItems.map(function (x) {
          return '[' + x.course.kch + ']' + x.course.kcmc + (state.kklxdms.length > 1 ? '(' + x.kl + ')' : '');
        }).join(' / '), 'hit');
      }
      for (var i = 0; i < allHitItems.length; i++) {
        var hit = allHitItems[i];
        if (!state.dryRun) {
          if (isQuotaFull()) break;
          await maybeAutoSelect(rc, hit.course, hit.kl, hit.rule, hit.prio);
        } else {
          var hk = String((hit.course && (hit.course.kch || hit.course.kch_id)) || '');
          var hj = String((hit.course && hit.course.jxb_id) || '');
          var hasDet = (hj && state.detailCache[hj]) || (hk && state.detailByKch[hk]);
          if (!hasDet && !isCoolingDown(hk)) {
            try {
              await fetchJxbList(rc, hit.course, hit.kl, hit.rule);
            } catch (eDry) {
              if (eDry instanceof SessionError) throw eDry;
              if (eDry instanceof NoClassError) {
                vacancyProbe.setCooldownEntry(state, hk, 60000, 'vacancy');
                recordOutcome(hit.course, null, 'no_class', eDry.message);
              }
            }
          }
        }
      }
      emitRuntimeStatus();
    }
    return allHitItems.map(function (x) { return x.course; });
  } finally {
    state.querying = false;
  }
}

async function checkAlreadySelected(rc, course) {
  var kch = String(course.kch || course.kch_id);
  var desc = '[' + kch + '] ' + course.kcmc;
  try {
    var choosed = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', params.fetchChoosedParams(templates));
    if (Array.isArray(choosed)) {
      state.rawChoosed = choosed;
      state.choosedSynced = true;
    }
    var hitEntry = Array.isArray(choosed) && choosed.find(function (c) {
      return String(c.kch || '') === String(course.kch || '') || String(c.kch_id || '') === String(course.kch_id || '');
    });
    if (hitEntry) {
      var detailStr = ' [' + (hitEntry.jxbmc || '') + (hitEntry.sksj ? ' @ ' + hitEntry.sksj : '') + ']';
      log('[已选] ' + desc + detailStr + ' 已在你的已选课表中，无需重复抢，标记完成', 'ok');
      notify('已选课程', course.kcmc + detailStr + ' 已在已选课表中');
      state.claim[kch] = true;
      vacancyProbe.clearCooldownKeys(state, [kch, course.jxb_id]);
      markSelected(course);
      return true;
    }
  } catch (e) {
    if (e instanceof SessionError) throw e;
    log('[已选检测] 查询已选课失败（忽略，继续尝试）: ' + errSummary(e), 'warn');
  }
  return false;
}

async function probeVacancyAndWake(rc, course, kl, rule) {
  var kch = String(course.kch || course.kch_id);
  var list;
  try {
    list = await fetchJxbList(rc, course, kl, rule);
  } catch (e) {
    if (e instanceof SessionError) throw e;
    if (e instanceof NoClassError) {
      recordOutcome(course, null, 'no_class', e.message);
      return null;
    }
    log('[盯盘][' + kch + '] 详情查询异常（继续保留冷却）: ' + errSummary(e), 'dim');
    return null;
  }
  var wakeList = vacancyProbe.selectWakeCandidates(list, state, course, state.lockedCourses, Date.now());
  if (!wakeList.length) {
    if (list && list[0]) {
      var seat = vacancyProbe.getDetailSeatInfo(list[0]);
      if (seat.capacity != null && seat.enrolled != null && seat.enrolled >= seat.capacity) {
        recordOutcome(course, list[0], 'failed', notifyMod.formatSubmitFailure('-1', '', list[0]));
      }
    }
    return null;
  }
  var first = wakeList[0];
  var firstSeat = vacancyProbe.getDetailSeatInfo(first);
  vacancyProbe.clearCooldownKeys(state, [kch, course.jxb_id].concat(wakeList.map(function (d) { return d.jxb_id; })));
  log('[空位唤醒] [' + kch + '] ' + course.kcmc + ' 检测到空余名额 (' + firstSeat.enrolled + '/' + firstSeat.capacity + '人)，立即跳过冷却并触发报名！', 'ok');
  return wakeList;
}

async function maybeAutoSelect(rc, course, kklxdm, rule, targetPrio) {
  if (configIo.isCourseLocked(state.lockedCourses, course)) return;
  var kl = String(course.kklxdm || kklxdm || state.kklxdm);
  var kch = String(course.kch || course.kch_id);
  if (state.claim[kch]) return;
  var desc = '[' + kch + '] ' + course.kcmc;

  var cdInfo = vacancyProbe.inspectCourseCooldown(state, course, Date.now());

  if (state.serverQuotaFull) {
    // 一旦教务返回门次上限，彻底停掉常规轮报：
    // 1) 未开启自动换选 -> 直接停止尝试；
    // 2) 开启自动换选且优先级高于已选未锁低优课 -> 仅查详情盯盘，确认 yxzrs < jxbrl 立即先退低优再报新（失败自动报回）。
    if (!state.autoReplaceQuota) return;
    if (!state.choosedSynced) await refreshChoosedSnapshot(rc);
    var cachedSwapDet = (course.jxb_id && state.detailCache[String(course.jxb_id)]) || state.detailByKch[kch] || null;
    if (!conflictLib.findLowestVictim(state.rawChoosed, state, targetPrio, course, cachedSwapDet)) return;
    if (cdInfo.active && !cdInfo.canProbe) return;
    var swapPrefetched = await probeVacancyAndWake(rc, course, kl, rule);
    if (!swapPrefetched || !swapPrefetched.length) return;
    if (await checkAlreadySelected(rc, course)) return;
    var swapPlan = conflictLib.planQuotaSwap(state.rawChoosed, state, targetPrio, course, swapPrefetched[0]);
    if (!swapPlan.victim) {
      if (swapPlan.abortReason) log('[换选] ' + desc + ' ' + swapPlan.abortReason, 'warn');
      markCooldown(course, 60000, swapPrefetched[0], swapPlan.conflictBlocked ? 'conflict' : 'quota_limit');
      recordOutcome(course, swapPrefetched[0], swapPlan.conflictBlocked ? 'conflict' : 'quota_limit', swapPlan.abortReason || '无法换选');
      return;
    }
    state.claim[kch] = true;
    try {
      await conflictLib.resolveQuotaLimit(deps(rc, kl, targetPrio), course, swapPrefetched[0], '高优空位直换', targetPrio);
    } catch (eSwap) {
      if (eSwap instanceof SessionError) throw eSwap;
      log('[换选] ' + desc + ' 异常: ' + errSummary(eSwap), 'err');
      markCooldown(course, 15000, swapPrefetched[0], 'other');
      state.claim[kch] = false;
    }
    return;
  }

  var prefetched = null;
  if (cdInfo.active) {
    if (!cdInfo.canProbe) return;
    // 因满员或无可用班进入冷却：每轮直接探测教学班详情，发现 yxzrs < jxbrl 立即唤醒报名
    prefetched = await probeVacancyAndWake(rc, course, kl, rule);
    if (!prefetched || !prefetched.length) return;
  }

  if (await checkAlreadySelected(rc, course)) return;
  state.claim[kch] = true; // 防并发重复进入
  try {
    await selectFlow(rc, course, kl, rule, targetPrio, prefetched);
  } catch (e) {
    if (e instanceof SessionError) throw e;
    log('[选课] ' + desc + ' 异常: ' + errSummary(e), 'err');
    markCooldown(course, 5000, null, 'other');
    state.claim[kch] = false;
  }
}

async function fetchJxbList(rc, course, kklxdm, rule) {
  var kl = String(course.kklxdm || kklxdm || state.kklxdm);
  var tpl = params.forKklx(templates, kl);
  var p = params.fetchJxbParams(tpl, course, kl);
  var res = await apiPost(rc, '/xsxk/zzxkyzbjk_cxJxbWithKchZzxkYzb.html', p);
  // 服务端对"无可用可选教学班"返回 "0"（字符串）或空数组
  if (res === '0' || res === 0) throw new NoClassError('教学班详情返回"0"：该课当前无可用可选教学班');
  var rawArr = Array.isArray(res) ? res : [];
  cacheDetailList(course, rawArr);
  var arr = rawArr;
  if (!arr.length) throw new NoClassError('教学班详情为空：该课当前无可用可选教学班');
  if (rule && (rule.time || rule.rawFilter)) {
    arr = arr.filter(function (d) { return matchLib.matchDetailFilter(rule, d); });
  }
  trace('jxb_list', {
    kch: course.kch || course.kch_id,
    kl: kl,
    rawCount: rawArr.length,
    filteredCount: arr.length,
    filter: rule && rule.rawFilter ? '@' + rule.rawFilter : '',
    classes: rawArr.map(function (d) {
      return { jxb_id: d.jxb_id, hasDoJxb: !!d.do_jxb_id, sksj: d.sksj, jxdd: d.jxdd, jsxx: d.jsxx, yxzrs: d.yxzrs };
    })
  });
  if (rule && (rule.time || rule.rawFilter) && !arr.length) {
    throw new NoClassError('该课所有平行班均不符合过滤条件 @' + rule.rawFilter);
  }
  // 优先尝试与当前列表项 jxb_id 一致的教学班，其余平行班紧随其后顺延尝试
  if (course.jxb_id) {
    var targetId = String(course.jxb_id).toUpperCase();
    arr.sort(function (a, b) {
      var ma = String(a.jxb_id || '').toUpperCase() === targetId ? 0 : 1;
      var mb = String(b.jxb_id || '').toUpperCase() === targetId ? 0 : 1;
      return ma - mb;
    });
  }
  return arr;
}

async function submitSelect(rc, course, detail, kklxdm) {
  if (configIo.isCourseLocked(state.lockedCourses, course, detail)) {
    throw new Error('课程处于人工锁定状态，禁止提交选课');
  }
  var kl = String(course.kklxdm || kklxdm || state.kklxdm);
  var tpl = params.forKklx(templates, kl);
  var p = params.buildSubmitParams(tpl, course, detail, kl);
  return await apiPost(rc, '/xsxk/zzxkyzbjk_xkBcZyZzxkYzb.html', p);
}

async function selectFlow(rc, course, kklxdm, rule, targetPrio, prefetchedList) {
  var kl = String(course.kklxdm || kklxdm || state.kklxdm);
  var kchKey = String(course.kch || course.kch_id);
  var desc = '[' + (course.kch || course.kch_id) + '] ' + course.kcmc + (rule && rule.rawFilter ? ' (@' + rule.rawFilter + ')' : '');
  if (!prefetchedList) log('[选课] 开始处理: ' + desc, 'info');

  var list = prefetchedList;
  if (!list) {
    try {
      list = await fetchJxbList(rc, course, kl, rule);
    } catch (e) {
      if (e instanceof SessionError) throw e;
      if (e instanceof NoClassError) {
        log('[选课] ' + desc + '：' + e.message + '（已转入详情盯盘模式：下轮仍每轮检测空位，发现有余立即唤醒）', 'warn');
        state.claim[kchKey] = false;
        markCooldown(course, 60000, null, 'vacancy');
        recordOutcome(course, null, 'no_class', e.message);
        emitRuntimeStatus();
        return;
      }
      throw e;
    }
  }

  var nowTs = Date.now();
  var candidates = list.filter(function (d) {
    if (configIo.isCourseLocked(state.lockedCourses, course, d)) return false;
    var key = cooldownKey(course, d);
    if (!isCoolingDown(key)) return true;
    var r = (state.cooldownReason && state.cooldownReason[key]) || 'other';
    if (r === 'vacancy' && vacancyProbe.canWakeSubmitDetail(d)) {
      vacancyProbe.clearCooldownKeys(state, [key, kchKey]);
      return true;
    }
    return false;
  });
  if (!candidates.length) {
    state.claim[kchKey] = false;
    return;
  }

  for (var i = 0; i < candidates.length; i++) {
    var detail = candidates[i];
    if (!detail.do_jxb_id) {
      log('[选课] 详情无 do_jxb_id: ' + desc, 'warn');
      markCooldown(course, 15000, detail, 'vacancy');
      recordOutcome(course, detail, 'no_do_jxb', '详情无加密选课 ID');
      emitRuntimeStatus();
      continue;
    }
    if (vacancyProbe.isConfirmedFullDetail(detail)) {
      var fullSeat = vacancyProbe.getDetailSeatInfo(detail);
      log('[盯盘] ' + desc + ' [' + fullSeat.enrolled + '/' + fullSeat.capacity + '人] 当前已满，跳过无效提交并继续每轮盯盘空位', 'dim');
      markCooldown(course, 30000, detail, 'vacancy');
      recordOutcome(course, detail, 'failed', notifyMod.formatSubmitFailure('-1', '', detail));
      emitRuntimeStatus();
      continue;
    }
    var capHint = (detail.yxzrs != null || detail.jxbrl != null) ? (' [' + (detail.yxzrs != null ? detail.yxzrs : '?') + '/' + (detail.jxbrl != null ? detail.jxbrl : '?') + '人]') : '';
    log('[选课] 拿到加密ID，提交: ' + desc + capHint + ' @ ' + (detail.sksj || '') + ' ' + (detail.jxdd || ''), 'info');
    var res = await submitSelect(rc, course, detail, kl);
    var ok = await handleSubmitResult(rc, course, detail, res, kl, false, targetPrio);
    if (ok) return;
    if (i < candidates.length - 1) {
      log('[选课] 该教学班未成功，立即顺延尝试同课程下一个符合条件的平行班…', 'info');
    }
  }
  state.claim[kchKey] = false;
}

async function handleSubmitResult(rc, course, detail, res, kklxdm, noQuotaRetry, targetPrio) {
  var kl = String(course.kklxdm || kklxdm || state.kklxdm);
  var kchKey = String(course.kch || course.kch_id);
  var desc = '[' + (course.kch || course.kch_id) + '] ' + course.kcmc;
  var flag = res && (res.flag != null ? String(res.flag) : '');
  var msg = res && res.msg ? String(res.msg) : '';
  trace('submit_result', {
    kch: kchKey,
    kcmc: course.kcmc,
    kl: kl,
    jxb_id: detail && detail.jxb_id,
    sksj: detail && detail.sksj,
    flag: flag,
    msg: msg,
    res: res
  });
  if (flag === '1') {
    log('[成功] 抢课成功: ' + desc, 'ok');
    notify('抢课成功', course.kcmc + ' 已选上');
    beep();
    state.claim[kchKey] = true;
    vacancyProbe.clearCooldownKeys(state, [kchKey, course.jxb_id, detail && detail.jxb_id]);
    state.grabbed[kchKey] = {
      kch: kchKey,
      kch_id: String(course.kch_id || kchKey),
      jxb_id: String((detail && detail.jxb_id) || course.jxb_id || ''),
      kcmc: course.kcmc || (detail && detail.kcmc) || '',
      jxbmc: (detail && detail.jxbmc) || course.jxbmc || '',
      jsxx: (detail && detail.jsxx) || course.jsxx || '',
      sksj: (detail && detail.sksj) || course.sksj || '',
      jxdd: (detail && detail.jxdd) || course.jxdd || '',
      xf: (detail && detail.xf) || course.xf || ''
    };
    recordOutcome(course, detail, 'success', '抢课成功');
    markSelected(course);
    emitRuntimeStatus();
    return true;
  } else {
    var reasonText = notifyMod.formatSubmitFailure(flag, msg, detail);
    log('[失败] ' + desc + ' — ' + reasonText, 'err');
    if (/冲突/.test(msg)) {
      recordOutcome(course, detail, 'conflict', reasonText);
      await conflictLib.resolveConflict(deps(rc, kl, targetPrio), course, detail, msg);
    } else if (!noQuotaRetry && /最高选课门次|选课门数超限|学分上限/.test(msg)) {
      recordOutcome(course, detail, 'quota_limit', reasonText);
      state.serverQuotaFull = true;
      if (!state.warnedMaxLimit) {
        state.warnedMaxLimit = true;
        log('[门次上限] 已达最高选课门次/学分上限，已停止常规轮报！' + (state.autoReplaceQuota ? '（已开启自动换选：仅盯盘更高优先级空位，发现有空余立即先退低优再报新，失败会自动报回原课）' : '（可在下方手动退选旧课，或开启自动换选）'), 'warn');
      }
      await conflictLib.resolveQuotaLimit(deps(rc, kl, targetPrio), course, detail, msg, targetPrio);
    } else {
      recordOutcome(course, detail, 'failed', reasonText);
      var failReason = vacancyProbe.classifyFailureReason(flag, msg, detail);
      markCooldown(course, 30000, detail, failReason);
      state.claim[kchKey] = false;
    }
    emitRuntimeStatus();
    return !!state.claim[kchKey];
  }
}

function deps(rc, kklxdm, targetPrio) {
  var kl = String(kklxdm || state.kklxdm);
  return {
    api: {
      post: function (pathname, obj) { return apiPost(rc, pathname, obj); },
      submit: function (course, detail) { return submitSelect(rc, course, detail, kl); }
    },
    submitCourse: function (course, detail) {
      return submitSelect(rc, course, detail, String((course && course.kklxdm) || kl));
    },
    templates: params.forKklx(templates, kl),
    allTemplates: templates,
    state: state,
    log: log,
    notify: notify,
    markCooldown: markCooldown,
    onChoosedFetched: function (list) {
      if (Array.isArray(list)) {
        state.rawChoosed = list;
        state.choosedSynced = true;
        emitRuntimeStatus();
      }
    },
    onDropped: function (victim) {
      if (!victim) return;
      var vk = String(victim.kch || victim.kch_id || '');
      var vj = String(victim.jxb_id || '');
      if (Array.isArray(state.rawChoosed)) {
        state.rawChoosed = state.rawChoosed.filter(function (x) {
          if (vj && String(x.jxb_id || '') === vj) return false;
          if (!vj && vk && String(x.kch || x.kch_id || '') === vk) return false;
          return true;
        });
      }
      if (vk) delete state.grabbed[vk];
      emitRuntimeStatus();
    },
    onRollback: function (victim) {
      if (!victim) return;
      var vk = String(victim.kch || victim.kch_id || '');
      var exists = Array.isArray(state.rawChoosed) && state.rawChoosed.some(function (x) {
        return (victim.jxb_id && String(x.jxb_id || '') === String(victim.jxb_id)) || (vk && String(x.kch || x.kch_id || '') === vk);
      });
      if (!exists && Array.isArray(state.rawChoosed)) state.rawChoosed.push(victim);
      emitRuntimeStatus();
    },
    onSwapFailed: function (c, d, r, failMsg) {
      var reasonText = notifyMod.formatSubmitFailure(r && r.flag != null ? String(r.flag) : '', failMsg, d);
      recordOutcome(c, d, 'failed', reasonText);
      emitRuntimeStatus();
    },
    handleSubmitResult: function (c, d, r, noRetry) { return handleSubmitResult(rc, c, d, r, kl, noRetry, targetPrio); },
    sleep: params.sleep
  };
}

function handleSessionExpired() {
  log('== 会话已过期 ==', 'err');
  log(cfg.headless
    ? '服务器场景：请在本机重跑一次登录生成新的 ' + (cfg.stateFile || 'state.json') + ' 后传回服务器。'
    : '请重新运行本工具并手动登录（会话会自动复用已保存模板）。', 'warn');
  notify('选课工具会话过期', '需要重新登录');
  process.exitCode = 2;
}

async function runLoop(rc) {
  maybeHotReloadConfig({ force: true, quiet: true });
  var built = matchLib.buildTargets(cfg.targets || {});
  state.targets = built.list;
  state.njdm = built.njdm;
  if (!state.targets.length) {
    log('没有配置目标课程：请编辑 config.json 的 targets（kch 课程号 / jxb 教学班ID / kw 关键词，至少填一个；njdm_id 年级过滤可选）', 'err');
    process.exit(1);
  }
  log('======================================', 'info');
  log('详细诊断日志: ' + path.basename(logger.debugFile || 'grab.debug.jsonl') + '（异步写入，记录接口/课表快照供排错）', 'dim');
  trace('startup', { node: process.version, cfg: cfg, targets: state.targets, njdm: state.njdm });
  log('开始' + (state.dryRun ? '干跑' : '实跑') + '：间隔 ' + state.interval + 's | 类别 kklxdm=' + state.kklxdms.join(',') + ' | 目标 ' + state.targets.length + ' 条（按填写顺序优先）| 上限 ' + (state.maxSelect > 0 ? state.maxSelect + ' 门' : '不限') + ' | 冲突退选=' + (state.autoDropConflict ? '开' : '关') + ' | 支持改配置热重载', 'info');

  setPhase(state.dryRun ? 'dry_run' : 'scanning', state.dryRun ? '干跑监控初始化，正在同步已选课表…' : '实跑抢课初始化，正在同步已选课表…');
  try {
    await refreshChoosedSnapshot(rc);
  } catch (eInit) {
    if (eInit instanceof SessionError) return 'SESSION_EXPIRED';
  }

  while (true) {
    try {
      maybeHotReloadConfig();
      if (!state.dryRun && isQuotaFull()) {
        setPhase('quota_full', '已达到设定选课上限（' + state.maxSelect + ' 门），完成停止');
        return 'QUOTA_FULL';
      }
      state.pendingWake = false;
      await scanOnce(rc);
      if (!state.dryRun && isQuotaFull()) {
        setPhase('quota_full', '已达到设定选课上限（' + state.maxSelect + ' 门），完成停止');
        return 'QUOTA_FULL';
      }
    } catch (e) {
      if (e instanceof SessionError) {
        log('[会话] ' + e.message, 'err');
        setPhase('session_expired', '会话失效/被挤下线，正在尝试恢复…');
        return 'SESSION_EXPIRED';
      }
      log('[循环] 异常: ' + errSummary(e), 'err');
    }
    await waitNextCycle(Math.round(state.interval * 1000));
  }
}

async function main() {
  var rc = await ensureLogin();
  var reloginCount = 0;
  try {
    while (true) {
      var reason = await runLoop(rc);
      if (reason !== 'SESSION_EXPIRED') break;
      if (cfg.headless || reloginCount >= 5) {
        handleSessionExpired();
        break;
      }
      reloginCount++;
      log('[恢复] 检测到会话失效/被挤下线，正在自动重新打开登录采集（第 ' + reloginCount + '/5 次）… 请勿在其他浏览器同时登录同一账号', 'warn');
      try { await rc.dispose(); } catch (e) {}
      resetTemplates();
      await params.sleep(2000);
      rc = await doLogin(true);
    }
  } finally {
    try { await rc.dispose(); } catch (e) {}
    if (logger && logger.close) logger.close();
  }
}

if (require.main === module) {
  main().catch(function (e) {
    trace('main_fatal', { message: e.message, stack: e.stack });
    log('致命错误: ' + errSummary(e), 'err');
    if (e.stack) log(e.stack.split('\n').slice(0, 3).join(' | '), 'dim');
    if (logger && logger.close) logger.close();
    process.exit(1);
  });
}

module.exports = {
  apiHeaders: apiHeaders,
  autoFillLogin: autoFillLogin,
  launchBrowser: launchBrowser,
  closeBrowserSafe: closeBrowserSafe,
  withTimeout: withTimeout
};
