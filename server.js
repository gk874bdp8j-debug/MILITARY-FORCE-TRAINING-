require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const express = require('express');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const helmet = require('helmet');

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET;
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';
const DATABASE_PATH = path.resolve(process.env.DATABASE_PATH || './data/mdt.sqlite');

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  throw new Error('SESSION_SECRET must be set to at least 32 characters.');
}
if (process.env.NODE_ENV === 'production' && !COOKIE_SECURE) {
  throw new Error('COOKIE_SECURE must be true in production.');
}

fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
const db = new Database(DATABASE_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    service_no TEXT NOT NULL UNIQUE,
    rank TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL CHECK (role IN ('soldier', 'officer', 'commander')),
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS personnel (
    id INTEGER PRIMARY KEY,
    service_no TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    rank TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'نشط',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY,
    report_code TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    priority TEXT NOT NULL,
    details TEXT NOT NULL,
    author_id INTEGER NOT NULL REFERENCES users(id),
    author_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'قيد المراجعة',
    reviewed_by TEXT,
    reviewed_at TEXT,
    updated_by TEXT,
    updated_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY,
    service_no TEXT NOT NULL,
    action_type TEXT NOT NULL,
    from_rank TEXT,
    to_rank TEXT,
    details TEXT NOT NULL,
    issued_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    date_range TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL,
    applicant_id INTEGER NOT NULL REFERENCES users(id),
    applicant_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'قيد المراجعة',
    reviewed_by TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS regulations (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY,
    actor_id INTEGER REFERENCES users(id),
    actor_name TEXT NOT NULL,
    actor_username TEXT NOT NULL,
    actor_rank TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_reports_created ON reports(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_requests_applicant ON requests(applicant_id);
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires);
`);
db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());

const RANKS = [
  ['PVT', 'Private', 'جندي', 1], ['PV2', 'Private Second Class', 'جندي ثاني', 1],
  ['PFC', 'Private First Class', 'جندي أول', 1], ['SPC', 'Specialist', 'اختصاصي', 1],
  ['CPL', 'Corporal', 'عريف', 1], ['SGT', 'Sergeant', 'رقيب', 1],
  ['SSG', 'Staff Sergeant', 'رقيب أول', 1], ['SFC', 'Sergeant First Class', 'رقيب أول أول', 1],
  ['MSG', 'Master Sergeant', 'رقيب رئيسي', 1], ['1SG', 'First Sergeant', 'رقيب أول وحدة', 2],
  ['SGM', 'Sergeant Major', 'رقيب أكبر', 2], ['CSM', 'Command Sergeant Major', 'رقيب قيادة', 2],
  ['2LT', 'Second Lieutenant', 'ملازم ثان', 3], ['1LT', 'First Lieutenant', 'ملازم أول', 3],
  ['CPT', 'Captain', 'نقيب', 3], ['MAJ', 'Major', 'رائد', 3],
  ['LTC', 'Lieutenant Colonel', 'مقدم', 3], ['COL', 'Colonel', 'عقيد', 4],
  ['BG', 'Brigadier General', 'عميد', 4], ['MG', 'Major General', 'لواء', 4],
  ['LTG', 'Lieutenant General', 'فريق', 4], ['GEN', 'General', 'قائد عام', 4]
].map(([code, en, ar, tier]) => ({ code, en, ar, tier }));
const rankByCode = new Map(RANKS.map((rank) => [rank.code, rank]));

function permissionsFor(user) {
  const tier = rankByCode.get(user.rank)?.tier || 1;
  const isCommander = user.role === 'commander';
  return {
    canManage: isCommander || tier >= 3,
    canReview: isCommander || tier >= 2,
    canAudit: isCommander || tier >= 4,
    isCommander
  };
}

function userForSession(id) {
  const user = db.prepare(`
    SELECT id, username, display_name, service_no, rank, unit, role, active
    FROM users WHERE id = ?
  `).get(id);
  if (!user || !user.active) return null;
  return { ...user, permissions: permissionsFor(user) };
}

function requireAuth(req, res, next) {
  const user = userForSession(req.session.userId);
  if (!user) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'يرجى تسجيل الدخول.' });
  }
  req.user = user;
  next();
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user.permissions[permission]) {
      return res.status(403).json({ error: 'ليست لديك صلاحية لتنفيذ هذا الإجراء.' });
    }
    next();
  };
}

function text(value, field, max = 5000, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return '';
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new HttpError(400, `${field} مطلوب ويجب ألا يتجاوز ${max} حرفًا.`);
  }
  return value.trim();
}

function rankCode(value) {
  if (!rankByCode.has(value)) throw new HttpError(400, 'الرتبة غير صالحة.');
  return value;
}

function oneOf(value, allowed, field) {
  if (!allowed.includes(value)) throw new HttpError(400, `${field} غير صالح.`);
  return value;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function audit(req, action, target = '', details = '') {
  db.prepare(`
    INSERT INTO audit (actor_id, actor_name, actor_username, actor_rank, action, target, details)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(req.user.id, req.user.display_name, req.user.username, req.user.rank, action, target, details);
}

function route(handler) {
  return (req, res, next) => {
    try {
      const result = handler(req, res);
      if (result && typeof result.then === 'function') result.catch(next);
    } catch (error) {
      next(error);
    }
  };
}

class SQLiteSessionStore extends session.Store {
  get(sid, callback) {
    try {
      const row = db.prepare('SELECT data, expires FROM sessions WHERE sid = ?').get(sid);
      if (!row) return callback(null, null);
      if (row.expires <= Date.now()) {
        db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.data));
    } catch (error) {
      callback(error);
    }
  }
  set(sid, value, callback = () => {}) {
    try {
      const expires = value.cookie?.expires ? new Date(value.cookie.expires).getTime() : Date.now() + 8 * 60 * 60 * 1000;
      db.prepare(`
        INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires = excluded.expires
      `).run(sid, JSON.stringify(value), expires);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }
  destroy(sid, callback = () => {}) {
    try {
      db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }
  touch(sid, value, callback = () => {}) {
    try {
      const expires = value.cookie?.expires ? new Date(value.cookie.expires).getTime() : Date.now() + 8 * 60 * 60 * 1000;
      db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?').run(expires, sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }
}

const adminConfig = {
  username: process.env.ADMIN_USERNAME,
  password: process.env.ADMIN_PASSWORD,
  displayName: process.env.ADMIN_DISPLAY_NAME || 'القائد العام',
  serviceNo: process.env.ADMIN_SERVICE_NO || 'MF-0001'
};
if (!adminConfig.username || !adminConfig.password || adminConfig.password.length < 12) {
  throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD (at least 12 characters) before starting.');
}
if (!db.prepare('SELECT id FROM users LIMIT 1').get()) {
  const insertAdmin = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO users (username, password_hash, display_name, service_no, rank, unit, role)
      VALUES (?, ?, ?, ?, 'GEN', 'القيادة العامة', 'commander')
    `).run(adminConfig.username, bcrypt.hashSync(adminConfig.password, 12), adminConfig.displayName, adminConfig.serviceNo);
    db.prepare(`
      INSERT INTO personnel (service_no, full_name, rank, unit, status)
      VALUES (?, ?, 'GEN', 'القيادة العامة', 'نشط')
    `).run(adminConfig.serviceNo, adminConfig.displayName);
    return result.lastInsertRowid;
  });
  insertAdmin();
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '100kb' }));
app.use(session({
  name: 'mf.sid',
  secret: SESSION_SECRET,
  store: new SQLiteSessionStore(),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: COOKIE_SECURE,
    sameSite: 'strict',
    maxAge: 8 * 60 * 60 * 1000
  }
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'محاولات دخول كثيرة. حاول مجددًا بعد قليل.' }
});

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.post('/api/login', loginLimiter, route((req, res) => {
  const username = text(req.body?.username, 'اسم المستخدم', 80);
  const password = text(req.body?.password, 'كلمة المرور', 200);
  const user = db.prepare('SELECT id, password_hash, active FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (!user || !user.active || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة.' });
  }
  req.session.regenerate((error) => {
    if (error) return res.status(500).json({ error: 'تعذر إنشاء الجلسة.' });
    req.session.userId = user.id;
    req.session.save((saveError) => {
      if (saveError) return res.status(500).json({ error: 'تعذر حفظ الجلسة.' });
      res.json({ user: userForSession(user.id) });
    });
  });
}));

app.post('/api/logout', (req, res) => {
  req.session.destroy((error) => {
    if (error) return res.status(500).json({ error: 'تعذر إنهاء الجلسة.' });
    res.clearCookie('mf.sid', { httpOnly: true, secure: COOKIE_SECURE, sameSite: 'strict' });
    res.json({ ok: true });
  });
});

app.get('/api/me', requireAuth, (req, res) => res.json({ user: req.user, ranks: RANKS }));

app.get('/api/dashboard', requireAuth, route((req, res) => {
  const count = (sql) => db.prepare(sql).get().count;
  res.json({
    stats: {
      personnelCount: count('SELECT count(*) AS count FROM personnel'),
      totalReports: count('SELECT count(*) AS count FROM reports'),
      pendingReports: count("SELECT count(*) AS count FROM reports WHERE status = 'قيد المراجعة'"),
      pendingRequests: count("SELECT count(*) AS count FROM requests WHERE status = 'قيد المراجعة'"),
      activeUsers: count('SELECT count(*) AS count FROM users WHERE active = 1'),
      promotionsCount: count("SELECT count(*) AS count FROM history WHERE action_type = 'ترقية'"),
      penaltiesCount: count("SELECT count(*) AS count FROM history WHERE action_type = 'عقوبة'")
    },
    recentReports: db.prepare('SELECT * FROM reports ORDER BY id DESC LIMIT 6').all()
  });
}));

app.get('/api/personnel', requireAuth, route((req, res) => {
  res.json(db.prepare('SELECT * FROM personnel ORDER BY id DESC').all());
}));

app.post('/api/personnel', requireAuth, requirePermission('canManage'), route((req, res) => {
  const fullName = text(req.body?.full_name, 'الاسم', 160);
  const serviceNo = text(req.body?.service_no, 'الرقم العسكري', 40);
  const rank = rankCode(req.body?.rank);
  const unit = text(req.body?.unit, 'الوحدة', 120, true);
  const status = oneOf(req.body?.status || 'نشط', ['نشط', 'إجازة', 'موقوف', 'متقاعد'], 'الحالة');
  const notes = text(req.body?.notes, 'الملاحظات', 2000, true);
  const result = db.prepare(`
    INSERT INTO personnel (full_name, service_no, rank, unit, status, notes) VALUES (?, ?, ?, ?, ?, ?)
  `).run(fullName, serviceNo, rank, unit, status, notes);
  audit(req, 'إضافة فرد', serviceNo, fullName);
  res.status(201).json({ id: result.lastInsertRowid });
}));

app.patch('/api/personnel/:id', requireAuth, requirePermission('canManage'), route((req, res) => {
  const person = db.prepare('SELECT * FROM personnel WHERE id = ?').get(Number(req.params.id));
  if (!person) throw new HttpError(404, 'الفرد غير موجود.');
  const fullName = text(req.body?.full_name, 'الاسم', 160);
  const rank = rankCode(req.body?.rank);
  const unit = text(req.body?.unit, 'الوحدة', 120, true);
  const status = oneOf(req.body?.status, ['نشط', 'إجازة', 'موقوف', 'متقاعد'], 'الحالة');
  const notes = text(req.body?.notes, 'الملاحظات', 2000, true);
  db.prepare('UPDATE personnel SET full_name = ?, rank = ?, unit = ?, status = ?, notes = ? WHERE id = ?')
    .run(fullName, rank, unit, status, notes, person.id);
  db.prepare('UPDATE users SET display_name = ?, rank = ?, unit = ? WHERE service_no = ?')
    .run(fullName, rank, unit, person.service_no);
  audit(req, 'تعديل بيانات فرد', person.service_no, fullName);
  res.json({ ok: true });
}));

app.get('/api/reports', requireAuth, route((req, res) => {
  res.json(db.prepare('SELECT * FROM reports ORDER BY id DESC').all());
}));

app.post('/api/reports', requireAuth, route((req, res) => {
  const title = text(req.body?.title, 'العنوان', 200);
  const category = oneOf(req.body?.category, ['انضباط', 'عمليات', 'إداري', 'حادث', 'أداء'], 'التصنيف');
  const priority = oneOf(req.body?.priority, ['عادية', 'متوسطة', 'عالية'], 'الأولوية');
  const details = text(req.body?.details, 'التفاصيل', 10000);
  const result = db.prepare(`
    INSERT INTO reports (report_code, title, category, priority, details, author_id, author_name)
    VALUES ('pending', ?, ?, ?, ?, ?, ?)
  `).run(title, category, priority, details, req.user.id, req.user.display_name);
  const code = `RPT-${String(result.lastInsertRowid).padStart(6, '0')}`;
  db.prepare('UPDATE reports SET report_code = ? WHERE id = ?').run(code, result.lastInsertRowid);
  audit(req, 'إنشاء تقرير', code, title);
  res.status(201).json({ id: result.lastInsertRowid, report_code: code });
}));

app.put('/api/reports/:id', requireAuth, route((req, res) => {
  const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(Number(req.params.id));
  if (!report) throw new HttpError(404, 'التقرير غير موجود.');
  const mayEdit = req.user.permissions.canManage ||
    (report.author_id === req.user.id && report.status === 'قيد المراجعة');
  if (!mayEdit) throw new HttpError(403, 'ليست لديك صلاحية لتعديل هذا التقرير.');
  if (report.status !== 'قيد المراجعة' && !req.user.permissions.canManage) {
    throw new HttpError(403, 'لا يمكن تعديل تقرير تمت مراجعته.');
  }
  const title = text(req.body?.title, 'العنوان', 200);
  const category = oneOf(req.body?.category, ['انضباط', 'عمليات', 'إداري', 'حادث', 'أداء'], 'التصنيف');
  const priority = oneOf(req.body?.priority, ['عادية', 'متوسطة', 'عالية'], 'الأولوية');
  const details = text(req.body?.details, 'التفاصيل', 10000);
  db.prepare('UPDATE reports SET title = ?, category = ?, priority = ?, details = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(title, category, priority, details, req.user.display_name, report.id);
  audit(req, 'تعديل تقرير', report.report_code, title);
  res.json({ ok: true });
}));

app.patch('/api/reports/:id/review', requireAuth, requirePermission('canReview'), route((req, res) => {
  const status = req.body?.status;
  if (!['معتمد', 'مرفوض'].includes(status)) throw new HttpError(400, 'حالة المراجعة غير صالحة.');
  const report = db.prepare('SELECT id, report_code FROM reports WHERE id = ?').get(Number(req.params.id));
  if (!report) throw new HttpError(404, 'التقرير غير موجود.');
  const result = db.prepare("UPDATE reports SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'قيد المراجعة'")
    .run(status, req.user.display_name, report.id);
  if (!result.changes) throw new HttpError(409, 'تمت مراجعة هذا التقرير مسبقًا.');
  audit(req, 'مراجعة تقرير', report.report_code, status);
  res.json({ ok: true });
}));

app.get('/api/history', requireAuth, route((req, res) => {
  res.json(db.prepare('SELECT * FROM history ORDER BY id DESC').all());
}));

app.post('/api/history', requireAuth, requirePermission('canManage'), route((req, res) => {
  const serviceNo = text(req.body?.service_no, 'الرقم العسكري', 40);
  const actionType = text(req.body?.action_type, 'نوع الإجراء', 40);
  if (!['ترقية', 'عقوبة', 'تنويه', 'نقل وحدة'].includes(actionType)) throw new HttpError(400, 'نوع الإجراء غير صالح.');
  const details = text(req.body?.details, 'التفاصيل', 3000);
  const person = db.prepare('SELECT * FROM personnel WHERE service_no = ?').get(serviceNo);
  if (!person) throw new HttpError(404, 'الرقم العسكري غير موجود.');
  const toRank = actionType === 'ترقية' ? rankCode(req.body?.to_rank) : null;
  const change = db.transaction(() => {
    db.prepare('INSERT INTO history (service_no, action_type, from_rank, to_rank, details, issued_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(serviceNo, actionType, person.rank, toRank, details, req.user.display_name);
    if (toRank) {
      db.prepare('UPDATE personnel SET rank = ? WHERE service_no = ?').run(toRank, serviceNo);
      db.prepare('UPDATE users SET rank = ? WHERE service_no = ?').run(toRank, serviceNo);
    }
  });
  change();
  audit(req, actionType, serviceNo, details);
  res.status(201).json({ ok: true });
}));

app.get('/api/requests', requireAuth, route((req, res) => {
  const requests = req.user.permissions.canReview
    ? db.prepare('SELECT * FROM requests ORDER BY id DESC').all()
    : db.prepare('SELECT * FROM requests WHERE applicant_id = ? ORDER BY id DESC').all(req.user.id);
  res.json(requests);
}));

app.post('/api/requests', requireAuth, route((req, res) => {
  const type = text(req.body?.type, 'نوع الطلب', 40);
  if (!['إجازة', 'شكوى'].includes(type)) throw new HttpError(400, 'نوع الطلب غير صالح.');
  const title = text(req.body?.title, 'الموضوع', 200);
  const dateRange = text(req.body?.date_range, 'المدة', 120, true);
  const details = text(req.body?.details, 'التفاصيل', 5000);
  const result = db.prepare(`
    INSERT INTO requests (type, title, date_range, details, applicant_id, applicant_name)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(type, title, dateRange, details, req.user.id, req.user.display_name);
  audit(req, 'إنشاء طلب', `REQ-${result.lastInsertRowid}`, `${type}: ${title}`);
  res.status(201).json({ id: result.lastInsertRowid });
}));

app.patch('/api/requests/:id/review', requireAuth, requirePermission('canReview'), route((req, res) => {
  const status = req.body?.status;
  if (!['معتمد', 'مرفوض'].includes(status)) throw new HttpError(400, 'حالة المراجعة غير صالحة.');
  const result = db.prepare("UPDATE requests SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'قيد المراجعة'")
    .run(status, req.user.display_name, Number(req.params.id));
  if (!result.changes) throw new HttpError(404, 'الطلب غير موجود أو تمت مراجعته.');
  audit(req, 'مراجعة طلب', `REQ-${req.params.id}`, status);
  res.json({ ok: true });
}));

app.get('/api/regulations', requireAuth, route((req, res) => {
  res.json(db.prepare('SELECT * FROM regulations ORDER BY id DESC').all());
}));

app.post('/api/regulations', requireAuth, requirePermission('isCommander'), route((req, res) => {
  const title = text(req.body?.title, 'العنوان', 200);
  const content = text(req.body?.content, 'المحتوى', 10000);
  const result = db.prepare('INSERT INTO regulations (title, content, updated_by) VALUES (?, ?, ?)')
    .run(title, content, req.user.display_name);
  audit(req, 'إضافة نظام', `REG-${result.lastInsertRowid}`, title);
  res.status(201).json({ id: result.lastInsertRowid });
}));

app.delete('/api/regulations/:id', requireAuth, requirePermission('isCommander'), route((req, res) => {
  const result = db.prepare('DELETE FROM regulations WHERE id = ?').run(Number(req.params.id));
  if (!result.changes) throw new HttpError(404, 'النظام غير موجود.');
  audit(req, 'حذف نظام', `REG-${req.params.id}`);
  res.json({ ok: true });
}));

app.get('/api/audit', requireAuth, requirePermission('canAudit'), route((req, res) => {
  res.json(db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 2000').all());
}));

app.get('/api/commander/users', requireAuth, requirePermission('isCommander'), route((req, res) => {
  res.json(db.prepare('SELECT id, username, display_name, service_no, rank, unit, role, active FROM users ORDER BY id').all());
}));

app.post('/api/commander/users', requireAuth, requirePermission('isCommander'), route((req, res) => {
  const username = text(req.body?.username, 'اسم المستخدم', 80);
  const password = text(req.body?.password, 'كلمة المرور', 200);
  if (password.length < 8) throw new HttpError(400, 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.');
  const displayName = text(req.body?.display_name, 'الاسم الظاهر', 160);
  const serviceNo = text(req.body?.service_no, 'الرقم العسكري', 40);
  const rank = rankCode(req.body?.rank);
  const unit = text(req.body?.unit, 'الوحدة', 120, true);
  const role = req.body?.role;
  if (!['soldier', 'officer', 'commander'].includes(role)) throw new HttpError(400, 'الدور غير صالح.');
  const create = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO users (username, password_hash, display_name, service_no, rank, unit, role)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(username, bcrypt.hashSync(password, 12), displayName, serviceNo, rank, unit, role);
    db.prepare(`
      INSERT INTO personnel (service_no, full_name, rank, unit, status)
      VALUES (?, ?, ?, ?, 'نشط')
    `).run(serviceNo, displayName, rank, unit);
    return result.lastInsertRowid;
  });
  const id = create();
  audit(req, 'إنشاء حساب', serviceNo, username);
  res.status(201).json({ id });
}));

app.patch('/api/commander/users/:id/active', requireAuth, requirePermission('isCommander'), route((req, res) => {
  const user = db.prepare('SELECT id, username, service_no, active FROM users WHERE id = ?').get(Number(req.params.id));
  if (!user) throw new HttpError(404, 'الحساب غير موجود.');
  const active = req.body?.active;
  if (typeof active !== 'boolean') throw new HttpError(400, 'حالة الحساب غير صالحة.');
  if (!active && user.id === req.user.id) throw new HttpError(400, 'لا يمكن تعطيل حسابك الحالي.');
  if (!active && user.role === 'commander') {
    const otherCommanders = db.prepare("SELECT count(*) AS count FROM users WHERE role = 'commander' AND active = 1 AND id != ?").get(user.id).count;
    if (!otherCommanders) throw new HttpError(400, 'يجب إبقاء حساب قائد نشط واحد على الأقل.');
  }
  db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, user.id);
  audit(req, active ? 'تفعيل حساب' : 'تعطيل حساب', user.service_no, user.username);
  res.json({ ok: true });
}));

app.patch('/api/commander/users/:id/reset-password', requireAuth, requirePermission('isCommander'), route((req, res) => {
  const password = text(req.body?.newPassword, 'كلمة المرور', 200);
  if (password.length < 8) throw new HttpError(400, 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.');
  const user = db.prepare('SELECT id, username, service_no FROM users WHERE id = ?').get(Number(req.params.id));
  if (!user) throw new HttpError(404, 'الحساب غير موجود.');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 12), user.id);
  audit(req, 'إعادة تعيين كلمة مرور', user.service_no, user.username);
  res.json({ ok: true });
}));

app.post('/api/change-password', requireAuth, route((req, res) => {
  const currentPassword = text(req.body?.currentPassword, 'كلمة المرور الحالية', 200);
  const newPassword = text(req.body?.newPassword, 'كلمة المرور الجديدة', 200);
  if (newPassword.length < 8) throw new HttpError(400, 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.');
  const record = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(currentPassword, record.password_hash)) throw new HttpError(400, 'كلمة المرور الحالية غير صحيحة.');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(newPassword, 12), req.user.id);
  audit(req, 'تغيير كلمة المرور');
  res.json({ ok: true });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'المسار غير موجود.' }));
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
  if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
    return res.status(409).json({ error: 'اسم المستخدم أو الرقم العسكري مستخدم مسبقًا.' });
  }
  console.error(error);
  res.status(500).json({ error: 'حدث خطأ داخلي.' });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`MDT server listening on port ${PORT}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
