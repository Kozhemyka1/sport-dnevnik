# СПОРТ.ДНЕВНИК — серверная часть
# FastAPI + SQLite: аккаунты, хранилище программы/дневника, прокси к Groq
import json
import os
import re
import secrets
import sqlite3
import asyncio
import time
from contextlib import closing

import bcrypt
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get('SPORT_DB', os.path.join(BASE_DIR, 'data.db'))
WEB_DIR = os.environ.get('SPORT_WEB', os.path.join(BASE_DIR, 'web'))
GROQ_API_KEY = os.environ.get('GROQ_API_KEY', '')
GROQ_MODEL = os.environ.get('GROQ_MODEL', 'openai/gpt-oss-120b')
# у каждой модели на Groq свой дневной лимит: при 429 переключаемся на запасную
GROQ_FALLBACK_MODELS = ['openai/gpt-oss-20b']
TOKEN_TTL = 30 * 24 * 3600  # 30 дней

app = FastAPI(title='sport-dnevnik')

# ---------- БД ----------

def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    with closing(db()) as c:
        c.executescript('''
        CREATE TABLE IF NOT EXISTS users(
            login TEXT PRIMARY KEY,
            passhash BLOB NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tokens(
            token TEXT PRIMARY KEY,
            login TEXT NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS kv(
            login TEXT NOT NULL,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY(login, key)
        );
        CREATE TABLE IF NOT EXISTS descr_cache(
            name TEXT PRIMARY KEY,
            description TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );
        ''')
        # миграция: флаг админа у аккаунта
        cols = [r['name'] for r in c.execute('PRAGMA table_info(users)').fetchall()]
        if 'is_admin' not in cols:
            c.execute('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0')
        c.commit()

init_db()

# ---------- пользователи ----------

def create_user(login: str, password: str) -> bool:
    with closing(db()) as c:
        if c.execute('SELECT 1 FROM users WHERE login=?', (login,)).fetchone():
            return False
        c.execute('INSERT INTO users(login, passhash, created_at) VALUES(?,?,?)',
                  (login, bcrypt.hashpw(password.encode(), bcrypt.gensalt()), int(time.time())))
        c.commit()
        return True

def check_user(login: str, password: str) -> bool:
    with closing(db()) as c:
        row = c.execute('SELECT passhash FROM users WHERE login=?', (login,)).fetchone()
    return bool(row) and bcrypt.checkpw(password.encode(), row['passhash'])

# примитивный антибрутфорс: 5 промахов по логину -> пауза 60 сек
_fails = {}

def throttled(login: str) -> bool:
    n, t = _fails.get(login, (0, 0))
    return n >= 5 and time.time() - t < 60

def auth_login(req: Request) -> str | None:
    h = req.headers.get('authorization', '')
    if not h.startswith('Bearer '):
        return None
    token = h[7:]
    with closing(db()) as c:
        row = c.execute('SELECT login, expires_at FROM tokens WHERE token=?', (token,)).fetchone()
    if not row or row['expires_at'] < time.time():
        return None
    return row['login']

def require(req: Request):
    login = auth_login(req)
    if not login:
        return None, JSONResponse({'error': 'unauthorized'}, status_code=401)
    return login, None

# ---------- API ----------

class LoginIn(BaseModel):
    login: str
    password: str

@app.post('/api/login')
def login_ep(body: LoginIn):
    if throttled(body.login):
        return JSONResponse({'error': 'too_many_attempts'}, status_code=429)
    if not check_user(body.login, body.password):
        n, _ = _fails.get(body.login, (0, 0))
        _fails[body.login] = (n + 1, time.time())
        return JSONResponse({'error': 'bad_credentials'}, status_code=401)
    _fails.pop(body.login, None)
    token = secrets.token_urlsafe(32)
    with closing(db()) as c:
        c.execute('INSERT INTO tokens VALUES(?,?,?)',
                  (token, body.login, int(time.time()) + TOKEN_TTL))
        c.commit()
    return {'token': token}

@app.post('/api/logout')
async def logout_ep(req: Request):
    h = req.headers.get('authorization', '')
    if h.startswith('Bearer '):
        with closing(db()) as c:
            c.execute('DELETE FROM tokens WHERE token=?', (h[7:],))
            c.commit()
    return {'ok': True}

class PassIn(BaseModel):
    old_password: str
    new_password: str

