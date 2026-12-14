// lib/self_test.js — 纯逻辑单元测试（match / schedule / params），不依赖网络
'use strict';
var match = require('./match');
var schedule = require('./schedule');
var params = require('./params');

var passed = 0, failed = 0;
function ok(cond, name) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name); }
}
function eq(a, b, name) { ok(a === b, name + '  [' + a + '] === [' + b + ']'); }

console.log('--- match ---');
(function () {
  eq(match.isKch('207786'), true, 'isKch 纯数字');
  eq(match.isKch('20x786'), false, 'isKch 非数字');
  eq(match.isJxb('5706B5A0B5F80E52E0630B02FD0A792D'), true, 'isJxb 32位hex');
  eq(match.isJxb('5706'), false, 'isJxb 长度不足');
  var b1 = match.buildTargets({ kch: '207786', jxb: '5706b5a0b5f80e52e0630b02fd0a792d', kw: '摄影', njdm_id: '2025' });
  eq(b1.list.length, 3, 'buildTargets 三字段');
  eq(b1.njdm.join(','), '2025', 'njdm_id 解析');
  eq(b1.list[0].type, 'kch', '字段1=kch');
  eq(b1.list[1].type, 'jxb', '字段2=jxb');
  eq(b1.list[1].value, '5706B5A0B5F80E52E0630B02FD0A792D', 'jxb 转大写');
  eq(b1.list[2].type, 'kw', '字段3=关键词');
  eq(match.buildTargets({ kw: '摄影' }).list.length, 1, '只填关键词也生效');
  eq(match.buildTargets({ kw: '摄影' }).njdm.length, 0, '不填 njdm_id 则不过滤');
  eq(match.buildTargets({ kch: '207786,207787' }).list.length, 2, 'kch 逗号多值');
  eq(match.buildTargets({ kch: '207786\n207787' }).list.length, 2, 'kch 换行多值');
  eq(match.buildTargets({ jxb: ['A'.repeat(32), 'B'.repeat(32)] }).list.length, 2, 'jxb 数组多值');
  eq(match.buildTargets({}).list.length, 0, '全空=0');
  eq(match.splitList('  a ，b, c ').length, 3, 'splitList 中英逗号+空格');
  ok(match.matchTarget([{ type: 'kch', value: '207786' }], { kch: '207786', kcmc: '风光摄影' }), 'kch 命中');
  ok(!match.matchTarget([{ type: 'kch', value: '207786' }], { kch: '207787', kcmc: '风光摄影' }), 'kch 未命中');
  ok(match.matchTarget([{ type: 'jxb', value: 'A'.repeat(32) }], { jxb_id: 'a'.repeat(32), kcmc: 'x' }), 'jxb 命中(忽略大小写)');
  ok(match.matchTarget([{ type: 'kw', value: '摄影' }], { jxbmc: '摄影一班' }), '关键词命中 jxbmc');
  ok(match.matchTarget([{ type: 'kw', value: '摄影' }], { kcmc: '风光摄影' }), '关键词命中 kcmc');
  ok(match.matchTarget([{ type: 'kw', value: 'WEB渗透攻防实战' }], { kcmc: 'Web渗透攻防实战' }), '关键词忽略大小写命中');
  ok(!match.matchTarget([{ type: 'kw', value: '摄影' }], { kcmc: '数据结构' }), '关键词未命中');
  // 年级过滤（宽松：课程无年级字段时不挡）
  var tg = [{ type: 'kch', value: '207786' }];
  ok(match.matchTarget(tg, { kch: '207786', njdm_id: '2025' }, ['2025']), '年级命中');
  ok(match.matchTarget(tg, { kch: '207786', njdm_id: '2024,2026' }, ['2026']), '多年级串命中');
  ok(!match.matchTarget(tg, { kch: '207786', njdm_id: '2024' }, ['2025']), '年级不匹配');
  ok(match.matchTarget(tg, { kch: '207786' }, ['2025']), '课程无年级字段则不过滤');
  ok(match.matchTarget(tg, { kch: '207786', njdm_id: '2024' }, []), '未配置年级过滤则不过滤');
})();

console.log('--- schedule ---');
(function () {
  var w = schedule.parseWeeks('1-16');
  eq(w.has(1) && w.has(16) && w.has(8), true, 'parseWeeks 1-16');
  eq(w.has(17), false, '1-16 不含17');
  var odd = schedule.parseWeeks('1-15(单)');
  eq(odd.has(1) && odd.has(3) && odd.has(15), true, '单周');
  eq(odd.has(2), false, '单周不含2');
  var even = schedule.parseWeeks('2-16(双)');
  eq(even.has(2) && even.has(16), true, '双周');
  var every = schedule.parseWeeks('1-16(1-16)');
  eq(every.has(7), true, '每周');
  var s = schedule.parseSchedule('星期一第3-4节{1-8}<br/>星期三第5-6节{1-16}');
  ok(s && s.length === 2, 'parseSchedule 两段');
  eq(s[0].day, 1, '周一');
  eq(s[0].start, 3, 'start=3');
  eq(s[0].end, 4, 'end=4');
  var a = schedule.parseSchedule('星期一第3-4节{1-8}');
  var b = schedule.parseSchedule('星期一第1-4节{1-8}');
  var c = schedule.parseSchedule('星期一第7-8节{1-8}');
  var d = schedule.parseSchedule('星期二第3-4节{1-8}');
  ok(schedule.schedulesOverlap(a, b), '重叠(区间相交)');
  ok(!schedule.schedulesOverlap(a, c), '不重叠(区间分离)');
  ok(!schedule.schedulesOverlap(a, d), '不重叠(不同天)');
  var oddA = schedule.parseSchedule('星期一第3-4节{1-15(单)}');
  var evenB = schedule.parseSchedule('星期一第3-4节{2-16(双)}');
  ok(!schedule.schedulesOverlap(oddA, evenB), '不重叠(单双周交错)');
})();

