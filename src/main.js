import {
  START_DATE, DAY_NAMES, DAY_ORDER, TAB_ORDER, REAL_TO_PROG, DESCR,
  WARMUP, COOLDOWN, RULES, MEASUREMENTS, GLOSSARY, STARTER_WEEKS, STARTER_META_INFO,
} from './data.js?v=20261126';
import { SPRITE_MAP, spriteFor, mountSprite, setGenderFn } from './sprites.js?v=20261126c';

const LS_KEY = 'sportlog.v1';

/* ---------- хранилище ---------- */
function loadStore() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      return {
        entries: Array.isArray(d.entries) ? d.entries : [],
        meas: d.meas || {},
        done: d.done || {},          // отметки выполнения: "неделя:день" -> {status, date}
        startDate: d.startDate || null, // legacy: якорь старта (больше не используется в UI)
        rec: Array.isArray(d.rec) ? d.rec : null, // рекомендуемые дни недели (mon..sun)
        recFrom: d.recFrom || null,  // с какой даты рисовать точки-рекомендации
        progress: d.progress || null, // точка продвижения очереди {week, q, date}
        trackedEx: Array.isArray(d.trackedEx) ? d.trackedEx : [], // упражнения, выбранные для статистики
      };
    }
  } catch (e) { /* повреждённые данные — начинаем с чистого */ }
  return { entries: [], meas: {}, done: {}, startDate: null, rec: null, recFrom: null, progress: null, trackedEx: [] };
}
function saveLocal() { localStorage.setItem(LS_KEY, JSON.stringify(store)); }
function saveStore() {
  saveLocal();
  queuePush();
}
let store = loadStore();

/* ---------- тема оформления и пользовательский фон ---------- */
const THEMES = {
  night:     { name: 'РУБИН',   sw: '#9a4254', bg: '#1d1015' },
  graphite:  { name: 'САПФИР',  sw: '#3f77a8', bg: '#101923' },
  olive:     { name: 'ЯНТАРЬ',  sw: '#a56332', bg: '#26170e' },
  mist:      { name: 'АМЕТИСТ', sw: '#8463a3', bg: '#251b30' },
  lemon:     { name: 'ЛИМОН',   sw: '#e8ec00', bg: '#e8ec00' },
  roseDark:  { name: 'РОЗА',    sw: '#2b2229', bg: '#2b2229' },
  roseLight: { name: 'ПУДРА',   sw: '#f2e6ec', bg: '#f2e6ec' },
};
let curTheme = localStorage.getItem('sportlog.theme') || 'lemon';
let curFont = localStorage.getItem('sportlog.font') || 'px';
let curChar = localStorage.getItem('sportlog.char') || 'm'; // персонаж: m/f
setGenderFn(() => curChar);
if (!THEMES[curTheme]) curTheme = 'lemon';
if (!['px', 'cyber'].includes(curFont)) curFont = 'cyber';

const APPEARANCE_KEY = 'sportlog.appearance';
const BG_DATA_RE = /^data:image\/(?:jpeg|png|webp);base64,/i;
function normalizeAppearance(value) {
  const bg = value && typeof value.background === 'string' &&
    value.background.length <= 1400000 && BG_DATA_RE.test(value.background)
    ? value.background : null;
  const rawDim = value && Number(value.dim);
  const dim = Number.isFinite(rawDim) ? Math.max(0, Math.min(80, Math.round(rawDim))) : 45;
  const rawPanel = value && Number(value.panelTransparency);
  const panelTransparency = Number.isFinite(rawPanel) ? Math.max(0, Math.min(80, Math.round(rawPanel))) : 0;
  return { background: bg, dim, panelTransparency };
}
function loadAppearance() {
  try { return normalizeAppearance(JSON.parse(localStorage.getItem(APPEARANCE_KEY) || 'null')); }
  catch (e) { return { background: null, dim: 45, panelTransparency: 0 }; }
}
let appearance = loadAppearance();
function saveAppearanceLocal() { localStorage.setItem(APPEARANCE_KEY, JSON.stringify(appearance)); }
function applyAppearance() {
  const hasBg = !!appearance.background;
  document.body.classList.toggle('has-custom-bg', hasBg);
  document.body.style.setProperty('--panel-opacity', String(1 - appearance.panelTransparency / 100));
  if (hasBg) {
    document.body.style.setProperty('--custom-bg', `url("${appearance.background}")`);
    document.body.style.setProperty('--bg-dim', String(appearance.dim / 100));
  } else {
    document.body.style.removeProperty('--custom-bg');
    document.body.style.removeProperty('--bg-dim');
  }
}
let appearanceTimer = null;
function saveAppearance() {
  saveAppearanceLocal();
  if (!remote.token) return;
  clearTimeout(appearanceTimer);
  appearanceTimer = setTimeout(async () => {
    try { await pushState({ appearance }); }
    catch (e) { remote.online = false; }
  }, 500);
}
function applyTheme() {
  document.body.dataset.theme = curTheme;
  document.body.dataset.font = curFont;
  document.documentElement.style.colorScheme = curTheme === 'roseLight' ? 'light' : 'dark';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = THEMES[curTheme].bg;
}
applyTheme();
applyAppearance();

/* ---------- синхронизация с сервером ---------- */
const remote = {
  token: localStorage.getItem('sportlog.token') || null,
  login: localStorage.getItem('sportlog.login') || null,
  online: false,
  isAdmin: false,
};
let programOverride = loadProgLocal(); // программа аккаунта (локальная копия)
const PROG = () => programOverride;

function loadProgLocal() {
  try { return JSON.parse(localStorage.getItem('sportlog.prog') || 'null'); }
  catch (e) { return null; }
}
function saveProgLocal() {
  if (programOverride) localStorage.setItem('sportlog.prog', JSON.stringify(programOverride));
  else localStorage.removeItem('sportlog.prog');
}

let progTimer = null;
function queueProgPush() {
  if (!remote.token) return;
  clearTimeout(progTimer);
  progTimer = setTimeout(async () => {
    try { await pushState({ program: programOverride }); }
    catch (e) { remote.online = false; }
  }, 800);
}
function saveProgram() { saveProgLocal(); queueProgPush(); }

/* ---------- мета-инфо аккаунта: правила, замеры, обозначения ---------- */
function loadMetaLocal() {
  try { return JSON.parse(localStorage.getItem('sportlog.meta') || 'null'); }
  catch (e) { return null; }
}
let metaOverride = loadMetaLocal(); // null = статичный дефолт из data.js
const META_DEFAULT = () => ({
  rules: [...RULES],
  meas: [...MEASUREMENTS],
  glossary: GLOSSARY.map(p => [...p]),
});
const META = () => metaOverride || META_DEFAULT();
function metaMutable() { if (!metaOverride) metaOverride = META_DEFAULT(); return metaOverride; }
function saveMetaLocal() {
  if (metaOverride) localStorage.setItem('sportlog.meta', JSON.stringify(metaOverride));
  else localStorage.removeItem('sportlog.meta');
}
let metaTimer = null;
function saveMeta() {
  saveMetaLocal();
  if (!remote.token) return;
  clearTimeout(metaTimer);
  metaTimer = setTimeout(async () => {
    try { await pushState({ meta: metaOverride }); }
    catch (e) { remote.online = false; }
  }, 800);
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (remote.token) headers['Authorization'] = 'Bearer ' + remote.token;
  return fetch(path, { ...opts, headers });
}

async function pushState(patch) {
  if (!remote.token) return;
  const r = await api('/api/state', { method: 'PUT', body: JSON.stringify(patch) });
  if (r.status === 401) { dropToken(); return; }
  if (!r.ok) throw new Error('push failed');
  remote.online = true;
}

let pushTimer = null;
function queuePush() {
  if (!remote.token) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    try { await pushState({ diary: store }); }
    catch (e) { remote.online = false; } // офлайн — допушим при следующей записи
  }, 800);
}

function dropToken() {
  remote.token = null; remote.online = false; remote.isAdmin = false;
  localStorage.removeItem('sportlog.token');
}

async function syncInit() {
  if (!remote.token) return;
  try {
    const r = await api('/api/state');
    if (r.status === 401) { dropToken(); return; }
    if (!r.ok) return;
    remote.online = true;
    const state = await r.json();
    if (state.program && Array.isArray(state.program) && state.program.length) {
      programOverride = state.program;
      saveProgLocal();
      if (curWeek > state.program.length) curWeek = state.program.length;
    } else if (programOverride && programOverride.length) {
      await pushState({ program: programOverride }); // на сервере пусто — заливаем локальную программу
    }
    // если программы нет нигде — остаётся пустая, пользователь соберёт сам
    const sd = state.diary;
    const serverHasDiary = !!(sd && (
      (Array.isArray(sd.entries) && sd.entries.length) || sd.startDate ||
      (sd.done && Object.keys(sd.done).length) ||
      (Array.isArray(sd.trackedEx) && sd.trackedEx.length)));
    if (serverHasDiary) {  // сервер новее локального — сервер главный
      store = {
        entries: sd.entries || [],
        meas: sd.meas || {},
        done: sd.done || {},
        startDate: sd.startDate || null,
        rec: sd.rec || store.rec || null,
        recFrom: sd.recFrom || store.recFrom || null,
        progress: sd.progress || store.progress || null,
        trackedEx: Array.isArray(sd.trackedEx) ? sd.trackedEx : (store.trackedEx || []),
      };
      saveLocal();
    } else if (store.entries.length || store.startDate || Object.keys(store.done).length || (store.trackedEx || []).length) {
      await pushState({ diary: store }); // на сервере пусто — заливаем локальный дневник
    }
    if (state.meta && typeof state.meta === 'object') {
      metaOverride = state.meta;
      saveMetaLocal();
    } else if (metaOverride) {
      await pushState({ meta: metaOverride }); // на сервере пусто — заливаем локальную мету
    }
    if (state.appearance && typeof state.appearance === 'object') {
      appearance = normalizeAppearance(state.appearance);
      saveAppearanceLocal();
      applyAppearance();
    } else if (appearance.background || appearance.dim !== 45 || appearance.panelTransparency !== 0) {
      await pushState({ appearance }); // переносим локальное оформление в аккаунт
    }
    try {
      const me = await api('/api/me');
      if (me.ok) remote.isAdmin = !!(await me.json()).is_admin;
    } catch (e) { /* старый сервер без /api/me — админки просто не будет */ }
  } catch (e) { remote.online = false; }
}

async function doLogin(login, password) {
  const r = await api('/api/login', { method: 'POST', body: JSON.stringify({ login, password }) });
  if (r.status === 429) throw new Error('Много попыток — подожди минуту');
  if (!r.ok) throw new Error('Неверный логин или пароль');
  const d = await r.json();
  remote.token = d.token; remote.login = login;
  localStorage.setItem('sportlog.token', d.token);
  localStorage.setItem('sportlog.login', login);
  await syncInit();
  gotoCursor(); // открываемся на текущий невыполненный день очереди
  render();
}

async function doLogout() {
  try { await api('/api/logout', { method: 'POST' }); } catch (e) {}
  dropToken();
  localStorage.removeItem('sportlog.login');
  remote.login = null;
  editMode = false;
  render();
}

/* ---------- даты ---------- */
const DAY_MS = 86400000;
function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const WD = ['ВС', 'ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ'];
function wdKey(d) { return DAY_ORDER[(d.getDay() + 6) % 7]; } // mon..sun по дате