@app.post('/api/password')
def password_ep(body: PassIn, req: Request):
    login, err = require(req)
    if err: return err
    new = body.new_password
    if len(new) < 6:
        return JSONResponse({'error': 'too_short'}, status_code=400)
    if not check_user(login, body.old_password):
        return JSONResponse({'error': 'bad_old'}, status_code=403)
    token = secrets.token_urlsafe(32)
    with closing(db()) as c:
        c.execute('UPDATE users SET passhash=? WHERE login=?',
                  (bcrypt.hashpw(new.encode(), bcrypt.gensalt()), login))
        # гасим все сессии этого логина, текущему устройству выдаём свежий токен
        c.execute('DELETE FROM tokens WHERE login=?', (login,))
        c.execute('INSERT INTO tokens VALUES(?,?,?)',
                  (token, login, int(time.time()) + TOKEN_TTL))
        c.commit()
    return {'token': token}

# ---------- админка (только флаг is_admin, выставляется через admin.py promote) ----------

import string

ADMIN_LOGIN_RE = re.compile(r'^[a-z0-9_]{3,20}$')

def gen_password(n=10):
    abc = string.ascii_letters + string.digits
    return ''.join(secrets.choice(abc) for _ in range(n))

@app.get('/api/me')
def me_ep(req: Request):
    login, err = require(req)
    if err: return err
    with closing(db()) as c:
        row = c.execute('SELECT is_admin FROM users WHERE login=?', (login,)).fetchone()
    return {'login': login, 'is_admin': bool(row and row['is_admin'])}

def require_admin(req: Request):
    login, err = require(req)
    if err: return None, err
    with closing(db()) as c:
        row = c.execute('SELECT is_admin FROM users WHERE login=?', (login,)).fetchone()
    if not row or not row['is_admin']:
        return None, JSONResponse({'error': 'forbidden'}, status_code=403)
    return login, None

@app.get('/api/admin/users')
def admin_users_ep(req: Request):
    login, err = require_admin(req)
    if err: return err
    with closing(db()) as c:
        rows = c.execute('SELECT login, created_at, is_admin FROM users ORDER BY created_at').fetchall()
    return {'users': [{'login': r['login'], 'created_at': r['created_at'],
                       'is_admin': bool(r['is_admin'])} for r in rows]}

class AdminCreateIn(BaseModel):
    login: str

@app.post('/api/admin/users')
def admin_create_ep(body: AdminCreateIn, req: Request):
    login, err = require_admin(req)
    if err: return err
    new_login = body.login.strip().lower()
    if not ADMIN_LOGIN_RE.match(new_login):
        return JSONResponse({'error': 'bad_login'}, status_code=400)
    pw = gen_password()
    if not create_user(new_login, pw):
        return JSONResponse({'error': 'exists'}, status_code=409)
    return {'login': new_login, 'password': pw}  # пароль показывается один раз, хранится только хэш

@app.post('/api/admin/users/{name}/reset')
def admin_reset_ep(name: str, req: Request):
    login, err = require_admin(req)
    if err: return err
    pw = gen_password()
    with closing(db()) as c:
        cur = c.execute('UPDATE users SET passhash=? WHERE login=?',
                        (bcrypt.hashpw(pw.encode(), bcrypt.gensalt()), name))
        c.execute('DELETE FROM tokens WHERE login=?', (name,))  # гасим все его сессии
        c.commit()
    if not cur.rowcount:
        return JSONResponse({'error': 'not_found'}, status_code=404)
    return {'login': name, 'password': pw}

@app.post('/api/admin/users/{name}/delete')
def admin_delete_ep(name: str, req: Request):
    login, err = require_admin(req)
    if err: return err
    if name == login:
        return JSONResponse({'error': 'self_delete'}, status_code=400)
    with closing(db()) as c:
        cur = c.execute('DELETE FROM users WHERE login=?', (name,))
        c.execute('DELETE FROM tokens WHERE login=?', (name,))
        c.execute('DELETE FROM kv WHERE login=?', (name,))
        c.commit()
    if not cur.rowcount:
        return JSONResponse({'error': 'not_found'}, status_code=404)
    return {'ok': True}

@app.get('/api/state')
def get_state(req: Request):
    login, err = require(req)
    if err: return err
    with closing(db()) as c:
        rows = c.execute('SELECT key, value FROM kv WHERE login=?', (login,)).fetchall()
    out = {'program': None, 'diary': None}
    for r in rows:
        out[r['key']] = json.loads(r['value'])
    return out

