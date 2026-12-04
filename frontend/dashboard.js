let CURRENT_USER = null;
let CURRENT_TERM = null;
let CURRENT_VIEW = 'admin'; // only meaningful for head_teacher/deputy_head_teacher, who can toggle

function toast(message, isError = false) {
  const el = document.querySelector('#toast');
  el.textContent = message;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => { el.className = 'toast'; }, 3200);
}

async function bootstrap() {
  try {
    const { user } = await apiRequest('/auth/me');
    CURRENT_USER = user;
  } catch (err) {
    window.location.href = 'login.html';
    return;
  }

  try {
    const { term } = await apiRequest('/academic/terms/current');
    CURRENT_TERM = term;
  } catch (err) {
    CURRENT_TERM = null; // no current term configured — panels handle this gracefully
  }

  document.querySelector('#user-name').textContent = `${CURRENT_USER.full_name} · ${roleDisplay(CURRENT_USER.role)}`;
  document.querySelector('#logout-link').addEventListener('click', async (e) => {
    e.preventDefault();
    await apiRequest('/auth/logout', { method: 'POST' });
    window.location.href = 'login.html';
  });

  const roleLabels = {
    parent: 'Parent Portal', teacher: 'Teacher Portal', senior_teacher: 'Senior Teacher Portal',
    super_admin: 'Admin Portal', head_teacher: 'Admin Portal',
    deputy_head_teacher: 'Admin Portal', finance_office_staff: 'Finance Portal',
  };
  document.querySelector('#role-label').textContent = roleLabels[CURRENT_USER.role] || 'Portal';

  startMessageBadge();
  if (CURRENT_USER.role === 'parent') return renderParentPanel();
  if (CURRENT_USER.role === 'teacher' || CURRENT_USER.role === 'senior_teacher') return renderTeacherPanel();
  if (['head_teacher', 'deputy_head_teacher'].includes(CURRENT_USER.role)) {
    setupViewToggle();
    return renderAdminPanel();
  }
  if (CURRENT_USER.role === 'super_admin') return renderAdminPanel();
  if (CURRENT_USER.role === 'finance_office_staff') return renderFinancePanel();

  document.querySelector('#panel-root').innerHTML = '<div class="empty-state">No dashboard is configured for this role yet.</div>';
}

// Head/deputy head teacher can also carry a teaching load (own classes, marks, attendance),
// on top of their admin powers — this lets them switch between the two dashboards rather than
// cramming both into one screen. Reuses the exact same, already-tested renderAdminPanel/
// renderTeacherPanel — nothing role-specific lives in the toggle itself.
function setupViewToggle() {
  const el = document.querySelector('#view-toggle');
  el.innerHTML = `<a href="#" id="toggle-view-link" style="font-family:var(--mono);font-size:.78rem;">Switch to Teaching View →</a>`;
  document.querySelector('#toggle-view-link').addEventListener('click', (e) => {
    e.preventDefault();
    if (CURRENT_VIEW === 'admin') {
      CURRENT_VIEW = 'teaching';
      e.target.textContent = '← Switch to Admin View';
      renderTeacherPanel();
    } else {
      CURRENT_VIEW = 'admin';
      e.target.textContent = 'Switch to Teaching View →';
      renderAdminPanel();
    }
  });
}

function roleDisplay(role) {
  return { super_admin: 'Super Admin', head_teacher: 'Head Teacher', deputy_head_teacher: 'Deputy Head Teacher',
    teacher: 'Teacher', senior_teacher: 'Senior Teacher', parent: 'Parent', finance_office_staff: 'Finance / Office Staff' }[role] || role;
}

// Each panel used to fire every one of its data requests the moment it rendered (10+ at once for
// the admin), which is what made navigation feel slow. Now only the first screen loads up front;
// every other section loads its data the first time it's opened (or on every open, for sections
// whose data changes under you, like Downloads and Enquiries).
let LAZY_LOADERS = {};
let LAZY_DONE = new Set();
function lazy(id, fn, { always = false } = {}) { LAZY_LOADERS[id] = { fn, always }; }

function setNav(items) {
  LAZY_LOADERS = {};
  LAZY_DONE = new Set();
  const list = document.querySelector('#nav-list');
  list.innerHTML = items.map((it, i) =>
    `<li><a href="#${it.id}" data-target="${it.id}" class="${i === 0 ? 'active' : ''}">${it.label}</a></li>`).join('');
  list.querySelectorAll('a').forEach(a => a.addEventListener('click', (e) => {
    e.preventDefault();
    list.querySelectorAll('a').forEach(x => x.classList.remove('active'));
    e.currentTarget.classList.add('active');
    showSection(e.currentTarget.dataset.target);
  }));
  applyMessageBadge(); // the menu is rebuilt when a head teacher switches views: keep the unread badge
}

// Shows exactly one .section-block at a time (the one just clicked in the nav) and hides the
// rest, rather than a single long scrolling page. The default-visible section is marked
// active-section directly in each panel's HTML template, so this only needs to run on click.
function showSection(id) {
  document.querySelectorAll('#panel-root .section-block').forEach(s => s.classList.remove('active-section'));
  const target = document.getElementById(id);
  if (target) target.classList.add('active-section');
  const loader = LAZY_LOADERS[id];
  if (loader && (loader.always || !LAZY_DONE.has(id))) {
    LAZY_DONE.add(id);
    loader.fn();
  }
  window.scrollTo({ top: 0 });
}

// ---- CBC performance levels (EE1 EE2 ME1 ME2 AE1 AE2 BE1 BE2) ----
const LEVEL_NAMES = { EE: 'Exceeding Expectations', ME: 'Meeting Expectations', AE: 'Approaching Expectations', BE: 'Below Expectations' };
function levelPill(grade) {
  if (!grade) return '<span class="pill">—</span>';
  const lvl = String(grade).slice(0, 2);
  return `<span class="pill lvl lvl-${escapeHtml(lvl)}" title="${escapeHtml(LEVEL_NAMES[lvl] || '')}">${escapeHtml(grade)}</span>`;
}
// The school's grading scale (admin-configurable), fetched once per page load.
let _gradingScalePromise = null;
function getGradingScale() {
  if (!_gradingScalePromise) _gradingScalePromise = apiRequest('/settings/grading-scale').then(r => r.scale).catch(err => { _gradingScalePromise = null; throw err; });
  return _gradingScalePromise;
}
// Same rule as the server: a percentage belongs to the band with the highest "min" it reaches.
function bandFor(pct, scale) {
  let best = null;
  for (const b of scale) if (pct >= b.min && (!best || b.min > best.min)) best = b;
  return best;
}
// Grading key table: shown under the results sheet so parents/teachers can read the levels.
function gradingKeyHtml(scale) {
  const rows = [...scale].sort((a, b) => b.min - a.min).map(b => `<tr><td>${levelPill(b.grade)}</td><td>${b.min}–${b.max}%</td><td>${b.points ?? ''}</td><td>${escapeHtml(LEVEL_NAMES[String(b.grade).slice(0, 2)] || '')}${b.label ? ` — ${escapeHtml(b.label)}` : ''}</td></tr>`).join('');
  return `<details class="grading-key"><summary>CBC grading key</summary>
    <div class="table-scroll"><table class="feetable compact"><thead><tr><th>Level</th><th>Marks</th><th>Points</th><th>Meaning</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
}
// Downloads a file through fetch() so a failure shows a message instead of saving an error page,
// and the button shows progress while a large workbook is being built.
async function downloadFile(url, fallbackName, btn) {
  const original = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Preparing…'; }
  try {
    const res = await fetch(API_BASE + url, { credentials: 'include' });
    if (!res.ok) {
      let msg = `Download failed (${res.status})`;
      try { msg = (await res.json()).error?.message || msg; } catch (e) { /* not JSON */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const m = /filename="?([^";]+)"?/i.exec(res.headers.get('Content-Disposition') || '');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = m ? m[1] : fallbackName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 15000);
  } catch (err) { toast(err.message, true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = original; } }
}

function gradePill(status) {
  const map = { approved: 'green', submitted: 'yellow', rejected: 'red', draft: 'yellow' };
  return `<span class="pill ${map[status] || 'yellow'}">${status}</span>`;
}

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const toMinutes = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

/* ===================== PARENT ===================== */

async function renderParentPanel() {
  setNav([
    { id: 'overview', label: 'Dashboard' },
    { id: 'children', label: 'My Children' },
    { id: 'announcements', label: 'Announcements' },
  ]);

  const root = document.querySelector('#panel-root');
  let children;
  try {
    ({ students: children } = await apiRequest('/students/my-children'));
  } catch (err) {
    root.innerHTML = `<div class="empty-state">Could not load your children: ${escapeHtml(err.message)}</div>`;
    return;
  }

  if (!children.length) {
    root.innerHTML = `<div class="empty-state">No children are linked to your account yet. Contact the school office to have them linked.</div>`;
    return;
  }

  root.innerHTML = `
    <section id="overview" class="section-block active-section">
      <div class="dash-top">
        <div><span class="eyebrow">Parent Dashboard</span><h1>Welcome, ${escapeHtml(CURRENT_USER.full_name)}</h1></div>
        <span class="pill green">${children.length} child${children.length > 1 ? 'ren' : ''} linked</span>
      </div>
      <div id="stat-cards" class="grid grid-4"></div>
    </section>

    <section id="children" class="section-block">
      <h2>My Children</h2>
      <div class="grid grid-2" id="children-cards"></div>
      <div id="child-detail-view" style="margin-top:32px;"></div>
    </section>

    <section id="announcements" class="section-block"><h2>Announcements &amp; Notices</h2><div id="announcements-content"><div class="loading">Loading…</div></div></section>
  `;

  document.querySelector('#children-cards').innerHTML = children.map(c => `
    <div class="card">
      <span class="tag">${escapeHtml(c.class_name || 'Unassigned class')}</span>
      <h3>${escapeHtml(c.full_name)}</h3>
      <p style="font-family:var(--mono);font-size:.82rem;color:var(--ink-soft);">Admission No. ${escapeHtml(c.admission_number)} · ${escapeHtml(c.relationship)}</p>
      <button class="btn small ghost view-child" data-id="${c.id}" data-name="${escapeHtml(c.full_name)}">View Full Detail</button>
    </div>`).join('');

  document.querySelectorAll('.view-child').forEach(btn =>
    btn.addEventListener('click', () => loadChildDetail(btn.dataset.id, btn.dataset.name)));

  lazy('announcements', () => loadAnnouncements('#announcements-content'));
  loadChildDetail(children[0].id, children[0].full_name);
}

async function loadChildDetail(studentId, studentName) {
  const detailEl = document.querySelector('#child-detail-view');
  detailEl.innerHTML = `<div class="loading">Loading ${escapeHtml(studentName)}'s details…</div>`;
  detailEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  const [balanceResult, marksResult, attResult] = await Promise.allSettled([
    CURRENT_TERM ? apiRequest(`/students/${studentId}/fees/balance?termId=${CURRENT_TERM.id}`) : Promise.reject(new Error('No current term configured')),
    apiRequest(`/students/${studentId}/marks`),
    apiRequest(`/students/${studentId}/attendance`),
  ]);

  const balance = balanceResult.status === 'fulfilled' ? balanceResult.value : null;
  const marks = marksResult.status === 'fulfilled' ? marksResult.value.marks : [];
  const att = attResult.status === 'fulfilled' ? attResult.value.summary : null;
  const latestGrade = marks[0]?.grade || '—';

  document.querySelector('#stat-cards').innerHTML = `
    <div class="copybook"><span class="num">${balance ? fmtMoney(balance.balance) : '—'}</span><span class="label">Outstanding — ${escapeHtml(studentName)}</span></div>
    <div class="copybook"><span class="num">${att && att.attendanceRate != null ? att.attendanceRate + '%' : '—'}</span><span class="label">Attendance — ${escapeHtml(studentName)}</span></div>
    <div class="copybook"><span class="num">${escapeHtml(latestGrade)}</span><span class="label">Latest grade — ${escapeHtml(studentName)}</span></div>
    <div class="copybook"><span class="num">${marks.length}</span><span class="label">Approved results on file</span></div>
  `;

  const feesHtml = !balance
    ? `<div class="empty-state">Fee balance unavailable${CURRENT_TERM ? ': ' + escapeHtml(balanceResult.reason.message) : ' — no current term is configured yet.'}</div>`
    : `
      ${(balance.reminders || []).map(r => `<div class="notice" style="margin-bottom:16px;"><strong>Reminder from the school office, ${fmtDate(r.created_at)}:</strong> ${escapeHtml(r.message)}</div>`).join('')}
      <div class="grid grid-2" style="margin-bottom:16px;">
        <div class="card"><span class="tag">Required this term</span><h3 style="margin:0">${fmtMoney(balance.totalRequired)}</h3></div>
        <div class="card"><span class="tag">Paid</span><h3 style="margin:0">${fmtMoney(balance.totalPaid)}</h3></div>
      </div>
      <table class="feetable">
        <thead><tr><th>Date</th><th>Reference</th><th>Amount</th></tr></thead>
        <tbody>${balance.payments.length ? balance.payments.map(p => `<tr><td>${fmtDate(p.paid_on)}</td><td>${escapeHtml(p.reference || '—')}</td><td>${fmtMoney(p.amount)}</td></tr>`).join('') : '<tr><td colspan="3">No payments recorded yet.</td></tr>'}</tbody>
      </table>`;

  const marksHtml = marks.length ? `
    <table class="feetable">
      <thead><tr><th>Subject</th><th>Assessment</th><th>Score</th><th>Grade</th><th>Teacher Comment</th></tr></thead>
      <tbody>${marks.map(m => `<tr><td>${escapeHtml(m.subject_name)}</td><td>${escapeHtml(m.assessment_name)}</td><td>${m.marks_obtained}/${m.max_marks}</td><td>${levelPill(m.grade)}</td><td>${escapeHtml(m.teacher_comment || '—')}</td></tr>`).join('')}</tbody>
    </table>` : `<div class="empty-state">No approved results yet. Results appear here once the Head Teacher approves them.</div>`;

  const attHtml = !att
    ? `<div class="empty-state">Attendance unavailable: ${escapeHtml(attResult.reason?.message || 'unknown error')}</div>`
    : `
      <div class="grid grid-4">
        <div class="card"><span class="tag">Present</span><h3 style="margin:0">${att.present} days</h3></div>
        <div class="card"><span class="tag">Absent</span><h3 style="margin:0">${att.absent} days</h3></div>
        <div class="card"><span class="tag">Late</span><h3 style="margin:0">${att.late} days</h3></div>
        <div class="card"><span class="tag">Rate</span><h3 style="margin:0">${att.attendanceRate != null ? att.attendanceRate + '%' : '—'}</h3></div>
      </div>`;

  detailEl.innerHTML = `
    <div class="copybook" style="margin-bottom:8px;">
      <span class="eyebrow">Full detail</span>
      <h3 style="margin-top:4px;">${escapeHtml(studentName)}</h3>
      <a class="btn ghost small" href="/api/reports/students/${studentId}/results.pdf" download>Download results (PDF)</a>
    </div>
    <h4 style="margin-top:24px;">Fees</h4>
    ${feesHtml}
    <h4 style="margin-top:28px;">Academic Performance</h4>
    ${marksHtml}
    <h4 style="margin-top:28px;">Attendance</h4>
    ${attHtml}
  `;
}

/* ===================== TEACHER ===================== */

async function renderTeacherPanel() {
  const isSenior = CURRENT_USER.role === 'senior_teacher';
  const isHeadOrDeputy = ['head_teacher', 'deputy_head_teacher'].includes(CURRENT_USER.role);
  const panelEyebrow = isSenior ? 'Senior Teacher Dashboard' : isHeadOrDeputy ? 'Teaching View' : 'Teacher Dashboard';
  const navItems = [
    { id: 'overview', label: 'Dashboard' },
    { id: 'timetable', label: 'My Timetable' },
  ];
  if (isSenior) navItems.push({ id: 'manage-timetable', label: 'Manage Timetable' }, { id: 'assign-teachers', label: 'Assign Subject Teachers' });
  navItems.push(
    { id: 'classes', label: 'My Classes' },
    { id: 'register', label: 'Register Student/Parent' },
    { id: 'assessments', label: 'Marks & Assessments' },
    { id: 'import-marks', label: 'Import Marks' },
    { id: 'attendance', label: 'Attendance' },
    { id: 'announcements', label: 'Announcements' },
    { id: 'messages', label: 'Messages' },
  );
  setNav(navItems);
  const root = document.querySelector('#panel-root');

  let assignments, myClasses, timetable;
  try {
    [{ assignments }, { classes: myClasses }, { slots: timetable }] = await Promise.all([
      apiRequest(`/classes/teachers/${CURRENT_USER.id}/assignments`),
      apiRequest('/classes/mine'),
      apiRequest('/timetable/mine'),
    ]);
  } catch (err) {
    root.innerHTML = `<div class="empty-state">Could not load your classes: ${escapeHtml(err.message)}</div>`;
    return;
  }

  const totalLearners = myClasses.reduce((sum, c) => sum + Number(c.learner_count), 0);
  // Only a class's own class teacher registers learners/parents and gets that class's downloads.
  const ctClasses = myClasses.filter(c => c.is_class_teacher);
  if (ctClasses.length) {
    navItems.splice(navItems.findIndex(n => n.id === 'register') + 1, 0, { id: 'downloads', label: 'Class Downloads' });
    setNav(navItems);
  }

  root.innerHTML = `
    <section id="overview" class="section-block active-section">
      <div class="dash-top">
        <div><span class="eyebrow">${panelEyebrow}</span><h1>Welcome, ${escapeHtml(CURRENT_USER.full_name)}</h1></div>
      </div>
      ${renderNextClassBanner(timetable)}
      <div class="grid grid-4">
        <div class="copybook"><span class="num">${myClasses.length}</span><span class="label">Assigned classes</span></div>
        <div class="copybook"><span class="num">${assignments.length}</span><span class="label">Class-subject assignments</span></div>
        <div class="copybook"><span class="num">${totalLearners}</span><span class="label">Learners across classes</span></div>
        <div class="copybook" id="pending-stat"><span class="num">…</span><span class="label">Assessments awaiting approval</span></div>
      </div>
    </section>

    <section id="timetable" class="section-block">
      <h2>My Timetable</h2>
      <div id="timetable-grid">${renderTimetableGrid(timetable)}</div>
    </section>

    ${isSenior ? `
    <section id="manage-timetable" class="section-block">
      <h2>Add a Timetable Slot</h2>
      <div id="add-timetable-wrap-senior"></div>
      <h2 style="margin-top:36px;">Full School Timetable</h2>
      <div id="timetable-content-senior"><div class="loading">Loading…</div></div>
    </section>

    <section id="assign-teachers" class="section-block">
      <h2>Assign Teacher to a Subject</h2>
      <p style="max-width:68ch;color:var(--ink-soft);">Choosing who teaches each subject in each class is your job. A teacher can teach <strong>several subjects in the same class</strong> and <strong>in different classes</strong>; just add one line for each. This is separate from being a <strong>class teacher</strong>, which the head teacher decides (one class per teacher).</p>
      <div id="assign-subject-wrap"></div>
      <h2 style="margin-top:36px;">Current Assignments — change or remove</h2>
      <div id="assignments-content"><div class="loading">Loading…</div></div>
    </section>` : ''}

    <section id="classes" class="section-block">
      <h2>My Classes &amp; Subjects</h2>
      <p style="max-width:66ch;color:var(--ink-soft);">Your job in each class. The <strong>class teacher</strong> looks after the class itself: registering learners, the roster, parents. A <strong>subject teacher</strong> teaches particular subjects and sets and marks their assessments. You can be class teacher of one class, and a subject teacher in as many classes as you are given.</p>
      <div class="table-scroll"><table class="feetable">
        <thead><tr><th>Class</th><th>Your job</th><th>Learners</th></tr></thead>
        <tbody>${myClasses.map(c => `<tr>
          <td><strong>${escapeHtml(c.name)}</strong></td>
          <td>${c.is_class_teacher ? '<span class="pill green">Class teacher</span> ' : ''}${c.subjects.length ? `<span class="pill yellow">Subject teacher</span> <span style="font-size:.9rem;">${c.subjects.map(escapeHtml).join(', ')}</span>` : ''}</td>
          <td>${c.learner_count}</td></tr>`).join('') || '<tr><td colspan="3">You have not been given a class yet. The head teacher chooses class teachers, and the senior teacher assigns subject teachers.</td></tr>'}</tbody>
      </table></div>
    </section>

    <section id="register" class="section-block">
      <h2>Register a New Student</h2>
      <p style="max-width:62ch;color:var(--ink-soft);">Only a class's class teacher can register learners into it. The birth certificate entry number is required and must be unique, so a child can never be registered twice.</p>
      <div id="register-student-wrap"><div class="loading">Loading…</div></div>
      <h2 style="margin-top:36px;">Register a Parent / Guardian</h2>
      <p style="max-width:62ch;color:var(--ink-soft);">Creates a parent account linked to one of your learners and collects their email, phone number and ID number. Once a learner has a parent registered they drop off the list below, so the learners that remain are the ones still waiting for a parent. If this is the first time that email has been registered, you'll get a one-time temporary password to pass on.</p>
      <div id="register-parent-wrap"></div>
    </section>

    ${ctClasses.length ? `
    <section id="downloads" class="section-block">
      <h2>Class Downloads</h2>
      <div id="downloads-wrap"><div class="loading">Loading…</div></div>
    </section>` : ''}

    <section id="assessments" class="section-block">
      <h2>Marks &amp; Assessments</h2>
      <div id="assessment-form-wrap"></div>
      <div id="assessments-list"><div class="loading">Loading…</div></div>
      <div id="marks-editor"></div>
    </section>

    <section id="import-marks" class="section-block">
      <h2>Import Marks</h2>
      <p style="max-width:68ch;color:var(--ink-soft);">Upload a class's marks from a spreadsheet instead of typing them in. A subject a learner did not do is simply skipped — only the ones done are graded and averaged.</p>
      <div id="import-marks-content"><div class="loading">Loading…</div></div>
    </section>

    <section id="attendance" class="section-block">
      <h2>Attendance</h2>
      <div id="attendance-wrap"></div>
    </section>

    <section id="messages" class="section-block">
      <h2>Messages</h2>
      <p class="msg-intro">Write to the administration and to the teachers of your class, each in their own conversation. Only you and the person you write to can read a conversation.</p>
      <div id="messages-content"><div class="loading">Loading…</div></div>
    </section>

    <section id="announcements" class="section-block">
      <h2>Class Announcements</h2>
      <div id="announcements-content"><div class="loading">Loading…</div></div>
    </section>
  `;

  if (isSenior) {
    lazy('manage-timetable', () => {
      renderAddTimetableForm('#add-timetable-wrap-senior', '#timetable-content-senior');
      loadTimetableList('#timetable-content-senior', true);
    });
    lazy('assign-teachers', () => { renderAssignSubjectForm(); loadAssignmentsOverview(); });
  }
  lazy('register', async () => {
    const regClasses = await getRegistrationClasses(ctClasses, isHeadOrDeputy);
    renderRegisterStudentForm(regClasses);
    renderRegisterParentForm(regClasses);
  });
  if (ctClasses.length) lazy('downloads', () => renderDownloadsSection(ctClasses), { always: true });
  lazy('assessments', () => { renderAssessmentForm(assignments); loadTeacherAssessments(); });
  lazy('import-marks', renderImportMarks);
  lazy('attendance', () => renderAttendancePicker(myClasses));
  lazy('announcements', () => setupTeacherAnnouncements(myClasses));
  lazy('messages', () => renderMessages('#messages-content'), { always: true });
}

// Class teachers register into their own class(es). Head/deputy head keep their school-wide
// authority, so in the teaching view they can register into any class.
async function getRegistrationClasses(ctClasses, isHeadOrDeputy) {
  if (!isHeadOrDeputy) return ctClasses;
  try { return (await apiRequest('/classes')).classes; } catch { return ctClasses; }
}

/* ---- Timetable & "next class" prompt ---- */

// Finds what a teacher should be doing right now or next, based on their weekly slots and the
// browser's current day/time. Returns { slot, when } where `when` is 'now', 'today', or the
// name of a later day this week (wrapping from Friday back to Monday).
function findNextClass(slots) {
  if (!slots.length) return null;
  const now = new Date();
  const jsDay = now.getDay(); // 0=Sun..6=Sat
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const todaySchoolDay = (jsDay >= 1 && jsDay <= 5) ? jsDay : null;

  if (todaySchoolDay) {
    const today = slots.filter(s => s.day_of_week === todaySchoolDay).sort((a, b) => toMinutes(a.start_time) - toMinutes(b.start_time));
    const inProgress = today.find(s => toMinutes(s.start_time) <= nowMin && nowMin < toMinutes(s.end_time));
    if (inProgress) return { slot: inProgress, when: 'now' };
    const later = today.find(s => toMinutes(s.start_time) > nowMin);
    if (later) return { slot: later, when: 'today' };
  }

  const startDay = todaySchoolDay || 5; // weekend: count forward from Friday so we land on Monday first
  for (let step = 1; step <= 5; step++) {
    const day = ((startDay - 1 + step) % 5) + 1;
    const daySlots = slots.filter(s => s.day_of_week === day).sort((a, b) => toMinutes(a.start_time) - toMinutes(b.start_time));
    if (daySlots.length) return { slot: daySlots[0], when: DAY_NAMES[day] };
  }
  return null;
}

function renderNextClassBanner(slots) {
  const result = findNextClass(slots);
  if (!result) {
    return `<div class="empty-state">No timetable has been set up for you yet — ask the head teacher to add your weekly schedule.</div>`;
  }
  const { slot, when } = result;
  const label = when === 'now' ? "Happening now" : when === 'today' ? 'Next up today' : `Next up — ${when}`;
  return `
    <div class="next-class-banner">
      <div>
        <div class="label">${label}</div>
        <h3>${escapeHtml(slot.subject_name)} — ${escapeHtml(slot.class_name)}</h3>
      </div>
      <div class="label">${slot.start_time.slice(0, 5)} – ${slot.end_time.slice(0, 5)}</div>
    </div>`;
}

function renderTimetableGrid(slots) {
  if (!slots.length) return `<div class="empty-state">No timetable has been set up for you yet.</div>`;
  return `<div class="timetable-grid">${[1, 2, 3, 4, 5].map(day => `
    <div class="timetable-day">
      <h4>${DAY_NAMES[day]}</h4>
      ${slots.filter(s => s.day_of_week === day).sort((a, b) => toMinutes(a.start_time) - toMinutes(b.start_time)).map(s => `
        <div class="timetable-slot">
          <div>${escapeHtml(s.subject_name)}</div>
          <div class="t">${escapeHtml(s.class_name)} · ${s.start_time.slice(0, 5)}–${s.end_time.slice(0, 5)}</div>
        </div>`).join('') || '<p class="empty-state" style="padding:4px 0;">Free</p>'}
    </div>`).join('')}</div>`;
}

