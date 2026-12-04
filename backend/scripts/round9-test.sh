#!/bin/bash
# Round 9: bulk import of subject marks — blank/"-"/"ABS" = subject not done (skipped, not graded),
# CBC grading of what was done, locking, access rules, and a whole-school-sized sheet.
set -uo pipefail
export PYTHONWARNINGS=ignore
BASE="http://localhost:3000/api"
PASS=0; FAIL=0
curl() { command curl --connect-timeout 3 --max-time 60 "$@"; }
check() { [ "$2" = "$3" ] && { PASS=$((PASS+1)); echo "  OK   $1 (got $3)"; } || { FAIL=$((FAIL+1)); echo "  FAIL $1 (expected $2, got $3)"; }; }
login() { curl -s -c "$1" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$2\",\"password\":\"${3:-Demo@2026}\"}" > /dev/null; }
J='-H Content-Type:application/json'
T=$(mktemp -d)

ADMIN=$(mktemp); TEACHER=$(mktemp); SENIOR=$(mktemp); FIN=$(mktemp); PARENT=$(mktemp)
login $ADMIN grace.wanjiru@githuraiprimary.ac.ke; login $TEACHER otieno.odhiambo@githuraiprimary.ac.ke
login $SENIOR james.mwangi@githuraiprimary.ac.ke; login $FIN susan.kariuki@githuraiprimary.ac.ke; login $PARENT njeri.kamau@example.com

TERM=$(curl -s -b $ADMIN "$BASE/academic/terms" | jq '[.terms[] | select(.is_current)][0].id')
AMANI=$(curl -s -b $ADMIN "$BASE/students" | jq -r '.students[] | select(.admission_number=="GPS-2021-0342") | .id')

# x <exam name> [outOf] [saveAs] [createSubjects] [skipProblems]  -> the settings that travel with a sheet
x() { jq -nc --argjson t "$TERM" --arg n "$1" --argjson m "${2:-100}" --arg s "${3:-draft}" --argjson c "${4:-false}" --argjson k "${5:-false}" \
        '{termId:$t,assessmentName:$n,maxMarks:$m,saveAs:$s,createMissingSubjects:$c,skipProblems:$k}'; }
# mimp <cookie> <preview|""> <sheet file> <settings json> <out file>  -> http code
mimp() { jq -Rs --argjson x "$4" '{text:.} + $x' "$3" | curl -s -o "$5" -w "%{http_code}" -b "$1" -X POST "$BASE/import/marks${2:+/$2}" $J --data-binary @-; }
# assessments of a class for an exam name: id|subject|status
aof() { curl -s -b $ADMIN "$BASE/assessments?classId=$1" | jq -r --arg n "$2" '.assessments[] | select(.name==$n) | "\(.id)|\(.subject_name)|\(.status)"'; }
aid() { aof "$1" "$2" | grep "|$3|" | cut -d'|' -f1; }

echo "== Who may import marks =="
check "admin downloads the sample sheet" 200 "$(curl -s -o $T/t0.csv -w '%{http_code}' -b $ADMIN $BASE/import/marks/template)"
check "...it has an Admission Number column and subject columns" true "$(grep -q 'Admission Number' $T/t0.csv && grep -q 'Mathematics' $T/t0.csv && echo true || echo false)"
check "a class teacher downloads a sheet pre-filled with their own class" 200 "$(curl -s -o $T/t1.csv -w '%{http_code}' -b $TEACHER "$BASE/import/marks/template?classId=1")"
check "...it lists the class's learners" true "$(grep -q 'Amani Kamau' $T/t1.csv && grep -q 'Brian Mutua' $T/t1.csv && grep -q 'GPS-2021-0301' $T/t1.csv && echo true || echo false)"
check "...and has a column for every subject, all blank" true "$(sed -n 2p $T/t1.csv | tr -d '\r' | awk -F, '{print $3=="" && $4==""}' | grep -q 1 && echo true || echo false)"
check "a teacher cannot download another class's sheet" 403 "$(curl -s -o /dev/null -w '%{http_code}' -b $TEACHER "$BASE/import/marks/template?classId=3")"
check "an admin can download any class's sheet" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $ADMIN "$BASE/import/marks/template?classId=3")"
check "finance cannot use the marks import" 403 "$(curl -s -o /dev/null -w '%{http_code}' -b $FIN -X POST $BASE/import/marks/preview $J -d '{"text":"x"}')"
check "a parent cannot use the marks import" 403 "$(curl -s -o /dev/null -w '%{http_code}' -b $PARENT -X POST $BASE/import/marks $J -d '{"text":"x"}')"
check "a signed-out visitor cannot" 401 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/import/marks/preview $J -d '{"text":"x"}')"
check "the learner import is still admin-only (teacher refused)" 403 "$(curl -s -o /dev/null -w '%{http_code}' -b $TEACHER $BASE/import/students/template)"