def valid_appearance(value):
    if not isinstance(value, dict):
        return False
    bg = value.get('background')
    if bg is not None:
        if not isinstance(bg, str) or len(bg) > 1400000:
            return False
        if not re.match(r'^data:image/(?:jpeg|png|webp);base64,', bg, re.I):
            return False
    dim = value.get('dim', 45)
    return isinstance(dim, (int, float)) and not isinstance(dim, bool) and 0 <= dim <= 80

@app.put('/api/state')
async def put_state(req: Request):
    login, err = require(req)
    if err: return err
    try:
        body = await req.json()
    except Exception:
        return JSONResponse({'error': 'bad_json'}, status_code=400)
    if not isinstance(body, dict):
        return JSONResponse({'error': 'bad_json'}, status_code=400)
    if 'appearance' in body and not valid_appearance(body['appearance']):
        return JSONResponse({'error': 'bad_appearance'}, status_code=400)
    now = int(time.time())
    with closing(db()) as c:
        for key in ('program', 'diary', 'meta', 'appearance'):
            if key in body:
                c.execute(
                    'INSERT INTO kv(login,key,value,updated_at) VALUES(?,?,?,?) '
                    'ON CONFLICT(login,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
                    (login, key, json.dumps(body[key], ensure_ascii=False), now))
        c.commit()
    return {'ok': True}

class DescribeIn(BaseModel):
    name: str

DESCRIBE_PROMPT = (
    'Ты — лаконичный русскоязычный фитнес-ассистент. Опиши упражнение «{name}» '
    'в 2–3 коротких предложениях: как выполнять технично и какая ошибка самая частая. '
    'Без вступлений, без списков, без markdown. Только текст описания.'
)

@app.post('/api/describe')
async def describe_ep(body: DescribeIn, req: Request):
    login, err = require(req)
    if err: return err
    name = body.name.strip()[:120]
    if not name:
        return JSONResponse({'error': 'empty'}, status_code=400)
    with closing(db()) as c:
        row = c.execute('SELECT description FROM descr_cache WHERE name=?', (name,)).fetchone()
    if row:
        return {'description': row['description'], 'cached': True}
    if not GROQ_API_KEY:
        return JSONResponse({'error': 'no_groq_key'}, status_code=503)
    try:
        descr = (await groq_chat(DESCRIBE_PROMPT.format(name=name), 300, temperature=0.3, json_mode=False)).strip()
    except Exception:
        return JSONResponse({'error': 'groq_failed'}, status_code=502)
    with closing(db()) as c:
        c.execute('INSERT OR REPLACE INTO descr_cache VALUES(?,?,?)', (name, descr, int(time.time())))
        c.commit()
    return {'description': descr, 'cached': False}

# ---------- импорт программы из файла ----------

IMPORT_PROMPT = '''Ты — парсер программ тренировок. Тебе дают текст программы (русский, может быть таблица или список).
Верни ТОЛЬКО JSON вида {"weeks":[...]} без пояснений. Схема недели:
{"n":1,"theme":"название недели","rpe":"нагрузка, например RPE 6–7 · 16 кг","hint":"короткая заметка к неделе",
"days":{"d1":{день},"d2":{день},"d3":{день},"d4":{день},"rest":{день отдыха}}}
Схема дня:
{"title":"День 1 · название","focus":"фокус","dur":"время, например 60 мин",
"warm":{"title":"Разминка","items":["шаг разминки","..."]},
"cool":{"title":"Заминка","items":["шаг заминки","..."]},
"blocks":[{"t":"название блока","items":[{"n":"упражнение","s":"схема: подходы×повторы · вес · отдых","w":true}]}]}
Правила:
- тренировочных дней в неделе 1–4: раскладывай их по d1..d4 ПО ПОРЯДКУ. Дни могут называться «День 1..4» или «Тренировка A/B/C/D» — это то же самое, просто по порядку. Если дней меньше 4 — оставшиеся сделай днями отдыха.
- день отдыха: {"title":"Отдых + мобилити","focus":"Восстановление","dur":"","rest":true,"blocks":[]}.
- ВАЖНО: внутренние части дня сохраняй как ОТДЕЛЬНЫЕ блоки со своими названиями из текста («Силовой блок», «EMOM 20 минут», «Плечи и корпус», «Кондиционер» и т.п.). Никогда не сливай весь день в один блок и не склеивай части в одно упражнение.
- разминку дня клади в "warm" списком шагов, заминку — в "cool". Если в тексте не описаны — не добавляй эти поля вообще.
- "w": true, если упражнение с весом (гири, гантели, штанга, медбол); иначе false.
- "s" собирай из текста максимально коротко: "3×10 · 16 кг · отдых 60 с". Для EMOM пиши как в тексте: "минута 1: аэробайк 8 кал".
- AMRAP: название формата оставь в названии блока, а КАЖДОЕ движение круга сделай отдельным упражнением. Например, «AMRAP 8 мин: 10 KB swing, 8 step-up, 6 burpee» — это блок «AMRAP 8 мин» с тремя упражнениями «KB swing» (10 повторов за круг), «step-up» (8 повторов за круг), «burpee» (6 повторов за круг). Не создавай одно упражнение со всем списком.
- если недель в тексте несколько — верни ВСЕ по порядку, нумерация n с 1, не пропускай ни одной.
- верни ВСЕ упражнения каждого дня, не сокращай.
- ничего не выдумывай: чего нет в тексте — оставляй пустым.
Текст программы:
'''

