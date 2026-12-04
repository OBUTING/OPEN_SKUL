// The maths behind the finance dashboard, kept free of database and Express code so it can be
// tested on its own. The controller loads rows; everything that turns rows into figures is here.
//
// Vocabulary (per learner, for one term):
//   required  what the learner's class is billed for the term (sum of the class's fee structure)
//   paid      what has been received for the term
//   balance   required - paid, never below zero
//   overdue   the part of the balance that should already have been paid under the payment schedule
//   due       the rest of the balance — still owed, but not late yet
//   collected paid, capped at required (money received beyond the bill is counted as overpaid)
// For every learner: collected + due + overdue = required.

const { toWhatsAppNumber } = require('./phone');

const TZ = process.env.SCHOOL_TIMEZONE || 'Africa/Nairobi';
const DAY = 86400000;

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// ---- dates (plain 'YYYY-MM-DD' strings, so there are no time-zone surprises) ----------------
const toMs = (d) => Date.parse(`${d}T00:00:00Z`);
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d, n) => fromMs(toMs(d) + n * DAY);
const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
const mondayOf = (d) => addDays(d, -((new Date(toMs(d)).getUTCDay() + 6) % 7)); // weeks start on Monday
// false for anything that is not a real calendar date (2026-13-45 and 2026-02-30 included), and never throws
const isDateString = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(toMs(s)) && fromMs(toMs(s)) === s;

// Today's date at the school (Nairobi), not at the server — a server running in UTC is a day
// behind for the first three hours of every Kenyan morning.
function todayAtSchool(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: TZ });
}

// ---- term progress --------------------------------------------------------------------------
function termProgress(startDate, endDate, today) {
  const totalDays = daysBetween(startDate, endDate) + 1;
  if (today < startDate) return { status: 'upcoming', dayNumber: 0, totalDays, elapsedPct: 0 };
  if (today > endDate) return { status: 'ended', dayNumber: totalDays, totalDays, elapsedPct: 100 };
  const dayNumber = daysBetween(startDate, today) + 1;
  return { status: 'running', dayNumber, totalDays, elapsedPct: Math.round((dayNumber / totalDays) * 1000) / 10 };
}

// ---- payment schedule -----------------------------------------------------------------------
// Milestones are cumulative: [{dueDate:'2026-05-18', percent:50}, {dueDate:'2026-07-13', percent:100}]
// means "half of the fees by 18 May, all of it by 13 July".
function normalizeSchedule(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => m && isDateString(m.dueDate) && Number(m.percent) > 0)
    .map((m) => ({ dueDate: m.dueDate, percent: Math.min(Number(m.percent), 100) }))
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
}

// Returns an error message if the schedule is not usable, otherwise null.
function validateSchedule(milestones) {
  for (let i = 0; i < milestones.length; i++) {
    const m = milestones[i];
    if (!isDateString(m.dueDate)) return `Milestone ${i + 1} has an invalid date.`;
    if (i > 0 && m.dueDate <= milestones[i - 1].dueDate) return 'Dates must be in order, each later than the one before.';
    if (i > 0 && m.percent <= milestones[i - 1].percent) return 'Each milestone must ask for a higher cumulative percentage than the one before.';
  }
  if (milestones.length && milestones[milestones.length - 1].percent !== 100) {
    return 'The last milestone must be 100%, the date by which the whole term\'s fees should be paid.';
  }
  return null;
}

// How much of the term's fees should have been paid by `today`, as a percentage.
function expectedPercent(schedule, today) {
  let pct = 0;
  for (const m of schedule) if (m.dueDate <= today) pct = Math.max(pct, m.percent);
  return pct;
}

// ---- one learner ----------------------------------------------------------------------------
function computeStanding({ required, paid }, schedule, today) {
  const req = round2(required);
  const got = round2(paid);
  const collected = round2(Math.min(got, req));
  const overpaid = round2(Math.max(got - req, 0));
  const balance = round2(Math.max(req - got, 0));

  let overdue = 0;
  let overdueSince = null;
  if (schedule.length) {
    const expected = (req * expectedPercent(schedule, today)) / 100;
    overdue = round2(Math.max(Math.min(expected, req) - got, 0));
    if (overdue > 0) {
      // the earliest deadline that was already missed
      const missed = schedule.find((m) => m.dueDate <= today && (req * m.percent) / 100 > got + 0.004);
      overdueSince = missed ? missed.dueDate : null;
    }
  }
  return { required: req, paid: got, collected, overpaid, balance, overdue, due: round2(balance - overdue), overdueSince };
}

// ---- ordering classes: PP1, PP2, Grade 1 ... -------------------------------------------------
function gradeRank(gradeLevel, name) {
  const text = `${gradeLevel || ''} ${name || ''}`;
  let m = /\bPP\s*(\d)/i.exec(text);
  if (m) return Number(m[1]) - 1; // PP1 -> 0, PP2 -> 1
  m = /\bgrade\s*(\d{1,2})/i.exec(text);
  if (m) return 1 + Number(m[1]); // Grade 1 -> 2 ... Grade 6 -> 7
  return 1000;
}