echo "== Settings are checked first =="
printf 'Admission Number,Mathematics\nGPS-2021-0342,50\n' > $T/s0.csv
check "no exam name is refused" 422 "$(mimp $ADMIN preview $T/s0.csv "$(x '')" $T/o.json)"
check "...with a plain message" true "$(jq -r '.error.message' $T/o.json | grep -q 'name for this exam' && echo true || echo false)"
check "a made-up term is refused" 422 "$(mimp $ADMIN preview $T/s0.csv '{"termId":999999,"assessmentName":"X"}' $T/o.json)"
check "'out of' must be a positive number" 422 "$(mimp $ADMIN preview $T/s0.csv "$(x 'X' 0)" $T/o.json)"
printf 'Name,Mathematics\nA,50\n' > $T/s1.csv
check "a sheet with no Admission Number column is refused, naming what it found" true "$(mimp $ADMIN preview $T/s1.csv "$(x 'X')" $T/o.json >/dev/null; jq -r '.error.message' $T/o.json | grep -q 'Admission Number' && echo true || echo false)"
printf 'Admission Number,Name\nGPS-2021-0342,A\n' > $T/s2.csv
check "a sheet with no subject column is refused" 422 "$(mimp $ADMIN preview $T/s2.csv "$(x 'X')" $T/o.json)"

echo "== A subject the learner did not do is skipped; only the ones done are graded =="
cat > $T/a.csv <<'CSV'
Admission Number,Pupil Full Name,Mathematics,English,Science,Kiswahili,Total
GPS-2021-0342,Amani Kamau,92,78,,55,225
GPS-2021-0288,Brian Mutua,45,-,60,,105
GPS-2021-0301,Cynthia Wafula,0,N/A,ABS,80,80
CSV
BEFORE=$(curl -s -b $ADMIN "$BASE/assessments" | jq '.assessments | length')
check "check works" 200 "$(mimp $ADMIN preview $T/a.csv "$(x 'R9 Exam')" $T/pa.json)"
check "5 marks would be saved" 5 "$(jq .summary.marksToSave $T/pa.json)"
check "4 subject cells were blank / '-' / N/A / ABS = not taken" 4 "$(jq .summary.notTakenCells $T/pa.json)"
check "no problems, nothing blocks the import" "0|false" "$(jq -r '"\(.problems | length)|\(.blocking)"' $T/pa.json)"
check "3 exams (class + subject) would be created" 3 "$(jq .summary.assessmentsToCreate $T/pa.json)"
check "each mark is graded on the CBC scale: EE1,EE2,ME1,ME2,BE2 once each" "EE1:1,EE2:1,ME1:1,ME2:1,BE2:1" "$(jq -r '[.summary.grades[] | "\(.grade):\(.count)"] | join(",")' $T/pa.json)"
check "'Total' is quietly left out" true "$(jq '.summary.ignoredColumns | index("Total") != null' $T/pa.json)"
check "'Kiswahili' is not a subject yet, so it is flagged (not silently lost)" '["Kiswahili"]' "$(jq -c .summary.unknownColumns $T/pa.json)"
check "the check saved nothing" "$BEFORE" "$(curl -s -b $ADMIN "$BASE/assessments" | jq '.assessments | length')"

