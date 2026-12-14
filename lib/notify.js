// lib/notify.js — 日志（控制台/文件/webhook）与通知
'use strict';
var fs = require('fs');
var path = require('path');
var http = require('http');
var https = require('https');

var LEVEL_COLOR = {
  info: '\x1b[36m', // cyan
  hit: '\x1b[33m',  // yellow
  ok: '\x1b[32m',   // green
  err: '\x1b[31m',  // red
  warn: '\x1b[35m', // magenta（与黄色命中区分）
  dim: '\x1b[90m'
};
var RESET = '\x1b[0m';

function beep() { try { process.stdout.write('\x07'); } catch (e) {} }

function ts() { return new Date().toLocaleString('zh-CN', { hour12: false }); }

var SECRET_KEY_RE = /^(password|passwd|pwd|mm|secret|token|cookie|cookies|webhook)$/i;
function redactSecrets(val, depth) {
  if (val == null || typeof val !== 'object') return val;
  if ((depth || 0) > 6) return '[MaxDepth]';
  if (Array.isArray(val)) return val.map(function (v) { return redactSecrets(v, (depth || 0) + 1); });
  var out = {};
  Object.keys(val).forEach(function (k) {
    if (SECRET_KEY_RE.test(k)) out[k] = val[k] ? '***' : '';
    else out[k] = redactSecrets(val[k], (depth || 0) + 1);
  });
  return out;
}

function makeLogger(cfg) {
  var logFile = path.resolve(__dirname, '..', (cfg && cfg.logFile) || 'grab.log');
  var debugFile = path.resolve(__dirname, '..', (cfg && cfg.debugLogFile) || 'grab.debug.jsonl');
  var stream = null;
  var debugStream = null;
  try {
    stream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf8' });
    stream.on('error', function () {});
  } catch (e) { stream = null; }
  try {
    debugStream = fs.createWriteStream(debugFile, { flags: 'a', encoding: 'utf8' });
    debugStream.on('error', function () {});
  } catch (e) { debugStream = null; }
  var lines = [];

  function log(msg, level) {
    level = level || 'info';
    var line = '[' + ts() + '] ' + msg;
    var color = LEVEL_COLOR[level] || '';
    console.log(color ? color + line + RESET : line);
    if (stream) { try { stream.write(line + '\n'); } catch (e) {} }
    lines.push({ t: ts(), level: level, msg: msg });
    if (lines.length > 200) lines.shift();
  }

  // 非阻塞结构化诊断日志（仅落盘到 grab.debug.jsonl，不刷屏、不阻塞主流程）
  function trace(event, data) {
    if (!debugStream) return;
    try {
      var rec = {
        t: new Date().toISOString(),
        ts: ts(),
        event: String(event || 'trace'),
        data: data === undefined ? null : redactSecrets(data, 0)
      };
      debugStream.write(JSON.stringify(rec) + '\n');
    } catch (e) {}
  }

  function notify(title, body) {
    log('[通知] ' + title + (body ? ' - ' + body : ''), 'warn');
    trace('notify', { title: title, body: body || '' });
    if (cfg && cfg.notify && cfg.notify.webhook) {
      postWebhook(cfg.notify.webhook, title, body || '');
    }
    if (cfg && cfg.notify && cfg.notify.beep) beep();
  }

  function close() {
    try { if (stream) stream.end(); } catch (e) {}
    try { if (debugStream) debugStream.end(); } catch (e) {}
  }

  return { log: log, trace: trace, notify: notify, close: close, lines: lines, debugFile: debugFile };
}

// 通用 webhook：POST JSON {title, desp}。兼容 ServerChan / PushPlus 类推送。
function postWebhook(url, title, body) {
  var lib = /^https:/.test(url) ? https : http;
  var u;
  try { u = new URL(url); } catch (e) { return; }
  var payload = JSON.stringify({ title: title, desp: body });
  var options = {
    hostname: u.hostname,
    port: u.port || (lib === https ? 443 : 80),
    path: u.pathname + u.search,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    }
  };
  var req = lib.request(options, function (res) {
    res.resume();
    res.on('end', function () {});
  });
  req.on('error', function () {});
  req.setTimeout(5000, function () { req.destroy(); });
  req.end(payload);
}