/* ---------- состояние ---------- */
// Очередь дней недели программы: план — последовательность, а не календарь.
const QUEUE = ['d1', 'rest', 'd2', 'rest', 'd3', 'd4', 'rest'];
const REC_DEFAULT = ['tue', 'thu', 'sat', 'sun']; // ритм по умолчанию: 4 тренировки в неделю
let curWeek = 1;
let curView = 'day'; // 'day' | 'diary' | 'stats' | 'cal' | 'info' | 'import'
let curQ = 0; // позиция в очереди недели (0..6)
let editMode = false;

// открыть актуальную позицию очереди
function gotoCursor() {
  const c = currentPosition();
  curWeek = c.week; curQ = c.q;
  curView = 'day';
}

/* Продвижение очереди по календарным дням:
   - выполненная тренировка остаётся на экране до конца своего дня;
   - дальше каждый календарный день — следующая позиция (дни отдыха проходят сами);
   - на невыполненной тренировке очередь замирает, пока её не закроют. */
function nextPos(pos) {
  const P = PROG() || [];
  if (pos.q + 1 < QUEUE.length) return { week: pos.week, q: pos.q + 1 };
  if (P[pos.week]) return { week: pos.week + 1, q: 0 };
  return null; // конец программы
}
function deriveProgress() {
  // восстанавливаем точку продвижения из последней отметки done/skipped с датой
  let best = null;
  for (const [k, st] of Object.entries(store.done)) {
    if (!st || !st.date) continue;
    const [w, pk] = k.split(':');
    const q = QUEUE.indexOf(pk);
    if (q < 0) continue;
    const rec = { week: +w, q, date: st.date };
    if (!best || (st.date + String(rec.week * 10 + rec.q).padStart(3, '0')) >
                 (best.date + String(best.week * 10 + best.q).padStart(3, '0'))) best = rec;
  }
  return best;
}
function currentPosition() {
  const P = PROG() || [];
  const prog = store.progress || deriveProgress();
  if (!prog) {
    const c = cursorInfo();
    if (c) return { week: c.week, q: Math.max(0, QUEUE.indexOf(c.progKey)) };
    return { week: P.length || 1, q: 0 };
  }
  const today = iso(new Date());
  const daysPassed = Math.max(0, Math.round((new Date(today) - new Date(prog.date)) / DAY_MS));
  let pos = { week: prog.week, q: prog.q };
  for (let i = 0; i < daysPassed; i++) {
    const next = nextPos(pos);
    if (!next) break;
    pos = next;
    const pk = QUEUE[pos.q];
    const wk = P[pos.week - 1];
    const dd = wk && (wk.days[pk] || wk.days.rest);
    const isRest = pk === 'rest' || !dd || dd.rest;
    if (!isRest && !dayStatus(pos.week, pk)) break; // невыполненная тренировка — стоп
  }
  if (!P[pos.week - 1]) return { week: P.length || 1, q: 0 };
  return pos;
}

/* ---------- шаблоны для редактора программы ---------- */
const newExercise = () => ({ n: 'Новое упражнение', s: '3×10', w: true });
const newBlock = () => ({ t: 'Основная часть', items: [] });
const newDay = title => ({ title, focus: '', dur: '', blocks: [newBlock()] });
const newWeek = n => ({
  n, theme: 'Новая неделя', rpe: '', hint: '',
  days: {
    d1: newDay('День 1'), d2: newDay('День 2'), d3: newDay('День 3'), d4: newDay('День 4'),
    rest: { title: 'Отдых + мобилити', focus: 'Восстановление', dur: '', rest: true, blocks: [] },
  },
});
function renumberWeeks(p) { p.forEach((w, i) => { w.n = i + 1; }); }

/* ---------- DOM ---------- */
const $view = document.getElementById('view');
const $weekNav = document.getElementById('weekNav');
const $dayNav = document.getElementById('dayNav');
const $modalRoot = document.getElementById('modalRoot');
const $activeRoot = document.getElementById('activeRoot');
const $toast = document.getElementById('toast');

function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  setTimeout(() => $toast.classList.remove('show'), 1600);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------- шапка с датой ---------- */
function renderDate() {
  const now = new Date();
  const P = PROG() || [];
  const c = currentPosition();
  const wk = P[c.week - 1];
  const pk = QUEUE[c.q];
  const dd = wk ? (wk.days[pk] || wk.days.rest) : null;
  const st = pk !== 'rest' ? dayStatus(c.week, pk) : null;
  const line = !wk ? '' : pk === 'rest' ? '<br>сегодня: <b>отдых + мобилити</b>'
    : st && st.status === 'done' ? `<br>сегодня: <b>${esc(dd.title)}</b> ✓`
    : `<br>очередь: неделя <b>${c.week}</b> · ${esc(dd.title)}`;
  document.getElementById('dateNow').innerHTML =
    `<b>${WD[now.getDay()]}</b> ${iso(now).split('-').reverse().join('.')}` + line;
}

/* ---------- навигация ---------- */
function renderNav() {
  const P = PROG() || [];
  const cursor = currentPosition();
  const $sectionNav = document.getElementById('sectionNav');

  // разделы и карандаш: один ряд из семи колонок над неделями
  $sectionNav.innerHTML =
    `<button class="navbtn ${curView === 'diary' ? 'active' : ''}" data-day="diary" title="Дневник" aria-label="Дневник"><svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true" style="display:block;margin:2px auto"><rect x="3" y="2" width="10" height="12"/><path d="M5 2v12"/><path d="M7 5h3M7 8h3M7 11h3"/></svg></button>` +
    `<button class="navbtn ${curView === 'stats' ? 'active' : ''}" data-day="stats" title="Статистика" aria-label="Статистика"><svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true" style="display:block;margin:2px auto"><path d="M2 2v12h12"/><path d="M5 12V9M8 12V6M11 12V3" stroke-width="2"/></svg></button>` +
    `<button class="navbtn ${curView === 'cal' ? 'active' : ''}" data-day="cal" title="Календарь" aria-label="Календарь"><svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true" style="display:block;margin:2px auto"><rect x="2" y="3" width="12" height="11"/><path d="M2 6h12M5 1v3M11 1v3"/><path d="M5 9h1M8 9h1M11 9h1M5 12h1M8 12h1" stroke-width="1.6"/></svg></button>` +
    `<button class="navbtn ${curView === 'info' ? 'active' : ''}" data-day="info" title="Инфо и настройки" aria-label="Инфо и настройки"><span style="font-family:var(--px-head);font-size:15px;display:block;line-height:24px" aria-hidden="true">?</span></button>` +
    `<button class="navbtn ${curView === 'import' ? 'active' : ''}" data-day="import" title="Импорт программы" aria-label="Импорт программы"><svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true" style="display:block;margin:2px auto"><path d="M8 2v8M5 7l3 3 3-3"/><path d="M2 10v4h12v-4"/></svg></button>` +
    `<button class="navbtn editbtn ${editMode ? 'active' : ''}" data-edit="1" title="Режим правки программы" aria-label="Режим правки программы">✎</button>`;
  $sectionNav.querySelectorAll('[data-day]').forEach(b =>
    b.addEventListener('click', () => { curView = b.dataset.day; render(); }));
  $sectionNav.querySelector('[data-edit]').addEventListener('click', () => { editMode = !editMode; render(); });

  $weekNav.innerHTML = P.map(w =>
    `<button class="navbtn ${w.n === curWeek ? 'active' : ''} ${w.n === cursor.week ? 'today-mark' : ''}" data-week="${w.n}">
      НЕД ${w.n}<small>${esc(w.theme)}</small>
    </button>`).join('');
  $weekNav.querySelectorAll('[data-week]').forEach(b =>
    b.addEventListener('click', () => {
      curWeek = +b.dataset.week;
      if (curView !== 'day') curView = 'day';
      if (cursor.week === curWeek) curQ = cursor.q;
      render();
    }));

  // все дни недели доступны напрямую, одним нажатием
  const wk = P[curWeek - 1];
  const dayButtons = QUEUE.map((qKey, i) => {
    const day = wk ? (wk.days[qKey] || wk.days.rest) : null;
    const isRest = qKey === 'rest' || !!(day && day.rest);
    const st = day && !isRest ? store.done[curWeek + ':' + qKey] : null;
    const badge = st ? `<small class="stmark">${st.status === 'done' ? '✓' : '✗'}</small>` : '';
    const label = isRest ? 'ОТД' : 'Д' + qKey.slice(1);
    const kind = day ? (isRest ? 'отдых' : 'тренировка') : '';
    const kindIcon = isRest
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter"><path d="M20 15.2A8.5 8.5 0 0 1 8.8 4 8.5 8.5 0 1 0 20 15.2Z"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M6 7v10M3 9v6M18 7v10M21 9v6M6 12h12"/></svg>';
    return `<button class="navbtn ${curView === 'day' && curQ === i ? 'active' : ''} ${cursor.week === curWeek && cursor.q === i ? 'today-mark' : ''}" data-q="${i}" title="${label}: ${kind}" aria-label="${label}: ${kind}">
      ${label}<span class="daykind" aria-hidden="true">${kindIcon}</span>${badge}
    </button>`;
  }).join('');
  $dayNav.innerHTML = dayButtons;
  $dayNav.querySelectorAll('[data-q]').forEach(b =>
    b.addEventListener('click', () => {
      curQ = +b.dataset.q;
      curView = 'day';
      render();
    }));
}

/* ---------- последний лог по упражнению ---------- */
function lastLog(name, exceptId = null) {
  for (let i = store.entries.length - 1; i >= 0; i--) {
    const entry = store.entries[i];
    if (entry.exName === name && (exceptId === null || String(entry.id) !== String(exceptId))) return entry;
  }
  return null;
}

// Общая запись для обычного дневника и активного режима.
// entryId позволяет исправить запись текущей сессии без создания дубля.
function recordExercise({ week, progKey, name, weight = '', note = '', entryId = null }) {
  const cleanWeight = String(weight).trim().replace(',', '.');
  const cleanNote = String(note).trim();
  let entry = entryId === null ? null : store.entries.find(e => String(e.id) === String(entryId));
  if (!cleanWeight && !cleanNote && !entry) return null;

  const today = iso(new Date());
  if (entry) {
    entry.date = today;
    entry.weight = cleanWeight;
    entry.note = cleanNote;
    entry.ts = new Date().toTimeString().slice(0, 5);
  } else {
    entry = {
      id: Date.now(), date: today, exName: name,
      week, day: progKey, weight: cleanWeight, note: cleanNote,
      ts: new Date().toTimeString().slice(0, 5),
    };
    store.entries.push(entry);
  }

  const autoDone = !!cleanWeight && !dayStatus(week, progKey);
  if (autoDone) {
    store.done[week + ':' + progKey] = { status: 'done', date: today };
    store.progress = deriveProgress();
  }
  saveStore();
  return { entry, autoDone };
}

// Сессия живёт в памяти вкладки: после закрытия можно продолжить с того же места.
// Режим временно скрыт из интерфейса; для возврата достаточно включить флаг.
const SHOW_ACTIVE_WORKOUT = false;
let activeSession = null;

/* ---------- курсор выполнения ---------- */
function dayStatus(week, progKey) { return store.done[week + ':' + progKey] || null; }
function setDayStatus(week, progKey, status, date = iso(new Date())) {
  const k = week + ':' + progKey;
  if (status) store.done[k] = { status, date };
  else delete store.done[k];
  store.progress = deriveProgress(); // дата могла измениться — пересчитываем точку очереди
  saveStore(); render();
}
// первый невыполненный тренировочный день программы — «текущий» по факту
function cursorInfo() {
  const P = PROG() || [];
  for (const w of P) {
    for (const pk of ['d1', 'd2', 'd3', 'd4']) {
      const dd = w.days[pk];
      if (!dd || dd.rest) continue;
      if (!dayStatus(w.n, pk)) return { week: w.n, progKey: pk, title: dd.title };
    }
  }
  return null;
}

