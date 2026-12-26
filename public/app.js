let ME = null;
let RANKS = [];
const CACHE = { personnel: [], reports: [], history: [], requests: [], regulations: [], audit: [], users: [] };
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.style.display = 'block';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.style.display = 'none'; }, 2800);
}

async function api(url, method = 'GET', body) {
  const response = await fetch('/api' + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && url !== '/login') showLoginScreen();
  if (!response.ok) throw new Error(data.error || 'تعذر تنفيذ الطلب');
  return data;
}

function rankLabel(code) {
  const rank = RANKS.find((item) => item.code === code);
  return rank ? `${rank.code} — ${rank.ar}` : code;
}

function fillRankSelect(select) {
  if (select) select.innerHTML = RANKS.map((rank) =>
    `<option value="${esc(rank.code)}">${esc(rank.code)} — ${esc(rank.en)} (${esc(rank.ar)})</option>`
  ).join('');
}

function showLoginScreen() {
  ME = null;
  $('appShell').classList.add('hidden');
  $('loginScreen').classList.remove('hidden');
}

function showAppShell() {
  $('loginScreen').classList.add('hidden');
  $('appShell').classList.remove('hidden');
  $('userAvatar').textContent = ME.rank;
  $('userDisplay').textContent = ME.display_name;
  $('userMeta').textContent = `${rankLabel(ME.rank)} · ${ME.service_no} · ${ME.unit}`;
  document.querySelectorAll('.perm-manage').forEach((el) => el.classList.toggle('hidden', !ME.permissions.canManage));
  document.querySelectorAll('.perm-audit').forEach((el) => el.classList.toggle('hidden', !ME.permissions.canAudit));
  document.querySelectorAll('.perm-commander').forEach((el) => el.classList.toggle('hidden', !ME.permissions.isCommander));
  ['pRank', 'hToRank', 'cuRank'].forEach((id) => fillRankSelect($(id)));
  renderRanks();
  switchView('dashboard');
}

const TITLES = {
  dashboard: 'لوحة القيادة', personnel: 'شؤون الأفراد', reports: 'إدارة التقارير',
  history: 'سجل الترقيات والعقوبات', requests: 'الإجازات والشكاوى',
  ranks: 'دليل الرتب العسكرية الأمريكية', regulations: 'الأنظمة والتعليمات',
  permissions: 'مصفوفة الصلاحيات', audit: 'سجل العمليات الإدارية', commander: 'لوحة تحكم القائد العام'
};