console.log('--- params ---');
(function () {
  var q = params.qsParse('njdm_id_list[0]=2023&njdm_id_list[1]=2022&bh_id=01&kklxdm=10');
  eq(q.bh_id, '01', 'qsParse 普通键');
  ok(Array.isArray(q.njdm_id_list) && q.njdm_id_list[0] === '2023' && q.njdm_id_list[1] === '2022', 'qsParse 数组键');
  var flat = params.flatten({ a: '1', arr: ['x', 'y'], nested: { b: '2' } });
  eq(flat['a'], '1', 'flatten 普通');
  eq(flat['arr[0]'], 'x', 'flatten 数组[0]');
  eq(flat['arr[1]'], 'y', 'flatten 数组[1]');
  eq(flat['nested[b]'], '2', 'flatten 嵌套对象');
  var f2 = params.flatten({ njdm_id_list: ['2023', '2022'] });
  eq(f2['njdm_id_list[0]'], '2023', 'flatten 学生列表[0]');

  var tpl = {
    ctx: { jg_id: '1', zyh_id: '2', bh_id: '01', njdm_id: '2023', xkxnm: '2023', xkxqm: '12', njdm_id_list: ['2023'], jg_id_list: ['1'] },
    query: { kklxdm: '10', rwlx: '2', xkly: '0', kspage: '1', jspage: '20' },
    submit: null,
    xkkz: 'XKZ123'
  };
  var qp = params.buildQueryParams(tpl, '10');
  eq(qp.bh_id, '01', 'buildQueryParams 用 query 模板');
  eq(qp.jspage, '50', 'buildQueryParams 覆盖分页 jspage=50');
  eq(qp.kklxdm, '10', 'buildQueryParams 覆盖类别');

  var course = { kch: '207786', kch_id: '207786', kcmc: '风光摄影', xf: '2.0', jxb_id: 'A'.repeat(32) };
  var detail = { do_jxb_id: '0b0771813105bb91168840266facf99a'.padEnd(128, '0'), sksj: '星期一第3-4节{1-8}', xf: '2' };
  var jp = params.fetchJxbParams(tpl, course, '10');
  eq(jp.xkkz_id, 'XKZ123', 'fetchJxbParams 带 xkkz_id');
  eq(jp.kch_id, '207786', 'fetchJxbParams kch_id');
  var sp = params.buildSubmitParams(tpl, course, detail, '10');
  eq(sp.jxb_ids, detail.do_jxb_id, 'buildSubmitParams jxb_ids=加密串');
  eq(sp.kcmc, '(207786)风光摄影 - 2 学分', 'buildSubmitParams kcmc 格式');
  eq(sp.xkkz_id, 'XKZ123', 'buildSubmitParams xkkz_id');
  eq(sp.xkxnm, '2023', 'buildSubmitParams ctx 补齐 xkxnm');
  // 兜底字段（无 submit 模板时）
  ok(sp.rwlx === '2' && sp.sxbj === '0' && sp.xklc === '2', 'buildSubmitParams 兜底字段');

  eq(params.pickXkkzFromObj({ xkkz_id: 'X1' }), 'X1', 'pickXkkz 直取');
  eq(params.pickXkkzFromObj({ xkgz: '1~0~0~1~X2~0~0' }), 'X2', 'pickXkkz 从 xkgz');
  eq(params.pickXkkzFromObj({}), null, 'pickXkkz 无');

  // 多 kklxdm 页签模板与微专业 fxbj 透传
  var multiTpl = {
    ctx: { xkxnm: '2026', xkxqm: '12', njdm_id: '2026', zyh_id: '0101' },
    query: { kklxdm: '10', rwlx: '2', xklc: '1' },
    xkkz: 'XKZ_10',
    byKklx: {
      '10': { query: { kklxdm: '10', rwlx: '2', xklc: '1', rlkz: '0' }, xkkz: 'XKZ_10' },
      '04': { query: { kklxdm: '04', rwlx: '1', xklc: '2', rlkz: '1' }, xkkz: 'XKZ_04' }
    }
  };
  var tpl04 = params.forKklx(multiTpl, '04');
  eq(tpl04.xkkz, 'XKZ_04', 'forKklx 切换到 04 xkkz');
  var fxCourse = { kch: '880001', kch_id: '880001', kcmc: '信息安全基础', xf: '2.0', fxbj: '1', cxbj: '0' };
  var jp04 = params.fetchJxbParams(tpl04, fxCourse, '04');
  eq(jp04.xkkz_id, 'XKZ_04', 'fetchJxbParams 04 使用 04 xkkz');
  eq(jp04.fxbj, '1', 'fetchJxbParams 透传 fxbj=1');
  var sp04 = params.buildSubmitParams(tpl04, fxCourse, detail, '04');
  eq(sp04.xkkz_id, 'XKZ_04', 'buildSubmitParams 04 使用 04 xkkz');
  eq(sp04.rwlx, '1', 'buildSubmitParams 04 继承 04 query.rwlx');
  eq(sp04.sxbj, '1', 'buildSubmitParams 04 按 rlkz=1 置 sxbj=1');

  var tplWithJxb = {
    ctx: { xkxnm: '2026', xkxqm: '12' },
    query: { kklxdm: '10', rwlx: '2', kkbm_id_list: ['04'] },
    jxb: { kklxdm: '10', rwlx: '2', rlzlkz: '1', txbsfrl: '0', cdrlkz: '0', cxcykclxxskg: '0', dzm: '' },
    xkkz: 'XKZ_10'
  };
  var jpFromJxb = params.fetchJxbParams(tplWithJxb, fxCourse, '10');
  eq(jpFromJxb.rlzlkz, '1', 'fetchJxbParams 优先继承 jxb 模板 rlzlkz');
  eq(jpFromJxb.txbsfrl, '0', 'fetchJxbParams 继承 txbsfrl');
  eq(jpFromJxb.kkbm_id_list, undefined, 'fetchJxbParams 移除学院筛选 kkbm_id_list');
  var spFromJxb = params.buildSubmitParams(tplWithJxb, fxCourse, detail, '10');
  eq(spFromJxb.rlzlkz, '1', 'buildSubmitParams 继承 jxb 模板 rlzlkz');
  eq(spFromJxb.sxbj, '1', 'buildSubmitParams 按 jxb.rlzlkz=1 置 sxbj=1');
})();

console.log('--- conflict.isDroppable ---');
(function () {
  var c = require('./conflict');
  ok(c.isDroppable({ kklxdm: '10', rwlx: '2' }), '可退：通识选修');
  ok(!c.isDroppable({ kklxdm: '10', rwlx: '1' }), '不可退：rwlx=1');
  ok(!c.isDroppable({ kklxdm: '3', rwlx: '2' }), '不可退：kklxdm=3');
})();

console.log('--- config_io ---');
(function () {
  var cio = require('./config_io');
  var bad = cio.normalizeAndValidate({ base: 'not-a-url' });
  ok(!!bad.error, '无效 base 拒绝');
  var ok1 = cio.normalizeAndValidate({
    base: 'https://jwxt.example.edu.cn/jwglxt/',
    targets: { kch: '9981201', kw: '信息安全基础,安全协议分析与设计' },
    kklxdm: ['10', '04'],
    intervalSec: 0.5,
    waitOpenIntervalSec: 1
  });
  eq(ok1.config.base, 'https://jwxt.example.edu.cn/jwglxt', 'base 去除末尾斜杠');
  eq(ok1.targetsCount, 3, 'targetsCount=3');
  eq(ok1.config.intervalSec, 1, 'intervalSec 最小钳位 1');
  eq(ok1.config.waitOpenIntervalSec, 3, 'waitOpenIntervalSec 最小钳位 3');
  ok(Array.isArray(ok1.config.kklxdm) && ok1.config.kklxdm.join(',') === '10,04', '多类别保留数组');
  var okSingle = cio.normalizeAndValidate({ base: 'https://jwxt.example.edu.cn/jwglxt', kklxdm: ['10'] });
  eq(okSingle.config.kklxdm, '10', '单类别保存为字符串');
  eq(okSingle.config.maxSelect, 0, '默认 maxSelect=0（不限）');
  eq(okSingle.config.autoDropConflict, false, '默认 autoDropConflict=false');
  var okCustom = cio.normalizeAndValidate({ base: 'https://jwxt.example.edu.cn/jwglxt', maxSelect: 2, autoDropConflict: true });
  eq(okCustom.config.maxSelect, 2, 'maxSelect=2 生效');
  eq(okCustom.config.autoDropConflict, true, 'autoDropConflict=true 生效');
  var okNeg = cio.normalizeAndValidate({ base: 'https://jwxt.example.edu.cn/jwglxt', maxSelect: -3 });
  eq(okNeg.config.maxSelect, 0, '负数 maxSelect 钳位 0');
  eq(okSingle.config.targets.priorityMode, 'kch_first', '默认 priorityMode=kch_first');
  var okKw = cio.normalizeAndValidate({ base: 'https://jwxt.example.edu.cn/jwglxt', targets: { priorityMode: 'kw_first' } });
  eq(okKw.config.targets.priorityMode, 'kw_first', 'priorityMode=kw_first 生效');
  eq(cio.isPlaceholderBase('https://jwxt.example.edu.cn/jwglxt'), true, '识别示例占位教务地址');
  eq(cio.isPlaceholderBase('https://jwxt.myschool.edu.cn/jwglxt'), false, '允许真实高校教务地址');
})();

console.log('--- priority ---');
(function () {
  var built = match.buildTargets({ kch: '1001,1002', kw: '备选甲,备选乙' });
  eq(match.matchPriority(built.list, { kch: '1001', kcmc: '主选1' }, []), 0, '主选1 优先级 0');
  eq(match.matchPriority(built.list, { kch: '1002', kcmc: '主选2' }, []), 1, '主选2 优先级 1');
  eq(match.matchPriority(built.list, { kch: '2001', kcmc: '备选甲课程' }, []), 2, '备选甲 优先级 2');
  eq(match.matchPriority(built.list, { kch: '2002', kcmc: '备选乙课程' }, []), 3, '备选乙 优先级 3');
  eq(match.matchPriority(built.list, { kch: '9999', kcmc: '无关课程' }, []), -1, '未命中返回 -1');

  var builtKwFirst = match.buildTargets({ kch: '9981201,99260401', kw: '网络安全,信息安全基础', priorityMode: 'kw_first' });
  eq(match.matchPriority(builtKwFirst.list, { kch: '3001', kcmc: '网络安全对抗' }, []), 0, 'kw_first 时网络安全关键词优先级 0');
  eq(match.matchPriority(builtKwFirst.list, { kch: '3002', kcmc: '信息安全基础', kcgsmc: '网络空间安全' }, []), 1, 'kw_first 时信息安全基础优先级 1');
  eq(match.matchPriority(builtKwFirst.list, { kch: '3003', kcmc: '模块一', kcgsmc: '网络空间安全' }, []), -1, '不包含网络安全则未命中');
  var builtGs = match.buildTargets({ kw: '网络空间安全', priorityMode: 'kw_first' });
  eq(match.matchPriority(builtGs.list, { kch: '3003', kcmc: '微专业模块一', kcgsmc: '网络空间安全' }, []), 0, '关键词也能匹配课程归属字段');
  eq(match.matchPriority(builtKwFirst.list, { kch: '9981201', kcmc: '数据结构' }, []), 2, 'kw_first 时 kch 顺延排在关键词之后');
})();

