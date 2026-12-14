// lib/catalog_import.js — 零依赖解析教务处下发的 .xlsx 选课课程表 / .zip 附件压缩包
'use strict';
var zlib = require('zlib');
var schedule = require('./schedule');

function decodeZipName(buf, isUtf8) {
  if (isUtf8) return buf.toString('utf8');
  try {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('gb18030', { fatal: false }).decode(buf);
    }
  } catch (e) {}
  return buf.toString('utf8');
}

// 解析 ZIP 中央目录，返回 Map<name, Buffer>
function parseZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('文件不是有效的 ZIP / XLSX 压缩包');
  }
  var minOff = Math.max(0, buf.length - 65558);
  var eocd = -1;
  for (var i = buf.length - 22; i >= minOff; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('无法定位 ZIP 中央目录（文件可能损坏或非标准 .xlsx/.zip）');

  var totalEntries = buf.readUInt16LE(eocd + 10);
  var cdOffset = buf.readUInt32LE(eocd + 16);
  if (totalEntries === 0xffff || cdOffset === 0xffffffff) {
    throw new Error('暂不支持 Zip64 超大压缩包');
  }

  var entries = [];
  var pos = cdOffset;
  for (var idx = 0; idx < totalEntries && pos + 46 <= buf.length; idx++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    var flags = buf.readUInt16LE(pos + 8);
    var method = buf.readUInt16LE(pos + 10);
    var compSize = buf.readUInt32LE(pos + 20);
    var nameLen = buf.readUInt16LE(pos + 28);
    var extraLen = buf.readUInt16LE(pos + 30);
    var commentLen = buf.readUInt16LE(pos + 32);
    var localOff = buf.readUInt32LE(pos + 42);
    var nameBuf = buf.slice(pos + 46, pos + 46 + nameLen);
    var name = decodeZipName(nameBuf, (flags & 0x0800) !== 0).replace(/\\/g, '/');
    pos += 46 + nameLen + extraLen + commentLen;

    if (!name || /\/$/.test(name)) continue;
    if ((flags & 0x0001) !== 0) {
      throw new Error('暂不支持带密码加密的压缩文件: ' + name);
    }
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue;
    var lNameLen = buf.readUInt16LE(localOff + 26);
    var lExtraLen = buf.readUInt16LE(localOff + 28);
    var dataStart = localOff + 30 + lNameLen + lExtraLen;
    var dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) continue;

    var raw = buf.slice(dataStart, dataEnd);
    var content;
    if (method === 0) content = Buffer.from(raw);
    else if (method === 8) content = zlib.inflateRawSync(raw);
    else throw new Error('不支持的 ZIP 压缩算法 (' + method + '): ' + name);

    entries.push({ name: name, data: content });
  }
  return entries;
}

function decodeXml(str) {
  return String(str || '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (_, ent) {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    var code = ent.charAt(1) === 'x' || ent.charAt(1) === 'X'
      ? parseInt(ent.slice(2), 16)
      : parseInt(ent.slice(1), 10);
    return isNaN(code) ? _ : String.fromCodePoint(code);
  });
}

function parseAttrs(str) {
  var attrs = {};
  var re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  var m;
  while ((m = re.exec(str))) {
    attrs[m[1]] = decodeXml(m[2] != null ? m[2] : m[3]);
  }
  return attrs;
}

function colRefToIndex(ref) {
  var m = String(ref || '').match(/^([A-Za-z]+)/);
  if (!m) return -1;
  var letters = m[1].toUpperCase();
  var col = 0;
  for (var i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function extractTagsText(xml) {
  var out = '';
  var re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  var m;
  while ((m = re.exec(xml))) out += decodeXml(m[1]);
  return out;
}

function parseSharedStrings(xml) {
  var out = [];
  if (!xml) return out;
  var re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  var m;
  while ((m = re.exec(xml))) {
    var cleaned = m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    out.push(extractTagsText(cleaned).replace(/\r?\n/g, ' ').trim());
  }
  return out;
}

function parseWorksheetRows(xml, sharedStrings) {
  var rows = [];
  var rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  var rm;
  while ((rm = rowRe.exec(xml))) {
    var rowXml = rm[1];
    var cells = [];
    var seqCol = 0;
    var cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    var cm;
    while ((cm = cellRe.exec(rowXml))) {
      var attrs = parseAttrs(cm[1]);
      var colIdx = attrs.r ? colRefToIndex(attrs.r) : seqCol;
      if (colIdx < 0) colIdx = seqCol;
      seqCol = colIdx + 1;

      var inner = cm[2] || '';
      var type = attrs.t || '';
      var val = '';
      if (type === 's') {
        var vm = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        if (vm) {
          var sIdx = parseInt(vm[1], 10);
          val = sharedStrings[sIdx] != null ? sharedStrings[sIdx] : '';
        }
      } else if (type === 'inlineStr') {
        val = extractTagsText(inner);
      } else {
        var vm2 = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        if (vm2) {
          val = decodeXml(vm2[1]);
          if (type === 'b') val = val === '1' ? 'TRUE' : 'FALSE';
        }
      }
      val = String(val || '').replace(/\r?\n/g, ' ').trim();
      cells[colIdx] = val;
    }
    for (var i = 0; i < cells.length; i++) {
      if (cells[i] == null) cells[i] = '';
    }
    if (cells.some(Boolean)) rows.push(cells);
  }
  return rows;
}

function normalizeZipPath(target) {
  var p = String(target || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!p.startsWith('xl/') && !p.startsWith('_rels/')) p = 'xl/' + p.replace(/^\.\//, '');
  var parts = p.split('/');
  var stack = [];
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] === '.' || parts[i] === '') continue;
    if (parts[i] === '..') stack.pop();
    else stack.push(parts[i]);
  }
  return stack.join('/');
}