/* ---- Register a new student ---- */

// The application an admin is currently admitting from the Enquiries inbox (null = a plain registration).
let ADMIT_FROM = null;

// "Grade 5" / "grade 5" / "5" -> the class whose grade level is Grade 5, so the class is suggested (an
// admin can still change it). Pre-primary ("PP1") is kept apart from Grade 1.
function normaliseGrade(text) {
  const t = String(text || '').trim().toUpperCase();
  const pp = t.match(/^PP\s*(\d)/);
  if (pp) return 'PP' + pp[1];
  const g = t.match(/(\d+)/);
  return g ? 'G' + g[1] : null;
}
function suggestClassFor(gradeText, classes) {
  const want = normaliseGrade(gradeText);
  return want ? (classes.find(c => normaliseGrade(c.grade_level) === want) || null) : null;
}

// opts.admin = true is the head teacher / deputy / admin version: any class can be chosen (none is
// pre-selected, so a learner can't land in the wrong class by default) and an application can be admitted.
function renderRegisterStudentForm(myClasses, { wrapSel = '#register-student-wrap', admin = false } = {}) {
  const wrap = document.querySelector(wrapSel);
  if (!myClasses.length) {
    wrap.innerHTML = admin
      ? `<div class="empty-state">No classes exist yet. Create one under Classes &amp; Fees first.</div>`
      : `<div class="empty-state">You are not the class teacher of any class yet, so you can't register learners. Ask the head teacher to assign you as a class teacher.</div>`;
    return;
  }
  const from = admin ? ADMIT_FROM : null;
  const suggested = from ? suggestClassFor(from.grade_applied, myClasses) : null;
  const classOptions = admin
    ? `<option value="">Choose a class…</option>` + myClasses.map(c =>
        `<option value="${c.id}"${suggested && suggested.id === c.id ? ' selected' : ''}>${escapeHtml(c.name)} — ${c.class_teacher_name ? escapeHtml(c.class_teacher_name) : 'no class teacher yet'}</option>`).join('')
    : myClasses.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  wrap.innerHTML = `
    ${from ? `<div class="notice" id="admit-banner" style="margin-bottom:14px;">
      Admitting an application: <strong>${escapeHtml(from.child_name)}</strong> (applied for ${escapeHtml(from.grade_applied)}) — guardian
      ${escapeHtml(from.guardian_name)}, ${escapeHtml(from.phone)}. Fill in the admission number and birth certificate entry number, check the class, then register.
      <a href="#" id="admit-cancel" style="margin-left:8px;">Cancel</a></div>` : ''}
    <form id="student-form" class="inline-form">
      <div class="form-field"><label>Class</label>
        <select id="rs-class"${admin ? ' required' : ''}>${classOptions}</select>
      </div>
      <div class="form-field"><label>Admission number</label><input id="rs-admno" required></div>
      <div class="form-field" style="min-width:200px;"><label>Full name</label><input id="rs-name" required value="${from ? escapeHtml(from.child_name) : ''}"></div>
      <div class="form-field"><label>Gender</label>
        <select id="rs-gender"><option value="">—</option><option value="female">Female</option><option value="male">Male</option></select>
      </div>
      <div class="form-field"><label>Date of birth</label><input id="rs-dob" type="date"></div>
      <div class="form-field"><label>Birth cert. entry no.</label><input id="rs-bcert" required placeholder="Required, unique"></div>
      <button class="btn sun small" type="submit">${from ? 'Admit &amp; Register Student' : 'Register Student'}</button>
    </form>
    <p id="student-form-status" style="display:none;font-family:var(--mono);font-size:.8rem;margin-top:6px;"></p>`;

  document.querySelector('#admit-cancel')?.addEventListener('click', (e) => {
    e.preventDefault();
    ADMIT_FROM = null;
    renderRegisterStudentForm(myClasses, { wrapSel, admin });
  });

  document.querySelector('#student-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const status = document.querySelector('#student-form-status');
    try {
      const { student } = await apiRequest('/students', { method: 'POST', body: {
        classId: Number(document.querySelector('#rs-class').value),
        admissionNumber: document.querySelector('#rs-admno').value.trim(),
        fullName: document.querySelector('#rs-name').value.trim(),
        gender: document.querySelector('#rs-gender').value || undefined,
        dateOfBirth: document.querySelector('#rs-dob').value || undefined,
        birthCertificateNo: document.querySelector('#rs-bcert').value.trim(),
        admissionEnquiryId: from ? from.id : undefined,
      }});
      toast(from ? `${student.full_name} admitted.` : `${student.full_name} registered.`);
      const message = from
        ? `Admitted — admission number ${student.admission_number}. The application is now marked admitted. Add their parent/guardian below (details from the application are filled in).`
        : `Registered — admission number ${student.admission_number}. You can now add their parent/guardian below.`;
      if (admin) {
        // A fresh, empty form (reset() would bring back the pre-filled applicant's name and class).
        ADMIT_FROM = null;
        renderRegisterStudentForm(myClasses, { wrapSel, admin });
        const done = document.querySelector('#student-form-status');
        done.style.display = 'block';
        done.textContent = message;
        await prepareParentFor(student, from);
        refreshPendingParents();
      } else {
        e.target.reset();
        status.style.display = 'block';
        status.textContent = message;
        refreshStudentPickers();
      }
    } catch (err) { toast(err.code === 'DUPLICATE_BIRTH_CERT' || err.code === 'DUPLICATE_ADMISSION_NUMBER' ? err.message : formatApiError(err), true); }
  });
}

/* ---- Register a parent/guardian for one of the teacher's own students ---- */

function renderRegisterParentForm(myClasses, { wrapSel = '#register-parent-wrap', admin = false } = {}) {
  const wrap = document.querySelector(wrapSel);
  if (!myClasses.length) {
    wrap.innerHTML = `<div class="empty-state">${admin ? 'No classes exist yet.' : 'Only a class teacher can register parents for their class.'}</div>`;
    return;
  }
  wrap.innerHTML = `
    <form id="parent-form" class="inline-form">
      <div class="form-field"><label>Class</label>
        <select id="rp-class">${myClasses.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select>
      </div>
      <div class="form-field" style="min-width:200px;"><label>Student (no parent yet)</label><select id="rp-student"><option>Loading…</option></select></div>
      <div class="form-field"><label>Relationship</label>
        <select id="rp-relationship"><option value="mother">Mother</option><option value="father">Father</option><option value="guardian">Guardian</option><option value="grandmother">Grandmother</option><option value="grandfather">Grandfather</option><option value="aunt">Aunt</option><option value="uncle">Uncle</option><option value="sibling">Brother / sister</option><option value="other">Other</option></select>
      </div>
      <div class="form-field" style="min-width:180px;"><label>Parent/guardian full name</label><input id="rp-name" required></div>
      <div class="form-field" style="min-width:200px;"><label>Email</label><input id="rp-email" type="email" required></div>
      <div class="form-field"><label>Phone</label><input id="rp-phone" type="tel" required></div>
      <div class="form-field"><label>ID number</label><input id="rp-idnumber" placeholder="Optional"></div>
      <button class="btn sun small" type="submit">Register Parent/Guardian</button>
    </form>
    <label style="display:block;margin-top:8px;font-size:.85rem;color:var(--ink-soft);"><input type="checkbox" id="rp-include-all"> Also show learners who already have a parent (to add a second guardian)</label>
    <p id="parent-form-status" style="display:none;font-family:var(--mono);font-size:.82rem;margin-top:10px;"></p>`;

  const classSelect = document.querySelector('#rp-class');
  classSelect.addEventListener('change', () => refreshStudentPickers());
  document.querySelector('#rp-include-all').addEventListener('change', () => refreshStudentPickers());
  refreshStudentPickers();

  document.querySelector('#parent-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentSelect = document.querySelector('#rp-student');
    if (!studentSelect.value) { toast('Choose a learner first.', true); return; }
    const status = document.querySelector('#parent-form-status');
    try {
      const result = await apiRequest('/parents/register', { method: 'POST', body: {
        fullName: document.querySelector('#rp-name').value.trim(),
        email: document.querySelector('#rp-email').value.trim(),
        phone: document.querySelector('#rp-phone').value.trim(),
        idNumber: document.querySelector('#rp-idnumber').value.trim() || undefined,
        studentId: studentSelect.value,
        relationship: document.querySelector('#rp-relationship').value,
      }});
      e.target.reset();
      status.style.display = 'block';
      status.innerHTML = result.temporaryPassword
        ? `Parent account created for <strong>${escapeHtml(result.parent.email)}</strong>. One-time temporary password: <strong>${escapeHtml(result.temporaryPassword)}</strong> — share this with them; they'll be asked to set their own on first login.`
        : `Linked to the existing parent account for <strong>${escapeHtml(result.parent.email)}</strong> (they can already log in).`;
      toast('Parent/guardian registered.');
      refreshStudentPickers(); // the child now has a parent, so they leave the "not yet registered" list
      refreshPendingParents();
    } catch (err) { toast(formatApiError(err), true); }
  });
}

// After a learner is registered (admin screen): point the parent form at them, pre-filling the
// guardian's name and phone when they came from an admission application.
async function prepareParentFor(student, application) {
  const classSelect = document.querySelector('#rp-class');
  if (!classSelect) return;
  classSelect.value = String(student.class_id);
  await refreshStudentPickers();
  const studentSelect = document.querySelector('#rp-student');
  if (studentSelect) studentSelect.value = student.id;
  if (application) {
    document.querySelector('#rp-name').value = application.guardian_name;
    document.querySelector('#rp-phone').value = application.phone;
  }
  document.querySelector('#rp-email')?.focus();
}