/* ---------- рендер дня ---------- */
function exRow(ex, wn, d, bi, ei) {
  const id = `w${wn}-${d}-${bi}-${ei}`;
  const last = lastLog(ex.n);
  // персонажи временно отключены — ждём ручной пиксель-арт (движок в sprites.js)
  return `<div class="ex" data-exid="${id}">
    <div class="ex-row">
      <span class="ex-name">${esc(ex.n)}</span>
      <span class="ex-scheme">${esc(ex.s)}</span>
      <button class="qbtn" data-q="${esc(ex.n)}" title="Описание упражнения" aria-label="Описание: ${esc(ex.n)}">?</button>
    </div>
    ${ex.w ? `<div class="logrow">
      <label for="w-${id}">вес, кг</label>
      <input id="w-${id}" inputmode="decimal" placeholder="—" data-weight>
      <input class="note" placeholder="заметка" data-note>
      <button class="logbtn" data-log="${id}" data-name="${esc(ex.n)}">ЗАПИСАТЬ</button>
      ${last ? `<span class="lastlog">последнее: <b>${esc(last.weight || '—')}${last.weight ? ' кг' : ''}</b> ${last.note ? '· ' + esc(last.note) : ''} · ${last.date.slice(8)}.${last.date.slice(5, 7)}</span>` : ''}
    </div>` : (last ? `<div class="logrow"><span class="lastlog">в дневнике: <b>${esc(last.weight || '')}${last.weight ? ' кг' : ''}</b> ${last.note ? esc(last.note) : ''}</span></div>` : '')}
  </div>`;
}

function renderDay() {
  const P = PROG() || [];
  const wk = P[curWeek - 1];

  if (!wk) {
    $view.innerHTML = `<section class="block px"><div class="empty">
      ПРОГРАММА ПУСТАЯ<br><br>загрузи свою из файла<br>или начни со стартового шаблона</div></section>
      <div class="toolbar">
        <button class="toolbtn" id="btnImportProg">▲ ИМПОРТ ИЗ ФАЙЛА</button>
        <button class="toolbtn" id="btnLoadBase">▼ СТАРТОВЫЙ ШАБЛОН</button>
        <button class="toolbtn" id="btnNewWeek">+ ПУСТАЯ НЕДЕЛЯ</button>
      </div>`;
    document.getElementById('btnNewWeek').addEventListener('click', () => {
      programOverride = [newWeek(1)];
      if (!metaOverride) { metaOverride = JSON.parse(JSON.stringify(STARTER_META_INFO)); saveMeta(); }
      store.done = {}; store.progress = null; saveStore(); // новая программа — чистый прогресс
      curWeek = 1; curQ = 0; curView = 'day'; saveProgram(); render();
    });
    document.getElementById('btnLoadBase').addEventListener('click', () => {
      programOverride = JSON.parse(JSON.stringify(STARTER_WEEKS));
      if (!metaOverride) { metaOverride = JSON.parse(JSON.stringify(STARTER_META_INFO)); saveMeta(); }
      store.done = {}; store.progress = null; saveStore();
      curWeek = 1; curQ = 0; curView = 'day'; saveProgram(); render();
      toast('ШАБЛОН ЗАГРУЖЕН ▼');
    });
    document.getElementById('btnImportProg').addEventListener('click', () =>
      document.getElementById('progFile').click());
    return;
  }

  const progKey = QUEUE[curQ] || 'd1';
  const d = wk.days[progKey] || wk.days.rest;

  if (editMode) { renderDayEdit(P, wk, d); return; }

  // актуальная позиция: выполненный день держится до конца дня, отдых идёт по датам
  const cur = currentPosition();
  const isCursor = cur.week === curWeek && cur.q === curQ;
  const badge = isCursor ? '<span class="today-badge cursor-badge">ТЕКУЩИЙ</span>' : '';
  const dayLbl = d.rest ? `отдых · позиция ${curQ + 1} из ${QUEUE.length}` : `день ${progKey.slice(1)} недели ${curWeek} · позиция ${curQ + 1} из ${QUEUE.length}`;

  let html = `<div class="weekinfo px">
    <span class="theme">Неделя ${wk.n} — ${esc(wk.theme)}</span>
    <span class="rpe">${esc(wk.rpe)}</span>
    <span class="hint">${esc(wk.hint)}</span>
  </div>
  <div class="dayhead px">
    <h2>${esc(d.title)}${badge}</h2>
    <div class="meta"><span><b>${dayLbl}</b></span><span>фокус: <b>${esc(d.focus)}</b></span><span>время: <b>${esc(d.dur)}</b></span></div>
  </div>`;

  // панель выполнения на тренировочном дне (дата пишется по факту нажатия)
  if (!d.rest && progKey !== 'rest') {
    const st = dayStatus(curWeek, progKey);
    if (!st) {
      html += `<div class="donebar px">
        <button class="toolbtn" data-done="done">■ ВЫПОЛНЕНО</button>
        <button class="toolbtn" data-done="skipped">✗ ПРОПУСТИТЬ</button>
      </div>`;
    } else if (st.status === 'done') {
      html += `<div class="donebar px"><span class="donestatus done">■ ВЫПОЛНЕНО</span>
        <label class="done-date">дата <input type="date" data-done-date value="${st.date}" max="${iso(new Date())}" title="Изменить дату выполнения"></label>
        <button class="toolbtn" data-done="">ОТМЕНИТЬ</button></div>`;
    } else {
      html += `<div class="donebar px"><span class="donestatus skipped">✗ ПРОПУЩЕН</span>
        <button class="toolbtn" data-done="">ОТМЕНИТЬ</button></div>`;
    }
  }
  if (SHOW_ACTIVE_WORKOUT && !d.rest && progKey !== 'rest' && (d.blocks || []).some(b => (b.items || []).length)) {
    const resume = activeSession && activeSession.week === curWeek && activeSession.progKey === progKey;
    html += `<div class="donebar px">
      <button class="toolbtn" id="btnActiveStart">▶ ${resume ? 'ПРОДОЛЖИТЬ' : 'РЕЖИМ ТРЕНИРОВКИ'}</button>
      <span class="donestatus wait">одно упражнение на экране</span>
    </div>`;
  }
  if (!cursorInfo() && P.length) {
    html += `<div class="donebar px"><span class="donestatus done">ЦИКЛ ЗАВЕРШЁН ■ все тренировки выполнены</span></div>`;
  }
  const nextUndone = cursorInfo();
  if (d.rest && nextUndone && nextUndone.week === curWeek && QUEUE.indexOf(nextUndone.progKey) > curQ) {
    html += `<div class="donebar px"><span class="donestatus wait">следом по очереди: ${esc(nextUndone.title)} · неделя ${nextUndone.week}</span></div>`;
  }

  if (d.rest && !d.blocks.length) {
    html += `<section class="block px"><div class="restbox">
      <div class="big">ОТДЫХ</div>
      <ul class="restrec">
        <li><b>Сон и питание:</b> спи 7,5–9 часов, ешь в обычном режиме и пей достаточно воды.</li>
        <li><b>Спокойная прогулка:</b> 20–30 минут в комфортном темпе, по возможности с дыханием носом.</li>
        <li><b>Мягкая мобилити:</b> 5–10 минут для голеностопа, таза и грудного отдела, без боли и форсирования.</li>
        <li><b>Без перегрузки:</b> сегодня без интенсивных интервалов и работы до отказа.</li>
      </ul>
    </div></section>`;
  } else {
    if (!d.rest) {
      const warm = d.warm || WARMUP;
      const warmItems = d.warmNote ? [...warm.items, 'Акцент дня: ' + d.warmNote] : warm.items;
      html += `<details class="px block"><summary>${esc(warm.title)}</summary><ul>${warmItems.map(i => `<li>${esc(i)}</li>`).join('')}</ul></details>`;
    }

    d.blocks.forEach((b, bi) => {
      html += `<section class="block px">
        <div class="block-head"><h3>${esc(b.t)}</h3></div>
        ${b.note ? `<div class="block-note">${esc(b.note)}</div>` : ''}
        ${b.items.map((ex, ei) => exRow(ex, curWeek, curQ, bi, ei)).join('')}
      </section>`;
    });

    if (!d.rest) {
      const cool = d.cool || COOLDOWN;
      html += `<details class="px block"><summary>${esc(cool.title)}</summary><ul>${cool.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul></details>`;
    }
  }

  $view.innerHTML = html;

  // обработчики: описания
  $view.querySelectorAll('[data-q]').forEach(b =>
    b.addEventListener('click', () => openModal(b.dataset.q)));

  // обработчики: выполнение дня; день остаётся на экране до конца дня,
  // продвижение по календарным дням считает currentPosition()
  $view.querySelectorAll('[data-done]').forEach(b =>
    b.addEventListener('click', () => setDayStatus(curWeek, progKey, b.dataset.done || null)));

  $view.querySelectorAll('[data-done-date]').forEach(input =>
    input.addEventListener('change', () => {
      const st = dayStatus(curWeek, progKey);
      const today = iso(new Date());
      if (!st || st.status !== 'done') return;
      if (!input.value || input.value > today) {
        input.value = st.date;
        toast('ВЫБЕРИ СЕГОДНЯ ИЛИ БОЛЕЕ РАННЮЮ ДАТУ');
        return;
      }
      st.date = input.value;
      store.progress = deriveProgress();
      saveStore();
      toast('ДАТА ВЫПОЛНЕНИЯ ИЗМЕНЕНА');
      render();
    }));

  // обработчики: запись веса; первая сохранённая запись завершает день
  $view.querySelectorAll('[data-log]').forEach(btn =>
    btn.addEventListener('click', () => {
      const row = btn.closest('.ex');
      const result = recordExercise({
        week: curWeek, progKey, name: btn.dataset.name,
        weight: row.querySelector('[data-weight]').value,
        note: row.querySelector('[data-note]').value,
      });
      if (!result) { toast('ПУСТО — ВВЕДИ ВЕС ИЛИ ЗАМЕТКУ'); return; }
      toast(result.autoDone ? 'ЗАПИСАНО ■ ТРЕНИРОВКА ВЫПОЛНЕНА' : 'ЗАПИСАНО ■');
      render();
    }));
}

/* ---------- активная тренировка ---------- */
function activeExercises() {
  if (!activeSession) return [];
  const wk = (PROG() || [])[activeSession.week - 1];
  const d = wk && (wk.days[activeSession.progKey] || wk.days.rest);
  if (!d || d.rest) return [];
  return (d.blocks || []).flatMap((b, bi) => (b.items || []).map((ex, ei) => ({
    ...ex, blockTitle: b.t || '', bi, ei,
  })));
}

function openActiveWorkout(week, progKey) {
  if (!activeSession || activeSession.week !== week || activeSession.progKey !== progKey) {
    activeSession = {
      week, progKey, index: 0,
      drafts: {}, entryIds: {}, completed: new Set(), finished: false,
    };
  }
  document.body.classList.add('active-open');
  document.querySelector('.wrap').inert = true;
  document.querySelector('.wrap').setAttribute('aria-hidden', 'true');
  renderActiveWorkout();
}

function captureActiveDraft() {
  if (!activeSession || activeSession.finished || !$activeRoot.firstElementChild) return;
  const weight = document.getElementById('activeWeight');
  const note = document.getElementById('activeNote');
  if (!weight && !note) return;
  activeSession.drafts[activeSession.index] = {
    weight: weight ? weight.value : '',
    note: note ? note.value : '',
  };
}