var HEADER_ALIASES = {
  kch: ['课程代码', '课程号', 'kch'],
  kcmc: ['课程', '课程名称', '课程名', 'kcmc'],
  college: ['开课学院', '开课单位', '开课院系', '学院'],
  credit: ['学分', 'xf'],
  teacher: ['教师', '任课教师', '上课教师', '主讲教师'],
  capacity: ['人数', '容量', '选课人数', '教学班人数'],
  location: ['上课地点', '教学地点', '教室', 'jxdd'],
  timeText: ['上课时间', 'sksj'],
  nature: ['课程性质'],
  remark: ['选课备注', '备注'],
  category: ['课程归属', '类别', '课程类别'],
  weeks: ['起始结束周', '周次'],
  allowTarget: ['面向对象', '面向年级专业'],
  restrictTarget: ['限制对象', '限选对象'],
  hours: ['课程总学时', '总学时', '学时']
};

function mapHeaderRow(row) {
  var colMap = {};
  var matched = 0;
  for (var c = 0; c < row.length; c++) {
    var h = String(row[c] || '').replace(/\s+/g, '').trim();
    if (!h) continue;
    var keys = Object.keys(HEADER_ALIASES);
    for (var k = 0; k < keys.length; k++) {
      var field = keys[k];
      if (colMap[field] != null) continue;
      if (HEADER_ALIASES[field].indexOf(h) > -1) {
        colMap[field] = c;
        matched++;
        break;
      }
    }
  }
  if (colMap.kch == null || colMap.kcmc == null || matched < 2) return null;
  return colMap;
}

function parseScheduleSlots(timeText) {
  var text = String(timeText || '').trim();
  if (!text) return { days: [], slots: [], timeSpecs: [] };
  var segs = schedule.parseSchedule(text);
  if (!segs || !segs.length) {
    // 兜底：不带 {周次} 的格式
    segs = [];
    text.split(/<br\s*\/?>|[;；\r\n]+/i).forEach(function (part) {
      var m = part.match(/星期([一二三四五六日天])第(\d+)(?:-(\d+))?节/);
      if (!m) return;
      segs.push({
        day: schedule.DAY_MAP[m[1]],
        start: parseInt(m[2], 10),
        end: m[3] ? parseInt(m[3], 10) : parseInt(m[2], 10)
      });
    });
  }
  var daySet = {};
  var slotSet = {};
  var specSet = {};
  var days = [];
  var slots = [];
  var timeSpecs = [];
  segs.forEach(function (s) {
    if (!daySet[s.day]) { daySet[s.day] = true; days.push(s.day); }
    var slotLabel = s.start === s.end ? (s.start + '节') : (s.start + '-' + s.end + '节');
    if (!slotSet[slotLabel]) { slotSet[slotLabel] = true; slots.push(slotLabel); }
    var spec = s.day + '-' + s.start + (s.end && s.end !== s.start ? '-' + s.end : '');
    if (!specSet[spec]) { specSet[spec] = true; timeSpecs.push(spec); }
  });
  return { days: days, slots: slots, timeSpecs: timeSpecs };
}

function buildCourseItem(colMap, row, sourceName, sheetName) {
  function get(f) { return colMap[f] != null ? String(row[colMap[f]] || '').trim() : ''; }
  var kch = get('kch');
  var kcmc = get('kcmc');
  if (!kch || !kcmc) return null;

  var timeText = get('timeText');
  var location = get('location');
  var teacher = get('teacher');
  var category = get('category');
  var nature = get('nature');
  var remark = get('remark');
  var parsedTime = parseScheduleSlots(timeText);
  var isOnline = !timeText || /在线课程|网络课|超星/.test(kcmc + ' ' + teacher + ' ' + remark);
  var isMicroMajor = /微专业/.test(category) || /微专业/.test(sourceName) || /微专业/.test(sheetName);

  return {
    kch: kch,
    kcmc: kcmc,
    college: get('college'),
    credit: get('credit').replace(/\.0+$/, ''),
    teacher: teacher,
    capacity: get('capacity'),
    location: location,
    timeText: timeText,
    nature: nature,
    remark: remark,
    category: category,
    weeks: get('weeks'),
    allowTarget: get('allowTarget'),
    restrictTarget: get('restrictTarget'),
    days: parsedTime.days,
    slots: parsedTime.slots,
    timeSpecs: parsedTime.timeSpecs,
    isOnline: isOnline,
    isMicroMajor: isMicroMajor,
    source: sourceName + (sheetName ? ' / ' + sheetName : '')
  };
}