DAY_PROMPT = '''Ты — парсер программ тренировок. Тебе дают текст ОДНОГО тренировочного дня (русский).
Верни ТОЛЬКО JSON вида {"day":{день}} без пояснений. Схема дня:
{"title":"День 1 · название","focus":"фокус","dur":"время, например 60 мин",
"warm":{"title":"Разминка","items":["шаг разминки","..."]},
"cool":{"title":"Заминка","items":["шаг заминки","..."]},
"blocks":[{"t":"название блока","items":[{"n":"упражнение","s":"схема: подходы×повторы · вес · отдых","w":true}]}]}
Правила:
- ВАЖНО: внутренние части дня сохраняй как ОТДЕЛЬНЫЕ блоки со своими названиями из текста («Силовой блок», «EMOM 20 минут», «Плечи и корпус» и т.п.). Никогда не сливай всё в один блок.
- разминку дня клади в "warm" списком шагов, заминку — в "cool". Если в тексте не описаны — не добавляй эти поля вообще.
- "w": true, если упражнение с весом (гири, гантели, штанга, медбол); иначе false.
- "s" собирай из текста максимально коротко: "3×10 · 16 кг · отдых 60 с". Для EMOM пиши как в тексте: "минута 1: аэробайк 8 кал".
- AMRAP: название формата оставь в названии блока, а КАЖДОЕ движение круга сделай отдельным упражнением. Например, «AMRAP 8 мин: 10 KB swing, 8 step-up, 6 burpee» — это блок «AMRAP 8 мин» с тремя упражнениями «KB swing» (10 повторов за круг), «step-up» (8 повторов за круг), «burpee» (6 повторов за круг). Не создавай одно упражнение со всем списком.
- верни ВСЕ упражнения дня, не сокращай. Ничего не выдумывай.
Текст дня:
'''

def docx_to_text(raw: bytes) -> str:
    """Текст из docx строго в порядке документа: абзацы и таблицы чередуются как в файле."""
    import docx, io
    from docx.table import Table
    from docx.text.paragraph import Paragraph
    doc = docx.Document(io.BytesIO(raw))
    lines = []
    for child in doc.element.body.iterchildren():
        if child.tag.endswith('}p'):
            t = Paragraph(child, doc).text.strip()
            if t:
                lines.append(t)
        elif child.tag.endswith('}tbl'):
            for row_ in Table(child, doc).rows:
                cells = [c.text.strip().replace('\n', ' ') for c in row_.cells]
                lines.append(' | '.join(cells))
    return '\n'.join(lines)


def split_complex_parts(text: str):
    """Делит движения комплекса по запятым/плюсам, не трогая скобки с весом."""
    parts, buf, depth = [], [], 0
    for char in text:
        if char == '(':
            depth += 1
        elif char == ')':
            depth = max(0, depth - 1)
        if depth == 0 and (char == ',' or (char == '+' and buf)):
            part = ''.join(buf).strip(' ;')
            if part:
                parts.append(part)
            buf = []
        else:
            buf.append(char)
    part = ''.join(buf).strip(' ;')
    if part:
        parts.append(part)
    return parts