function closeActiveWorkout() {
  captureActiveDraft();
  $activeRoot.innerHTML = '';
  document.body.classList.remove('active-open');
  const wrap = document.querySelector('.wrap');
  wrap.inert = false;
  wrap.removeAttribute('aria-hidden');
  const start = document.getElementById('btnActiveStart');
  if (start) start.focus({ preventScroll: true });
}

function finishActiveWorkout() {
  if (!activeSession) return;
  const { week, progKey } = activeSession;
  const st = dayStatus(week, progKey);
  if (!st || st.status !== 'done') {
    store.done[week + ':' + progKey] = { status: 'done', date: iso(new Date()) };
    store.progress = deriveProgress();
    saveStore();
  }
  activeSession = null;
  render();
  closeActiveWorkout();
  toast('ТРЕНИРОВКА ЗАВЕРШЕНА ■');
}

function saveActiveCurrent() {
  if (!activeSession) return;
  captureActiveDraft();
  const items = activeExercises();
  const ex = items[activeSession.index];
  if (!ex) return;

  const index = activeSession.index;
  const draft = activeSession.drafts[index] || { weight: '', note: '' };
  const oldId = activeSession.entryIds[index] ?? null;
  const hasValues = !!(draft.weight.trim() || draft.note.trim());
  let result = null;

  if (hasValues) {
    result = recordExercise({
      week: activeSession.week, progKey: activeSession.progKey, name: ex.n,
      weight: draft.weight, note: draft.note, entryId: oldId,
    });
    if (result) activeSession.entryIds[index] = result.entry.id;
  }
  activeSession.completed.add(index);

  if (result) {
    render(); // обновляем дневник и отметку дня под полноэкранным режимом
    toast(result.autoDone ? 'ЗАПИСАНО ■ ТРЕНИРОВКА ВЫПОЛНЕНА' : 'ЗАПИСАНО ■');
  } else {
    toast(oldId !== null ? 'ЗАПИСЬ СОХРАНЕНА ■' : 'ОТМЕЧЕНО БЕЗ ЗАПИСИ ■');
  }

  if (index === items.length - 1) activeSession.finished = true;
  else activeSession.index += 1;
  renderActiveWorkout();
}

function renderActiveWorkout() {
  if (!activeSession) return;
  const items = activeExercises();
  if (!items.length) {
    closeActiveWorkout();
    toast('В ЭТОМ ДНЕ НЕТ УПРАЖНЕНИЙ');
    return;
  }
  activeSession.index = Math.max(0, Math.min(activeSession.index, items.length - 1));

  const previousFocus = $activeRoot.contains(document.activeElement) ? document.activeElement.id : '';
  const { week, progKey } = activeSession;
  const wk = PROG()[week - 1];
  const d = wk.days[progKey] || wk.days.rest;
  const progress = `<div class="active-progress" aria-label="Прогресс: упражнение ${activeSession.index + 1} из ${items.length}">${items.map((_, i) =>
    `<span class="${activeSession.completed.has(i) ? 'done' : ''} ${!activeSession.finished && i === activeSession.index ? 'current' : ''}"></span>`).join('')}</div>`;
  const top = `<div class="active-top">
    <div class="active-top-title">${esc(d.title)} · НЕДЕЛЯ ${week}</div>
    <button class="active-close" id="activeClose" aria-label="Закрыть режим тренировки">X</button>
  </div>`;

  if (activeSession.finished) {
    const savedCount = Object.values(activeSession.entryIds).filter(id =>
      store.entries.some(e => String(e.id) === String(id))).length;
    $activeRoot.innerHTML = `<div class="active-back" role="dialog" aria-modal="true" aria-label="Итог тренировки">
      <div class="active-shell">${top}
        <section class="active-panel active-summary">
          ${progress}
          <h2>ИТОГ ТРЕНИРОВКИ</h2>
          <p>Отмечено упражнений: <b>${activeSession.completed.size} / ${items.length}</b><br>
          Записей в дневнике: <b>${savedCount}</b></p>
          <button class="active-primary" id="activeFinish">ЗАВЕРШИТЬ ТРЕНИРОВКУ</button>
          <div class="active-nav">
            <button class="toolbtn" id="activeBackToList">К УПРАЖНЕНИЯМ</button>
            <button class="toolbtn" id="activeCloseSummary">ЗАКРЫТЬ</button>
          </div>
        </section>
      </div>
    </div>`;
    document.getElementById('activeClose').addEventListener('click', closeActiveWorkout);
    document.getElementById('activeCloseSummary').addEventListener('click', closeActiveWorkout);
    document.getElementById('activeFinish').addEventListener('click', finishActiveWorkout);
    document.getElementById('activeBackToList').addEventListener('click', () => {
      activeSession.finished = false;
      activeSession.index = items.findIndex((_, i) => !activeSession.completed.has(i));
      if (activeSession.index < 0) activeSession.index = 0;
      renderActiveWorkout();
    });
  } else {
    const index = activeSession.index;
    const ex = items[index];
    const entryId = activeSession.entryIds[index] ?? null;
    const previous = lastLog(ex.n, entryId);
    const draft = activeSession.drafts[index] || {
      weight: previous && previous.weight ? String(previous.weight) : '', note: '',
    };
    activeSession.drafts[index] = draft;
    const previousText = previous
      ? `<b>${esc(previous.weight || '—')}${previous.weight ? ' кг' : ''}</b>${previous.note ? ' · ' + esc(previous.note) : ''} · ${previous.date.slice(8)}.${previous.date.slice(5, 7)}`
      : '—';
    const doneHere = activeSession.completed.has(index);

    $activeRoot.innerHTML = `<div class="active-back" role="dialog" aria-modal="true" aria-labelledby="activeExName">
      <div class="active-shell">${top}
        <section class="active-panel">
          ${progress}
          <div class="active-meta"><span>УПРАЖНЕНИЕ <b>${index + 1} / ${items.length}</b></span><span>${esc(ex.blockTitle)}</span></div>
          <h2 class="active-name" id="activeExName">${esc(ex.n)}</h2>
          <div class="active-scheme">${esc(ex.s)}</div>
          <button class="toolbtn active-description" id="activeDescr">? ОПИСАНИЕ ТЕХНИКИ</button>
          <div class="active-session-status">${doneHere ? '✓ ОТМЕЧЕНО В ЭТОЙ ТРЕНИРОВКЕ' : ''}</div>
        </section>
        <section class="active-panel active-form">
          <div class="active-last">Прошлый результат: ${previousText}</div>
          ${ex.w ? `<label class="active-field" for="activeWeight">ВЕС, КГ
            <input class="active-input" id="activeWeight" inputmode="decimal" autocomplete="off" placeholder="—" value="${esc(draft.weight)}">
          </label>
          <div class="active-quick" aria-label="Быстро изменить вес">
            ${[-2, -1, 1, 2].map(delta => `<button data-active-delta="${delta}" aria-label="${delta > 0 ? 'Прибавить' : 'Убавить'} ${Math.abs(delta)} кг">${delta > 0 ? '+' : '−'}${Math.abs(delta)} кг</button>`).join('')}
          </div>` : ''}
          <label class="active-field" for="activeNote">ЗАМЕТКА
            <input class="active-input" id="activeNote" autocomplete="off" placeholder="самочувствие, повторы, комментарий" value="${esc(draft.note)}">
          </label>
          <button class="active-primary" id="activeSave">${index === items.length - 1 ? 'СОХРАНИТЬ И ПОКАЗАТЬ ИТОГ' : 'СОХРАНИТЬ И ДАЛЬШЕ'}</button>
          <div class="active-nav">
            <button class="toolbtn" id="activeBack" ${index === 0 ? 'disabled' : ''}><svg class="active-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true" focusable="false"><path d="M20 12H4M10 6l-6 6 6 6"/></svg> НАЗАД</button>
            <button class="toolbtn" id="activeNext">${index === items.length - 1 ? 'К ИТОГУ' : 'ДАЛЬШЕ / ПРОПУСК'} <svg class="active-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true" focusable="false"><path d="M4 12h16M14 6l6 6-6 6"/></svg></button>
          </div>
        </section>
      </div>
    </div>`;

    document.getElementById('activeClose').addEventListener('click', closeActiveWorkout);
    document.getElementById('activeDescr').addEventListener('click', () => openModal(ex.n));
    document.getElementById('activeSave').addEventListener('click', saveActiveCurrent);
    document.getElementById('activeBack').addEventListener('click', () => {
      if (activeSession.index === 0) return;
      captureActiveDraft();
      activeSession.index -= 1;
      renderActiveWorkout();
    });
    document.getElementById('activeNext').addEventListener('click', () => {
      captureActiveDraft();
      if (activeSession.index === items.length - 1) activeSession.finished = true;
      else activeSession.index += 1;
      renderActiveWorkout();
    });
    $activeRoot.querySelectorAll('[data-active-delta]').forEach(btn =>
      btn.addEventListener('click', () => {
        const input = document.getElementById('activeWeight');
        const current = parseFloat(String(input.value).replace(',', '.')) || 0;
        const next = Math.max(0, Math.round((current + Number(btn.dataset.activeDelta)) * 10) / 10);
        input.value = String(next);
        captureActiveDraft();
      }));
  }

  const back = $activeRoot.firstElementChild;
  if (back) back.scrollTop = 0;
  const focusTarget = (previousFocus && document.getElementById(previousFocus)) || document.getElementById('activeClose');
  if (focusTarget) focusTarget.focus({ preventScroll: true });
}

$view.addEventListener('click', e => {
  const btn = e.target.closest('#btnActiveStart');
  if (btn) openActiveWorkout(curWeek, QUEUE[curQ] || 'd1');
});

