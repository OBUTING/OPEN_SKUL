# Githurai Primary School — Web & School Management System

A public website plus role-based Parent / Teacher / Admin portals, built from the project
README. This version has a **real backend**: PostgreSQL database, Express API, JWT auth in an
httpOnly cookie, bcrypt password hashing, and server-enforced role-based access control — not
just a UI mock.

```
.
├── backend/          Express API + PostgreSQL access layer
├── database/         SQL migrations (source of truth for the schema)
└── frontend/         Public website + login + portal dashboards (static HTML/CSS/JS)
```

The backend serves the frontend as static files from the same Express app, so in normal use
there's only **one process to run** and everything lives at `http://localhost:3000`.

## Quick start

Prerequisites: Node.js 18+, PostgreSQL 14+ running locally (or reachable via `DATABASE_URL`).

```bash
cd backend
npm install
cp .env.example .env        # then edit DATABASE_URL and JWT_SECRET
createdb githurai_primary_dev   # or whatever DB name you put in .env

npm run migrate             # applies database/migrations/*.sql
npm run seed                # creates demo accounts + sample data (idempotent — safe to re-run)
npm run seed:finance-demo    # optional: fills the finance dashboard with demo data (--remove to undo)
npm start                   # http://localhost:3000
```

Visit `http://localhost:3000` for the public site, or `http://localhost:3000/login.html` to log
into a portal.

### Demo accounts

Seeded by `npm run seed`, all using password **`Demo@2026`**:

| Role | Email |
|---|---|
| Head Teacher / Admin | `grace.wanjiru@githuraiprimary.ac.ke` |
| Teacher | `otieno.odhiambo@githuraiprimary.ac.ke` |
| Senior Teacher | `james.mwangi@githuraiprimary.ac.ke` |
| Finance / Office Staff | `susan.kariuki@githuraiprimary.ac.ke` |
| Parent | `njeri.kamau@example.com` |

**These are demo credentials. Rotate or delete them before any real deployment.**

You can also run `npm run migrate`, `npm run seed`, `npm start` and `npm test` from this top-level
folder — they just forward to `backend/`.

### Running the tests

```bash
npm test                          # Jest — unit tests for grading logic + auth/RBAC integration tests
bash scripts/smoke-test.sh        # 42-assertion smoke test of the whole API (server must be running)
bash scripts/senior-teacher-test.sh   # senior teacher / timetable ownership
bash scripts/round4-test.sh           # head-teacher teaching, user reset/delete, finance money in/out
bash scripts/round5-test.sh           # class-teacher-only registration, unique entry no., roster/PDF/attendance downloads, enquiries
bash scripts/round6-test.sh           # CBC 8-level grading, class results sheet (JSON/Excel), admin bulk exports + audit
bash scripts/round7-test.sh           # admins admit/register learners into any class, admit from the applications inbox
bash scripts/round8-test.sh           # bulk import of learners + parents from a spreadsheet (admin only), 400-row load
bash scripts/round9-test.sh           # bulk import of subject marks: blank = not done (skipped), CBC grading, locking, access rules, whole-school sheet
```

The `scripts/*.sh` tests expect a freshly migrated and seeded database (`bash scripts/reset-db.sh`)
and the server running on port 3000.

Both currently run against your dev database rather than an isolated test database — see
`backend/README.md` for the caveat.

## What's actually implemented

Real, working, and covered by tests: authentication with account lockout after repeated failed
logins; role-based access control enforced **on the server** (parents only ever see their own
linked children, teachers only their assigned classes/subjects); the full marks workflow
(teacher enters marks → submits → admin approves or rejects → parent sees results **only** once
approved) with percentage and **CBC level (EE1, EE2, ME1, ME2, AE1, AE2, BE1, BE2)** auto-calculated
against a grading scale the admin can edit, not a hard-coded one; attendance recording and rate calculation; fee structures, payment recording,
and balance calculation; announcements (also used for events/activities and the public site's
News section) with proper audience scoping; an audit log of administrative actions; and the
public site's admissions and contact forms writing to the database.