check "import (as draft) succeeds" 201 "$(mimp $ADMIN '' $T/a.csv "$(x 'R9 Exam')" $T/ia.json)"
check "5 marks saved across 3 new exams, left as draft" "5|3|draft" "$(jq -r '"\(.saved)|\(.assessmentsCreated)|\(.status)"' $T/ia.json)"
MATH=$(aid 1 'R9 Exam' Mathematics); ENG=$(aid 1 'R9 Exam' English); SCI=$(aid 1 'R9 Exam' Science)
check "Mathematics has 3 marks (all three did it)" 3 "$(curl -s -b $ADMIN "$BASE/assessments/$MATH/marks" | jq '.marks | length')"
check "English has only Amani's mark (the other two did not do it)" "1|Amani Kamau" "$(curl -s -b $ADMIN "$BASE/assessments/$ENG/marks" | jq -r '"\(.marks | length)|\(.marks[0].student_name)"')"
check "Science has only Brian's mark" "1|Brian Mutua" "$(curl -s -b $ADMIN "$BASE/assessments/$SCI/marks" | jq -r '"\(.marks | length)|\(.marks[0].student_name)"')"
curl -s -b $ADMIN "$BASE/assessments/$MATH/marks" > $T/m.json
check "92 -> EE1, 45 -> ME2" "EE1,ME2" "$(jq -r '[(.marks[] | select(.admission_number=="GPS-2021-0342") | .grade), (.marks[] | select(.admission_number=="GPS-2021-0288") | .grade)] | join(",")' $T/m.json)"
check "a real 0 IS graded (BE2, 0%) — only blanks are skipped" "BE2,0.00" "$(jq -r '.marks[] | select(.admission_number=="GPS-2021-0301") | "\(.grade),\(.percentage)"' $T/m.json)"

echo "== Re-importing corrects a draft; approving at import makes results count =="
check "check again: all 5 marks replace marks already saved" 5 "$(mimp $ADMIN preview $T/a.csv "$(x 'R9 Exam')" $T/pa2.json >/dev/null; jq .summary.marksReplacing $T/pa2.json)"
check "...and no new exams would be created" 0 "$(jq .summary.assessmentsToCreate $T/pa2.json)"
check "import again, this time approving (admin)" 201 "$(mimp $ADMIN '' $T/a.csv "$(x 'R9 Exam' 100 approve)" $T/ib.json)"
check "...saved as approved, 0 new exams" "approved|0|5" "$(jq -r '"\(.status)|\(.assessmentsCreated)|\(.replaced)"' $T/ib.json)"
check "no duplicate marks were created (still 3 in Mathematics)" 3 "$(curl -s -b $ADMIN "$BASE/assessments/$MATH/marks" | jq '.marks | length')"
curl -s -b $TEACHER "$BASE/reports/classes/1/results?termId=$TERM" > $T/res.json
ENGID=$(jq -r '.subjects[] | select(.name=="English") | .id' $T/res.json); SCIID=$(jq -r '.subjects[] | select(.name=="Science") | .id' $T/res.json)
check "English is now a column on the class results sheet" true "$(jq --arg e "$ENGID" '[.subjects[].id | tostring] | index($e) != null' $T/res.json)"
check "Amani: English 78 -> EE2; no Science score (not done, not graded)" "78,EE2,null" "$(jq -r --arg a "$AMANI" --arg e "$ENGID" --arg s "$SCIID" '.learners[] | select(.id==$a) | "\(.scores[$e].pct),\(.scores[$e].grade),\(.scores[$s])"' $T/res.json)"
check "Brian: Science 60 -> ME1; no English score" "60,ME1,null" "$(jq -r --arg b "$(curl -s -b $ADMIN "$BASE/students" | jq -r '.students[] | select(.admission_number=="GPS-2021-0288") | .id')" --arg e "$ENGID" --arg s "$SCIID" '.learners[] | select(.id==$b) | "\(.scores[$s].pct),\(.scores[$s].grade),\(.scores[$e])"' $T/res.json)"
check "Cynthia has just one scored subject — her average is over what she did" 1 "$(jq -r '.learners[] | select(.admission_number=="GPS-2021-0301") | .subjectsScored' $T/res.json)"
check "the parent sees Amani's approved results for this exam: English + Mathematics only" "English,Mathematics" "$(curl -s -b $PARENT "$BASE/students/$AMANI/marks" | jq -r '[.marks[] | select(.assessment_name=="R9 Exam") | .subject_name] | sort | join(",")')"

echo "== Approved exams are locked =="
check "the same sheet again: all 3 exams are flagged locked" 3 "$(mimp $ADMIN preview $T/a.csv "$(x 'R9 Exam')" $T/pl.json >/dev/null; jq '[.groupIssues[] | select(.reason | test("locked"))] | length' $T/pl.json)"
check "...and the import is blocked" 422 "$(mimp $ADMIN '' $T/a.csv "$(x 'R9 Exam')" $T/il.json)"
check "...with the right reason code" PROBLEMS_FOUND "$(jq -r .error.code $T/il.json)"
check "even when skipping problems there is nothing left to save" NOTHING_TO_IMPORT "$(mimp $ADMIN '' $T/a.csv "$(x 'R9 Exam' 100 draft false true)" $T/il2.json >/dev/null; jq -r .error.code $T/il2.json)"
check "approved marks were not touched" 3 "$(curl -s -b $ADMIN "$BASE/assessments/$MATH/marks" | jq '.marks | length')"