/* ---------- редактор программы ---------- */
function renderDayEdit(P, wk, d) {
  const inp = (val, ph) => `<input class="einput" value="${esc(val || '')}" placeholder="${esc(ph || '')}">`;

  let html = `<div class="weekinfo px"><span class="theme" style="color:var(--warn)">РЕЖИМ ПРАВКИ — изменения сохраняются сразу</span></div>
  <section class="block px editblock">
    <div class="block-head"><h3>НЕДЕЛЯ</h3></div>
    <label class="elabel">название недели</label><div data-ebind="wk.theme">${inp(wk.theme, 'например: Накопление')}</div>
    <label class="elabel">нагрузка (RPE · вес)</label><div data-ebind="wk.rpe">${inp(wk.rpe, 'например: RPE 6–7 · 16 кг')}</div>
    <label class="elabel">заметка к неделе</label><div data-ebind="wk.hint">${inp(wk.hint, 'короткая подсказка')}</div>
    <div class="toolbar">
      <button class="toolbtn" id="btnAddWeek">+ НЕДЕЛЯ</button>
      <button class="toolbtn" id="btnImportProg">▲ ИМПОРТ ИЗ ФАЙЛА</button>
      <button class="toolbtn danger" id="btnDelWeek">УДАЛИТЬ НЕДЕЛЮ ${wk.n}</button>
    </div>
  </section>

  <section class="block px editblock">
    <div class="block-head"><h3>ДЕНЬ (${DAY_NAMES[curView]})</h3></div>
    <label class="elabel">название дня</label><div data-ebind="d.title">${inp(d.title, 'например: День 1 · Толчок + ноги')}</div>
    <label class="elabel">фокус</label><div data-ebind="d.focus">${inp(d.focus, 'например: Гиревая дисциплина')}</div>
    <label class="elabel">время</label><div data-ebind="d.dur">${inp(d.dur, 'например: 60 мин')}</div>
    <label class="echeck"><input type="checkbox" id="edRest" ${d.rest ? 'checked' : ''}> день отдыха</label>
  </section>`;

  (d.blocks || []).forEach((b, bi) => {
    html += `<section class="block px editblock">
      <div class="block-head"><h3>БЛОК ${bi + 1}</h3></div>
      <label class="elabel">название блока</label><div data-ebind="b${bi}.t">${inp(b.t, 'Основная часть')}</div>
      ${b.items.map((ex, ei) => `
        <div class="editrow">
          <div class="editrow-main">
            <div data-ebind="b${bi}.i${ei}.n">${inp(ex.n, 'упражнение')}</div>
            <div data-ebind="b${bi}.i${ei}.s">${inp(ex.s, 'схема: 3×10 · 16 кг')}</div>
          </div>
          <label class="echeck" title="показывать поле веса"><input type="checkbox" data-ew="${bi}.${ei}" ${ex.w ? 'checked' : ''}> вес</label>
          <button class="del" data-dex="${bi}.${ei}" aria-label="Удалить упражнение">X</button>
        </div>`).join('')}
      <div class="toolbar">
        <button class="toolbtn" data-addex="${bi}">+ УПРАЖНЕНИЕ</button>
        <button class="toolbtn danger" data-delblock="${bi}">УДАЛИТЬ БЛОК</button>
      </div>
    </section>`;
  });

  html += `<div class="toolbar"><button class="toolbtn" id="btnAddBlock">+ БЛОК</button></div>`;

  $view.innerHTML = html;

  // текстовые поля: меняют модель без перерисовки (фокус не теряется)
  $view.querySelectorAll('[data-ebind] input').forEach(el => {
    el.addEventListener('input', () => {
      const path = el.closest('[data-ebind]').dataset.ebind.split('.');
      if (path[0] === 'wk') { wk[path[1]] = el.value; }
      else if (path[0] === 'd') { d[path[1]] = el.value; }
      else { // b<bi>.t или b<bi>.i<ei>.<f>
        const b = d.blocks[+path[0].slice(1)];
        if (path.length === 2) b.t = el.value;
        else b.items[+path[1].slice(1)][path[2]] = el.value;
      }
      saveProgram();
      renderNav(); // обновить подписи недель в навигаторе
    });
  });

  document.getElementById('edRest').addEventListener('change', e => {
    d.rest = e.target.checked; saveProgram(); render();
  });

  document.getElementById('btnAddWeek').addEventListener('click', () => {
    P.push(newWeek(P.length + 1)); saveProgram(); curWeek = P.length; render();
  });
  document.getElementById('btnImportProg').addEventListener('click', () =>
    document.getElementById('progFile').click());
  document.getElementById('btnDelWeek').addEventListener('click', () => {
    P.splice(curWeek - 1, 1); renumberWeeks(P);
    curWeek = Math.max(1, Math.min(curWeek, P.length));
    if (!P.length) programOverride = P; // пустая программа — чистый лист
    saveProgram(); render();
  });
  document.getElementById('btnAddBlock').addEventListener('click', () => {
    d.blocks = d.blocks || []; d.blocks.push(newBlock()); saveProgram(); render();
  });
  $view.querySelectorAll('[data-addex]').forEach(b =>
    b.addEventListener('click', () => {
      d.blocks[+b.dataset.addex].items.push(newExercise()); saveProgram(); render();
    }));
  $view.querySelectorAll('[data-delblock]').forEach(b =>
    b.addEventListener('click', () => {
      d.blocks.splice(+b.dataset.delblock, 1); saveProgram(); render();
    }));
  $view.querySelectorAll('[data-dex]').forEach(b =>
    b.addEventListener('click', () => {
      const [bi, ei] = b.dataset.dex.split('.').map(Number);
      d.blocks[bi].items.splice(ei, 1); saveProgram(); render();
    }));
  $view.querySelectorAll('[data-ew]').forEach(c =>
    c.addEventListener('change', () => {
      const [bi, ei] = c.dataset.ew.split('.').map(Number);
      d.blocks[bi].items[ei].w = c.checked; saveProgram();
    }));
}

/* ---------- модалка с описанием ---------- */
function showModal(name, descr) {
  $modalRoot.innerHTML = `<div class="modal-back" role="dialog" aria-modal="true" aria-label="${esc(name)}">
    <div class="modal px">
      <button class="x" aria-label="Закрыть">X</button>
      <h3>${esc(name)}</h3>
      <p>${esc(descr)}</p>
    </div>
  </div>`;
  const back = $modalRoot.firstElementChild;
  back.querySelector('.x').addEventListener('click', closeModal);
  back.addEventListener('click', e => { if (e.target === back) closeModal(); });
  back.querySelector('.x').focus();
}

function descrCache() {
  try { return JSON.parse(localStorage.getItem('sportlog.descr') || '{}'); }
  catch (e) { return {}; }
}

async function openModal(name) {
  let descr = DESCR[name] || descrCache()[name];
  if (descr) { showModal(name, descr); return; }
  if (!remote.token) { showModal(name, 'Описание пока не добавлено. Войди в аккаунт (ИНФО) — найду описание автоматически.'); return; }
  showModal(name, '…ищу описание…');
  try {
    const r = await api('/api/describe', { method: 'POST', body: JSON.stringify({ name }) });
    if (r.ok) {
      const d = await r.json();
      const cache = descrCache();
      cache[name] = d.description;
      localStorage.setItem('sportlog.descr', JSON.stringify(cache));
      if ($modalRoot.firstElementChild) showModal(name, d.description); // модалка ещё открыта
      return;
    }
  } catch (e) { /* нет сети/сервера */ }
  if ($modalRoot.firstElementChild) showModal(name, 'Описание пока не добавлено.');
}
function closeModal() {
  const wasOpen = !!$modalRoot.firstElementChild;
  $modalRoot.innerHTML = '';
  if (wasOpen && $activeRoot.firstElementChild) {
    const descr = document.getElementById('activeDescr');
    if (descr) descr.focus({ preventScroll: true });
  }
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if ($modalRoot.firstElementChild) closeModal();
    else if ($activeRoot.firstElementChild) closeActiveWorkout();
    return;
  }
  if (e.key !== 'Tab' || !$activeRoot.firstElementChild || $modalRoot.firstElementChild) return;
  const focusable = [...$activeRoot.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter(el => el.getClientRects().length);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && (document.activeElement === first || !$activeRoot.contains(document.activeElement))) {
    e.preventDefault(); last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !$activeRoot.contains(document.activeElement))) {
    e.preventDefault(); first.focus();
  }
});

/* ---------- дневник ---------- */
function renderDiary() {
  const byDate = {};
  store.entries.forEach(e => { (byDate[e.date] = byDate[e.date] || []).push(e); });
  const dates = Object.keys(byDate).sort().reverse();

  let html = `<div class="dayhead px"><h2>ДНЕВНИК ТРЕНИРОВОК</h2>
    <div class="meta"><span>записей: <b>${store.entries.length}</b></span><span>дней: <b>${dates.length}</b></span></div></div>`;

  if (!dates.length) {
    html += `<section class="block px"><div class="empty">пока пусто —<br>записывай веса на странице тренировки</div></section>`;
  } else {
    dates.forEach(dt => {
      const list = byDate[dt];
      const wd = DAY_NAMES[list[0].day] || (String(list[0].day).startsWith('d') ? 'день ' + String(list[0].day).slice(1) : 'отдых');
      html += `<section class="block px diary-day">
        <div class="dhead"><h3>${dt.slice(8)}.${dt.slice(5, 7)}.${dt.slice(0, 4)}</h3><span>${wd} · неделя ${list[0].week}</span></div>
        ${list.map(e => `<div class="dentry">
          <span class="n">${esc(e.exName)}</span>
          <span class="w">${e.weight ? esc(e.weight) + ' кг' : ''}</span>
          <span class="c">${esc(e.note || '')}</span>
          <button class="del" data-del="${e.id}" aria-label="Удалить запись">X</button>
        </div>`).join('')}
      </section>`;
    });
  }

  html += `<div class="toolbar">
    <button class="toolbtn" id="btnExport">▼ ЭКСПОРТ JSON</button>
    <button class="toolbtn" id="btnImport">▲ ИМПОРТ JSON</button>
  </div>`;

  $view.innerHTML = html;

  $view.querySelectorAll('[data-del]').forEach(b =>
    b.addEventListener('click', () => {
      store.entries = store.entries.filter(e => e.id !== +b.dataset.del);
      saveStore(); render();
    }));
  document.getElementById('btnExport').addEventListener('click', exportJSON);
  document.getElementById('btnImport').addEventListener('click', () =>
    document.getElementById('importFile').click());
}

/* ---------- календарь: факты выполнения + точки-рекомендации ---------- */
let calCursor = null; // первое число отображаемого месяца

function doneDates() {
  return Object.values(store.done)
    .filter(s => s && s.status === 'done' && s.date)
    .map(s => s.date);
}
function weekStreak(dates) {
  // недель подряд с ≥1 тренировкой; текущая незавершённая неделя серию не рвёт
  const set = new Set(dates);
  const monday = new Date();
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  const hasInWeek = off => {
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getTime() - (off * 7 - i) * DAY_MS);
      if (set.has(iso(d))) return true;
    }
    return false;
  };
  let n = 0, off = hasInWeek(0) ? 0 : 1;
  while (hasInWeek(off)) { n++; off++; }
  return n;
}

function renderCal() {
  const now = new Date();
  const todayIso = iso(now);
  if (!calCursor) calCursor = new Date(now.getFullYear(), now.getMonth(), 1);
  if (!store.recFrom) { store.recFrom = todayIso; saveStore(); } // «долгов» задним числом не рисуем
  const rec = store.rec || REC_DEFAULT;
  const dates = doneDates();
  const doneSet = new Set(dates);
  const monthKey = iso(calCursor).slice(0, 7);
  const monthCount = dates.filter(d => d.startsWith(monthKey)).length;

  // сетка 6 недель с понедельника
  const first = new Date(calCursor);
  const start = new Date(first);
  start.setDate(1 - (first.getDay() + 6) % 7);
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getTime() + i * DAY_MS);
    const di = iso(d);
    const inMonth = d.getMonth() === calCursor.getMonth();
    const done = doneSet.has(di);
    const isToday = di === todayIso;
    // точка-рекомендация: только в своём месяце, с даты включения, если не выполнено
    let dot = '';
    if (inMonth && !done && rec.includes(wdKey(d)) && di >= store.recFrom) {
      dot = `<span class="dot${di < todayIso ? ' warn' : ''}"></span>`;
    }
    cells += `<div class="calcell${inMonth ? ' inmonth' : ''}${done ? ' done' : ''}${isToday ? ' today' : ''}">${inMonth ? d.getDate() : ''}${dot}</div>`;
  }

  $view.innerHTML = `<div class="dayhead px"><h2>КАЛЕНДАРЬ</h2>
    <div class="meta"><span>закрашено — выполнено · точка — рекомендация</span></div></div>
  <section class="block px" style="padding:12px 14px">
    <div style="font-size:20px">этот месяц: <b style="color:var(--accent);font-weight:400">${monthCount}</b> тренировок · всего: <b style="color:var(--accent);font-weight:400">${dates.length}</b> · серия: <b style="color:var(--accent);font-weight:400">${weekStreak(dates)}</b> нед.</div>
  </section>
  <section class="block px">
    <div class="calnav">
      <button class="toolbtn" data-cal="-1">◀</button>
      <b style="font-size:20px">${String(calCursor.getMonth() + 1).padStart(2, '0')}.${calCursor.getFullYear()}</b>
      <button class="toolbtn" data-cal="1">▶</button>
    </div>
    <div class="calgrid">${DAY_ORDER.map(k => `<div class="calwd">${DAY_NAMES[k]}</div>`).join('')}</div>
    <div class="calgrid">${cells}</div>
    <div style="padding:0 14px 12px;font-size:16px;color:var(--text-dim)">точка — день по твоему ритму (ИНФО → РЕКОМЕНДУЕМЫЙ РИТМ); тусклая точка в прошлом — рекомендация не закрыта. это ориентир, а не обязаловка</div>
  </section>`;

  $view.querySelectorAll('[data-cal]').forEach(b =>
    b.addEventListener('click', () => {
      calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + +b.dataset.cal, 1);
      render();
    }));
}

