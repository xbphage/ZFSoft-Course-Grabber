// public/shared.js — 监控页与配置页共用的接口请求、锁课管控、状态与已选表格工具
(function (global) {
  'use strict';

  function $(id) { return document.getElementById(id); }

  function splitList(v) {
    if (Array.isArray(v)) return v.map(function (s) { return String(s).trim(); }).filter(Boolean);
    return String(v || '').split(/[,，\r\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  function toast(msg, kind) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(el._timer);
    el._timer = setTimeout(function () { el.className = 'toast'; }, 2800);
  }

  async function api(url, method, data) {
    var opts = { method: method || 'GET', headers: {} };
    if (data !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(data);
    }
    var res = await fetch(url, opts);
    var json = await res.json();
    if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
    return json;
  }

  function mkTag(text, cls, title) {
    var sp = document.createElement('span');
    sp.className = 'tag ' + (cls || 'tag-mute');
    sp.textContent = text;
    if (title) sp.title = title;
    return sp;
  }

  function fmtClock(ts) {
    if (!ts) return '';
    try { return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }); }
    catch (e) { return ''; }
  }

  function itemStableKey(it) {
    return String(it.kl || it.kklxdm || '10') + '|' + String(it.jxb_id || (String(it.kch || '') + '|' + String(it.jxbmc || '')));
  }

  function isCourseLocked(lockedList, item) {
    var list = Array.isArray(lockedList) ? lockedList : [];
    if (!list.length || !item) return false;
    var kch = String(item.kch || '').trim();
    var kchId = String(item.kch_id || '').trim();
    var jxbId = String(item.jxb_id || '').trim().toUpperCase();
    return list.some(function (l) {
      if (!l) return false;
      var lj = String(l.jxb_id || '').trim().toUpperCase();
      var lk = String(l.kch || '').trim();
      var lki = String(l.kch_id || '').trim();
      if (lj && jxbId && lj === jxbId) return true;
      if (lk && ((kch && lk === kch) || (kchId && lk === kchId))) return true;
      if (lki && ((kch && lki === kch) || (kchId && lki === kchId))) return true;
      return false;
    });
  }

  function updateRuntimePills(st) {
    var running = !!(st && st.running);
    if ($('runPill')) {
      $('runPill').className = 'pill ' + (running ? 'run' : '');
      $('runText').textContent = running ? ('运行中 (PID ' + st.pid + ')') : '未运行';
    }
    if ($('btnStart')) $('btnStart').disabled = running;
    if ($('btnStop')) $('btnStop').disabled = !running;
    if ($('btnClearSession')) $('btnClearSession').disabled = running || (!st.hasState && !st.hasTemplates);
    if ($('statePill')) {
      $('statePill').className = 'pill ' + (st.hasState ? 'ok' : '');
      $('stateText').textContent = st.hasState ? '会话: 已保存' : '会话: 未登录';
    }
    if ($('tplPill')) {
      $('tplPill').className = 'pill ' + (st.hasTemplates ? 'ok' : '');
      $('tplText').textContent = st.hasTemplates ? '模板: 已就绪' : '模板: 未采集';
    }
  }

  async function toggleCourseLock(stateObj, item, shouldLock, btn, onChanged) {
    if (!shouldLock) {
      if (!confirm('确定要人工解除 [' + item.kch + '] ' + (item.kcmc || '') + ' 的锁定吗？解锁后将恢复允许退选和选课。')) return;
    }
    var oldTxt = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = shouldLock ? '锁定中…' : '解锁中…'; }
    try {
      var res = await api('/api/course-lock', 'POST', { item: item, locked: !!shouldLock });
      stateObj.lockedCourses = res.lockedCourses || [];
      if (typeof onChanged === 'function') onChanged(res);
      toast((shouldLock ? '已人工锁定 [' : '已解除锁定 [') + item.kch + '] ' + (item.kcmc || ''), 'ok');
    } catch (e) {
      toast(e.message, 'err');
      if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
    }
  }

  async function manualSelectCourse(stateObj, item, btn, onChanged) {
    if (isCourseLocked(stateObj.lockedCourses, item)) {
      toast('该课程已人工锁定，禁止选课，请先人工解除锁定', 'err');
      return;
    }
    var oldTxt = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '选课中…'; }
    try {
      var res = await api('/api/manual-select', 'POST', { item: item });
      stateObj.lockedCourses = res.lockedCourses || [];
      if (Array.isArray(res.choosed)) {
        stateObj.choosed = res.choosed;
        stateObj.choosedLoaded = true;
      }
      var targetKch = String(item.kch || '');
      var targetJxb = String(item.jxb_id || '');
      (stateObj.items || []).forEach(function (x) {
        if ((targetJxb && String(x.jxb_id || '') === targetJxb) || (!targetJxb && targetKch && String(x.kch || '') === targetKch)) {
          x.selectState = 'exact';
          x.alreadySelected = true;
          if (x.capacity != null && x.enrolled != null && x.enrolled < x.capacity) {
            x.enrolled = x.enrolled + 1;
            x.remaining = Math.max(0, x.capacity - x.enrolled);
            x.status = x.remaining > 0 ? 'open' : 'full';
          }
        } else if (targetKch && String(x.kch || '') === targetKch) {
          x.selectState = 'other_class';
          x.alreadySelected = false;
        }
      });
      if (typeof onChanged === 'function') onChanged(res);
      toast('已选上 [' + item.kch + '] ' + item.kcmc + ' 并自动锁定', 'ok');
    } catch (e) {
      toast(e.message, 'err');
      if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
    }
  }

  function openDropConfirmModal(c) {
    return new Promise(function (resolve) {
      var prev = $('dropConfirmOverlay');
      if (prev && prev.parentNode) prev.parentNode.removeChild(prev);

      var code = String(c.kch || c.kch_id || '').trim();
      var expected = code ? ('退选 ' + code) : '确认退选';

      var overlay = document.createElement('div');
      overlay.id = 'dropConfirmOverlay';
      overlay.className = 'modal-overlay';

      var card = document.createElement('div');
      card.className = 'modal-card';

      var title = document.createElement('h3');
      title.className = 'modal-title';
      title.textContent = '⚠️ 高危操作：多次确认退选课程';
      card.appendChild(title);

      var infoBox = document.createElement('div');
      infoBox.className = 'modal-course-box';
      var line1 = document.createElement('div');
      line1.style.fontWeight = '700';
      line1.textContent = '[' + code + '] ' + (c.kcmc || '') + (c.jxbmc ? '（' + c.jxbmc + '）' : '');
      infoBox.appendChild(line1);
      var details = [
        c.teacher ? ('任课教师: ' + c.teacher) : '',
        c.timeText || '无固定时间',
        c.location || ''
      ].filter(Boolean).join(' · ');
      var line2 = document.createElement('div');
      line2.className = 'hint';
      line2.style.marginTop = '4px';
      line2.textContent = details;
      infoBox.appendChild(line2);
      var warnLine = document.createElement('div');
      warnLine.style.color = '#b91c1c';
      warnLine.style.fontSize = '12px';
      warnLine.style.marginTop = '6px';
      warnLine.textContent = '退选后不可撤销，释放的名额可能瞬间被他人抢走！若只想防止误退，请取消并改点「🔒 锁定」。';
      infoBox.appendChild(warnLine);
      card.appendChild(infoBox);

      var step1Div = document.createElement('div');
      step1Div.id = 'dropStep1Box';
      var btnStep1 = document.createElement('button');
      btnStep1.id = 'dropStep1Btn';
      btnStep1.type = 'button';
      btnStep1.className = 'btn-danger';
      btnStep1.style.width = '100%';
      btnStep1.textContent = '第 1 次确认：我已核对课程名称与教师，继续 (1/3)';
      step1Div.appendChild(btnStep1);
      card.appendChild(step1Div);

      var step2Div = document.createElement('div');
      step2Div.id = 'dropStep2Box';
      step2Div.className = 'modal-step hidden';
      var lbl2 = document.createElement('label');
      lbl2.setAttribute('for', 'dropConfirmInput');
      lbl2.textContent = '第 2 次确认：请输入「' + expected + '」（可复制粘贴以加快确认）';
      step2Div.appendChild(lbl2);
      var inp = document.createElement('input');
      inp.id = 'dropConfirmInput';
      inp.type = 'text';
      inp.autocomplete = 'off';
      inp.style.marginTop = '6px';
      inp.placeholder = '请输入或粘贴：' + expected;
      step2Div.appendChild(inp);
      var btnStep2 = document.createElement('button');
      btnStep2.id = 'dropStep2Btn';
      btnStep2.type = 'button';
      btnStep2.className = 'btn-danger';
      btnStep2.disabled = true;
      btnStep2.style.width = '100%';
      btnStep2.style.marginTop = '8px';
      btnStep2.textContent = '第 2 次确认：验证口令 (2/3)';
      step2Div.appendChild(btnStep2);
      card.appendChild(step2Div);

      var step3Div = document.createElement('div');
      step3Div.id = 'dropStep3Box';
      step3Div.className = 'modal-step hidden';
      var tip3 = document.createElement('div');
      tip3.style.fontSize = '12px';
      tip3.style.color = '#991b1b';
      tip3.style.fontWeight = '700';
      tip3.style.marginBottom = '8px';
      tip3.textContent = '口令校验通过！请作最终不可逆确认：';
      step3Div.appendChild(tip3);
      var btnStep3 = document.createElement('button');
      btnStep3.id = 'dropStep3Btn';
      btnStep3.type = 'button';
      btnStep3.className = 'btn-danger';
      btnStep3.style.width = '100%';
      btnStep3.textContent = '第 3 次最终确认：立即执行退选 (3/3)';
      step3Div.appendChild(btnStep3);
      card.appendChild(step3Div);

      var footer = document.createElement('div');
      footer.className = 'modal-footer';
      var btnCancel = document.createElement('button');
      btnCancel.id = 'dropCancelBtn';
      btnCancel.type = 'button';
      btnCancel.textContent = '取消（保留该课程）';
      footer.appendChild(btnCancel);
      card.appendChild(footer);

      overlay.appendChild(card);
      document.body.appendChild(overlay);

      function cleanup(val) {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        resolve(val);
      }

      btnCancel.addEventListener('click', function () { cleanup(null); });
      overlay.addEventListener('click', function (ev) { if (ev.target === overlay) cleanup(null); });
      btnStep1.addEventListener('click', function () {
        btnStep1.disabled = true;
        btnStep1.textContent = '第 1 次确认已通过 ✓';
        step2Div.classList.remove('hidden');
        inp.focus();
      });
      inp.addEventListener('input', function () {
        btnStep2.disabled = inp.value.trim() !== expected;
      });
      btnStep2.addEventListener('click', function () {
        if (inp.value.trim() !== expected) return;
        inp.readOnly = true;
        btnStep2.disabled = true;
        btnStep2.textContent = '第 2 次确认已通过 ✓';
        step3Div.classList.remove('hidden');
      });
      btnStep3.addEventListener('click', function () {
        cleanup(inp.value.trim());
      });
    });
  }

  async function dropSelectedCourse(stateObj, c, btn, onChanged) {
    var typed = await openDropConfirmModal(c);
    if (!typed) return;
    var oldTxt = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '退选中…'; }
    try {
      var res = await api('/api/drop-course', 'POST', Object.assign({}, c, { confirmText: typed }));
      stateObj.choosed = res.choosed || [];
      stateObj.choosedLoaded = true;
      (stateObj.items || []).forEach(function (it) {
        if (it.kch === c.kch || it.kch_id === c.kch_id) {
          it.selectState = 'none';
          it.alreadySelected = false;
        }
      });
      if (typeof onChanged === 'function') onChanged(res);
      toast('已退选 [' + c.kch + '] ' + c.kcmc, 'ok');
    } catch (e) {
      toast(e.message, 'err');
      if (btn) { btn.disabled = false; btn.textContent = oldTxt || '退选此课'; }
    }
  }

  function renderChoosedTable(opts) {
    var stateObj = opts.stateObj;
    var sec = $(opts.sectionId || 'choosedSection');
    var tbody = $(opts.tbodyId || 'choosedTbody');
    var headline = $(opts.headlineId || 'choosedHeadline');
    if (!sec || !tbody) return;

    var list = stateObj.choosed || [];
    tbody.innerHTML = '';
    if (!stateObj.choosedLoaded && !list.length) {
      sec.classList.add('hidden');
      return;
    }
    sec.classList.remove('hidden');
    if (headline) headline.textContent = '我的已选课程（共 ' + list.length + ' 门）';
    if (!list.length) {
      var trEmpty = document.createElement('tr');
      var tdEmpty = document.createElement('td');
      tdEmpty.colSpan = 5;
      tdEmpty.className = 'hint';
      tdEmpty.textContent = '当前账号已选课表为空';
      trEmpty.appendChild(tdEmpty);
      tbody.appendChild(trEmpty);
      return;
    }

    list.forEach(function (c) {
      var tr = document.createElement('tr');
      var tdCode = document.createElement('td');
      var cDiv = document.createElement('div');
      cDiv.style.fontWeight = '700';
      cDiv.textContent = c.kch;
      tdCode.appendChild(cDiv);
      if (c.jxbmc) {
        var jDiv = document.createElement('div');
        jDiv.className = 'hint';
        jDiv.textContent = c.jxbmc;
        tdCode.appendChild(jDiv);
      }
      tr.appendChild(tdCode);

      var tdName = document.createElement('td');
      var nDiv = document.createElement('div');
      nDiv.style.fontWeight = '600';
      nDiv.textContent = c.kcmc;
      tdName.appendChild(nDiv);
      var meta = [c.credit ? (c.credit + '学分') : '', c.category, c.kklxdm ? ('类别' + c.kklxdm) : ''].filter(Boolean).join(' · ');
      if (meta) {
        var mDiv = document.createElement('div');
        mDiv.className = 'hint';
        mDiv.textContent = meta;
        tdName.appendChild(mDiv);
      }
      tr.appendChild(tdName);

      var tdTeacher = document.createElement('td');
      tdTeacher.style.fontWeight = '600';
      tdTeacher.textContent = c.teacher || '—';
      tr.appendChild(tdTeacher);

      var tdTime = document.createElement('td');
      if (c.timeText) {
        var tDiv = document.createElement('div');
        tDiv.textContent = c.timeText;
        tdTime.appendChild(tDiv);
        if (c.location) {
          var lDiv = document.createElement('div');
          lDiv.className = 'hint';
          lDiv.textContent = c.location;
          tdTime.appendChild(lDiv);
        }
      } else {
        tdTime.appendChild(mkTag('无固定时间/在线课程', 'tag-mute'));
      }
      tr.appendChild(tdTime);

      var tdOp = document.createElement('td');
      var rowLocked = isCourseLocked(stateObj.lockedCourses, c);
      if (rowLocked) {
        tdOp.appendChild(mkTag('🔒 已锁定（禁退）', 'tag-lock'));
        var btnUnlockCh = document.createElement('button');
        btnUnlockCh.type = 'button';
        btnUnlockCh.className = 'btn-sm';
        btnUnlockCh.style.marginLeft = '4px';
        btnUnlockCh.textContent = '🔓 解锁';
        btnUnlockCh.addEventListener('click', function () { toggleCourseLock(stateObj, c, false, btnUnlockCh, opts.onChanged); });
        tdOp.appendChild(btnUnlockCh);
      } else if (c.droppable) {
        var btnDrop = document.createElement('button');
        btnDrop.type = 'button';
        btnDrop.className = 'btn-danger btn-sm';
        btnDrop.textContent = '退选此课';
        btnDrop.addEventListener('click', function () { dropSelectedCourse(stateObj, c, btnDrop, opts.onChanged); });
        tdOp.appendChild(btnDrop);
        var btnLockCh = document.createElement('button');
        btnLockCh.type = 'button';
        btnLockCh.className = 'btn-sm';
        btnLockCh.style.marginLeft = '4px';
        btnLockCh.textContent = '🔒 锁定';
        btnLockCh.addEventListener('click', function () { toggleCourseLock(stateObj, c, true, btnLockCh, opts.onChanged); });
        tdOp.appendChild(btnLockCh);
      } else {
        tdOp.appendChild(mkTag('不可退/必修', 'tag-mute'));
      }
      tr.appendChild(tdOp);
      tbody.appendChild(tr);
    });
  }

  function bindHeaderControls(opts) {
    if ($('btnStop')) {
      $('btnStop').addEventListener('click', async function () {
        try {
          await api('/api/stop', 'POST', {});
          toast('已发送停止指令', '');
          if (opts.onPoll) opts.onPoll();
        } catch (e) {
          toast(e.message, 'err');
        }
      });
    }
    if ($('btnClearSession')) {
      $('btnClearSession').addEventListener('click', async function () {
        if (!confirm('确定要删除已保存的会话 state.json 与模板 templates.json 吗？下次启动将重新登录采集。')) return;
        try {
          var res = await api('/api/clear-session', 'POST', {});
          toast(res.removed.length ? ('已删除: ' + res.removed.join(', ')) : '当前无缓存文件', 'ok');
          if (opts.onPoll) opts.onPoll();
        } catch (e) {
          toast(e.message, 'err');
        }
      });
    }
  }

  global.GrabUI = {
    $: $,
    splitList: splitList,
    toast: toast,
    api: api,
    mkTag: mkTag,
    fmtClock: fmtClock,
    itemStableKey: itemStableKey,
    isCourseLocked: isCourseLocked,
    updateRuntimePills: updateRuntimePills,
    toggleCourseLock: toggleCourseLock,
    manualSelectCourse: manualSelectCourse,
    dropSelectedCourse: dropSelectedCourse,
    renderChoosedTable: renderChoosedTable,
    bindHeaderControls: bindHeaderControls
  };
})(window);