echo "== Problem rows are reported with their row numbers =="
cat > $T/b.csv <<'CSV'
Admission Number,Pupil Full Name,Mathematics,English
GPS-2021-0342,Amani Kamau,105,80
GPS-NOPE,Someone Else,50,50
GPS-2021-0288,Brian Mutua,abc,70
GPS-2021-0301,Wrong Name Entirely,40,41
GPS-2021-0342,Amani Kamau,10,10
GPS-2023-0119,Faith Kamau,30,31
CSV
check "check works" 200 "$(mimp $ADMIN preview $T/b.csv "$(x 'R9 Problems')" $T/pb.json)"
check "5 rows have problems: 2,3,4,5,6" "2,3,4,5,6" "$(jq -r '[.problems[].row] | join(",")' $T/pb.json)"
check "a mark above the maximum is named (105 > 100)" true "$(jq '[.problems[] | select(.row==2) | .problems[]] | any(test("105 is more than the maximum"))' $T/pb.json)"
check "an unknown admission number is named" true "$(jq '[.problems[] | select(.row==3) | .problems[]] | any(test("no learner has admission number GPS-NOPE"))' $T/pb.json)"
check "text in a mark cell is named, with the 'leave blank' hint" true "$(jq '[.problems[] | select(.row==4) | .problems[]] | any(test("not a number.*blank"))' $T/pb.json)"
check "a name that does not match the admission number is caught (marks would go to the wrong child)" true "$(jq '[.problems[] | select(.row==5) | .problems[]] | any(test("does not match"))' $T/pb.json)"
check "an admission number repeated in the sheet is caught" true "$(jq '[.problems[] | select(.row==6) | .problems[]] | any(test("already used on row 2"))' $T/pb.json)"
check "the good cells are still counted: 4 marks" 4 "$(jq .summary.marksToSave $T/pb.json)"
check "import is blocked while there are problems" 422 "$(mimp $ADMIN '' $T/b.csv "$(x 'R9 Problems')" $T/ib2.json)"
check "...and says why" PROBLEMS_FOUND "$(jq -r .error.code $T/ib2.json)"
check "'skip the problem rows' saves the good 4 — and keeps them as DRAFT even though 'submit' was chosen" "4|draft|true" "$(mimp $ADMIN '' $T/b.csv "$(x 'R9 Problems' 100 submit false true)" $T/ib3.json >/dev/null; jq -r '"\(.saved)|\(.status)|\(.keptAsDraftBecauseOfProblems)"' $T/ib3.json)"
check "...so the corrected rows can still be added later (Faith's exam is a draft)" true "$(aof 3 'R9 Problems' | grep -q '|draft' && echo true || echo false)"

echo "== Other checks: 'out of', class column, layouts =="
printf 'Admission Number,English\nGPS-2021-0288,40\n' > $T/c.csv
check "a different 'out of' than the exam already has is caught" true "$(mimp $ADMIN preview $T/c.csv "$(x 'R9 Problems' 50)" $T/pc.json >/dev/null; jq '[.groupIssues[] | select(.reason | test("already exists out of 100"))] | length == 1' $T/pc.json)"
printf 'Admission Number,Grade,Mathematics\nGPS-2021-0288,Grade 6 Blue,50\n' > $T/d.csv
check "a Grade column that disagrees with where the learner really is is caught" true "$(mimp $ADMIN preview $T/d.csv "$(x 'R9 Class')" $T/pd.json >/dev/null; jq '[.problems[].problems[]] | any(test("Grade 6 Blue.*Grade 5 Green"))' $T/pd.json)"
printf 'Adm No\tMaths\tEnglish\nGPS-2021-0342\t85%%\t45,5\nGPS-2021-0288\t 70 \t-\n' > $T/e.csv
check "tab-separated paste, 'Adm No' / 'Maths' headings, '85%' and '45,5' are understood" "3|0" "$(mimp $ADMIN preview $T/e.csv "$(x 'R9 Format')" $T/pe.json >/dev/null; jq -r '"\(.summary.marksToSave)|\(.problems | length)"' $T/pe.json)"
check "...and '85%' is refused when the exam is not out of 100" true "$(mimp $ADMIN preview $T/e.csv "$(x 'R9 Format' 50)" $T/pe2.json >/dev/null; jq '[.problems[].problems[]] | any(test("% sign"))' $T/pe2.json)"
printf 'Admission Number;Mathematics\nGPS-2021-0342;77\n' > $T/f.csv
check "semicolon-separated sheet is understood" 1 "$(mimp $ADMIN preview $T/f.csv "$(x 'R9 Format')" $T/pf.json >/dev/null; jq .summary.marksToSave $T/pf.json)"
printf 'Admission Number,Mathematics,English\nGPS-2021-0342,,\n' > $T/g.csv
check "a learner with every subject blank is noted, not an error" "0|1" "$(mimp $ADMIN preview $T/g.csv "$(x 'R9 Blank')" $T/pg.json >/dev/null; jq -r '"\(.problems | length)|\(.summary.rowsWithNoMarks)"' $T/pg.json)"