/* ---------- статистика ---------- */
let statsEx = null;
let statsPicker = false;
let statsTrackQuery = '';

function allExerciseNames() {
  const names = new Set(Array.isArray(store.trackedEx) ? store.trackedEx : []);
  store.entries.forEach(e => { if (e.exName) names.add(e.exName); });
  (PROG() || []).forEach(w => Object.values(w.days || {}).forEach(day =>
    (day.blocks || []).forEach(b => (b.items || []).forEach(ex => { if (ex.n) names.add(ex.n); }))));
  return [...names].sort((a, b) => a.localeCompare(b, 'ru'));
}

function exStats() {
  const byEx = {};
  store.entries.forEach(e => {
    const w = parseFloat(String(e.weight || '').replace(',', '.'));
    if (!isFinite(w)) return;
    (byEx[e.exName] = byEx[e.exName] || []).push({ ...e, wNum: w });
  });
  Object.values(byEx).forEach(l =>
    l.sort((a, b) => (a.date + (a.ts || '')).localeCompare(b.date + (b.ts || ''))));
  return byEx;
}

function renderStats() {
  const byEx = exStats();
  const allNames = allExerciseNames();
  const tracked = [...new Set(Array.isArray(store.trackedEx) ? store.trackedEx : [])]
    .filter(Boolean).sort((a, b) => a.localeCompare(b, 'ru'));
  if (!tracked.includes(statsEx)) statsEx = tracked[0] || null;

  let html = `<div class="dayhead px"><h2>СТАТИСТИКА</h2>
    <div class="meta"><span>отслеживается: <b>${tracked.length}</b></span></div></div>
  <div class="toolbar stats-tools"><button class="toolbtn" id="btnTrackPicker">${statsPicker ? '− СКРЫТЬ ПОЛНЫЙ СПИСОК' : '+ ДОБАВИТЬ УПРАЖНЕНИЕ'}</button></div>`;

  if (statsPicker) {
    html += `<section class="block px" style="padding:12px">
      <input class="einput tracksearch" id="trackSearch" value="${esc(statsTrackQuery)}" placeholder="НАЙТИ УПРАЖНЕНИЕ" autocomplete="off" aria-label="Поиск упражнения">
      <div class="expick tracklist">${allNames.map(n => {
        const selected = tracked.includes(n);
        return `<button class="exbtn ${selected ? 'active' : ''}" data-track="${esc(n)}" data-search="${esc(n.toLocaleLowerCase('ru'))}" aria-pressed="${selected}">${selected ? '■' : '□'} ${esc(n)}</button>`;
      }).join('')}</div>
      <div class="empty" id="trackEmpty" hidden>ничего не найдено</div>
    </section>`;
  }

  if (!tracked.length) {
    html += `<section class="block px"><div class="empty">пока ничего не отслеживается —<br>нажми «ДОБАВИТЬ УПРАЖНЕНИЕ»<br>и выбери только нужное</div></section>`;
  } else {
    html += `<section class="block px" style="padding:10px 12px">
      <div class="expick">${tracked.map(n =>
        `<button class="exbtn ${n === statsEx ? 'active' : ''}" data-ex="${esc(n)}">${esc(n)}</button>`).join('')}</div>
    </section>`;

    const list = byEx[statsEx] || [];
    if (!list.length) {
      html += `<div class="dayhead px"><h2>${esc(statsEx)}</h2>
        <div class="meta"><span>упражнение отслеживается</span></div></div>
      <section class="block px"><div class="empty">записей с весом пока нет —<br>результат появится после записи на странице тренировки</div></section>`;
    } else {
      const ws = list.map(e => e.wNum);
      const min = Math.min(...ws), max = Math.max(...ws);
      const lastW = ws[ws.length - 1];
      const delta = ws.length > 1 ? Math.round((lastW - ws[ws.length - 2]) * 10) / 10 : 0;
      const deltaTxt = ws.length > 1 ? `${delta > 0 ? '+' : ''}${delta} кг` : '—';
      const shown = list.slice(-12);
      const bars = shown.map((e, i) => {
        const h = 15 + 85 * (max > min ? (e.wNum - min) / (max - min) : 1);
        const cls = (e.wNum === max ? ' max' : '') + (i === shown.length - 1 ? ' last' : '');
        return `<div class="stcol" title="${e.date} — ${e.wNum} кг${e.note ? ' · ' + esc(e.note) : ''}">
          <span class="stval">${e.wNum}</span>
          <div class="stbar${cls}" style="height:${h}%"></div>
          <span class="stdate">${e.date.slice(8)}.${e.date.slice(5, 7)}</span>
        </div>`;
      }).join('');

      html += `<div class="dayhead px"><h2>${esc(statsEx)}</h2>
        <div class="meta"><span>записей: <b>${list.length}</b></span><span>рекорд: <b>${max} кг</b></span><span>последний: <b>${lastW} кг</b></span><span>Δ к прошлой записи: <b class="${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}">${deltaTxt}</b></span></div></div>
      <section class="block px" style="padding:14px 10px 10px">
        <div class="statchart">${bars}</div>
        ${list.length > 12 ? `<div class="stnote">последние 12 записей из ${list.length}</div>` : ''}
      </section>
      <section class="block px" style="padding:8px 14px 12px">
        ${list.slice(-5).reverse().map(e => `<div class="dentry">
          <span class="n">${e.date.slice(8)}.${e.date.slice(5, 7)}.${e.date.slice(0, 4)}</span>
          <span class="w">${e.wNum} кг</span>
          <span class="c">${esc(e.note || '')}</span>
        </div>`).join('')}
      </section>`;
    }
    html += `<div class="toolbar stats-manage"><button class="toolbtn danger" data-untrack="${esc(statsEx)}">× УБРАТЬ ИЗ ОТСЛЕЖИВАНИЯ</button></div>`;
  }

  $view.innerHTML = html;

  document.getElementById('btnTrackPicker').addEventListener('click', () => {
    statsPicker = !statsPicker;
    renderStats();
  });
  $view.querySelectorAll('[data-ex]').forEach(b =>
    b.addEventListener('click', () => { statsEx = b.dataset.ex; renderStats(); }));

  const applyTrackFilter = () => {
    const q = statsTrackQuery.trim().toLocaleLowerCase('ru');
    let visible = 0;
    $view.querySelectorAll('[data-track]').forEach(b => {
      const show = b.dataset.search.includes(q);
      b.hidden = !show;
      if (show) visible++;
    });
    const empty = document.getElementById('trackEmpty');
    if (empty) empty.hidden = visible !== 0;
  };
  const search = document.getElementById('trackSearch');
  if (search) search.addEventListener('input', () => { statsTrackQuery = search.value; applyTrackFilter(); });
  applyTrackFilter();

  $view.querySelectorAll('[data-track]').forEach(b =>
    b.addEventListener('click', () => {
      const selected = new Set(Array.isArray(store.trackedEx) ? store.trackedEx : []);
      if (selected.has(b.dataset.track)) selected.delete(b.dataset.track);
      else selected.add(b.dataset.track);
      store.trackedEx = [...selected];
      if (!selected.has(statsEx)) statsEx = null;
      saveStore();
      renderStats();
    }));
  $view.querySelectorAll('[data-untrack]').forEach(b =>
    b.addEventListener('click', () => {
      store.trackedEx = tracked.filter(n => n !== b.dataset.untrack);
      statsEx = null;
      saveStore();
      renderStats();
    }));
}

function exportJSON() {  const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sport-dnevnik-${iso(new Date())}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('ЭКСПОРТИРОВАНО ▼');
}

document.getElementById('importFile').addEventListener('change', e => {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const data = JSON.parse(r.result);
      if (!Array.isArray(data.entries)) throw new Error('bad');
      store = { entries: data.entries, meas: data.meas || {}, done: data.done || {}, startDate: data.startDate || null, rec: data.rec || store.rec, recFrom: data.recFrom || store.recFrom, progress: data.progress || store.progress || null, trackedEx: Array.isArray(data.trackedEx) ? data.trackedEx : (store.trackedEx || []) };
      saveStore(); toast('ИМПОРТИРОВАНО ▲'); render();
    } catch (err) { toast('ОШИБКА ФАЙЛА'); }
  };
  r.readAsText(f);
  e.target.value = '';
});

/* ---------- вкладка импорта программы ---------- */
function renderImport() {
  const P = PROG() || [];
  $view.innerHTML = `<div class="dayhead px"><h2>ИМПОРТ ПРОГРАММЫ</h2>
    <div class="meta"><span>месяц целиком, одним файлом</span></div></div>
  <section class="block px" style="padding:14px">
    <p style="font-size:20px">Скинь файл с программой — <b style="color:var(--warn);font-weight:400">.txt · .md · .docx</b></p>
    <p style="font-size:18px;color:var(--text-dim);margin-top:8px">Groq сам разложит её по неделям и дням: названия, схемы, веса. Перед применением покажу, что распозналось. Разбор занимает 5–20 секунд.</p>
    <p style="font-size:18px;color:var(--text-dim);margin-top:8px">Сейчас в программе: <b style="color:var(--text-bright);font-weight:400">${P.length ? P.length + ' нед.' : 'пусто'}</b></p>
    <div class="toolbar" style="margin-top:12px">
      <button class="toolbtn" id="btnImportProg">▲ ВЫБРАТЬ ФАЙЛ</button>
    </div>
  </section>
  <section class="block px" style="padding:12px 14px">
    <p style="font-size:18px;color:var(--text-dim)">Совет: чем чётче структура в файле (неделя → день → упражнения с подходами и весами), тем точнее разбор. После импорта всё можно поправить руками в режиме ✎.</p>
  </section>`;
  document.getElementById('btnImportProg').addEventListener('click', () =>
    document.getElementById('progFile').click());
}

/* ---------- импорт программы из файла ---------- */
function showProgModal(html) {
  $modalRoot.innerHTML = `<div class="modal-back" role="dialog" aria-modal="true">
    <div class="modal px">${html}</div></div>`;
  const back = $modalRoot.firstElementChild;
  back.addEventListener('click', e => { if (e.target === back) closeModal(); });
  return back;
}