// ---- weekly collections ---------------------------------------------------------------------
// `rows` are [{weekStart:'YYYY-MM-DD' (a Monday), total}] for weeks that had payments. Weeks with no
// payments in between are filled with zero so the chart shows the quiet weeks too.
function weeklySeries(rows, termStart, termEnd, today, maxWeeks = 30) {
  const byWeek = new Map(rows.map((r) => [r.weekStart, Number(r.total)]));
  const upTo = today < termEnd ? today : termEnd;
  let first = mondayOf(termStart);
  let last = mondayOf(upTo);
  for (const r of rows) {
    if (r.weekStart < first) first = r.weekStart;
    if (r.weekStart > last) last = r.weekStart;
  }
  if (last < first) return [];
  const thisWeek = mondayOf(today);
  const out = [];
  for (let w = first; w <= last; w = addDays(w, 7)) {
    out.push({ weekStart: w, total: round2(byWeek.get(w) || 0), isCurrent: w === thisWeek });
  }
  return out.slice(-maxWeeks);
}

// ---- the whole dashboard --------------------------------------------------------------------
function buildDashboard({ term, today, students, schedule, cash, openingBalanceSet = false, weeklyRows, latestPayments, expenseRows, lastReminders }) {
  const progress = termProgress(term.startDate, term.endDate, today);

  let billed = 0, collected = 0, due = 0, overdue = 0, overpaid = 0;
  let pupilsWithBalances = 0, pupilsOverdue = 0;
  const classes = new Map();
  const overdueList = [];

  for (const s of students) {
    const st = computeStanding(s, schedule, today);
    billed += st.required; collected += st.collected; due += st.due; overdue += st.overdue; overpaid += st.overpaid;
    if (st.balance > 0) pupilsWithBalances++;
    if (st.overdue > 0) pupilsOverdue++;

    const c = classes.get(s.classId) || { classId: s.classId, name: s.className, gradeLevel: s.gradeLevel, pupils: 0, billed: 0, collected: 0 };
    c.pupils++; c.billed += st.required; c.collected += st.collected;
    classes.set(s.classId, c);

    if (st.overdue > 0) {
      const last = lastReminders.get(s.id);
      overdueList.push({
        studentId: s.id, fullName: s.fullName, admissionNumber: s.admissionNumber, className: s.className,
        overdue: st.overdue, balance: st.balance, since: st.overdueSince,
        daysOverdue: st.overdueSince ? Math.max(daysBetween(st.overdueSince, today), 0) : null,
        lastReminderAt: last ? last.createdAt : null,
        remindedToday: !!last && last.day === today,
      });
    }
  }
  overdueList.sort((a, b) => b.overdue - a.overdue || a.fullName.localeCompare(b.fullName));

  const spent = round2(expenseRows.reduce((sum, r) => sum + Number(r.total), 0));

  return {
    term: { id: term.id, name: term.name, startDate: term.startDate, endDate: term.endDate },
    asOf: today,
    progress,
    schedule: schedule.length ? schedule : null,
    billing: {
      billed: round2(billed), collected: round2(collected), due: round2(due), overdue: round2(overdue), overpaid: round2(overpaid),
      collectedPct: billed > 0 ? Math.round((collected / billed) * 1000) / 10 : null,
      pupilsBilled: students.filter((s) => s.required > 0).length,
    },
    figures: {
      receivedToday: round2(cash.today),
      receivedThisWeek: round2(cash.week),
      spentThisTerm: spent,
      balanceOnHand: round2(cash.balance),   // what is actually in the account (see the cash book)
      openingBalanceSet,
      pupilsWithBalances,
      pupilsOverdue,
    },
    weekly: weeklySeries(weeklyRows, term.startDate, term.endDate, today),
    byClass: [...classes.values()]
      .map((c) => ({ ...c, billed: round2(c.billed), collected: round2(c.collected), pct: c.billed > 0 ? Math.round((c.collected / c.billed) * 1000) / 10 : null }))
      .sort((a, b) => gradeRank(a.gradeLevel, a.name) - gradeRank(b.gradeLevel, b.name) || a.name.localeCompare(b.name)),
    latestPayments,
    overdue: overdueList.slice(0, 8),
    overdueCount: overdueList.length,
    spending: {
      total: spent,
      categories: expenseRows.map((r) => ({ category: r.category, total: round2(r.total), pct: spent > 0 ? Math.round((Number(r.total) / spent) * 1000) / 10 : 0 })),
    },
  };
}

// ---- reminder wording and phone numbers -------------------------------------------------------
function buildReminderMessage({ schoolName, studentName, admissionNumber, termName, overdue, balance }) {
  const money = (n) => `KES ${Math.round(n).toLocaleString('en-KE')}`;
  const total = balance > overdue + 0.5 ? ` (the full balance for ${termName} is ${money(balance)})` : '';
  return `Dear parent/guardian of ${studentName} (${admissionNumber}), this is a reminder from ${schoolName}: ` +
    `${money(overdue)} in school fees is now overdue${total}. ` +
    'Please pay as soon as you can and share the payment reference with the school office. Thank you.';
}

module.exports = {
  TZ, round2, addDays, daysBetween, mondayOf, isDateString, todayAtSchool,
  termProgress, normalizeSchedule, validateSchedule, expectedPercent, computeStanding,
  gradeRank, weeklySeries, buildDashboard, buildReminderMessage, toWhatsAppNumber,
};
