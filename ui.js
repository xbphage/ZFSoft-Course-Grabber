// ui.js — 本地可视化配置与抢课启动面板（纯 Node 内置模块，仅监听 127.0.0.1）
'use strict';
var fs = require('fs');
var path = require('path');
var http = require('http');
var childProc = require('child_process');
var configIo = require('./lib/config_io');
var catalogImport = require('./lib/catalog_import');
var liveQuery = require('./lib/live_query');
var params = require('./lib/params');
var vacancyProbe = require('./lib/vacancy_probe');
var runtimeStatusLib = require('./lib/runtime_status');

var ROOT_DIR = __dirname;
var PUBLIC_DIR = path.join(ROOT_DIR, 'public');
var STATIC_ASSETS = {
  '/': { file: 'monitor.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'monitor.html', type: 'text/html; charset=utf-8' },
  '/monitor': { file: 'monitor.html', type: 'text/html; charset=utf-8' },
  '/monitor.html': { file: 'monitor.html', type: 'text/html; charset=utf-8' },
  '/config': { file: 'config.html', type: 'text/html; charset=utf-8' },
  '/config.html': { file: 'config.html', type: 'text/html; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/shared.js': { file: 'shared.js', type: 'application/javascript; charset=utf-8' }
};
var DEFAULT_PORT = 17888;
var MAX_LOGS = 600;

var COLOR_LEVEL = {
  '32': 'ok',
  '33': 'hit',
  '31': 'err',
  '35': 'warn',
  '36': 'info',
  '90': 'dim'
};

function parseAnsiLine(raw) {
  var s = String(raw || '').replace(/\r/g, '');
  var level = 'info';
  var m = s.match(/\x1b\[(\d+)m/);
  if (m && COLOR_LEVEL[m[1]]) level = COLOR_LEVEL[m[1]];
  var clean = s.replace(/\x1b\[[0-9;]*m/g, '');
  if (!m) {
    if (/\[成功\]|✓|🎉/.test(clean)) level = 'ok';
    else if (/\[命中\]/.test(clean)) level = 'hit';
    else if (/\[失败\]|致命错误|超时未检测/.test(clean)) level = 'err';
    else if (/\[通知\]|警告|尚未开放|等待恢复/.test(clean)) level = 'warn';
    else if (/\[查询\].*返回\s+\d+\s+门/.test(clean)) level = 'dim';
  }
  return { level: level, text: clean };
}

function makeRunner(rootDir, runnerOpts) {
  var st = {
    child: null,
    pid: null,
    exitCode: null,
    startedAt: null,
    logs: [],
    seq: 0,
    runtimeStatus: null
  };

  function pushLog(raw, forceLevel) {
    var parsed = parseAnsiLine(raw);
    if (!parsed.text) return;
    st.seq++;
    st.logs.push({
      seq: st.seq,
      level: forceLevel || parsed.level,
      text: parsed.text
    });
    if (st.logs.length > MAX_LOGS) st.logs.shift();
  }

  function attachStream(stream, bufRef, fallbackLevel) {
    stream.on('data', function (chunk) {
      bufRef.val += chunk.toString('utf8');
      var idx;
      while ((idx = bufRef.val.indexOf('\n')) > -1) {
        var line = bufRef.val.slice(0, idx);
        bufRef.val = bufRef.val.slice(idx + 1);
        pushLog(line, fallbackLevel);
      }
    });
  }

  function start() {
    if (st.child) return { ok: false, error: '抢课进程已在运行中' };
    st.exitCode = null;
    st.startedAt = new Date().toISOString();
    st.runtimeStatus = {
      phase: 'starting',
      phaseText: '正在启动抢课进程…',
      updatedAt: Date.now(),
      choosed: [],
      pollingRules: [],
      matchedCourses: []
    };
    pushLog('[控制台] 正在启动抢课主程序…', 'info');

    var child = childProc.spawn(process.execPath, [path.join(rootDir, 'grab.js')], {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    });
    st.child = child;
    st.pid = child.pid;

    var outBuf = { val: '' };
    var errBuf = { val: '' };
    attachStream(child.stdout, outBuf, null);
    attachStream(child.stderr, errBuf, 'err');

    child.on('message', function (msg) {
      if (msg && msg.type === 'runtime_status' && msg.status) {
        st.runtimeStatus = msg.status;
      }
    });

    child.on('exit', function (code, signal) {
      if (outBuf.val.trim()) pushLog(outBuf.val, null);
      if (errBuf.val.trim()) pushLog(errBuf.val, 'err');
      st.exitCode = code;
      st.child = null;
      st.pid = null;
      if (st.runtimeStatus) {
        st.runtimeStatus = Object.assign({}, st.runtimeStatus, {
          phase: st.runtimeStatus.phase === 'quota_full' || st.runtimeStatus.phase === 'session_expired'
            ? st.runtimeStatus.phase
            : 'stopped',
          phaseText: st.runtimeStatus.phase === 'quota_full'
            ? st.runtimeStatus.phaseText
            : ('已停止（' + (st.runtimeStatus.phaseText || '保留停止前快照') + '）'),
          updatedAt: Date.now()
        });
      }
      pushLog('[控制台] 抢课进程已停止（退出码 ' + code + (signal ? '，信号 ' + signal : '') + '）', code === 0 ? 'info' : 'warn');
    });

    child.on('error', function (err) {
      st.child = null;
      st.pid = null;
      pushLog('[控制台] 启动失败: ' + err.message, 'err');
    });

    return { ok: true, pid: child.pid };
  }

  function stop() {
    if (!st.child) return Promise.resolve({ ok: true, wasRunning: false });
    var child = st.child;
    var pid = child.pid;
    pushLog('[控制台] 正在停止抢课进程 (PID ' + pid + ')…', 'warn');
    return new Promise(function (resolve) {
      var done = false;
      var fallbackTimer;
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(fallbackTimer);
        resolve({ ok: true, wasRunning: true });
      }
      child.once('exit', finish);
      fallbackTimer = setTimeout(function () {
        try { child.kill('SIGKILL'); } catch (e) {}
        finish();
      }, 3000);
      if (process.platform === 'win32') {
        childProc.execFile('taskkill', ['/PID', String(pid), '/T', '/F'], function (err) {
          if (err) { try { child.kill('SIGKILL'); } catch (e2) {} }
          setTimeout(finish, 200);
        });
      } else {
        try { child.kill('SIGTERM'); } catch (e) {}
        setTimeout(function () {
          try { if (st.child) child.kill('SIGKILL'); } catch (e2) {}
          finish();
        }, 1200);
      }
    });
  }

  function snapshot(sinceSeq) {
    var since = Number(sinceSeq) || 0;
    var recent = st.logs.filter(function (item) { return item.seq > since; });
    var rt = (runnerOpts && runnerOpts.runtimeStatusProvider)
      ? runnerOpts.runtimeStatusProvider(st.runtimeStatus, st)
      : st.runtimeStatus;
    return {
      running: !!st.child,
      pid: st.pid,
      exitCode: st.exitCode,
      startedAt: st.startedAt,
      serverNow: Date.now(),
      nextSeq: st.seq,
      logs: recent,
      runtimeStatus: rt || null
    };
  }

  function notifyConfigUpdated() {
    if (!st.child) return false;
    try {
      st.child.send({ type: 'reload_config' });
      return true;
    } catch (e) {
      return false;
    }
  }

  function wakeWithVacancies(items) {
    if (!st.child) return false;
    try {
      st.child.send({ type: 'vacancy_wake', items: Array.isArray(items) ? items : [] });
      return true;
    } catch (e) {
      return false;
    }
  }

  function clearHardCooldowns() {
    if (!st.child) return false;
    try {
      st.child.send({ type: 'clear_hard_cooldowns' });
      return true;
    } catch (e) {
      return false;
    }
  }

  function syncLiveSnapshot(payload) {
    if (!st.child) return false;
    try {
      st.child.send({ type: 'live_snapshot', details: (payload && payload.details) || [] });
      return true;
    } catch (e) {
      return false;
    }
  }

  function applyConfigSnapshot(cfgObj, opts) {
    if (!st.runtimeStatus || !cfgObj) return false;
    st.runtimeStatus = runtimeStatusLib.reapplyConfigToSnapshot(st.runtimeStatus, cfgObj, opts);
    return true;
  }

  return {
    start: start,
    stop: stop,
    snapshot: snapshot,
    notifyConfigUpdated: notifyConfigUpdated,
    wakeWithVacancies: wakeWithVacancies,
    clearHardCooldowns: clearHardCooldowns,
    syncLiveSnapshot: syncLiveSnapshot,
    applyConfigSnapshot: applyConfigSnapshot,
    log: pushLog
  };
}

function sendJson(res, status, obj) {
  var body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes) {
  var limit = maxBytes || 1048576;
  return new Promise(function (resolve, reject) {
    var total = 0;
    var chunks = [];
    req.on('data', function (c) {
      total += c.length;
      if (total > limit) {
        reject(new Error('请求体过大（超过 ' + Math.round(limit / 1048576) + 'MB 限制）'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', function () {
      var str = Buffer.concat(chunks).toString('utf8').trim();
      if (!str) return resolve({});
      try { resolve(JSON.parse(str)); }
      catch (e) { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

function runtimeFilesState(rootDir, cfg) {
  var stateFile = path.join(rootDir, (cfg && cfg.stateFile) || 'state.json');
  var tplFile = path.join(rootDir, (cfg && cfg.templatesFile) || 'templates.json');
  return {
    hasState: fs.existsSync(stateFile),
    hasTemplates: fs.existsSync(tplFile)
  };
}

function readJsonSafe(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (e) { return null; }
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

function SessionError(message) { this.name = 'SessionError'; this.message = message || '会话失效'; }
SessionError.prototype = Object.create(Error.prototype);
SessionError.prototype.constructor = SessionError;

async function withSessionApi(rootDir, fn) {
  var cfg = configIo.loadEffectiveConfig(rootDir).config;
  var statePath = path.join(rootDir, cfg.stateFile || 'state.json');
  var tplPath = path.join(rootDir, cfg.templatesFile || 'templates.json');
  if (!fs.existsSync(statePath) || !fs.existsSync(tplPath)) {
    throw new Error('暂无已保存的登录会话或模板，请先启动一次抢课完成登录采集');
  }
  var templates = readJsonSafe(tplPath);
  if (!templates || !templates.ctx || (!templates.query && !templates.byKklx)) {
    throw new Error('templates.json 模板不完整，请等待抢课登录采集完成');
  }

  var playwright;
  try { playwright = require('playwright'); }
  catch (e) { throw new Error('缺少 playwright 依赖，无法发起会话请求'); }

  var base = String(cfg.base || '').replace(/\/+$/, '');
  var origin = base;
  try { origin = new URL(base).origin; } catch (e2) {}
  var headers = {
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest',
    'Origin': origin,
    'Referer': base + (cfg.indexPath || '/xsxk/zzxkyzb_cxZzxkYzbIndex.html') + '?gnmkdm=' + (cfg.gnmkdm || 'N253512')
  };
  var rc = await playwright.request.newContext({ storageState: statePath, extraHTTPHeaders: headers });
  var timeoutMs = Math.max(5000, (Number(cfg.requestTimeoutSec) || 12) * 1000);

  async function apiPost(pathname, obj) {
    var form = params.flatten(obj || {});
    var reqPath = pathname;
    if (cfg.gnmkdm && reqPath.indexOf('gnmkdm=') === -1) {
      reqPath += (reqPath.indexOf('?') > -1 ? '&' : '?') + 'gnmkdm=' + encodeURIComponent(cfg.gnmkdm);
    }
    var res, status, text, finalUrl;
    try {
      res = await rc.post(base + reqPath, { form: form, timeout: timeoutMs });
      status = res.status();
      finalUrl = typeof res.url === 'function' ? String(res.url() || '') : '';
      text = await withTimeout(res.text(), timeoutMs, '读取响应超时');
    } catch (e) {
      if (/login_slogin|kickout=/i.test(String((e && e.message) || ''))) {
        throw new SessionError('会话已跳转至登录页/被踢下线');
      }
      throw e;
    }
    if (/login_slogin|kickout=/i.test(finalUrl) || status === 901 || status === 401) {
      throw new SessionError('当前抢课会话已失效或被挤下线（HTTP ' + status + '）');
    }
    if (status < 200 || status >= 300) throw new Error('HTTP ' + status);
    var t = String(text || '').trim();
    if (t.charAt(0) === '<') throw new SessionError('收到登录页 HTML，会话已过期');
    if (!t) return null;
    try { return JSON.parse(t); } catch (e3) { return t; }
  }

  try {
    return await fn({ apiPost: apiPost, templates: templates, cfg: cfg });
  } finally {
    try { await rc.dispose(); } catch (e4) {}
  }
}

async function queryLiveCoursesFromSession(rootDir, opts) {
  return await withSessionApi(rootDir, function (ctx) {
    return liveQuery.fetchLiveCatalog({
      apiPost: ctx.apiPost,
      templates: ctx.templates,
      cfg: ctx.cfg,
      includeDetails: !(opts && opts.includeDetails === false),
      concurrency: 3
    });
  });
}

function createServer(rootDir, serverOpts) {
  rootDir = rootDir || ROOT_DIR;
  var runner = makeRunner(rootDir, serverOpts);
  var liveCache = null;
  var liveInFlight = null;
  var liveAutoCooldown = { cooldown: {}, cooldownReason: {}, serverQuotaFull: false };

  var server = http.createServer(async function (req, res) {
    var urlObj;
    try { urlObj = new URL(req.url, 'http://127.0.0.1'); }
    catch (e) { return sendJson(res, 400, { error: '无效请求地址' }); }

    var p = urlObj.pathname;
    try {
      if (req.method === 'GET' && STATIC_ASSETS[p]) {
        var asset = STATIC_ASSETS[p];
        var bodyAsset = fs.readFileSync(path.join(PUBLIC_DIR, asset.file), 'utf8');
        res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store' });
        return res.end(bodyAsset);
      }

      if (req.method === 'GET' && p === '/api/config') {
        var loaded = configIo.loadEffectiveConfig(rootDir);
        var rt = runtimeFilesState(rootDir, loaded.config);
        return sendJson(res, 200, {
          exists: loaded.exists,
          parseError: loaded.parseError,
          config: loaded.config,
          hasState: rt.hasState,
          hasTemplates: rt.hasTemplates
        });
      }

      if (req.method === 'POST' && p === '/api/config') {
        var body = await readJsonBody(req);
        var current = configIo.loadEffectiveConfig(rootDir).config;
        var checked = configIo.normalizeAndValidate(body, current);
        if (checked.error) return sendJson(res, 400, { error: checked.error });
        configIo.saveConfigFile(rootDir, checked.config);
        liveAutoCooldown.cooldown = {};
        liveAutoCooldown.cooldownReason = {};
        liveAutoCooldown.serverQuotaFull = false;
        if (liveCache && Array.isArray(liveCache.items)) {
          vacancyProbe.matchOpenItemsToTargets(liveCache.items, checked.config);
        }
        var hotReloaded = runner.notifyConfigUpdated();
        runner.applyConfigSnapshot(checked.config, { resetCooldowns: true });
        var rtAfter = runtimeFilesState(rootDir, checked.config);
        return sendJson(res, 200, {
          ok: true,
          hotReloaded: hotReloaded,
          config: checked.config,
          targetsCount: checked.targetsCount,
          hasState: rtAfter.hasState,
          hasTemplates: rtAfter.hasTemplates
        });
      }

      if (req.method === 'POST' && p === '/api/strategy') {
        var stBody = await readJsonBody(req);
        var curSt = configIo.loadEffectiveConfig(rootDir).config;
        var nextSt = Object.assign({}, curSt);
        if (stBody.dryRun !== undefined) nextSt.dryRun = !!stBody.dryRun;
        if (stBody.autoReplaceQuota !== undefined) nextSt.autoReplaceQuota = !!stBody.autoReplaceQuota;
        if (stBody.autoDropConflict !== undefined) nextSt.autoDropConflict = !!stBody.autoDropConflict;
        var chkSt = configIo.normalizeAndValidate(nextSt, curSt);
        if (chkSt.error) return sendJson(res, 400, { error: chkSt.error });
        configIo.saveConfigFile(rootDir, chkSt.config);
        liveAutoCooldown.cooldown = {};
        liveAutoCooldown.cooldownReason = {};
        liveAutoCooldown.serverQuotaFull = false;
        var hotSt = runner.notifyConfigUpdated();
        runner.applyConfigSnapshot(chkSt.config, { resetCooldowns: true });
        runner.log('[控制台] 策略已更新（' + (chkSt.config.dryRun ? '干跑' : '实跑') + ' | 上限自动换选=' + (chkSt.config.autoReplaceQuota ? '开' : '关') + ' | 冲突退选=' + (chkSt.config.autoDropConflict ? '开' : '关') + '）', 'info');
        return sendJson(res, 200, { ok: true, config: chkSt.config, hotReloaded: hotSt });
      }

      if (req.method === 'POST' && p === '/api/targets/add') {
        var addBody = await readJsonBody(req);
        var curAdd = configIo.loadEffectiveConfig(rootDir).config;
        var addRes = configIo.addTargetEntry(curAdd, addBody || {});
        if (addRes.error) return sendJson(res, 400, { error: addRes.error });
        configIo.saveConfigFile(rootDir, addRes.config);
        liveAutoCooldown.cooldown = {};
        liveAutoCooldown.cooldownReason = {};
        liveAutoCooldown.serverQuotaFull = false;
        if (liveCache && Array.isArray(liveCache.items)) {
          vacancyProbe.matchOpenItemsToTargets(liveCache.items, addRes.config);
        }
        var hotAdd = runner.notifyConfigUpdated();
        runner.applyConfigSnapshot(addRes.config, { resetCooldowns: true });
        runner.log('[控制台] 已加入目标列表: ' + addRes.token + (hotAdd ? '（已热重载）' : ''), 'ok');
        return sendJson(res, 200, { ok: true, token: addRes.token, alreadyExists: !!addRes.alreadyExists, config: addRes.config, hotReloaded: hotAdd });
      }

      if (req.method === 'POST' && p === '/api/targets/promote') {
        var promBody = await readJsonBody(req);
        var curProm = configIo.loadEffectiveConfig(rootDir).config;
        var promRes = configIo.promoteTargetRule(curProm, promBody || {});
        if (promRes.error) return sendJson(res, 400, { error: promRes.error });
        configIo.saveConfigFile(rootDir, promRes.config);
        liveAutoCooldown.cooldown = {};
        liveAutoCooldown.cooldownReason = {};
        liveAutoCooldown.serverQuotaFull = false;
        if (liveCache && Array.isArray(liveCache.items)) {
          vacancyProbe.matchOpenItemsToTargets(liveCache.items, promRes.config);
        }
        var hotProm = runner.notifyConfigUpdated();
        runner.applyConfigSnapshot(promRes.config, { resetCooldowns: true });
        runner.log('[控制台] 已调整规则顺位（' + ((promBody && promBody.mode === 'top') ? '置顶' : '上移') + '）: ' + ((promBody && promBody.ruleValue) || '') + (hotProm ? '（已热重载）' : ''), 'info');
        return sendJson(res, 200, { ok: true, config: promRes.config, hotReloaded: hotProm });
      }

      if (req.method === 'GET' && p === '/api/status') {
        var loadedCfg = configIo.loadEffectiveConfig(rootDir).config;
        var snap = runner.snapshot(urlObj.searchParams.get('since'));
        var rtStatus = runtimeFilesState(rootDir, loadedCfg);
        snap.hasState = rtStatus.hasState;
        snap.hasTemplates = rtStatus.hasTemplates;
        snap.lockedCourses = configIo.normalizeLockedCourses(loadedCfg.lockedCourses);
        return sendJson(res, 200, snap);
      }

      if (req.method === 'POST' && p === '/api/start') {
        var startBody = await readJsonBody(req);
        var existing = configIo.loadEffectiveConfig(rootDir).config;
        if (startBody && Object.keys(startBody).length) {
          var v = configIo.normalizeAndValidate(startBody, existing);
          if (v.error) return sendJson(res, 400, { error: v.error });
          if (configIo.isPlaceholderBase(v.config.base)) return sendJson(res, 400, { error: '请先将教务系统地址 (base) 修改为你所在学校的真实正方教务网址（当前仍为示例地址）' });
          if (!v.targetsCount) return sendJson(res, 400, { error: '请至少填写一个目标课程（课程号 / 教学班 ID / 关键词）' });
          configIo.saveConfigFile(rootDir, v.config);
        } else {
          var v2 = configIo.normalizeAndValidate(existing, existing);
          if (v2.error) return sendJson(res, 400, { error: v2.error });
          if (configIo.isPlaceholderBase(v2.config.base)) return sendJson(res, 400, { error: '请先在配置页将教务系统地址 (base) 修改为你所在学校的真实正方教务网址（当前仍为示例地址）' });
          if (!v2.targetsCount) return sendJson(res, 400, { error: '请至少填写一个目标课程（课程号 / 教学班 ID / 关键词）' });
        }
        var started = runner.start();
        if (!started.ok) return sendJson(res, 409, { error: started.error });
        return sendJson(res, 200, started);
      }

      if (req.method === 'POST' && p === '/api/stop') {
        var stopped = await runner.stop();
        return sendJson(res, 200, stopped);
      }

      if (req.method === 'GET' && p === '/api/live-courses') {
        return sendJson(res, 200, liveCache || { empty: true, items: [], choosed: [] });
      }

      if (req.method === 'POST' && p === '/api/choosed-courses') {
        try {
          var chData = (serverOpts && serverOpts.choosedFetcher)
            ? await serverOpts.choosedFetcher(rootDir)
            : await withSessionApi(rootDir, function (ctx) {
              return liveQuery.fetchChoosedOnly({ apiPost: ctx.apiPost, templates: ctx.templates });
            });
          if (liveCache) liveCache.choosed = chData.choosed || [];
          return sendJson(res, 200, { ok: true, fetchedAt: chData.fetchedAt, choosed: chData.choosed || [] });
        } catch (errCh) {
          var codeCh = (errCh && errCh.name === 'SessionError') ? 401 : 400;
          return sendJson(res, codeCh, { error: errCh.message || '查询已选课程失败' });
        }
      }

      if (req.method === 'POST' && p === '/api/drop-course') {
        var dropBody = await readJsonBody(req);
        var dropCode = String((dropBody && (dropBody.kch || dropBody.kch_id)) || '').trim();
        var dropName = String((dropBody && dropBody.kcmc) || dropCode);
        var cfgDropNow = configIo.loadEffectiveConfig(rootDir).config;
        if (configIo.isCourseLocked(cfgDropNow.lockedCourses, dropBody || {})) {
          runner.log('[控制台] 已拦截对人工锁定课程的退选操作: [' + dropCode + '] ' + dropName, 'warn');
          return sendJson(res, 403, { error: '该课程已人工锁定，禁止退选！请先人工解除锁定后再试。' });
        }
        var expectedConfirm = dropCode ? ('退选 ' + dropCode) : '确认退选';
        var typedConfirm = String((dropBody && dropBody.confirmText) || '').trim();
        if (typedConfirm !== expectedConfirm) {
          return sendJson(res, 400, { error: '安全校验未通过：需先经过多次确认并手动输入「' + expectedConfirm + '」后才允许退选。' });
        }
        try {
          if (serverOpts && serverOpts.dropHandler) {
            await serverOpts.dropHandler(rootDir, dropBody || {});
          } else {
            await withSessionApi(rootDir, function (ctx) {
              return liveQuery.dropChoosedCourse({ apiPost: ctx.apiPost, templates: ctx.templates, item: dropBody || {} });
            });
          }
          var refreshed = (serverOpts && serverOpts.choosedFetcher)
            ? await serverOpts.choosedFetcher(rootDir)
            : await withSessionApi(rootDir, function (ctx) {
              return liveQuery.fetchChoosedOnly({ apiPost: ctx.apiPost, templates: ctx.templates });
            });
          if (liveCache) {
            liveCache.choosed = refreshed.choosed || [];
            if (Array.isArray(liveCache.items)) liveQuery.annotateConflictsWithChoosed(liveCache.items, liveCache.choosed);
          }
          liveAutoCooldown.cooldown = {};
          liveAutoCooldown.cooldownReason = {};
          liveAutoCooldown.serverQuotaFull = false;
          runner.clearHardCooldowns();
          runner.log('[控制台] 已人工退选课程: [' + dropCode + '] ' + dropName + '（已通过三次确认及手输口令校验）', 'warn');
          return sendJson(res, 200, { ok: true, choosed: refreshed.choosed || [] });
        } catch (errDrop) {
          runner.log('[控制台] 人工退选失败 [' + dropCode + '] ' + dropName + ' — ' + (errDrop.message || '未知原因'), 'err');
          var codeDrop = (errDrop && errDrop.name === 'SessionError') ? 401 : 400;
          return sendJson(res, codeDrop, { error: errDrop.message || '退选失败' });
        }
      }

      if (req.method === 'POST' && p === '/api/course-lock') {
        var lockBody = await readJsonBody(req);
        var lockItem = (lockBody && lockBody.item) || lockBody || {};
        var shouldLock = !(lockBody && lockBody.locked === false);
        var curForLock = configIo.loadEffectiveConfig(rootDir).config;
        var nextLocked = configIo.upsertLockedCourse(curForLock.lockedCourses, lockItem, shouldLock);
        var nextCfgLock = Object.assign({}, curForLock, { lockedCourses: nextLocked });
        configIo.saveConfigFile(rootDir, nextCfgLock);
        if (!shouldLock) {
          liveAutoCooldown.cooldown = {};
          liveAutoCooldown.cooldownReason = {};
          liveAutoCooldown.serverQuotaFull = false;
          runner.clearHardCooldowns();
        }
        runner.notifyConfigUpdated();
        runner.applyConfigSnapshot(nextCfgLock, { resetCooldowns: !shouldLock });
        runner.log('[控制台] 已人工' + (shouldLock ? '锁定' : '解除锁定') + '课程: [' + (lockItem.kch || lockItem.kch_id || '') + '] ' + (lockItem.kcmc || ''), 'info');
        return sendJson(res, 200, { ok: true, locked: shouldLock, lockedCourses: nextLocked, config: nextCfgLock });
      }

      if (req.method === 'POST' && p === '/api/manual-select') {
        var manBody = await readJsonBody(req);
        var manItem = (manBody && manBody.item) || manBody || {};
        var curForMan = configIo.loadEffectiveConfig(rootDir).config;
        if (configIo.isCourseLocked(curForMan.lockedCourses, manItem)) {
          runner.log('[控制台] 已拦截对锁定课程的人工选课请求: [' + (manItem.kch || '') + '] ' + (manItem.kcmc || ''), 'warn');
          return sendJson(res, 403, { error: '该课程已处于人工锁定状态，禁止再次选课！如需操作请先人工解除锁定。' });
        }
        try {
          var selRes = (serverOpts && serverOpts.manualSelectHandler)
            ? await serverOpts.manualSelectHandler(rootDir, manItem)
            : await withSessionApi(rootDir, function (ctx) {
              return liveQuery.manualSelectCourse({ apiPost: ctx.apiPost, templates: ctx.templates, cfg: ctx.cfg, item: manItem });
            });
          var det = (selRes && selRes.detail) || {};
          var lockEntry = {
            kch: String(manItem.kch || det.kch || ''),
            kch_id: String(manItem.kch_id || det.kch_id || ''),
            jxb_id: String(det.jxb_id || manItem.jxb_id || ''),
            kcmc: String(manItem.kcmc || det.kcmc || ''),
            jxbmc: String(det.jxbmc || manItem.jxbmc || ''),
            teacher: String(manItem.teacher || (det.jsxx ? liveQuery.formatTeacher(det.jsxx) : '') || ''),
            timeText: String(det.sksj || manItem.timeText || ''),
            location: String(det.jxdd || manItem.location || ''),
            kl: String(manItem.kl || manItem.kklxdm || ''),
            reason: 'manual_select'
          };
          var updatedLocked = configIo.upsertLockedCourse(curForMan.lockedCourses, lockEntry, true);
          var nextCfgMan = Object.assign({}, curForMan, { lockedCourses: updatedLocked });
          configIo.saveConfigFile(rootDir, nextCfgMan);
          runner.notifyConfigUpdated();
          runner.applyConfigSnapshot(nextCfgMan, { resetCooldowns: false });
          if (liveCache) {
            if (Array.isArray(selRes && selRes.choosed)) liveCache.choosed = selRes.choosed;
            var selKch = lockEntry.kch;
            var selJxb = lockEntry.jxb_id;
            (liveCache.items || []).forEach(function (it) {
              if ((selJxb && String(it.jxb_id || '') === selJxb) || (!selJxb && selKch && String(it.kch || '') === selKch)) {
                it.selectState = 'exact';
                it.alreadySelected = true;
              } else if (selKch && String(it.kch || '') === selKch) {
                it.selectState = 'other_class';
                it.alreadySelected = false;
              }
            });
            liveQuery.annotateConflictsWithChoosed(liveCache.items, liveCache.choosed);
          }
          runner.log('[控制台] 人工选课成功并已自动锁定: [' + lockEntry.kch + '] ' + lockEntry.kcmc, 'ok');
          return sendJson(res, 200, {
            ok: true,
            locked: true,
            lockedCourses: updatedLocked,
            choosed: (selRes && selRes.choosed) || (liveCache && liveCache.choosed) || [],
            config: nextCfgMan
          });
        } catch (errMan) {
          var codeMan = (errMan && errMan.name === 'SessionError') ? 401 : 400;
          return sendJson(res, codeMan, { error: errMan.message || '人工选课失败' });
        }
      }

      if (req.method === 'POST' && p === '/api/live-courses') {
        var liveBody = await readJsonBody(req);
        if (liveInFlight) {
          return sendJson(res, 429, { error: '正在拉取实时余量，请稍等几秒再试' });
        }
        var fetcher = (serverOpts && serverOpts.liveFetcher)
          ? function () { return serverOpts.liveFetcher(rootDir, liveBody || {}); }
          : function () { return queryLiveCoursesFromSession(rootDir, liveBody || {}); };
        liveInFlight = fetcher();
        try {
          var liveData = await liveInFlight;
          var rawDetSync = liveData.rawDetails;
          delete liveData.rawDetails;
          var curCfgLive = configIo.loadEffectiveConfig(rootDir).config;
          var matchInfo = vacancyProbe.matchOpenItemsToTargets(liveData.items, curCfgLive);
          var openTargets = matchInfo.matchedOpenTargets;
          liveData.matchedOpenCount = openTargets.length;

          var rtSnapPre = runner.snapshot(0);
          if (rtSnapPre.running && Array.isArray(rawDetSync) && rawDetSync.length) {
            runner.syncLiveSnapshot({ details: rawDetSync });
          }

          if (openTargets.length && !curCfgLive.dryRun) {
            var rtSnap = rtSnapPre;
            if (rtSnap.running) {
              var rtObj = rtSnap.runtimeStatus || {};
              var rtMatched = rtObj.matchedCourses || [];
              var nowWake = Date.now();
              var wakeList = openTargets.filter(function (it) {
                var hitRt = rtMatched.find(function (m) {
                  return (it.jxb_id && m.jxb_id === it.jxb_id) || (it.kch && m.kch === it.kch);
                });
                if (hitRt && hitRt.actionState === 'quota_stopped') return false;
                if (rtObj.serverQuotaFull && !rtObj.autoReplaceQuota) return false;
                if (hitRt && hitRt.cooldownUntil > nowWake && hitRt.cooldownReason && hitRt.cooldownReason !== 'vacancy') {
                  return false;
                }
                return true;
              });
              if (wakeList.length) {
                runner.wakeWithVacancies(wakeList);
                var wakeNames = wakeList.slice(0, 3).map(function (x) { return '[' + x.kch + ']' + (x.kcmc || ''); }).join('、');
                runner.log('[当前空余] 发现空余目标课（' + wakeNames + '），已立即通知抢课进程清除冷却并报名', 'ok');
                liveData.autoAction = { mode: 'woke_grabber', count: wakeList.length, courses: wakeList.map(function (x) { return x.kcmc || x.kch; }) };
              }
            } else if (liveBody && liveBody.autoSelectTargets) {
              var autoRes = (serverOpts && serverOpts.autoSelector)
                ? await serverOpts.autoSelector(rootDir, { cfg: curCfgLive, matchedOpenTargets: openTargets, choosed: liveData.choosed || [], cooldownState: liveAutoCooldown })
                : await withSessionApi(rootDir, function (ctx) {
                  return liveQuery.autoSelectMatchedTargets({
                    apiPost: ctx.apiPost,
                    templates: ctx.templates,
                    cfg: curCfgLive,
                    matchedOpenTargets: openTargets,
                    choosed: liveData.choosed || [],
                    cooldownState: liveAutoCooldown,
                    log: function (m, lv) { runner.log(m, lv); }
                  });
                });
              if (autoRes && Array.isArray(autoRes.choosed)) {
                liveData.choosed = autoRes.choosed;
              }
              if (autoRes && Array.isArray(autoRes.selected) && autoRes.selected.length) {
                var selIdx = liveQuery.buildChoosedIndex(liveData.choosed);
                (liveData.items || []).forEach(function (x) {
                  x.selectState = liveQuery.resolveSelectState(x.kch, x.kch_id, x.jxb_id, x.jxbmc, selIdx);
                  x.alreadySelected = x.selectState === 'exact' || x.selectState === 'course';
                });
                liveQuery.annotateConflictsWithChoosed(liveData.items, liveData.choosed);
                vacancyProbe.matchOpenItemsToTargets(liveData.items, curCfgLive);
                liveData.autoAction = {
                  mode: 'direct_selected',
                  count: autoRes.selected.length,
                  selected: autoRes.selected
                };
              }
            }
          }

          liveData.ok = true;
          liveCache = liveData;
          return sendJson(res, 200, liveData);
        } catch (err) {
          var code = (err && err.name === 'SessionError') ? 401 : 400;
          return sendJson(res, code, { error: err.message || '查询实时课表失败' });
        } finally {
          liveInFlight = null;
        }
      }

      if (req.method === 'POST' && p === '/api/import-courses') {
        var impBody = await readJsonBody(req, 20 * 1024 * 1024);
        var fileList = Array.isArray(impBody && impBody.files)
          ? impBody.files
          : (impBody && impBody.filename && impBody.dataBase64 ? [{ filename: impBody.filename, dataBase64: impBody.dataBase64 }] : []);
        if (!fileList.length) {
          return sendJson(res, 400, { error: '请选择要导入的 .xlsx 或 .zip 课表文件' });
        }
        var mergedItems = [];
        var parsedFiles = [];
        var skippedFiles = [];
        var parseErrors = [];
        fileList.forEach(function (f) {
          var fname = String((f && f.filename) || '');
          var b64 = String((f && f.dataBase64) || '');
          if (!fname || !b64) return;
          var comma = b64.indexOf(',');
          if (b64.indexOf('data:') === 0 && comma > -1) b64 = b64.slice(comma + 1);
          try {
            var resOne = catalogImport.parseUploadedCatalog(fname, Buffer.from(b64, 'base64'));
            mergedItems = mergedItems.concat(resOne.items);
            parsedFiles = parsedFiles.concat(resOne.parsedFiles);
            skippedFiles = skippedFiles.concat(resOne.skippedFiles);
          } catch (err) {
            parseErrors.push(fname + ': ' + (err.message || '解析失败'));
          }
        });
        if (!mergedItems.length) {
          return sendJson(res, 400, { error: parseErrors[0] || '未能解析出任何可选课程' });
        }
        return sendJson(res, 200, {
          ok: true,
          count: mergedItems.length,
          items: mergedItems,
          parsedFiles: parsedFiles,
          skippedFiles: skippedFiles,
          warnings: parseErrors
        });
      }

      if (req.method === 'POST' && p === '/api/clear-session') {
        if (runner.snapshot(0).running) {
          return sendJson(res, 409, { error: '请先停止运行再清理会话缓存' });
        }
        var cfgNow = configIo.loadEffectiveConfig(rootDir).config;
        var removed = [];
        [cfgNow.stateFile || 'state.json', cfgNow.templatesFile || 'templates.json'].forEach(function (f) {
          var full = path.join(rootDir, f);
          if (fs.existsSync(full)) {
            fs.unlinkSync(full);
            removed.push(f);
          }
        });
        return sendJson(res, 200, { ok: true, removed: removed });
      }

      return sendJson(res, 404, { error: '未找到接口' });
    } catch (e) {
      return sendJson(res, 500, { error: e.message || '服务器异常' });
    }
  });

  server.runner = runner;
  return server;
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      childProc.spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      childProc.spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      childProc.spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (e) {}
}

function listenLocal(server, preferredPort) {
  return new Promise(function (resolve, reject) {
    server.once('error', function (err) {
      if (err.code === 'EADDRINUSE' && preferredPort !== 0) {
        server.listen(0, '127.0.0.1', function () { resolve(server.address().port); });
      } else {
        reject(err);
      }
    });
    server.listen(preferredPort, '127.0.0.1', function () {
      resolve(server.address().port);
    });
  });
}

if (require.main === module) {
  var server = createServer(ROOT_DIR);
  var noOpen = process.argv.indexOf('--no-open') > -1;
  listenLocal(server, DEFAULT_PORT).then(function (port) {
    var bootCfg = configIo.loadEffectiveConfig(ROOT_DIR);
    var bootVal = configIo.normalizeAndValidate(bootCfg.config, bootCfg.config);
    var startPath = (bootCfg.exists && bootVal.targetsCount > 0) ? '/monitor' : '/config';
    var url = 'http://127.0.0.1:' + port + startPath;
    console.log('==============================================');
    console.log('  可视化配置与抢课控制台已启动:');
    console.log('  监控页: http://127.0.0.1:' + port + '/monitor');
    console.log('  配置页: http://127.0.0.1:' + port + '/config');
    console.log('  仅本机可访问 (127.0.0.1)，关闭本窗口将停止控制台');
    console.log('==============================================');
    if (!noOpen) openBrowser(url);
  }).catch(function (err) {
    console.error('控制台启动失败:', err.message);
    process.exit(1);
  });

  function shutdown() {
    server.runner.stop().then(function () { process.exit(0); });
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createServer: createServer,
  listenLocal: listenLocal,
  parseAnsiLine: parseAnsiLine
};