async function switchView(view) {
  document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`));
  document.querySelectorAll('#sideNav button').forEach((el) => el.classList.toggle('active', el.dataset.view === view));
  $('pageTitle').textContent = TITLES[view] || 'MDT';
  try {
    const loaders = {
      dashboard: loadDashboard, personnel: loadPersonnel, reports: loadReports,
      history: loadHistory, requests: loadRequests, regulations: loadRegulations,
      audit: loadAudit, commander: loadCommander
    };
    if (loaders[view]) await loaders[view]();
  } catch (error) { toast(error.message); }
}

async function loadDashboard() {
  const data = await api('/dashboard');
  const stats = data.stats;
  $('stPeople').textContent = stats.personnelCount;
  $('stReports').textContent = stats.totalReports;
  $('stPendingReports').textContent = stats.pendingReports;
  $('stPendingReq').textContent = stats.pendingRequests;
  $('dashRecentReports').innerHTML = data.recentReports.length ? data.recentReports.map((r) =>
    `<div class="activity"><div class="dot"></div><div><b>${esc(r.report_code)} — ${esc(r.title)}</b>
    <p>المقدم: ${esc(r.author_name)} | التصنيف: ${esc(r.category)} | الحالة: ${esc(r.status)}</p><time>${esc(r.created_at)}</time></div></div>`
  ).join('') : '<div class="empty">لا توجد تقارير مسجلة بعد</div>';
}

async function loadPersonnel() {
  CACHE.personnel = await api('/personnel');
  renderPersonnel();
}

function renderPersonnel() {
  const query = $('personSearch').value.trim().toLowerCase();
  const rows = CACHE.personnel.filter((p) => `${p.service_no} ${p.full_name} ${p.rank} ${p.unit}`.toLowerCase().includes(query));
  $('peopleBody').innerHTML = rows.length ? rows.map((p) => `<tr>
    <td>${esc(p.service_no)}</td><td>${esc(p.full_name)}</td><td><span class="tag gold">${esc(rankLabel(p.rank))}</span></td>
    <td>${esc(p.unit)}</td><td><span class="tag ${p.status === 'موقوف' ? 'red' : ''}">${esc(p.status)}</span></td>
    <td>${ME.permissions.canManage ? `<button class="btn secondary small-btn" data-action="edit-person" data-id="${p.id}">تعديل</button>` : '—'}</td>
  </tr>`).join('') : '<tr><td colspan="6" class="empty">لا توجد نتائج</td></tr>';
}

async function loadReports() { CACHE.reports = await api('/reports'); renderReports(); }

function renderReports() {
  const query = $('reportSearch').value.trim().toLowerCase();
  const filter = $('reportFilter').value;
  const rows = CACHE.reports.filter((r) => (!filter || r.status === filter) &&
    `${r.report_code} ${r.title} ${r.category} ${r.author_name}`.toLowerCase().includes(query));
  $('reportsBody').innerHTML = rows.length ? rows.map((r) => {
    const canEdit = ME.permissions.canManage || (r.author_id === ME.id && r.status === 'قيد المراجعة');
    const canReview = ME.permissions.canReview && r.status === 'قيد المراجعة';
    const tag = r.status === 'قيد المراجعة' ? 'gold' : (r.status === 'مرفوض' ? 'red' : '');
    return `<tr><td><b>${esc(r.report_code)}</b></td><td>${esc(r.title)}<br><small>أولوية: ${esc(r.priority)}</small></td>
      <td>${esc(r.category)}</td><td>${esc(r.author_name)}</td><td><span class="tag ${tag}">${esc(r.status)}</span></td>
      <td>${r.reviewed_by ? `اعتماد: ${esc(r.reviewed_by)}<br>` : ''}${r.updated_by ? `تعديل: ${esc(r.updated_by)}` : '—'}</td>
      <td><button class="btn secondary small-btn" data-action="view-report" data-id="${r.id}">عرض</button>
      ${canEdit ? `<button class="btn secondary small-btn" data-action="edit-report" data-id="${r.id}">تعديل</button>` : ''}
      ${canReview ? `<button class="btn small-btn" data-action="approve-report" data-id="${r.id}">اعتماد</button>
      <button class="btn danger small-btn" data-action="reject-report" data-id="${r.id}">رفض</button>` : ''}</td></tr>`;
  }).join('') : '<tr><td colspan="7" class="empty">لا توجد تقارير</td></tr>';
}

async function loadHistory() {
  CACHE.history = await api('/history');
  $('historyBody').innerHTML = CACHE.history.length ? CACHE.history.map((h) => `<tr>
    <td>${esc(h.created_at)}</td><td>${esc(h.service_no)}</td><td>${esc(h.action_type)}</td>
    <td>${esc(h.to_rank ? `${h.from_rank} ← ${h.to_rank}` : (h.from_rank || '—'))}</td>
    <td>${esc(h.details)}</td><td>${esc(h.issued_by)}</td></tr>`).join('') :
    '<tr><td colspan="6" class="empty">لا توجد سجلات بعد</td></tr>';
}

async function loadRequests() {
  CACHE.requests = await api('/requests');
  $('requestsBody').innerHTML = CACHE.requests.length ? CACHE.requests.map((r) => {
    const canReview = ME.permissions.canReview && r.status === 'قيد المراجعة';
    const tag = r.status === 'قيد المراجعة' ? 'gold' : (r.status === 'مرفوض' ? 'red' : '');
    return `<tr><td>#${r.id}</td><td>${esc(r.type)}</td><td>${esc(r.applicant_name)}</td>
      <td><b>${esc(r.title)}</b><br><small>${esc(r.details)}</small></td><td>${esc(r.date_range || '—')}</td>
      <td><span class="tag ${tag}">${esc(r.status)}</span></td><td>${esc(r.reviewed_by || '—')}</td>
      <td>${canReview ? `<button class="btn small-btn" data-action="approve-req" data-id="${r.id}">اعتماد</button>
      <button class="btn danger small-btn" data-action="reject-req" data-id="${r.id}">رفض</button>` : '—'}</td></tr>`;
  }).join('') : '<tr><td colspan="8" class="empty">لا توجد طلبات</td></tr>';
}

function renderRanks() {
  $('rankList').innerHTML = RANKS.map((r) => `<div class="rank"><b>${esc(r.code)} · ${esc(r.en)}</b>
    <small>${esc(r.ar)}</small><em>${r.tier === 1 ? 'ENLISTED' : r.tier === 2 ? 'SENIOR NCO' : r.tier === 3 ? 'OFFICER' : 'GENERAL COMMAND'}</em></div>`).join('');
}

async function loadRegulations() {
  CACHE.regulations = await api('/regulations');
  $('regulationsList').innerHTML = CACHE.regulations.length ? CACHE.regulations.map((r) => `<div class="activity">
    <div><b>${esc(r.title)}</b><p>${esc(r.content)}</p><time>${esc(r.updated_by)} · ${esc(r.updated_at)}</time></div>
    ${ME.permissions.isCommander ? `<button class="btn danger small-btn" data-action="del-reg" data-id="${r.id}">حذف</button>` : ''}
  </div>`).join('') : '<div class="empty">لا توجد أنظمة مضافة</div>';
}

async function loadAudit() {
  CACHE.audit = await api('/audit');
  renderAudit();
}

function renderAudit() {
  const query = $('auditSearch').value.trim().toLowerCase();
  const rows = CACHE.audit.filter((a) => `${a.actor_name} ${a.actor_username} ${a.action} ${a.target} ${a.details}`.toLowerCase().includes(query));
  $('auditBody').innerHTML = rows.length ? rows.map((a) => `<tr><td>${esc(a.created_at)}</td>
    <td>${esc(a.actor_name)} (${esc(a.actor_username)})</td><td>${esc(a.actor_rank)}</td><td>${esc(a.action)}</td>
    <td>${esc(a.target || '—')}</td><td>${esc(a.details)}</td></tr>`).join('') :
    '<tr><td colspan="6" class="empty">لا توجد عمليات مسجلة</td></tr>';
}

async function loadCommander() {
  const [dashboard, users] = await Promise.all([api('/dashboard'), api('/commander/users')]);
  $('cmdActiveUsers').textContent = dashboard.stats.activeUsers;
  $('cmdPromotions').textContent = dashboard.stats.promotionsCount;
  $('cmdPenalties').textContent = dashboard.stats.penaltiesCount;
  CACHE.users = users;
  $('usersBody').innerHTML = users.map((u) => `<tr><td>${esc(u.username)}</td><td>${esc(u.display_name)}</td>
    <td>${esc(u.service_no)}</td><td>${esc(u.rank)}</td><td>${esc(u.role)}</td><td>${u.active ? 'نشط' : 'معطل'}</td>
    <td><button class="btn secondary small-btn" data-action="toggle-user" data-id="${u.id}" data-active="${u.active ? 0 : 1}">${u.active ? 'تعطيل' : 'تفعيل'}</button>
    <button class="btn secondary small-btn" data-action="reset-pass" data-id="${u.id}" data-name="${esc(u.username)}">كلمة مرور</button></td></tr>`).join('');
}

function openModal(title, html) {
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = html;
  $('modalOverlay').classList.remove('hidden');
}

function closeModal() {
  $('modalOverlay').classList.add('hidden');
  $('modalBody').innerHTML = '';
}

$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('loginError').textContent = '';
  try {
    await api('/login', 'POST', { username: $('loginUsername').value.trim(), password: $('loginPassword').value });
    const data = await api('/me');
    RANKS = data.ranks;
    ME = data.user;
    $('loginPassword').value = '';
    showAppShell();
  } catch (error) { $('loginError').textContent = error.message; }
});

$('logoutBtn').addEventListener('click', async () => {
  try { await api('/logout', 'POST'); } finally { showLoginScreen(); }
});

$('sideNav').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-view]');
  if (button) switchView(button.dataset.view);
});
document.querySelectorAll('[data-goto]').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.goto)));

$('togglePersonFormBtn').addEventListener('click', () => $('personForm').classList.toggle('hidden'));
$('personForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/personnel', 'POST', { full_name: $('pName').value, service_no: $('pNo').value, rank: $('pRank').value, unit: $('pUnit').value, status: $('pStatus').value, notes: $('pNotes').value });
    event.target.reset(); $('personForm').classList.add('hidden'); await loadPersonnel(); toast('تمت إضافة الفرد');
  } catch (error) { toast(error.message); }
});
$('personSearch').addEventListener('input', renderPersonnel);

$('toggleReportFormBtn').addEventListener('click', () => $('reportForm').classList.toggle('hidden'));
$('reportForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/reports', 'POST', { title: $('rTitle').value, category: $('rCategory').value, priority: $('rPriority').value, details: $('rDetails').value });
    event.target.reset(); $('reportForm').classList.add('hidden'); await loadReports(); toast('تم إرسال التقرير للمراجعة');
  } catch (error) { toast(error.message); }
});
$('reportSearch').addEventListener('input', renderReports);
$('reportFilter').addEventListener('change', renderReports);

$('toggleHistoryFormBtn').addEventListener('click', () => $('historyForm').classList.toggle('hidden'));
$('hType').addEventListener('change', () => $('hRankWrap').classList.toggle('hidden', $('hType').value !== 'ترقية'));
$('historyForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/history', 'POST', { service_no: $('hServiceNo').value, action_type: $('hType').value, to_rank: $('hType').value === 'ترقية' ? $('hToRank').value : '', details: $('hDetails').value });
    event.target.reset(); $('hRankWrap').classList.remove('hidden'); $('historyForm').classList.add('hidden'); await loadHistory(); toast('تم تسجيل الإجراء');
  } catch (error) { toast(error.message); }
});

$('leaveForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/requests', 'POST', { type: 'إجازة', title: $('leaveTitle').value, date_range: $('leaveDates').value, details: $('leaveDetails').value });
    event.target.reset(); await loadRequests(); toast('تم إرسال طلب الإجازة');
  } catch (error) { toast(error.message); }
});
$('complaintForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/requests', 'POST', { type: 'شكوى', title: $('compTitle').value, date_range: '', details: $('compDetails').value });
    event.target.reset(); await loadRequests(); toast('تم رفع الشكوى');
  } catch (error) { toast(error.message); }
});

$('toggleRegFormBtn').addEventListener('click', () => $('regForm').classList.toggle('hidden'));
$('regForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/regulations', 'POST', { title: $('regTitle').value, content: $('regContent').value });
    event.target.reset(); $('regForm').classList.add('hidden'); await loadRegulations(); toast('تمت إضافة النظام');
  } catch (error) { toast(error.message); }
});
$('auditSearch').addEventListener('input', renderAudit);

$('createUserForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/commander/users', 'POST', { username: $('cuUsername').value, password: $('cuPassword').value, display_name: $('cuDisplay').value, service_no: $('cuServiceNo').value, rank: $('cuRank').value, unit: $('cuUnit').value, role: $('cuRole').value });
    event.target.reset(); await loadCommander(); toast('تم إنشاء الحساب');
  } catch (error) { toast(error.message); }
});

$('openPassModalBtn').addEventListener('click', () => {
  openModal('تغيير كلمة المرور', '<form id="selfPassForm" class="stack"><label>كلمة المرور الحالية<input class="field" id="spCur" type="password" required></label><label>كلمة المرور الجديدة<input class="field" id="spNew" type="password" required></label><button class="btn">تحديث كلمة المرور</button></form>');
  $('selfPassForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    try { await api('/change-password', 'POST', { currentPassword: $('spCur').value, newPassword: $('spNew').value }); closeModal(); toast('تم تغيير كلمة المرور'); }
    catch (error) { toast(error.message); }
  });
});
$('modalCloseBtn').addEventListener('click', closeModal);

document.body.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const id = Number(button.dataset.id);
  try {
    if (action === 'edit-person') {
      const person = CACHE.personnel.find((item) => item.id === id);
      if (!person) return;
      openModal(`تعديل بيانات: ${person.service_no}`, '<form id="editPersonForm" class="formgrid"><label>الاسم الكامل<input class="field" id="epName" required></label><label>الرتبة<select class="field" id="epRank"></select></label><label>الوحدة<input class="field" id="epUnit"></label><label>الحالة<select class="field" id="epStatus"><option>نشط</option><option>إجازة</option><option>موقوف</option><option>متقاعد</option></select></label><label class="wide">ملاحظات<textarea class="field" id="epNotes"></textarea></label><div class="wide"><button class="btn">حفظ التعديلات</button></div></form>');
      $('epName').value = person.full_name; $('epUnit').value = person.unit; $('epNotes').value = person.notes;
      fillRankSelect($('epRank')); $('epRank').value = person.rank; $('epStatus').value = person.status;
      $('editPersonForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api(`/personnel/${id}`, 'PATCH', { full_name: $('epName').value, rank: $('epRank').value, unit: $('epUnit').value, status: $('epStatus').value, notes: $('epNotes').value });
          closeModal(); await loadPersonnel(); toast('تم تحديث بيانات الفرد');
        } catch (error) { toast(error.message); }
      });
    } else if (action === 'view-report') {
      const report = CACHE.reports.find((item) => item.id === id);
      if (report) openModal(`${report.report_code} — ${report.title}`, `<div class="stack"><div><b>المقدم:</b> ${esc(report.author_name)}</div><div><b>التصنيف:</b> ${esc(report.category)} | <b>الأولوية:</b> ${esc(report.priority)} | <b>الحالة:</b> ${esc(report.status)}</div><div><b>تاريخ الإنشاء:</b> ${esc(report.created_at)}</div><hr><div style="white-space:pre-wrap">${esc(report.details)}</div></div>`);
    } else if (action === 'edit-report') {
      const report = CACHE.reports.find((item) => item.id === id);
      if (!report) return;
      openModal(`تعديل التقرير ${report.report_code}`, '<form id="editReportForm" class="formgrid"><label>العنوان<input class="field" id="erTitle" required></label><label>التصنيف<input class="field" id="erCategory" required></label><label>الأولوية<select class="field" id="erPriority"><option>عادية</option><option>متوسطة</option><option>عالية</option></select></label><div></div><label class="wide">التفاصيل<textarea class="field" id="erDetails" required></textarea></label><div class="wide"><button class="btn">حفظ التعديل</button></div></form>');
      $('erTitle').value = report.title; $('erCategory').value = report.category; $('erPriority').value = report.priority; $('erDetails').value = report.details;
      $('editReportForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api(`/reports/${id}`, 'PUT', { title: $('erTitle').value, category: $('erCategory').value, priority: $('erPriority').value, details: $('erDetails').value });
          closeModal(); await loadReports(); toast('تم تعديل التقرير');
        } catch (error) { toast(error.message); }
      });
    } else if (action === 'approve-report' || action === 'reject-report') {
      const status = action === 'approve-report' ? 'معتمد' : 'مرفوض';
      await api(`/reports/${id}/review`, 'PATCH', { status }); await loadReports(); toast(`تم تحديث التقرير إلى ${status}`);
    } else if (action === 'approve-req' || action === 'reject-req') {
      const status = action === 'approve-req' ? 'معتمد' : 'مرفوض';
      await api(`/requests/${id}/review`, 'PATCH', { status }); await loadRequests(); toast(`تم تحديث الطلب إلى ${status}`);
    } else if (action === 'del-reg') {
      await api(`/regulations/${id}`, 'DELETE'); await loadRegulations(); toast('تم حذف النظام');
    } else if (action === 'toggle-user') {
      await api(`/commander/users/${id}/active`, 'PATCH', { active: button.dataset.active === '1' }); await loadCommander(); toast('تم تحديث الحساب');
    } else if (action === 'reset-pass') {
      openModal(`إعادة تعيين كلمة مرور: ${button.dataset.name}`, '<form id="resetPassForm" class="stack"><label>كلمة المرور الجديدة<input class="field" id="rpNew" type="password" required></label><button class="btn">حفظ كلمة المرور</button></form>');
      $('resetPassForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try { await api(`/commander/users/${id}/reset-password`, 'PATCH', { newPassword: $('rpNew').value }); closeModal(); toast('تمت إعادة تعيين كلمة المرور'); }
        catch (error) { toast(error.message); }
      });
    }
  } catch (error) { toast(error.message); }
});

api('/me').then((data) => {
  RANKS = data.ranks;
  ME = data.user;
  showAppShell();
}).catch(showLoginScreen);