On top of that: the **head teacher/admin adds teacher and staff accounts**, and **teachers
register their own students and parents/guardians** (scoped to classes they actually teach) —
registering a parent collects an email and phone number, creates the account with a one-time
temporary password (there's no email/SMS integration yet, so this is returned for the teacher to
hand over directly), and links it to the student in one step; registering the same email twice
links to the existing account instead of duplicating it. The admin also **assigns each class a
class teacher and assigns teachers to teach subjects in other classes** as assisting/partner
teachers — a teacher can be the homeroom class teacher of one class and also teach subjects in
several others. **The head teacher and deputy head teacher can teach too** — they can be
assigned to classes/subjects like any teacher and switch to a "Teaching View" from their
dashboard, while keeping their existing unrestricted admin powers (registering any student,
posting school-wide announcements) fully intact; only the specific act of teaching — creating an
assessment, entering marks — is scoped to a genuine assignment, for admins and teachers alike.
There's a dedicated **senior teacher** role: a teacher in every other respect, but the one who
owns building and maintaining the whole school's **timetable** — the head teacher/deputy can
still see it, but only the senior teacher (and system admin) can edit it. Every teaching-role
dashboard shows a **weekly timetable** with a "what's next" prompt. The **admin can reset any
user's password, disable/re-enable accounts, and delete accounts** that have no history attached
(deleting one with real activity — marks entered, payments recorded — is refused with a clear
explanation, since erasing that history isn't something you want even when removing someone's
access). **Finance now tracks money out as well as money in** — an Overview with money
in/out/net, the existing fee collection view, and a new Expenditure section for recording school
expenses by category. Every portal now shows one section at a time — click a nav item to switch
views — rather than one long scrolling page, and the public site works the same way. Sections
fetch their data the first time you open them, so the portals load fast, and the left menu stays
frozen while you scroll (on a phone it becomes a frozen top bar).

**Registration: the class teacher for their own class, admins for any class.** A class's own class
teacher can register learners into it and register their parents/guardians (a subject teacher who
merely teaches in the class cannot). The **head teacher, deputy and super admin** can admit and
register learners into **any** class from the **Admissions & Registration** screen, register the
parents, and see every learner still waiting for a parent. Applications that arrive through the
public website appear in **Enquiries** with an **Admit** button: it opens the registration form
with the child's name, the suggested class and the guardian's details filled in, and registering
the learner marks the application **admitted** (with the learner it became) in the same step.
Only admins can admit an applicant, and an application can only be admitted once.

**Bulk import: a whole class list, or the whole school, in one go.** Admins have an **Import Learners**
screen (and an `npm run import:students` command). Give it a spreadsheet saved as CSV — or paste rows
copied from Excel/Google Sheets — with the headings `Pupil Full Name, Gender, Grade, Admission Number,
Birth Certificate Number, Date of Birth, Parent/Guardian Name, Parent Email, Parent ID Number, Parent
Phone Number, Relationship to Pupil` (the order doesn't matter; a sample file can be downloaded from the
screen). **Check the data** first: it reports what would be saved and every problem row, and changes
nothing. **Import** then saves the good rows in a single transaction: classes that don't exist yet are
created (e.g. "Grade 4 Blue"), each learner goes into the class named in `Grade`, and each parent gets one
account (brothers and sisters who share a parent email share one parent login) with a one-time
temporary password they must change at first sign-in. The temporary passwords are shown **once**, as a
downloadable parent login sheet — they are not stored and cannot be looked up afterwards (an admin or
class teacher can issue a fresh one for any parent). Importing the same file again is safe: learners
already registered are recognised and left alone. Real learner files and login sheets contain personal
data — keep them in `backend/data/` (ignored by git) and never push them to GitHub.