echo "== A subject marked out of something different says so in its heading =="
printf 'Admission Number,Mathematics (50),English\nGPS-2021-0342,45,80\nGPS-2021-0288,50,60\n' > $T/o.csv
check "preview: Mathematics is read as out of 50, English keeps the exam's 100" "50|100|4" "$(mimp $ADMIN preview $T/o.csv "$(x 'R9 OutOf')" $T/po.json >/dev/null; jq -r '"\(.summary.subjects[] | select(.name=="Mathematics") | .outOf)|\(.summary.subjects[] | select(.name=="English") | .outOf)|\(.summary.marksToSave)"' $T/po.json)"
check "...so 45/50 and 50/50 are both EE1, 80 is EE2, 60 is ME1" "EE1:2,EE2:1,ME1:1" "$(jq -r '[.summary.grades[] | "\(.grade):\(.count)"] | join(",")' $T/po.json)"
for h in 'Mathematics /50' 'Mathematics/50' 'Mathematics [50]' 'Mathematics out of 50' 'Mathematics (out of 50)'; do
  printf 'Admission Number,%s\nGPS-2021-0342,45\n' "$h" > $T/o2.csv
  check "heading \"$h\" is read as out of 50" "Mathematics|50" "$(mimp $ADMIN preview $T/o2.csv "$(x 'R9 OutOf')" $T/po2.json >/dev/null; jq -r '"\(.summary.subjects[0].name)|\(.summary.subjects[0].outOf)"' $T/po2.json)"
done
printf 'Admission Number,Mathematics (50)\nGPS-2021-0342,51\n' > $T/o3.csv
check "51 in a column that is out of 50 is refused, naming the maximum" true "$(mimp $ADMIN preview $T/o3.csv "$(x 'R9 OutOf')" $T/po3.json >/dev/null; jq '[.problems[].problems[]] | any(test("more than the maximum mark \\(50\\)"))' $T/po3.json)"
check "the import saves the sheet" "4" "$(mimp $ADMIN '' $T/o.csv "$(x 'R9 OutOf')" $T/io.json >/dev/null; jq -r .saved $T/io.json)"
check "the Mathematics exam was created out of 50 and English out of 100" "50.00|100.00" "$(curl -s -b $ADMIN "$BASE/assessments?classId=1" | jq -r '[.assessments[] | select(.name=="R9 OutOf")] | "\(map(select(.subject_name=="Mathematics"))[0].max_marks)|\(map(select(.subject_name=="English"))[0].max_marks)"')"
MA=$(aid 1 'R9 OutOf' Mathematics)
check "Amani's 45 out of 50 was stored as 90% and graded EE1" "90.00|EE1" "$(curl -s -b $ADMIN "$BASE/assessments/$MA/marks" | jq -r '.marks[] | select(.admission_number=="GPS-2021-0342") | "\(.percentage)|\(.grade)"')"
printf 'Admission Number,Mathematics (40)\nGPS-2021-0342,30\n' > $T/o4.csv
check "re-importing the same exam with a different 'out of' for that subject is caught" true "$(mimp $ADMIN preview $T/o4.csv "$(x 'R9 OutOf')" $T/po4.json >/dev/null; jq '[.groupIssues[] | select(.reason | test("already exists out of 50, but this import says out of 40"))] | length == 1' $T/po4.json)"
printf 'Admission Number,Art & Craft (20)\nGPS-2021-0342,18\n' > $T/o5.csv
check "a NEW subject keeps a clean name (no '(20)') and is out of 20" "Art & Craft|20" "$(mimp $ADMIN preview $T/o5.csv "$(x 'R9 OutOf2' 100 draft true)" $T/po5.json >/dev/null; jq -r '"\(.summary.newSubjects[0])|\(.summary.subjects[0].outOf)"' $T/po5.json)"