// Admin screen: every learner in the school who still has no parent/guardian, so none gets forgotten.
async function refreshPendingParents() {
  const el = document.querySelector('#admit-pending');
  if (!el) return;
  try {
    const { students } = await apiRequest('/students?unassignedParent=true');
    el.innerHTML = students.length ? `<div class="table-scroll"><table class="feetable compact">
      <thead><tr><th>Learner</th><th>Adm. no.</th><th>Class</th><th></th></tr></thead>
      <tbody>${students.map(st => `<tr><td>${escapeHtml(st.full_name)}</td><td class="nw">${escapeHtml(st.admission_number)}</td>
        <td>${escapeHtml(st.class_name || '—')}</td>
        <td><button class="btn ghost small pending-add" type="button" data-id="${st.id}" data-class="${st.class_id || ''}">Add parent</button></td></tr>`).join('')}</tbody>
    </table></div>` : '<div class="empty-state">Every learner has a parent or guardian registered.</div>';
    el.querySelectorAll('.pending-add').forEach(b => b.addEventListener('click', async () => {
      if (!b.dataset.class) { toast('This learner has no class yet.', true); return; }
      await prepareParentFor({ id: b.dataset.id, class_id: Number(b.dataset.class) }, null);
      document.querySelector('#admit-parent-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
  } catch (err) { el.innerHTML = `<div class="empty-state">Could not load: ${escapeHtml(err.message)}</div>`; }
}

// The admin's Admissions & Registration screen: the same two forms the class teachers use, but able
// to place a learner in ANY class.
async function renderAdmissions() {
  let classes;
  try { ({ classes } = await apiRequest('/classes')); } catch (err) {
    document.querySelector('#admit-student-wrap').innerHTML = `<div class="empty-state">Could not load classes: ${escapeHtml(err.message)}</div>`;
    return;
  }
  renderRegisterStudentForm(classes, { wrapSel: '#admit-student-wrap', admin: true });
  renderRegisterParentForm(classes, { wrapSel: '#admit-parent-wrap', admin: true });
  refreshPendingParents();
}

// "Admit" button in the Enquiries inbox: open the registration form with the application filled in.
function startAdmission(application) {
  ADMIT_FROM = application;
  const alreadyLoaded = LAZY_DONE.has('admissions');
  document.querySelector('#nav-list a[data-target="admissions"]').click();
  if (alreadyLoaded) renderAdmissions();   // first visit renders it via the nav's own loader
}

// Shared by both registration forms: populate the student <select> from whichever class is
// currently chosen in the parent-registration form's class picker.
async function refreshStudentPickers() {
  const classSelect = document.querySelector('#rp-class');
  const studentSelect = document.querySelector('#rp-student');
  if (!classSelect || !studentSelect) return;
  const includeAll = document.querySelector('#rp-include-all')?.checked;
  studentSelect.innerHTML = '<option>Loading…</option>';
  try {
    const { students } = await apiRequest(`/students?classId=${classSelect.value}${includeAll ? '' : '&unassignedParent=true'}`);
    studentSelect.innerHTML = students.length
      ? students.map(s => `<option value="${s.id}">${escapeHtml(s.full_name)} (${escapeHtml(s.admission_number)})</option>`).join('')
      : `<option value="">${includeAll ? 'No learners in this class yet' : 'Every learner here already has a parent'}</option>`;
  } catch { studentSelect.innerHTML = '<option value="">Could not load</option>'; }
}

function renderAssessmentForm(assignments) {
  const wrap = document.querySelector('#assessment-form-wrap');
  if (!CURRENT_TERM) {
    wrap.innerHTML = `<div class="empty-state">No current term is configured — an admin needs to set one before assessments can be created.</div>`;
    return;
  }
  if (!assignments.length) {
    wrap.innerHTML = `<div class="empty-state">You have no class/subject assignments yet — contact the school office.</div>`;
    return;
  }
  const classes = [...new Map(assignments.map(a => [a.class_id, a.class_name])).entries()];
  wrap.innerHTML = `
    <form id="assessment-form" class="inline-form">
      <div class="form-field"><label>Class</label>
        <select id="af-class">${classes.map(([id, name]) => `<option value="${id}">${escapeHtml(name)}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>Subject</label><select id="af-subject"></select></div>
      <div class="form-field" style="min-width:200px;"><label>Assessment name</label><input id="af-name" placeholder="e.g. CAT 1, Term 2" required></div>
      <div class="form-field" style="min-width:100px;"><label>Max marks</label><input id="af-max" type="number" value="100" min="1"></div>
      <button class="btn sun small" type="submit">Create Assessment</button>
    </form>`;

  const subjectSelect = document.querySelector('#af-subject');
  const classSelect = document.querySelector('#af-class');
  function refreshSubjects() {
    const opts = assignments.filter(a => String(a.class_id) === classSelect.value);
    subjectSelect.innerHTML = opts.map(a => `<option value="${a.subject_id}">${escapeHtml(a.subject_name)}</option>`).join('');
  }
  classSelect.addEventListener('change', refreshSubjects);
  refreshSubjects();

  document.querySelector('#assessment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/assessments', { method: 'POST', body: {
        classId: Number(classSelect.value), subjectId: Number(subjectSelect.value), termId: CURRENT_TERM.id,
        name: document.querySelector('#af-name').value.trim(), maxMarks: Number(document.querySelector('#af-max').value) || 100,
      }});
      toast('Assessment created.');
      document.querySelector('#af-name').value = '';
      loadTeacherAssessments();
    } catch (err) { toast(formatApiError(err), true); }
  });
}

async function loadTeacherAssessments() {
  const el = document.querySelector('#assessments-list');
  try {
    const { assessments } = await apiRequest('/assessments');
    const pendingStat = document.querySelector('#pending-stat .num');
    if (pendingStat) pendingStat.textContent = assessments.filter(a => a.status === 'submitted').length;
    el.innerHTML = assessments.length ? `
      <table class="feetable">
        <thead><tr><th>Class</th><th>Subject</th><th>Assessment</th><th>Status</th><th></th></tr></thead>
        <tbody>${assessments.map(a => `
          <tr>
            <td>${escapeHtml(a.class_name)}</td><td>${escapeHtml(a.subject_name)}</td><td>${escapeHtml(a.name)}</td>
            <td>${gradePill(a.status)}</td>
            <td><button class="btn small ghost open-marks" data-id="${a.id}">${['draft', 'rejected'].includes(a.status) ? 'Enter Marks' : 'View Marks'}</button></td>
          </tr>`).join('')}</tbody>
      </table>` : `<div class="empty-state">No assessments yet — create one above.</div>`;
    el.querySelectorAll('.open-marks').forEach(btn => btn.addEventListener('click', () => openMarksEditor(btn.dataset.id)));
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load assessments: ${escapeHtml(err.message)}</div>`;
  }
}

async function openMarksEditor(assessmentId) {
  const el = document.querySelector('#marks-editor');
  el.innerHTML = '<div class="loading">Loading markbook…</div>';
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });

  let assessment, students, existingMarks;
  try {
    ({ assessment } = await apiRequest(`/assessments/${assessmentId}`));
    ({ students } = await apiRequest(`/students?classId=${assessment.class_id}`));
    ({ marks: existingMarks } = await apiRequest(`/assessments/${assessmentId}/marks`));
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load markbook: ${escapeHtml(err.message)}</div>`;
    return;
  }

  const marksByStudent = new Map(existingMarks.map(m => [m.student_id, m]));
  const editable = ['draft', 'rejected'].includes(assessment.status);

  el.innerHTML = `
    <div class="copybook" style="margin-top:20px;">
      <span class="eyebrow">${escapeHtml(assessment.class_name)} · ${escapeHtml(assessment.subject_name)}</span>
      <h3>${escapeHtml(assessment.name)} ${gradePill(assessment.status)}</h3>
      ${assessment.review_comment ? `<p style="font-family:var(--mono);font-size:.8rem;">Admin comment: ${escapeHtml(assessment.review_comment)}</p>` : ''}
      <table class="feetable" style="margin-top:10px;">
        <thead><tr><th>Learner</th><th>Marks (/${assessment.max_marks})</th><th>%</th><th>Grade</th></tr></thead>
        <tbody>
          ${students.map(s => {
            const existing = marksByStudent.get(s.id);
            return `<tr>
              <td>${escapeHtml(s.full_name)}</td>
              <td>${editable
                ? `<input class="marks-input" type="number" min="0" max="${assessment.max_marks}" data-student="${s.id}" value="${existing ? existing.marks_obtained : ''}">`
                : (existing ? existing.marks_obtained : '—')}</td>
              <td class="pct-cell" data-student="${s.id}">${existing ? existing.percentage : '—'}</td>
              <td class="grade-cell" data-student="${s.id}">${existing ? levelPill(existing.grade) : '—'}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
      ${editable ? `
        <div style="margin-top:16px;display:flex;gap:10px;">
          <button class="btn ghost small" id="save-marks-btn">Save Marks</button>
          <button class="btn sun small" id="submit-assessment-btn">Submit for Approval</button>
        </div>` : ''}
    </div>`;

  if (editable) {
    // Live preview of the CBC level while typing (the server still computes the real, saved grade).
    getGradingScale().then(scale => {
      document.querySelectorAll('#marks-editor .marks-input').forEach(inp => inp.addEventListener('input', () => {
        const pctCell = document.querySelector(`.pct-cell[data-student="${inp.dataset.student}"]`);
        const gradeCell = document.querySelector(`.grade-cell[data-student="${inp.dataset.student}"]`);
        const v = inp.value === '' ? NaN : Number(inp.value);
        const pct = Math.round((v / Number(assessment.max_marks)) * 10000) / 100;
        if (Number.isNaN(pct) || pct < 0 || pct > 100) { pctCell.textContent = '—'; gradeCell.textContent = '—'; return; }
        pctCell.textContent = pct;
        gradeCell.innerHTML = levelPill(bandFor(pct, scale)?.grade);
      }));
    }).catch(() => { /* preview is a convenience; saving still works */ });
    document.querySelector('#save-marks-btn').addEventListener('click', () => saveMarks(assessmentId));
    document.querySelector('#submit-assessment-btn').addEventListener('click', async () => {
      try {
        await saveMarks(assessmentId, true);
        await apiRequest(`/assessments/${assessmentId}/submit`, { method: 'POST' });
        toast('Submitted for approval.');
        loadTeacherAssessments();
        openMarksEditor(assessmentId);
      } catch (err) { toast(formatApiError(err), true); }
    });
  }
}

async function saveMarks(assessmentId, silent = false) {
  const inputs = document.querySelectorAll('#marks-editor .marks-input');
  const marks = [...inputs].filter(i => i.value !== '').map(i => ({ studentId: i.dataset.student, marksObtained: Number(i.value) }));
  if (!marks.length) throw new Error('Enter at least one mark first.');
  await apiRequest(`/assessments/${assessmentId}/marks`, { method: 'POST', body: { marks } });
  if (!silent) { toast('Marks saved.'); openMarksEditor(assessmentId); loadTeacherAssessments(); }
}

function renderAttendancePicker(myClasses) {
  const wrap = document.querySelector('#attendance-wrap');
  if (!myClasses.length) { wrap.innerHTML = `<div class="empty-state">No assigned classes yet.</div>`; return; }
  const today = new Date().toISOString().slice(0, 10);
  wrap.innerHTML = `
    <div class="inline-form">
      <div class="form-field"><label>Class</label>
        <select id="att-class">${myClasses.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>Date</label><input id="att-date" type="date" value="${today}" max="${today}"></div>
      <button class="btn ghost small" id="att-load-btn" type="button">Load Roster</button>
    </div>
    <div id="attendance-roster"></div>`;
  document.querySelector('#att-load-btn').addEventListener('click', loadAttendanceRoster);
  loadAttendanceRoster();
}

async function loadAttendanceRoster() {
  const classId = document.querySelector('#att-class').value;
  const date = document.querySelector('#att-date').value;
  const el = document.querySelector('#attendance-roster');
  el.innerHTML = '<div class="loading">Loading roster…</div>';

  let students, existing;
  try {
    ({ students } = await apiRequest(`/students?classId=${classId}`));
    ({ attendance: existing } = await apiRequest(`/attendance/class/${classId}/date/${date}`));
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load roster: ${escapeHtml(err.message)}</div>`;
    return;
  }
  if (!students.length) { el.innerHTML = `<div class="empty-state">No learners in this class yet.</div>`; return; }
  const byStudent = new Map(existing.map(a => [a.student_id, a]));

  el.innerHTML = `
    <table class="feetable" style="margin-top:14px;">
      <thead><tr><th>Learner</th><th>Status</th><th>Remark</th></tr></thead>
      <tbody>${students.map(s => {
        const cur = byStudent.get(s.id);
        return `<tr>
          <td>${escapeHtml(s.full_name)}</td>
          <td><select class="att-select" data-student="${s.id}">
            ${['present', 'late', 'absent'].map(st => `<option value="${st}" ${cur?.status === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select></td>
          <td><input class="att-select" style="width:100%" data-remark="${s.id}" value="${escapeHtml(cur?.remark || '')}" placeholder="optional"></td>
        </tr>`;
      }).join('')}</tbody>
    </table>
    <button class="btn sun small" id="save-attendance-btn" style="margin-top:14px;">Save Attendance</button>`;

  document.querySelector('#save-attendance-btn').addEventListener('click', async () => {
    const records = students.map(s => ({
      studentId: s.id,
      status: document.querySelector(`select[data-student="${s.id}"]`).value,
      remark: document.querySelector(`input[data-remark="${s.id}"]`).value || undefined,
    }));
    try {
      await apiRequest('/attendance', { method: 'POST', body: { classId: Number(classId), date, records } });
      toast('Attendance saved.');
    } catch (err) { toast(formatApiError(err), true); }
  });
}

async function setupTeacherAnnouncements(myClasses) {
  const formHtml = myClasses.length ? `
    <form id="ann-form" class="inline-form" style="margin-bottom:24px;">
      <div class="form-field"><label>Class</label>
        <select id="ann-class">${myClasses.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>Type</label>
        <select id="ann-type"><option value="announcement">Announcement</option><option value="activity">Activity</option><option value="event">Event</option></select>
      </div>
      <div class="form-field" style="min-width:200px;"><label>Title</label><input id="ann-title" required></div>
      <div class="form-field" style="min-width:240px;"><label>Details</label><input id="ann-body" required></div>
      <button class="btn sun small" type="submit">Post</button>
    </form>` : '';

  await loadAnnouncements('#announcements-content', formHtml);
  const form = document.querySelector('#ann-form');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/announcements', { method: 'POST', body: {
        type: document.querySelector('#ann-type').value,
        title: document.querySelector('#ann-title').value.trim(),
        body: document.querySelector('#ann-body').value.trim(),
        classId: Number(document.querySelector('#ann-class').value),
      }});
      toast('Announcement posted.');
      setupTeacherAnnouncements(myClasses);
    } catch (err) { toast(formatApiError(err), true); }
  });
}

/* ===================== ADMIN / FINANCE ===================== */

async function renderAdminPanel() {
  setNav([
    { id: 'overview', label: 'Dashboard' },
    { id: 'approvals', label: 'Result Approvals' },
    { id: 'users', label: 'Users' },
    { id: 'deleted-users', label: 'Deleted Users' },
    { id: 'classes', label: 'Classes & Fees' },
    { id: 'cashbook', label: 'Cash Book' },
    { id: 'teaching', label: 'Subjects & Teachers' },
    { id: 'students-by-class', label: 'Students by Class' },
    { id: 'enquiries', label: 'Enquiries' },
    { id: 'admissions', label: 'Admissions & Registration' },
    { id: 'import', label: 'Import Learners' },
    { id: 'import-marks', label: 'Import Marks' },
    { id: 'data', label: 'Data & Downloads' },
    { id: 'timetable', label: 'Timetable' },
    { id: 'announcements', label: 'Announcements' },
    { id: 'messages', label: 'Messages' },
    { id: 'school', label: 'School Profile' },
    { id: 'audit', label: 'Audit Log' },
  ]);
  const root = document.querySelector('#panel-root');
  let summary;
  try {
    summary = await apiRequest('/reports/summary');
  } catch (err) {
    root.innerHTML = `<div class="empty-state">Could not load dashboard: ${escapeHtml(err.message)}</div>`;
    return;
  }

  root.innerHTML = `
    <section id="overview" class="section-block active-section">
      <div class="dash-top">
        <div><span class="eyebrow">Administration Dashboard</span><h1>Welcome, ${escapeHtml(CURRENT_USER.full_name)}</h1></div>
        <span class="pill green">${escapeHtml(roleDisplay(CURRENT_USER.role))}</span>
      </div>
      <div class="grid grid-4" style="margin-bottom:16px;">
        <div class="copybook"><span class="num">${summary.learnerCount}</span><span class="label">Total learners</span></div>
        <div class="copybook"><span class="num">${summary.parentCount}</span><span class="label">Registered parents</span></div>
        <div class="copybook"><span class="num">${summary.teacherCount}</span><span class="label">Teaching staff</span></div>
        <div class="copybook"><span class="num">${summary.pendingApprovals}</span><span class="label">Pending result approvals</span></div>
      </div>
      ${summary.newEnquiries ? `<div class="notice" style="margin-bottom:16px;"><strong>${summary.newEnquiries}</strong> new admission application${summary.newEnquiries === 1 ? '' : 's'} / contact message${summary.newEnquiries === 1 ? '' : 's'} waiting — open <a href="#enquiries" id="goto-enquiries">Enquiries</a>.</div>` : ''}
      <div class="grid grid-4">
        <div class="copybook"><span class="num">${fmtMoney(summary.feesCollected)}</span><span class="label">Fees collected, this term</span></div>
        <div class="copybook"><span class="num">${fmtMoney(summary.feesOutstanding)}</span><span class="label">Outstanding fees</span></div>
        <div class="copybook"><span class="num">${summary.schoolWideAttendanceRate != null ? summary.schoolWideAttendanceRate + '%' : '—'}</span><span class="label">Attendance, last 30 days</span></div>
        <div class="copybook"><span class="num">${CURRENT_TERM ? escapeHtml(CURRENT_TERM.name) : '—'}</span><span class="label">Current term</span></div>
      </div>
    </section>

    <section id="approvals" class="section-block"><h2>Pending Result Approvals</h2><div id="approvals-content"><div class="loading">Loading…</div></div></section>
    <section id="users" class="section-block">
      <h2>Add a Teacher or Staff Member</h2>
      <div id="add-user-wrap"></div>
      <h2 style="margin-top:36px;">Users</h2>
      <div id="users-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="deleted-users" class="section-block">
      <h2>Deleted Users</h2>
      <p style="max-width:70ch;color:var(--ink-soft);">When you delete a user, their account is closed straight away, but their details and the records they entered are kept here until you delete them permanently. <strong>Restore</strong> brings them back exactly as they were. <strong>Delete permanently</strong> erases their personal details for good; marks, attendance, payments and other school records they entered stay, shown as “Deleted user”.</p>
      <div id="deleted-users-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="classes" class="section-block">
      <h2>Create a New Class</h2>
      <div id="create-class-wrap"></div>
      <h2 style="margin-top:36px;">Assign Class Teacher</h2>
      <div id="set-class-teacher-wrap"></div>
      <h2 style="margin-top:36px;">Classes &amp; Fee Collection</h2>
      <div id="classes-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="cashbook" class="section-block">
      <h2>Cash Book</h2>
      <p style="max-width:70ch;color:var(--ink-soft);">Every payment into and out of the school's account, in date order, with the balance after each one. Fees, other income and expenses appear here automatically as the finance office records them.</p>
      <div id="cashbook-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="teaching" class="section-block">
      <h2>Add a Subject</h2>
      <p style="max-width:60ch;color:var(--ink-soft);">Add any subject the school teaches. It becomes available straight away when assigning teachers and creating assessments.</p>
      <div id="add-subject-wrap"></div>
      <h2 style="margin-top:36px;">Assign Teacher to a Subject</h2>
      <p style="max-width:68ch;color:var(--ink-soft);">Subject teachers are normally assigned by the <strong>senior teacher</strong>; you can do it here too. A teacher can teach several subjects in a class and in different classes. The class teacher (one per class, and one class per teacher) is chosen under <strong>Classes &amp; Fees</strong>.</p>
      <div id="assign-subject-wrap"></div>
      <h2 style="margin-top:36px;">Current Assignments — change or remove</h2>
      <div id="assignments-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="students-by-class" class="section-block">
      <h2>All Students, by Class</h2>
      <p style="max-width:62ch;color:var(--ink-soft);">Every class with its class teacher and learners. Open a class to see each learner with their parent/guardian details, or download the class roster as a spreadsheet.</p>
      <div id="sbc-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="enquiries" class="section-block">
      <h2>Admission Applications &amp; Contact Messages</h2>
      <p style="max-width:62ch;color:var(--ink-soft);">What visitors send through the public website's admission and contact forms lands here. Mark each one as you deal with it.</p>
      <div id="enquiries-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="admissions" class="section-block">
      <h2>Admissions &amp; Registration</h2>
      <p style="max-width:66ch;color:var(--ink-soft);">Admit a new learner into <strong>any class</strong>, then register their parent or guardian. To admit someone who applied through the website, press <strong>Admit</strong> beside their application under Enquiries and their details are filled in for you. Class teachers can still register learners into their own class.</p>
      <h3>1. Register a learner</h3>
      <div id="admit-student-wrap"><div class="loading">Loading…</div></div>
      <h3 style="margin-top:32px;">2. Register their parent / guardian</h3>
      <div id="admit-parent-wrap"></div>
      <h3 style="margin-top:32px;">Learners still waiting for a parent</h3>
      <div id="admit-pending"><div class="loading">Loading…</div></div>
    </section>
    <section id="import" class="section-block">
      <h2>Import Learners</h2>
      <p style="max-width:68ch;color:var(--ink-soft);">Add a whole class list — or the whole school — from a spreadsheet in one go. Every row is a learner with their parent or guardian: the learner goes into the class in the <strong>Grade</strong> column (classes that don't exist yet are created), the parent gets a login, and brothers and sisters who share a parent email are linked to the same parent.</p>
      <div id="import-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="import-marks" class="section-block">
      <h2>Import Marks</h2>
      <p style="max-width:68ch;color:var(--ink-soft);">Upload subject marks from a spreadsheet — one class or the whole school at once. Every mark is graded on the CBC scale, and a subject a learner did not do is simply skipped: only the ones done are graded and averaged.</p>
      <div id="import-marks-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="data" class="section-block">
      <h2>Data &amp; Downloads</h2>
      <p style="max-width:66ch;color:var(--ink-soft);">Download the school's records as Excel workbooks — everything at once, or just the parts you pick. Each part becomes its own sheet, so you can filter, sort and print in Excel or Google Sheets.</p>
      <div id="data-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="timetable" class="section-block">
      <h2>School Timetable</h2>
      <p style="max-width:60ch;color:var(--ink-soft);">Building and maintaining the timetable is the senior teacher's responsibility. This view is read-only for oversight.</p>
      <div id="timetable-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="messages" class="section-block">
      <h2>Messages</h2>
      <p class="msg-intro">Write to your <strong>class teachers</strong> and your <strong>teachers</strong> one at a time, each in their own conversation, or to a whole group at once. Only you and the person you write to can read a conversation.</p>
      <div id="messages-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="announcements" class="section-block"><h2>Announcements &amp; Activities</h2><div id="announcements-content"><div class="loading">Loading…</div></div></section>
    <section id="school" class="section-block">
      <h2>School Profile</h2>
      <p style="max-width:66ch;color:var(--ink-soft);">The school's name and contact details. They appear on the public website, the login page, this portal, and on printed results and downloads — change them here and every one of those updates.</p>
      <div id="school-content"><div class="loading">Loading…</div></div>
    </section>
    <section id="audit" class="section-block"><h2>Audit Log</h2><div id="audit-content"><div class="loading">Loading…</div></div></section>
  `;

  lazy('approvals', loadApprovals, { always: true });
  lazy('users', () => { renderAddUserForm(); loadUsersList(); });
  lazy('deleted-users', loadDeletedUsers, { always: true });
  lazy('cashbook', () => renderCashBook('#cashbook-content'), { always: true });
  lazy('classes', () => { renderCreateClassForm(); renderSetClassTeacherForm(); loadClassesAndFees(); });
  lazy('teaching', () => { renderAddSubjectForm(); renderAssignSubjectForm(); loadAssignmentsOverview(); });
  lazy('students-by-class', () => renderStudentsByClass('#sbc-content'), { always: true });
  lazy('enquiries', loadEnquiries, { always: true });
  lazy('admissions', renderAdmissions);
  lazy('import', renderImportLearners);
  lazy('import-marks', renderImportMarks);
  lazy('data', renderDataCenter);
  lazy('timetable', () => loadTimetableList('#timetable-content', false));
  lazy('announcements', setupAdminAnnouncements);
  lazy('messages', () => renderMessages('#messages-content'), { always: true });
  lazy('school', renderSchoolProfileForm);
  lazy('audit', loadAuditLog, { always: true });
  document.querySelector('#goto-enquiries')?.addEventListener('click', (e) => {
    e.preventDefault();
    document.querySelector('#nav-list a[data-target="enquiries"]')?.click();
  });
}

// ---- Website colour: the same readability rule the server applies (backend/src/services/theme.js) ----
const SP_DEFAULT_COLOR = '#1F4D3A', SP_PAPER = '#FBF7EC', SP_MIN_CONTRAST = 4.5;
function spParseHex(input) {
  let s = String(input || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map(c => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
}
const spToHex = ({ r, g, b }) => '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
function spContrast(hexA, hexB) {
  const lum = ({ r, g, b }) => { const f = v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const a = lum(spParseHex(hexA)), b = lum(spParseHex(hexB));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
function spReadableShade(hex) {
  let c = spParseHex(hex);
  for (let i = 0; i < 80 && spContrast(spToHex(c), SP_PAPER) < SP_MIN_CONTRAST; i++) c = { r: c.r * 0.94, g: c.g * 0.94, b: c.b * 0.94 };
  return spToHex(c);
}

// School Profile: the school's own name, motto and contact details (GET/PUT /api/settings/school).
// Values are set from JS rather than written into the HTML so quotes in a name can't break the markup.
async function renderSchoolProfileForm() {
  const wrap = document.querySelector('#school-content');
  let school, stored, colorPresets;
  try {
    ({ school, stored = {}, colorPresets = [] } = await apiRequest('/settings/school'));
  } catch (err) {
    wrap.innerHTML = `<div class="empty-state">Could not load the school profile: ${escapeHtml(err.message)}</div>`;
    return;
  }
  const FIELDS = [
    { key: 'name', label: 'School name', placeholder: 'e.g. Sunrise Primary School', required: true, max: 150, wide: true },
    { key: 'shortName', label: 'Short name', placeholder: 'Same as the school name', max: 80, hint: 'Shown in the portal sidebar and in download file names. Leave blank to use the full name.' },
    { key: 'motto', label: 'Motto', placeholder: 'e.g. Learning for life', max: 150 },
    { key: 'locality', label: 'Town / area', placeholder: 'e.g. Githurai', max: 80, hint: 'Used inside sentences on the public site.' },
    { key: 'location', label: 'Location line', placeholder: 'e.g. Githurai, Nairobi County', max: 150, hint: 'Shown in the website header and footer.' },
    { key: 'address', label: 'Address / directions', placeholder: 'e.g. Githurai 44, Kahawa Ward', max: 250 },
    { key: 'email', label: 'School email', placeholder: 'info@yourschool.ac.ke', max: 180, type: 'email' },
    { key: 'phone', label: 'School phone', placeholder: '+254 7XX XXX XXX', max: 40 },
    { section: 'Website colour', hint: 'The main colour of your website, the login page and this portal. Pick a suggestion or choose your own. It must be dark enough for the light text on buttons and headers to stay readable.' },
    { key: 'primaryColor', color: true },
    { section: 'Social media (shown in the website footer)', hint: 'Paste the full link or just the page name, like @yourschool. Leave a box empty to hide that one.' },
    { key: 'facebook', label: 'Facebook', placeholder: 'facebook.com/yourschool or @yourschool', max: 200 },
    { key: 'instagram', label: 'Instagram', placeholder: 'instagram.com/yourschool or @yourschool', max: 200 },
    { key: 'x', label: 'X (Twitter)', placeholder: 'x.com/yourschool or @yourschool', max: 200 },
    { key: 'youtube', label: 'YouTube', placeholder: 'youtube.com/@yourschool', max: 200 },
    { key: 'tiktok', label: 'TikTok', placeholder: 'tiktok.com/@yourschool or @yourschool', max: 200 },
    { section: 'WhatsApp numbers (shown in the website footer)', hint: 'Visitors tap the number to start a WhatsApp chat. Use a Kenyan number like 0712 345 678 or one starting with +. The label is optional, for example Office or Admissions.' },
    { key: 'whatsapp', label: 'WhatsApp number', placeholder: '0712 345 678', max: 40, whatsapp: true },
    { key: 'whatsappLabel', label: 'Label (optional)', placeholder: 'e.g. Office', max: 40 },
    { key: 'whatsapp2', label: 'Second WhatsApp number (optional)', placeholder: '0733 111 222', max: 40, whatsapp: true },
    { key: 'whatsapp2Label', label: 'Label (optional)', placeholder: 'e.g. Admissions', max: 40 },
  ];
  const INPUTS = FIELDS.filter(f => f.key);
  wrap.innerHTML = `
    <form id="school-form" style="max-width:720px;">
      <div class="inline-form" style="align-items:flex-start;">
        ${FIELDS.map(f => f.color ? `
          <div class="form-field sp-color">
            <label for="sp-primaryColor">Primary colour</label>
            <div class="sp-color-row">
              <input type="color" id="sp-color-picker" value="#1f4d3a" aria-label="Choose a colour">
              <input id="sp-primaryColor" class="sp-hex" type="text" maxlength="7" placeholder="#1F4D3A" autocomplete="off" spellcheck="false" aria-describedby="sp-color-msg">
              <button class="btn ghost small" type="button" id="sp-color-reset">Use the default green</button>
            </div>
            <div class="sp-swatches" role="group" aria-label="Suggested colours">
              ${colorPresets.map(c => `<button type="button" class="sp-swatch" data-color="${escapeHtml(c.value)}" title="${escapeHtml(c.name)}" aria-label="${escapeHtml(c.name)}" aria-pressed="false" style="background:${escapeHtml(c.value)}"></button>`).join('')}
            </div>
            <p class="sp-color-msg" id="sp-color-msg" role="status"></p>
            <div class="sp-mock" id="sp-mock" aria-hidden="true">
              <div class="sp-mock-nav"><b id="sp-mock-name">Your school</b><span>About</span><span>Admissions</span><span class="sp-mock-btn">Parent login</span></div>
              <div class="sp-mock-hero"><strong>Welcome to our school</strong><span class="sp-mock-cta">Enquire now</span></div>
              <div class="sp-mock-foot">Footer: gold text on the darker shade</div>
            </div>
          </div>` : f.section ? `
          <div class="sp-section"><h3>${f.section}</h3><p>${f.hint}</p></div>` : `
          <div class="form-field" style="flex:1 1 ${f.wide ? '100%' : '300px'};">
            <label for="sp-${f.key}">${f.label}${f.required ? ' *' : ''}</label>
            <input id="sp-${f.key}" type="${f.type || 'text'}" maxlength="${f.max}" placeholder="${f.placeholder}" ${f.required ? 'required minlength="2"' : ''}>
            ${f.hint ? `<small style="color:var(--ink-soft);">${f.hint}</small>` : ''}
          </div>`).join('')}
      </div>
      <div class="footer-preview">
        <h4>How the footer looks on your website</h4>
        <div class="container foot-connect" data-school-connect hidden>
          <div class="connect-row" data-school-social></div>
          <div class="connect-row" data-school-whatsapp></div>
        </div>
        <p class="fp-empty">Nothing added yet. Fill in a link or a number above and save, and it will appear here.</p>
      </div>
      <button class="btn sun" type="submit" id="school-save">Save School Profile</button>
    </form>`;
  // ---- the colour controls ----
  const colorText = document.querySelector('#sp-primaryColor');
  const colorPicker = document.querySelector('#sp-color-picker');
  const colorMsg = document.querySelector('#sp-color-msg');
  const mock = document.querySelector('#sp-mock');
  const updateColorUi = () => {
    const raw = colorText.value.trim();
    const rgb = spParseHex(raw || SP_DEFAULT_COLOR);
    document.querySelectorAll('.sp-swatch').forEach(b => {
      b.setAttribute('aria-pressed', String(!!raw && !!rgb && spToHex(rgb) === b.dataset.color.toLowerCase()));
    });
    document.querySelector('#sp-mock-name').textContent = document.querySelector('#sp-name').value.trim() || 'Your school';
    if (!rgb) { colorMsg.className = 'sp-color-msg'; colorMsg.textContent = 'Type a colour like #1F4D3A, or pick one above.'; return; }
    const hex = spToHex(rgb);
    colorPicker.value = hex;
    mock.style.setProperty('--m', hex);
    mock.style.setProperty('--md', spToHex({ r: rgb.r * 0.65, g: rgb.g * 0.65, b: rgb.b * 0.65 }));
    const ratio = spContrast(hex, SP_PAPER);
    if (!raw) { colorMsg.className = 'sp-color-msg good'; colorMsg.textContent = 'Using the default green.'; }
    else if (ratio < SP_MIN_CONTRAST) {
      colorMsg.className = 'sp-color-msg bad';
      colorMsg.innerHTML = '<span>This colour is too light: the light text on buttons and headers would be hard to read.</span><button type="button" class="btn ghost small" id="sp-color-fix">Use a darker shade</button>';
      document.querySelector('#sp-color-fix').addEventListener('click', () => { colorText.value = spReadableShade(hex).toUpperCase(); updateColorUi(); });
    } else { colorMsg.className = 'sp-color-msg good'; colorMsg.textContent = `Easy to read: contrast ${ratio.toFixed(1)} to 1.`; }
  };
  colorText.addEventListener('input', updateColorUi);
  colorText.addEventListener('change', () => { const rgb = spParseHex(colorText.value); if (rgb) colorText.value = spToHex(rgb).toUpperCase(); updateColorUi(); });
  colorPicker.addEventListener('input', () => { colorText.value = colorPicker.value.toUpperCase(); updateColorUi(); });
  document.querySelectorAll('.sp-swatch').forEach(b => b.addEventListener('click', () => { colorText.value = b.dataset.color; updateColorUi(); }));
  document.querySelector('#sp-color-reset').addEventListener('click', () => { colorText.value = ''; updateColorUi(); });
  document.querySelector('#sp-name').addEventListener('input', updateColorUi);

  // A short name that was never typed in is shown blank, so renaming the school renames it too.
  const fill = (shown, saved) => INPUTS.forEach(f => {
    let value = (f.key === 'shortName' ? saved.shortName : shown[f.key]) || '';
    if (f.whatsapp && window.schoolFormatWhatsApp) value = window.schoolFormatWhatsApp(value); // 254712345678 -> +254 712 345 678
    document.querySelector(`#sp-${f.key}`).value = value;
  });
  fill(school, stored);
  updateColorUi();
  if (window.applySchoolBranding) window.applySchoolBranding(school); // fills the footer preview

  document.querySelector('#school-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.querySelector('#school-save');
    btn.disabled = true;
    try {
      const body = {};
      INPUTS.forEach(f => { body[f.key] = document.querySelector(`#sp-${f.key}`).value.trim(); });
      const res = await apiRequest('/settings/school', { method: 'PUT', body });
      fill(res.school, res.stored || {});
      updateColorUi();
      if (window.applySchoolBranding) window.applySchoolBranding(res.school); // updates this page straight away
      toast('School profile saved.');
    } catch (err) {
      toast(formatApiError(err), true);
    } finally {
      btn.disabled = false;
    }
  });
}

function renderAddUserForm() {
  const wrap = document.querySelector('#add-user-wrap');
  wrap.innerHTML = `
    <form id="add-user-form" class="inline-form">
      <div class="form-field" style="min-width:180px;"><label>Full name</label><input id="au-name" required></div>
      <div class="form-field" style="min-width:220px;"><label>Email</label><input id="au-email" type="email" required></div>
      <div class="form-field"><label>Phone</label><input id="au-phone" type="tel"></div>
      <div class="form-field"><label>Role</label>
        <select id="au-role">
          <option value="teacher">Teacher</option>
          <option value="senior_teacher">Senior Teacher</option>
          <option value="finance_office_staff">Finance / Office Staff</option>
          <option value="deputy_head_teacher">Deputy Head Teacher</option>
          <option value="head_teacher">Head Teacher</option>
        </select>
      </div>
      <div class="form-field"><label>Temporary password</label><input id="au-password" type="text" value="${generateSuggestedPassword()}" required></div>
      <button class="btn sun small" type="submit">Add User</button>
    </form>
    <p id="add-user-status" style="display:none;font-family:var(--mono);font-size:.8rem;margin-top:8px;"></p>`;

  document.querySelector('#add-user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const status = document.querySelector('#add-user-status');
    try {
      const { user } = await apiRequest('/users', { method: 'POST', body: {
        fullName: document.querySelector('#au-name').value.trim(),
        email: document.querySelector('#au-email').value.trim(),
        phone: document.querySelector('#au-phone').value.trim() || undefined,
        role: document.querySelector('#au-role').value,
        password: document.querySelector('#au-password').value,
      }});
      toast(`${user.full_name} added as ${roleDisplay(user.role)}.`);
      status.style.display = 'block';
      status.textContent = `Give ${user.full_name} their email and this temporary password to log in — they'll be asked to change it.`;
      e.target.reset();
      document.querySelector('#au-password').value = generateSuggestedPassword();
      loadUsersList();
    } catch (err) { toast(formatApiError(err), true); }
  });
}

// A random starting password the admin can use as-is or overwrite — saves typing one for every
// new teacher, while still letting the admin set their own if they'd rather.
// Builds a random password that is GUARANTEED to satisfy the backend's strength rule (upper +
// lower + digit, 8+ chars), rather than leaving that to chance. A password drawn purely at
// random from a mixed character set has a real chance — about 1 in 5 — of landing on zero
// digits, since digits are a small fraction of the pool; picking one of each required class
// first and shuffling avoids that entirely.
function generateSuggestedPassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const pick = (set) => set[Math.floor(Math.random() * set.length)];

  const chars = [pick(upper), pick(lower), pick(digits)];
  for (let i = 0; i < 7; i++) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function loadApprovals() {
  const el = document.querySelector('#approvals-content');
  try {
    const { assessments } = await apiRequest('/assessments?status=submitted');
    el.innerHTML = assessments.length ? `
      <table class="feetable">
        <thead><tr><th>Class</th><th>Subject</th><th>Assessment</th><th>Teacher</th><th></th></tr></thead>
        <tbody>${assessments.map(a => `
          <tr>
            <td>${escapeHtml(a.class_name)}</td><td>${escapeHtml(a.subject_name)}</td><td>${escapeHtml(a.name)}</td><td>${escapeHtml(a.created_by_name)}</td>
            <td style="display:flex;gap:6px;">
              <button class="btn small sun approve-btn" data-id="${a.id}">Approve</button>
              <button class="btn small ghost reject-btn" data-id="${a.id}">Reject</button>
            </td>
          </tr>`).join('')}</tbody>
      </table>` : `<div class="empty-state">Nothing awaiting approval right now.</div>`;

    el.querySelectorAll('.approve-btn').forEach(b => b.addEventListener('click', () => reviewAssessment(b.dataset.id, 'approve')));
    el.querySelectorAll('.reject-btn').forEach(b => b.addEventListener('click', () => reviewAssessment(b.dataset.id, 'reject')));
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load approvals: ${escapeHtml(err.message)}</div>`;
  }
}

async function reviewAssessment(id, decision) {
  let comment;
  if (decision === 'reject') comment = prompt('Optional comment for the teacher explaining the rejection:') || undefined;
  try {
    await apiRequest(`/assessments/${id}/${decision}`, { method: 'POST', body: { comment } });
    toast(decision === 'approve' ? 'Assessment approved.' : 'Assessment sent back to the teacher.');
    loadApprovals();
  } catch (err) { toast(formatApiError(err), true); }
}

async function loadUsersList() {
  const el = document.querySelector('#users-content');
  try {
    const { users } = await apiRequest('/users');
    el.innerHTML = `
      <table class="feetable">
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last login</th><th></th></tr></thead>
        <tbody>${users.map(u => `<tr>
          <td>${escapeHtml(u.full_name)}</td><td>${escapeHtml(u.email)}</td><td>${escapeHtml(roleDisplay(u.role))}</td>
          <td>${u.is_active ? '<span class="pill green">active</span>' : '<span class="pill red">disabled</span>'}</td>
          <td>${u.last_login_at ? fmtDate(u.last_login_at) : 'Never'}</td>
          <td style="white-space:nowrap;">
            ${u.id === CURRENT_USER.id ? '<span style="font-family:var(--mono);font-size:.75rem;color:var(--ink-soft);">(you)</span>' : `
              <button class="btn small ghost reset-pw-btn" data-id="${u.id}" data-name="${escapeHtml(u.full_name)}">Reset Password</button>
              <button class="btn small ghost toggle-active-btn" data-id="${u.id}" data-active="${u.is_active}">${u.is_active ? 'Disable' : 'Enable'}</button>
              <button class="btn small ghost delete-user-btn" data-id="${u.id}" data-name="${escapeHtml(u.full_name)}">Delete</button>
            `}
          </td>
        </tr>`).join('')}</tbody>
      </table>`;

    el.querySelectorAll('.reset-pw-btn').forEach(b => b.addEventListener('click', () => resetUserPassword(b.dataset.id, b.dataset.name)));
    el.querySelectorAll('.toggle-active-btn').forEach(b => b.addEventListener('click', () => toggleUserActive(b.dataset.id, b.dataset.active === 'true')));
    el.querySelectorAll('.delete-user-btn').forEach(b => b.addEventListener('click', () => deleteUserAccount(b.dataset.id, b.dataset.name)));
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load users: ${escapeHtml(err.message)}</div>`;
  }
}

async function resetUserPassword(id, name) {
  if (!confirm(`Reset the password for ${name}?\n\nA new temporary password is made and emailed to them. Their current password stops working, and they must choose a new one at next login.`)) return;
  try {
    const res = await apiRequest(`/users/${id}/reset-password`, { method: 'POST', body: {} });
    if (res.emailed) toast(res.message);
    else alert(`${res.message}\n\nTemporary password for ${name}:\n\n${res.temporaryPassword}`);
  } catch (err) { toast(formatApiError(err), true); }
}

async function toggleUserActive(id, currentlyActive) {
  try {
    await apiRequest(`/users/${id}`, { method: 'PATCH', body: { isActive: !currentlyActive } });
    toast(currentlyActive ? 'Account disabled.' : 'Account re-enabled.');
    loadUsersList();
  } catch (err) { toast(formatApiError(err), true); }
}

async function deleteUserAccount(id, name) {
  if (!confirm(`Delete ${name}?\n\nTheir account is closed straight away. Their details and the records they entered are kept in Deleted Users until you delete them permanently, and you can restore them any time before that.`)) return;
  try {
    const { message } = await apiRequest(`/users/${id}`, { method: 'DELETE' });
    toast(message);
    loadUsersList();
  } catch (err) { toast(formatApiError(err), true); }
}

/* ---- Deleted users: kept until the administrator deletes them permanently ---- */
function describeStoredData(s) {
  const bits = [];
  if (s.classTeacherOf.length) bits.push(`class teacher of ${s.classTeacherOf.join(', ')}`);
  if (s.subjectAssignments) bits.push(`${s.subjectAssignments} subject assignment${s.subjectAssignments === 1 ? '' : 's'}`);
  if (s.timetableSlots) bits.push(`${s.timetableSlots} timetable slot${s.timetableSlots === 1 ? '' : 's'}`);
  if (s.children.length) bits.push(`parent of ${s.children.join(', ')}`);
  const labels = { marks_entered: 'marks entered', assessments_created: 'assessments created', attendance_recorded: 'attendance records', payments_recorded: 'payments recorded', expenses_recorded: 'expenses recorded', announcements_published: 'announcements published', reminders_sent: 'fee reminders sent', audit_entries: 'activity log entries' };
  Object.keys(labels).forEach(k => { if (s.counts[k]) bits.push(`${s.counts[k]} ${labels[k]}`); });
  return bits.length ? bits.join(' · ') : 'Account details only';
}

async function loadDeletedUsers() {
  const el = document.querySelector('#deleted-users-content');
  try {
    const { users } = await apiRequest('/users/archive');
    if (!users.length) { el.innerHTML = '<div class="empty-state">Nobody has been deleted. When you delete a user, they will be kept here.</div>'; return; }
    el.innerHTML = `<div class="table-scroll"><table class="feetable">
      <thead><tr><th>Person</th><th>Deleted</th><th>Saved with them</th><th></th></tr></thead>
      <tbody>${users.map(u => `<tr>
        <td class="fin-who"><strong>${escapeHtml(u.fullName)}</strong><small>${escapeHtml(u.email)} · ${escapeHtml(roleDisplay(u.role))}</small></td>
        <td>${fmtDate(u.deletedAt)}${u.deletedByName ? `<br><small style="color:var(--ink-soft);">by ${escapeHtml(u.deletedByName)}</small>` : ''}</td>
        <td style="max-width:340px;font-size:.88rem;color:var(--ink-soft);">${escapeHtml(describeStoredData(u.summary))}</td>
        <td style="white-space:nowrap;">
          <button class="btn small ghost du-restore" data-id="${escapeHtml(u.id)}" data-name="${escapeHtml(u.fullName)}">Restore</button>
          <button class="btn small ghost du-export" data-id="${escapeHtml(u.id)}">Download data</button>
          <button class="btn small ghost du-purge" data-id="${escapeHtml(u.id)}" data-name="${escapeHtml(u.fullName)}" style="color:var(--clay);">Delete permanently</button>
        </td>
      </tr>`).join('')}</tbody></table></div>`;
    el.querySelectorAll('.du-restore').forEach(b => b.addEventListener('click', () => restoreDeletedUser(b.dataset.id, b.dataset.name)));
    el.querySelectorAll('.du-export').forEach(b => b.addEventListener('click', e => downloadFile(`/users/archive/${b.dataset.id}/export`, 'deleted-user.json', e.currentTarget)));
    el.querySelectorAll('.du-purge').forEach(b => b.addEventListener('click', () => purgeDeletedUser(b.dataset.id, b.dataset.name)));
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load deleted users: ${escapeHtml(err.message)}</div>`;
  }
}

async function restoreDeletedUser(id, name) {
  if (!confirm(`Restore ${name}? Their account, and their class, subject and timetable links, come back as they were.`)) return;
  try {
    const { message } = await apiRequest(`/users/archive/${id}/restore`, { method: 'POST' });
    toast(message);
    loadDeletedUsers();
  } catch (err) { toast(formatApiError(err), true); }
}

async function purgeDeletedUser(id, name) {
  const typed = prompt(`Delete ${name} permanently?\n\nTheir personal details and the saved copy of their data are erased. This cannot be undone. Marks, attendance, payments and other school records they entered are kept, shown as “Deleted user”.\n\nType DELETE to confirm.`);
  if (typed === null) return;
  if (typed.trim() !== 'DELETE') { toast('Nothing was deleted: you need to type DELETE exactly.', true); return; }
  try {
    const { message } = await apiRequest(`/users/archive/${id}`, { method: 'DELETE', body: { confirm: 'DELETE' } });
    toast(message);
    loadDeletedUsers();
  } catch (err) { toast(formatApiError(err), true); }
}

const CBC_GRADE_LEVELS = ['PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8', 'Grade 9'];

async function renderCreateClassForm() {
  const wrap = document.querySelector('#create-class-wrap');
  let years, teachers;
  try {
    [{ academicYears: years }, { teachers }] = await Promise.all([
      apiRequest('/academic/years'),
      apiRequest('/classes/teachers'),
    ]);
  } catch (err) {
    wrap.innerHTML = `<div class="empty-state">Could not load form data: ${escapeHtml(err.message)}</div>`;
    return;
  }
  if (!years.length) {
    wrap.innerHTML = `<div class="empty-state">No academic year has been set up yet — that needs creating first (POST /api/academic/years).</div>`;
    return;
  }

  wrap.innerHTML = `
    <form id="create-class-form" class="inline-form">
      <div class="form-field"><label>Grade level</label>
        <select id="cc-grade">${CBC_GRADE_LEVELS.map(g => `<option value="${g}">${g}</option>`).join('')}</select>
      </div>
      <div class="form-field" style="min-width:200px;"><label>Class name</label><input id="cc-name" placeholder="e.g. Grade 4 Blue" required></div>
      <div class="form-field"><label>Academic year</label>
        <select id="cc-year">${years.map(y => `<option value="${y.id}" ${y.is_current ? 'selected' : ''}>${escapeHtml(y.name)}</option>`).join('')}</select>
      </div>
      <div class="form-field" style="min-width:180px;"><label>Class teacher (optional)</label>
        <select id="cc-teacher"><option value="">Not yet assigned</option>${teachers.map(t => `<option value="${t.id}">${escapeHtml(t.full_name)}</option>`).join('')}</select>
      </div>
      <button class="btn sun small" type="submit">Create Class</button>
    </form>`;

  document.querySelector('#create-class-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { class: newClass } = await apiRequest('/classes', { method: 'POST', body: {
        name: document.querySelector('#cc-name').value.trim(),
        gradeLevel: document.querySelector('#cc-grade').value,
        academicYearId: Number(document.querySelector('#cc-year').value),
        classTeacherId: document.querySelector('#cc-teacher').value || undefined,
      }});
      toast(`${newClass.name} created — it'll now show up in every class picker.`);
      e.target.reset();
      // Refresh every other section that lists classes, so the new one appears immediately
      // without needing a full page reload.
      renderSetClassTeacherForm();
      renderAssignSubjectForm();
      loadClassesAndFees();
    } catch (err) { toast(formatApiError(err), true); }
  });
}

async function renderSetClassTeacherForm() {
  const wrap = document.querySelector('#set-class-teacher-wrap');
  let classes, teachers;
  try {
    [{ classes }, { teachers }] = await Promise.all([
      apiRequest('/classes'),
      apiRequest('/classes/teachers'),
    ]);
  } catch (err) {
    wrap.innerHTML = `<div class="empty-state">Could not load form data: ${escapeHtml(err.message)}</div>`;
    return;
  }
  if (!classes.length) {
    wrap.innerHTML = `<div class="empty-state">No classes exist yet. Create one above first.</div>`;
    return;
  }
  if (!teachers.length) {
    wrap.innerHTML = `<div class="empty-state">No teaching staff yet. Add one above first. Any teacher, senior teacher, head teacher, or deputy can be a class teacher.</div>`;
    return;
  }
  wrap.innerHTML = `
    <p style="max-width:68ch;color:var(--ink-soft);margin-bottom:10px;">Choosing the class teacher is the head teacher's job. A class has <strong>one</strong> class teacher, and a teacher can be class teacher of <strong>one class only</strong>. They can still teach subjects in other classes; the senior teacher assigns those.</p>
    <form id="class-teacher-form" class="inline-form">
      <div class="form-field" style="min-width:240px;"><label>Class</label>
        <select id="ct-class">${classes.map(c => `<option value="${c.id}">${escapeHtml(c.name)}${c.class_teacher_name ? ' — currently ' + escapeHtml(c.class_teacher_name) : ' — no class teacher'}${c.class_teacher_classes_count > 1 ? ' ⚠ teacher has more than one class' : ''}</option>`).join('')}</select>
      </div>
      <div class="form-field" style="min-width:240px;"><label>Class Teacher</label>
        <select id="ct-teacher"></select>
      </div>
      <button class="btn sun small" type="submit">Set Class Teacher</button>
      <button class="btn ghost small" type="button" id="ct-remove">Remove class teacher</button>
    </form>
    <p id="ct-note" style="font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);margin-top:6px;"></p>`;

  const classSel = document.querySelector('#ct-class'), teacherSel = document.querySelector('#ct-teacher');
  const refresh = () => {
    const cls = classes.find(c => String(c.id) === classSel.value);
    // a teacher who is already class teacher of a different class cannot be chosen here: take them off that class first
    teacherSel.innerHTML = teachers.map(t => {
      const elsewhere = t.class_teacher_of_id && t.class_teacher_of_id !== cls.id;
      return `<option value="${t.id}"${elsewhere ? ' disabled' : ''}${t.id === cls.class_teacher_id ? ' selected' : ''}>${escapeHtml(t.full_name)}${elsewhere ? ' (class teacher of ' + escapeHtml(t.class_teacher_of_name) + ')' : ''}</option>`;
    }).join('');
    document.querySelector('#ct-remove').style.display = cls.class_teacher_id ? '' : 'none';
    document.querySelector('#ct-note').textContent = cls.class_teacher_name
      ? `${cls.class_teacher_name} is the class teacher of ${cls.name}. Choosing someone else replaces them.`
      : `${cls.name} has no class teacher yet.`;
  };
  classSel.addEventListener('change', refresh);
  refresh();

  document.querySelector('#class-teacher-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest(`/classes/${classSel.value}/class-teacher`, { method: 'PATCH', body: { teacherId: teacherSel.value } });
      toast(res.replacedTeacher ? `Class teacher updated. ${res.replacedTeacher.name} is no longer the class teacher.` : 'Class teacher set.');
      renderSetClassTeacherForm();
      loadClassesAndFees();
    } catch (err) { toast(formatApiError(err), true); }
  });
  document.querySelector('#ct-remove').addEventListener('click', async () => {
    const cls = classes.find(c => String(c.id) === classSel.value);
    if (!confirm(`Remove ${cls.class_teacher_name} as class teacher of ${cls.name}? They stay a subject teacher for any subjects they have been given.`)) return;
    try {
      const { message } = await apiRequest(`/classes/${cls.id}/class-teacher`, { method: 'DELETE' });
      toast(message);
      renderSetClassTeacherForm();
      loadClassesAndFees();
    } catch (err) { toast(formatApiError(err), true); }
  });
}

async function renderAssignSubjectForm() {
  const wrap = document.querySelector('#assign-subject-wrap');
  let teachers, classes, subjects;
  try {
    [{ teachers }, { classes }, { subjects }] = await Promise.all([
      apiRequest('/classes/teachers'),
      apiRequest('/classes'),
      apiRequest('/classes/subjects'),
    ]);
  } catch (err) {
    wrap.innerHTML = `<div class="empty-state">Could not load form data: ${escapeHtml(err.message)}</div>`;
    return;
  }
  if (!classes.length) {
    wrap.innerHTML = `<div class="empty-state">No classes exist yet — create one above first.</div>`;
    return;
  }
  if (!teachers.length) {
    wrap.innerHTML = `<div class="empty-state">No teaching staff yet — add one above first. Any teacher, senior teacher, head teacher, or deputy can be assigned to teach a subject.</div>`;
    return;
  }
  wrap.innerHTML = `
    <form id="assign-subject-form" class="inline-form">
      <div class="form-field" style="min-width:170px;"><label>Teacher</label>
        <select id="as-teacher">${teachers.map(t => `<option value="${t.id}">${escapeHtml(t.full_name)}${t.class_teacher_of_name ? ' (class teacher of ' + escapeHtml(t.class_teacher_of_name) + ')' : ''}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>Class</label>
        <select id="as-class">${classes.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>Subject</label>
        <select id="as-subject">${subjects.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}</select>
      </div>
      <button class="btn sun small" type="submit">Assign as Subject Teacher</button>
    </form>
    <p style="font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);margin-top:6px;">One line per subject and class. The same teacher can be given several subjects in a class, and subjects in different classes. This does not make them the class teacher: that is chosen separately by the head teacher.</p>`;

  document.querySelector('#assign-subject-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/classes/assign-teacher', { method: 'POST', body: {
        teacherId: document.querySelector('#as-teacher').value,
        classId: Number(document.querySelector('#as-class').value),
        subjectId: Number(document.querySelector('#as-subject').value),
      }});
      toast('Teacher assigned to subject.');
      loadAssignmentsOverview();
    } catch (err) { toast(formatApiError(err), true); }
  });
}

async function loadAssignmentsOverview() {
  const el = document.querySelector('#assignments-content');
  try {
    const [{ assignments }, { teachers }] = await Promise.all([apiRequest('/classes/assignments'), apiRequest('/classes/teachers')]);
    el.innerHTML = assignments.length ? `
      <table class="feetable">
        <thead><tr><th>Class</th><th>Subject</th><th>Teacher</th><th></th></tr></thead>
        <tbody>${assignments.map(a => `<tr>
          <td>${escapeHtml(a.class_name)}</td><td>${escapeHtml(a.subject_name)}</td>
          <td><select class="att-select asg-teacher" data-id="${a.id}">${teachers.map(t => `<option value="${t.id}"${t.id === a.teacher_id ? ' selected' : ''}>${escapeHtml(t.full_name)}</option>`).join('')}</select></td>
          <td style="white-space:nowrap;"><button class="btn ghost small asg-save" data-id="${a.id}" type="button">Change teacher</button>
              <button class="btn ghost small asg-remove" data-id="${a.id}" data-label="${escapeHtml(`${a.teacher_name} from ${a.subject_name} in ${a.class_name}`)}" type="button">Remove</button></td>
        </tr>`).join('')}</tbody>
      </table>` : `<div class="empty-state">No subject assignments yet — use the form above.</div>`;
    el.querySelectorAll('.asg-save').forEach(btn => btn.addEventListener('click', async () => {
      const teacherId = el.querySelector(`.asg-teacher[data-id="${btn.dataset.id}"]`).value;
      try {
        await apiRequest(`/classes/assign-teacher/${btn.dataset.id}`, { method: 'PATCH', body: { teacherId } });
        toast('Teacher changed.');
        loadAssignmentsOverview();
      } catch (err) { toast(formatApiError(err), true); }
    }));
    el.querySelectorAll('.asg-remove').forEach(btn => btn.addEventListener('click', async () => {
      if (!confirm(`Remove ${btn.dataset.label}? Their timetable slots for it are removed too.`)) return;
      try {
        await apiRequest(`/classes/assign-teacher/${btn.dataset.id}`, { method: 'DELETE' });
        toast('Removed.');
        loadAssignmentsOverview();
      } catch (err) { toast(formatApiError(err), true); }
    }));
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load assignments: ${escapeHtml(err.message)}</div>`;
  }
}

async function renderAddSubjectForm() {
  const wrap = document.querySelector('#add-subject-wrap');
  wrap.innerHTML = `
    <form id="subject-form" class="inline-form">
      <div class="form-field" style="min-width:220px;"><label>Subject name</label><input id="sub-name" required minlength="2" maxlength="80" placeholder="e.g. Kiswahili"></div>
      <div class="form-field"><label>Code (optional)</label><input id="sub-code" maxlength="20" placeholder="e.g. KSW"></div>
      <button class="btn sun small" type="submit">Add Subject</button>
    </form>
    <div id="subject-list" style="margin-top:6px;"></div>`;
  const loadList = async () => {
    const list = document.querySelector('#subject-list');
    try {
      const { subjects } = await apiRequest('/classes/subjects');
      list.innerHTML = `<p style="font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);margin-bottom:6px;">Subjects the school teaches (${subjects.length}):</p>` +
        subjects.map(x => `<span class="pill green" style="margin:0 6px 6px 0;display:inline-block;">${escapeHtml(x.name)}</span>`).join('');
    } catch (err) { list.innerHTML = `<div class="empty-state">Could not load subjects: ${escapeHtml(err.message)}</div>`; }
  };
  document.querySelector('#subject-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/classes/subjects', { method: 'POST', body: {
        name: document.querySelector('#sub-name').value.trim(),
        code: document.querySelector('#sub-code').value.trim() || undefined,
      }});
      toast('Subject added.');
      e.target.reset();
      loadList();
      renderAssignSubjectForm(); // so the new subject shows up in the assign dropdown right away
    } catch (err) { toast(err.status === 409 ? 'A subject with that name already exists.' : formatApiError(err), true); }
  });
  loadList();
}