def parse_amrap(text: str):
    """AMRAP-строка -> (длительность, отдельные движения с дозировками)."""
    match = re.search(r'(?i)\bAMRAP\s*(\d{1,3})\s*(?:мин(?:ут[а-я]*)?|′)?\s*:\s*(.+)', text)
    if not match:
        return None
    minutes = int(match.group(1))
    raw_parts = split_complex_parts(match.group(2))
    if len(raw_parts) < 2:
        return None
    items = []
    for part in raw_parts:
        amount = re.match(r'^(\d+(?:[–—-]\d+)?)\s+(.+)$', part)
        reps, name = (amount.group(1), amount.group(2).strip()) if amount else ('', part.strip())
        weight = re.search(r'\(([^()]*(?:кг|kg)[^()]*)\)', name, re.I)
        weight_text = weight.group(1).strip() if weight else ''
        if weight:
            name = clean_space(name[:weight.start()] + ' ' + name[weight.end():])
        dose = f'{reps} повторов за круг' if reps else f'AMRAP {minutes} мин'
        if weight_text:
            dose += f' · {weight_text}'
        items.append({
            'n': name[:120],
            's': dose[:200],
            'w': bool(weight_text or re.search(r'(?i)\b(?:KB|DB|гантел|гир[яию]|штанг|медбол)', name)),
        })
    return minutes, items


def clean_space(text: str) -> str:
    return re.sub(r'\s+', ' ', text).strip(' ,;' )


def normalize_source_text(text: str) -> str:
    """Предобработка любого файла до Groq: единые заголовки и отдельные движения AMRAP."""
    normalized = []
    for raw_line in text.replace('\r', '').split('\n'):
        line = raw_line.strip()
        week = re.match(r'(?i)^(?:\d+\s*[.)]\s*)?неделя\s*(\d+)\s*(?:[.—–·:\-]|\s)?\s*([^\n|]{0,70})$', line)
        if week:
            title = week.group(2).strip()
            line = f'Неделя {int(week.group(1))}' + (f' — {title}' if title else '')
            normalized.append(line)
            continue
        day = re.match(r'(?i)^(?:день\s*|д)([1-4])\s*(?:[.—–·:\-]|\s)\s*([^\n|]{0,80})$', line)
        if not day:
            day = re.match(r'(?i)^тренировка\s*([1-4])\s*(?:[.—–·:\-]|\s)\s*([^\n|]{0,80})$', line)
        if day:
            title = day.group(2).strip()
            line = f'День {int(day.group(1))}' + (f' — {title}' if title else '')
            normalized.append(line)
            continue

        cells = [clean_space(c) for c in line.split('|')]
        expanded = None
        for index, cell in enumerate(cells):
            parsed = parse_amrap(cell)
            if not parsed:
                continue
            minutes, items = parsed
            base_stage = cells[0] if index > 0 else cell[:cell.lower().find('amrap')].strip(' :')
            stage = base_stage or f'AMRAP {minutes} мин'
            if 'amrap' not in stage.lower():
                stage += f' — AMRAP {minutes} мин'
            rest = ''
            if len(cells) >= 4:
                rest = cells[3]
            elif len(cells) > index + 1 and 'отдых' in cells[-1].lower():
                rest = cells[-1]
            expanded = []
            for item in items:
                out = [stage, item['n'], item['s']]
                if rest and rest != '—':
                    out.append(rest if 'отдых' in rest.lower() else 'отдых: ' + rest)
                expanded.append(' | '.join(out))
            break
        normalized.extend(expanded if expanded else [raw_line])
    return '\n'.join(normalized)


def split_weeks(text: str):
    """Режет текст на куски по заголовкам 'Неделя N'. Возвращает (куски, преамбула)."""
    parts = re.split(r'(?im)^\s*(?:\d+\s*[.\)]\s*)?(неделя\s*\d+\s*[—–·:\-][^\n]{0,70})$', text)
    pre = parts[0] if parts else ''
    if len(parts) < 3:
        return [text], ''
    out = []
    for i in range(1, len(parts), 2):
        chunk = parts[i] + '\n' + parts[i + 1]
        if chunk.strip():
            out.append(chunk)
    return (out or [text]), pre

def split_days(chunk: str):
    """Режет текст недели на подкуски по заголовкам дней ('Тренировка A', 'День 2', '2A. ...').
    Возвращает (шапка недели, [куски дней])."""
    parts = re.split(
        r'(?im)^\s*(?:\d\s*[A-DА-Г]?\s*[.\)]\s*)?((?:тренировка\s+[a-dа-г]|день\s*\d)\b[^\n|]{0,80})$',
        chunk)
    if len(parts) < 3:
        return chunk, []
    head = parts[0]
    segs = []
    for i in range(1, len(parts), 2):
        seg = (parts[i] + '\n' + parts[i + 1]).strip()
        if seg:
            segs.append(seg)
    return head, segs

