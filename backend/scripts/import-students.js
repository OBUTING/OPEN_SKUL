// Load learners and their parents from a spreadsheet straight into the database — the same
// importer the admin "Import Learners" screen uses. Handy for a first big load (e.g. a whole
// school's class lists) or when you would rather not do it through the browser.
//
//   npm run import:students -- <file.csv>                 check only (nothing is saved)
//   npm run import:students -- <file.csv> --commit        check, then save
//   npm run import:students -- <file.csv> --commit --no-create-classes
//
// It uses DATABASE_URL from backend/.env, so it works against Neon / Render Postgres too.
// With --commit it also writes two files next to the CSV:
//   <name>-parent-logins.csv   one-time temporary passwords for NEW parents — hand them out, then DELETE it
//   <name>-skipped-rows.csv    rows that could not be imported and why (only if there were any)
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../src/config/db');
const { planImport, commitImport, toCsv } = require('../src/services/studentImport');

async function main() {
  const args = process.argv.slice(2);
  const file = args.find(a => !a.startsWith('--'));
  const commit = args.includes('--commit');
  const createClasses = !args.includes('--no-create-classes');
  if (!file) { console.error('Usage: npm run import:students -- <file.csv> [--commit] [--no-create-classes]'); process.exit(2); }
  if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set — check backend/.env'); process.exit(2); }

  // npm runs scripts from the package folder; INIT_CWD is where the person actually typed the command,
  // so a relative path like backend/data/learners.csv works from the project root too.
  const filePath = path.resolve(process.env.INIT_CWD || process.cwd(), file);
  if (!fs.existsSync(filePath)) { console.error(`File not found: ${filePath}`); process.exit(2); }
  const text = fs.readFileSync(filePath, 'utf8');
  const plan = await planImport(db, text, { createMissingClasses: createClasses });
  if (plan.fatal) { console.error('\n' + plan.fatal); process.exit(1); }

  const s = plan.summary;
  console.log(`\nRead ${s.rows} rows (academic year ${s.academicYear || 'none'}).`);
  console.log(`  New learners ........... ${s.newLearners}`);
  console.log(`  Already registered ..... ${s.alreadyRegistered}`);
  console.log(`  Need fixing (skipped) .. ${s.needFixing}`);
  console.log(`  New parent accounts .... ${s.newParents}   (existing parents linked: ${s.existingParentsLinked})`);
  if (s.classesToCreate.length) console.log(`  Classes to create ...... ${s.classesToCreate.join(', ')}`);
  if (s.classesMissing.length) console.log(`  Classes missing ........ ${s.classesMissing.join(', ')} (drop --no-create-classes to create them)`);
  console.log('\n  Learners per class:');
  for (const c of s.perClass) console.log(`    ${c.name.padEnd(16)} ${String(c.count).padStart(3)}${c.isNew ? '   (new class)' : ''}`);
  if (plan.problems.length) {
    console.log(`\n  Problems (${plan.problems.length}):`);
    for (const p of plan.problems.slice(0, 30)) console.log(`    row ${p.row} ${p.learner} [${p.admissionNumber}]: ${p.problems.join('; ')}`);
    if (plan.problems.length > 30) console.log(`    …and ${plan.problems.length - 30} more (see the skipped-rows file after --commit)`);
  }
  for (const w of plan.warnings.slice(0, 10)) console.log(`  note row ${w.row} ${w.learner}: ${w.warnings.join('; ')}`);

  if (!commit) { console.log('\nNothing was saved. Run again with --commit to save.'); return; }
  if (!s.newLearners) { console.log('\nNothing to save.'); return; }

  const result = await commitImport(plan);
  await db.query(
    `INSERT INTO audit_logs (actor_id, actor_role, action, entity_type, entity_id, details) VALUES (NULL, 'cli', 'student.bulk_import', 'student', 'bulk', $1)`,
    [JSON.stringify({ source: 'import:students', learners: result.saved, newParents: result.newParents, createdClasses: result.createdClasses, skipped: s.needFixing })]);
  console.log(`\nSaved ${result.saved} learners, ${result.newParents} new parent accounts, ${result.links} parent links.` +
    (result.createdClasses.length ? ` Created classes: ${result.createdClasses.join(', ')}.` : ''));

  const base = filePath.replace(/\.[^.]+$/, '');
  if (result.credentials.length) {
    const out = `${base}-parent-logins.csv`;
    fs.writeFileSync(out, '﻿' + toCsv(['Parent', 'Login email', 'Phone', 'Temporary password', 'Children'],
      result.credentials.map(c => [c.parentName, c.email, c.phone, c.temporaryPassword, c.children])));
    console.log(`\nParent logins written to: ${out}\n  Each parent must change their password at first sign-in. Hand these out, then DELETE the file.`);
  }
  if (plan.problems.length) {
    const out = `${base}-skipped-rows.csv`;
    fs.writeFileSync(out, '﻿' + toCsv(['Row', 'Learner', 'Admission number', 'Problem'], plan.problems.map(p => [p.row, p.learner, p.admissionNumber, p.problems.join('; ')])));
    console.log(`Skipped rows written to: ${out}`);
  }
}

main().then(() => db.pool.end()).catch(async (err) => { console.error('\nImport failed — nothing was saved.\n', err.message); await db.pool.end(); process.exit(1); });