/* ===================== STUDENTS BY CLASS (admin + finance) ===================== */

// /classes/:id/roster returns one flat row per learner-parent pair; group them into learners
// that each carry a parents[] list.
function groupRoster(rows) {
  const map = new Map();
  rows.forEach(r => {
    if (!map.has(r.student_id)) {
      map.set(r.student_id, { id: r.student_id, full_name: r.student_name, admission_number: r.admission_number,
        birth_certificate_no: r.birth_certificate_no, date_of_birth: r.date_of_birth, parents: [] });
    }
    if (r.parent_id) {
      map.get(r.student_id).parents.push({ id: r.parent_id, full_name: r.parent_name, email: r.parent_email,
        phone: r.parent_phone, id_number: r.parent_id_number, relationship: r.relationship });
    }
  });
  return [...map.values()];
}

// Placeholders written by migration 013 for learners that had no (or a repeated) entry number.
function isPlaceholderEntryNo(v) { return /^(PENDING|DUPLICATE)-/.test(v || ''); }

async function renderStudentsByClass(targetSelector) {
  const el = document.querySelector(targetSelector);
  const canEdit = ['super_admin', 'head_teacher', 'deputy_head_teacher'].includes(CURRENT_USER.role);
  let classes;
  try {
    ({ classes } = await apiRequest('/classes'));
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load classes: ${escapeHtml(err.message)}</div>`;
    return;
  }
  if (!classes.length) { el.innerHTML = `<div class="empty-state">No classes yet.</div>`; return; }
  el.innerHTML = `
    <table class="feetable">
      <thead><tr><th>Class</th><th>Class teacher</th><th>Learners</th><th></th></tr></thead>
      <tbody>${classes.map(c => `
        <tr>
          <td><strong>${escapeHtml(c.name)}</strong></td>
          <td>${c.class_teacher_name ? escapeHtml(c.class_teacher_name) : '<span class="pill yellow">Not assigned</span>'}${c.class_teacher_classes_count > 1 ? ' <span class="pill yellow" title="A teacher can be class teacher of one class only. Remove them from one of these classes under Classes &amp; Fees.">more than one class</span>' : ''}</td>
          <td>${c.learner_count}</td>
          <td style="white-space:nowrap;"><button class="btn ghost small sbc-view" data-id="${c.id}" type="button">View learners</button>
              <a class="btn ghost small" href="/api/classes/${c.id}/roster/export" download>Roster CSV</a></td>
        </tr>
        <tr class="detail-row" id="sbc-detail-${c.id}" style="display:none;"><td colspan="4"></td></tr>`).join('')}
      </tbody>
    </table>`;
  el.querySelectorAll('.sbc-view').forEach(btn => btn.addEventListener('click', async () => {
    const row = document.querySelector(`#sbc-detail-${btn.dataset.id}`);
    if (row.style.display !== 'none') { row.style.display = 'none'; btn.textContent = 'View learners'; return; }
    const cell = row.firstElementChild;
    row.style.display = 'table-row';
    btn.textContent = 'Hide learners';
    cell.innerHTML = '<div class="loading">Loading…</div>';
    try {
      const students = groupRoster((await apiRequest(`/classes/${btn.dataset.id}/roster`)).roster);
      cell.innerHTML = students.length ? `
        <div class="table-scroll"><table class="feetable compact">
          <thead><tr><th>Learner</th><th>Adm. no.</th><th>Birth cert. no.</th><th>Parent / guardian</th><th>Phone</th><th>Email</th>${canEdit ? '<th></th>' : ''}</tr></thead>
          <tbody>${students.flatMap(st => (st.parents.length ? st.parents : [null]).map((p, i) => `<tr>
            <td>${i === 0 ? escapeHtml(st.full_name) : ''}</td><td class="nw">${i === 0 ? escapeHtml(st.admission_number) : ''}</td>
            <td class="nw">${i === 0 ? `${escapeHtml(st.birth_certificate_no || '')}${isPlaceholderEntryNo(st.birth_certificate_no) ? ' <span class="pill yellow" style="white-space:nowrap;">needs real number</span>' : ''}` : ''}</td>
            <td>${p ? `${escapeHtml(p.full_name)} <span style="color:var(--ink-soft);">(${escapeHtml(p.relationship || '')})</span>` : '<span class="pill yellow" style="white-space:nowrap;">No parent yet</span>'}</td>
            <td>${p ? escapeHtml(p.phone || '') : ''}</td><td>${p ? escapeHtml(p.email || '') : ''}</td>
            ${canEdit ? `<td>${i === 0 ? `<button class="btn ghost small sbc-edit-bc" type="button" data-id="${st.id}" data-name="${escapeHtml(st.full_name)}" data-bc="${escapeHtml(st.birth_certificate_no || '')}" data-class="${btn.dataset.id}">Edit entry no.</button>` : ''}</td>` : ''}</tr>`).join('')).join('')}</tbody>
        </table></div>` : '<div class="empty-state">No learners in this class yet.</div>';
      // Admin only: correct a learner's birth certificate entry number (e.g. replace a PENDING-/DUPLICATE- placeholder).
      cell.querySelectorAll('.sbc-edit-bc').forEach(b => b.addEventListener('click', async () => {
        const next = window.prompt(`Birth certificate entry number for ${b.dataset.name}:`, isPlaceholderEntryNo(b.dataset.bc) ? '' : b.dataset.bc);
        if (next === null) return;
        if (!next.trim()) { toast('The entry number can\'t be blank.', true); return; }
        try {
          await apiRequest(`/students/${b.dataset.id}`, { method: 'PATCH', body: { birthCertificateNo: next.trim() } });
          toast('Entry number updated.');
          btn.click(); btn.click();   // collapse and re-open to reload this class
        } catch (err) { toast(err.code === 'DUPLICATE_BIRTH_CERT' ? err.message : formatApiError(err), true); }
      }));
    } catch (err) { cell.innerHTML = `<div class="empty-state">Could not load learners: ${escapeHtml(err.message)}</div>`; }
  }));
}

/* ===================== ENQUIRIES (admin) ===================== */