PREAMBLE_PROMPT = '''Ты — парсер общих блоков программы тренировок. Тебе дают вводную часть текста программы.
Верни ТОЛЬКО JSON без пояснений:
{"mobility":[{"n":"упражнение","s":"схема, например 2×10 /нога"}],
 "warmup":["шаг разминки","..."],
 "cooldown":["шаг заминки","..."]}
Правила:
- mobility: упражнения ежедневного блока мобилити/зарядки (если есть в тексте), иначе [].
- warmup: шаги общей разминки (если описаны), иначе [].
- cooldown: шаги общей заминки (если описаны), иначе [].
- ничего не выдумывай, сокращай формулировки до коротких строк.
Текст:
'''

def parse_model_json(content: str):
    """JSON из ответа модели, включая случайные ```json-обёртки и пояснения вокруг."""
    text = str(content or '').strip()
    if not text:
        raise ValueError('empty model response')
    fenced = re.fullmatch(r'```(?:json)?\s*(.*?)\s*```', text, re.I | re.S)
    if fenced:
        text = fenced.group(1)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start = text.find('{')
        if start >= 0:
            value, _ = json.JSONDecoder().raw_decode(text[start:])
            return value
        raise


def log_import_error(stage: str, exc: Exception):
    # Текст программы и ключ не пишем; оставляем только техническую причину сбоя.
    print(f'[import] {stage}: {type(exc).__name__}: {str(exc)[:500]}', flush=True)


async def groq_chat(prompt: str, max_tokens: int, temperature: float = 0.1, json_mode: bool = True) -> str:
    """Запрос к Groq с запасной моделью при лимите, сетевом или модельном сбое."""
    models = [GROQ_MODEL] + [m for m in GROQ_FALLBACK_MODELS if m != GROQ_MODEL]
    last_err = None
    for round_ in range(2):
        saw_rate_limit = False
        for model in models:
            payload = {
                'model': model,
                'messages': [{'role': 'user', 'content': prompt}],
                'temperature': temperature,
                'max_tokens': max_tokens,
            }
            if json_mode:
                payload['response_format'] = {'type': 'json_object'}
            if 'gpt-oss' in model:
                payload['reasoning_effort'] = 'low'  # не жечь токены на размышления
            try:
                async with httpx.AsyncClient(timeout=90) as client:
                    r = await client.post(
                        'https://api.groq.com/openai/v1/chat/completions',
                        headers={'Authorization': f'Bearer {GROQ_API_KEY}'},
                        json=payload)
                    r.raise_for_status()
                    return r.json()['choices'][0]['message']['content']
            except httpx.HTTPStatusError as e:
                last_err = e
                status = e.response.status_code
                print(f'[groq] {model}: HTTP {status}: {e.response.text[:300]}', flush=True)
                if status == 429:
                    saw_rate_limit = True
                    continue
                # Недоступная/несовместимая модель или временный сбой — пробуем запасную.
                if status in (400, 404, 409, 413, 422) or status >= 500:
                    continue
                raise  # 401/403: ключ или доступ менять запасной моделью бессмысленно
            except (httpx.RequestError, KeyError, ValueError) as e:
                last_err = e
                print(f'[groq] {model}: {type(e).__name__}: {str(e)[:300]}', flush=True)
                continue
        if round_ == 0 and saw_rate_limit:
            await asyncio.sleep(10)
    if last_err:
        raise last_err
    raise RuntimeError('Groq: все модели недоступны')

async def groq_parse_preamble(text: str) -> str:
    """Вводная часть -> JSON-строка с мобилити/разминкой/заминкой."""
    return await groq_chat(PREAMBLE_PROMPT + text, 4000)

async def groq_parse_weeks(text: str) -> str:
    """Текст недели -> JSON-строка с программой."""
    return await groq_chat(IMPORT_PROMPT + text, 8000)

def expand_model_amrap(ex, block_title: str):
    """Страховка после Groq: даже склеенный ответ превращаем в отдельные движения."""
    parsed = parse_amrap(ex['n'])
    if not parsed:
        return [ex]
    minutes, items = parsed
    rest = next((part.strip() for part in ex['s'].split('·') if 'отдых' in part.lower()), '')
    for item in items:
        # Вес определяем для каждого движения отдельно: у комплекса он может быть только у одного.
        item['w'] = bool(item['w'])
        if rest:
            item['s'] = (item['s'] + ' · ' + rest)[:200]
    return items