function formatErrorSummary(err) {
  var raw = String((err && err.message) || err || '').trim();
  if (!raw) return '未知网络或系统异常';
  // 去掉 Playwright 冗长多行 Call log（含请求头与 cookie 明细已在 debug log 保留）
  var first = raw.split(/\r?\nCall log:/i)[0].split(/\r?\n/)[0].trim();
  if (/Timeout\s+\d+ms\s+exceeded/i.test(first)) {
    return '请求超时（官网高峰期响应慢，将在下轮自动重试）';
  }
  if (/ECONNRESET|ERR_CONNECTION_RESET|socket hang up/i.test(first)) {
    return '连接被教务官网断开 (ECONNRESET · 高峰期波动，自动重试)';
  }
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(first)) {
    return '教务域名解析失败（本机网络或 DNS 波动，自动重连）';
  }
  if (/ERR_CONNECTION_TIMED_OUT|ETIMEDOUT/i.test(first)) {
    return '连接教务官网超时（官网拥堵或未通，自动重试）';
  }
  if (/ERR_NETWORK_CHANGED|ERR_ABORTED/i.test(first)) {
    return '网络波动或页面跳转中断，正在自动重连';
  }
  var httpMatch = first.match(/HTTP\s*(500|502|503|504|901|401)\b/i);
  if (httpMatch) {
    var st = httpMatch[1];
    if (st === '901' || st === '401') return '登录会话已失效或在其他地方登录被挤下线 (HTTP ' + st + ')';
    return '教务官网服务器异常 (HTTP ' + st + ' · 高峰期繁忙，自动重试)';
  }
  return first.replace(/^(?:page\.goto|apiRequestContext\.post):\s*/i, '');
}

function formatSubmitFailure(flag, msg, detail) {
  var raw = String(msg || '').trim();
  var fl = String(flag != null ? flag : '').trim();
  var cap = detail && detail.jxbrl != null ? String(detail.jxbrl) : '';
  var cur = detail && detail.yxzrs != null ? String(detail.yxzrs) : '';
  var capInfo = cap ? ((cur ? cur + '/' : '') + cap + '人') : '';

  // 正方常见满员编码：flag="-1", msg="0,600E0D47C98B2794E065025056B8256B,60,"
  var fullCodeMatch = raw.match(/^0,[A-Za-z0-9]+,(\d*),?$/);
  if (fullCodeMatch) {
    var limitNum = fullCodeMatch[1] || cap;
    return '该教学班名额已满（' + (limitNum ? limitNum + '人上限已选满，' : '') + '30s 后自动重试等待他人退课）';
  }
  if (/无操作权限/.test(raw)) {
    return '无操作权限（可能本类别选课尚未彻底开闸、本专业/年级限选或账号权限受限）';
  }
  if (/最高选课门次|选课门数超限|学分上限/.test(raw)) {
    return raw + '（已选满上限，可在下方退掉旧课，或开启自动换选等空位）';
  }
  if (/冲突/.test(raw)) {
    return raw + '（上课时间与已选课重叠）';
  }
  if (!raw || raw === 'undefined' || raw === 'null') {
    if (fl === '-1') {
      return '教学班名额已满或暂不可选（flag=-1' + (capInfo ? ' · ' + capInfo : '') + '）';
    }
    return '教务系统未放行本次选课（返回 flag=' + (fl || '空') + (capInfo ? ' · ' + capInfo : '') + '，无文字提示，详见 grab.debug.jsonl）';
  }
  return raw;
}

module.exports = {
  makeLogger: makeLogger,
  beep: beep,
  formatErrorSummary: formatErrorSummary,
  formatSubmitFailure: formatSubmitFailure
};