async function loadEnquiries() {
  const el = document.querySelector('#enquiries-content');
  el.innerHTML = '<div class="loading">Loading…</div>';
  let enquiries, messages;
  try {
    [{ enquiries }, { messages }] = await Promise.all([apiRequest('/inquiries/admissions'), apiRequest('/inquiries/contact')]);
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load enquiries: ${escapeHtml(err.message)}</div>`;
    return;
  }
  const statusSelect = (kind, id, current, options) =>
    `<select class="att-select enq-status" data-kind="${kind}" data-id="${id}">${options.map(o => `<option value="${o}"${o === current ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
  el.innerHTML = `
    <h3>Admission applications (${enquiries.length})</h3>
    ${enquiries.length ? `<div class="table-scroll"><table class="feetable">
      <thead><tr><th>Received</th><th>Parent/guardian</th><th>Child</th><th>Grade applied</th><th>Phone</th><th>Status</th><th></th></tr></thead>
      <tbody>${enquiries.map(q => `<tr><td>${fmtDate(q.created_at)}</td><td>${escapeHtml(q.guardian_name)}</td><td>${escapeHtml(q.child_name)}</td>
        <td>${escapeHtml(q.grade_applied)}</td><td>${escapeHtml(q.phone)}</td>
        <td>${q.status === 'admitted'
          ? `<span class="pill green">admitted</span><div style="font-size:.8rem;color:var(--ink-soft);margin-top:4px;">${escapeHtml(q.student_name || '')} · ${escapeHtml(q.student_admission_number || '')} · ${escapeHtml(q.student_class_name || '')}</div>`
          : statusSelect('admissions', q.id, q.status, ['new', 'contacted', 'closed'])}</td>
        <td>${q.status === 'admitted' ? '' : `<button class="btn sun small enq-admit" type="button" data-id="${q.id}">Admit</button>`}</td></tr>`).join('')}</tbody>
    </table></div>` : '<div class="empty-state">No admission applications yet.</div>'}
    <h3 style="margin-top:32px;">Contact messages (${messages.length})</h3>
    ${messages.length ? `<div class="table-scroll"><table class="feetable">
      <thead><tr><th>Received</th><th>Name</th><th>Email</th><th>Message</th><th>Status</th></tr></thead>
      <tbody>${messages.map(m => `<tr><td>${fmtDate(m.created_at)}</td><td>${escapeHtml(m.name)}</td><td>${escapeHtml(m.email)}</td>
        <td style="white-space:pre-wrap;max-width:340px;">${escapeHtml(m.message)}</td><td>${statusSelect('contact', m.id, m.status, ['new', 'read', 'closed'])}</td></tr>`).join('')}</tbody>
    </table></div>` : '<div class="empty-state">No contact messages yet.</div>'}`;
  el.querySelectorAll('.enq-admit').forEach(b => b.addEventListener('click', () => startAdmission(enquiries.find(x => x.id === b.dataset.id))));
  el.querySelectorAll('.enq-status').forEach(sel => sel.addEventListener('change', async () => {
    try {
      await apiRequest(`/inquiries/${sel.dataset.kind}/${sel.dataset.id}`, { method: 'PATCH', body: { status: sel.value } });
      toast('Status updated.');
    } catch (err) { toast(formatApiError(err), true); }
  }));
}

/* ===================== ADMIN: DATA & DOWNLOADS ===================== */

/* ===================== ADMIN: IMPORT LEARNERS (bulk) ===================== */

function csvCell(v) { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function downloadTextFile(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}

function renderImportLearners() {
  const el = document.querySelector('#import-content');
  el.innerHTML = `
    <div class="notice" style="margin-bottom:22px;">
      <strong>Handle with care.</strong> Learner lists hold children's birth certificate numbers and parents' ID numbers. Importing is recorded in the Audit Log, and nothing is saved until you press <em>Import</em> below.
    </div>

    <h3>1. Get your list ready</h3>
    <p style="max-width:68ch;color:var(--ink-soft);">Use a spreadsheet with these headings in the first row (the order doesn't matter): <span class="mono">Pupil Full Name, Gender, Grade, Admission Number, Birth Certificate Number, Date of Birth, Parent/Guardian Name, Parent Email, Parent ID Number, Parent Phone Number, Relationship to Pupil</span>. Save it as <strong>CSV</strong> (File → Download → CSV in Google Sheets, or Save As → CSV in Excel). Dates are day/month/year, e.g. 30/01/2015. Name, Grade, Admission Number and Birth Certificate Number are required for every learner; if you give a parent, give their name, email and phone too.</p>
    <div class="dl-actions"><button class="btn ghost small" id="imp-template" type="button">Download a sample file</button></div>

    <h3 style="margin-top:30px;">2. Choose the file, or paste the rows</h3>
    <div class="form-field" style="max-width:520px;"><label for="imp-file">Spreadsheet file (.csv)</label><input id="imp-file" type="file" accept=".csv,.tsv,.txt,text/csv,text/plain"></div>
    <div class="form-field"><label for="imp-text">…or paste the rows here, including the heading row (copy them straight from Excel or Google Sheets)</label>
      <textarea id="imp-text" rows="6" wrap="off" spellcheck="false" style="font-family:var(--mono);font-size:.8rem;white-space:pre;overflow:auto;" placeholder="Pupil Full Name&#9;Gender&#9;Grade&#9;Admission Number&#9;…"></textarea></div>
    <label class="dc-item" style="max-width:640px;border:0;"><input type="checkbox" id="imp-create" checked><span><strong>Create classes that don't exist yet</strong><br><span class="dc-desc">Tick this to start from an empty school. New classes have no class teacher until you assign one under Classes &amp; Fees.</span></span></label>
    <div style="margin-top:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
      <button class="btn" id="imp-check" type="button">Check the data</button>
      <span id="imp-hint" style="font-family:var(--mono);font-size:.8rem;color:var(--ink-soft);">Nothing is saved yet.</span>
    </div>
    <div id="imp-result" style="margin-top:26px;"></div>`;

  const fileEl = el.querySelector('#imp-file'), textEl = el.querySelector('#imp-text');
  const createEl = el.querySelector('#imp-create'), checkBtn = el.querySelector('#imp-check');
  const hintEl = el.querySelector('#imp-hint'), resultEl = el.querySelector('#imp-result');

  el.querySelector('#imp-template').addEventListener('click', e => downloadFile('/import/students/template', 'learner-import-template.csv', e.currentTarget));
  fileEl.addEventListener('change', async () => {
    const f = fileEl.files[0]; if (!f) return;
    if (f.size > 900 * 1024) { toast('That file is too large — split it into smaller parts.', true); fileEl.value = ''; return; }
    textEl.value = await f.text();
    resultEl.innerHTML = '';
    hintEl.textContent = `${f.name} loaded — press “Check the data”.`;
  });
  textEl.addEventListener('input', () => { resultEl.innerHTML = ''; });
  createEl.addEventListener('change', () => { if (resultEl.innerHTML) runCheck(); });

  const body = () => ({ text: textEl.value, createMissingClasses: createEl.checked });

  async function runCheck() {
    if (!textEl.value.trim()) { toast('Choose a file or paste the rows first.', true); return; }
    checkBtn.disabled = true; checkBtn.textContent = 'Checking…';
    try {
      const plan = await apiRequest('/import/students/preview', { method: 'POST', body: body() });
      showPlan(plan);
      hintEl.textContent = 'Nothing is saved yet.';
    } catch (err) {
      resultEl.innerHTML = `<div class="notice" style="border-color:var(--clay);"><strong>Could not read the file.</strong> ${escapeHtml(err.message)}</div>`;
    } finally { checkBtn.disabled = false; checkBtn.textContent = 'Check the data'; }
  }
  checkBtn.addEventListener('click', runCheck);

  function showPlan(plan) {
    const s = plan.summary;
    const stat = (n, label) => `<div class="copybook"><span class="num">${n}</span><span class="label">${label}</span></div>`;
    const problemRows = plan.problems.slice(0, 100).map(p => `<tr><td class="nw">${p.row}</td><td>${escapeHtml(p.learner || '—')}<br><span class="mono" style="color:var(--ink-soft);">${escapeHtml(p.admissionNumber || '')}</span></td><td>${p.problems.map(escapeHtml).join('<br>')}</td></tr>`).join('');
    resultEl.innerHTML = `
      <h3>3. Check the result</h3>
      <div class="grid grid-4" style="margin-bottom:22px;">
        ${stat(s.newLearners, 'New learners to add')}
        ${stat(s.newParents, `New parent accounts${s.existingParentsLinked ? ` (+${s.existingParentsLinked} existing linked)` : ''}`)}
        ${stat(s.alreadyRegistered, 'Already registered (left alone)')}
        ${stat(s.needFixing, 'Need fixing (will be skipped)')}
      </div>
      ${s.classesMissing.length ? `<div class="notice" style="margin-bottom:18px;"><strong>These classes don't exist yet:</strong> ${s.classesMissing.map(escapeHtml).join(', ')}. Tick “Create classes that don't exist yet” above, or create them under Classes &amp; Fees.</div>` : ''}
      ${s.perClass.length ? `<h4>Where the ${s.newLearners} new learners will go</h4>
        <div class="table-scroll"><table class="feetable compact" style="max-width:520px;"><thead><tr><th>Class</th><th>Learners</th><th></th></tr></thead>
        <tbody>${s.perClass.map(c => `<tr><td>${escapeHtml(c.name)}</td><td>${c.count}</td><td>${c.isNew ? '<span class="pill yellow">new class</span>' : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${s.learnersWithoutParent ? `<p class="pill yellow" style="display:inline-block;margin-top:14px;">${s.learnersWithoutParent} learner${s.learnersWithoutParent === 1 ? '' : 's'} have no parent in the file — add them later under Admissions &amp; Registration.</p>` : ''}
      ${plan.problems.length ? `<h4 style="margin-top:26px;">Rows that need fixing (${plan.problems.length})</h4>
        <p style="color:var(--ink-soft);max-width:64ch;">Row numbers are the row in your sheet (the heading is row 1). These rows will be skipped; fix them in your sheet and import again — learners that are already saved are recognised and left alone.</p>
        <div class="table-scroll"><table class="feetable compact"><thead><tr><th>Row</th><th>Learner</th><th>Problem</th></tr></thead><tbody>${problemRows}</tbody></table></div>
        ${plan.problems.length > 100 ? `<p style="color:var(--ink-soft);">…and ${plan.problems.length - 100} more. Fix these first, then check again.</p>` : ''}` : ''}
      ${plan.warnings.length ? `<details style="margin-top:18px;"><summary>${plan.warnings.length} note${plan.warnings.length === 1 ? '' : 's'} (not blocking)</summary>
        <ul>${plan.warnings.slice(0, 50).map(w => `<li>Row ${w.row} ${escapeHtml(w.learner || '')}: ${w.warnings.map(escapeHtml).join('; ')}</li>`).join('')}</ul></details>` : ''}
      <div style="margin-top:26px;display:flex;gap:14px;align-items:center;flex-wrap:wrap;">
        <button class="btn sun" id="imp-go" type="button" ${s.newLearners ? '' : 'disabled'}>Import ${s.newLearners} learner${s.newLearners === 1 ? '' : 's'}</button>
        <span style="font-family:var(--mono);font-size:.8rem;color:var(--ink-soft);">${s.newLearners ? (s.needFixing ? `${s.needFixing} problem row${s.needFixing === 1 ? ' is' : 's are'} skipped.` : 'No problems found.') : 'Nothing new to import.'}</span>
      </div>`;
    const go = resultEl.querySelector('#imp-go');
    if (go) go.addEventListener('click', () => doImport(plan, go));
  }

  async function doImport(plan, btn) {
    const s = plan.summary;
    if (!confirm(`Save ${s.newLearners} learner${s.newLearners === 1 ? '' : 's'} and ${s.newParents} new parent account${s.newParents === 1 ? '' : 's'}${s.classesToCreate.length ? `, creating ${s.classesToCreate.length} new class${s.classesToCreate.length === 1 ? '' : 'es'}` : ''}?`)) return;
    btn.disabled = true; btn.textContent = 'Importing… (this can take a few seconds)';
    try {
      const r = await apiRequest('/import/students', { method: 'POST', body: body() });
      showResult(r);
      // anything already open that lists learners must reload next time it is shown
      LAZY_DONE.delete('admissions');
      toast(`Imported ${r.saved} learners.`);
    } catch (err) {
      btn.disabled = false; btn.textContent = `Import ${s.newLearners} learner${s.newLearners === 1 ? '' : 's'}`;
      toast(err.message, true);
    }
  }

  function showResult(r) {
    const date = new Date().toISOString().slice(0, 10);
    resultEl.innerHTML = `
      <div class="notice" style="border-color:var(--forest);">
        <strong>Done — ${r.saved} learner${r.saved === 1 ? '' : 's'} saved</strong> and placed in their classes${r.createdClasses.length ? ` (${r.createdClasses.length} new class${r.createdClasses.length === 1 ? '' : 'es'} created)` : ''}.
        ${r.newParents} new parent account${r.newParents === 1 ? '' : 's'} created${r.linkedExistingParents ? `, ${r.linkedExistingParents} existing parent${r.linkedExistingParents === 1 ? '' : 's'} linked` : ''}.
        ${r.alreadyRegistered ? `${r.alreadyRegistered} were already registered and left alone. ` : ''}${r.skipped.length ? `${r.skipped.length} row${r.skipped.length === 1 ? ' was' : 's were'} skipped.` : ''}
      </div>
      ${r.credentials.length ? `<div class="notice" style="margin-top:16px;border-color:var(--sun);">
        <strong>Download the parent login sheet now.</strong> It lists each new parent's email and a one-time temporary password. It is shown <em>only this once</em> — passwords can't be looked up afterwards (you can issue a fresh one for any parent later). Each parent must choose their own password when they first sign in. Hand the sheet out, then delete it.
        <div class="dl-actions" style="margin-top:12px;"><button class="btn sun small" id="imp-logins" type="button">Download parent logins (.csv)</button></div></div>` : ''}
      ${r.skipped.length ? `<div class="dl-actions" style="margin-top:16px;"><button class="btn ghost small" id="imp-skipped" type="button">Download the ${r.skipped.length} skipped row${r.skipped.length === 1 ? '' : 's'} with reasons (.csv)</button></div>` : ''}
      <h4 style="margin-top:26px;">Learners per class (this import)</h4>
      <div class="table-scroll"><table class="feetable compact" style="max-width:420px;"><thead><tr><th>Class</th><th>Added</th></tr></thead>
      <tbody>${r.perClass.map(c => `<tr><td>${escapeHtml(c.name)}</td><td>${c.count}</td></tr>`).join('')}</tbody></table></div>
      <p style="margin-top:18px;max-width:64ch;color:var(--ink-soft);">Next: assign a class teacher to each new class under <strong>Classes &amp; Fees</strong>, then check the result under <strong>Students by Class</strong>.</p>`;
    const lg = resultEl.querySelector('#imp-logins');
    if (lg) lg.addEventListener('click', () => downloadTextFile(`parent-logins-${date}.csv`,
      ['Parent,Login email,Phone,Temporary password,Children', ...r.credentials.map(c => [c.parentName, c.email, c.phone, c.temporaryPassword, c.children].map(csvCell).join(','))].join('\r\n') + '\r\n'));
    const sk = resultEl.querySelector('#imp-skipped');
    if (sk) sk.addEventListener('click', () => downloadTextFile(`skipped-rows-${date}.csv`,
      ['Row,Learner,Admission number,Problem', ...r.skipped.map(p => [p.row, p.learner, p.admissionNumber, p.problems.join('; ')].map(csvCell).join(','))].join('\r\n') + '\r\n'));
    // the pasted text is personal data — drop it once saved
    textEl.value = ''; fileEl.value = '';
    hintEl.textContent = 'Imported. Paste or choose another file to add more.';
    resultEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// ---- Import Marks: admins (any class), class teachers (their class), subject teachers (their subjects) ----
async function renderImportMarks() {
  const el = document.querySelector('#import-marks-content');
  const wide = ['super_admin', 'head_teacher', 'deputy_head_teacher'].includes(CURRENT_USER.role);
  let classes, terms;
  try {
    [{ classes }, { terms }] = await Promise.all([apiRequest(wide ? '/classes' : '/classes/mine'), apiRequest('/academic/terms')]);
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load the import screen: ${escapeHtml(err.message)}</div>`;
    return;
  }
  const cur = terms.find(t => t.is_current) || terms[0] || null;
  const termLabel = t => `${t.academic_year_name} ${t.name}`;

  el.innerHTML = `
    <div class="notice" style="margin-bottom:22px;">
      <strong>How it works.</strong> Each row is a learner and each column is a subject. Marks are graded on the CBC scale (EE1 … BE2) and follow the normal approval steps. ${wide ? 'As an admin you can import for any class.' : 'You can import marks for the subjects you teach, in the classes you teach them. A subject or class that is not yours is listed in the check and left out.'} Nothing is saved until you press the save button at the end.
    </div>

    <h3>1. Get your sheet ready</h3>
    <p style="max-width:70ch;color:var(--ink-soft);">Make a spreadsheet whose first row has <span class="mono">Admission Number</span> (needed — it is how each learner is recognised), optionally <span class="mono">Pupil Full Name</span>, and then <strong>one column per subject</strong>, headed with the subject's name (for example <span class="mono">Mathematics</span>, <span class="mono">English</span>, <span class="mono">Kiswahili</span>). Save it as <strong>CSV</strong>.</p>
    <p style="max-width:70ch;"><strong>If a learner did not do a subject, leave that cell blank</strong> (or type <span class="mono">-</span>, <span class="mono">N/A</span> or <span class="mono">ABS</span>). It is skipped — no mark, no grade, and it does not drag their average down. Type <span class="mono">0</span> only for a real score of zero. Columns such as Total, Mean or Position are ignored, and one sheet can hold many classes: each learner's class is taken from the school records.</p>
    <div class="inline-form" style="margin-bottom:6px;">
      <div class="form-field"><label for="mi-class">Easiest: a sheet with the class's learners already listed</label>
        <select id="mi-class">${classes.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('') || '<option value="">No classes</option>'}</select></div>
      <button class="btn ghost small" id="mi-sheet" type="button" ${classes.length ? '' : 'disabled'}>Download class sheet</button>
      <button class="btn ghost small" id="mi-template" type="button">Download a sample file</button>
    </div>

    <h3 style="margin-top:30px;">2. Which exam are these marks for?</h3>
    <div class="inline-form">
      <div class="form-field"><label for="mi-term">Term</label>
        <select id="mi-term">${terms.map(t => `<option value="${t.id}" ${cur && t.id === cur.id ? 'selected' : ''}>${escapeHtml(termLabel(t))}${t.is_current ? ' (current)' : ''}</option>`).join('')}</select></div>
      <div class="form-field"><label for="mi-name">Exam name</label>
        <input id="mi-name" type="text" maxlength="100" placeholder="e.g. End of Term 2 Exam" autocomplete="off"></div>
      <div class="form-field" style="max-width:140px;"><label for="mi-max">Marked out of</label>
        <input id="mi-max" type="number" min="1" max="9999" step="any" value="100"></div>
    </div>
    <p style="max-width:70ch;color:var(--ink-soft);font-size:.9rem;">If one subject was marked out of something different, write it in that column's heading — for example <span class="mono">Mathematics (50)</span> or <span class="mono">Science /30</span> — and that subject is graded out of it. Using the same exam name again for the same class, subject and term updates the draft marks instead of making a duplicate. Once an exam is submitted or approved its marks are locked.</p>

    <h4 style="margin-top:20px;">What should happen to the marks?</h4>
    <label class="dc-item" style="max-width:660px;border:0;"><input type="radio" name="mi-save" value="draft" checked><span><strong>Save as a draft</strong><br><span class="dc-desc">Nothing is sent anywhere yet. You can correct mistakes by importing the sheet again.</span></span></label>
    <label class="dc-item" style="max-width:660px;border:0;"><input type="radio" name="mi-save" value="submit"><span><strong>Send for approval</strong><br><span class="dc-desc">The head teacher or deputy reviews it under Result Approvals. Parents see results only once approved.</span></span></label>
    ${wide ? `<label class="dc-item" style="max-width:660px;border:0;"><input type="radio" name="mi-save" value="approve"><span><strong>Approve straight away</strong><br><span class="dc-desc">Parents can see these results immediately and they appear on the class results sheet.</span></span></label>
    <label class="dc-item" style="max-width:660px;border:0;margin-top:8px;"><input type="checkbox" id="mi-create"><span><strong>Create subjects that don't exist yet</strong><br><span class="dc-desc">Tick this if your sheet has subject columns the school has not added yet. They are listed in the check below before anything is saved.</span></span></label>` : ''}

    <h3 style="margin-top:30px;">3. Choose the file, or paste the rows</h3>
    <div class="form-field" style="max-width:520px;"><label for="mi-file">Spreadsheet file (.csv)</label><input id="mi-file" type="file" accept=".csv,.tsv,.txt,text/csv,text/plain"></div>
    <div class="form-field"><label for="mi-text">…or paste the rows here, including the heading row (copy them straight from Excel or Google Sheets)</label>
      <textarea id="mi-text" rows="6" wrap="off" spellcheck="false" style="font-family:var(--mono);font-size:.8rem;white-space:pre;overflow:auto;" placeholder="Admission Number&#9;Pupil Full Name&#9;Mathematics&#9;English&#9;…"></textarea></div>
    <div style="margin-top:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
      <button class="btn" id="mi-check" type="button">Check the marks</button>
      <span id="mi-hint" style="font-family:var(--mono);font-size:.8rem;color:var(--ink-soft);">Nothing is saved yet.</span>
    </div>
    <div id="mi-result" style="margin-top:26px;"></div>`;

  const $ = (sel) => el.querySelector(sel);
  const fileEl = $('#mi-file'), textEl = $('#mi-text'), resultEl = $('#mi-result'), checkBtn = $('#mi-check'), hintEl = $('#mi-hint');
  const saveAs = () => (el.querySelector('input[name="mi-save"]:checked') || {}).value || 'draft';
  const settings = () => ({
    text: textEl.value, termId: Number($('#mi-term').value) || null, assessmentName: $('#mi-name').value.trim(),
    maxMarks: $('#mi-max').value === '' ? 100 : Number($('#mi-max').value), saveAs: saveAs(),
    createMissingSubjects: !!($('#mi-create') && $('#mi-create').checked),
  });
  const stale = () => { if (resultEl.innerHTML) { resultEl.innerHTML = ''; hintEl.textContent = 'Something changed — check the marks again.'; } };

  $('#mi-template').addEventListener('click', e => downloadFile('/import/marks/template', 'marks-import-template.csv', e.currentTarget));
  $('#mi-sheet').addEventListener('click', e => { const id = $('#mi-class').value; if (id) downloadFile(`/import/marks/template?classId=${encodeURIComponent(id)}`, 'marks-sheet.csv', e.currentTarget); });
  fileEl.addEventListener('change', async () => {
    const f = fileEl.files[0]; if (!f) return;
    if (f.size > 900 * 1024) { toast('That file is too large — split it into smaller parts.', true); fileEl.value = ''; return; }
    textEl.value = await f.text();
    resultEl.innerHTML = '';
    hintEl.textContent = `${f.name} loaded — press “Check the marks”.`;
  });
  textEl.addEventListener('input', stale);
  ['#mi-term', '#mi-name', '#mi-max'].forEach(sel => $(sel).addEventListener('input', stale));
  el.querySelectorAll('input[name="mi-save"]').forEach(r => r.addEventListener('change', stale));
  if ($('#mi-create')) $('#mi-create').addEventListener('change', () => { if (resultEl.innerHTML) runCheck(); });

  async function runCheck() {
    if (!textEl.value.trim()) { toast('Choose a file or paste the rows first.', true); return; }
    checkBtn.disabled = true; checkBtn.textContent = 'Checking…';
    try {
      const plan = await apiRequest('/import/marks/preview', { method: 'POST', body: settings() });
      showPlan(plan);
      hintEl.textContent = 'Nothing is saved yet.';
    } catch (err) {
      resultEl.innerHTML = `<div class="notice" style="border-color:var(--clay);"><strong>Could not check the sheet.</strong> ${escapeHtml(err.message)}</div>`;
    } finally { checkBtn.disabled = false; checkBtn.textContent = 'Check the marks'; }
  }
  checkBtn.addEventListener('click', runCheck);

  function showPlan(plan) {
    const s = plan.summary;
    const stat = (n, label) => `<div class="copybook"><span class="num">${n}</span><span class="label">${label}</span></div>`;
    const bad = plan.problems.slice(0, 100).map(p => `<tr><td class="nw">${p.row}</td><td>${escapeHtml(p.learner || '—')}<br><span class="mono" style="color:var(--ink-soft);">${escapeHtml(p.admissionNumber || '')}</span></td><td>${p.problems.map(escapeHtml).join('<br>')}</td></tr>`).join('');
    const going = (n, mode) => mode === 'approve' ? `Save ${n} marks and approve` : mode === 'submit' ? `Save ${n} marks and send for approval` : `Save ${n} marks as a draft`;
    resultEl.innerHTML = `
      <h3>4. Check the result</h3>
      <p style="color:var(--ink-soft);margin-top:-6px;">${escapeHtml(s.assessmentName)} · ${escapeHtml(s.term)} · out of ${s.maxMarks}${s.subjects.some(x => x.outOf !== s.maxMarks) ? ' unless a subject says otherwise below' : ''}</p>
      <div class="grid grid-4" style="margin-bottom:22px;">
        ${stat(s.marksToSave, 'Marks to save (each one graded)')}
        ${stat(s.learnersWithMarks, 'Learners with marks')}
        ${stat(s.notTakenCells, 'Subjects not done (skipped)')}
        ${stat(s.problemCount, 'Problems to fix')}
      </div>
      ${s.unknownColumns.length ? `<div class="notice" style="margin-bottom:16px;border-color:var(--clay);"><strong>These columns are not subjects in the system, so they are left out:</strong> ${s.unknownColumns.map(escapeHtml).join(', ')}. ${wide ? 'If they are subjects, tick “Create subjects that don\'t exist yet” above, or add them under Subjects &amp; Teachers.' : 'Ask the head teacher or deputy to add them under Subjects &amp; Teachers.'}</div>` : ''}
      ${s.newSubjects.length ? `<div class="notice" style="margin-bottom:16px;"><strong>New subjects will be created:</strong> ${s.newSubjects.map(escapeHtml).join(', ')}.</div>` : ''}
      ${s.marksReplacing ? `<p class="pill yellow" style="display:inline-block;margin-bottom:14px;">${s.marksReplacing} of these marks replace draft marks already saved for the same exam.</p>` : ''}
      ${s.ignoredColumns.length ? `<p style="color:var(--ink-soft);font-size:.9rem;">Columns ignored: ${s.ignoredColumns.map(escapeHtml).join(', ')}.</p>` : ''}
      ${s.subjects.length ? `<h4>By subject</h4>
        <div class="table-scroll"><table class="feetable compact" style="max-width:640px;"><thead><tr><th>Subject</th><th>Out of</th><th>Marks saved</th><th>Not done (skipped)</th></tr></thead>
        <tbody>${s.subjects.map(x => `<tr><td>${escapeHtml(x.name)} ${x.isNew ? '<span class="pill yellow">new subject</span>' : ''}</td><td>${x.outOf}</td><td>${x.marks}</td><td>${x.notTaken}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${s.classes.length ? `<h4 style="margin-top:22px;">By class</h4>
        <div class="table-scroll"><table class="feetable compact" style="max-width:460px;"><thead><tr><th>Class</th><th>Learners</th><th>Marks</th></tr></thead>
        <tbody>${s.classes.map(c => `<tr><td>${escapeHtml(c.name)}</td><td>${c.learners}</td><td>${c.marks}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${s.grades.length ? `<h4 style="margin-top:22px;">Grades these marks will get</h4><p>${s.grades.map(g => `${levelPill(g.grade)} <span class="mono">${g.count}</span>`).join(' &nbsp; ')}</p>` : ''}
      ${plan.groupIssues.length ? `<h4 style="margin-top:22px;">Subjects that cannot be saved</h4>
        <div class="table-scroll"><table class="feetable compact"><thead><tr><th>Class</th><th>Subject</th><th>Marks held back</th><th>Why</th></tr></thead>
        <tbody>${plan.groupIssues.map(g => `<tr><td>${escapeHtml(g.className)}</td><td>${escapeHtml(g.subject)}</td><td>${g.marks}</td><td>${escapeHtml(g.reason)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${plan.problems.length ? `<h4 style="margin-top:22px;">Rows that need fixing (${plan.problems.length})</h4>
        <p style="color:var(--ink-soft);max-width:66ch;">Row numbers are the row in your sheet (the heading is row 1). Only the cells named here are affected — the learner's other subjects are fine.</p>
        <div class="table-scroll"><table class="feetable compact"><thead><tr><th>Row</th><th>Learner</th><th>Problem</th></tr></thead><tbody>${bad}</tbody></table></div>
        ${plan.problems.length > 100 ? `<p style="color:var(--ink-soft);">…and ${plan.problems.length - 100} more. Fix these first, then check again.</p>` : ''}` : ''}
      ${plan.warnings.length ? `<details style="margin-top:18px;"><summary>${plan.warnings.length} learner${plan.warnings.length === 1 ? '' : 's'} with no marks at all (not a problem)</summary>
        <ul>${plan.warnings.slice(0, 50).map(w => `<li>Row ${w.row} ${escapeHtml(w.learner || '')}</li>`).join('')}</ul></details>` : ''}
      <div style="margin-top:26px;">
        ${plan.blocking ? `<label class="dc-item" style="max-width:680px;border:0;margin-bottom:10px;"><input type="checkbox" id="mi-skip"><span><strong>Skip the problems and save the rest as a draft</strong><br><span class="dc-desc">Whatever is listed above is left out. Fix it in your sheet and import again — drafts are updated, not duplicated. The exams stay drafts so the rest can still be added.</span></span></label>` : ''}
        <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;">
          <button class="btn sun" id="mi-go" type="button" ${s.marksToSave && !plan.blocking ? '' : 'disabled'}>${going(s.marksToSave, s.saveAs)}</button>
          <span style="font-family:var(--mono);font-size:.8rem;color:var(--ink-soft);">${!s.marksToSave ? 'There are no marks to save.' : plan.blocking ? 'Fix the problems, or tick the box above.' : 'No problems found.'}</span>
        </div>
      </div>`;
    const go = resultEl.querySelector('#mi-go'), skip = resultEl.querySelector('#mi-skip');
    if (skip) skip.addEventListener('change', () => {
      go.disabled = !(skip.checked && s.marksToSave);
      go.textContent = going(s.marksToSave, skip.checked ? 'draft' : s.saveAs);
    });
    go.addEventListener('click', () => doImport(plan, go, skip && skip.checked));
  }

  async function doImport(plan, btn, skipProblems) {
    const s = plan.summary;
    const mode = skipProblems ? 'draft' : s.saveAs;
    const what = mode === 'approve' ? ' and approve them — parents will see these results straight away' : mode === 'submit' ? ' and send them for approval' : ' as a draft';
    if (!confirm(`Save ${s.marksToSave} marks for “${s.assessmentName}” (${s.term})${what}?`)) return;
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Saving… (this can take a few seconds)';
    try {
      const r = await apiRequest('/import/marks', { method: 'POST', body: { ...settings(), skipProblems: !!skipProblems } });
      showResult(r);
      LAZY_DONE.delete('assessments');
      toast(`Saved ${r.saved} marks.`);
    } catch (err) {
      btn.disabled = false; btn.textContent = label;
      toast(err.message, true);
    }
  }

  function showResult(r) {
    const date = new Date().toISOString().slice(0, 10);
    const next = r.status === 'approved' ? 'They are approved, so parents can see them and they appear on the class results sheets.'
      : r.status === 'submitted' ? (wide ? 'They are waiting under <strong>Result Approvals</strong>.' : 'They are now with the head teacher or deputy under Result Approvals. Parents will see them once approved.')
      : (wide ? 'They are drafts. Open <strong>Result Approvals</strong> once they have been sent for approval, or import the sheet again with “Approve straight away”.' : 'They are saved as drafts. Open <strong>Marks &amp; Assessments</strong> to check them and send them for approval, or import again with “Send for approval”.');
    resultEl.innerHTML = `
      <div class="notice" style="border-color:var(--forest);">
        <strong>Done — ${r.saved} mark${r.saved === 1 ? '' : 's'} saved</strong> for “${escapeHtml(r.exam)}” (${escapeHtml(r.term)}), each graded on the CBC scale. ${next}
        ${r.assessmentsCreated ? ` ${r.assessmentsCreated} new exam${r.assessmentsCreated === 1 ? '' : 's'} (class + subject) created.` : ''}${r.createdSubjects.length ? ` New subjects created: ${r.createdSubjects.map(escapeHtml).join(', ')}.` : ''}${r.replaced ? ` ${r.replaced} replaced earlier draft marks.` : ''}
        ${r.notTakenCells ? ` ${r.notTakenCells} subject cell${r.notTakenCells === 1 ? ' was' : 's were'} left blank and skipped (not done).` : ''}
        ${r.keptAsDraftBecauseOfProblems ? ' <strong>Because some rows were skipped, the marks were kept as drafts</strong> — fix the sheet and import it again, then send for approval.' : ''}
      </div>
      ${r.skipped.length || r.groupIssues.length ? `<div class="dl-actions" style="margin-top:16px;"><button class="btn ghost small" id="mi-skipped" type="button">Download the ${r.skipped.length + r.groupIssues.length} skipped item${r.skipped.length + r.groupIssues.length === 1 ? '' : 's'} with reasons (.csv)</button></div>` : ''}
      <h4 style="margin-top:26px;">Saved by subject</h4>
      <div class="table-scroll"><table class="feetable compact" style="max-width:420px;"><thead><tr><th>Subject</th><th>Marks</th></tr></thead>
      <tbody>${r.subjects.filter(x => x.marks).map(x => `<tr><td>${escapeHtml(x.name)}</td><td>${x.marks}</td></tr>`).join('')}</tbody></table></div>`;
    const sk = resultEl.querySelector('#mi-skipped');
    if (sk) sk.addEventListener('click', () => downloadTextFile(`marks-skipped-${date}.csv`,
      ['Row,Learner,Admission number,Problem',
        ...r.skipped.map(p => [p.row, p.learner, p.admissionNumber, p.problems.join('; ')].map(csvCell).join(',')),
        ...r.groupIssues.map(g => ['', '', '', `${g.className} · ${g.subject} (${g.marks} marks): ${g.reason}`].map(csvCell).join(','))].join('\r\n') + '\r\n'));
    // the pasted marks are personal data — drop them once saved
    textEl.value = ''; fileEl.value = '';
    hintEl.textContent = 'Saved. Choose or paste another sheet to add more.';
    resultEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

async function renderDataCenter() {
  const el = document.querySelector('#data-content');
  let sections, terms;
  try {
    [{ sections }, { terms }] = await Promise.all([apiRequest('/exports/catalog'), apiRequest('/academic/terms')]);
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load the download options: ${escapeHtml(err.message)}</div>`;
    return;
  }
  const cur = terms.find(t => t.is_current) || terms[0] || null;
  const termLabel = t => `${t.academic_year_name} ${t.name}`;
  const groups = [...new Set(sections.map(s => s.group))];
  const q = (keys, withTerm) => `/exports/workbook?sections=${keys}${withTerm && cur ? `&termId=${cur.id}` : ''}`;

  el.innerHTML = `
    <div class="notice" style="margin-bottom:22px;">
      <strong>Handle with care.</strong> These files contain personal details of children, parents and staff. Keep them somewhere safe, share them only with people who need them, and delete copies you no longer need. Passwords are never included — they can't be read by anyone. Every download is recorded in the Audit Log.
    </div>

    <h3>Quick downloads</h3>
    <div class="dl-actions dc-quick">
      <button class="btn sun small" type="button" data-url="${q('all', true)}" data-name="school-data.xlsx" ${cur ? '' : 'disabled'}>Whole school — everything${cur ? ` (${escapeHtml(termLabel(cur))})` : ''}</button>
      <button class="btn sun small" type="button" data-url="${q('results,marks', true)}" data-name="results.xlsx" ${cur ? '' : 'disabled'}>All students' results${cur ? ` — ${escapeHtml(termLabel(cur))}` : ''}</button>
      <button class="btn ghost small" type="button" data-url="${q('learners,parents', false)}" data-name="learners-parents.xlsx">Learners &amp; parents</button>
      <button class="btn ghost small" type="button" data-url="${q('fees,payments,expenses', true)}" data-name="finance.xlsx" ${cur ? '' : 'disabled'}>Fees &amp; money${cur ? ` — ${escapeHtml(termLabel(cur))}` : ''}</button>
    </div>
    ${cur ? '' : '<p class="pill yellow" style="display:inline-block;margin-top:6px;">No term is set up yet, so term-based downloads are unavailable.</p>'}

    <h3 style="margin-top:34px;">Choose exactly what to download</h3>
    <div class="inline-form" style="margin-bottom:10px;">
      <div class="form-field"><label>Term (for results, marks, attendance and money)</label>
        <select id="dc-term"><option value="all">All terms</option>${terms.map(t => `<option value="${t.id}" ${cur && t.id === cur.id ? 'selected' : ''}>${escapeHtml(termLabel(t))}${t.is_current ? ' (current)' : ''}</option>`).join('')}</select>
      </div>
      <button class="btn ghost small" id="dc-all" type="button">Select all</button>
      <button class="btn ghost small" id="dc-none" type="button">Clear</button>
    </div>
    <div class="dc-groups">
      ${groups.map(g => `<fieldset class="dc-group"><legend>${escapeHtml(g)}</legend>
        ${sections.filter(s => s.group === g).map(s => `<label class="dc-item">
          <input type="checkbox" class="dc-check" value="${escapeHtml(s.key)}" data-needs-term="${s.needsTerm ? '1' : ''}">
          <span><strong>${escapeHtml(s.title)}</strong>${s.needsTerm ? ' <span class="pill">per term</span>' : ''}<br><span class="dc-desc">${escapeHtml(s.description || '')}</span></span>
        </label>`).join('')}
      </fieldset>`).join('')}
    </div>
    <div style="margin-top:18px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
      <button class="btn sun" id="dc-download" type="button" disabled>Download selected (.xlsx)</button>
      <span id="dc-hint" style="font-family:var(--mono);font-size:.8rem;color:var(--ink-soft);">Tick at least one item.</span>
    </div>`;

  el.querySelectorAll('.dc-quick button').forEach(b => b.addEventListener('click', e => downloadFile(b.dataset.url, b.dataset.name, e.currentTarget)));

  const checks = [...el.querySelectorAll('.dc-check')];
  const termSel = el.querySelector('#dc-term');
  const btn = el.querySelector('#dc-download');
  const hint = el.querySelector('#dc-hint');
  const refresh = () => {
    const picked = checks.filter(c => c.checked).map(c => c.value);
    let problem = '';
    if (!picked.length) problem = 'Tick at least one item.';
    else if (picked.includes('results') && termSel.value === 'all') problem = 'Class result sheets are for one term — pick a term above.';
    btn.disabled = !!problem;
    hint.textContent = problem || `${picked.length} item${picked.length === 1 ? '' : 's'} selected.`;
  };
  checks.forEach(c => c.addEventListener('change', refresh));
  termSel.addEventListener('change', refresh);
  el.querySelector('#dc-all').addEventListener('click', () => { checks.forEach(c => { c.checked = true; }); refresh(); });
  el.querySelector('#dc-none').addEventListener('click', () => { checks.forEach(c => { c.checked = false; }); refresh(); });
  btn.addEventListener('click', e => {
    const picked = checks.filter(c => c.checked).map(c => c.value).join(',');
    downloadFile(`/exports/workbook?sections=${picked}&termId=${termSel.value}`, 'school-export.xlsx', e.currentTarget).then(refresh);
  });
}

/* ===================== CLASS TEACHER: DOWNLOADS ===================== */

async function renderDownloadsSection(ctClasses) {
  const wrap = document.querySelector('#downloads-wrap');
  if (document.querySelector('#dl-class')) { loadClassDownloads(); return; } // already built — just refresh the data
  wrap.innerHTML = `
    <div class="inline-form">
      <div class="form-field"><label>Class</label>
        <select id="dl-class">${ctClasses.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select>
      </div>
    </div>
    <div id="dl-body"></div>`;
  document.querySelector('#dl-class').addEventListener('change', loadClassDownloads);
  loadClassDownloads();
}

async function loadClassDownloads() {
  const classId = document.querySelector('#dl-class').value;
  const body = document.querySelector('#dl-body');
  body.innerHTML = '<div class="loading">Loading…</div>';
  let data;
  try {
    data = await apiRequest(`/classes/${classId}/roster`);
  } catch (err) {
    body.innerHTML = `<div class="empty-state">Could not load this class: ${escapeHtml(err.message)}</div>`;
    return;
  }
  const cls = { name: data.className };
  const students = groupRoster(data.roster);
  const today = new Date().toISOString().slice(0, 10);
  let terms = [];
  try { ({ terms } = await apiRequest('/academic/terms')); } catch (err) { /* results block shows its own empty state */ }
  const defaultTermId = (terms.find(t => t.is_current) || terms[0] || {}).id;
  const rows = students.flatMap(st => (st.parents.length ? st.parents : [null]).map((p, i) => ({ st, p, first: i === 0 })));

  body.innerHTML = `
    <div class="dl-actions">
      <a class="btn sun small" href="/api/classes/${classId}/roster/export" download>Download class roster (CSV)</a>
    </div>

    <h3 style="margin-top:28px;">Class results sheet</h3>
    <p style="max-width:66ch;color:var(--ink-soft);">Each learner's average per subject with the CBC level (EE1 – BE2), total points, mean level and class position. Only results the head teacher has approved are included. Download it as an Excel sheet to keep, sort or print.</p>
    ${terms.length ? `
    <div class="inline-form">
      <div class="form-field"><label>Term</label>
        <select id="dl-res-term">${terms.map(t => `<option value="${t.id}" ${t.id === defaultTermId ? 'selected' : ''}>${escapeHtml(t.academic_year_name)} ${escapeHtml(t.name)}${t.is_current ? ' (current)' : ''}</option>`).join('')}</select>
      </div>
      <button class="btn sun small" id="dl-res-xlsx" type="button">Download Excel (.xlsx)</button>
      <button class="btn ghost small" id="dl-res-pdf" type="button">Download PDF</button>
    </div>
    <div id="dl-res-result"></div>` : `<div class="empty-state">No terms have been set up yet, so there are no results to show.</div>`}
    <div class="notice" style="margin:14px 0;">
      <strong>About passwords:</strong> they are stored one-way encrypted, so nobody — not the school, not the developer, not the database — can read a password back, even after a parent changes it. That's what keeps accounts safe. If a parent forgets or loses theirs, press <strong>Reset password</strong> next to their name to issue a new temporary one.
    </div>
    <div id="dl-reset-result"></div>

    <h3>Learners &amp; parents — ${escapeHtml(cls.name)} (${students.length} learner${students.length === 1 ? '' : 's'})</h3>
    ${students.length ? `<div class="table-scroll"><table class="feetable compact">
      <thead><tr><th>Learner</th><th>Adm. no.</th><th>Birth cert. no.</th><th>Parent / guardian</th><th>Phone</th><th>Email</th><th>ID no.</th><th></th></tr></thead>
      <tbody>${rows.map(({ st, p, first }) => `<tr>
        <td>${first ? escapeHtml(st.full_name) : ''}</td>
        <td class="nw">${first ? escapeHtml(st.admission_number) : ''}</td>
        <td class="nw">${first ? escapeHtml(st.birth_certificate_no || '') : ''}</td>
        <td>${p ? `${escapeHtml(p.full_name)} <span style="color:var(--ink-soft);">(${escapeHtml(p.relationship || '')})</span>` : '<span class="pill yellow" style="white-space:nowrap;">No parent yet</span>'}</td>
        <td>${p ? escapeHtml(p.phone || '') : ''}</td><td>${p ? escapeHtml(p.email || '') : ''}</td><td>${p ? escapeHtml(p.id_number || '') : ''}</td>
        <td><div class="row-actions">
          ${first ? `<a class="btn ghost small" href="/api/reports/students/${st.id}/results.pdf" download>Results PDF</a>` : ''}
          ${p ? `<button class="btn ghost small dl-reset" type="button" data-id="${p.id}" data-name="${escapeHtml(p.full_name)}">Reset password</button>` : ''}
        </div></td></tr>`).join('')}</tbody>
    </table></div>` : '<div class="empty-state">No learners in this class yet — register them under Register Student/Parent.</div>'}

    <h3 style="margin-top:32px;">Attendance by date</h3>
    <div class="inline-form">
      <div class="form-field"><label>Date</label><input id="dl-att-date" type="date" value="${today}" max="${today}"></div>
      <button class="btn ghost small" id="dl-att-preview" type="button">Preview</button>
      <a class="btn ghost small" id="dl-att-download" href="/api/attendance/class/${classId}/date/${today}/export" download>Download CSV</a>
    </div>
    <div id="dl-att-result"></div>`;

  const termSel = document.querySelector('#dl-res-term');
  if (termSel) {
    const refreshSheet = () => loadResultsSheet(classId, termSel.value);
    termSel.addEventListener('change', refreshSheet);
    document.querySelector('#dl-res-xlsx').addEventListener('click', e => downloadFile(`/reports/classes/${classId}/results.xlsx?termId=${termSel.value}`, 'class-results.xlsx', e.currentTarget));
    document.querySelector('#dl-res-pdf').addEventListener('click', e => downloadFile(`/reports/classes/${classId}/results.pdf?termId=${termSel.value}`, 'class-results.pdf', e.currentTarget));
    refreshSheet();
  }

  body.querySelectorAll('.dl-reset').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm(`Issue a new temporary password for ${btn.dataset.name}? It is emailed to them, and their current password will stop working.`)) return;
    try {
      const res = await apiRequest(`/parents/${btn.dataset.id}/reset-password`, { method: 'POST' });
      document.querySelector('#dl-reset-result').innerHTML = res.emailed
        ? `<div class="notice" style="border-left:4px solid var(--ok);">A new temporary password for <strong>${escapeHtml(btn.dataset.name)}</strong> has been emailed to ${escapeHtml(res.sentTo)}. They'll be asked to choose their own at next login.</div>`
        : `<div class="notice" style="border-left:4px solid var(--sun);">${escapeHtml(res.message)}<br>New temporary password for <strong>${escapeHtml(btn.dataset.name)}</strong>: <code style="font-size:1.05rem;">${escapeHtml(res.temporaryPassword)}</code><br>Shown only once. They'll be asked to choose their own at next login.</div>`;
    } catch (err) { toast(formatApiError(err), true); }
  }));

  const dateInput = document.querySelector('#dl-att-date');
  const syncDownload = () => { document.querySelector('#dl-att-download').href = `/api/attendance/class/${classId}/date/${dateInput.value}/export`; };
  dateInput.addEventListener('change', syncDownload);
  document.querySelector('#dl-att-preview').addEventListener('click', async () => {
    const out = document.querySelector('#dl-att-result');
    if (!dateInput.value) { toast('Pick a date first.', true); return; }
    out.innerHTML = '<div class="loading">Loading…</div>';
    try {
      const { attendance } = await apiRequest(`/attendance/class/${classId}/date/${dateInput.value}`);
      const byId = new Map(attendance.map(a => [a.student_id, a]));
      const counts = { present: 0, absent: 0, late: 0, 'not marked': 0 };
      const lines = students.map(st => {
        const a = byId.get(st.id);
        const status = a ? a.status : 'not marked';
        counts[status] += 1;
        return `<tr><td>${escapeHtml(st.full_name)}</td><td>${escapeHtml(st.admission_number)}</td>
          <td><span class="pill ${{ present: 'green', absent: 'red' }[status] || 'yellow'}">${status}</span></td>
          <td>${escapeHtml(a?.remark || '')}</td></tr>`;
      });
      out.innerHTML = `
        <p style="font-family:var(--mono);font-size:.82rem;margin:8px 0;">${fmtDate(dateInput.value)} — Present ${counts.present} · Late ${counts.late} · Absent ${counts.absent} · Not marked ${counts['not marked']}</p>
        <div class="table-scroll"><table class="feetable"><thead><tr><th>Learner</th><th>Adm. no.</th><th>Status</th><th>Remark</th></tr></thead><tbody>${lines.join('')}</tbody></table></div>`;
    } catch (err) { out.innerHTML = `<div class="empty-state">Could not load attendance: ${escapeHtml(err.message)}</div>`; }
  });
}

// On-screen version of the downloadable class results sheet (same data, same calculation).
async function loadResultsSheet(classId, termId) {
  const out = document.querySelector('#dl-res-result');
  if (!out) return;
  out.innerHTML = '<div class="loading">Loading…</div>';
  try {
    const r = await apiRequest(`/reports/classes/${classId}/results?termId=${termId}`);
    if (!r.subjects.length) {
      out.innerHTML = `<div class="empty-state">No approved results for ${escapeHtml(r.term.name)} yet. Marks appear here once the head teacher approves them.</div>`;
      return;
    }
    const subjCols = r.subjects.map(s => `<th colspan="1">${escapeHtml(s.name)}</th>`).join('');
    const cell = sc => sc ? `<td class="nw">${Number(sc.pct).toFixed(1)} ${levelPill(sc.grade)}</td>` : '<td>—</td>';
    const rows = r.learners.map(l => `<tr>
      <td>${l.position ?? '—'}</td><td>${escapeHtml(l.full_name)}</td><td class="nw">${escapeHtml(l.admission_number)}</td>
      ${r.subjects.map(s => cell(l.scores[s.id])).join('')}
      <td><strong>${l.totalPoints ?? '—'}</strong></td><td><strong>${l.averagePct != null ? Number(l.averagePct).toFixed(1) : '—'}</strong></td><td>${levelPill(l.meanGrade)}</td></tr>`).join('');
    const meanRow = `<tr class="mean-row"><td></td><td colspan="2"><strong>Class mean</strong></td>
      ${r.subjects.map(s => cell(r.classMeans[s.id])).join('')}<td></td>
      <td><strong>${r.classAverage ? Number(r.classAverage.pct).toFixed(1) : '—'}</strong></td><td>${levelPill(r.classAverage?.grade)}</td></tr>`;
    out.innerHTML = `
      <p style="font-family:var(--mono);font-size:.82rem;margin:8px 0;">${escapeHtml(r.class.name)} · ${escapeHtml(r.term.name)} · ${r.learners.length} learner${r.learners.length === 1 ? '' : 's'} · ${r.subjects.length} subject${r.subjects.length === 1 ? '' : 's'}</p>
      <div class="table-scroll"><table class="feetable compact results-table">
        <thead><tr><th>Pos</th><th>Learner</th><th>Adm. no.</th>${subjCols}<th>Total pts</th><th>Avg %</th><th>Level</th></tr></thead>
        <tbody>${rows}${meanRow}</tbody>
      </table></div>
      ${gradingKeyHtml(r.scale)}`;
  } catch (err) { out.innerHTML = `<div class="empty-state">Could not load the results sheet: ${escapeHtml(err.message)}</div>`; }
}

async function loadClassesAndFees() {
  const el = document.querySelector('#classes-content');
  let classes;
  try {
    ({ classes } = await apiRequest('/classes'));
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load classes: ${escapeHtml(err.message)}</div>`;
    return;
  }
  if (!CURRENT_TERM) {
    el.innerHTML = `<div class="empty-state">No current term configured — fee collection figures need a current term to compute.</div>`;
    return;
  }

  const rows = await Promise.all(classes.map(async c => {
    try {
      const s = await apiRequest(`/fees/classes/${c.id}/summary?termId=${CURRENT_TERM.id}`);
      return { id: c.id, name: c.name, teacher: c.class_teacher_name, learners: c.learner_count, ...s };
    } catch {
      return { id: c.id, name: c.name, teacher: c.class_teacher_name, learners: c.learner_count, totalPaid: 0, totalOutstanding: 0, collectionRate: null };
    }
  }));

  el.innerHTML = `
    <table class="feetable">
      <thead><tr><th>Class</th><th>Class Teacher</th><th>Learners</th><th>Collected</th><th>Outstanding</th><th>Rate</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.teacher || '—')}</td><td>${r.learners}</td>
        <td>${fmtMoney(r.totalPaid)}</td><td>${fmtMoney(r.totalOutstanding)}</td><td>${r.collectionRate != null ? r.collectionRate + '%' : '—'}</td>
      </tr>`).join('')}</tbody>
    </table>
    <form id="payment-form" class="inline-form" style="margin-top:20px;">
      <div class="form-field"><label>Class</label>
        <select id="pf-class">${classes.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select>
      </div>
      <div class="form-field" style="min-width:220px;"><label>Student</label><select id="pf-student"><option>Loading…</option></select></div>
      <div class="form-field"><label>Amount (KES)</label><input id="pf-amount" type="number" min="1" required></div>
      <div class="form-field"><label>Paid by</label>
        <select id="pf-method"><option value="mpesa">M-Pesa</option><option value="bank">Bank</option><option value="cash">Cash</option><option value="cheque">Cheque</option></select>
      </div>
      <div class="form-field"><label>Reference</label><input id="pf-ref" placeholder="M-Pesa code, bank slip or receipt no."></div>
      <button class="btn sun small" type="submit">Record Payment</button>
    </form>`;

  const classSelect = document.querySelector('#pf-class');
  const studentSelect = document.querySelector('#pf-student');
  async function refreshPaymentStudents() {
    studentSelect.innerHTML = '<option>Loading…</option>';
    try {
      const { students } = await apiRequest(`/students?classId=${classSelect.value}`);
      studentSelect.innerHTML = students.length
        ? students.map(s => `<option value="${s.id}">${escapeHtml(s.full_name)} (${escapeHtml(s.admission_number)})</option>`).join('')
        : '<option value="">No learners in this class</option>';
    } catch { studentSelect.innerHTML = '<option value="">Could not load</option>'; }
  }
  classSelect.addEventListener('change', refreshPaymentStudents);
  refreshPaymentStudents();

  document.querySelector('#payment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!studentSelect.value) { toast('Choose a learner first.', true); return; }
    try {
      await apiRequest('/fees/payments', { method: 'POST', body: {
        studentId: studentSelect.value, termId: CURRENT_TERM.id,
        amount: Number(document.querySelector('#pf-amount').value),
        method: document.querySelector('#pf-method').value,
        reference: document.querySelector('#pf-ref').value.trim() || undefined,
      }});
      toast('Payment recorded.');
      loadClassesAndFees();
      loadFinanceDashboard(); // refresh the Overview figures if this is the finance portal
    } catch (err) { toast(formatApiError(err), true); }
  });
}

async function renderAddTimetableForm(wrapSelector, contentSelector) {
  const wrap = document.querySelector(wrapSelector);
  let teachers, classes, subjects;
  try {
    [{ teachers }, { classes }, { subjects }] = await Promise.all([
      apiRequest('/classes/teachers'),
      apiRequest('/classes'),
      apiRequest('/classes/subjects'),
    ]);
  } catch (err) {
    wrap.innerHTML = `<div class="empty-state">Could not load form data: ${escapeHtml(err.message)}</div>`;
    return;
  }
  if (!teachers.length) {
    wrap.innerHTML = `<div class="empty-state">No teaching staff yet — ask the head teacher to add one, then assign them to a class and subject under Classes, before scheduling.</div>`;
    return;
  }

  wrap.innerHTML = `
    <form id="timetable-form" class="inline-form">
      <div class="form-field" style="min-width:170px;"><label>Teacher</label>
        <select id="tt-teacher">${teachers.map(t => `<option value="${t.id}">${escapeHtml(t.full_name)}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>Class</label>
        <select id="tt-class">${classes.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>Subject</label>
        <select id="tt-subject">${subjects.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>Day</label>
        <select id="tt-day">${DAY_NAMES.slice(1).map((d, i) => `<option value="${i + 1}">${d}</option>`).join('')}</select>
      </div>
      <div class="form-field"><label>Start</label><input id="tt-start" type="time" value="08:00" required></div>
      <div class="form-field"><label>End</label><input id="tt-end" type="time" value="08:40" required></div>
      <button class="btn sun small" type="submit">Add Slot</button>
    </form>
    <p style="font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);margin-top:6px;">The teacher must already be assigned to that class and subject under Classes before a slot can be added.</p>`;

  document.querySelector('#timetable-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/timetable', { method: 'POST', body: {
        teacherId: document.querySelector('#tt-teacher').value,
        classId: Number(document.querySelector('#tt-class').value),
        subjectId: Number(document.querySelector('#tt-subject').value),
        dayOfWeek: Number(document.querySelector('#tt-day').value),
        startTime: document.querySelector('#tt-start').value,
        endTime: document.querySelector('#tt-end').value,
      }});
      toast('Timetable slot added.');
      loadTimetableList(contentSelector, true);
    } catch (err) { toast(formatApiError(err), true); }
  });
}

// `editable` controls whether Remove buttons render at all — the admin's view is read-only
// (head/deputy head can see the schedule but the API itself won't let them delete a slot, so
// showing a button that would just 403 is worse than not showing one), the senior teacher's is not.
async function loadTimetableList(contentSelector, editable) {
  const el = document.querySelector(contentSelector);
  try {
    const { slots } = await apiRequest('/timetable');
    el.innerHTML = slots.length ? `
      <table class="feetable">
        <thead><tr><th>Day</th><th>Time</th><th>Teacher</th><th>Class</th><th>Subject</th>${editable ? '<th></th>' : ''}</tr></thead>
        <tbody>${slots.map(s => `<tr>
          <td>${DAY_NAMES[s.day_of_week]}</td><td>${s.start_time.slice(0, 5)}–${s.end_time.slice(0, 5)}</td>
          <td>${escapeHtml(s.teacher_name)}</td><td>${escapeHtml(s.class_name)}</td><td>${escapeHtml(s.subject_name)}</td>
          ${editable ? `<td><button class="btn small ghost remove-slot-btn" data-id="${s.id}">Remove</button></td>` : ''}
        </tr>`).join('')}</tbody>
      </table>` : `<div class="empty-state">No timetable slots have been added yet.</div>`;
    if (editable) {
      el.querySelectorAll('.remove-slot-btn').forEach(b => b.addEventListener('click', async () => {
        try { await apiRequest(`/timetable/${b.dataset.id}`, { method: 'DELETE' }); loadTimetableList(contentSelector, editable); }
        catch (err) { toast(formatApiError(err), true); }
      }));
    }
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load timetable: ${escapeHtml(err.message)}</div>`;
  }
}

async function setupAdminAnnouncements() {
  const formHtml = `
    <form id="ann-form" class="inline-form" style="margin-bottom:24px;">
      <div class="form-field"><label>Type</label>
        <select id="ann-type"><option value="announcement">Announcement</option><option value="event">Event</option><option value="activity">Activity</option></select>
      </div>
      <div class="form-field" style="min-width:200px;"><label>Title</label><input id="ann-title" required></div>
      <div class="form-field" style="min-width:240px;"><label>Details</label><input id="ann-body" required></div>
      <div class="form-field"><label style="display:flex;align-items:center;gap:6px;font-weight:400;"><input type="checkbox" id="ann-public" style="width:auto;"> Show on public website</label></div>
      <button class="btn sun small" type="submit">Post School-wide</button>
    </form>`;
  await loadAnnouncements('#announcements-content', formHtml);
  const form = document.querySelector('#ann-form');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/announcements', { method: 'POST', body: {
        type: document.querySelector('#ann-type').value,
        title: document.querySelector('#ann-title').value.trim(),
        body: document.querySelector('#ann-body').value.trim(),
        isPublic: document.querySelector('#ann-public').checked,
      }});
      toast('Announcement posted.');
      setupAdminAnnouncements();
    } catch (err) { toast(formatApiError(err), true); }
  });
}

