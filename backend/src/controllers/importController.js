const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const { logAction } = require('../middleware/audit');
const db = require('../config/db');
const { planImport, commitImport, templateCsv, planForClient } = require('../services/studentImport');
const { planMarksImport, commitMarksImport, marksTemplateCsv, marksPlanForClient } = require('../services/marksImport');
const { isSchoolWide, assertTeacherAssignedToClass } = require('../middleware/scope');

function textFrom(req) {
  const text = req.body && req.body.text;
  if (typeof text !== 'string' || !text.trim()) throw new AppError('Choose a file or paste the learner rows first.', 422, 'NO_DATA');
  return text;
}

// A sample file with the headings the importer expects and one example row.
const studentTemplate = (req, res) => {
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="learner-import-template.csv"' });
  res.send('﻿' + templateCsv());
};

// POST /api/import/students/preview  { text, createMissingClasses }
// Reads and checks everything and reports what WOULD happen. Changes nothing.
const previewStudents = asyncHandler(async (req, res) => {
  const plan = await planImport(db, textFrom(req), { createMissingClasses: !!req.body.createMissingClasses });
  if (plan.fatal) throw new AppError(plan.fatal, 422, 'IMPORT_UNREADABLE');
  res.json(planForClient(plan));
});

// POST /api/import/students  { text, createMissingClasses }
// Saves every valid row in one transaction; rows with problems are skipped and listed.
// The response carries the one-time login sheet for the NEW parent accounts — it is not stored.
const importStudents = asyncHandler(async (req, res) => {
  const plan = await planImport(db, textFrom(req), { createMissingClasses: !!req.body.createMissingClasses });
  if (plan.fatal) throw new AppError(plan.fatal, 422, 'IMPORT_UNREADABLE');
  if (!plan.summary.newLearners) {
    throw new AppError(plan.summary.alreadyRegistered && !plan.summary.needFixing
      ? 'Every learner in this file is already registered — nothing to import.'
      : 'None of the rows could be imported. Check the problems listed and try again.', 422, 'NOTHING_TO_IMPORT');
  }
  const result = await commitImport(plan);
  await logAction(req, { action: 'student.bulk_import', entityType: 'student', entityId: 'bulk',
    details: { learners: result.saved, newParents: result.newParents, linkedExistingParents: result.linkedExistingParents,
      createdClasses: result.createdClasses, skipped: plan.summary.needFixing, alreadyRegistered: plan.summary.alreadyRegistered } });
  res.status(201).json({
    saved: result.saved, newParents: result.newParents, linkedExistingParents: result.linkedExistingParents,
    createdClasses: result.createdClasses, alreadyRegistered: plan.summary.alreadyRegistered,
    skipped: plan.problems, warnings: plan.warnings, perClass: plan.summary.perClass,
    credentials: result.credentials,
  });
});

// ------------------------------------------------------------------ marks ----------------------

// The settings that come with a marks sheet. (Validated properly inside the service.)
const marksOptions = (req) => ({
  termId: req.body.termId, assessmentName: req.body.assessmentName, maxMarks: req.body.maxMarks,
  saveAs: req.body.saveAs, createMissingSubjects: !!req.body.createMissingSubjects,
});

// GET /api/import/marks/template[?classId=]  a sheet to fill in; with a class, its learners are pre-filled
const marksTemplate = asyncHandler(async (req, res) => {
  let classId = null;
  if (req.query.classId !== undefined && req.query.classId !== '') {
    classId = Number(req.query.classId);
    if (!Number.isInteger(classId) || classId <= 0) throw new AppError('Choose a class.', 422, 'BAD_CLASS');
    const cls = await db.query('SELECT name FROM classes WHERE id = $1', [classId]);
    if (!cls.rows[0]) throw new AppError('Class not found.', 404, 'NOT_FOUND');
    if (!isSchoolWide(req.user.role)) await assertTeacherAssignedToClass(req.user.id, classId);
    res.set('Content-Disposition', `attachment; filename="marks-sheet-${cls.rows[0].name.replace(/[^A-Za-z0-9]+/g, '-')}.csv"`);
  } else {
    res.set('Content-Disposition', 'attachment; filename="marks-import-template.csv"');
  }
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.send('﻿' + await marksTemplateCsv(db, classId));
});

// POST /api/import/marks/preview  { text, termId, assessmentName, maxMarks, saveAs, createMissingSubjects }
// Reads and checks everything and reports what WOULD happen. Changes nothing.
const previewMarks = asyncHandler(async (req, res) => {
  const plan = await planMarksImport(db, req.user, textFrom(req), marksOptions(req));
  if (plan.fatal) throw new AppError(plan.fatal, 422, 'IMPORT_UNREADABLE');
  res.json(marksPlanForClient(plan));
});

// POST /api/import/marks  { ...same, skipProblems }
// Saves the checked marks in one transaction. If the sheet had problems it only goes ahead when the
// person ticked "skip the problem rows", and then everything is kept as a DRAFT so the skipped rows
// can still be added later (submitted / approved exams are locked).
const importMarks = asyncHandler(async (req, res) => {
  const opts = marksOptions(req);
  if (opts.saveAs === 'approve' && !isSchoolWide(req.user.role)) {
    throw new AppError('Only the head teacher, deputy or an admin can approve results.', 403, 'FORBIDDEN');
  }
  const plan = await planMarksImport(db, req.user, textFrom(req), opts);
  if (plan.fatal) throw new AppError(plan.fatal, 422, 'IMPORT_UNREADABLE');
  if (plan.blocking && !req.body.skipProblems) {
    throw new AppError('The sheet has problems. Fix them and check again — or tick "skip the problem rows" to save the rest as a draft.', 422, 'PROBLEMS_FOUND');
  }
  if (!plan.entries.length) throw new AppError('There are no marks to save in this sheet.', 422, 'NOTHING_TO_IMPORT');

  const saveAs = plan.blocking ? 'draft' : plan.settings.saveAs;
  const result = await commitMarksImport(plan, req.user, saveAs);
  await logAction(req, { action: 'marks.bulk_import', entityType: 'assessment', entityId: 'bulk',
    details: { term: plan.term.name, exam: plan.settings.assessmentName, outOf: plan.settings.maxMarks, marks: result.saved,
      assessments: result.assessments, createdAssessments: result.assessmentsCreated, newSubjects: result.createdSubjects,
      status: result.status, skippedProblems: plan.blocking ? plan.summary.problemCount : 0 } });
  res.status(201).json({
    saved: result.saved, assessments: result.assessments, assessmentsCreated: result.assessmentsCreated,
    createdSubjects: result.createdSubjects, status: result.status, keptAsDraftBecauseOfProblems: plan.blocking && plan.settings.saveAs !== 'draft',
    replaced: plan.summary.marksReplacing, notTakenCells: plan.summary.notTakenCells,
    subjects: plan.summary.subjects, classes: plan.summary.classes, grades: plan.summary.grades,
    skipped: plan.problems, groupIssues: plan.groupIssues, term: plan.term.name, exam: plan.settings.assessmentName,
  });
});

module.exports = { studentTemplate, previewStudents, importStudents, marksTemplate, previewMarks, importMarks };