def normalize_day(d, key):
    """Один день из ответа модели -> наша схема."""
    if not isinstance(d, dict):
        d = {}
    day = {
        'title': str(d.get('title') or ('Отдых' if key == 'rest' else f'День {key[1]}'))[:80],
        'focus': str(d.get('focus') or '')[:60],
        'dur': str(d.get('dur') or '')[:30],
        'blocks': [],
    }
    if d.get('rest') or key == 'rest':
        day['rest'] = True
    for field, deftitle in (('warm', 'Разминка'), ('cool', 'Заминка')):
        src = d.get(field)
        if isinstance(src, dict):
            items = [str(x)[:200] for x in (src.get('items') or []) if str(x).strip()][:15]
            if items:
                day[field] = {'title': str(src.get('title') or deftitle)[:40], 'items': items}
    for b in (d.get('blocks') if isinstance(d.get('blocks'), list) else []):
        if not isinstance(b, dict):
            continue
        block = {'t': str(b.get('t') or 'Основная часть')[:60], 'items': []}
        for ex in (b.get('items') if isinstance(b.get('items'), list) else []):
            if not isinstance(ex, dict) or not ex.get('n'):
                continue
            item = {
                'n': str(ex['n'])[:120],
                's': str(ex.get('s') or '')[:200],
                'w': bool(ex.get('w')),
            }
            expanded = expand_model_amrap(item, block['t'])
            if len(expanded) > 1 and 'amrap' not in block['t'].lower():
                duration = re.search(r'(?i)AMRAP\s*\d{1,3}\s*(?:мин(?:ут[а-я]*)?|′)?', item['n'])
                if duration:
                    block['t'] = (block['t'] + ' — ' + duration.group(0))[:60]
            block['items'].extend(expanded)
        if block['items']:
            day['blocks'].append(block)
    if key != 'rest' and not day['blocks']:
        day['rest'] = True  # день без упражнений — это отдых
    return day

def normalize_program(data):
    """Приводит ответ модели к нашей схеме; возвращает None, если совсем мимо."""
    if isinstance(data, dict) and 'weeks' not in data:
        # Модель иногда возвращает одну неделю без внешнего ключа weeks.
        if isinstance(data.get('week'), dict):
            data = {'weeks': [data['week']]}
        elif isinstance(data.get('days'), dict):
            data = {'weeks': [data]}
    try:
        weeks = data['weeks']
        assert isinstance(weeks, list) and weeks
    except Exception:
        return None
    out = []
    for i, w in enumerate(weeks):
        if not isinstance(w, dict):
            continue
        theme = str(w.get('theme') or '')[:80].strip()
        week = {
            'n': i + 1,
            'theme': theme,
            'rpe': str(w.get('rpe') or '')[:80],
            'hint': str(w.get('hint') or '')[:300],
            'days': {},
        }
        days_in = w.get('days') if isinstance(w.get('days'), dict) else {}
        for key in ('d1', 'd2', 'd3', 'd4', 'rest'):
            week['days'][key] = normalize_day(days_in.get(key), key)
        # пустая неделя-болванка (модель иногда догенерирует заглушки) — пропускаем
        if not any(not dd.get('rest') and dd['blocks'] for dd in week['days'].values()):
            continue
        out.append(week)
    return out or None

def week_training_days(week) -> int:
    return sum(1 for k in ('d1', 'd2', 'd3', 'd4') if not week['days'][k].get('rest'))

async def parse_week_by_days(chunk: str, day_segs):
    """Фолбэк: неделя собирается из отдельных запросов на каждый день.
    Мелкие куски по зубам даже запасной модели."""
    theme = chunk.split('\n', 1)[0].strip()[:80]
    rpe_m = re.search(r'RPE\s*[\d–\-]+', chunk, re.I)
    week = {
        'n': 1,
        'theme': theme,
        'rpe': rpe_m.group(0) if rpe_m else '',
        'hint': '',
        'days': {},
    }
    keys = ['d1', 'd2', 'd3', 'd4']
    di = 0
    for seg in day_segs[:4]:
        day = None
        for _ in range(2):
            try:
                dd = parse_model_json(await groq_chat(DAY_PROMPT + seg[:9000], 3000))
                day = normalize_day(dd.get('day'), keys[di])
            except Exception as e:
                log_import_error('day', e)
                day = None
            if day and day['blocks']:
                break
        if day and day['blocks']:
            week['days'][keys[di]] = day
            di += 1
    for k in keys[di:]:
        week['days'][k] = normalize_day({'rest': True}, k)
    week['days']['rest'] = normalize_day({}, 'rest')
    return week if di else None