async function loadAuditLog() {
  const el = document.querySelector('#audit-content');
  try {
    const { auditLogs } = await apiRequest('/audit-logs?limit=25');
    el.innerHTML = `
      <table class="feetable">
        <thead><tr><th>Time</th><th>User</th><th>Action</th></tr></thead>
        <tbody>${auditLogs.length ? auditLogs.map(l => `<tr><td>${new Date(l.created_at).toLocaleString()}</td><td>${escapeHtml(l.actor_name || 'System')}</td><td>${escapeHtml(l.action)}</td></tr>`).join('') : '<tr><td colspan="3">No activity recorded yet.</td></tr>'}</tbody>
      </table>`;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load audit log: ${escapeHtml(err.message)}</div>`;
  }
}

async function renderFinancePanel() {
  setNav([
    { id: 'overview', label: 'Overview' },
    { id: 'fees', label: 'Fee Collection (Money In)' },
    { id: 'income', label: 'Other Income (Money In)' },
    { id: 'expenditure', label: 'Expenditure (Money Out)' },
    { id: 'cashbook', label: 'Cash Book' },
    { id: 'students-by-class', label: 'Students by Class' },
  ]);
  document.querySelector('#panel-root').innerHTML = `
    <section id="overview" class="section-block active-section">
      <div class="dash-top"><div><span class="eyebrow">Finance Dashboard</span><h1>Welcome, ${escapeHtml(CURRENT_USER.full_name)}</h1></div><div class="fin-asof" id="fin-asof"></div></div>
      <div id="fin-dashboard"><div class="loading">Loading…</div></div>
    </section>

    <section id="fees" class="section-block">
      <h2>Fee Collection by Class</h2>
      <div id="classes-content"><div class="loading">Loading…</div></div>
    </section>

    <section id="income" class="section-block">
      <h2>Record Other Income</h2>
      <p style="max-width:68ch;color:var(--ink-soft);">Money paid into the school's account that is <strong>not school fees</strong>: government capitation, donations, hire of facilities, and so on. (Fees are recorded under Fee Collection.) Entries cannot be changed once recorded, so check the amount before you save.</p>
      <div id="add-income-wrap"></div>
      <h2 style="margin-top:36px;">Other Income History</h2>
      <div id="income-content"><div class="loading">Loading…</div></div>
    </section>

    <section id="expenditure" class="section-block">
      <h2>Record an Expense</h2>
      <p style="max-width:68ch;color:var(--ink-soft);">Money paid <strong>out</strong> of the school's account. Say how it was paid and to whom, so the cash book matches the bank and M-Pesa statements. Entries cannot be changed once recorded.</p>
      <div id="add-expense-wrap"></div>
      <h2 style="margin-top:36px;">Expense History</h2>
      <div id="expenses-content"><div class="loading">Loading…</div></div>
    </section>

    <section id="cashbook" class="section-block">
      <h2>Cash Book</h2>
      <p style="max-width:70ch;color:var(--ink-soft);">Every payment into and out of the school's account, in date order, with the balance after each one. School fees, other income and expenses all appear here automatically as they are recorded.</p>
      <div id="cashbook-content"><div class="loading">Loading…</div></div>
    </section>

    <section id="students-by-class" class="section-block">
      <h2>All Students, by Class</h2>
      <p style="max-width:62ch;color:var(--ink-soft);">Every class with its class teacher and learners. Open a class to see each learner and their parent/guardian contacts.</p>
      <div id="sbc-content"><div class="loading">Loading…</div></div>
    </section>
  `;
  loadFinanceDashboard();
  lazy('fees', loadClassesAndFees);
  lazy('income', renderIncomeSection);
  lazy('expenditure', () => { renderAddExpenseForm(); loadExpensesList(); });
  lazy('cashbook', () => renderCashBook('#cashbook-content'), { always: true });
  lazy('students-by-class', () => renderStudentsByClass('#sbc-content'), { always: true });
}

/* ===================== MESSAGES (staff) ===================== */
// The administration sees class teachers and teachers separately and can write to each, or to a whole group.
// A class teacher writes to the administration and the teachers of their class; a subject teacher to the
// administration and the class teachers of the classes they teach in. The server decides who may write to whom
// (backend/src/services/messaging.js); this screen only shows what it offers.
const MESSAGING_ROLES_UI = ['super_admin', 'head_teacher', 'deputy_head_teacher', 'senior_teacher', 'teacher'];
let MSG_UNREAD = 0, MSG_BADGE_TIMER = null, MSG = null;

function applyMessageBadge() {
  const a = document.querySelector('#nav-list a[data-target="messages"]');
  if (!a) return;
  let b = a.querySelector('.nav-badge');
  if (!MSG_UNREAD) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement('span'); b.className = 'nav-badge'; a.appendChild(b); }
  b.textContent = MSG_UNREAD > 99 ? '99+' : String(MSG_UNREAD);
  b.setAttribute('aria-label', `${MSG_UNREAD} unread message${MSG_UNREAD === 1 ? '' : 's'}`);
}
async function refreshMessageBadge() {
  try { MSG_UNREAD = (await apiRequest('/messages/unread-count')).unread; applyMessageBadge(); } catch (e) { /* the badge is a convenience */ }
}
function startMessageBadge() {
  if (MSG_BADGE_TIMER || !MESSAGING_ROLES_UI.includes(CURRENT_USER.role)) return;
  setTimeout(refreshMessageBadge, 1500);
  MSG_BADGE_TIMER = setInterval(() => { if (!document.hidden) refreshMessageBadge(); }, 45000);
}

// On a computer, Enter sends and Shift+Enter starts a new line. On a phone or tablet Enter starts a new line, like WhatsApp,
// and the Send button sends.
const msgEnterSends = () => !window.matchMedia || window.matchMedia('(pointer: fine)').matches;
const msgInitials = (name) => (String(name).trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();
const msgClock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
function msgDay(iso) {
  const d = new Date(iso), now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  if (same(d, now)) return 'Today';
  if (same(d, yest)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
const msgWhen = (iso) => { const l = msgDay(iso); return l === 'Today' ? msgClock(iso) : l; };

function renderMessages(sel) {
  const el = document.querySelector(sel);
  if (!el) return;
  if (MSG && MSG.timer) clearInterval(MSG.timer);
  MSG = { el, contacts: null, active: null, convo: null, filter: '', timer: null };
  el.innerHTML = `
    <div class="msg-app" id="msg-app">
      <aside class="msg-side" aria-label="People you can write to">
        <div class="msg-search"><input type="search" id="msg-search" placeholder="Find someone…" aria-label="Find someone"></div>
        <div id="msg-list" class="msg-list"><div class="loading">Loading…</div></div>
      </aside>
      <section class="msg-main" id="msg-main">${msgEmptyMain()}</section>
    </div>`;
  el.querySelector('#msg-search').addEventListener('input', (e) => { MSG.filter = e.target.value.trim().toLowerCase(); renderMsgList(); });
  loadMsgContacts();
  MSG.timer = setInterval(msgTick, 15000);
}

const msgEmptyMain = () => `<div class="msg-empty"><strong>Choose someone on the left</strong><span>Each person has their own conversation. Broadcast channels reach a whole group at once.</span></div>`;

async function loadMsgContacts() {
  try {
    MSG.contacts = await apiRequest('/messages/contacts');
    MSG_UNREAD = MSG.contacts.unreadTotal; applyMessageBadge();
    renderMsgList();
  } catch (err) {
    const list = MSG && MSG.el.querySelector('#msg-list');
    if (list && !MSG.contacts) list.innerHTML = `<div class="empty-state">Could not load messages: ${escapeHtml(err.message)}</div>`;
  }
}

function renderMsgList() {
  const list = MSG.el.querySelector('#msg-list');
  if (!list || !MSG.contacts) return;
  const f = MSG.filter;
  const isActive = (it) => MSG.active && MSG.active.kind === it.kind && MSG.active.ref === (it.kind === 'group' ? it.key : it.id);
  const html = MSG.contacts.sections.map(sec => {
    const items = sec.items.filter(it => !f || `${it.name || it.title} ${it.detail || ''}`.toLowerCase().includes(f));
    if (f && !items.length) return '';
    const rows = items.map(it => {
      const title = it.kind === 'group' ? it.title : it.name;
      const ref = it.kind === 'group' ? it.key : it.id;
      return `<button type="button" class="msg-item${isActive(it) ? ' on' : ''}" data-kind="${it.kind}" data-ref="${escapeHtml(ref)}"><span class="msg-item-row">
        <span class="msg-avatar${it.kind === 'group' ? ' group' : ''}" aria-hidden="true">${it.kind === 'group' ? '≡' : escapeHtml(msgInitials(title))}</span>
        <span class="msg-item-body">
          <span class="msg-item-top"><strong>${escapeHtml(title)}</strong>${it.last ? `<time>${escapeHtml(msgWhen(it.last.at))}</time>` : ''}</span>
          <span class="msg-item-detail">${escapeHtml(it.detail || '')}${it.kind === 'group' && it.members != null ? ` · reaches ${it.members}` : ''}</span>
          ${it.last ? `<span class="msg-item-last">${it.last.mine ? 'You: ' : ''}${escapeHtml(it.last.text)}</span>` : ''}
        </span>
        ${it.unread ? `<span class="msg-unread" aria-label="${it.unread} unread">${it.unread}</span>` : ''}
      </span></button>`;
    }).join('');
    return `<div class="msg-section"><h3>${escapeHtml(sec.title)}</h3>${sec.note ? `<p class="msg-note">${escapeHtml(sec.note)}</p>` : ''}${rows || `<p class="msg-none">${escapeHtml(sec.empty || 'No one yet.')}</p>`}</div>`;
  }).join('');
  list.innerHTML = html || '<p class="msg-none">No one matches.</p>';
  list.querySelectorAll('.msg-item').forEach(b => b.addEventListener('click', () => openMsgConversation(b.dataset.kind, b.dataset.ref)));
}

async function openMsgConversation(kind, ref) {
  MSG.active = { kind, ref };
  MSG.el.querySelector('#msg-app').classList.add('show-main');
  renderMsgList();
  const main = MSG.el.querySelector('#msg-main');
  main.innerHTML = '<div class="loading" style="padding:24px;">Loading…</div>';
  try {
    const q = kind === 'group' ? `group=${encodeURIComponent(ref)}` : `userId=${encodeURIComponent(ref)}`;
    MSG.convo = await apiRequest(`/messages/conversation?${q}`);
  } catch (err) {
    main.innerHTML = `<div class="empty-state" style="margin:24px;">${escapeHtml(err.message)}</div>`;
    return;
  }
  renderMsgMain();
  msgScrollBottom();
  markMsgRead();
}

function msgThreadHtml(c) {
  let lastDay = '';
  const rows = c.messages.map(m => {
    const day = msgDay(m.created_at);
    const sep = day !== lastDay ? `<div class="msg-day"><span>${escapeHtml(day)}</span></div>` : '';
    lastDay = day;
    const mine = m.sender_id === c.myId;
    return `${sep}<div class="msg-row${mine ? ' mine' : ''}">
      <div class="msg-bubble">${c.kind === 'group' && !mine ? `<span class="msg-from">${escapeHtml(m.sender_name)}</span>` : ''}<div class="msg-text">${escapeHtml(m.body)}</div><time>${escapeHtml(msgClock(m.created_at))}</time></div>
    </div>`;
  }).join('');
  return `${c.hasMore ? '<button type="button" class="btn ghost small msg-older" id="msg-older">Show older messages</button>' : ''}${rows || '<p class="msg-none" style="text-align:center;margin:24px 0;">No messages yet. Say hello below.</p>'}`;
}

function renderMsgMain() {
  const c = MSG.convo;
  const main = MSG.el.querySelector('#msg-main');
  const item = MSG.contacts && MSG.contacts.sections.flatMap(s => s.items).find(it => (c.kind === 'group' ? it.key === c.groupKey : it.id === (c.other && c.other.id)));
  const sub = c.kind === 'group' ? `${c.description}${item && item.members != null ? ` · reaches ${item.members} people` : ''}` : (item && item.detail) || '';
  main.innerHTML = `
    <header class="msg-head">
      <button type="button" class="btn ghost small msg-back" id="msg-back">← People</button>
      <div><strong>${escapeHtml(c.title)}</strong><span>${escapeHtml(sub)}</span></div>
    </header>
    <div class="msg-thread" id="msg-thread" role="log" aria-live="polite">${msgThreadHtml(c)}</div>
    ${c.canReply ? `
      <form class="msg-compose" id="msg-compose">
        <textarea id="msg-input" rows="2" maxlength="4000" aria-label="Write a message" placeholder="${c.kind === 'group' ? `Write to ${escapeHtml(c.title.toLowerCase())}…` : 'Write a message…'}${msgEnterSends() ? '  (Enter to send, Shift+Enter for a new line)' : ''}"></textarea>
        <button class="btn sun" type="submit" id="msg-send">Send</button>
      </form>` : `<p class="msg-readonly">${c.kind === 'group'
        ? 'Only the school administration posts to this group. To answer, write to them privately from the list.'
        : 'This person can no longer be messaged.'}</p>`}`;
  main.querySelector('#msg-back').addEventListener('click', () => MSG.el.querySelector('#msg-app').classList.remove('show-main'));
  const older = main.querySelector('#msg-older');
  if (older) older.addEventListener('click', loadOlderMessages);
  const form = main.querySelector('#msg-compose');
  if (form) {
    const input = form.querySelector('#msg-input');
    form.addEventListener('submit', (e) => { e.preventDefault(); sendMsg(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && msgEnterSends()) { e.preventDefault(); sendMsg(); } });
    input.focus({ preventScroll: true });
  }
}

function msgScrollBottom() { const t = MSG.el.querySelector('#msg-thread'); if (t) t.scrollTop = t.scrollHeight; }

async function sendMsg() {
  const c = MSG.convo, input = MSG.el.querySelector('#msg-input'), btn = MSG.el.querySelector('#msg-send');
  const text = input.value.trim();
  if (!text) return;
  btn.disabled = true;
  try {
    const path = c.kind === 'group' ? `/messages/groups/${c.groupKey}` : `/messages/direct/${c.other.id}`;
    const res = await apiRequest(path, { method: 'POST', body: { body: text } });
    c.threadId = res.threadId;
    c.messages.push(res.message);
    input.value = '';
    MSG.el.querySelector('#msg-thread').innerHTML = msgThreadHtml(c);
    const older = MSG.el.querySelector('#msg-older'); if (older) older.addEventListener('click', loadOlderMessages);
    msgScrollBottom();
    loadMsgContacts();
    if (c.kind === 'group') toast(`Sent to ${res.recipients} ${res.recipients === 1 ? 'person' : 'people'}.`);
  } catch (err) { toast(formatApiError(err), true); }
  finally { btn.disabled = false; input.focus({ preventScroll: true }); }
}

async function loadOlderMessages() {
  const c = MSG.convo;
  if (!c.threadId || !c.messages.length) return;
  const t = MSG.el.querySelector('#msg-thread'), before = t.scrollHeight;
  try {
    const older = await apiRequest(`/messages/conversation?threadId=${c.threadId}&before=${encodeURIComponent(c.messages[0].created_at)}`);
    c.messages = [...older.messages, ...c.messages];
    c.hasMore = older.hasMore;
    t.innerHTML = msgThreadHtml(c);
    t.scrollTop = t.scrollHeight - before;
    const btn = t.querySelector('#msg-older'); if (btn) btn.addEventListener('click', loadOlderMessages);
  } catch (err) { toast(formatApiError(err), true); }
}

async function markMsgRead() {
  const c = MSG && MSG.convo;
  if (!c || !c.threadId) return;
  const item = MSG.contacts && MSG.contacts.sections.flatMap(s => s.items).find(it => it.threadId === c.threadId);
  if (item && !item.unread) return;
  try {
    const { unread } = await apiRequest(`/messages/threads/${c.threadId}/read`, { method: 'POST' });
    MSG_UNREAD = unread; applyMessageBadge();
    if (item) { item.unread = 0; renderMsgList(); }
  } catch (e) { /* will be retried on the next refresh */ }
}

// every 15 seconds while the Messages page is open: refresh the list, and add anything new to the open conversation
async function msgTick() {
  if (!MSG || !document.body.contains(MSG.el)) { if (MSG) clearInterval(MSG.timer); return; }
  const section = document.querySelector('#messages');
  if (document.hidden || !section || !section.classList.contains('active-section')) return;
  await loadMsgContacts();
  const c = MSG.convo;
  if (!c) return;
  const last = c.messages.length ? c.messages[c.messages.length - 1].created_at : null;
  const base = c.threadId ? `threadId=${c.threadId}` : (c.kind === 'group' ? `group=${encodeURIComponent(c.groupKey)}` : `userId=${encodeURIComponent(c.other.id)}`);
  try {
    const fresh = await apiRequest(`/messages/conversation?${base}${last ? `&after=${encodeURIComponent(last)}` : ''}`);
    if (fresh.threadId && !c.threadId) c.threadId = fresh.threadId;
    const known = new Set(c.messages.map(m => m.id));
    const added = fresh.messages.filter(m => !known.has(m.id));
    if (!added.length) return;
    const t = MSG.el.querySelector('#msg-thread');
    const nearBottom = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
    c.messages.push(...added);
    t.innerHTML = msgThreadHtml(c);
    const older = t.querySelector('#msg-older'); if (older) older.addEventListener('click', loadOlderMessages);
    if (nearBottom) msgScrollBottom();
    markMsgRead();
  } catch (e) { /* try again next time */ }
}


/* ===================== FINANCE DASHBOARD ===================== */
// Everything on the Overview comes from one request, GET /api/finance/dashboard.
const FIN_METHODS = { mpesa: 'M-Pesa', bank: 'Bank', cash: 'Cash', cheque: 'Cheque', other: 'Other', manual: 'Other' };

function finShort(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
}
// 'YYYY-MM-DD' -> "19 May" (with the year only when it is not the current one)
function finDate(d, asOf) {
  if (!d) return '—';
  const dt = new Date(`${d}T00:00:00`);
  const sameYear = asOf && d.slice(0, 4) === asOf.slice(0, 4);
  return dt.toLocaleDateString(undefined, sameYear || !asOf ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}
const finPanel = (title, body, sub = '') =>
  `<div class="fin-panel"><h3>${title}</h3>${sub ? `<p class="fin-sub">${sub}</p>` : ''}${body}</div>`;

async function loadFinanceDashboard() {
  const el = document.querySelector('#fin-dashboard');
  if (!el) return; // not on a page that has it (e.g. the admin portal)
  if (!CURRENT_TERM) {
    el.innerHTML = `<div class="empty-state">No current term is configured, so there are no term figures to show yet.</div>`;
    return;
  }
  let d;
  try {
    d = await apiRequest(`/finance/dashboard?termId=${CURRENT_TERM.id}`);
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load the finance dashboard: ${escapeHtml(err.message)}</div>`;
    return;
  }
  const asOf = document.querySelector('#fin-asof');
  if (asOf) asOf.textContent = `${d.term.name} · as of ${new Date(`${d.asOf}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}`;

  el.innerHTML = [
    finCollectionBar(d),
    finFigures(d),
    `<div class="fin-row">${finWeekly(d)}${finByClass(d)}</div>`,
    `<div class="fin-gap">${finLatest(d)}</div>`,
    `<div class="fin-row">${finOverdue(d)}${finSpending(d)}</div>`,
  ].join('');
  wireFinSchedule(d);
  wireFinReminders(d);
}

// ---- 1. Fee collection bar ----------------------------------------------------------------
function finCollectionBar(d) {
  const b = d.billing, p = d.progress;
  if (!b.billed) {
    return `<div class="fin-panel fin-collect"><h3>Fee collection</h3>
      <p class="fin-sub">No fees are set for ${escapeHtml(d.term.name)} yet, so there is nothing to collect. The head teacher sets them under Classes &amp; Fees.</p></div>`;
  }
  const pct = (n) => (n / b.billed) * 100;
  const marker = Math.min(Math.max(p.elapsedPct, 0), 99.6);
  const tag = p.status === 'running' ? `Day ${p.dayNumber} of ${p.totalDays}`
    : p.status === 'ended' ? `Term ended ${finDate(d.term.endDate, d.asOf)}`
    : `Term starts ${finDate(d.term.startDate, d.asOf)}`;

  const got = Math.round(b.collectedPct), gone = Math.round(p.elapsedPct);
  const verdict = p.status === 'upcoming' ? `The term has not started yet. ${got}% of the fees have been collected so far.`
    : p.status === 'ended' ? `The term has ended with ${got}% of the fees collected.`
    : got < gone ? `<strong class="behind">Collection is behind.</strong> ${got}% collected, ${gone}% of the term gone.`
    : `<strong class="ok">Collection is on pace.</strong> ${got}% collected, ${gone}% of the term gone.`;

  const sched = d.schedule || [];
  const rows = [0, 1, 2].map(i => sched[i] || { dueDate: '', percent: '' });
  const schedule = `
    <details class="fin-schedule" ${d.schedule ? '' : 'open'}>
      <summary>${d.schedule ? 'Payment schedule' : 'Set a payment schedule'}</summary>
      <p>${d.schedule
        ? 'Unpaid fees count as overdue once a date below has passed without that share of the fees being paid.'
        : 'No payment deadline is set, so nothing counts as overdue yet. Choose the dates by which parents should have paid, and what share of the term\'s fees that should be by then.'}
        The last row must be 100%.</p>
      <form id="fin-schedule-form">
        ${rows.map(r => `<div class="fin-sched-row">
          <label>By <input type="date" class="sch-date" value="${escapeHtml(r.dueDate)}"></label>
          <label>at least <input type="number" class="sch-pct" min="1" max="100" step="1" value="${escapeHtml(String(r.percent))}"> % paid</label>
        </div>`).join('')}
        <div class="fin-sched-actions">
          <button class="btn sun small" type="submit">Save schedule</button>
          ${d.schedule ? '<button class="btn ghost small" type="button" id="fin-sched-clear">Clear schedule</button>' : ''}
        </div>
      </form>
    </details>`;

  return `
    <div class="fin-panel fin-collect">
      <h3>Fee collection, ${escapeHtml(d.term.name)}</h3>
      <p class="fin-big">${fmtMoney(b.collected)} <small>collected of ${fmtMoney(b.billed)} billed · ${b.collectedPct}%</small></p>
      <div class="fin-bar-wrap">
        <div class="fin-marker${marker > 72 ? ' flip' : ''}" style="left:${marker}%"><span>${escapeHtml(tag)}</span></div>
        <div class="fin-bar" role="img" aria-label="Of ${fmtMoney(b.billed)} billed: ${fmtMoney(b.collected)} collected, ${fmtMoney(b.due)} due, ${fmtMoney(b.overdue)} overdue. ${escapeHtml(tag)}.">
          <span class="fin-seg collected" style="width:${pct(b.collected)}%"></span>
          <span class="fin-seg due" style="width:${pct(b.due)}%"></span>
          <span class="fin-seg overdue" style="width:${pct(b.overdue)}%"></span>
        </div>
      </div>
      <ul class="fin-legend">
        <li><i style="background:var(--ok)"></i>Collected <b>${fmtMoney(b.collected)}</b></li>
        <li><i style="background:var(--sun)"></i>Due, not late yet <b>${fmtMoney(b.due)}</b></li>
        <li><i style="background:repeating-linear-gradient(135deg,var(--clay) 0,var(--clay) 3px,#97291F 3px,#97291F 6px)"></i>Overdue <b>${fmtMoney(b.overdue)}</b></li>
        ${b.overpaid > 0 ? `<li><small>${fmtMoney(b.overpaid)} paid beyond the bill is not counted above</small></li>` : ''}
      </ul>
      <p class="fin-verdict">${verdict}</p>
      ${schedule}
    </div>`;
}

function wireFinSchedule(d) {
  const form = document.querySelector('#fin-schedule-form');
  if (!form) return;
  const save = async (milestones) => {
    await apiRequest('/finance/schedule', { method: 'PUT', body: { termId: d.term.id, milestones } });
    toast(milestones.length ? 'Payment schedule saved.' : 'Payment schedule cleared.');
    loadFinanceDashboard();
  };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const milestones = [];
    for (const row of form.querySelectorAll('.fin-sched-row')) {
      const date = row.querySelector('.sch-date').value;
      const pct = row.querySelector('.sch-pct').value;
      if (!date && !pct) continue;
      if (!date || !pct) { toast('Fill in both the date and the percentage in a row, or leave the row empty.', true); return; }
      milestones.push({ dueDate: date, percent: Number(pct) });
    }
    if (!milestones.length) { toast('Add at least one date, or use Clear schedule.', true); return; }
    try { await save(milestones); } catch (err) { toast(formatApiError(err), true); }
  });
  const clear = document.querySelector('#fin-sched-clear');
  if (clear) clear.addEventListener('click', async () => {
    try { await save([]); } catch (err) { toast(formatApiError(err), true); }
  });
}

// ---- 2. Key figures -----------------------------------------------------------------------
function finFigures(d) {
  const f = d.figures;
  const weekFrom = new Date(`${d.asOf}T00:00:00`);
  weekFrom.setDate(weekFrom.getDate() - ((weekFrom.getDay() + 6) % 7));
  const card = (num, label, note = '', cls = '') =>
    `<div class="copybook"><span class="num ${cls}">${num}</span><span class="label">${label}</span>${note ? `<span class="fin-note">${note}</span>` : ''}</div>`;
  return `<div class="fin-figures">
    ${card(fmtMoney(f.receivedToday), 'Received today', `Fees and other income · ${new Date(`${d.asOf}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}`)}
    ${card(fmtMoney(f.receivedThisWeek), 'Received this week', `Fees and other income since Monday ${weekFrom.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`)}
    ${card(fmtMoney(f.spentThisTerm), 'Spent this term', 'Recorded under Expenditure')}
    ${card(fmtMoney(f.balanceOnHand), 'Balance on hand', f.openingBalanceSet ? 'In the account now: opening balance plus all money in, minus all money out' : 'Counted from the first entry recorded. Set an opening balance in the Cash Book', f.balanceOnHand < 0 ? 'neg' : 'pos')}
    ${card(f.pupilsWithBalances, 'Pupils with balances', f.pupilsWithBalances ? `${f.pupilsOverdue} of them overdue` : 'Everyone is paid up')}
  </div>`;
}

// ---- 3. Weekly collections ----------------------------------------------------------------
function finWeekly(d) {
  const w = d.weekly;
  if (!w.length || w.every(x => !x.total)) {
    return finPanel('Weekly collections', `<div class="empty-state">No fee payments have been recorded for this term yet.</div>`);
  }
  const max = Math.max(...w.map(x => x.total));
  const peak = w.find(x => x.total === max);
  const total = w.reduce((s, x) => s + x.total, 0);
  const every = w.length > 14 ? 4 : w.length > 8 ? 2 : 1;
  const bars = w.map((x, i) => `
    <div class="fin-week${x.isCurrent ? ' now' : ''}${x.total ? '' : ' quiet'}" title="Week of ${finDate(x.weekStart, d.asOf)}: ${fmtMoney(x.total)}${x.isCurrent ? ' (so far)' : ''}">
      <span class="fin-week-val">${x === peak || (x.isCurrent && x.total) ? finShort(x.total) : ''}</span>
      <span class="fin-week-bar" style="height:calc(var(--plot) * ${max ? (x.total / max).toFixed(3) : 0})"></span>
      <span class="fin-week-lbl">${i % every === 0 ? finDate(x.weekStart, d.asOf) : ''}</span>
    </div>`).join('');
  return finPanel('Weekly collections',
    `<div class="fin-weeks" role="img" aria-label="Fees collected each week. The best week was ${finDate(peak.weekStart, d.asOf)} with ${fmtMoney(peak.total)}.">${bars}</div>
     <p class="fin-chart-note">${fmtMoney(total)} over ${w.length} week${w.length === 1 ? '' : 's'}, by the Monday each week starts${w.some(x => x.isCurrent) ? '. The striped bar is this week so far.' : '.'}</p>`,
    'Fees received each week of the term');
}

// ---- 4. Collection by class ---------------------------------------------------------------
function finByClass(d) {
  if (!d.byClass.length) return finPanel('Collection by class', `<div class="empty-state">No classes with learners yet.</div>`);
  const pace = d.progress.status === 'running';
  const elapsed = Math.min(d.progress.elapsedPct, 99.6);
  const rows = d.byClass.map(c => {
    const level = c.pct == null ? '' : c.pct >= 75 ? 'good' : c.pct >= 40 ? 'mid' : 'low';
    return `<div class="fin-class" title="${escapeHtml(c.name)}: ${fmtMoney(c.collected)} of ${fmtMoney(c.billed)}">
      <div class="fin-class-name"><strong>${escapeHtml(c.name)}</strong><small>${c.pupils} pupil${c.pupils === 1 ? '' : 's'}${c.billed ? ` · ${finShort(c.collected)} of ${finShort(c.billed)}` : ''}</small></div>
      <div class="fin-track${pace ? ' pace' : ''}" style="--elapsed:${elapsed}%">${c.pct == null ? '' : `<span class="fin-fill ${level}" style="width:${Math.min(c.pct, 100)}%"></span>`}</div>
      <div class="fin-class-pct${c.pct == null ? ' none' : ''}">${c.pct == null ? 'No fees' : Math.round(c.pct) + '%'}</div>
    </div>`;
  }).join('');
  return finPanel('Collection by class',
    `${rows}<div class="fin-key"><span><i style="background:var(--ok)"></i>75% or more</span><span><i style="background:var(--sun)"></i>40 to 74%</span><span><i style="background:var(--clay)"></i>under 40%</span>${pace ? '<span><i class="pace-line"></i>how far through the term</span>' : ''}</div>`,
    'Share of each class\'s billed fees that has been paid');
}

// ---- 5. Latest payments -------------------------------------------------------------------
function finLatest(d) {
  const rows = d.latestPayments;
  const body = rows.length ? `<div class="table-scroll"><table class="feetable">
      <thead><tr><th>Date</th><th>Learner</th><th>Method</th><th class="col-ref">Reference</th><th class="num-r">Amount</th></tr></thead>
      <tbody>${rows.map(p => `<tr>
        <td>${finDate(p.paidOn, d.asOf)}</td>
        <td class="fin-who"><strong>${escapeHtml(p.studentName)}</strong><small>${escapeHtml(p.className || '')}</small></td>
        <td><span class="fin-method ${escapeHtml(FIN_METHODS[p.method] ? (p.method === 'manual' ? 'other' : p.method) : 'other')}">${escapeHtml(FIN_METHODS[p.method] || 'Other')}</span></td>
        <td class="fin-ref col-ref">${escapeHtml(p.reference || '—')}</td>
        <td class="num-r">${fmtMoney(p.amount)}</td>
      </tr>`).join('')}</tbody></table></div>`
    : `<div class="empty-state">No payments yet. Record one under Fee Collection.</div>`;
  return finPanel('Latest payments', body, 'The ten most recent receipts');
}

// ---- 6. Largest overdue balances, with Send reminder ---------------------------------------
function finOverdueActions(o) {
  if (o.remindedToday) return `<span class="fin-reminded">Reminded today</span>`;
  return `<button class="btn small ghost" type="button" data-remind="${escapeHtml(o.studentId)}">Send reminder</button>
    ${o.lastReminderAt ? `<span class="fin-last">Last reminded ${finDate(String(o.lastReminderAt).slice(0, 10))}</span>` : ''}`;
}
function finOverdue(d) {
  let body;
  if (!d.schedule) {
    body = `<div class="empty-state">No payment deadline is set, so nothing counts as overdue yet. Set a payment schedule in the box at the top.</div>`;
  } else if (!d.overdue.length) {
    body = `<div class="empty-state">Nobody is overdue right now.</div>`;
  } else {
    body = `<ul class="fin-debts">${d.overdue.map(o => `
      <li class="fin-debt" data-row="${escapeHtml(o.studentId)}">
        <div class="fin-debt-top">
          <div class="fin-debt-main"><strong>${escapeHtml(o.fullName)}</strong>
            <small>${escapeHtml(o.className)}${o.since ? ` · overdue since ${finDate(o.since, d.asOf)}${o.daysOverdue ? ` (${o.daysOverdue} day${o.daysOverdue === 1 ? '' : 's'})` : ''}` : ''}</small></div>
          <span class="fin-debt-amt">${fmtMoney(o.overdue)}</span>
        </div>
        <div class="fin-debt-act">${finOverdueActions(o)}</div>
      </li>`).join('')}</ul>
      ${d.overdueCount > d.overdue.length ? `<p class="fin-more">Showing the ${d.overdue.length} largest of ${d.overdueCount} learners with overdue fees.</p>` : ''}`;
  }
  return finPanel('Largest overdue balances', body, 'Fees that should already have been paid under the payment schedule');
}

function wireFinReminders(d) {
  document.querySelectorAll('[data-remind]').forEach(btn => btn.addEventListener('click', async () => {
    const studentId = btn.dataset.remind;
    const act = btn.closest('.fin-debt-act');
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      const res = await apiRequest('/finance/reminders', { method: 'POST', body: { studentId, termId: d.term.id } });
      const withPhone = res.parents.find(p => p.whatsapp);
      act.innerHTML = `<span class="fin-reminded">Reminder sent</span>
        ${withPhone ? `<a class="fin-link" target="_blank" rel="noopener" href="https://wa.me/${withPhone.whatsapp}?text=${encodeURIComponent(res.message)}">Also send by WhatsApp</a>`
                    : '<span class="fin-last">No parent phone on file</span>'}
        <button class="fin-link" type="button" data-copy>Copy message</button>`;
      act.querySelector('[data-copy]').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(res.message); toast('Message copied.'); }
        catch { toast('Could not copy. Select the message and copy it by hand.', true); }
      });
      toast('Reminder saved. The parent will see it in their portal.');
    } catch (err) {
      if (err.code === 'ALREADY_REMINDED' || /already sent/i.test(err.message || '')) {
        act.innerHTML = `<span class="fin-reminded">Reminded today</span>`;
        toast('A reminder was already sent for this learner today.');
      } else {
        btn.disabled = false;
        btn.textContent = 'Send reminder';
        toast(formatApiError(err), true);
      }
    }
  }));
}