echo "== New subjects: admins may create them, with a tick-box =="
cat > $T/h.csv <<'CSV'
Admission Number,Pupil Full Name,Kiswahili,Social Studies,Remarks
GPS-2021-0342,Amani Kamau,66,71,good
GPS-2021-0288,Brian Mutua,,58,
CSV
check "without the tick, a sheet of unknown subjects is refused and the headings are named" true "$(mimp $ADMIN preview $T/h.csv "$(x 'R9 Subjects')" $T/ph0.json >/dev/null; jq -r '.error.message' $T/ph0.json | grep -q 'Kiswahili' && echo true || echo false)"
check "a teacher cannot create subjects even by ticking" 422 "$(mimp $TEACHER preview $T/h.csv "$(x 'R9 Subjects' 100 draft true)" $T/ph1.json)"
check "with the tick (admin), the two new subjects are listed" '["Kiswahili","Social Studies"]' "$(mimp $ADMIN preview $T/h.csv "$(x 'R9 Subjects' 100 draft true)" $T/ph2.json >/dev/null; jq -c '.summary.newSubjects' $T/ph2.json)"
check "3 marks (Kiswahili is blank for Brian = not done)" 3 "$(jq .summary.marksToSave $T/ph2.json)"
check "import creates them" "3|Kiswahili,Social Studies" "$(mimp $ADMIN '' $T/h.csv "$(x 'R9 Subjects' 100 draft true)" $T/ih.json >/dev/null; jq -r '"\(.saved)|\(.createdSubjects | join(","))"' $T/ih.json)"
check "they now exist as subjects" true "$(curl -s -b $ADMIN "$BASE/classes/subjects" | jq '[.subjects[].name] | (index("Kiswahili") != null) and (index("Social Studies") != null)')"
check "and 'Remarks' was just ignored" true "$(jq '.summary.ignoredColumns | index("Remarks") != null' $T/ph2.json)"