async function importProgramFile(f) {
  showProgModal(`<h3>ИМПОРТ ПРОГРАММЫ</h3><p>…разбираю файл через Groq, это может занять до минуты…</p>`);
  let d = null;
  try {
    const ext = (f.name.split('.').pop() || 'txt').toLowerCase();
    const r = await api('/api/import-program', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'x-filename': 'program.' + ext },
      body: f,
    });
    d = await r.json().catch(() => ({}));
    if (!r.ok) d = { error: d.error || 'server' };
  } catch (e) { d = { error: 'server' }; }
  if (d.error) {
    const msgs = {
      no_groq_key: 'на сервере нет ключа Groq', bad_file: 'не смог прочитать файл — проверь, что это настоящий DOCX, TXT или MD',
      empty: 'в файле не найден текст программы', parse_failed: 'не удалось распознать структуру — повтори попытку; если ошибка останется, пришли файл на проверку',
      server: 'сервер недоступен',
    };
    const back = showProgModal(`<h3>ИМПОРТ ПРОГРАММЫ</h3><p>${msgs[d.error] || d.error}</p>
      <div class="toolbar"><button class="toolbtn" data-x>ЗАКРЫТЬ</button></div>`);
    back.querySelector('[data-x]').addEventListener('click', closeModal);
    return;
  }
  const weeks = d.program;
  const list = weeks.map(w => `неделя ${w.n}: ${esc(w.theme)}`).join('<br>');
  const skipped = d.skipped ? `<p style="color:var(--danger);font-size:18px">не разобралось кусков: ${d.skipped} — проверь программу и добей руками в режиме ✎</p>` : '';
  const back = showProgModal(`<h3>ИМПОРТ ПРОГРАММЫ</h3>
    <p>распознано недель: <b>${weeks.length}</b></p>
    <p style="color:var(--text-dim);font-size:18px">${list}</p>
    ${skipped}
    <p style="color:var(--warn);font-size:18px">заменит текущую программу · отметки выполнения сбросятся, очередь начнётся с дня 1</p>
    <div class="toolbar"><button class="toolbtn" data-ok>ПРИМЕНИТЬ</button><button class="toolbtn" data-x>ОТМЕНА</button></div>`);
  back.querySelector('[data-x]').addEventListener('click', closeModal);
  back.querySelector('[data-ok]').addEventListener('click', async e => {
    const applyButton = e.currentTarget;
    applyButton.disabled = true;
    back.querySelector('[data-x]').disabled = true;
    programOverride = weeks;
    store.done = {}; store.progress = null;
    curWeek = 1; curQ = 0; curView = 'day';
    saveProgLocal(); saveLocal();
    // Одна запись на сервер: новая программа и сброшенная очередь не расходятся даже после перезагрузки.
    if (remote.token) {
      try { await pushState({ program: programOverride, diary: store }); }
      catch (err) { remote.online = false; queuePush(); queueProgPush(); }
    }
    closeModal(); render();
    toast('ПРОГРАММА ИМПОРТИРОВАНА · НЕДЕЛЯ 1 · ДЕНЬ 1');
  });
}

document.getElementById('progFile').addEventListener('change', e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) importProgramFile(f);
});

/* ---------- пользовательский фон ---------- */
async function fileToBackground(file) {
  if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) throw new Error('Нужен JPG, PNG или WebP');
  if (file.size > 15 * 1024 * 1024) throw new Error('Исходный файл слишком большой — максимум 15 МБ');
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('Не удалось прочитать изображение'));
      img.src = objectUrl;
    });
    let scale = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
    for (let attempt = 0; attempt < 6; attempt++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f2e6ec';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', 0.8);
      if (data.length <= 1200000) return data;
      scale *= 0.75;
    }
    throw new Error('Не удалось сжать изображение — попробуй другое');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

document.getElementById('bgFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const status = document.getElementById('bgStatus');
  try {
    if (status) status.textContent = '…сжимаю и сохраняю изображение…';
    appearance = { ...appearance, background: await fileToBackground(file) };
    applyAppearance();
    saveAppearance();
    if (curView === 'info') render();
    toast('ФОН СОХРАНЁН ■');
  } catch (err) {
    if (status) status.textContent = err.message;
    else toast(err.message);
  }
});

