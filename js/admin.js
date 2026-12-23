// 管理画面:提出状況の一覧とシフト作成
(() => {
  const $ = (id) => document.getElementById(id);
  const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
  const SLOTS = ['early', 'late']; // 毎日必要な枠(中番は ALL_SLOTS に含む)
  const pad = (n) => String(n).padStart(2, '0');

  const state = { year: 0, month: 0, subs: [], schedule: null, info: {} }; // info: { 名前: { target, memo } }
  const monthKey = () => state.year + '-' + pad(state.month + 1);
  const dateKey = (d) => monthKey() + '-' + pad(d);
  const lastDay = () => new Date(state.year, state.month + 1, 0).getDate();

  function init() {
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    state.year = target.getFullYear();
    state.month = target.getMonth();

    $('localNote').hidden = !Api.isLocal;
    $('prevMonth').addEventListener('click', () => moveMonth(-1));
    $('nextMonth').addEventListener('click', () => moveMonth(1));
    $('sampleBtn').addEventListener('click', addSamples);
    $('clearBtn').addEventListener('click', () => {
      if (!confirm('この端末に保存した提出データと作成中のシフトをすべて消します。よいですか?')) return;
      localStorage.removeItem('shiftapp:submissions');
      localStorage.removeItem('shiftapp:schedules');
      load();
    });
    $('autoBtn').addEventListener('click', autoAssign);
    $('resetBtn').addEventListener('click', () => {
      if (!confirm('この月の割り当てをすべてはずします。よいですか?')) return;
      state.schedule.assign = {};
      changed();
    });
    const savedFormat = localStorage.getItem(FORMAT_KEY);
    if (savedFormat) $('formatSelect').value = savedFormat;
    $('formatSelect').addEventListener('change', () => {
      localStorage.setItem(FORMAT_KEY, $('formatSelect').value);
      renderExport();
    });
    $('copyAllBtn').addEventListener('click', async () => {
      const text = exportItems().map((i) => i.label + ' ' + i.title).join('\n');
      if (await copyText(text)) toast('一覧をコピーしました');
    });
    $('icsBtn').addEventListener('click', downloadIcs);
    $('saveImgBtn').addEventListener('click', async () => {
      $('saveImgBtn').disabled = true;
      try {
        await Poster.save(state.schedule, state.year, state.month);
      } finally {
        $('saveImgBtn').disabled = false;
      }
    });
    $('printBtn').addEventListener('click', () => Poster.print(state.schedule, state.year, state.month));
    $('publishBtn').addEventListener('click', () => {
      state.schedule.published = !state.schedule.published;
      changed();
    });
    load();
  }

  async function moveMonth(diff) {
    await flushSave();
    const d = new Date(state.year, state.month + diff, 1);
    state.year = d.getFullYear();
    state.month = d.getMonth();
    load();
  }

  async function load() {
    try {
      const [subs, schedule, info] = await Promise.all([
        Api.listSubmissions(monthKey()),
        Api.getSchedule(monthKey()),
        // 目安とメモ。古いスクリプトで読めなくても、シフト作成は続けられる
        Api.staffInfo().catch(() => []),
      ]);
      state.subs = subs;
      state.selDay = 0; // 月が変わったら、選ぶ日も選び直す
      state.info = {};
      info.forEach((i) => (state.info[i.name] = i));
      state.schedule = schedule || { month: monthKey(), assign: {}, closed: [], published: false };
    } catch (e) {
      if (e.message === 'パスワードが違います') {
        // パスワードが変わった:覚えていたものを消して、入力し直してもらう
        Api.setAdminPassword('');
        location.reload();
        return;
      }
      state.subs = [];
      state.schedule = { month: monthKey(), assign: {}, closed: [], published: false };
      alert('読み込みに失敗しました:' + e.message);
    }
    setRuntimeClosed(state.schedule.closed);
    $('saveStatus').textContent = '';
    render();
  }

  // ---------- 保存(変更のたびに自動保存) ----------
  let saveTimer = null;
  let saving = Promise.resolve();

  function changed() {
    setRuntimeClosed(state.schedule.closed);
    render();
    $('saveStatus').textContent = '保存中…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(doSave, 600);
  }

  function doSave() {
    saveTimer = null;
    const snapshot = JSON.parse(JSON.stringify(state.schedule));
    saving = saving
      .then(() => Api.saveSchedule(snapshot))
      .then(() => {
        if (!saveTimer) $('saveStatus').textContent = '保存しました';
      })
      .catch((e) => {
        $('saveStatus').textContent = '保存に失敗しました:' + e.message;
      });
    return saving;
  }

  function flushSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      return doSave();
    }
    return saving;
  }

  // ---------- データの読み取り ----------
  function getAssign(key) {
    const a = state.schedule.assign;
    if (!a[key]) a[key] = { early: [], late: [] };
    return a[key];
  }

  // その日の希望者 { 名前: 'early' | 'late' | 'any' }
  function applicants(key) {
    const people = {};
    state.subs.forEach((s) => {
      if (s.days[key]) people[s.name] = s.days[key];
    });
    return people;
  }

  const hasAnyone = (a) => ALL_SLOTS.some((slot) => slotNames(a, slot).length > 0);

  function assignedSlot(key, name) {
    const a = state.schedule.assign[key];
    if (!a) return null;
    return ALL_SLOTS.find((slot) => slotNames(a, slot).includes(name)) || null;
  }

  // 早番・中番・遅番それぞれの日数 { 名前: { early, mid, late } }(休みの日は数えない)
  function slotCounts() {
    const counts = {};
    Object.entries(state.schedule.assign).forEach(([key, a]) => {
      if (isClosedDay(state.year, state.month, Number(key.slice(8)))) return;
      ALL_SLOTS.forEach((slot) =>
        slotNames(a, slot).forEach((n) => {
          if (!counts[n]) counts[n] = { early: 0, mid: 0, late: 0 };
          counts[n][slot]++;
        })
      );
    });
    return counts;
  }

  function assignedCounts() {
    const counts = {};
    Object.entries(slotCounts()).forEach(([n, c]) => (counts[n] = c.early + c.mid + c.late));
    return counts;
  }

  // ---------- 表示 ----------
  function render() {
    $('monthTitle').textContent = state.year + '年' + (state.month + 1) + '月';
    const deadline = new Date(state.year, state.month - 1, CONFIG.DEADLINE_DAY);
    $('deadline').textContent = '提出締切:' + (deadline.getMonth() + 1) + '月' + deadline.getDate() + '日';
    renderStaff();
    renderWorkCounts();
    renderDays();
    const pub = state.schedule.published;
    $('publishText').textContent = pub ? 'このシフトは公開中です(スタッフが見られます)' : 'このシフトはまだ非公開です(作成中)';
    $('publishBtn').textContent = pub ? '公開を取り消す' : 'シフトを公開する';
    $('publishBtn').classList.toggle('primary', !pub);
    renderExport();
  }

  // ---------- TimeTree用の出力 ----------
  const FORMAT_KEY = 'shiftapp:exportFormat';
  const copied = new Set(); // この画面を開いているあいだにコピーした日

  // 割り当てのある営業日だけを [{ day, key, label, title }] で返す
  function exportItems() {
    const format = $('formatSelect').value;
    const items = [];
    for (let d = 1; d <= lastDay(); d++) {
      if (isClosedDay(state.year, state.month, d)) continue;
      const key = dateKey(d);
      const a = state.schedule.assign[key];
      if (!hasAnyone(a)) continue;
      let title;
      if (format === 'names') {
        title = ALL_SLOTS.flatMap((slot) => slotNames(a, slot)).join('・');
      } else {
        // 例:田中早番　山田遅番
        title = ALL_SLOTS.flatMap((slot) => slotNames(a, slot).map((name) => name + SHIFT_TYPES[slot].label)).join('　');
      }
      const dow = WEEK[new Date(state.year, state.month, d).getDay()];
      items.push({ day: d, key, label: state.month + 1 + '/' + d + '(' + dow + ')', title });
    }
    return items;
  }

  function renderExport() {
    const items = exportItems();
    const box = $('exportList');
    box.innerHTML = '';
    $('exportCount').textContent = items.length + '日ぶん';
    $('copyAllBtn').disabled = $('icsBtn').disabled = items.length === 0;
    if (items.length === 0) {
      box.appendChild(el('p', 'day-empty', '割り当てのある日がまだありません。'));
      return;
    }
    items.forEach((item) => {
      const id = item.key + '|' + item.title;
      const row = el('div', 'export-row' + (copied.has(id) ? ' copied' : ''));
      row.appendChild(el('span', 'export-date', item.label));
      row.appendChild(el('span', 'export-title', item.title));
      const btn = el('button', 'sub-btn small', copied.has(id) ? 'コピー済み' : 'コピー');
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        if (await copyText(item.title)) {
          copied.add(id);
          toast(item.label + ' のタイトルをコピーしました');
          renderExport();
        }
      });
      row.appendChild(btn);
      box.appendChild(row);
    });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      // 古いブラウザや file:// で開いたとき用
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) toast('コピーできませんでした。文字を長押しして選んでください');
      return ok;
    }
  }

  // 終日の予定として .ics ファイルを作る
  function buildIcs(items) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    const esc = (s) => s.replace(/\\/g, '\\\\').replace(/,/g, '\\,').replace(/;/g, '\\;');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//shift-app//JA', 'CALSCALE:GREGORIAN'];
    items.forEach((item) => {
      const next = new Date(state.year, state.month, item.day + 1);
      const end = next.getFullYear() + pad(next.getMonth() + 1) + pad(next.getDate());
      lines.push(
        'BEGIN:VEVENT',
        'UID:shift-' + item.key + '@shift-app',
        'DTSTAMP:' + stamp,
        'DTSTART;VALUE=DATE:' + item.key.replace(/-/g, ''),
        'DTEND;VALUE=DATE:' + end,
        'SUMMARY:' + esc(item.title),
        'END:VEVENT'
      );
    });
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  function downloadIcs() {
    const blob = new Blob([buildIcs(exportItems())], { type: 'text/calendar;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'shift-' + monthKey() + '.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  let toastTimer;
  function toast(msg) {
    const node = $('toast');
    node.textContent = msg;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2500);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // 誰が提出済みか
  function renderStaff() {
    const list = $('staffList');
    list.innerHTML = '';
    const byName = {};
    state.subs.forEach((s) => (byName[s.name] = s));
    const counts = assignedCounts();
    // 設定にない名前で提出されたものも漏らさず出す
    const names = CONFIG.STAFF.concat(Object.keys(byName).filter((n) => !CONFIG.STAFF.includes(n)));
    let done = 0;
    names.forEach((name) => {
      const sub = byName[name];
      const li = el('li', 'staff-row' + (sub ? '' : ' pending'));
      const head = el('div', 'staff-head');
      head.appendChild(el('span', 'staff-name', name));
      if (sub) {
        done++;
        const t = new Date(sub.updatedAt);
        head.appendChild(el('span', 'badge ok', '提出済み'));
        head.appendChild(
          el('span', 'staff-meta', '希望 ' + Object.keys(sub.days).length + '日 → 確定 ' + (counts[name] || 0) + '日 ・ ' + (t.getMonth() + 1) + '/' + t.getDate() + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes()))
        );
      } else {
        head.appendChild(el('span', 'badge wait', '未提出(全日OFF扱い)'));
        if (counts[name]) head.appendChild(el('span', 'staff-meta', '確定 ' + counts[name] + '日'));
      }
      li.appendChild(head);
      const info = state.info[name];
      if (info && (info.memo || info.target != null)) {
        const memo = [info.target != null ? '月の目安 ' + info.target + '回' : '', info.memo].filter(Boolean).join(' ・ ');
        li.appendChild(el('p', 'staff-memo', memo));
      }
      if (sub && sub.comment) li.appendChild(el('p', 'staff-comment', sub.comment));
      list.appendChild(li);
    });
    $('submitCount').textContent = done + ' / ' + names.length + '人';
  }

  // 1人ずつの出勤日数(割り当てを変えるたびに数え直す)
  function renderWorkCounts() {
    const list = $('workCounts');
    list.innerHTML = '';
    const counts = slotCounts();
    // 希望を出した日数(店休日は数えない)。未提出の人は「未提出」
    const wished = {};
    state.subs.forEach((s) => {
      wished[s.name] = Object.keys(s.days).filter((k) => !isClosedDay(state.year, state.month, Number(k.slice(8)))).length;
    });
    const names = CONFIG.STAFF.concat(Object.keys(counts).filter((n) => !CONFIG.STAFF.includes(n)));
    names.forEach((name) => {
      const c = counts[name] || { early: 0, mid: 0, late: 0 };
      const total = c.early + c.mid + c.late;
      const info = state.info[name] || {};
      const target = info.target;
      const li = el('li', (total ? '' : 'zero') + (target != null && total > target ? ' over' : ''));
      li.appendChild(el('span', 'wc-name', name));
      li.appendChild(el('strong', null, target != null ? total + ' / ' + target + '日' : total + '日'));
      if (info.memo || target != null) {
        // 押すとメモを出す
        li.classList.add('has-memo');
        li.setAttribute('role', 'button');
        li.tabIndex = 0;
        const say = () => toast(name + ':' + [target != null ? '月の目安 ' + target + '回' : '', info.memo].filter(Boolean).join(' ・ '));
        li.addEventListener('click', say);
        li.addEventListener('keydown', (e) => e.key === 'Enter' && say());
      }
      li.appendChild(el('span', 'wc-detail', '早' + c.early + (c.mid ? ' 中' + c.mid : '') + ' 遅' + c.late));
      li.appendChild(el('span', 'wc-wish' + (name in wished ? '' : ' none'), name in wished ? '希望' + wished[name] + '日' : '未提出'));
      list.appendChild(li);
    });
  }

  // 日ごとの希望者と割り当て
  // シフト作成:上に月のカレンダー、押した日の編集欄をその下に出す
  function renderDays() {
    const box = $('dayList');
    box.innerHTML = '';
    let openDays = 0;
    let doneDays = 0;
    const rows = {};
    for (let d = 1; d <= lastDay(); d++) {
      const key = dateKey(d);
      const dow = new Date(state.year, state.month, d).getDay();
      const row = el('div', 'day-row');
      const date = el('div', 'day-date' + (dow === 0 ? ' sun' : dow === 6 ? ' sat' : ''));
      date.appendChild(el('span', 'day-num', String(d)));
      date.appendChild(el('span', 'day-dow', WEEK[dow]));
      row.appendChild(date);

      const body = el('div', 'day-body');
      row.appendChild(body);

      const regular = isRegularClosedDay(state.year, state.month, d) || CONFIG.EXTRA_CLOSED.includes(key);
      const opened = state.schedule.closed.includes(OPEN_PREFIX + key);
      if (regular && !opened) {
        row.classList.add('closed');
        body.appendChild(el('span', 'day-empty', '店休日'));
        row.appendChild(openButton(key, false));
      } else if (regular) {
        // 定休日の決まりでは休みだが、営業にした日(ふつうの営業日として扱う)
        openDays++;
        if (renderOpenDay(row, body, key)) doneDays++;
        row.appendChild(openButton(key, true));
      } else if (state.schedule.closed.includes(key)) {
        row.classList.add('closed');
        body.appendChild(el('span', 'day-empty', '店休日'));
        row.appendChild(closeButton(key, true));
      } else {
        openDays++;
        if (renderOpenDay(row, body, key)) doneDays++;
        row.appendChild(closeButton(key, false));
      }
      rows[d] = row;
    }

    const rest = openDays - doneDays;
    $('shortCount').textContent = rest > 0 ? '未確定:あと' + rest + '日(営業 ' + openDays + '日)' : '全 ' + openDays + '日 確定済み';
    $('shortCount').classList.toggle('warn-text', rest > 0);

    // 表示の切り替え(カレンダー / リスト)。選んだ方を覚えておく
    const view = localStorage.getItem('shiftapp:makeview') === 'list' ? 'list' : 'cal';
    const tabs = el('div', 'view-switch');
    [['cal', 'カレンダー'], ['list', 'リスト']].forEach(([v, label]) => {
      const b = el('button', 'view-tab' + (v === view ? ' active' : ''), label);
      b.type = 'button';
      b.setAttribute('aria-pressed', v === view);
      b.addEventListener('click', () => {
        localStorage.setItem('shiftapp:makeview', v);
        renderDays();
      });
      tabs.appendChild(b);
    });
    box.appendChild(tabs);
    if (view === 'list') {
      for (let d = 1; d <= lastDay(); d++) box.appendChild(rows[d]);
      return;
    }

    // 選ぶ日:前に選んでいた日 → なければ、まだ足りない最初の日 → なければ1日
    if (!rows[state.selDay]) {
      const firstShort = Object.keys(rows).find((d) => rows[d].classList.contains('short'));
      state.selDay = Number(firstShort || 1);
    }
    box.appendChild(dayCalendar(rows));

    const detail = el('div', 'day-detail');
    const nav = el('div', 'day-nav');
    const prev = el('button', 'sub-btn small', '‹ 前の日');
    const next = el('button', 'sub-btn small', '次の日 ›');
    prev.type = next.type = 'button';
    prev.disabled = state.selDay <= 1;
    next.disabled = state.selDay >= lastDay();
    prev.addEventListener('click', () => selectDay(state.selDay - 1));
    next.addEventListener('click', () => selectDay(state.selDay + 1));
    nav.append(prev, el('span', 'day-nav-title', state.month + 1 + '月' + state.selDay + '日(' + WEEK[new Date(state.year, state.month, state.selDay).getDay()] + ')'), next);
    detail.append(nav, rows[state.selDay]);
    box.appendChild(detail);

  }

  // 営業日1日分。人数がそろっていれば true を返す
  function selectDay(d) {
    state.selDay = d;
    renderDays();
  }

  // 月のカレンダー。各マスに決まった人、足りない日は赤、そろった日は緑
  function dayCalendar(rows) {
    const wrap = el('div', 'make-cal-wrap');
    const head = el('div', 'make-cal');
    WEEK.forEach((w, i) => head.appendChild(el('div', 'make-cal-head' + (i === 0 ? ' sun' : i === 6 ? ' sat' : ''), w)));
    wrap.appendChild(head);
    const cal = el('div', 'make-cal');
    const first = new Date(state.year, state.month, 1).getDay();
    for (let i = 0; i < first; i++) cal.appendChild(el('div', 'make-cell blank'));
    for (let d = 1; d <= lastDay(); d++) {
      const row = rows[d];
      const dow = new Date(state.year, state.month, d).getDay();
      const status = row.classList.contains('closed') ? ' closed' : row.classList.contains('done') ? ' ok' : ' need';
      const cell = el('button', 'make-cell' + status + (dow === 0 ? ' sun' : dow === 6 ? ' sat' : '') + (d === state.selDay ? ' selected' : ''));
      cell.type = 'button';
      cell.setAttribute('aria-label', state.month + 1 + '月' + d + '日');
      cell.appendChild(el('span', 'cal-num', String(d)));
      if (status === ' closed') {
        cell.appendChild(el('span', 'cal-closed', '休'));
      } else {
        const a = state.schedule.assign[dateKey(d)];
        ALL_SLOTS.forEach((slot) => {
          slotNames(a, slot).forEach((name) => {
            // 例:かざと早番(幅が足りないときは、名前と「早番」の間で折り返す)
            const entry = el('span', 'cal-entry ' + slot);
            entry.append(el('span', null, name), el('span', null, SHIFT_TYPES[slot].label));
            cell.appendChild(entry);
          });
        });
        if (status === ' need') cell.appendChild(el('span', 'make-need', '不足'));
      }
      cell.addEventListener('click', () => selectDay(d));
      cal.appendChild(cell);
    }
    wrap.appendChild(cal);
    return wrap;
  }

  function renderOpenDay(row, body, key) {
    const people = applicants(key);
    const a = getAssign(key);

    SHIFT_ORDER.forEach((type) => {
      Object.keys(people)
        .filter((n) => people[n] === type)
        .forEach((name) => body.appendChild(nameChip(key, name, type)));
    });
    // 希望を出していないが割り当てがある人(中番のヘルプ、希望を取り下げた人)
    ALL_SLOTS.forEach((slot) => {
      slotNames(a, slot).filter((n) => !people[n]).forEach((name) => body.appendChild(nameChip(key, name, null)));
    });
    if (body.children.length === 0) body.appendChild(el('span', 'day-empty', '希望者なし'));

    let complete = true;
    const lacking = [];
    SLOTS.forEach((slot) => {
      const lack = CONFIG.REQUIRED[slot] - a[slot].length;
      if (lack > 0) {
        complete = false;
        lacking.push(SHIFT_TYPES[slot].label + 'あと' + lack + '人');
      }
    });

    if (complete) {
      row.classList.add('done');
      body.appendChild(el('span', 'badge ok', '確定'));
    } else {
      // まだ割り当てていない希望者で残りの枠を埋められるか
      const free = Object.keys(people).filter((n) => !assignedSlot(key, n));
      let anyLeft = free.filter((n) => people[n] === 'any').length;
      let impossible = 0;
      SLOTS.forEach((slot) => {
        let lack = CONFIG.REQUIRED[slot] - a[slot].length - free.filter((n) => people[n] === slot).length;
        while (lack > 0 && anyLeft > 0) {
          lack--;
          anyLeft--;
        }
        if (lack > 0) impossible += lack;
      });
      if (impossible > 0) {
        row.classList.add('short');
        body.appendChild(el('span', 'badge warn', '希望者が' + impossible + '人足りません'));
      } else {
        body.appendChild(el('span', 'badge wait', lacking.join('・')));
      }
    }
    // 足りない早番・遅番と、中番(1人まで)は、名前を選んで足せる
    const adders = el('div', 'add-row');
    SLOTS.forEach((slot) => {
      if (a[slot].length < CONFIG.REQUIRED[slot]) adders.appendChild(addSelect(key, people, slot));
    });
    if (slotNames(a, 'mid').length === 0) adders.appendChild(addSelect(key, people, 'mid'));
    body.appendChild(adders);
    return complete;
  }

  // 「+早番」「+遅番」「+中番」:名前を選んで足す。提出していない人、その日に希望を出していない人も選べる
  function addSelect(key, people, slot) {
    const select = el('select', 'add-select ' + slot);
    select.setAttribute('aria-label', Number(key.slice(8)) + '日に' + SHIFT_TYPES[slot].label + 'を追加');
    select.add(new Option('+' + SHIFT_TYPES[slot].label, ''));
    const free = CONFIG.STAFF.filter((n) => !assignedSlot(key, n));
    // その枠に合う希望の人 → ほかの希望の人 → 希望なし の順に並べる
    const rank = (n) => (people[n] === slot || people[n] === 'any' ? 0 : people[n] ? 1 : 2);
    free
      .slice()
      .sort((x, y) => rank(x) - rank(y))
      .forEach((n) => select.add(new Option(n + '(' + (people[n] ? SHIFT_TYPES[people[n]].label + '希望' : '希望なし') + ')', n)));
    select.addEventListener('change', () => {
      if (!select.value) return;
      const a = getAssign(key);
      if (slot === 'mid') a.mid = [select.value];
      else a[slot].push(select.value);
      changed();
    });
    return select;
  }

  function nameChip(key, name, type) {
    const slot = assignedSlot(key, name);
    const chip = el('button', 'name-chip ' + (type || 'gone') + (slot ? ' assigned slot-' + slot : ''));
    chip.type = 'button';
    const mark = slot ? SHIFT_TYPES[slot].short : type ? SHIFT_TYPES[type].short : '?';
    chip.appendChild(el('span', 'name-chip-mark', mark));
    chip.appendChild(document.createTextNode(name + (type || slot === 'mid' ? '' : '(希望なし)')));
    chip.setAttribute(
      'aria-label',
      name + ' ' + (type ? SHIFT_TYPES[type].label + '希望' : '希望なし') + ' ' + (slot ? SHIFT_TYPES[slot].label + 'に割り当て済み' : '未割り当て')
    );
    chip.addEventListener('click', () => toggleAssign(key, name, type));
    return chip;
  }

  function toggleAssign(key, name, type) {
    const a = getAssign(key);
    const current = assignedSlot(key, name);
    ALL_SLOTS.forEach((slot) => (a[slot] = slotNames(a, slot).filter((n) => n !== name)));
    let next = null;
    if (type === 'any') next = current === null ? 'early' : current === 'early' ? 'late' : null;
    else if (type) next = current === null ? type : null;
    if (next) a[next].push(name);
    changed();
  }

  // 定休日を営業日にする/店休日に戻す
  function openButton(key, isOpened) {
    const btn = el('button', 'link-btn close-btn', isOpened ? '店休日に戻す' : '営業にする');
    btn.type = 'button';
    btn.addEventListener('click', () => {
      const mark = OPEN_PREFIX + key;
      if (isOpened) {
        if (hasAnyone(state.schedule.assign[key]) && !confirm('この日の割り当てをはずして店休日に戻します。よいですか?')) return;
        delete state.schedule.assign[key];
        state.schedule.closed = state.schedule.closed.filter((k) => k !== mark);
      } else {
        state.schedule.closed.push(mark);
      }
      changed();
    });
    return btn;
  }

  function closeButton(key, isClosed) {
    const btn = el('button', 'link-btn close-btn', isClosed ? '営業に戻す' : '休みにする');
    btn.type = 'button';
    btn.addEventListener('click', () => {
      if (isClosed) {
        state.schedule.closed = state.schedule.closed.filter((k) => k !== key);
      } else {
        const a = state.schedule.assign[key];
        if (hasAnyone(a) && !confirm('この日の割り当てをはずして休みにします。よいですか?')) return;
        delete state.schedule.assign[key];
        state.schedule.closed.push(key);
      }
      changed();
    });
    return btn;
  }

  // ---------- 自動割り当て ----------
  // まだ埋まっていない枠だけを、割り当て日数が少ない人から順に埋める
  function autoAssign() {
    const counts = assignedCounts();
    for (let d = 1; d <= lastDay(); d++) {
      if (isClosedDay(state.year, state.month, d)) continue;
      const key = dateKey(d);
      const people = applicants(key);
      const a = getAssign(key);
      for (;;) {
        const free = Object.keys(people).filter((n) => !assignedSlot(key, n));
        const options = SLOTS.filter((slot) => a[slot].length < CONFIG.REQUIRED[slot])
          .map((slot) => ({ slot, cands: free.filter((n) => people[n] === slot || people[n] === 'any') }))
          .filter((o) => o.cands.length > 0)
          // 候補が少ない枠から先に決める
          .sort((x, y) => x.cands.length - y.cands.length);
        if (options.length === 0) break;
        const { slot, cands } = options[0];
        // 月の目安に届いた人は後回し(ほかに入れる人がいないときだけ入れる)
        const reached = (n) => (state.info[n] && state.info[n].target != null && (counts[n] || 0) >= state.info[n].target ? 1 : 0);
        cands.sort(
          (x, y) => reached(x) - reached(y) || (counts[x] || 0) - (counts[y] || 0) || (people[x] === 'any') - (people[y] === 'any')
        );
        a[slot].push(cands[0]);
        counts[cands[0]] = (counts[cands[0]] || 0) + 1;
      }
    }
    changed();
  }

  // お試し用:スタッフ6人分のランダムな提出を作る
  async function addSamples() {
    for (const name of CONFIG.STAFF.slice(0, 6)) {
      const days = {};
      for (let d = 1; d <= lastDay(); d++) {
        if (isClosedDay(state.year, state.month, d) || Math.random() > 0.4) continue;
        days[dateKey(d)] = SHIFT_ORDER[Math.floor(Math.random() * 3)];
      }
      await Api.saveSubmission({ name, month: monthKey(), days, comment: name === CONFIG.STAFF[0] ? '月末はテスト期間で少なめです' : '' });
    }
    load();
  }

  // ---------- 管理パスワード ----------
  // 一度正しく入れたら、この端末が覚えておく(次からは聞かない)
  function askAdmin() {
    if (Api.isLocal || Api.adminPassword()) return Promise.resolve();
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'gate';
      overlay.innerHTML =
        '<form class="gate-box"><h2>管理パスワード</h2>' +
        '<p>シフトを作成する人だけが使う画面です。</p>' +
        '<input class="gate-input" type="password" autocomplete="current-password" aria-label="管理パスワード" required>' +
        '<p class="gate-error" role="alert"></p>' +
        '<button class="primary-btn" type="submit">開く</button></form>';
      const form = overlay.querySelector('form');
      const input = overlay.querySelector('input');
      const error = overlay.querySelector('.gate-error');
      const button = overlay.querySelector('button');
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const pw = input.value;
        if (!pw) return;
        button.disabled = true;
        button.textContent = '確認中…';
        error.textContent = '';
        try {
          await Api.checkAdmin(pw);
        } catch (e) {
          // 「不明な操作です」は、パスワード確認を入れる前の古いスクリプト(そのまま通す)
          if (e.message !== '不明な操作です') {
            error.textContent = e.message;
            button.disabled = false;
            button.textContent = '開く';
            input.select();
            return;
          }
        }
        Api.setAdminPassword(pw);
        overlay.remove();
        resolve();
      });
      document.body.appendChild(overlay);
      input.focus();
    });
  }

  Gate.enter().then(askAdmin).then(init);
})();