// ---- 7. Spending --------------------------------------------------------------------------
function finSpending(d) {
  const s = d.spending;
  if (!s.categories.length) {
    return finPanel('Spending this term', `<div class="empty-state">No spending recorded for this term yet. Add it under Expenditure.</div>`);
  }
  const rows = s.categories.map(c => `
    <div class="fin-spend-row" title="${escapeHtml(c.category)}: ${fmtMoney(c.total)}">
      <div class="fin-class-name"><strong>${escapeHtml(c.category)}</strong><small>${c.pct}% of spending</small></div>
      <div class="fin-track"><span class="fin-fill spend" style="width:${Math.max(c.pct, 1)}%"></span></div>
      <span class="amt">${fmtMoney(c.total)}</span>
    </div>`).join('');
  return finPanel('Spending this term', `<p class="fin-spend-total">${fmtMoney(s.total)}</p>${rows}`, 'Where the money went, biggest first');
}

const PAY_METHODS = [['mpesa', 'M-Pesa'], ['bank', 'Bank'], ['cash', 'Cash'], ['cheque', 'Cheque']];
const payMethodChip = (m) => { const key = FIN_METHODS[m] ? (m === 'manual' ? 'other' : m) : 'other'; return `<span class="fin-method ${key}">${escapeHtml(FIN_METHODS[m] || 'Not recorded')}</span>`; };