/* ---------- инфо ---------- */
function renderInfo() {
  const M = META();
  const inp = (val, ph) => `<input class="einput" value="${esc(val || '')}" placeholder="${esc(ph || '')}">`;
  let html = `<div class="dayhead px"><h2>АККАУНТ</h2></div>
  <section class="block px" style="padding:12px 14px">
    ${remote.token
      ? `<div style="font-size:20px">вход выполнен: <b style="color:var(--accent);font-weight:400">${esc(remote.login || '')}</b> · синхронизация: <b style="color:${remote.online ? 'var(--accent)' : 'var(--warn)'};font-weight:400">${remote.online ? 'онлайн' : 'офлайн — записи локально'}</b></div>
         <div style="font-size:18px;color:var(--text-dim);margin:10px 0 4px">сменить пароль (минимум 6 символов):</div>
         <div class="logrow"><input id="passOld" type="password" placeholder="текущий" autocomplete="current-password" style="width:100px"><input id="passNew" type="password" placeholder="новый" autocomplete="new-password" style="width:100px"><input id="passNew2" type="password" placeholder="ещё раз" autocomplete="new-password" style="width:100px"><button class="logbtn" id="btnPass">СМЕНИТЬ</button></div>
         <div id="passErr" style="color:var(--danger);font-size:18px;margin-top:6px"></div>
         <div class="toolbar"><button class="toolbtn" id="btnLogout">ВЫЙТИ</button></div>`
      : `<div style="font-size:20px;color:var(--text-dim);margin-bottom:8px">вход не выполнен — данные только на этом устройстве</div>
         <div class="logrow"><input id="loginName" placeholder="логин" autocomplete="username" style="width:130px"><input id="loginPass" type="password" placeholder="пароль" autocomplete="current-password" style="width:130px"><button class="logbtn" id="btnLogin">ВОЙТИ</button></div>
         <div id="loginErr" style="color:var(--danger);font-size:18px;margin-top:6px"></div>`}
  </section>

  ${remote.isAdmin ? `
  <div class="dayhead px"><h2>АДМИНКА</h2>
    <div class="meta"><span>аккаунты · чужие данные здесь не видны</span></div></div>
  <section class="block px" style="padding:12px 14px">
    <div class="logrow"><input id="newLogin" placeholder="логин: a-z 0-9 _" style="width:160px"><button class="logbtn" id="btnCreateUser">СОЗДАТЬ</button></div>
    <div id="adminMsg" style="color:var(--accent);font-size:18px;margin-top:8px;overflow-wrap:anywhere"></div>
    <div id="adminUsers" style="margin-top:10px">…</div>
  </section>` : ''}

  <div class="dayhead px"><h2>РЕКОМЕНДУЕМЫЙ РИТМ</h2></div>
  <section class="block px" style="padding:12px 14px">
    <div style="font-size:18px;color:var(--text-dim);margin-bottom:8px">в какие дни недели планируешь тренироваться — на вкладке КАЛ появятся точки-ориентиры. это не расписание: очередь программы от них не зависит</div>
    <div class="fontpick" style="flex-wrap:wrap">
      ${DAY_ORDER.map(k => `<button class="exbtn ${(store.rec || REC_DEFAULT).includes(k) ? 'active' : ''}" data-rec-pick="${k}">${DAY_NAMES[k]}</button>`).join('')}
    </div>
  </section>

  <div class="dayhead px"><h2>ОФОРМЛЕНИЕ</h2></div>
  <section class="block px" style="padding:12px 14px">
    <div class="themepick">
      ${Object.entries(THEMES).map(([k, t]) =>
        `<button class="themesw ${k === curTheme ? 'active' : ''}" data-theme-pick="${k}" style="background:${t.sw}" title="${t.name}" aria-label="Тема: ${t.name}"></button>`).join('')}
    </div>
    <div class="fontpick" style="flex-wrap:wrap">
      <button class="exbtn ${curFont === 'px' ? 'active' : ''}" data-font-pick="px">ПИКСЕЛЬ</button>
      <button class="exbtn ${curFont === 'cyber' ? 'active' : ''}" data-font-pick="cyber" style="font-family:'Exo 2',sans-serif">КИБЕР</button>
    </div>
    <div class="bg-controls">
      <div class="bg-title">СВОЙ ФОН</div>
      <div class="bg-actions">
        <button class="toolbtn" id="btnBgUpload">ЗАГРУЗИТЬ</button>
        <button class="toolbtn" id="btnBgReset" ${appearance.background ? '' : 'disabled'}>СБРОСИТЬ</button>
      </div>
      <label class="bg-dim" for="bgDim">затемнение
        <input id="bgDim" type="range" min="0" max="80" step="5" value="${appearance.dim}" ${appearance.background ? '' : 'disabled'}>
        <output id="bgDimValue" for="bgDim">${appearance.dim}%</output>
      </label>
      <label class="bg-dim" for="panelTransparency">прозрачность окон
        <input id="panelTransparency" type="range" min="0" max="80" step="5" value="${appearance.panelTransparency}">
        <output id="panelTransparencyValue" for="panelTransparency">${appearance.panelTransparency}%</output>
      </label>
      <div class="bg-status" id="bgStatus">${appearance.background
        ? (remote.token ? 'изображение сохранено в аккаунте' : 'изображение сохранено на этом устройстве')
        : 'JPG, PNG или WebP · до 15 МБ · изображение будет автоматически сжато'}</div>
    </div>
  </section>

  ${editMode ? `<div class="weekinfo px"><span class="theme" style="color:var(--warn)">РЕЖИМ ПРАВКИ — правила, замеры и обозначения ниже редактируются</span></div>` : ''}

  <div class="dayhead px"><h2>ПРАВИЛА МЕСЯЦА</h2></div>
  ${editMode ? `<section class="block px editblock">
    ${M.rules.map((r, i) => `<div class="editrow"><div class="editrow-main"><div data-mbind="rules.${i}">${inp(r, 'правило')}</div></div><button class="del" data-mdel="rules.${i}" aria-label="Удалить правило">X</button></div>`).join('')}
    <div class="toolbar"><button class="toolbtn" data-madd="rules">+ ПРАВИЛО</button></div>
  </section>` : `<section class="block px"><ul style="padding:12px 18px 12px 30px">
    ${M.rules.map(r => `<li style="padding:4px 0;font-size:20px;list-style:square">${esc(r)}</li>`).join('')}
  </ul></section>`}

  <div class="dayhead px"><h2>ЗАМЕРЫ «ДО»</h2>
    ${editMode ? '' : '<div class="meta"><span>отметь выполненное</span></div>'}</div>
  ${editMode ? `<section class="block px editblock">
    ${M.meas.map((m, i) => `<div class="editrow"><div class="editrow-main"><div data-mbind="meas.${i}">${inp(m, 'замер')}</div></div><button class="del" data-mdel="meas.${i}" aria-label="Удалить замер">X</button></div>`).join('')}
    <div class="toolbar"><button class="toolbtn" data-madd="meas">+ ЗАМЕР</button></div>
  </section>` : `<section class="block px"><ul class="meas" style="padding:12px 18px 12px 20px;list-style:none">
    ${M.meas.map((m, i) => `<li class="${store.meas[i] ? 'done' : ''}" style="padding:5px 0;font-size:20px">
      <input type="checkbox" id="meas${i}" data-meas="${i}" ${store.meas[i] ? 'checked' : ''}>
      <label for="meas${i}"><span>${esc(m)}</span></label></li>`).join('')}
  </ul></section>`}

  <div class="dayhead px"><h2>ОБОЗНАЧЕНИЯ</h2></div>
  ${editMode ? `<section class="block px editblock">
    ${M.glossary.map((p, i) => `<div class="editrow"><div class="editrow-main"><div data-mbind="gloss.${i}.0">${inp(p[0], 'термин')}</div><div data-mbind="gloss.${i}.1">${inp(p[1], 'расшифровка')}</div></div><button class="del" data-mdel="gloss.${i}" aria-label="Удалить термин">X</button></div>`).join('')}
    <div class="toolbar"><button class="toolbtn" data-madd="gloss">+ ТЕРМИН</button></div>
  </section>` : `<section class="block px"><ul style="padding:12px 18px 12px 30px">
    ${M.glossary.map(([t, d]) => `<li style="padding:4px 0;font-size:20px;list-style:square"><b style="color:var(--warn);font-weight:400">${esc(t)}</b> — ${esc(d)}</li>`).join('')}
  </ul></section>`}`;

  $view.innerHTML = html;

  const btnLogin = document.getElementById('btnLogin');
  if (btnLogin) btnLogin.addEventListener('click', async () => {
    const l = document.getElementById('loginName').value.trim();
    const p = document.getElementById('loginPass').value;
    const err = document.getElementById('loginErr');
    if (!l || !p) { err.textContent = 'введи логин и пароль'; return; }
    err.textContent = '…';
    try { await doLogin(l, p); toast('СИНХРОНИЗАЦИЯ ВКЛЮЧЕНА ■'); }
    catch (e) { err.textContent = e.message || 'нет связи с сервером'; }
  });
  const btnLogout = document.getElementById('btnLogout');
  if (btnLogout) btnLogout.addEventListener('click', () => { doLogout(); toast('ВЫШЕЛ ИЗ АККАУНТА'); });

  const btnPass = document.getElementById('btnPass');
  if (btnPass) btnPass.addEventListener('click', async () => {
    const o = document.getElementById('passOld').value;
    const n1 = document.getElementById('passNew').value;
    const n2 = document.getElementById('passNew2').value;
    const err = document.getElementById('passErr');
    err.style.color = 'var(--danger)';
    if (!o || !n1) { err.textContent = 'заполни все поля'; return; }
    if (n1.length < 6) { err.textContent = 'новый пароль — минимум 6 символов'; return; }
    if (n1 !== n2) { err.textContent = 'новые пароли не совпадают'; return; }
    err.textContent = '…';
    try {
      const r = await api('/api/password', { method: 'POST', body: JSON.stringify({ old_password: o, new_password: n1 }) });
      if (r.status === 403) { err.textContent = 'текущий пароль неверный'; return; }
      if (!r.ok) { err.textContent = 'не получилось — попробуй ещё раз'; return; }
      const d = await r.json();
      remote.token = d.token;
      localStorage.setItem('sportlog.token', d.token);
      err.style.color = 'var(--accent)';
      err.textContent = '■ ПАРОЛЬ ОБНОВЛЁН — остальные устройства выкинуло';
      ['passOld', 'passNew', 'passNew2'].forEach(id => { document.getElementById(id).value = ''; });
    } catch (e) { err.textContent = 'нет связи с сервером'; }
  });

  $view.querySelectorAll('[data-rec-pick]').forEach(b =>
    b.addEventListener('click', () => {
      const cur = new Set(store.rec || REC_DEFAULT);
      if (cur.has(b.dataset.recPick)) cur.delete(b.dataset.recPick); else cur.add(b.dataset.recPick);
      store.rec = DAY_ORDER.filter(k => cur.has(k));
      saveStore(); render();
    }));

  $view.querySelectorAll('[data-theme-pick]').forEach(b =>
    b.addEventListener('click', () => {
      curTheme = b.dataset.themePick;
      localStorage.setItem('sportlog.theme', curTheme);
      applyTheme(); render();
    }));
  $view.querySelectorAll('[data-font-pick]').forEach(b =>
    b.addEventListener('click', () => {
      curFont = b.dataset.fontPick;
      localStorage.setItem('sportlog.font', curFont);
      applyTheme(); render();
    }));

  document.getElementById('btnBgUpload').addEventListener('click', () =>
    document.getElementById('bgFile').click());
  document.getElementById('btnBgReset').addEventListener('click', () => {
    appearance = { ...appearance, background: null, dim: 45 };
    applyAppearance(); saveAppearance(); render();
    toast('СТАНДАРТНЫЙ ФОН ВОССТАНОВЛЕН');
  });
  document.getElementById('bgDim').addEventListener('input', e => {
    appearance = { ...appearance, dim: +e.target.value };
    document.getElementById('bgDimValue').value = `${appearance.dim}%`;
    applyAppearance(); saveAppearance();
  });
  document.getElementById('panelTransparency').addEventListener('input', e => {
    appearance = { ...appearance, panelTransparency: +e.target.value };
    document.getElementById('panelTransparencyValue').value = `${appearance.panelTransparency}%`;
    applyAppearance(); saveAppearance();
  });

  $view.querySelectorAll('[data-meas]').forEach(c =>
    c.addEventListener('change', () => {
      store.meas[c.dataset.meas] = c.checked;
      saveStore();
      c.closest('li').classList.toggle('done', c.checked);
    }));

  // правка правил/замеров/обозначений (режим ✎): меняют мету аккаунта
  $view.querySelectorAll('[data-mbind] input').forEach(el => {
    el.addEventListener('input', () => {
      const m = metaMutable();
      const [sec, i, f] = el.closest('[data-mbind]').dataset.mbind.split('.');
      if (sec === 'rules') m.rules[+i] = el.value;
      else if (sec === 'meas') m.meas[+i] = el.value;
      else m.glossary[+i][+f] = el.value;
      saveMeta();
    });
  });
  $view.querySelectorAll('[data-madd]').forEach(b =>
    b.addEventListener('click', () => {
      const m = metaMutable();
      const sec = b.dataset.madd;
      if (sec === 'rules') m.rules.push('Новое правило');
      else if (sec === 'meas') m.meas.push('Новый замер');
      else m.glossary.push(['Термин', 'расшифровка']);
      saveMeta(); render();
    }));
  $view.querySelectorAll('[data-mdel]').forEach(b =>
    b.addEventListener('click', () => {
      const m = metaMutable();
      const [sec, i] = b.dataset.mdel.split('.');
      if (sec === 'rules') m.rules.splice(+i, 1);
      else if (sec === 'meas') m.meas.splice(+i, 1);
      else m.glossary.splice(+i, 1);
      saveMeta(); render();
    }));

  // админка: создание, сброс пароля, удаление аккаунтов
  const adminBox = document.getElementById('adminUsers');
  if (adminBox) {
    const msg = document.getElementById('adminMsg');
    const loadUsers = async () => {
      try {
        const r = await api('/api/admin/users');
        if (!r.ok) { adminBox.textContent = 'не удалось загрузить список'; return; }
        const d = await r.json();
        adminBox.innerHTML = d.users.map(u => `<div class="dentry">
          <span class="n">${esc(u.login)}${u.is_admin ? ' <span style="color:var(--warn)">★</span>' : ''}</span>
          <span class="c">с ${new Date(u.created_at * 1000).toLocaleDateString('ru-RU')}</span>
          <button class="del" data-areset="${esc(u.login)}" title="Сбросить пароль">PWD</button>
          ${u.login === remote.login ? '' : `<button class="del" data-adel="${esc(u.login)}" title="Удалить аккаунт">X</button>`}
        </div>`).join('');
        adminBox.querySelectorAll('[data-areset]').forEach(b =>
          b.addEventListener('click', async () => {
            msg.textContent = '…';
            try {
              const r = await api(`/api/admin/users/${b.dataset.areset}/reset`, { method: 'POST' });
              const d = await r.json().catch(() => ({}));
              msg.textContent = r.ok
                ? `новый пароль для ${b.dataset.areset}: ${d.password} — отправь человеку, дальше он сменит сам`
                : 'ошибка сброса';
            } catch (e) { msg.textContent = 'нет связи с сервером'; }
          }));
        adminBox.querySelectorAll('[data-adel]').forEach(b =>
          b.addEventListener('click', async () => {
            if (!b.dataset.armed) { // двухшаговое удаление: первый клик — предупреждение
              b.dataset.armed = '1'; b.textContent = '?'; b.style.color = 'var(--danger)';
              b.style.borderColor = 'var(--danger)';
              setTimeout(() => { delete b.dataset.armed; b.textContent = 'X'; b.style.color = ''; b.style.borderColor = ''; }, 3000);
              return;
            }
            msg.textContent = '…';
            try {
              const r = await api(`/api/admin/users/${b.dataset.adel}/delete`, { method: 'POST' });
              if (r.ok) { msg.textContent = `аккаунт ${b.dataset.adel} и его данные удалены`; loadUsers(); }
              else msg.textContent = 'ошибка удаления';
            } catch (e) { msg.textContent = 'нет связи с сервером'; }
          }));
      } catch (e) { adminBox.textContent = 'нет связи с сервером'; }
    };
    loadUsers();
    document.getElementById('btnCreateUser').addEventListener('click', async () => {
      const l = document.getElementById('newLogin').value.trim().toLowerCase();
      if (!/^[a-z0-9_]{3,20}$/.test(l)) { msg.textContent = 'логин: 3–20 символов, только a-z 0-9 _'; return; }
      msg.textContent = '…';
      try {
        const r = await api('/api/admin/users', { method: 'POST', body: JSON.stringify({ login: l }) });
        const d = await r.json().catch(() => ({}));
        if (r.ok) {
          msg.textContent = `создан: ${d.login} · пароль: ${d.password} — отправь человеку, дальше он сменит сам`;
          document.getElementById('newLogin').value = '';
          loadUsers();
        } else {
          msg.textContent = d.error === 'exists' ? 'такой логин уже есть'
            : d.error === 'bad_login' ? 'логин: 3–20 символов, только a-z 0-9 _' : 'ошибка создания';
        }
      } catch (e) { msg.textContent = 'нет связи с сервером'; }
    });
  }
}

/* ---------- главный рендер ---------- */
function render() {
  if (!remote.token) { renderGate(); return; } // без входа — только экран логина
  document.querySelector('.top').style.display = '';
  renderDate();
  renderNav();
  if (curView === 'diary') renderDiary();
  else if (curView === 'stats') renderStats();
  else if (curView === 'cal') renderCal();
  else if (curView === 'info') renderInfo();
  else if (curView === 'import') renderImport();
  else renderDay();
  window.scrollTo({ top: 0 });
}

/* ---------- экран входа ---------- */
function renderGate() {
  document.querySelector('.top').style.display = 'none'; // шапку на воротах прячем
  document.getElementById('sectionNav').innerHTML = '';
  $weekNav.innerHTML = '';
  $dayNav.innerHTML = '';
  $view.innerHTML = `<section class="block px gate">
    <div class="gate-logo">СПОРТ<br>ДНЕВНИК</div>
    <div class="gate-sub">введи логин и пароль</div>
    <div class="logrow gate-row">
      <input id="loginName" placeholder="логин" autocomplete="username" style="width:130px">
      <input id="loginPass" type="password" placeholder="пароль" autocomplete="current-password" style="width:130px">
      <button class="logbtn" id="btnLogin">ВОЙТИ</button>
    </div>
    <div id="loginErr" style="color:var(--danger);font-size:18px;margin-top:6px"></div>
  </section>`;
  window.scrollTo({ top: 0 });

  const err = document.getElementById('loginErr');
  const submit = async () => {
    const l = document.getElementById('loginName').value.trim();
    const p = document.getElementById('loginPass').value;
    if (!l || !p) { err.textContent = 'введи логин и пароль'; return; }
    err.textContent = '…';
    try { await doLogin(l, p); }
    catch (e) { err.textContent = e.message || 'нет связи с сервером'; }
  };
  document.getElementById('btnLogin').addEventListener('click', submit);
  $view.querySelectorAll('#loginName, #loginPass').forEach(el =>
    el.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); }));
  document.getElementById('loginName').focus();
}

(async () => {
  await syncInit();
  if (remote.token) gotoCursor(); // открываемся на текущий день очереди
  render();
})();
