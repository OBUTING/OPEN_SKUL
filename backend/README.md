# Backend — Githurai Primary School

Express + PostgreSQL API. See the root `README.md` for quick-start steps and demo credentials.

## Environment variables

Copy `.env.example` to `.env` and fill in real values. Never commit `.env`.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET` | Signs the auth token. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `JWT_EXPIRES_IN` | Token/cookie lifetime (default `8h`) |
| `COOKIE_NAME` | Name of the httpOnly cookie carrying the token |
| `COOKIE_SECURE` | Set to `true` in production (requires HTTPS) |
| `APP_URL` | Used for the CORS allow-list |
| `SCHOOL_NAME` (+ `SCHOOL_SHORT_NAME`, `SCHOOL_MOTTO`, `SCHOOL_LOCALITY`, `SCHOOL_LOCATION`, `SCHOOL_ADDRESS`, `SCHOOL_EMAIL`, `SCHOOL_PHONE`) | Starting values for the school's name and contact details — see "Using this for another school" below. Optional once the school has saved its profile in the portal |
| `EMAIL_*`, `SMS_API_KEY`, `PAYMENT_API_KEY`, `STORAGE_BUCKET` | Present as placeholders for future integrations — nothing reads them yet (see "Not implemented" below) |

## Database

`database/migrations/*.sql` is the source of truth for the schema, applied in filename order by
`npm run migrate` (tracked in a `schema_migrations` table, so it's safe to re-run). 23 tables
across 15 migration files:

1. `001_roles_users.sql` — roles, users, permissions (RBAC foundation)
2. `002_academic_structure.sql` — academic years, terms, classes, subjects, teacher assignments
3. `003_people.sql` — students, parent-student links
4. `004_assessments_marks.sql` — assessments, marks, the configurable grading scale
5. `005_attendance.sql`
6. `006_fees.sql` — fee structures, payments
7. `007_announcements.sql` — announcements/events/activities (one table, a `type` column)
8. `008_audit_and_public.sql` — audit log, public admission/contact form submissions
9. `009_timetable.sql` — weekly timetable slots, used for the teacher's "next class" prompt
10. `010_senior_teacher_role.sql` — adds the senior_teacher role
11. `011_expenses.sql` — school expenditure, for the finance "money out" view
12. `012_identity_fields.sql` — birth certificate entry number (students), ID number (parents)
13. `013_birth_cert_required_unique.sql` — the birth certificate entry number becomes **mandatory
    and unique**, so the same child can never be registered twice. Any learner registered before
    this migration is given a placeholder entry number — `PENDING-<admission number>` if it had none,
    or `DUPLICATE-<admission number>` if another learner already held the same number (the earliest
    registered keeps it). The migration never fails on messy old data. Replace the placeholders
    with the real numbers when you have them: an admin opens **Students by Class**, expands the class
    and presses **Edit entry no.** (learners still needing one are flagged "needs real number").
    The same thing is available as `PATCH /api/students/:id`.
14. `014_cbc_grading_scale.sql` — switches grading to Kenya's **CBC 8-level scale** (below). It
    replaces the old A–E placeholder scale, then **regrades every mark already saved** (each mark
    stores the grade it earned). A school that already uses an EE1 band keeps its own scale.
    Safe to re-run.
15. `015_admission_tracking.sql` — lets an admin **admit** an applicant: adds the `admitted` status to
    admission applications and records which learner each one became, who admitted them and when.
    Existing applications are untouched.

### CBC grading

| Level | Marks | Points | | Level | Marks | Points |
|---|---|---|---|---|---|---|
| **EE1** Exceeding | 90–100 | 8 | | **AE1** Approaching | 31–40 | 4 |
| **EE2** Exceeding | 75–89 | 7 | | **AE2** Approaching | 21–30 | 3 |
| **ME1** Meeting | 58–74 | 6 | | **BE1** Below | 11–20 | 2 |
| **ME2** Meeting | 41–57 | 5 | | **BE2** Below | 0–10 | 1 |

(KNEC's published scale lists BE2 as 1–10%; it starts at 0 here so a learner who scored zero still
gets a level.) The scale is data, not code: it lives in `school_settings` and an admin can change
it with `PUT /api/settings/grading-scale`, which validates it (must start at 0% and end at 100%)
and **regrades every stored mark in the same transaction**. A learner's level for a subject comes
from their *average* percentage across that term's approved assessments; their *mean level* from
the average of those subject averages; *total points* is the sum of the subject points; *position*
ranks by average % (equal averages share a position).

### Results sheets and bulk downloads

Every result sheet opens with the **class and term** in a bold, centred heading: one merged cell across the width of the
table, such as "Grade 5 Green — 2026 Term 2", above the column headers (the per-class *Results* sheets, the class
workbook, and the school data download's *All Marks* sheet). In *All Marks*, which can cover several classes and terms,
each class-and-term block gets its own heading and column headers, so the Term and Class columns are no longer repeated
in every row. A sheet with one block keeps its heading and column headers frozen while you scroll; a sheet with several
blocks freezes none of the top rows (a frozen heading would name the wrong block once you scroll down). The heading is
built in `src/services/xlsx.js` (`titleRow`, `table`, `groupedTable`) and tested in `tests/exportHeadings.test.js`.

Everything is generated from the same calculation (`src/services/results.js`), so the on-screen
sheet, the PDF and the Excel files cannot disagree. Only **approved** marks are ever included.

* **Class teacher** — Class Downloads shows the class results sheet for a chosen term, with Excel
  (`.xlsx`) and PDF downloads. The workbook has *Class Results*, *Marks Detail* (one row per mark),
  *Grading Scale* and *About* sheets. Subject teachers assigned to the class can also fetch it.
* **Admin / head / deputy** — *Data & Downloads* builds one workbook from whichever sections are
  ticked: learners, parents & guardians, staff, classes, teaching assignments, timetable, class
  result sheets (one sheet per class), all marks, attendance, fee balances, fee payments,
  expenditure, admission applications and contact messages — or everything at once. The list of
  sections comes from `GET /api/exports/catalog`, so adding a dataset in `src/services/exportData.js`
  makes it appear without touching the frontend. Exports are admin-only, rate-limited, sent with
  `Cache-Control: no-store`, and every one is written to the audit log (who, which sections, which
  term, how many rows). **Passwords are never included** — they're one-way hashes.

`npm run seed` (in `scripts/seed.js`) populates demo data — idempotent, safe to re-run, and it's
also a convenient way to reset demo passwords back to `Demo@2026`. `scripts/reset-db.sh` drops
and recreates the whole dev database before migrating and seeding, for when you want a fully
clean slate (adjust the `psql -U postgres` calls if your local Postgres auth setup differs).

**Loading a class list from the command line.** `npm run import:students -- backend/data/learners.csv`
runs the same importer as the admin *Import Learners* screen against whatever `DATABASE_URL` points to
(local, Neon or Render). Without `--commit` it only checks and prints a summary; with `--commit` it
saves, and writes `learners-parent-logins.csv` (one-time temporary passwords for the new parents — hand
them out, then delete the file) and, if any rows were skipped, `learners-skipped-rows.csv` next to
the CSV. Both are git-ignored, as is everything in `backend/data/`. New parents' passwords are hashed
with bcrypt cost 8 rather than 12 — they are 10 random characters, valid only until the parent's
first sign-in — so that hundreds can be created in one request without timing out on a small host.

## Finance dashboard

The finance portal's **Overview** is one request, `GET /api/finance/dashboard`, and shows:

| Section | What it means |
| --- | --- |
| **Fee collection bar** | *Billed* is what every active learner's class is charged for the term. The bar splits it into **collected**, **due** (still owed, but not late yet) and **overdue** (should already have been paid under the payment schedule). A marker shows how far through the term we are, so you can see whether collection is behind. Money paid beyond a learner's bill is not counted as collected. |
| **Key figures** | Received today and this week (**all** money in: fees and other income; weeks start on Monday), spent this term, **balance on hand** (what is in the account now, from the cash book) and the number of pupils with a balance. |
| **Weekly collections** | Fees received in each week of the term, including quiet weeks. |
| **Collection by class** | Share of each class's billed fees that has been paid, from PP1 upwards. Green is 75% or more, amber 40 to 74%, red under 40%. |
| **Latest payments** | The ten most recent receipts, with how each was paid (M-Pesa, bank, cash). Record the method on the *Record Payment* form under Fee Collection. |
| **Largest overdue balances** | The biggest overdue amounts, each with a **Send reminder** button. |
| **Spending** | Where the term's money went, by expense category. |

**Payment schedule.** "Overdue" needs a deadline, so the finance office sets one on the Overview:
up to three dates, each with the *cumulative* share of the term's fees that should be paid by then
(for example 40% by 19 May, 75% by 3 July, 100% by 18 August; the last must be 100%). Until one is
set nothing counts as overdue, and the dashboard says so. It is stored on the term
(`terms.fee_schedule`).

**Send reminder.** This system has no SMS or email gateway, so the button does not text anyone by
itself. It records the reminder (`fee_reminders`), which the parent then sees on their child's fee
screen in the portal, limits it to one per learner per day, and gives staff the wording plus a
*WhatsApp* link and a *Copy message* button to send it themselves. Adding a real SMS gateway
later only means calling it from `sendFeeReminder` in `src/controllers/financeController.js`.

**Time zone.** "Today" and "this week" are worked out in Nairobi time (`SCHOOL_TIMEZONE`, default
`Africa/Nairobi`), not the server's, so a server running in UTC does not get the date wrong
overnight. The maths lives in `src/services/feeStanding.js` and is covered by `tests/finance.test.js`.

**Demo data.** To see the dashboard full of data on a development machine:

```
npm run seed:finance-demo               # classes PP1-Grade 6, learners, payments, expenses, a schedule
npm run seed:finance-demo -- --remove   # takes exactly that demo data out again
```

It refuses to run when `APP_ENV=production`. Never use it on a real school's database.

## Cash book: every payment into and out of the school's account

The school's account is recorded in three places, and the **Cash Book** reads them together:

| Money | Recorded under | Details kept |
| --- | --- | --- |
| **In: school fees** | *Fee Collection* | learner, amount, date, how paid (M-Pesa / bank / cash), reference |
| **In: everything else** | *Other Income*: government capitation, donations or sponsorship, hire of facilities, sale of items, other | who paid, amount, date, how paid, reference, description |
| **Out: expenses** | *Expenditure*: salaries, supplies, utilities, maintenance, transport, feeding programme, other | paid to, amount, date, how paid, reference, description |

The **Cash Book** (finance office and head teacher/deputy/super admin) lists all of it in date order with the
**balance after every entry**, totals for money in and out (and by M-Pesa, bank and cash), filters (dates, in/out,
type, how paid, search by name, reference or category), paging, and **Download Excel** for the auditors, the board
or the Ministry. Nothing is stored twice: the book is a view over those records, so it can never disagree with them.

**Opening balance.** Enter what was in the account on the day you started using the system (with that date).
From then on *balance on hand* and the book's balance column are the real account balance: opening balance plus
everything paid in, minus everything paid out, from that date to today. Entries dated before the opening balance
date are still listed, greyed, but not counted, because the opening balance already includes them. Without an
opening balance, the balance is counted from the first entry recorded.

**Entries are never edited or deleted** through the system (every one is tied to the person who recorded it and
written to the audit log), so the book can be trusted. Check an amount before saving it.

**Coming from the "School account" version.** Some copies of this project were given a different version of the
same feature (migration `017_school_account.sql`: an `other_income` table with an `income_date` column, and
`payee`, `method`, `reference` columns on `expenses`). Migrations `019` and `020` bring such a database across
without losing anything: `income_date` is renamed `received_on`, each expense's `payee` is copied into `paid_to`,
and a `fee_reminders` table that does not match this version is kept as `fee_reminders_previous` and replaced.
Cheques are a payment method here too. Its `reversed_entries` table and opening balance (`account_opening` in
`school_settings`) are left untouched but are not used by this version. **Back the database up first**
(`pg_dump`), and replace the whole project folder rather than copying files across.

**What this does not do (yet): capture payments automatically.** Money is recorded when the finance office enters
it. Picking up M-Pesa paybill/till payments or bank credits by themselves would need Safaricom Daraja (or the
bank's API) credentials and a public HTTPS address for the callbacks; the cash book is built so those payments
could be written into the same fee-payment and other-income records. Tests: `tests/cashbook.test.js`.

## Messages (staff)

A place for the administration, class teachers and teachers to write to each other, kept inside the school system.

- **The administration** (head teacher, deputy, super admin) sees **class teachers** and **teachers** (subject teachers)
  in separate lists, each person in their own conversation, plus teachers who have no class or subject yet. Two
  **broadcast channels**, *All class teachers* and *All teachers*, reach a whole group at once.
- **A class teacher** writes to the administration and to the subject teachers of their own class.
- **A subject teacher** writes to the administration and to the class teachers of the classes they teach in.
- **The senior teacher**, who assigns subject teachers, can write to any teacher; any teacher can write to them.
- Two teachers with no such link cannot write to each other. Parents and finance staff do not use messaging.
- Only the administration posts to a broadcast channel; teachers read it and **reply privately**. Who belongs to a
  channel is worked out from roles and class assignments, so a teacher who becomes a class teacher joins by themselves.
- **Privacy:** only the two people in a conversation can read it, and the head teacher cannot read other people's
  conversations either. The audit log records that a broadcast happened, never what it said.
- Messages are plain text (up to 4,000 characters) and are never edited or deleted. If someone is deleted, their old
  messages stay, shown as "Deleted user" after a permanent delete.
- The menu shows an unread badge, and the open page checks for new messages every 15 seconds. (There is no email or
  SMS for messages; people see them when they open the portal.)

Rules in `src/services/messaging.js`, endpoints under `/api/messages` (`contacts`, `conversation`, `unread-count`,
`direct/:userId`, `groups/:key`, `threads/:id/read`), tests in `tests/messages.test.js`, migration `021_messages.sql`.

## Email and temporary passwords

When an administrator resets a user's password (or a class teacher resets a parent's), **the server makes a
random temporary password and emails it to that person's own address**. Whoever clicked the button never sees
it. The person must choose their own password at next login, and the old one stops working immediately.

Email goes out through the school's own mail account. Set these in `backend/.env` (see `.env.example`):

```
SMTP_HOST=smtp.gmail.com      # your mail provider's server
SMTP_PORT=587                 # 587 normally; 465 together with SMTP_SECURE=true
SMTP_USER=office@yourschool.ac.ke
SMTP_PASS=your-app-password
MAIL_FROM="Your School <office@yourschool.ac.ke>"   # optional
```

For a Gmail address: turn on 2-step verification, create an **App password** under Google Account > Security,
and use that as `SMTP_PASS` (your normal Gmail password will not work). Restart the server after editing `.env`.

- **Email not set up** (`SMTP_HOST` empty): nothing is emailed. The reset still works, and the temporary password
  is shown once on screen so it can be passed on in person, as before.
- **Email set up but sending fails** (wrong password, server unreachable, bad address): the reset is
  **cancelled and nothing changes**, so nobody is locked out by a password they were never sent. The screen says
  why, e.g. "the mail server rejected the email account login (check SMTP_USER and SMTP_PASS)".

Passwords are never typed in by the person doing the reset any more. The wording of the email is in
`src/services/accountSecurity.js`, and it uses the school's name from School Profile.

## Deleting users

**Delete** does not destroy anything. The account is closed at once (no login, hidden from the lists), the
person is taken out of their class, subject, timetable and parent-child links, and a saved copy of who they
were and what they were linked to goes into **Deleted Users**. Marks, attendance, payments and everything else
they entered stay exactly where they are. It stays that way until an administrator deletes the person
permanently, however long that takes: nothing expires.

From **Deleted Users** an administrator can:

- **Restore**: the account, its class-teacher role, subject assignments, timetable slots and parent-child links
  come back as they were. (A class that has since been given a different class teacher keeps the new one.)
- **Download data**: a JSON file of the saved profile, links, counts of what they entered, and their activity trail.
- **Delete permanently** (the administrator types `DELETE` to confirm): the saved copy is erased and their
  personal details (name, email, phone, ID number, password) are wiped. Records they entered, such as marks and
  payments, are **kept**, shown as "Deleted user", because those belong to the learners and the school.
  If nothing at all refers to the person, their row is removed completely.

Safeguards: you cannot delete yourself; the last active administrator cannot be deleted; a deleted user's email
stays reserved (restore them, or delete them permanently, to free it); and a deleted user cannot sign in even with
a session that was already open. Every delete, restore and permanent delete is written to the audit log, without
the person's name or email. See `src/services/userArchive.js` and migration `017_user_archive.sql`.

## Class teachers and subject teachers

These are two different jobs, set by different people.

| | **Class teacher** | **Subject teacher** |
| --- | --- | --- |
| Chosen by | the head teacher, deputy or super admin (*Classes & Fees*) | the senior teacher (*Assign Subject Teachers*); the head teacher and deputy can do it too, so the school is never stuck without a senior teacher |
| How many | **one per class**, and a teacher can be class teacher of **one class only** | a teacher can teach **several subjects in a class**, and **in different classes** |
| What it lets them do | look after the class: register learners and parents into it, the class roster and downloads, reset a parent's password | set assessments and enter marks for the subjects they are assigned (not just any subject in their class) |

A class teacher is not automatically a subject teacher, and a subject teacher is not the class teacher. One person
can be class teacher of one class and a subject teacher in several (including their own). The senior teacher cannot
choose a class teacher, and choosing a new class teacher replaces the old one. If a teacher is already class
teacher of another class the portal says which, and the head teacher first takes them off that class (*Remove
class teacher*) before giving them another. This is enforced by the server (`classController.js`) and, as a safety
net, by a database index (migration `018_one_class_per_class_teacher.sql`). If your data already had a teacher as
class teacher of two classes, the index is not created (nothing is changed behind your back); those classes are
flagged "more than one class" under *Students by Class* so you can fix them. Tests: `tests/teaching.test.js`.

## Who can register learners

A **teacher** (or senior teacher) can register a learner only into a class where they are the **class teacher**;
being a subject teacher in a class is not enough. The **head teacher, deputy head teacher and super admin** can
register into any class, and only they can admit an applicant from the admissions inbox. This is enforced on the
server (`createStudent` in `studentController.js`, tested in `tests/studentRegistration.test.js`), and the
Register Student screen only offers a teacher the classes they are class teacher of.

## Using this for another school

Nothing about a particular school is written into the code: the name, motto, town, address, email
and phone come from the school's own **profile**, so the same project can be deployed once per
school (one copy, one database, per school).

**Setting it up for a new school**

1. Deploy a copy as usual (own database, own `JWT_SECRET`).
2. Set `SCHOOL_NAME` (and any other `SCHOOL_*` variables you like) so the very first page load
   already shows the right name. If you skip this the site shows the neutral placeholder
   "Your School Name".
3. Log in as the head teacher and open **School Profile** in the portal. Whatever is saved there
   takes over from the environment variables, and can be changed at any time with no redeploy.

**Website colour.** Under *School Profile* the admin picks the school's primary colour from nine suggested
colours, the colour picker, or a hex code such as `#1E40AF`; a small mock-up of the website shows the result
before saving. The colour recolours the public website, the login page and the portal together (header,
buttons, footer, borders). It is applied through `GET /theme.css`, a tiny stylesheet every page loads after
`style.css`, so there is no flash of the old colour. Because light text sits on the primary colour, a colour
that is too light to read (WCAG contrast below 4.5 to 1 against the page's light text) is refused with a
darker suggestion (`src/services/theme.js`); the darker header/footer shade and the tinted borders are worked
out automatically. Status colours that carry meaning, such as green for "collected" and red for "overdue" on
the finance dashboard, do not change with the school's colour. An empty colour means the original green.

**Social media and WhatsApp in the footer.** Under *School Profile* the admin also enters the school's
Facebook, Instagram, X, YouTube and TikTok (a full link or just the page name such as `@yourschool`) and
up to two WhatsApp numbers, each with an optional label such as *Office* or *Admissions*. They appear in
the public site's footer as tappable buttons (a visitor who taps a WhatsApp number opens a chat with it).
A box left empty is simply not shown, and if everything is empty the whole block stays hidden. What is
saved is tidied first (`src/services/social.js`): a page name becomes a proper `https` link, a link to the
wrong site or a non-web link such as `javascript:` is refused with a message, and WhatsApp numbers are
stored as digits with the country code (`254712345678`). The portal shows a live preview of the footer.

**Where the profile shows up:** the public website (header, footer with social links and WhatsApp, hero, contact), the login page,
the portal sidebar and browser-tab titles, the heading of results PDFs, the *School* line of Excel
downloads, and the download file names.

**How it works:** the profile is a single JSON row in `school_settings` (key `school_profile`), read
by `src/services/schoolProfile.js`. Order of precedence per field: saved profile, then the
`SCHOOL_*` environment variables, then the placeholder. Leaving *Short name* blank makes it follow
the full name. The frontend fills `data-school="..."` placeholders from `GET /api/public/school`
(`frontend/branding.js`), so any new page can show the school's details by using the same attributes.

**Still specific to the first school:** the demo accounts printed on `login.html` and created by
`npm run seed`, and the descriptive copy lower down `index.html` (leadership, statistics, gallery
captions). Replace those per school; remove the demo-accounts notice before going live.

## Authentication & RBAC

- Login returns the JWT in an **httpOnly cookie**, not in the JSON body — client-side JS never
  touches the token directly, which rules out a whole class of XSS-token-theft issues.
- Passwords are hashed with bcrypt (12 rounds). Accounts lock for 15 minutes after 5 failed
  login attempts.
- **Passwords can't be viewed by anyone — by design.** bcrypt is a one-way hash, so there is no
  way to read a password back, even after a parent changes it. Storing them in a recoverable
  form would put every parent's password at risk if the database ever leaked, and people reuse
  passwords. Instead, a class teacher can **reset the password of a parent in their own class**
  (`POST /api/parents/:parentId/reset-password`): the server makes a fresh temporary password
  and, when email is set up (see "Email and temporary passwords"), **emails it to the parent**, so
  the teacher never sees it. The parent is forced to choose their own at next login. Admins can
  reset any account the same way.
  The class roster CSV and the Downloads screen therefore list name, email, phone and ID
  number — never a password.
- Every protected route runs through `authenticate` (validates the token, re-checks the account
  is still active) and usually `authorize(...roles)` (checks the role is on an allow-list).
- Beyond role checks, `src/middleware/scope.js` enforces **ownership**: parents can only ever
  read data for children in `parent_student`; teachers can only touch classes/subjects listed in
  `teacher_subjects` (or where they're the `class_teacher`). This is checked at the database
  level on every request, not inferred from what the UI shows.
- Six roles: `super_admin`, `head_teacher`, `deputy_head_teacher`, `teacher`, `senior_teacher`,
  `parent`, `finance_office_staff`. A senior teacher has identical permissions to a teacher
  (`src/middleware/scope.js`'s `isTeachingRole()` treats them the same everywhere — own classes,
  marks, attendance, registering students/parents) plus one extra: owning the school timetable
  (see below). That split is deliberate — building the timetable is the senior teacher's job,
  not the head teacher's or deputy's, though school leadership can still view it.
- **Head teacher and deputy head teacher can also teach.** They're in `isTeachingRole()` too, so
  they can be assigned to a class/subject and use the same "Teaching View" dashboard as any
  teacher. This is additive: functions that need their existing unrestricted admin behaviour to
  stay unrestricted (registering any student, posting a school-wide announcement) explicitly
  check `isSchoolWide()` first and bypass the teaching-scope check; functions where the action
  is inherently a teaching one (creating an assessment, entering marks) apply the scope check
  unconditionally — even a head teacher must have a genuine `teacher_subjects` assignment to
  submit marks for a class. See the comments in `scope.js` and the controllers that guard this
  (`studentController.createStudent`, `parentController.registerParentForStudent`,
  `announcementController.createAnnouncement`) if extending this further.

## API reference

All routes are under `/api`. Authenticated routes expect the cookie set by `/api/auth/login`.

```
POST   /api/auth/login              Log in
POST   /api/auth/logout
GET    /api/auth/me
POST   /api/auth/change-password

GET    /api/users                   Admin: list/create/update users
POST   /api/users
PATCH  /api/users/:id
POST   /api/users/:id/reset-password   Admin: server-made temporary password, emailed to the user
DELETE /api/users/:id               Admin: delete = archive (account closed, records kept)
GET    /api/users/archive           Admin: the Deleted Users list, with what is saved for each
GET    /api/users/archive/:id/export          Download that person's saved data (JSON)
POST   /api/users/archive/:id/restore         Bring them back as they were
DELETE /api/users/archive/:id       Delete permanently (body: {"confirm":"DELETE"})

GET    /api/academic/years          Academic years & terms
POST   /api/academic/years
GET    /api/academic/terms
POST   /api/academic/terms
GET    /api/academic/terms/current

GET    /api/classes                 Classes, subjects, teacher assignments
POST   /api/classes
PATCH  /api/classes/:id/class-teacher   Head teacher/deputy/super admin: set a class's class teacher (replaces the old one; a teacher can be class teacher of one class only)
DELETE /api/classes/:id/class-teacher   Same: take the class teacher off the class (for example to move them)
GET    /api/classes/mine            Teacher/senior teacher's own assigned classes (is_class_teacher flags the ones they own)
GET    /api/classes/subjects
POST   /api/classes/subjects        Admin: add a subject (name unique)
POST   /api/classes/assign-teacher  Senior teacher (or head/deputy/super admin): make a teacher a subject teacher for a subject in a class
PATCH  /api/classes/assign-teacher/:id   Senior teacher / admin: hand that class+subject to a different teacher (timetable slots move with it)
DELETE /api/classes/assign-teacher/:id   Senior teacher / admin: remove a teacher from that class+subject (their timetable slots for it go too)
GET    /api/classes/assignments     Senior teacher / admin: every class-subject-teacher assignment school-wide
GET    /api/classes/:id/roster      Learners + parent/guardian contact details. The class's own class teacher, admin, finance
GET    /api/classes/:id/roster/export   Same, as a CSV download. Never includes passwords
GET    /api/classes/teachers        Senior teacher / admin: teacher list, saying who is already a class teacher
GET    /api/classes/mine            A teacher's own classes, with their job in each (class teacher / subject teacher + subjects)
GET    /api/classes/teachers/:teacherId/assignments

GET    /api/students                Scoped by role. Admin/finance: all (?classId=, ?unassignedParent=true = learners with no parent yet)
GET    /api/students/my-children    Parent's own linked children
POST   /api/students                Class teacher: only into the class they are class teacher of. Admin/head/deputy: any class.
                                     classId is required for everyone. Admin only: admissionEnquiryId admits that application —
                                     the learner is created and the application set to "admitted" (linked to the learner) in one
                                     transaction (409 ALREADY_ADMITTED if it was admitted before; 403 for anyone but an admin).
                                     birthCertificateNo is required and unique (409 DUPLICATE_BIRTH_CERT / DUPLICATE_ADMISSION_NUMBER)
POST   /api/import/students/preview   Admin only: { text, createMissingClasses } — reads a CSV/TSV (or rows pasted from Excel), checks every
                                     row (duplicates in the file and in the database, dates, phones, e-mails, classes) and reports what WOULD
                                     happen; saves nothing
POST   /api/import/students          Admin only: same body; saves every valid row in ONE transaction — creates missing classes (when allowed),
                                     one parent account per e-mail (siblings share it), the parent↔child links, and returns the one-time
                                     temporary-password sheet for NEW parents (not stored). 422 NOTHING_TO_IMPORT if there is nothing new
GET    /api/import/students/template  Admin only: a sample CSV with the expected headings
GET    /api/import/marks/template[?classId=]  Teacher/admin: a sample marks sheet, or (with a class they teach) that class's learners with a column per subject
POST   /api/import/marks/preview     Teacher/admin: { text, termId, assessmentName, maxMarks, saveAs: draft|submit|approve, createMissingSubjects }
                                     reads a CSV/TSV/pasted sheet (one row per learner by admission number, one column per subject) and reports
                                     what WOULD be saved — by subject and class, the CBC grades, every problem — saving nothing. Blank / - / N/A / ABS
                                     cells = subject not done = skipped; a heading like "Mathematics (50)" sets that subject's maximum
POST   /api/import/marks             Same body (+ skipProblems): saves the marks in ONE transaction into the usual assessments (created if new,
                                     existing drafts updated, submitted/approved ones are locked and reported). A teacher may enter only the class+subject
                                     pairs assigned to them; admins any. approve is admins only. 422 PROBLEMS_FOUND unless skipProblems (then kept as a draft)
GET    /api/students/:id
PATCH  /api/students/:id            Admin only (promote/transfer/archive, correct DOB / entry no.)
GET    /api/students/:id/marks      Parent view is gated to approved results only
GET    /api/students/:id/attendance
GET    /api/students/:id/fees/balance?termId=

POST   /api/parents/register        The learner's class teacher — not just any teacher of the class — or an admin: create/link a parent, collecting email, phone + ID number
POST   /api/parents/link            Admin links an existing parent account to a student
POST   /api/parents/:parentId/reset-password   Class teacher (parent of a learner in their class) or admin: issue a new temporary password, shown once
DELETE /api/parents/:parentId/students/:studentId
GET    /api/parents/:parentId/children

GET    /api/assessments             Scoped to teacher's own classes unless admin
POST   /api/assessments
GET    /api/assessments/:id
GET    /api/assessments/:id/marks
POST   /api/assessments/:id/marks   Bulk enter/update — locked once submitted
POST   /api/assessments/:id/submit
POST   /api/assessments/:id/approve Admin only
POST   /api/assessments/:id/reject  Admin only, with optional comment

POST   /api/attendance              Bulk mark a class for a date
GET    /api/attendance/class/:classId/date/:date          Preview a class's attendance for a date
GET    /api/attendance/class/:classId/date/:date/export   CSV of every learner that day (unmarked ones show "Not marked")

GET    /api/fees/structures
POST   /api/fees/structures
POST   /api/fees/payments            Finance/admin: record a payment (optional method: mpesa | bank | cash | other)
GET    /api/fees/classes/:classId/summary?termId=

GET    /api/finance/summary?termId=     Finance/admin: money in (fees) vs money out (expenses) vs net
GET    /api/finance/expenses?termId=    Finance/admin: expense history
POST   /api/finance/expenses            Finance/admin: record an expense (category, amount, date, paid by, reference, paid to)
GET    /api/finance/income?termId=      Finance/admin: other-income history
POST   /api/finance/income              Finance/admin: record money in that is not school fees
GET    /api/finance/cashbook            Finance/admin: every payment in and out, with running balance (filters: from, to, direction, kind, method, category, q, page)
GET    /api/finance/cashbook/export     The same, as an Excel file
GET    /api/finance/opening-balance     What was in the account when the school started using the system
PUT    /api/finance/opening-balance     Set it (amount, asOf date, note) / DELETE to remove it
GET    /api/finance/dashboard?termId=   Finance/admin: everything the finance Overview shows, in one request
PUT    /api/finance/schedule            Finance/admin: set (or, with an empty list, clear) the term's payment schedule
POST   /api/finance/reminders           Finance/admin: record a fee reminder for a learner with an overdue balance

GET    /api/announcements           Scoped by role
POST   /api/announcements
DELETE /api/announcements/:id

GET    /api/settings/grading-scale
PUT    /api/settings/grading-scale  Admin only
GET    /api/settings/school         Admin only — the school's name, motto and contact details
PUT    /api/settings/school         Admin only (partial updates keep the fields not sent)

GET    /api/audit-logs              Admin only

GET    /api/reports/summary         Admin only (includes newEnquiries: unanswered admission/contact submissions)
GET    /api/reports/students/:id/results.pdf        One learner's approved results as a PDF (parent: own child; teacher: own class; admin)
GET    /api/reports/classes/:id/results?termId=     Class results sheet as JSON (subject averages, CBC levels, points, positions)
GET    /api/reports/classes/:id/results.xlsx?termId= Same, as an Excel workbook (assigned teacher, admin)
GET    /api/reports/classes/:id/results.pdf?termId= Same, as a PDF (assigned teacher, admin)
GET    /api/exports/catalog                         Admin only: the sections that can be downloaded
GET    /api/exports/workbook?sections=a,b|all&termId=<id>|all   Admin only: one .xlsx with a sheet (or more) per section
GET    /api/reports/class-performance?classId=&termId=&format=csv|json

GET    /api/timetable               Admin/senior teacher: full school timetable (view-only for admin)
POST   /api/timetable               Senior teacher (or super_admin): add a slot — teacher must already be assigned to that class/subject
GET    /api/timetable/mine          Teacher/senior teacher: their own weekly schedule
DELETE /api/timetable/:id           Senior teacher (or super_admin)

GET    /api/inquiries/admissions            Admin only: the admission applications received from the public form
PATCH  /api/inquiries/admissions/:id        status: new | contacted | closed ("admitted" is set only by admitting the applicant and is final)
GET    /api/inquiries/contact               Admin only: contact-form messages
PATCH  /api/inquiries/contact/:id           status: new | read | closed

POST   /api/public/admissions       No auth required
POST   /api/public/contact
GET    /api/public/school           The school's name/contact details, for the public site and login page
GET    /api/public/fee-structure
GET    /api/public/announcements
```

## Deploying to Render

`render.yaml` at the project root is a Render Blueprint — one file that provisions the
PostgreSQL database and the web service together, already wired to each other.

1. **Push this project to a GitHub repository.** A plain `git init && git add . && git commit`
   and push to a new repo works fine — `.gitignore` already excludes `node_modules` and `.env`.
2. In the [Render dashboard](https://dashboard.render.com), click **New +** → **Blueprint** and
   connect that repo. Render detects `render.yaml` automatically.
3. Review what it's about to create (a PostgreSQL database + a web service) and click **Apply**.
   Render provisions the database, generates a random `JWT_SECRET`, wires `DATABASE_URL` from
   the database it just created into the web service, and deploys.
4. **The schema sets itself up.** `server.js` runs any pending `database/migrations/*.sql`
   automatically on boot (`AUTO_MIGRATE=true` by default) — there's no separate migration step.
5. Once the first deploy finishes, open the web service's **Environment** tab, fill in `APP_URL`
   with the `https://….onrender.com` address Render assigned it, and save (triggers a quick
   redeploy). Not required for day-to-day use — the frontend is served from this same service,
   so it's all same-origin — but worth setting correctly.
6. **Create your first account.** Open the service's **Shell** tab in the Render dashboard and
   run `npm run seed`. This creates the demo accounts from the root README, including a Head
   Teacher login — sign in with that, then use the dashboard to add your school's real staff.
   `npm run seed` also creates sample students/classes/marks for demonstration; before going live
   with real students, either remove those demo records from the dashboard or ask for a version
   of the seed script trimmed to just the first admin account.

**Free-tier notes:** Render's free web services spin down after inactivity (the first request
after a quiet spell takes ~30–60 seconds to wake up), and the free Postgres plan is meant for
light evaluation, not data you can't afford to lose. Upgrade both before this holds real student
records.

**Already using Neon** from local development? Keep using it — delete the `databases:` block
from `render.yaml` (or just ignore the database Render creates) and set `DATABASE_URL` on the
web service directly to your Neon connection string instead. Everything else above is the same.

## What's not implemented yet

- **Payment gateway.** Fees are recorded manually (`POST /api/fees/payments`) by finance/admin
  staff, mirroring how the school reconciles M-Pesa/bank payments today. Wiring a live gateway
  (Safaricom Daraja API, for instance) would sit behind that same endpoint.
- **Designed report cards.** Per-learner and whole-class results PDFs exist (approved marks
  only), but they are plain tables — no school crest, teacher/head-teacher comments or signature
  blocks yet.
- **File uploads** for learning materials, assignment attachments, or gallery photos. No object
  storage is wired up (`STORAGE_BUCKET` in `.env.example` is a placeholder).
- **Email/SMS notifications.** `EMAIL_*` and `SMS_API_KEY` are placeholders; nothing sends yet.
  A consequence: when a teacher registers a new parent account, the one-time temporary password
  is returned directly in the API response (and shown in the dashboard) for the teacher to pass
  along in person — there's no automated "invite" email for brand-new accounts yet (only password resets are emailed).
- **Editing users/classes in place.** The dashboard can create users, classes and subjects and
  reset/disable/delete users, but renaming a class or editing a user's details is still API-only
  (`PATCH /api/users/:id`).
- **Dedicated test database.** `npm test` and `scripts/smoke-test.sh` both currently run against
  whatever database `DATABASE_URL` points at (your dev DB), not an isolated, disposable test DB.
  Fine for now; worth fixing before wiring this into CI.
- **HTTPS, production secret rotation, and a real deployment.** `helmet`, CORS, and rate limiting
  are in place, but `COOKIE_SECURE=true` (and therefore HTTPS) is required before this goes
  anywhere real. Nothing here has had a professional security review.
- **Notifications, messaging, gallery albums, in-app parent-teacher messaging** — mentioned in
  the original project brief as later-phase features; not started.

## A note on scope

This is a working core, not a finished product: the school's own "Definition of Done" includes
things like staff training and user acceptance testing that no amount of code can satisfy on its
own. Treat this as a solid, tested foundation to build the remaining features on — not as
something to point at real student data yet.