async function renderAddExpenseForm() {
  const wrap = document.querySelector('#add-expense-wrap');
  const categories = ['Salaries', 'Supplies', 'Utilities', 'Maintenance', 'Transport', 'Feeding Programme', 'Other'];
  wrap.innerHTML = `
    <form id="expense-form" class="inline-form">
      <div class="form-field"><label>Category</label>
        <select id="ex-category">${categories.map(c => `<option value="${c}">${c}</option>`).join('')}</select>
      </div>
      <div class="form-field" style="min-width:200px;"><label>Paid to</label><input id="ex-paidto" maxlength="120" placeholder="e.g. Kenya Power, Mr Otieno"></div>
      <div class="form-field"><label>Amount (KES)</label><input id="ex-amount" type="number" min="1" step="0.01" required></div>
      <div class="form-field"><label>Paid by</label>
        <select id="ex-method">${PAY_METHODS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}<option value="other">Other</option></select>
      </div>
      <div class="form-field"><label>Reference</label><input id="ex-reference" maxlength="80" placeholder="M-Pesa code, cheque no."></div>
      <div class="form-field"><label>Date</label><input id="ex-date" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div class="form-field" style="min-width:240px;"><label>Description</label><input id="ex-description" placeholder="e.g. Exercise books for Term 2"></div>
      <button class="btn sun small" type="submit">Record Expense</button>
    </form>`;

  document.querySelector('#expense-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/finance/expenses', { method: 'POST', body: {
        category: document.querySelector('#ex-category').value,
        description: document.querySelector('#ex-description').value.trim() || undefined,
        paidTo: document.querySelector('#ex-paidto').value.trim() || undefined,
        amount: Number(document.querySelector('#ex-amount').value),
        method: document.querySelector('#ex-method').value,
        reference: document.querySelector('#ex-reference').value.trim() || undefined,
        expenseDate: document.querySelector('#ex-date').value || undefined,
      }});
      toast('Expense recorded.');
      e.target.reset();
      document.querySelector('#ex-date').value = new Date().toISOString().slice(0, 10);
      loadExpensesList();
      loadFinanceDashboard();
    } catch (err) { toast(formatApiError(err), true); }
  });
}

async function loadExpensesList() {
  const el = document.querySelector('#expenses-content');
  try {
    const { expenses } = await apiRequest('/finance/expenses');
    el.innerHTML = expenses.length ? `
      <div class="table-scroll"><table class="feetable">
        <thead><tr><th>Date</th><th>Category</th><th>Paid to / details</th><th>Paid by</th><th>Reference</th><th class="num-r">Amount</th><th>Recorded by</th></tr></thead>
        <tbody>${expenses.map(x => `<tr>
          <td>${fmtDate(x.expense_date)}</td><td>${escapeHtml(x.category)}</td>
          <td class="fin-who"><strong>${escapeHtml(x.paid_to || '—')}</strong>${x.description ? `<small>${escapeHtml(x.description)}</small>` : ''}</td>
          <td>${payMethodChip(x.method)}</td><td class="fin-ref">${escapeHtml(x.reference || '—')}</td>
          <td class="num-r">${fmtMoney(x.amount)}</td><td>${escapeHtml(x.recorded_by_name)}</td>
        </tr>`).join('')}</tbody>
      </table></div>` : `<div class="empty-state">No expenses recorded yet — use the form above.</div>`;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load expenses: ${escapeHtml(err.message)}</div>`;
  }
}

/* ===================== OTHER INCOME ===================== */
async function renderIncomeSection() {
  const wrap = document.querySelector('#add-income-wrap');
  const list = document.querySelector('#income-content');
  let data;
  try { data = await apiRequest('/finance/income'); }
  catch (err) { wrap.innerHTML = list.innerHTML = `<div class="empty-state">Could not load: ${escapeHtml(err.message)}</div>`; return; }

  wrap.innerHTML = `
    <form id="income-form" class="inline-form">
      <div class="form-field"><label>Category</label>
        <select id="in-category">${data.categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}</select>
      </div>
      <div class="form-field" style="min-width:200px;"><label>Received from</label><input id="in-from" maxlength="120" placeholder="e.g. Ministry of Education, Mr Kamau"></div>
      <div class="form-field"><label>Amount (KES)</label><input id="in-amount" type="number" min="1" step="0.01" required></div>
      <div class="form-field"><label>Paid by</label>
        <select id="in-method">${PAY_METHODS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}<option value="other">Other</option></select>
      </div>
      <div class="form-field"><label>Reference</label><input id="in-reference" maxlength="80" placeholder="M-Pesa code, bank slip"></div>
      <div class="form-field"><label>Date</label><input id="in-date" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div class="form-field" style="min-width:240px;"><label>Description</label><input id="in-description" placeholder="e.g. Term 3 capitation"></div>
      <button class="btn sun small" type="submit">Record Income</button>
    </form>`;
  document.querySelector('#income-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/finance/income', { method: 'POST', body: {
        category: document.querySelector('#in-category').value,
        receivedFrom: document.querySelector('#in-from').value.trim() || undefined,
        amount: Number(document.querySelector('#in-amount').value),
        method: document.querySelector('#in-method').value,
        reference: document.querySelector('#in-reference').value.trim() || undefined,
        receivedOn: document.querySelector('#in-date').value || undefined,
        description: document.querySelector('#in-description').value.trim() || undefined,
      }});
      toast('Income recorded.');
      renderIncomeSection();
      loadFinanceDashboard();
    } catch (err) { toast(formatApiError(err), true); }
  });

  list.innerHTML = data.income.length ? `
    <div class="table-scroll"><table class="feetable">
      <thead><tr><th>Date</th><th>Category</th><th>Received from / details</th><th>Paid by</th><th>Reference</th><th class="num-r">Amount</th><th>Recorded by</th></tr></thead>
      <tbody>${data.income.map(x => `<tr>
        <td>${fmtDate(x.received_on)}</td><td>${escapeHtml(x.category)}</td>
        <td class="fin-who"><strong>${escapeHtml(x.received_from || '—')}</strong>${x.description ? `<small>${escapeHtml(x.description)}</small>` : ''}</td>
        <td>${payMethodChip(x.method)}</td><td class="fin-ref">${escapeHtml(x.reference || '—')}</td>
        <td class="num-r">${fmtMoney(x.amount)}</td><td>${escapeHtml(x.recorded_by_name)}</td>
      </tr>`).join('')}</tbody></table></div>` : `<div class="empty-state">No other income recorded yet. School fees are recorded under Fee Collection.</div>`;
}

/* ===================== CASH BOOK ===================== */
// Every payment into and out of the school's account with a running balance. Read-only apart from the opening balance.
const CB_KIND = { fee: 'School fees', income: 'Other income', expense: 'Expense' };

function renderCashBook(sel) {
  const el = document.querySelector(sel);
  el.innerHTML = `
    <div id="cb-opening"></div>
    <form id="cb-filters" class="inline-form cb-filters">
      <div class="form-field"><label>From</label><input type="date" id="cb-from"></div>
      <div class="form-field"><label>To</label><input type="date" id="cb-to"></div>
      <div class="form-field"><label>Show</label>
        <select id="cb-direction"><option value="">Money in and out</option><option value="in">Money in only</option><option value="out">Money out only</option></select></div>
      <div class="form-field"><label>Type</label>
        <select id="cb-kind"><option value="">All types</option><option value="fee">School fees</option><option value="income">Other income</option><option value="expense">Expenses</option></select></div>
      <div class="form-field"><label>Paid by</label>
        <select id="cb-method"><option value="">Any</option><option value="mpesa">M-Pesa</option><option value="bank">Bank</option><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="other">Other</option></select></div>
      <div class="form-field" style="min-width:200px;"><label>Search</label><input id="cb-q" maxlength="80" placeholder="name, reference, category"></div>
      <button class="btn sun small" type="submit">Show</button>
      <button class="btn ghost small" type="button" id="cb-clear">Clear</button>
      <button class="btn ghost small" type="button" id="cb-export">Download Excel</button>
    </form>
    <div id="cb-summary"></div>
    <div id="cb-table"><div class="loading">Loading…</div></div>`;
  const state = { page: 1 };
  const qs = (page) => {
    const p = new URLSearchParams();
    [['from', '#cb-from'], ['to', '#cb-to'], ['direction', '#cb-direction'], ['kind', '#cb-kind'], ['method', '#cb-method'], ['q', '#cb-q']]
      .forEach(([k, s]) => { const v = el.querySelector(s).value.trim(); if (v) p.set(k, v); });
    if (page) { p.set('page', page); p.set('pageSize', 50); }
    return p.toString();
  };
  const load = (page = 1) => { state.page = page; loadCashBook(el, qs(page), state, load); };
  el.querySelector('#cb-filters').addEventListener('submit', (e) => { e.preventDefault(); load(1); });
  el.querySelector('#cb-clear').addEventListener('click', () => { el.querySelector('#cb-filters').reset(); load(1); });
  el.querySelector('#cb-export').addEventListener('click', (e) => downloadFile(`/finance/cashbook/export?${qs(0)}`, 'cash-book.xlsx', e.currentTarget));
  load(1);
}

async function loadCashBook(el, query, state, reload) {
  const table = el.querySelector('#cb-table');
  let d;
  try { d = await apiRequest(`/finance/cashbook?${query}`); }
  catch (err) { table.innerHTML = `<div class="empty-state">Could not load the cash book: ${escapeHtml(err.message)}</div>`; return; }

  // opening balance
  const o = d.opening;
  const open = el.querySelector('#cb-opening');
  open.innerHTML = `<div class="fin-panel cb-opening">
    <div>${o.set
      ? `<strong>Opening balance ${fmtMoney(o.amount)}</strong> as at ${finDate(o.asOf)}${o.note ? ` <small style="color:var(--ink-soft);">· ${escapeHtml(o.note)}</small>` : ''}`
      : `<strong>No opening balance set.</strong> <small style="color:var(--ink-soft);">Set what was in the account when you started using this system, so the balance below matches your bank and M-Pesa. Until then the balance is counted from the first entry.</small>`}</div>
    <button class="btn ghost small" type="button" id="cb-open-edit">${o.set ? 'Change' : 'Set opening balance'}</button>
    <form id="cb-open-form" class="inline-form" style="display:none;flex-basis:100%;margin-top:12px;">
      <div class="form-field"><label>Amount in the account (KES)</label><input id="cb-open-amount" type="number" step="0.01" required value="${o.set ? o.amount : ''}"></div>
      <div class="form-field"><label>As at</label><input id="cb-open-date" type="date" required value="${o.asOf || ''}"></div>
      <div class="form-field" style="min-width:220px;"><label>Note (optional)</label><input id="cb-open-note" maxlength="200" placeholder="e.g. Bank statement, 31 Dec" value="${escapeHtml(o.note || '')}"></div>
      <button class="btn sun small" type="submit">Save</button>
      ${o.set ? '<button class="btn ghost small" type="button" id="cb-open-clear">Remove</button>' : ''}
    </form></div>`;
  open.querySelector('#cb-open-edit').addEventListener('click', () => { const f = open.querySelector('#cb-open-form'); f.style.display = f.style.display === 'none' ? 'flex' : 'none'; });
  open.querySelector('#cb-open-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/finance/opening-balance', { method: 'PUT', body: {
        amount: Number(open.querySelector('#cb-open-amount').value), asOf: open.querySelector('#cb-open-date').value,
        note: open.querySelector('#cb-open-note').value.trim() || undefined } });
      toast('Opening balance saved.'); reload(state.page); loadFinanceDashboard();
    } catch (err) { toast(formatApiError(err), true); }
  });
  const rm = open.querySelector('#cb-open-clear');
  if (rm) rm.addEventListener('click', async () => {
    if (!confirm('Remove the opening balance? The balance will be counted from the first entry instead.')) return;
    try { await apiRequest('/finance/opening-balance', { method: 'DELETE' }); toast('Opening balance removed.'); reload(state.page); loadFinanceDashboard(); }
    catch (err) { toast(formatApiError(err), true); }
  });

  // totals for what is listed, and the balance today
  const t = d.totals;
  const filtered = !!(d.filters && Object.keys(d.filters).length);
  el.querySelector('#cb-summary').innerHTML = `
    <div class="fin-figures">
      <div class="copybook"><span class="num pos">${fmtMoney(t.moneyIn)}</span><span class="label">Money in${filtered ? ' (listed)' : ''}</span></div>
      <div class="copybook"><span class="num neg">${fmtMoney(t.moneyOut)}</span><span class="label">Money out${filtered ? ' (listed)' : ''}</span></div>
      <div class="copybook"><span class="num ${t.net < 0 ? 'neg' : 'pos'}">${fmtMoney(t.net)}</span><span class="label">Net${filtered ? ' (listed)' : ''}</span></div>
      <div class="copybook"><span class="num ${d.balanceNow < 0 ? 'neg' : ''}">${fmtMoney(d.balanceNow)}</span><span class="label">In the account today</span><span class="fin-note">Opening balance plus all money in, minus all money out</span></div>
    </div>
    <p class="cb-methods">${['mpesa', 'bank', 'cash', 'cheque', 'other'].filter(m => t.byMethod[m].in || t.byMethod[m].out)
      .map(m => `${payMethodChip(m)} in <b>${fmtMoney(t.byMethod[m].in)}</b> · out <b>${fmtMoney(t.byMethod[m].out)}</b>`).join('<span class="cb-sep"></span>') || ''}</p>`;

  // the book itself
  if (!d.entries.length) { table.innerHTML = `<div class="empty-state">${filtered ? 'Nothing matches these filters.' : 'No payments recorded yet. Fees, other income and expenses will appear here as they are recorded.'}</div>`; return; }
  const from = (d.page - 1) * d.pageSize + 1, to = from + d.entries.length - 1;
  table.innerHTML = `
    <div class="table-scroll"><table class="feetable cb-table">
      <thead><tr><th>Date</th><th>What</th><th>Received from / paid to</th><th>Paid by</th><th>Reference</th><th class="num-r">Money in</th><th class="num-r">Money out</th><th class="num-r">Balance</th></tr></thead>
      <tbody>${d.entries.map(e => `<tr class="${e.beforeOpening ? 'cb-before' : ''}"${e.beforeOpening ? ' title="Before the opening balance date: listed, but not counted in the balance"' : ''}>
        <td>${finDate(e.date)}</td>
        <td class="fin-who"><strong>${escapeHtml(CB_KIND[e.kind])}</strong>${e.category !== CB_KIND[e.kind] ? `<small>${escapeHtml(e.category)}</small>` : ''}</td>
        <td class="fin-who"><strong>${escapeHtml(e.party || '—')}</strong>${e.description ? `<small>${escapeHtml(e.description)}</small>` : ''}</td>
        <td>${payMethodChip(e.method)}</td>
        <td class="fin-ref">${escapeHtml(e.reference || '—')}</td>
        <td class="num-r cb-in">${e.direction === 'in' ? fmtMoney(e.amount) : ''}</td>
        <td class="num-r cb-out">${e.direction === 'out' ? fmtMoney(e.amount) : ''}</td>
        <td class="num-r">${e.balance == null ? '—' : fmtMoney(e.balance)}</td>
      </tr>`).join('')}</tbody></table></div>
    <div class="cb-pager">
      <span>Showing ${from}–${to} of ${d.totalEntries}</span>
      <button class="btn ghost small" type="button" id="cb-prev" ${d.page <= 1 ? 'disabled' : ''}>← Newer</button>
      <button class="btn ghost small" type="button" id="cb-next" ${to >= d.totalEntries ? 'disabled' : ''}>Older →</button>
    </div>`;
  const prev = table.querySelector('#cb-prev'), next = table.querySelector('#cb-next');
  if (prev) prev.addEventListener('click', () => reload(d.page - 1));
  if (next) next.addEventListener('click', () => reload(d.page + 1));
}

async function loadAnnouncements(targetSelector, createForm = null) {
  const el = document.querySelector(targetSelector);
  try {
    const { announcements } = await apiRequest('/announcements');
    const list = announcements.length ? `<div class="grid grid-3">${announcements.map(a => `
      <div class="copybook">
        <span class="eyebrow">${escapeHtml(a.class_name || 'School-wide')} · ${escapeHtml(a.type)}</span>
        <h3>${escapeHtml(a.title)}</h3>
        <p>${escapeHtml(a.body)}</p>
        ${a.event_date ? `<p style="font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);">${fmtDate(a.event_date)}${a.venue ? ' · ' + escapeHtml(a.venue) : ''}</p>` : ''}
      </div>`).join('')}</div>` : `<div class="empty-state">No announcements yet.</div>`;
    el.innerHTML = (createForm || '') + list;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">Could not load announcements: ${escapeHtml(err.message)}</div>`;
  }
}

document.addEventListener('DOMContentLoaded', bootstrap);
