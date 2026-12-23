// 確定シフトの閲覧画面(公開されたシフトだけを表示)
(() => {
  const $ = (id) => document.getElementById(id);
  const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
  const NAME_KEY = 'shiftapp:name';
  const pad = (n) => String(n).padStart(2, '0');

  const state = { year: 0, month: 0, schedule: null, name: '' };
  const monthKey = () => state.year + '-' + pad(state.month + 1);

  // 一度読んだ月は覚えておき、月を行き来するときに待たせない
  const cache = {};
  const known = {}; // 月 → 読み込めたシフト(次の出勤日の計算用)
  function fetchSchedule(key) {
    if (!cache[key]) {
      cache[key] = Api.getSchedule(key)
        .then((s) => {
          known[key] = s;
          return s;
        })
        .catch(() => null);
    }
    return cache[key];
  }
  const keyOf = (date) => date.getFullYear() + '-' + pad(date.getMonth() + 1);

  async function init() {
    const now = new Date();
    state.year = now.getFullYear();
    state.month = now.getMonth();
    state.loading = true;
    render();

    // 今月と来月のシフトを、スタッフ名の読み込みと同時に取りに行く
    const next = new Date(state.year, state.month + 1, 1);
    [keyOf(now), keyOf(next)].forEach((k) => {
      const c = Api.peekSchedule(k);
      if (c !== undefined) known[k] = c;
    });
    const pending = Promise.all([fetchSchedule(monthKey()), fetchSchedule(keyOf(next))]);
    await Gate.enter();

    const select = $('nameSelect');
    CONFIG.STAFF.forEach((n) => select.add(new Option(n, n)));
    const remembered = localStorage.getItem(NAME_KEY);
    if (remembered && CONFIG.STAFF.includes(remembered)) {
      select.value = remembered;
      state.name = remembered;
    }
    select.addEventListener('change', () => {
      state.name = select.value;
      if (state.name) localStorage.setItem(NAME_KEY, state.name);
      render();
      renderNext();
    });
    $('prevMonth').addEventListener('click', () => {
      state.userMoved = true;
      moveMonth(-1);
    });
    $('nextMonth').addEventListener('click', () => {
      state.userMoved = true;
      moveMonth(1);
    });

    // 今月が未公開で来月が公開済みなら、最初から来月を見せる
    const pickMonth = (current, upcoming) => {
      const useNext = !(current && current.published) && !!(upcoming && upcoming.published);
      const target = useNext ? next : now;
      state.year = target.getFullYear();
      state.month = target.getMonth();
    };
    // 前回この端末で見た内容があれば、通信を待たずにすぐ出す
    const cachedCur = Api.peekSchedule(keyOf(now));
    if (cachedCur !== undefined) {
      pickMonth(cachedCur, Api.peekSchedule(keyOf(next)));
      showCached();
    }
    renderNext();
    const [current, upcoming] = await pending;
    renderNext();
    if (!state.userMoved) pickMonth(current, upcoming);
    if (!state.userMoved || cachedCur === undefined) load();
  }

  // 前回の内容を表示しておく(最新が届いたら load() で置き換わる)
  function showCached() {
    const cached = Api.peekSchedule(monthKey());
    if (cached === undefined) return false;
    state.schedule = cached;
    state.loading = false;
    setRuntimeClosed(cached ? cached.closed : []);
    render();
    return true;
  }

  const isPublished = () => !!(state.schedule && state.schedule.published);

  function moveMonth(diff) {
    const d = new Date(state.year, state.month + diff, 1);
    state.year = d.getFullYear();
    state.month = d.getMonth();
    return load();
  }

  let loadSeq = 0;
  async function load() {
    const seq = ++loadSeq;
    if (!showCached()) {
      state.loading = true;
      state.schedule = null;
      render();
    }
    const schedule = await fetchSchedule(monthKey());
    if (seq !== loadSeq) return; // 待っているあいだに別の月へ移った
    state.schedule = schedule;
    state.loading = false;
    setRuntimeClosed(schedule ? schedule.closed : []);
    render();
  }

  // ---------- 次の出勤日(今月と来月の公開済みシフトから探す) ----------
  function upcomingShifts(name) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const list = [];
    [0, 1].forEach((diff) => {
      const first = new Date(today.getFullYear(), today.getMonth() + diff, 1);
      const schedule = known[keyOf(first)];
      if (!schedule || !schedule.published) return;
      const closed = schedule.closed || [];
      Object.keys(schedule.assign || {})
        .sort()
        .forEach((key) => {
          const [y, m, d] = key.split('-').map(Number);
          const date = new Date(y, m - 1, d);
          const opened = closed.includes(OPEN_PREFIX + key); // 定休日だけど営業する日
          if (date < today || closed.includes(key) || (isRegularClosedDay(y, m - 1, d) && !opened)) return;
          ALL_SLOTS.forEach((slot) => {
            if ((schedule.assign[key][slot] || []).includes(name)) list.push({ date, slot });
          });
        });
    });
    return list;
  }

  function dayText(date) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = Math.round((date - today) / 86400000);
    const base = date.getMonth() + 1 + '/' + date.getDate() + '(' + WEEK[date.getDay()] + ')';
    return days === 0 ? '今日 ' + base : days === 1 ? '明日 ' + base : base;
  }

  function renderNext() {
    const box = $('nextShift');
    box.hidden = !state.name;
    if (!state.name) return;
    box.innerHTML = '';
    const list = upcomingShifts(state.name);
    if (list.length === 0) {
      box.appendChild(el('p', 'next-empty', state.name + 'さんの、公開済みシフトでのこれからの出勤はありません。'));
      return;
    }
    box.appendChild(el('p', 'next-label', state.name + 'さんの次の出勤'));
    const main = el('p', 'next-main', dayText(list[0].date));
    main.appendChild(el('span', 'slot ' + list[0].slot, SHIFT_TYPES[list[0].slot].label));
    box.appendChild(main);
    if (list.length > 1) {
      const rest = list
        .slice(1, 4)
        .map((s) => dayText(s.date) + SHIFT_TYPES[s.slot].label)
        .join('、');
      box.appendChild(el('p', 'next-sub', 'そのあと:' + rest + (list.length > 4 ? ' ほか' : '')));
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function render() {
    $('monthTitle').textContent = state.year + '年' + (state.month + 1) + '月';
    $('notYet').hidden = isPublished();
    $('notYet').firstElementChild.textContent = state.loading ? '読み込み中…' : 'この月のシフトはまだ公開されていません。';
    $('published').hidden = !isPublished();
    if (!isPublished()) return;

    const assign = state.schedule.assign || {};
    const today = new Date();
    const cal = $('shiftCal');
    cal.innerHTML = '';
    const mine = { early: 0, mid: 0, late: 0 };
    const first = new Date(state.year, state.month, 1).getDay();
    const last = new Date(state.year, state.month + 1, 0).getDate();
    for (let i = 0; i < first; i++) cal.appendChild(el('div', 'cal-cell blank'));

    for (let d = 1; d <= last; d++) {
      const key = monthKey() + '-' + pad(d);
      const a = assign[key];
      const closed = isClosedDay(state.year, state.month, d);
      const dow = new Date(state.year, state.month, d).getDay();
      const cell = el('div', 'cal-cell' + (closed ? ' closed' : '') + (dow === 0 ? ' sun' : dow === 6 ? ' sat' : ''));
      if (today.getFullYear() === state.year && today.getMonth() === state.month && today.getDate() === d) {
        cell.classList.add('today');
      }
      cell.appendChild(el('span', 'cal-num', String(d)));
      const labels = [];
      if (closed) {
        cell.appendChild(el('span', 'cal-closed', '休'));
        labels.push('店休日');
      } else {
        // 1人ずつ「新太郎早番」の形で縦に並べる(早番・中番・遅番の順)
        ALL_SLOTS.forEach((slot) => {
          slotNames(a, slot).forEach((name) => {
            const isMe = name === state.name;
            if (isMe) mine[slot]++;
            const entry = el('div', 'cal-entry ' + slot + (isMe ? ' me' : ''));
            entry.appendChild(el('span', null, name));
            entry.appendChild(el('span', null, SHIFT_TYPES[slot].label));
            cell.appendChild(entry);
            labels.push(name + SHIFT_TYPES[slot].label);
          });
        });
        if (labels.length === 0) labels.push('未定');
      }
      cell.setAttribute('aria-label', state.month + 1 + '月' + d + '日 ' + labels.join(' '));
      cal.appendChild(cell);
    }

    const summary = $('mySummary');
    summary.hidden = !state.name;
    if (state.name) {
      summary.innerHTML = '';
      summary.appendChild(document.createTextNode(state.name + 'さん:合計 '));
      summary.appendChild(el('strong', null, mine.early + mine.mid + mine.late + '日'));
      summary.appendChild(document.createTextNode('(早番 ' + mine.early + (mine.mid ? '・中番 ' + mine.mid : '') + '・遅番 ' + mine.late + ')'));
    }

    const t = new Date(state.schedule.updatedAt);
    $('updated').textContent = '最終更新:' + (t.getMonth() + 1) + '/' + t.getDate() + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes());
  }

  init();
})();
