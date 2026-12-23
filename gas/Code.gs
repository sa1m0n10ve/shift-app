/**
 * シフト管理アプリ:スプレッドシート側のスクリプト
 *
 * 使い方(くわしくは README.md):
 *  1. スプレッドシートの「拡張機能 → Apps Script」にこのファイルの中身を貼り付ける
 *  2. 関数「setup」を1回実行する(シートが3枚できる)
 *  3. 「スタッフ」シートに名前を入れる(B列に月の目安回数、C列にメモを書いてもよい)
 *  4. 「プロジェクトの設定 → スクリプト プロパティ」に ADMIN_PASSWORD(管理画面のパスワード)を追加する
 *  5. 「デプロイ → 新しいデプロイ → ウェブアプリ」で公開し、URL を js/config.js の API_URL に貼る
 */

var SHEET = {
  staff: 'スタッフ',
  submissions: '提出データ',
  schedules: 'シフトデータ',
};

var SHIFT_SHORT = { early: '早', late: '遅', any: '可' };

// ---------- 最初に1回だけ実行する ----------
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet_(ss, SHEET.staff, ['名前', '月の目安', 'メモ'], []);
  ensureSheet_(ss, SHEET.submissions, ['月', '名前', '希望(データ)', '希望(読みやすい形)', '連絡事項', '更新日時'], []);
  ensureSheet_(ss, SHEET.schedules, ['月', 'データ', '公開', '更新日時'], []);
}

function ensureSheet_(ss, name, header, rows) {
  var sheet = ss.getSheetByName(name);
  if (sheet) return sheet;
  sheet = ss.insertSheet(name);
  // 「2026-12」が日付に化けないよう、全体を文字列の書式にしておく
  sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).setNumberFormat('@');
  sheet.appendRow(header);
  rows.forEach(function (row) {
    sheet.appendRow(row);
  });
  sheet.setFrozenRows(1);
  return sheet;
}

