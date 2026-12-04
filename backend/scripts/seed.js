// Idempotent: safe to run more than once. Re-running resets demo passwords back to the
// documented defaults, which is useful during local development.
require('dotenv').config();
const { withTransaction, pool } = require('../src/config/db');
const { hashPassword } = require('../src/utils/password');
const { CBC_GRADING_SCALE, calcPercentage, calcGrade } = require('../src/utils/grading');

const DEMO_PASSWORD = 'Demo@2026';

async function main() {
  console.log('Seeding demo data...');
  const adminPasswordHash = await hashPassword(DEMO_PASSWORD);

  await withTransaction(async (c) => {
    const roleId = async (name) => (await c.query('SELECT id FROM roles WHERE name = $1', [name])).rows[0].id;

    // --- Academic year & term ------------------------------------------------
    const year = (await c.query(
      `INSERT INTO academic_years (name, start_date, end_date, is_current)
       VALUES ('2026','2026-01-05','2026-11-20', true)
       ON CONFLICT (name) DO UPDATE SET is_current = true RETURNING id`
    )).rows[0];

    const term = (await c.query(
      `INSERT INTO terms (academic_year_id, name, start_date, end_date, is_current)
       VALUES ($1,'Term 2','2026-05-04','2026-10-02', true)
       ON CONFLICT (academic_year_id, name) DO UPDATE SET is_current = true RETURNING id`,
      [year.id]
    )).rows[0];

    // --- Classes ---------------------------------------------------------------
    const upsertClass = async (name, gradeLevel) => (await c.query(
      `INSERT INTO classes (name, grade_level, academic_year_id) VALUES ($1,$2,$3)
       ON CONFLICT (name, academic_year_id) DO UPDATE SET grade_level = EXCLUDED.grade_level
       RETURNING id`,
      [name, gradeLevel, year.id]
    )).rows[0];

    const grade5Green = await upsertClass('Grade 5 Green', 'Grade 5');
    const grade6Blue = await upsertClass('Grade 6 Blue', 'Grade 6');
    const grade2Sun = await upsertClass('Grade 2 Sun', 'Grade 2');

    // --- Subjects ----------------------------------------------------------------
    const upsertSubject = async (name, code) => (await c.query(
      `INSERT INTO subjects (name, code) VALUES ($1,$2)
       ON CONFLICT (name) DO UPDATE SET code = EXCLUDED.code RETURNING id`,
      [name, code]
    )).rows[0];
    const math = await upsertSubject('Mathematics', 'MATH');
    const english = await upsertSubject('English', 'ENG');
    const science = await upsertSubject('Science', 'SCI');

    // --- Grading scale setting ---------------------------------------------------
    await c.query(
      `INSERT INTO school_settings (key, value) VALUES ('grading_scale', $1)
       ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify(CBC_GRADING_SCALE)]
    );

    // --- Users ---------------------------------------------------------------------
    const upsertUser = async (fullName, email, role) => (await c.query(
      `INSERT INTO users (role_id, full_name, email, password_hash, must_change_password)
       VALUES ($1,$2,$3,$4,true)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, full_name = EXCLUDED.full_name
       RETURNING id`,
      [await roleId(role), fullName, email, adminPasswordHash]
    )).rows[0];

    const headTeacher = await upsertUser('Grace Wanjiru', 'grace.wanjiru@githuraiprimary.ac.ke', 'head_teacher');
    const teacher = await upsertUser('Otieno Odhiambo', 'otieno.odhiambo@githuraiprimary.ac.ke', 'teacher');
    const seniorTeacher = await upsertUser('James Mwangi', 'james.mwangi@githuraiprimary.ac.ke', 'senior_teacher');
    const financeStaff = await upsertUser('Susan Kariuki', 'susan.kariuki@githuraiprimary.ac.ke', 'finance_office_staff');
    const parent = await upsertUser('Njeri Kamau', 'njeri.kamau@example.com', 'parent');

    // Grade 5 Green's class teacher is Otieno; Grade 2 Sun's is the senior teacher, James —
    // a senior teacher is a teacher first (own class, own timetable) and additionally owns
    // scheduling for the whole school.
    await c.query('UPDATE classes SET class_teacher_id = $1 WHERE id = $2', [teacher.id, grade5Green.id]);
    await c.query('UPDATE classes SET class_teacher_id = $1 WHERE id = $2', [seniorTeacher.id, grade2Sun.id]);

    // --- Teacher subject assignments -----------------------------------------------
    const assignTeacher = async (classId, subjectId) => c.query(
      `INSERT INTO teacher_subjects (teacher_id, class_id, subject_id) VALUES ($1,$2,$3)
       ON CONFLICT (teacher_id, class_id, subject_id) DO NOTHING`,
      [teacher.id, classId, subjectId]
    );
    await assignTeacher(grade5Green.id, math.id);
    await assignTeacher(grade5Green.id, science.id);
    await assignTeacher(grade6Blue.id, math.id);

    await c.query(
      `INSERT INTO teacher_subjects (teacher_id, class_id, subject_id) VALUES ($1,$2,$3)
       ON CONFLICT (teacher_id, class_id, subject_id) DO NOTHING`,
      [seniorTeacher.id, grade2Sun.id, english.id]
    );

    // --- Students --------------------------------------------------------------------
    const upsertStudent = async (admissionNumber, fullName, classId, birthCertificateNo) => (await c.query(
      `INSERT INTO students (admission_number, full_name, class_id, birth_certificate_no) VALUES ($1,$2,$3,$4)
       ON CONFLICT (admission_number) DO UPDATE SET class_id = EXCLUDED.class_id, birth_certificate_no = EXCLUDED.birth_certificate_no RETURNING id`,
      [admissionNumber, fullName, classId, birthCertificateNo]
    )).rows[0];

    const amani = await upsertStudent('GPS-2021-0342', 'Amani Kamau', grade5Green.id, 'BC-DEMO-0001');
    const faith = await upsertStudent('GPS-2023-0119', 'Faith Kamau', grade2Sun.id, 'BC-DEMO-0002');
    const brian = await upsertStudent('GPS-2021-0288', 'Brian Mutua', grade5Green.id, 'BC-DEMO-0003');
    const cynthia = await upsertStudent('GPS-2021-0301', 'Cynthia Wafula', grade5Green.id, 'BC-DEMO-0004');

    // --- Parent-child links -----------------------------------------------------------
    const link = async (studentId, relationship) => c.query(
      `INSERT INTO parent_student (parent_id, student_id, relationship) VALUES ($1,$2,$3)
       ON CONFLICT (parent_id, student_id) DO NOTHING`,
      [parent.id, studentId, relationship]
    );
    await link(amani.id, 'mother');
    await link(faith.id, 'mother');

    // --- Fee structure (Grade 5 Green, Term 2) + one partial payment for Amani -----------
    const setFee = async (classId, category, amount) => c.query(
      `INSERT INTO fee_structures (class_id, term_id, category, amount) VALUES ($1,$2,$3,$4)
       ON CONFLICT (class_id, term_id, category) DO UPDATE SET amount = EXCLUDED.amount`,
      [classId, term.id, category, amount]
    );
    await setFee(grade5Green.id, 'Lunch programme', 2500);
    await setFee(grade5Green.id, 'Activity & co-curricular fee', 900);
    await setFee(grade5Green.id, 'Learning materials levy', 1000);
    await setFee(grade2Sun.id, 'Lunch programme', 2500);
    await setFee(grade2Sun.id, 'Activity & co-curricular fee', 500);
    await setFee(grade2Sun.id, 'Learning materials levy', 600);

    const existingPayment = await c.query('SELECT 1 FROM fee_payments WHERE student_id = $1 AND term_id = $2', [amani.id, term.id]);
    if (existingPayment.rows.length === 0) {
      await c.query(
        `INSERT INTO fee_payments (student_id, term_id, amount, reference, recorded_by)
         VALUES ($1,$2,400,'MPESA-QK82H1',$3)`,
        [amani.id, term.id, financeStaff.id]
      );
    }
    const existingFaithPayment = await c.query('SELECT 1 FROM fee_payments WHERE student_id = $1 AND term_id = $2', [faith.id, term.id]);
    if (existingFaithPayment.rows.length === 0) {
      await c.query(
        `INSERT INTO fee_payments (student_id, term_id, amount, reference, recorded_by)
         VALUES ($1,$2,3600,'MPESA-QK91Z4',$3)`,
        [faith.id, term.id, financeStaff.id]
      );
    }

    // --- Assessments + marks: one approved (visible to parent), one submitted (pending) ---
    const upsertAssessment = async (classId, subjectId, name, maxMarks, status) => {
      const submittedAt = ['submitted', 'approved'].includes(status) ? new Date() : null;
      return (await c.query(
        `INSERT INTO assessments (class_id, subject_id, term_id, name, max_marks, created_by, status, submitted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (class_id, subject_id, term_id, name) DO UPDATE SET status = EXCLUDED.status
         RETURNING id, max_marks`,
        [classId, subjectId, term.id, name, maxMarks, teacher.id, status, submittedAt]
      )).rows[0];
    };

    const mathMidterm = await upsertAssessment(grade5Green.id, math.id, 'Mid-term, Term 2', 100, 'approved');
    await c.query(
      'UPDATE assessments SET reviewed_by = $1, reviewed_at = now() WHERE id = $2 AND reviewed_by IS NULL',
      [headTeacher.id, mathMidterm.id]
    );
    const scienceMidterm = await upsertAssessment(grade5Green.id, science.id, 'Mid-term, Term 2', 100, 'submitted');

    const upsertMark = async (assessmentId, studentId, marksObtained, maxMarks, comment) => {
      const percentage = calcPercentage(marksObtained, maxMarks);
      const grade = calcGrade(percentage, CBC_GRADING_SCALE);
      await c.query(
        `INSERT INTO marks (assessment_id, student_id, marks_obtained, percentage, grade, teacher_comment, entered_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (assessment_id, student_id) DO UPDATE SET
           marks_obtained = EXCLUDED.marks_obtained, percentage = EXCLUDED.percentage, grade = EXCLUDED.grade`,
        [assessmentId, studentId, marksObtained, percentage, grade, comment, teacher.id]
      );
    };
    await upsertMark(mathMidterm.id, amani.id, 78, mathMidterm.max_marks, 'Good grasp of fractions; keep practising word problems.');
    await upsertMark(mathMidterm.id, brian.id, 85, mathMidterm.max_marks, 'Consistently strong.');
    await upsertMark(mathMidterm.id, cynthia.id, 64, mathMidterm.max_marks, 'Improving steadily.');

    await upsertMark(scienceMidterm.id, amani.id, 71, scienceMidterm.max_marks, 'Needs more revision on the water cycle.');
    await upsertMark(scienceMidterm.id, brian.id, 85, scienceMidterm.max_marks, null);
    await upsertMark(scienceMidterm.id, cynthia.id, 58, scienceMidterm.max_marks, null);

    // --- Attendance: last ~20 school days for Amani and Faith, mostly present ------------
    const markDay = async (studentId, classId, date, status) => c.query(
      `INSERT INTO attendance (student_id, class_id, date, status, recorded_by)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (student_id, date) DO NOTHING`,
      [studentId, classId, date, status, teacher.id]
    );
    let d = new Date('2026-08-03');
    let schoolDay = 0;
    while (schoolDay < 20) {
      const day = d.getDay();
      if (day !== 0 && day !== 6) { // skip weekends
        const iso = d.toISOString().slice(0, 10);
        const amaniStatus = schoolDay === 4 || schoolDay === 11 || schoolDay === 15 ? 'absent' : (schoolDay === 7 ? 'late' : 'present');
        await markDay(amani.id, grade5Green.id, iso, amaniStatus);
        await markDay(faith.id, grade2Sun.id, iso, schoolDay === 9 ? 'absent' : 'present');
        schoolDay++;
      }
      d.setDate(d.getDate() + 1);
    }

    // --- Announcements (also serves public News & Events) ---------------------------------
    const upsertAnnouncement = async (type, title, body, classId, eventDate, venue, isPublic) => {
      const exists = await c.query('SELECT 1 FROM announcements WHERE title = $1', [title]);
      if (exists.rows.length) return;
      await c.query(
        `INSERT INTO announcements (type, title, body, class_id, event_date, venue, is_public, published_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [type, title, body, classId, eventDate, venue, isPublic, headTeacher.id]
      );
    };
    await upsertAnnouncement('event', 'Annual Sports Day', 'Parents and guardians are welcome from 8:00 AM at the school field.', null, '2026-09-19', 'School field', true);
    await upsertAnnouncement('event', 'PTA General Meeting', 'Agenda includes the Term 2 fee structure review and infrastructure updates.', null, '2026-09-12', 'School hall', true);
    await upsertAnnouncement('announcement', 'Mid-Term Exams — Term 2', 'Mid-term assessments for all classes run from 8-10 September.', null, '2026-09-08', null, true);
    await upsertAnnouncement('activity', 'Science field trip permission', 'Please confirm participation for your child by 5 Sept.', grade5Green.id, '2026-09-05', null, false);

    // --- Timetable (demo teacher's weekly schedule) -----------------------------------
    const upsertSlot = async (classId, subjectId, dayOfWeek, startTime, endTime) => {
      const exists = await c.query(
        `SELECT 1 FROM timetable_slots WHERE teacher_id=$1 AND class_id=$2 AND subject_id=$3 AND day_of_week=$4 AND start_time=$5`,
        [teacher.id, classId, subjectId, dayOfWeek, startTime]
      );
      if (exists.rows.length) return;
      await c.query(
        `INSERT INTO timetable_slots (teacher_id, class_id, subject_id, day_of_week, start_time, end_time)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [teacher.id, classId, subjectId, dayOfWeek, startTime, endTime]
      );
    };
    // 1=Monday .. 5=Friday
    await upsertSlot(grade5Green.id, math.id, 1, '08:00', '08:40');
    await upsertSlot(grade5Green.id, science.id, 1, '09:00', '09:40');
    await upsertSlot(grade6Blue.id, math.id, 1, '10:00', '10:40');
    await upsertSlot(grade5Green.id, math.id, 2, '08:00', '08:40');
    await upsertSlot(grade6Blue.id, math.id, 3, '09:00', '09:40');
    await upsertSlot(grade5Green.id, science.id, 3, '11:00', '11:40');
    await upsertSlot(grade5Green.id, math.id, 4, '08:00', '08:40');
    await upsertSlot(grade6Blue.id, math.id, 5, '08:40', '09:20');
    await upsertSlot(grade5Green.id, science.id, 5, '10:00', '10:40');

    console.log('Seed complete.');
    console.log('');
    console.log('Demo logins (all use the same password):');
    console.log(`  Password: ${DEMO_PASSWORD}`);
    console.log(`  Head Teacher / Admin : grace.wanjiru@githuraiprimary.ac.ke`);
    console.log(`  Teacher              : otieno.odhiambo@githuraiprimary.ac.ke`);
    console.log(`  Senior Teacher       : james.mwangi@githuraiprimary.ac.ke`);
    console.log(`  Finance/Office Staff : susan.kariuki@githuraiprimary.ac.ke`);
    console.log(`  Parent               : njeri.kamau@example.com`);
    console.log('These are demo accounts only — rotate or remove before any real deployment.');
  });

  await pool.end();
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