console.log('--- time filter (@day-start-end) ---');
(function () {
  var built = match.buildTargets({ kch: '9988080@2-7-8, 99260302@2', kw: '网络安全@李老师' });
  eq(built.list[0].value, '9988080', '解析课程号');
  eq(built.list[0].time.day, 2, '解析星期二');
  eq(built.list[0].time.start, 7, '解析起始节 7');
  eq(built.list[0].time.end, 8, '解析结束节 8');
  ok(match.matchDetailFilter(built.list[0], { sksj: '星期二第7-8节{1-17周}' }), '命中周二7-8节');
  ok(match.matchDetailFilter(built.list[0], { sksj: '星期二第7-8节' }), '兜底正则命中周二7-8节');
  ok(!match.matchDetailFilter(built.list[0], { sksj: '星期二第10-11节{1-17周}' }), '过滤周二10-11节');
  ok(!match.matchDetailFilter(built.list[0], { sksj: '星期三第7-8节{1-17周}' }), '过滤周三7-8节');
  ok(match.matchDetailFilter(built.list[1], { sksj: '星期二第10-11节{1-17周}' }), '@2 匹配周二任意节次');
  ok(!match.matchDetailFilter(built.list[1], { sksj: '星期三第10-11节{1-17周}' }), '@2 过滤周三');
  ok(match.matchDetailFilter(built.list[2], { jsxx: '001/李老师/讲师' }), '@文本 过滤教师');
  ok(!match.matchDetailFilter(built.list[2], { jsxx: '002/张三/讲师' }), '@文本 排除不匹配教师');
})();