**Bulk import of marks: a sheet with one row per learner and one column per subject.** The
**Import Marks** screen (teachers and admins) takes a CSV — or rows pasted from Excel/Google Sheets —
with an `Admission Number` column (that is how each learner is recognised), optionally `Pupil Full Name`,
and one column per subject headed with the subject's name (`Mathematics`, `English`, `Kiswahili`, …; common
short forms such as *Maths* are understood). **A blank cell — or `-`, `N/A`, `ABS` — means the learner did
not do that subject: no mark is created, nothing is graded for it, and it does not pull their average
down; only the subjects they did are graded.** A real `0` is a score of zero and is graded. Choose the
term, name the exam (for example "End of Term 2 Exam") and the mark it is out of; if one subject was marked
out of something different, put that in its heading — `Mathematics (50)` or `Science /30`. Every mark is
graded on the CBC scale (EE1 … BE2) exactly as if typed in by hand, and lands in the usual assessments, so
it follows the normal draft → submitted → approved steps (an exam that is already submitted or approved is
locked). Importing the same exam name again corrects the draft instead of duplicating it. **Check the
marks** first: it shows what would be saved by subject and class, the grades they will get, and every
problem with its row number, and saves nothing. The learner's class comes from the school records, so one
sheet can hold one class or the whole school; a class sheet with the learners already listed can be
downloaded from the screen. **Who may import:** a teacher only the subjects they are assigned to teach, in the
classes they teach them (the same rule as typing marks in); the head teacher, deputy and super admin any
class and subject, and they may also send the marks for approval or approve them straight away and create
subjects that don't exist yet. A learner's **birth certificate entry
number is mandatory and unique**, so the same child can't be registered twice (the system still
uses an internal ID as the technical primary key, because a typo in an entry number must stay
correctable — the entry number is what is enforced as unique and required). Once a parent is
registered, the child drops off the parent form's list, so the learners still showing are the
ones awaiting a parent. Each class teacher has a **Class Downloads** area: the class roster with
parents' contact details (CSV), results as PDF for one learner or the whole class, an attendance
preview and CSV download for any date, and a **Reset password** button per parent. **Passwords
themselves can't be shown to anyone** — they're stored as one-way hashes, which is what protects
parents if the database is ever exposed — so "reset" issues a new temporary password instead.
**Admins and finance can see every class with its class teacher and learners**, admins can **add
subjects**, **change or remove the teacher** of any subject in any class, and read the **admission
applications and contact messages** sent from the public website in an Enquiries inbox (with a
count on their dashboard). Parents can download their own child's results as a PDF.

**CBC grading and results sheets.** Marks are graded on Kenya's 8-level CBC scale — EE1, EE2, ME1,
ME2, AE1, AE2, BE1, BE2 — shown as colour-coded badges (typing a mark in the entry screen shows
the level live). Each class teacher's Class Downloads area has a **class results sheet** for any
term: every learner's subject averages and levels, total points, mean level and class position,
downloadable as an **Excel file** (or PDF). The admin has a **Data & Downloads** area: one click for
the whole school's data, all students' results, learners & parents or fees & money — or tick
exactly the sections you want (learners, parents, staff, classes, timetable, marks, attendance,
fees, payments, expenditure, enquiries…) and get a single workbook. Only approved marks are ever
included, passwords never are, and every export is recorded in the Audit Log.

**School name and details are editable, not hard-coded.** Each school sets its own name, motto and
contact details under *School Profile* in the admin portal; they flow through to the public site,
login page, PDFs and downloads. See "Using this for another school" in `backend/README.md`.

## What's not implemented yet

This was scoped as a working core rather than a feature-complete system. Explicitly **not**
built: a payment gateway (fees are recorded manually by finance/admin, matching how the school
actually reconciles M-Pesa/bank payments today); designed report cards (results PDFs exist but
are plain tables — no crest, comments or signature blocks); file/photo uploads for learning
materials or the gallery; and email/SMS notifications (so new/reset parent passwords are handed
over in person).
See `backend/README.md` for the full list and for security notes before any real deployment.

## Deployment

A `render.yaml` Blueprint at the project root provisions a PostgreSQL database and the web
service together in one step — push to GitHub, connect the repo in Render as a Blueprint, and
it's wired up automatically, including the database schema (migrations run on boot, no manual
step). Full walkthrough in `backend/README.md` under "Deploying to Render".