echo "== Teachers: only the class + subject pairs they are assigned to teach =="
check "a teacher previews a sheet for Grade 5 Green (Maths, English, Science)" 200 "$(printf 'Admission Number,Mathematics,English,Science\nGPS-2021-0342,80,70,60\n' > $T/t.csv; mimp $TEACHER preview $T/t.csv "$(x 'R9 Teacher')" $T/pt.json)"
check "...Maths and Science (hers) are accepted; English (she only is the class teacher, not its English teacher) is held back" "2|1" "$(jq -r '"\(.summary.marksToSave)|\(.groupIssues | length)"' $T/pt.json)"
check "...and the reason says she is not assigned to English there" true "$(jq '[.groupIssues[] | select(.subject=="English") | .reason | test("not assigned to teach English in Grade 5 Green")] | any' $T/pt.json)"
curl -s -b $ADMIN -X POST $BASE/students $J -d '{"admissionNumber":"GPS-R9-001","fullName":"Grade Six Learner","classId":2,"birthCertificateNo":"BC-R9-001"}' > /dev/null
printf 'Admission Number,Mathematics,English\nGPS-R9-001,55,66\n' > $T/t2.csv
check "in Grade 6 Blue the teacher may enter Maths (assigned) but not English" "1|1" "$(mimp $TEACHER preview $T/t2.csv "$(x 'R9 Teacher')" $T/pt2.json >/dev/null; jq -r '"\(.summary.marksToSave)|\(.groupIssues | length)"' $T/pt2.json)"
check "...and the reason says so" true "$(jq '.groupIssues[0].reason | test("not assigned")' $T/pt2.json)"
printf 'Admission Number,Mathematics,English\nGPS-2023-0119,50,50\n' > $T/t3.csv
check "a class she does not teach: every subject is refused" 2 "$(mimp $TEACHER preview $T/t3.csv "$(x 'R9 Teacher')" $T/pt3.json >/dev/null; jq '.groupIssues | length' $T/pt3.json)"
check "...and nothing can be saved" NOTHING_TO_IMPORT "$(mimp $TEACHER '' $T/t3.csv "$(x 'R9 Teacher' 100 draft false true)" $T/it3.json >/dev/null; jq -r .error.code $T/it3.json)"
check "a teacher cannot choose 'approve'" 403 "$(mimp $TEACHER '' $T/t.csv "$(x 'R9 Teacher' 100 approve)" $T/it4.json)"
check "the senior teacher may enter English for Faith (hers) but not Maths (Grade 2 Sun)" "1|1" "$(printf 'Admission Number,Mathematics,English\nGPS-2023-0119,50,60\n' > $T/t5.csv; mimp $SENIOR preview $T/t5.csv "$(x 'R9 Teacher')" $T/pt5.json >/dev/null; jq -r '"\(.summary.marksToSave)|\(.groupIssues | length)"' $T/pt5.json)"
check "a sheet with a held-back subject cannot be imported until the teacher chooses to skip it" PROBLEMS_FOUND "$(mimp $TEACHER '' $T/t.csv "$(x 'R9 Teacher' 100 submit)" $T/it6.json >/dev/null; jq -r .error.code $T/it6.json)"
printf 'Admission Number,Mathematics,Science\nGPS-2021-0342,80,60\n' > $T/t4.csv
check "teacher sends her own two subjects for approval at import" 201 "$(mimp $TEACHER '' $T/t4.csv "$(x 'R9 Teacher' 100 submit)" $T/it5.json)"
check "...the 2 exams are now 'submitted'" "2|submitted" "$(jq -r '"\(.assessments)|\(.status)"' $T/it5.json)"
check "...and she can open and edit them with the normal screens (same permission rule)" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $TEACHER "$BASE/assessments/$(curl -s -b $ADMIN "$BASE/assessments?status=submitted" | jq -r '[.assessments[] | select(.name=="R9 Teacher")][0].id')/marks")"
check "they appear in the admin's approvals queue" 2 "$(curl -s -b $ADMIN "$BASE/assessments?status=submitted" | jq '[.assessments[] | select(.name=="R9 Teacher")] | length')"
check "the admin approves one the normal way" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $ADMIN -X POST "$BASE/assessments/$(curl -s -b $ADMIN "$BASE/assessments?status=submitted" | jq -r '[.assessments[] | select(.name=="R9 Teacher")][0].id')/approve" $J -d '{}')"
check "the import is audit-logged" true "$(curl -s -b $ADMIN "$BASE/audit-logs?limit=200" | jq '[(.logs // .entries // .auditLogs // [])[] | select(.action=="marks.bulk_import")] | length > 0')"

echo "== A whole-school sheet: 400 learners x 8 subjects, ~1 in 7 cells blank =="
node -e '
const L=["Vol Learner"]; let learners=["Pupil Full Name,Gender,Grade,Admission Number,Birth Certificate Number,Date of Birth"];
for(let i=1;i<=400;i++) learners.push([`Vol Learner ${i}`,i%2?"Male":"Female",i%2?"Grade 8 Alpha":"Grade 8 Beta",`R9/${String(i).padStart(4,"0")}`,`R9CERT${i}`,"01/01/2012"].join(","));
require("fs").writeFileSync(process.argv[1]+"/vol-learners.csv",learners.join("\n")+"\n");
const subs=["Mathematics","English","Science","Kiswahili","Social Studies","CRE","Agriculture","Creative Arts"];
const rows=["Admission Number,Pupil Full Name,"+subs.join(",")+",Total"]; let marks=0, blanks=0;
for(let i=1;i<=400;i++){ const cells=subs.map((s,j)=>{ const allBlank=(i%50===0); if(allBlank||((i*3+j*5)%7===0)){blanks++;return "";} marks++; return String((i*37+j*53)%101); });
  rows.push([`R9/${String(i).padStart(4,"0")}`,`Vol Learner ${i}`,...cells,"999"].join(",")); }