@app.post('/api/import-program')
async def import_program_ep(req: Request):
    login, err = require(req)
    if err: return err
    if not GROQ_API_KEY:
        return JSONResponse({'error': 'no_groq_key'}, status_code=503)
    fname = (req.headers.get('x-filename') or 'program.txt').lower()
    raw = await req.body()
    if not raw or len(raw) > 3_000_000:
        return JSONResponse({'error': 'bad_file'}, status_code=400)
    if fname.endswith('.docx'):
        try:
            text = docx_to_text(raw)
        except Exception as e:
            log_import_error('docx', e)
            return JSONResponse({'error': 'bad_file'}, status_code=400)
    else:
        text = raw.decode('utf-8', errors='replace')
    # Сначала приводим любой источник к единому виду, затем отправляем в модель.
    text = normalize_source_text(text)[:60000]  # недели парсятся кусками, полный текст не страшен
    if len(text.strip()) < 30:
        return JSONResponse({'error': 'empty'}, status_code=400)
    # длинный файл парсим по неделям: так модель ничего не теряет
    chunks, pre = split_weeks(text)

    # преамбула: ежедневная мобилити + общая разминка/заминка
    mobility, warm_steps, cool_steps = [], [], []
    failed = 0
    if len(pre.strip()) > 100:
        for _ in range(2):
            try:
                pd = parse_model_json(await groq_parse_preamble(pre[:8000]))
                mobility = [
                    {'n': str(x['n'])[:120], 's': str(x.get('s') or '')[:200], 'w': False}
                    for x in (pd.get('mobility') or [])
                    if isinstance(x, dict) and x.get('n')
                ][:15]
                warm_steps = [str(x)[:200] for x in (pd.get('warmup') or []) if str(x).strip()][:12]
                cool_steps = [str(x)[:200] for x in (pd.get('cooldown') or []) if str(x).strip()][:12]
            except Exception as e:
                log_import_error('preamble', e)
                mobility, warm_steps, cool_steps = [], [], []
            if mobility or warm_steps or cool_steps:
                break
        if not (mobility or warm_steps or cool_steps):
            failed += 1  # преамбула не разобралась — предупредим в ответе

    program = []
    for chunk in chunks[:8]:  # максимум 8 недель
        head, day_segs = split_days(chunk)
        expected = min(len(day_segs), 4)  # сколько тренировочных дней видно в тексте
        part = None
        for _ in range(2):  # пустой/битый ответ — один повтор
            try:
                content = await groq_parse_weeks(chunk)
                part = normalize_program(parse_model_json(content))
            except Exception as e:
                log_import_error('week', e)
                part = None
            if part:
                break
        # контроль полноты: если в тексте дней больше, чем распарсилось — добираем по дням
        if expected:
            got = week_training_days(part[0]) if part else 0
            if got < expected:
                by_days = None
                try:
                    by_days = await parse_week_by_days(chunk, day_segs)
                except Exception as e:
                    log_import_error('week_by_days', e)
                    by_days = None
                if by_days and week_training_days(by_days) > got:
                    part = [by_days]
        if part:
            program.extend(part)
        else:
            failed += 1  # неделя не разобралась — пропускаем, остальные спасаем
    if not program:
        return JSONResponse({'error': 'parse_failed'}, status_code=502)
    for i, w in enumerate(program):
        w['n'] = i + 1  # сквозная нумерация после склейки
        t = re.sub(r'(?i)^\s*неделя\s*\d+\s*[—–·:\-]?\s*', '', w['theme']).strip()
        w['theme'] = f'Неделя {i + 1}' + (f' — {t}' if t else '')
        if mobility:
            w['days']['rest']['blocks'] = [{'t': 'Ежедневный минимум — мобилити', 'items': [dict(x) for x in mobility]}]
        for k in ('d1', 'd2', 'd3', 'd4'):
            d = w['days'][k]
            if not d.get('rest'):
                if warm_steps and 'warm' not in d:
                    d['warm'] = {'title': 'Разминка', 'items': list(warm_steps)}
                if cool_steps and 'cool' not in d:
                    d['cool'] = {'title': 'Заминка', 'items': list(cool_steps)}
    return {'program': program, 'skipped': failed}

# ---------- статика (само приложение) ----------

if os.path.isdir(WEB_DIR):
    app.mount('/', StaticFiles(directory=WEB_DIR, html=True), name='web')