// ---------- アプリからの通信の入口 ----------
function doPost(e) {
  var result;
  try {
    var req = JSON.parse(e.postData.contents);
    result = { data: handle_(req) };
  } catch (err) {
    result = { error: err.message || String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('shift-app is running');
}

function handle_(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  // 提出と確定シフトの閲覧はリンクだけで使える。
  // 全員の提出内容の読み出しとシフトの保存は、管理パスワードが必要(requireAdmin_)
  switch (req.action) {
    case 'batch':
      // 同時に来た問い合わせをまとめて処理する(1回の通信で済ませるため)
      return (req.requests || []).slice(0, 10).map(function (one) {
        try {
          if (one.action === 'batch') throw new Error('不明な操作です');
          return { data: handle_(one) };
        } catch (err) {
          return { error: err.message || String(err) };
        }
      });

    case 'login':
      return { staff: getStaff_(ss) };

    case 'staffInfo':
      requireAdmin_(req);
      return getStaffInfo_(ss);

    case 'getSubmission':
      return findSubmission_(ss, checkMonth_(req.month), String(req.name));

    case 'saveSubmission':
      return withLock_(function () {
        return saveSubmission_(ss, req.submission);
      });

    case 'checkAdmin':
      requireAdmin_(req);
      return { ok: true };

    case 'listSubmissions':
      requireAdmin_(req);
      return listSubmissions_(ss, checkMonth_(req.month));

    case 'getSchedule':
      return getSchedule_(ss, checkMonth_(req.month));

    case 'saveSchedule':
      requireAdmin_(req);
      return withLock_(function () {
        return saveSchedule_(ss, req.schedule);
      });

    case 'debug':
      requireAdmin_(req);
      return debug_(ss);

    default:
      throw new Error('不明な操作です');
  }
}

// 管理パスワードの確認。パスワードはコードに書かず、
// Apps Script の「プロジェクトの設定 → スクリプト プロパティ」に ADMIN_PASSWORD として入れておく
function requireAdmin_(req) {
  var password = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (!password) throw new Error('管理パスワードが設定されていません(スクリプト プロパティ ADMIN_PASSWORD)');
  if (String(req.password || '') !== password) {
    Utilities.sleep(1000); // 総当たりで試されにくくする
    throw new Error('パスワードが違います');
  }
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ---------- 共通の小道具 ----------
function checkMonth_(month) {
  month = String(month);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('月の形式が正しくありません');
  return month;
}

// シートが「2026-12」を日付に変えてしまっていても、「2026-12」の形に戻す
// (2026-12 / 2026/12/01 / 2026年12月 / 12/1/2026 のどれでも読める)
function monthText_(value) {
  var text = String(value);
  var m = text.match(/(\d{4})\D+(\d{1,2})/);
  if (!m) {
    var us = text.match(/(\d{1,2})\D+\d{1,2}\D+(\d{4})/);
    if (us) m = [null, us[2], us[1]];
  }
  if (!m) return text;
  return m[1] + '-' + (m[2].length === 1 ? '0' + m[2] : m[2]);
}

// 1行ぶんを「文字列」として書き込む(日付や数値に勝手に変換させない)
function writeRow_(sheet, rowNumber, values) {
  if (rowNumber > sheet.getMaxRows()) sheet.insertRowAfter(sheet.getMaxRows());
  var range = sheet.getRange(rowNumber, 1, 1, values.length);
  range.setNumberFormat('@');
  range.setValues([values]);
}

function getStaff_(ss) {
  return ss
    .getSheetByName(SHEET.staff)
    .getDataRange()
    .getDisplayValues()
    .slice(1)
    .map(function (row) {
      return String(row[0]).trim();
    })
    .filter(function (name) {
      return name !== '';
    });
}

// 管理画面用:名前・月の目安回数・メモ(パスワードが必要。バイト生の画面には出さない)
// 「スタッフ」シートの B列=月の目安、C列=メモ。見出しがなければ足しておく
function getStaffInfo_(ss) {
  var sheet = ss.getSheetByName(SHEET.staff);
  if (sheet.getRange(1, 2).getDisplayValue() === '' && sheet.getRange(1, 3).getDisplayValue() === '') {
    sheet.getRange(1, 2, 1, 2).setValues([['月の目安', 'メモ']]);
  }
  var rows = sheet.getRange(1, 1, Math.max(sheet.getLastRow(), 1), 3).getDisplayValues().slice(1);
  return rows
    .filter(function (row) {
      return String(row[0]).trim() !== '';
    })
    .map(function (row) {
      // 「8」「8回」「８回」のどれでも読めるようにする(全角数字は半角にする)
      var digits = String(row[1]).replace(/[０-９]/g, function (c) {
        return String.fromCharCode(c.charCodeAt(0) - 0xfee0);
      });
      var target = parseInt(digits.replace(/[^0-9]/g, ''), 10);
      return { name: String(row[0]).trim(), target: isNaN(target) ? null : target, memo: String(row[2]).trim() };
    });
}

function parseJson_(text, fallback) {
  try {
    return JSON.parse(text);
  } catch (err) {
    return fallback;
  }
}

// ---------- 提出データ ----------
function rowToSubmission_(row) {
  return {
    month: monthText_(row[0]),
    name: String(row[1]),
    days: parseJson_(row[2], {}),
    comment: String(row[4]),
    updatedAt: String(row[5]),
  };
}

function findSubmission_(ss, month, name) {
  var rows = ss.getSheetByName(SHEET.submissions).getDataRange().getDisplayValues();
  for (var i = rows.length - 1; i >= 1; i--) {
    if (monthText_(rows[i][0]) === month && String(rows[i][1]) === name) return rowToSubmission_(rows[i]);
  }
  return null;
}

function listSubmissions_(ss, month) {
  // 同じ人の行が複数あるときは、いちばん下(新しい方)だけを残す
  var byName = {};
  ss.getSheetByName(SHEET.submissions)
    .getDataRange()
    .getDisplayValues()
    .slice(1)
    .forEach(function (row) {
      if (monthText_(row[0]) === month) byName[String(row[1])] = rowToSubmission_(row);
    });
  return Object.keys(byName).map(function (name) {
    return byName[name];
  });
}

// 不具合調査用:各シートの先頭数行が、そのまま/表示上どう入っているかを返す
function debug_(ss) {
  var out = {};
  [SHEET.submissions, SHEET.schedules].forEach(function (name) {
    var range = ss.getSheetByName(name).getDataRange();
    var raw = range.getValues().slice(0, 6);
    var shown = range.getDisplayValues().slice(0, 6);
    out[name] = raw.map(function (row, i) {
      return {
        monthRaw: String(row[0]),
        monthType: Object.prototype.toString.call(row[0]),
        monthShown: shown[i][0],
        monthRead: monthText_(shown[i][0]),
      };
    });
  });
  out.timeZone = { script: Session.getScriptTimeZone(), sheet: ss.getSpreadsheetTimeZone() };
  return out;
}

function saveSubmission_(ss, sub) {
  var month = checkMonth_(sub.month);
  var name = String(sub.name).trim();
  if (getStaff_(ss).indexOf(name) === -1) throw new Error('「スタッフ」シートにない名前です:' + name);

  // 正しい形の日付と種類だけを残す
  var days = {};
  Object.keys(sub.days || {})
    .sort()
    .forEach(function (key) {
      if (key.indexOf(month + '-') === 0 && /^\d{4}-\d{2}-\d{2}$/.test(key) && SHIFT_SHORT[sub.days[key]]) {
        days[key] = sub.days[key];
      }
    });
  var readable = Object.keys(days)
    .map(function (key) {
      return Number(key.slice(8)) + SHIFT_SHORT[days[key]];
    })
    .join(' ');
  var comment = String(sub.comment || '').slice(0, 500);
  var updatedAt = new Date().toISOString();
  var values = [month, name, JSON.stringify(days), readable, comment, updatedAt];

  var sheet = ss.getSheetByName(SHEET.submissions);
  var rows = sheet.getDataRange().getDisplayValues();
  for (var i = rows.length - 1; i >= 1; i--) {
    if (monthText_(rows[i][0]) === month && String(rows[i][1]) === name) {
      writeRow_(sheet, i + 1, values);
      return rowToSubmission_(values);
    }
  }
  writeRow_(sheet, sheet.getLastRow() + 1, values);
  return rowToSubmission_(values);
}

// ---------- 確定シフト ----------
function getSchedule_(ss, month) {
  var rows = ss.getSheetByName(SHEET.schedules).getDataRange().getDisplayValues();
  for (var i = rows.length - 1; i >= 1; i--) {
    if (monthText_(rows[i][0]) !== month) continue;
    var schedule = parseJson_(rows[i][1], null);
    if (!schedule) return null;
    schedule.updatedAt = String(rows[i][3]);
    return schedule;
  }
  return null;
}

function saveSchedule_(ss, input) {
  var month = checkMonth_(input.month);
  var schedule = {
    month: month,
    assign: input.assign || {},
    closed: input.closed || [],
    published: !!input.published,
  };
  var updatedAt = new Date().toISOString();
  var values = [month, JSON.stringify(schedule), schedule.published ? '公開中' : '作成中', updatedAt];

  var sheet = ss.getSheetByName(SHEET.schedules);
  var rows = sheet.getDataRange().getDisplayValues();
  var written = false;
  for (var i = rows.length - 1; i >= 1; i--) {
    if (monthText_(rows[i][0]) === month) {
      writeRow_(sheet, i + 1, values);
      written = true;
      break;
    }
  }
  if (!written) writeRow_(sheet, sheet.getLastRow() + 1, values);
  schedule.updatedAt = updatedAt;
  return schedule;
}