function parseXlsxBuffer(buf, sourceName) {
  var entries = parseZipEntries(buf);
  var byPath = {};
  entries.forEach(function (e) { byPath[e.name] = e.data; });

  if (!byPath['xl/workbook.xml']) {
    throw new Error((sourceName || '文件') + ' 不是有效的 .xlsx 电子表格');
  }

  var sharedStrings = byPath['xl/sharedStrings.xml']
    ? parseSharedStrings(byPath['xl/sharedStrings.xml'].toString('utf8'))
    : [];

  var ridToTarget = {};
  if (byPath['xl/_rels/workbook.xml.rels']) {
    var relXml = byPath['xl/_rels/workbook.xml.rels'].toString('utf8');
    var relRe = /<Relationship\b([^>]*?)\/?>/g;
    var rm;
    while ((rm = relRe.exec(relXml))) {
      var ra = parseAttrs(rm[1]);
      if (ra.Id && ra.Target) ridToTarget[ra.Id] = normalizeZipPath(ra.Target);
    }
  }

  var wbXml = byPath['xl/workbook.xml'].toString('utf8');
  var sheets = [];
  var shRe = /<sheet\b([^>]*?)\/?>/g;
  var sm;
  while ((sm = shRe.exec(wbXml))) {
    var sa = parseAttrs(sm[1]);
    var rid = sa['r:id'] || sa.id;
    var target = rid && ridToTarget[rid];
    if (!target && sa.sheetId) target = 'xl/worksheets/sheet' + sa.sheetId + '.xml';
    if (target && byPath[target]) sheets.push({ name: sa.name || target, xml: byPath[target].toString('utf8') });
  }

  var items = [];
  var matchedSheets = 0;
  sheets.forEach(function (sh) {
    var rows = parseWorksheetRows(sh.xml, sharedStrings);
    var headerIdx = -1;
    var colMap = null;
    for (var i = 0; i < Math.min(rows.length, 10); i++) {
      colMap = mapHeaderRow(rows[i]);
      if (colMap) { headerIdx = i; break; }
    }
    if (!colMap) return;
    matchedSheets++;
    for (var r = headerIdx + 1; r < rows.length; r++) {
      var item = buildCourseItem(colMap, rows[r], sourceName || '课表.xlsx', sh.name);
      if (item) items.push(item);
    }
  });

  return { items: items, matchedSheets: matchedSheets, totalSheets: sheets.length };
}

function parseUploadedCatalog(filename, buf) {
  var lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.xlsx')) {
    var single = parseXlsxBuffer(buf, filename);
    if (!single.matchedSheets || !single.items.length) {
      throw new Error('未在「' + filename + '」中识别到包含“课程代码 / 课程”表头的选课列表');
    }
    return { items: single.items, parsedFiles: [filename], skippedFiles: [] };
  }
  if (lower.endsWith('.zip')) {
    var entries = parseZipEntries(buf);
    var allItems = [];
    var parsedFiles = [];
    var skippedFiles = [];
    entries.forEach(function (e) {
      var baseName = e.name.split('/').pop();
      if (!baseName || baseName.indexOf('~$') === 0 || e.name.indexOf('__MACOSX/') === 0) return;
      if (!/\.xlsx$/i.test(baseName)) return;
      try {
        var r = parseXlsxBuffer(e.data, baseName);
        if (r.matchedSheets && r.items.length) {
          allItems = allItems.concat(r.items);
          parsedFiles.push(baseName);
        } else {
          skippedFiles.push(baseName);
        }
      } catch (err) {
        skippedFiles.push(baseName);
      }
    });
    if (!allItems.length) {
      throw new Error('压缩包内未找到包含“课程代码 / 课程”表头的选课 .xlsx 表');
    }
    return { items: allItems, parsedFiles: parsedFiles, skippedFiles: skippedFiles };
  }
  throw new Error('仅支持导入 .xlsx 课表或包含选课 .xlsx 的 .zip 压缩包');
}

module.exports = {
  parseZipEntries: parseZipEntries,
  parseXlsxBuffer: parseXlsxBuffer,
  parseUploadedCatalog: parseUploadedCatalog,
  parseScheduleSlots: parseScheduleSlots
};