console.log('--- catalog_import ---');
(function () {
  var zlib = require('zlib');
  var imp = require('./catalog_import');

  function makeTestZip(entries) {
    var localParts = [];
    var cdParts = [];
    var offset = 0;
    entries.forEach(function (ent) {
      var nameBuf = Buffer.from(ent.name, 'utf8');
      var dataBuf = Buffer.isBuffer(ent.data) ? ent.data : Buffer.from(ent.data, 'utf8');
      var comp = ent.deflate ? zlib.deflateRawSync(dataBuf) : dataBuf;
      var method = ent.deflate ? 8 : 0;
      var lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(0x0800, 6);
      lh.writeUInt16LE(method, 8);
      lh.writeUInt32LE(comp.length, 18);
      lh.writeUInt32LE(dataBuf.length, 22);
      lh.writeUInt16LE(nameBuf.length, 26);
      lh.writeUInt16LE(0, 28);
      localParts.push(lh, nameBuf, comp);

      var cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(0x0800, 8);
      cd.writeUInt16LE(method, 10);
      cd.writeUInt32LE(comp.length, 20);
      cd.writeUInt32LE(dataBuf.length, 24);
      cd.writeUInt16LE(nameBuf.length, 28);
      cd.writeUInt32LE(offset, 42);
      cdParts.push(cd, nameBuf);

      offset += lh.length + nameBuf.length + comp.length;
    });
    var cdBuf = Buffer.concat(cdParts);
    var eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat(localParts.concat([cdBuf, eocd]));
  }

  function makeTestXlsx(rows) {
    var sst = [];
    var sstMap = {};
    function intern(v) {
      if (sstMap[v] == null) { sstMap[v] = sst.length; sst.push(v); }
      return sstMap[v];
    }
    function esc(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    var rowXml = rows.map(function (r, rIdx) {
      var cells = r.map(function (val, cIdx) {
        var ref = String.fromCharCode(65 + cIdx) + (rIdx + 1);
        var idx = intern(String(val));
        return '<c r="' + ref + '" t="s"><v>' + idx + '</v></c>';
      }).join('');
      return '<row r="' + (rIdx + 1) + '">' + cells + '</row>';
    }).join('');
    var sstXml = '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + sst.map(function (s) { return '<si><t>' + esc(s) + '</t></si>'; }).join('')
      + '</sst>';
    var shXml = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + rowXml + '</sheetData></worksheet>';
    var wbXml = '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="选课表" sheetId="1" r:id="rId1"/></sheets></workbook>';
    var relXml = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>';
    return makeTestZip([
      { name: 'xl/workbook.xml', data: wbXml, deflate: true },
      { name: 'xl/_rels/workbook.xml.rels', data: relXml, deflate: false },
      { name: 'xl/sharedStrings.xml', data: sstXml, deflate: true },
      { name: 'xl/worksheets/sheet1.xml', data: shXml, deflate: true }
    ]);
  }

  var xlsxBuf = makeTestXlsx([
    ['开课学院', '课程代码', '课程', '学分', '教师', '上课地点', '上课时间', '课程归属', '限制对象'],
    ['经管学院', '9988080', '咖啡文化&创意制作', '2.0', '王老师', '教学楼2-202', '星期二第7-8节{1-17周}', '艺术审美类', ''],
    ['信息学院', '9981201', '数据结构（学院在线课程）', '2.0', '张老师', '', '', '专业拓展类', '计算机科学与技术'],
    ['医药学院', '9988064', '药食同源', '2', '陈老师', '教学楼10-309', '星期二第10-11节{1-17周}', '微专业', '药学']
  ]);
  var r1 = imp.parseUploadedCatalog('附件1.xlsx', xlsxBuf);
  eq(r1.items.length, 3, 'xlsx 解析出 3 门课');
  eq(r1.items[0].kcmc, '咖啡文化&创意制作', '正确解码 XML 实体');
  eq(r1.items[0].timeSpecs[0], '2-7-8', '提取 @星期-节次');
  eq(r1.items[0].credit, '2', '去除学分 .0');
  eq(r1.items[1].isOnline, true, '无上课时间识别为网课');
  eq(r1.items[1].restrictTarget, '计算机科学与技术', '提取限制对象');
  eq(r1.items[2].isMicroMajor, true, '课程归属识别微专业');

  var badXlsx = makeTestXlsx([['姓名', '微专业'], ['李老师', '网络空间安全']]);
  var zipBuf = makeTestZip([
    { name: '附件1/选课表.xlsx', data: xlsxBuf, deflate: true },
    { name: '宣传表.xlsx', data: badXlsx, deflate: true },
    { name: '说明.docx', data: 'ignored', deflate: false }
  ]);
  var r2 = imp.parseUploadedCatalog('附件包.zip', zipBuf);
  eq(r2.items.length, 3, 'zip 仅导入含课程代码的选课表');
  eq(r2.skippedFiles.length, 1, 'zip 自动跳过非选课汇总表');
})();

async function runAsyncTests() {
  console.log('--- conflict.resolveConflict ---');
  var c = require('./conflict');
  var tpl = { ctx: { xh_id: '1' }, submitFields: {}, dropFields: {} };

  // 1. autoDropConflict=false 时跳过退选
  var droppedUrls = [];
  var cooldowns = [];
  var stateOff = { autoDropConflict: false, claim: { '9981201': true }, selected: {}, targets: [], njdm: [] };
  await c.resolveConflict({
    api: { post: async function (u) { droppedUrls.push(u); return '1'; }, submit: async function () {} },
    templates: tpl,
    state: stateOff,
    log: function () {},
    notify: function () {},
    markCooldown: function (course, ms, detail) { cooldowns.push({ ms: ms, detail: detail }); },
    handleSubmitResult: async function () {},
    sleep: async function () {}
  }, { kch: '9981201', kcmc: '数据结构' }, { do_jxb_id: 'D1', sksj: '星期二第7-8节{1-17周}' }, '冲突');
  eq(droppedUrls.length, 0, '关闭 autoDropConflict 不发退课请求');
  eq(stateOff.claim['9981201'], false, '关闭 autoDropConflict 释放 claim');
  eq(cooldowns[0].ms, 60000, '关闭 autoDropConflict 冷却教学班');

  // 2. autoDropConflict=true 但重叠课程属于已选保护/目标课程时不退选
  var protectedDrop = [];
  var stateProt = {
    autoDropConflict: true,
    claim: { '9981201': true },
    selected: { '99260401': true },
    targets: [],
    njdm: []
  };
  await c.resolveConflict({
    api: {
      post: async function (u) {
        if (u.indexOf('ChoosedDisplay') > -1) {
          return [{ kch: '99260401', kcmc: '智能硬件', kklxdm: '10', rwlx: '2', do_jxb_id: 'VIC', sksj: '星期二第7-8节{1-17周}' }];
        }
        protectedDrop.push(u);
        return '1';
      },
      submit: async function () {}
    },
    templates: tpl,
    state: stateProt,
    log: function () {},
    notify: function () {},
    markCooldown: function () {},
    handleSubmitResult: async function () {},
    sleep: async function () {}
  }, { kch: '9981201', kcmc: '数据结构' }, { do_jxb_id: 'D1', sksj: '星期二第7-8节{1-17周}' }, '冲突');
  eq(protectedDrop.length, 0, '已选列表内课程受保护不自动退选');

  // 3. autoDropConflict=true 且重叠课程为普通可退选修时，自动退选并重试提交
  var dropCalls = 0, retryCalls = 0, handled = 0;
  var stateOn = { autoDropConflict: true, claim: { '9981201': true }, selected: {}, targets: [], njdm: [] };
  await c.resolveConflict({
    api: {
      post: async function (u) {
        if (u.indexOf('ChoosedDisplay') > -1) {
          return [{ kch: '1000001', kcmc: '普通通识', kklxdm: '10', rwlx: '2', do_jxb_id: 'VIC1', sksj: '星期二第7-8节{1-17周}' }];
        }
        if (u.indexOf('tuikBc') > -1) dropCalls++;
        return '1';
      },
      submit: async function () { retryCalls++; return { flag: '1' }; }
    },
    templates: tpl,
    state: stateOn,
    log: function () {},
    notify: function () {},
    markCooldown: function () {},
    handleSubmitResult: async function () { handled++; },
    sleep: async function () {}
  }, { kch: '9981201', kcmc: '数据结构' }, { do_jxb_id: 'D1', sksj: '星期二第7-8节{1-17周}' }, '冲突');
  eq(dropCalls, 1, '开启 autoDropConflict 自动退选可退选修课');
  eq(retryCalls, 1, '退选后自动重试提交');
  eq(handled, 1, '重试提交结果进入 handleSubmitResult');

  console.log('--- notify.trace ---');
  var fs = require('fs');
  var path = require('path');
  var notify = require('./notify');
  var tmpLog = path.join(__dirname, '..', '.tmp_test_grab.log');
  var tmpDbg = path.join(__dirname, '..', '.tmp_test_debug.jsonl');
  try { fs.unlinkSync(tmpLog); } catch (e) {}
  try { fs.unlinkSync(tmpDbg); } catch (e) {}
  var lg = notify.makeLogger({ logFile: '.tmp_test_grab.log', debugLogFile: '.tmp_test_debug.jsonl', notify: {} });
  lg.trace('startup', { login: { username: '2026000001', password: 'secret123' }, notify: { webhook: 'https://x.test/k' } });
  lg.close();
  await new Promise(function (r) { setTimeout(r, 80); });
  var rawTrace = fs.readFileSync(tmpDbg, 'utf8');
  ok(rawTrace.indexOf('2026000001') > -1, '诊断日志保留学号等调试上下文');
  ok(rawTrace.indexOf('secret123') === -1 && rawTrace.indexOf('"password":"***"') > -1, '诊断日志自动脱敏密码');
  ok(rawTrace.indexOf('https://x.test/k') === -1 && rawTrace.indexOf('"webhook":"***"') > -1, '诊断日志自动脱敏 webhook');
  try { fs.unlinkSync(tmpLog); } catch (e) {}
  try { fs.unlinkSync(tmpDbg); } catch (e) {}

  console.log('--- live_query ---');
  var lq = require('./live_query');
  eq(lq.formatTeacher('20080017/张老师/副教授'), '张老师', '提取教师姓名');
  var liveRes = await lq.fetchLiveCatalog({
    cfg: { kklxdm: ['10'] },
    templates: {
      ctx: { xkxnm: '2026', xkxqm: '12' },
      query: { kklxdm: '10', kkbm_id_list: ['04'] },
      byKklx: { '10': { query: { kklxdm: '10', kkbm_id_list: ['04'] }, xkkz: 'XKZ10' } }
    },
    apiPost: async function (url, body) {
      if (url.indexOf('ChoosedDisplay') > -1) {
        return [{ kch: '9902416', kcmc: '办公自动化高级应用', sksj: '星期二第10-11节{1-17周}' }];
      }
      if (url.indexOf('PartDisplay') > -1) {
        ok(!body.kkbm_id_list, 'PartDisplay 清除 kkbm_id_list 查全校');
        return {
          tmpList: [
            { kch: '9981201', kch_id: '9981201', kcmc: '数据结构', kklxdm: '10', fxbj: '0' },
            { kch: '9988080', kch_id: '9988080', kcmc: '咖啡文化', kklxdm: '10', fxbj: '0' },
            { kch: '9980024', kch_id: '9980024', kcmc: '网球', kklxdm: '10', fxbj: '0' }
          ]
        };
      }
      if (url.indexOf('JxbWithKch') > -1) {
        if (body.kch_id === '9981201') {
          return [{ jxb_id: 'J1', jsxx: '20080017/张老师/无', yxzrs: '60', jxbrl: '60', sksj: '--', jxdd: '--', kcgsmc: '专业拓展类', xf: '2.0' }];
        }
        if (body.kch_id === '9988080') {
          return [{ jxb_id: 'J2', jsxx: '20100001/王老师/讲师', yxzrs: '30', jxbrl: '35', sksj: '星期二第7-8节{1-17周}', jxdd: '教学楼2-202', kcgsmc: '艺术审美类', xf: '2.0' }];
        }
        if (body.kch_id === '9980024') return '0';
      }
      return [];
    }
  });
  eq(liveRes.count, 3, '返回全部 3 条记录');
  eq(liveRes.openCount, 1, '统计有空余 1 门');
  eq(liveRes.fullCount, 1, '统计已满 1 门');
  eq(liveRes.unavailableCount, 1, '统计无可选班 1 门');
  eq(liveRes.items[0].kch, '9988080', '空余课程自动排在首位');
  eq(liveRes.items[0].remaining, 5, '剩余名额=5');
  eq(liveRes.items[0].timeSpecs[0], '2-7-8', '提取 @2-7-8');
  eq(liveRes.items[1].status, 'full', '已满课程排在次位');
  eq(liveRes.items[2].status, 'unavailable', '无可选班排在末尾');

  // 平行班精确匹配（同 kch 仅 jxb_id 一致的标记 exact）
  var parallelRes = await lq.fetchLiveCatalog({
    cfg: { kklxdm: ['10'] },
    templates: {
      ctx: { xkxnm: '2026', xkxqm: '12' },
      query: { kklxdm: '10' },
      byKklx: { '10': { query: { kklxdm: '10' }, xkkz: 'XKZ10' } }
    },
    apiPost: async function (url) {
      if (url.indexOf('ChoosedDisplay') > -1) {
        return [{ kch: '9980104', jxb_id: 'J_WYL', jxbmc: '01', kcmc: '现场卫生救护', jsxx: '001/周老师/讲师', sksj: '星期二第7-8节', kklxdm: '10', rwlx: '2', do_jxb_id: 'ENC1' }];
      }
      if (url.indexOf('PartDisplay') > -1) {
        return { tmpList: [{ kch: '9980104', kch_id: '9980104', kcmc: '现场卫生救护', kklxdm: '10' }] };
      }
      if (url.indexOf('JxbWithKch') > -1) {
        return [
          { jxb_id: 'J_WYL', jxbmc: '01', jsxx: '001/周老师/讲师', yxzrs: '3', jxbrl: '50', sksj: '星期二第7-8节{1-17周}' },
          { jxb_id: 'J_WX', jxbmc: '02', jsxx: '002/刘老师/副教授', yxzrs: '50', jxbrl: '50', sksj: '星期二第7-8节{1-17周}' }
        ];
      }
      return [];
    }
  });
  eq(parallelRes.choosed[0].teacher, '周老师', '已选课程展示任课教师');
  eq(parallelRes.choosed[0].droppable, true, '通识选修标记可退');
  eq(parallelRes.items.find(function (x) { return x.jxb_id === 'J_WYL'; }).selectState, 'exact', '精确匹配到已选此班');
  eq(parallelRes.items.find(function (x) { return x.jxb_id === 'J_WX'; }).selectState, 'other_class', '同课未选平行班区分标记 other_class');

  console.log('--- conflict.resolveQuotaLimit ---');
  // 1. 目标课满员时即使开启 autoReplaceQuota 也绝不误退旧课
  var qDroppedFull = 0;
  var qStateFull = { autoReplaceQuota: true, targets: match.buildTargets({ kch: '9981201,9902416' }).list, njdm: [], claim: { '9981201': true }, selected: {} };
  await c.resolveQuotaLimit({
    api: { post: async function (u) { if (u.indexOf('tuik') > -1) qDroppedFull++; return [{ kch: '9902416', kklxdm: '10', rwlx: '2', do_jxb_id: 'ENC' }]; }, submit: async function () {} },
    templates: tpl,
    state: qStateFull,
    log: function () {},
    notify: function () {},
    markCooldown: function () {},
    handleSubmitResult: async function () {},
    sleep: async function () {}
  }, { kch: '9981201', kcmc: '数据结构' }, { yxzrs: '60', jxbrl: '60' }, '最高选课门次限制', 0);
  eq(qDroppedFull, 0, '高优课满员 60/60 时安全拒绝换选不退旧课');

  // 2. 目标课有空余且优先级更高时，退掉低顺位通识课并重试
  var qDroppedOpen = [], qRetriedOpen = 0;
  var qStateOpen = { autoReplaceQuota: true, targets: match.buildTargets({ kch: '9981201,9902416' }).list, njdm: [], claim: { '9981201': true }, selected: { '9902416': '办公自动化' } };
  await c.resolveQuotaLimit({
    api: {
      post: async function (u) {
        if (u.indexOf('ChoosedDisplay') > -1) return [{ kch: '9902416', kcmc: '办公自动化', kklxdm: '10', rwlx: '2', do_jxb_id: 'ENC_BAK' }];
        if (u.indexOf('tuik') > -1) qDroppedOpen.push(u);
        return '1';
      },
      submit: async function () { qRetriedOpen++; return { flag: '1' }; }
    },
    templates: tpl,
    state: qStateOpen,
    log: function () {},
    notify: function () {},
    markCooldown: function () {},
    handleSubmitResult: async function () {},
    sleep: async function () {}
  }, { kch: '9981201', kcmc: '数据结构' }, { yxzrs: '59', jxbrl: '60' }, '最高选课门次限制', 0);
  eq(qDroppedOpen.length, 1, '高优课有空余 59/60 时退掉低顺位通识课');
  eq(qRetriedOpen, 1, '退旧后立即重试提交高优课');

  console.log('--- runtime_status ---');
  var rtMod = require('./runtime_status');
  var nowTs = 1700000000000;
  var rtTargets = match.buildTargets({ kch: '9981201, 9980104', kw: '网络安全', priorityMode: 'kw_first' }).list;
  var snap = rtMod.buildRuntimeSnapshot({
    phase: 'scanning',
    phaseText: '实跑抢课中 · 第 3 轮扫描',
    dryRun: false,
    intervalSec: 2.5,
    maxSelect: 0,
    scanCount: 3,
    lastScanAt: nowTs,
    choosedSynced: true,
    kklxdms: ['10', '04'],
    tabTemplates: { '10': { query: {} } },
    tabCounts: { '10': 116 },
    targets: rtTargets,
    njdm: [],
    rawChoosed: [
      { kch: '9980104', jxb_id: 'J_WYL', jxbmc: '01', kcmc: '现场卫生救护', jsxx: '001/周老师/讲师', sksj: '星期二第7-8节' }
    ],
    grabbedMap: { '9988010': { kch: '9988010', kcmc: '艺术导论', jxb_id: 'J_YS', jxbmc: '01' } },
    lastHits: [
      { kl: '10', prio: 1, rule: rtTargets[1], course: { kch: '9981201', jxb_id: 'J_DS', kcmc: '数据结构' } },
      { kl: '10', prio: 2, rule: rtTargets[2], course: { kch: '9980104', jxb_id: 'J_WYL', kcmc: '现场卫生救护', yxrs: '3', jxbrl: '50' } },
      { kl: '10', prio: 2, rule: rtTargets[2], course: { kch: '9980104', jxb_id: 'J_WX', kcmc: '现场卫生救护', yxrs: '50', jxbrl: '50' } }
    ],
    detailCache: {
      J_DS: { jxb_id: 'J_DS', jxbmc: '01', jsxx: '009/张老师/教授', yxzrs: '60', jxbrl: '60', sksj: '--' }
    },
    detailByKch: {},
    outcomeMap: {
      J_DS: { status: 'quota_limit', msg: '超过通识选修课本学期本专业最高选课门次限制，不可选！', at: nowTs }
    },
    cooldownMap: { J_DS: nowTs + 25000 },
    claimMap: {},
    now: nowTs
  });
  eq(snap.choosed.length, 2, '已选合并 ChoosedDisplay 与本轮抢中');
  eq(snap.choosed[1].grabbedHere, true, '新抢课程标记 grabbedHere');
  eq(snap.pollingRules[0].status, 'missing_tab', '未开放页签的规则提示 missing_tab');
  eq(snap.pollingRules[1].status, 'cooling', '冷却中规则标记 cooling');
  eq(snap.pollingRules[2].status, 'selected', '已选规则标记 selected');
  eq(snap.matchedCourses[0].enrolled + '/' + snap.matchedCourses[0].capacity, '60/60', '详情人数合并正确');
  eq(snap.matchedCourses[0].actionState, 'cooling', '超限失败后处于冷却状态');
  eq(snap.matchedCourses[1].selectState, 'exact', '精确区分已选此班');
  eq(snap.matchedCourses[2].selectState, 'other_class', '精确区分同课他班');

  console.log('--- config_io.hotReload ---');
  var cfgIo = require('./config_io');
  var prevCfgHot = cfgIo.normalizeAndValidate({
    base: 'https://jwxt.example.edu.cn/jwglxt',
    targets: { kch: '9981201', kw: '网络安全', priorityMode: 'kw_first' },
    dryRun: true,
    intervalSec: 2.5,
    autoReplaceQuota: false
  }).config;
  var emptyReload = cfgIo.diffHotConfig(prevCfgHot, { targets: { kch: '', kw: '', jxb: '' } });
  eq(emptyReload.ok, false, '目标为空时安全拒绝热重载');
  var sameReload = cfgIo.diffHotConfig(prevCfgHot, JSON.parse(JSON.stringify(prevCfgHot)));
  eq(sameReload.ok, true, '相同配置返回 ok');
  eq(sameReload.changes.length, 0, '无关键字段变化不触发热重载日志');
  var updatedReload = cfgIo.diffHotConfig(prevCfgHot, {
    base: 'https://other.edu.cn/jwglxt',
    targets: { kch: '9981201, 9988080@2-7-8', kw: '网络安全', priorityMode: 'kw_first' },
    dryRun: false,
    intervalSec: 1.5,
    autoReplaceQuota: true
  });
  eq(updatedReload.ok, true, '有效变更允许热重载');
  eq(updatedReload.resetCooldowns, true, '改目标/实跑/自动换选自动清冷却');
  eq(updatedReload.config.intervalSec, 1.5, '间隔更新为 1.5s');
  eq(updatedReload.targets.length, 3, '新目标列表更新为 3 条');
  ok(updatedReload.changes.some(function (s) { return s.indexOf('上限自动换选=开') > -1; }), '变更摘要包含自动换选');
  ok(updatedReload.restartWarnings.indexOf('教务地址 base') > -1, '修改 base 提醒需重启生效');

  console.log('--- course_lock ---');
  var lockItem = { kch: '9988080', kch_id: 'K_80', jxb_id: 'J_KF', kcmc: '咖啡文化', jxbmc: '01' };
  var lockedList = cfgIo.upsertLockedCourse([], lockItem, true);
  eq(lockedList.length, 1, '手动锁定写入 1 条');
  eq(cfgIo.isCourseLocked(lockedList, { kch: '9988080' }), true, '按课程号命中锁定');
  eq(cfgIo.isCourseLocked(lockedList, { jxb_id: 'j_kf' }), true, '按 jxb_id 忽略大小写命中锁定');
  eq(cfgIo.isCourseLocked(lockedList, { kch: '9981201', jxb_id: 'J_DS' }), false, '未锁定课程不被误伤');
  var preservedCfg = cfgIo.normalizeAndValidate({ targets: { kch: '9981201' } }, { lockedCourses: lockedList }).config;
  eq(preservedCfg.lockedCourses.length, 1, '保存配置未携带 lockedCourses 时自动保留原锁定清单');
  var lockDropCalls = 0;
  var lockDropOk = await c.dropCourse({
    state: { lockedCourses: lockedList },
    log: function () {},
    api: { post: async function () { lockDropCalls++; return '1'; } },
    templates: tpl
  }, { kch: '9988080', kcmc: '咖啡文化', kklxdm: '10', rwlx: '2', do_jxb_id: 'ENC_KF' });
  eq(lockDropOk, false, '锁定课程拒绝调用退选接口');
  eq(lockDropCalls, 0, '锁定课程退选零网络请求');
  var lockQuotaDrops = 0;
  await c.resolveQuotaLimit({
    api: {
      post: async function (u) {
        if (u.indexOf('tuik') > -1) lockQuotaDrops++;
        return [{ kch: '9988080', jxb_id: 'J_KF', kcmc: '咖啡文化', kklxdm: '10', rwlx: '2', do_jxb_id: 'ENC_KF' }];
      },
      submit: async function () {}
    },
    templates: tpl,
    state: {
      autoReplaceQuota: true,
      lockedCourses: lockedList,
      targets: match.buildTargets({ kch: '9981201,9988080' }).list,
      njdm: [],
      claim: { '9981201': true },
      selected: {}
    },
    log: function () {},
    notify: function () {},
    markCooldown: function () {},
    handleSubmitResult: async function () {},
    sleep: async function () {}
  }, { kch: '9981201', kcmc: '数据结构' }, { yxzrs: '59', jxbrl: '60' }, '最高选课门次限制', 0);
  eq(lockQuotaDrops, 0, '自动换选遇到锁定旧课时安全放弃不退选');
  var unlockedList = cfgIo.upsertLockedCourse(lockedList, lockItem, false);
  eq(unlockedList.length, 0, '仅人工解除锁定后才移除锁定');
  var snapLocked = rtMod.buildRuntimeSnapshot({
    phase: 'scanning',
    scanCount: 1,
    targets: match.buildTargets({ kch: '9988080' }).list,
    lockedCourses: lockedList,
    rawChoosed: [{ kch: '9988080', jxb_id: 'J_KF', kcmc: '咖啡文化' }],
    lastHits: [{ kl: '10', prio: 0, rule: { type: 'kch', value: '9988080' }, course: { kch: '9988080', jxb_id: 'J_KF', kcmc: '咖啡文化' } }],
    now: nowTs
  });
  eq(snapLocked.choosed[0].locked, true, 'runtime_status 标记已选锁定状态');
  eq(snapLocked.matchedCourses[0].locked, true, 'runtime_status 标记命中锁定状态');

  console.log('--- notify.formatters ---');
  var ntf = require('./notify');
  var fullTxt = ntf.formatSubmitFailure('-1', '0,600E0D47C98B2794E065025056B8256B,60,', { yxzrs: '60', jxbrl: '60' });
  ok(fullTxt.indexOf('名额已满') > -1 && fullTxt.indexOf('60人') > -1, '0,jxb_id,60, 翻译为人类可读满员提示');
  var permTxt = ntf.formatSubmitFailure('0', '无操作权限！', {});
  ok(permTxt.indexOf('未彻底开闸') > -1, '无操作权限附带原因解释');
  var emptyNegTxt = ntf.formatSubmitFailure('-1', '', { yxzrs: '70', jxbrl: '70' });
  ok(emptyNegTxt.indexOf('70/70人') > -1, '空 msg 的 flag=-1 附带人数详情');
  var timeoutTxt = ntf.formatErrorSummary(new Error('apiRequestContext.post: Timeout 7000ms exceeded.\nCall log:\n  - -> POST https://jwxt/...\n    - cookie: secret'));
  eq(timeoutTxt.indexOf('Call log'), -1, '过滤 Playwright Call log cookie 刷屏');
  ok(timeoutTxt.indexOf('请求超时') > -1, 'Timeout 翻译为请求超时说明');
  var err901 = ntf.formatErrorSummary(new Error('HTTP 901'));
  ok(err901.indexOf('挤下线') > -1, 'HTTP 901 解释为会话失效/挤下线');

  console.log('--- vacancy_probe ---');
  var vp = require('./vacancy_probe');
  eq(vp.classifyFailureReason('-1', '0,J1,60,', { yxzrs: '60', jxbrl: '60' }), 'vacancy', '满员提交返回归类 vacancy');
  eq(vp.classifyFailureReason('-1', '与其他课程上课时间冲突', { yxzrs: '5', jxbrl: '50' }), 'conflict', '时间冲突归类 conflict');
  eq(vp.classifyFailureReason('-1', '超过通识选修课本学期本专业最高选课门次限制', { yxzrs: '5', jxbrl: '50' }), 'quota_limit', '门次超限归类 quota_limit');
  eq(vp.classifyFailureReason('0', '无操作权限！', { yxzrs: '10', jxbrl: '60' }), 'other', '非满员无权限归类 other');
  eq(vp.canWakeSubmitDetail({ do_jxb_id: 'E1', yxzrs: '59', jxbrl: '60' }), true, '59/60 有加密ID允许唤醒提交');
  eq(vp.canWakeSubmitDetail({ do_jxb_id: 'E1', yxzrs: '0', jxbrl: '60' }), true, '0/60 零人已选也能唤醒提交');
  eq(vp.canWakeSubmitDetail({ do_jxb_id: 'E1', yxzrs: '60', jxbrl: '60' }), false, '60/60 满员不唤醒提交');
  eq(vp.isConfirmedFullDetail({ yxzrs: '60', jxbrl: '60' }), true, '60/60 识别为明确满员');
  eq(vp.isConfirmedFullDetail({ yxzrs: '59', jxbrl: '60' }), false, '59/60 不视为满员');
  ok(vp.jitterCooldownMs(30000, 0) < vp.jitterCooldownMs(30000, 1), '冷却错峰抖动生效');

  var cdState = { cooldown: {}, cooldownReason: {} };
  vp.setCooldownEntry(cdState, '9981201', 30000, 'vacancy');
  var probeVac = vp.inspectCourseCooldown(cdState, { kch: '9981201' }, Date.now());
  eq(probeVac.active, true, 'vacancy 冷却状态 active=true');
  eq(probeVac.canProbe, true, 'vacancy 冷却允许每轮查详情');
  var wakeHit = vp.selectWakeCandidates([
    { jxb_id: 'J_FULL', do_jxb_id: 'E1', yxzrs: '60', jxbrl: '60' },
    { jxb_id: 'J_OPEN', do_jxb_id: 'E2', yxzrs: '59', jxbrl: '60' }
  ], cdState, { kch: '9981201' }, [], Date.now());
  eq(wakeHit.length, 1, '仅筛选有空余 yxzrs < jxbrl 班唤醒');
  eq(wakeHit[0].jxb_id, 'J_OPEN', '准确命中空余班 J_OPEN');

  vp.setCooldownEntry(cdState, '9988010', 30000, 'quota_limit');
  eq(vp.inspectCourseCooldown(cdState, { kch: '9988010' }, Date.now()).canProbe, false, '未开自动换选的门次超限保留冷却不探测');
  vp.setCooldownEntry(cdState, '9980104', 60000, 'conflict');
  eq(vp.inspectCourseCooldown(cdState, { kch: '9980104' }, Date.now()).canProbe, false, '未开冲突退选保留冷却不探测');

  var qrReasons = [];
  await c.resolveQuotaLimit({
    api: { post: async function () { return []; }, submit: async function () {} },
    templates: tpl,
    state: { autoReplaceQuota: true, targets: match.buildTargets({ kch: '9981201' }).list, njdm: [], claim: {} },
    log: function () {},
    notify: function () {},
    markCooldown: function (cObj, ms, dObj, reason) { qrReasons.push(reason); },
    handleSubmitResult: async function () {},
    sleep: async function () {}
  }, { kch: '9981201', kcmc: '数据结构' }, { yxzrs: '60', jxbrl: '60' }, '最高选课门次限制', 0);
  eq(qrReasons[0], 'vacancy', '开启换选但高优课满员 60/60 时标记 vacancy 冷却以便继续盯盘');

  console.log('--- live_query.autoSelectMatchedTargets ---');
  var lq = require('./live_query');
  var matchLiveRes = vp.matchOpenItemsToTargets([
    { kch: '9980104', jxb_id: 'J1', kcmc: '现场卫生救护', timeText: '星期二第7-8节{1-17周}', status: 'open', remaining: 5, selectState: 'none' },
    { kch: '9980104', jxb_id: 'J2', kcmc: '现场卫生救护', timeText: '星期三第7-8节{1-17周}', status: 'open', remaining: 5, selectState: 'none' },
    { kch: '9988099', jxb_id: 'J3', kcmc: '无关课程', timeText: '星期一第1-2节', status: 'open', remaining: 10, selectState: 'none' }
  ], { targets: { kch: '9980104@2-7-8' } });
  eq(matchLiveRes.matchedOpenTargets.length, 1, '空余目标过滤严格匹配 @2-7-8');
  eq(matchLiveRes.matchedOpenTargets[0].jxb_id, 'J1', '命中精确空余班 J1');

  var drySubmits = 0;
  var dryRes = await lq.autoSelectMatchedTargets({
    apiPost: async function () { drySubmits++; return {}; },
    templates: Object.assign({}, tpl, { query: { kklxdm: '10' } }),
    cfg: { dryRun: true, targets: { kch: '9980104@2-7-8' } },
    matchedOpenTargets: matchLiveRes.matchedOpenTargets,
    choosed: []
  });
  eq(drySubmits, 0, '干跑模式空余直选零提交请求');
  eq(dryRes.selected.length, 0, '干跑模式不选中任何课');

  var autoSubmits = 0;
  var autoRes = await lq.autoSelectMatchedTargets({
    apiPost: async function (u) {
      if (u.indexOf('cxJxbWithKch') > -1) {
        return [{ jxb_id: 'J1', do_jxb_id: 'ENC_J1', yxzrs: '3', jxbrl: '50', sksj: '星期二第7-8节{1-17周}' }];
      }
      if (u.indexOf('xkBcZy') > -1) {
        autoSubmits++;
        return { flag: '1' };
      }
      if (u.indexOf('ChoosedDisplay') > -1) {
        return [{ kch: '9980104', jxb_id: 'J1', kcmc: '现场卫生救护', sksj: '星期二第7-8节{1-17周}', kklxdm: '10', rwlx: '2' }];
      }
      return [];
    },
    templates: Object.assign({}, tpl, { query: { kklxdm: '10' } }),
    cfg: { dryRun: false, targets: { kch: '9980104@2-7-8' } },
    matchedOpenTargets: matchLiveRes.matchedOpenTargets,
    choosed: [],
    cooldownState: { cooldown: {}, cooldownReason: {} }
  });
  eq(autoSubmits, 1, '实跑模式空余发现未满目标课立即提交');
  eq(autoRes.selected.length, 1, '实跑空余直选成功记录 1 门');

  console.log('--- runtime_status.detailFallback ---');
  var snapRtFall = rtMod.buildRuntimeSnapshot({
    phase: 'scanning',
    scanCount: 2,
    targets: match.buildTargets({ kch: '9902416, 9981201, 9980104' }).list,
    rawChoosed: [
      { kch: '9902416', jxb_id: 'J_990', kcmc: '办公自动化', jsxx: '002/刘老师/讲师', sksj: '星期四第3-4节{1-17周}', jxdd: '机房201', xf: '2.0' }
    ],
    lastHits: [
      { kl: '10', prio: 0, rule: { type: 'kch', value: '9902416' }, course: { kch: '9902416', jxb_id: 'J_990', kcmc: '办公自动化' } },
      { kl: '10', prio: 1, rule: { type: 'kch', value: '9981201' }, course: { kch: '9981201', jxb_id: 'J_DS', kcmc: '数据结构' } },
      { kl: '10', prio: 2, rule: { type: 'kch', value: '9980104' }, course: { kch: '9980104', jxb_id: 'J_WYL', kcmc: '现场卫生救护' } }
    ],
    detailCache: { J_DS: { jxb_id: 'J_DS', yxzrs: '60', jxbrl: '60', sksj: '--' } },
    cooldownMap: { J_DS: nowTs + 25000 },
    cooldownReasonMap: { J_DS: 'vacancy' },
    now: nowTs
  });
  eq(snapRtFall.matchedCourses[0].timeText, '星期四第3-4节{1-17周}', '已选命中课缺详情时自动回填 Choosed 上课时间');
  eq(snapRtFall.matchedCourses[0].hasDetail, true, '已回填已选课程标记 hasDetail=true');
  eq(snapRtFall.matchedCourses[2].hasDetail, false, '未抓取详情的课程标记 hasDetail=false 避免误报无固定时间');
  eq(snapRtFall.matchedCourses[1].cooldownReason, 'vacancy', 'runtime_status 透传 vacancy 盯盘原因');
  ok(snapRtFall.pollingRules[1].statusLabel.indexOf('盯盘空位') > -1, '轮询规则区分每轮盯盘与硬冷却');

  console.log('--- quota_stop_and_rollback ---');
  var rbTargets = match.buildTargets({ kch: '9981201, 9988010, 9902416' }).list;
  var lowestPicked = c.findLowestVictim([
    { kch: '9988010', kcmc: '艺术导论', kklxdm: '10', rwlx: '2', do_jxb_id: 'E_YS' },
    { kch: '9902416', kcmc: '办公自动化', kklxdm: '10', rwlx: '2', do_jxb_id: 'E_BG' },
    { kch: '9999999', kcmc: '锁定的更低优课', kklxdm: '10', rwlx: '2', do_jxb_id: 'E_LK' }
  ], { targets: rbTargets, njdm: [], lockedCourses: [{ kch: '9999999' }] }, 0, { kch: '9981201' });
  eq(lowestPicked && lowestPicked.kch, '9902416', '跳过锁定课程并精确挑出顺位最低可退课 9902416');

  // 退旧报新失败时立即把退掉的旧课报回来
  var rbEvents = [];
  var rbReasonMap = {};
  var rbState = {
    autoReplaceQuota: true,
    targets: rbTargets,
    njdm: [],
    lockedCourses: [],
    claim: { '9981201': true, '9902416': true },
    selected: { '9902416': '办公自动化' }
  };
  var rbSwapOk = await c.resolveQuotaLimit({
    api: {
      post: async function (u) {
        if (u.indexOf('ChoosedDisplay') > -1) {
          return [{ kch: '9902416', kch_id: '9902416', jxb_id: 'J_BAK', kcmc: '办公自动化', kklxdm: '10', rwlx: '2', xf: '2', do_jxb_id: 'ENC_BAK_OLD' }];
        }
        if (u.indexOf('tuik') > -1) { rbEvents.push('drop:9902416'); return '1'; }
        if (u.indexOf('cxJxbWithKch') > -1) {
          rbEvents.push('jxb:9902416');
          return [{ jxb_id: 'J_BAK', do_jxb_id: 'ENC_RB_FRESH' }];
        }
        return '1';
      },
      submit: async function (courseObj, detailObj) {
        rbEvents.push('submit:' + courseObj.kch + ':' + detailObj.do_jxb_id);
        if (courseObj.kch === '9981201') return { flag: '-1', msg: '0,J_NEW,60,' };
        if (courseObj.kch === '9902416' && detailObj.do_jxb_id === 'ENC_RB_FRESH') return { flag: '1' };
        return { flag: '-1' };
      }
    },
    templates: tpl,
    state: rbState,
    log: function () {},
    notify: function () {},
    markCooldown: function (cObj, ms, dObj, reason) { rbReasonMap[cObj.kch] = reason; },
    onRollback: function (v) { rbEvents.push('rolled_back:' + v.kch); },
    onSwapFailed: function () { rbEvents.push('swap_failed_recorded'); },
    handleSubmitResult: async function () {},
    sleep: async function () {}
  }, { kch: '9981201', kcmc: '数据结构' }, { jxb_id: 'J_NEW', do_jxb_id: 'ENC_NEW', yxzrs: '59', jxbrl: '60' }, '最高选课门次限制', 0);
  eq(rbSwapOk, false, '新课抢选失败返回 swap=false');
  eq(rbState.serverQuotaFull, true, '门次上限状态标记 serverQuotaFull=true');
  eq(rbState.claim['9902416'], true, '回滚后恢复原课 claim 选中状态');
  eq(rbState.selected['9902416'], '办公自动化', '回滚后恢复原课 selected 记录');
  eq(rbState.claim['9981201'], false, '新课失败释放 claim 允许下轮继续盯盘');
  eq(rbReasonMap['9981201'], 'vacancy', '新课满员失败回退为 vacancy 盯盘理由');
  ok(rbEvents.join('|') === 'drop:9902416|submit:9981201:ENC_NEW|jxb:9902416|submit:9902416:ENC_RB_FRESH|rolled_back:9902416|swap_failed_recorded', '严格按 退旧->报新(败)->查新ID->报回原课->恢复状态 顺序执行');

  // 触及上限后（未开启自动换选）停掉轮报：同轮后续低顺位和下一轮均不再调用 submit
  var stopCdState = { cooldown: {}, cooldownReason: {}, serverQuotaFull: false };
  var stopSubmitCalls = 0;
  var stopTargets = vp.matchOpenItemsToTargets([
    { kch: '9988010', jxb_id: 'J_YS', kcmc: '艺术导论', status: 'open', remaining: 5, selectState: 'none' },
    { kch: '9902416', jxb_id: 'J_BG', kcmc: '办公自动化', status: 'open', remaining: 8, selectState: 'none' }
  ], { targets: { kch: '9988010, 9902416' } }).matchedOpenTargets;
  await lq.autoSelectMatchedTargets({
    apiPost: async function (u) {
      if (u.indexOf('cxJxbWithKch') > -1) return [{ jxb_id: 'J_YS', do_jxb_id: 'ENC_YS', yxzrs: '5', jxbrl: '70' }];
      if (u.indexOf('xkBcZy') > -1) { stopSubmitCalls++; return { flag: '-1', msg: '超过通识选修课本学期本专业最高选课门次限制，不可选！' }; }
      return [];
    },
    templates: Object.assign({}, tpl, { query: { kklxdm: '10' } }),
    cfg: { dryRun: false, autoReplaceQuota: false, targets: { kch: '9988010, 9902416' } },
    matchedOpenTargets: stopTargets,
    choosed: [],
    cooldownState: stopCdState
  });
  eq(stopSubmitCalls, 1, '第1条遇最高选课门次限制后立刻停掉同轮后续报名');
  eq(stopCdState.serverQuotaFull, true, '记录 serverQuotaFull=true');
  await lq.autoSelectMatchedTargets({
    apiPost: async function (u) {
      if (u.indexOf('xkBcZy') > -1) stopSubmitCalls++;
      return [];
    },
    templates: Object.assign({}, tpl, { query: { kklxdm: '10' } }),
    cfg: { dryRun: false, autoReplaceQuota: false, targets: { kch: '9988010, 9902416' } },
    matchedOpenTargets: stopTargets,
    choosed: [],
    cooldownState: stopCdState
  });
  eq(stopSubmitCalls, 1, '已达门次上限后下轮不再轮报提交');

  // runtime_status 在上限停报 vs 上限换选时的区分标注
  var snapStop = rtMod.buildRuntimeSnapshot({
    phase: 'server_quota_full',
    scanCount: 5,
    serverQuotaFull: true,
    autoReplaceQuota: true,
    targets: rbTargets,
    rawChoosed: [{ kch: '9988010', jxb_id: 'J_YS', kcmc: '艺术导论', kklxdm: '10', rwlx: '2', do_jxb_id: 'E_YS' }],
    lastHits: [
      { kl: '10', prio: 0, rule: rbTargets[0], course: { kch: '9981201', jxb_id: 'J_DS', kcmc: '数据结构' } },
      { kl: '10', prio: 2, rule: rbTargets[2], course: { kch: '9902416', jxb_id: 'J_BG', kcmc: '办公自动化' } }
    ],
    now: nowTs
  });
  eq(snapStop.matchedCourses[0].actionLabel, '高优盯盘·等空位换选', '比已选课程优先级更高时继续盯盘等空位');
  eq(snapStop.matchedCourses[1].actionState, 'quota_stopped', '比已选课程优先级更低时彻底停轮报');

  console.log('--- planQuotaSwap_conflict_precheck ---');
  var swapTargets3 = match.buildTargets({ kch: '9981201, 9988010, 9902416' }).list;
  var swapChoosed = [
    { kch: '9988010', kcmc: '艺术导论', sksj: '星期二第7-8节{1-17周}', kklxdm: '10', rwlx: '2', do_jxb_id: 'E_YS' },
    { kch: '9902416', kcmc: '办公自动化', sksj: '星期三第3-4节{1-17周}', kklxdm: '10', rwlx: '2', do_jxb_id: 'E_BG' }
  ];
  var planConfTarget = c.planQuotaSwap(swapChoosed, { targets: swapTargets3, njdm: [], lockedCourses: [] }, 0, { kch: '9981201' }, { sksj: '星期二第7-8节{1-17周}' });
  eq(planConfTarget.victim && planConfTarget.victim.kch, '9988010', '时间冲突预检：优先退掉与新课冲突的 9988010 而非最低优 9902416');
  eq(planConfTarget.conflictTargeted, true, '标记命中冲突定向换选');

  var planConfLocked = c.planQuotaSwap(swapChoosed, { targets: swapTargets3, njdm: [], lockedCourses: [{ kch: '9988010' }] }, 0, { kch: '9981201' }, { sksj: '星期二第7-8节{1-17周}' });
  eq(planConfLocked.victim, null, '冲突课已人工锁定时跳过换选不误退他课');
  eq(planConfLocked.conflictBlocked, true, '标记被受保护冲突阻断');

  var planConfMulti = c.planQuotaSwap(swapChoosed, { targets: swapTargets3, njdm: [], lockedCourses: [] }, 0, { kch: '9981201' }, { sksj: '星期二第7-8节{1-17周}<br/>星期三第3-4节{1-17周}' });
  eq(planConfMulti.victim, null, '同时与两门课冲突时单退无法解决安全放弃');

  console.log('--- live_query.annotateConflictsWithChoosed ---');
  var liveListConf = [
    { kch: '9980104', kcmc: '现场卫生救护(同课他班)', timeText: '星期二第7-8节{1-17周}', selectState: 'other_class' },
    { kch: '9988080', kcmc: '咖啡文化', timeText: '星期二第7-8节{1-17周}', selectState: 'none' },
    { kch: '9988099', kcmc: '健康教育', timeText: '星期四第1-2节{1-17周}', selectState: 'none' }
  ];
  lq.annotateConflictsWithChoosed(liveListConf, [{ kch: '9980104', kcmc: '现场卫生救护', timeText: '星期二第7-8节{1-17周}' }]);
  eq(liveListConf[0].conflictWithChoosed, false, '同课平行班不误报自我时间冲突');
  eq(liveListConf[1].conflictWithChoosed, true, '空余课程检测到与已选课周二7-8节冲突');
  eq(liveListConf[1].conflictCourses[0], '现场卫生救护', '标明具体冲突课程名称');
  eq(liveListConf[2].conflictWithChoosed, false, '非重叠时间课程不标记冲突');

  console.log('--- config_io.quick_target_ops ---');
  var baseQuickCfg = cfgIo.normalizeAndValidate({
    base: 'https://jwxt.example.edu.cn/jwglxt',
    targets: { kch: '9981201, 9980104@2-7-8', kw: '网络安全, 信息安全', priorityMode: 'kch_first' },
    kklxdm: '10'
  }).config;
  var addedCfg = cfgIo.addTargetEntry(baseQuickCfg, { kch: '9988080', timeSpec: '3-10-11', kklxdm: '04' });
  eq(addedCfg.ok, true, 'addTargetEntry 校验通过');
  ok(addedCfg.config.targets.kch.indexOf('9988080@3-10-11') > -1, '正确追加 9988080@3-10-11');
  ok(Array.isArray(addedCfg.config.kklxdm) && addedCfg.config.kklxdm.indexOf('04') > -1, '自动补齐新类别 04');
  var promUp = cfgIo.promoteTargetRule(addedCfg.config, { ruleType: 'kch', ruleValue: '9980104', rawFilter: '2-7-8', mode: 'up' });
  eq(promUp.ok, true, 'promoteTargetRule up 成功');
  eq(match.buildTargets(promUp.config.targets).list[0].value, '9980104', '上移后 9980104 升至第 1 位');
  var promTopKw = cfgIo.promoteTargetRule(promUp.config, { ruleType: 'kw', ruleValue: '信息安全', rawFilter: '', mode: 'top' });
  eq(promTopKw.ok, true, 'promoteTargetRule kw top 成功');
  eq(promTopKw.config.targets.priorityMode, 'kw_first', '置顶关键词自动切换 priorityMode=kw_first');
  eq(match.buildTargets(promTopKw.config.targets).list[0].value, '信息安全', '置顶后 信息安全 成为全局第 1 顺位');

  console.log('--- runtime_status.reapplyConfigToSnapshot & grab_startup ---');
  var snapBeforeProm = rtMod.buildRuntimeSnapshot({
    phase: 'stopped',
    scanCount: 2,
    targets: match.buildTargets({ kch: '9981201, 9980104' }).list,
    lastHits: [
      { kl: '10', prio: 0, rule: { type: 'kch', value: '9981201' }, course: { kch: '9981201', jxb_id: 'J_DS', kcmc: '数据结构' } },
      { kl: '10', prio: 1, rule: { type: 'kch', value: '9980104' }, course: { kch: '9980104', jxb_id: 'J_WS', kcmc: '现场卫生救护' } }
    ],
    cooldownMap: { J_WS: nowTs + 20000 },
    cooldownReasonMap: { J_WS: 'quota_limit' },
    now: nowTs
  });
  var snapReapplied = rtMod.reapplyConfigToSnapshot(snapBeforeProm, {
    targets: { kch: '9980104, 9981201', priorityMode: 'kch_first' },
    dryRun: false,
    lockedCourses: [{ kch: '9981201' }]
  }, { resetCooldowns: true, now: nowTs + 100 });
  eq(snapReapplied.matchedCourses[0].kch, '9980104', '调整顺位后即时快照首位变为 9980104');
  eq(snapReapplied.matchedCourses[0].prio, 0, '即时快照重新计算命中顺位 prio=0');
  eq(snapReapplied.matchedCourses[0].cooldownUntil, 0, '即时快照清冷却复位状态');
  eq(snapReapplied.matchedCourses[1].locked, true, '即时快照同步人工锁定态');
  eq(snapReapplied.pollingRules[0].value, '9980104', '即时快照轮询规则同步升至第 1 条');

  var os = require('os');
  var cp = require('child_process');
  var tmpGrabCfg = path.join(os.tmpdir(), 'grab_boot_test_' + process.pid + '.json');
  fs.writeFileSync(tmpGrabCfg, JSON.stringify({
    base: 'https://jwxt.example.edu.cn/jwglxt',
    targets: { kch: '100101' }
  }), 'utf8');
  var bootRun = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'grab.js'), '--config', tmpGrabCfg], {
    encoding: 'utf8',
    timeout: 8000
  });
  try { fs.unlinkSync(tmpGrabCfg); } catch (eUnlink) {}
  eq(bootRun.status, 1, 'grab.js 示例地址检查正常退出码 1');
  ok(String(bootRun.stderr || '').indexOf('请先将配置文件中的 base 修改') > -1 && String(bootRun.stderr || '').indexOf('TypeError') === -1, 'grab.js 启动初始化不抛出 TypeError 并给出示例地址提示');
}

runAsyncTests().then(function () {
  console.log('');
  console.log('通过 ' + passed + '，失败 ' + failed);
  process.exit(failed ? 1 : 0);
}).catch(function (e) {
  console.error(e);
  process.exit(1);
});