require("fs").writeFileSync(process.argv[1]+"/vol-marks.csv",rows.join("\n")+"\n");
require("fs").writeFileSync(process.argv[1]+"/vol-expect.json",JSON.stringify({marks,blanks}));
' $T
jq -Rs '{text:., createMissingClasses:true}' $T/vol-learners.csv | curl -s -o /dev/null -b $ADMIN -X POST $BASE/import/students $J --data-binary @-
EXPM=$(jq .marks $T/vol-expect.json); EXPB=$(jq .blanks $T/vol-expect.json)
check "check the big sheet" 200 "$(mimp $ADMIN preview $T/vol-marks.csv "$(x 'R9 Volume' 100 approve true)" $T/pv.json)"
check "marks to save = every non-blank cell ($EXPM)" "$EXPM" "$(jq .summary.marksToSave $T/pv.json)"
check "blank cells skipped = $EXPB" "$EXPB" "$(jq .summary.notTakenCells $T/pv.json)"
check "3 new subjects (CRE, Agriculture, Creative Arts); Kiswahili/Social Studies already existed" '["Agriculture","CRE","Creative Arts"]' "$(jq -c '.summary.newSubjects | sort' $T/pv.json)"
START=$(date +%s)
check "import + approve the whole sheet" 201 "$(mimp $ADMIN '' $T/vol-marks.csv "$(x 'R9 Volume' 100 approve true)" $T/iv.json)"
echo "      (took $(( $(date +%s) - START ))s)"
check "every non-blank cell was saved" "$EXPM" "$(jq .saved $T/iv.json)"
check "16 exams = 8 subjects x 2 classes" 16 "$(jq .assessmentsCreated $T/iv.json)"
check "approved in one go" approved "$(jq -r .status $T/iv.json)"
check "running the same sheet again changes nothing (all locked)" 422 "$(mimp $ADMIN '' $T/vol-marks.csv "$(x 'R9 Volume' 100 approve true)" $T/iv2.json)"
CLS=$(curl -s -b $ADMIN "$BASE/classes" | jq -r '.classes[] | select(.name=="Grade 8 Alpha") | .id')
curl -s -b $ADMIN "$BASE/reports/classes/$CLS/results?termId=$TERM" > $T/vres.json
node -e '
const fs=require("fs"); const T=process.argv[1];
const res=JSON.parse(fs.readFileSync(T+"/vres.json"));
const lines=fs.readFileSync(T+"/vol-marks.csv","utf8").trim().split("\n"); const head=lines[0].split(",");
const scale=[[90,"EE1"],[75,"EE2"],[58,"ME1"],[41,"ME2"],[31,"AE1"],[21,"AE2"],[11,"BE1"],[0,"BE2"]];
const grade=p=>scale.find(([m])=>p>=m)[1];
const idOf={}; res.subjects.forEach(s=>idOf[s.name]=String(s.id));
const byAdm={}; res.learners.forEach(l=>byAdm[l.admission_number]=l);
let learners=0, wrongCount=0, wrongGrade=0, missing=0, ghost=0;
for(const ln of lines.slice(1)){ const c=ln.split(","); const adm=c[0]; const l=byAdm[adm]; if(!l) continue; learners++;
  let done=0;
  head.slice(2,10).forEach((sub,j)=>{ const v=c[2+j]; const sc=l.scores[idOf[sub]];
    if(v===""){ if(sc) ghost++; } else { done++; if(!sc) missing++; else if(sc.grade!==grade(Number(v))||Math.abs(sc.pct-Number(v))>0.01) wrongGrade++; } });
  if(l.subjectsScored!==done) wrongCount++; }
console.log(JSON.stringify({learners,wrongCount,wrongGrade,missing,ghost}));
' $T > $T/vcheck.json
check "class sheet covers all 200 learners of Grade 8 Alpha" 200 "$(jq .learners $T/vcheck.json)"
check "every learner's number of scored subjects = the subjects they actually did" 0 "$(jq .wrongCount $T/vcheck.json)"
check "every mark shows with the right % and CBC grade" 0 "$(jq .wrongGrade $T/vcheck.json)"
check "no mark is missing from the sheet" 0 "$(jq .missing $T/vcheck.json)"
check "no subject a learner did NOT do appears with a grade" 0 "$(jq .ghost $T/vcheck.json)"
BETA=$(curl -s -b $ADMIN "$BASE/classes" | jq -r '.classes[] | select(.name=="Grade 8 Beta") | .id')
curl -s -b $ADMIN "$BASE/reports/classes/$BETA/results?termId=$TERM" > $T/vres2.json
check "Grade 8 Beta has 8 learners who did no subject at all" 8 "$(jq '[.learners[] | select(.subjectsScored==0)] | length' $T/vres2.json)"
check "...they have no mean grade and no position (not ranked on nothing)" true "$(jq '[.learners[] | select(.subjectsScored==0)] | all(.meanGrade==null and .position==null)' $T/vres2.json)"
check "...and the learners who did some subjects are still ranked" true "$(jq '[.learners[] | select(.subjectsScored>0)] | all(.meanGrade!=null and .position!=null)' $T/vres2.json)"

echo; echo "Round 9: $PASS passed, $FAIL failed"
[ "$FAIL" = "0" ]
