#!/bin/bash
# Round 6: CBC 8-level grading (EE1..BE2), class results sheet (JSON + Excel), admin bulk exports.
set -uo pipefail
export PYTHONWARNINGS=ignore
BASE="http://localhost:3000/api"
PASS=0; FAIL=0
curl() { command curl --connect-timeout 3 --max-time 30 "$@"; }
check() { [ "$2" = "$3" ] && { PASS=$((PASS+1)); echo "  OK   $1 (got $3)"; } || { FAIL=$((FAIL+1)); echo "  FAIL $1 (expected $2, got $3)"; }; }
login() { curl -s -c "$1" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$2\",\"password\":\"${3:-Demo@2026}\"}" > /dev/null; }
J='-H Content-Type:application/json'
T=$(mktemp -d)

ADMIN=$(mktemp); TEACHER=$(mktemp); SENIOR=$(mktemp); FIN=$(mktemp); PARENT=$(mktemp)
login $ADMIN grace.wanjiru@githuraiprimary.ac.ke; login $TEACHER otieno.odhiambo@githuraiprimary.ac.ke
login $SENIOR james.mwangi@githuraiprimary.ac.ke; login $FIN susan.kariuki@githuraiprimary.ac.ke; login $PARENT njeri.kamau@example.com

# Read an .xlsx with openpyxl: prints "sheet<TAB>cell values joined by |" per row.
xl() { python3 - "$1" << 'PY'
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1], data_only=True)
for ws in wb.worksheets:
    for row in ws.iter_rows(values_only=True):
        print(ws.title + "\t" + "|".join("" if v is None else str(v) for v in row))
PY
}
sheets() { python3 -c "import sys,openpyxl; print(','.join(openpyxl.load_workbook(sys.argv[1]).sheetnames))" "$1"; }

echo "== The grading scale is the CBC 8-level scale =="
curl -s -b $ADMIN "$BASE/settings/grading-scale" > $T/scale.json
check "scale has 8 levels" 8 "$(jq '.scale | length' $T/scale.json)"
check "levels in CBC order, best to lowest" "EE1,EE2,ME1,ME2,AE1,AE2,BE1,BE2" "$(jq -r '[.scale | sort_by(-.min)[].grade] | join(",")' $T/scale.json)"
check "EE1 is worth 8 points, BE2 1 point" "8,1" "$(jq -r '[(.scale[]|select(.grade=="EE1")|.points), (.scale[]|select(.grade=="BE2")|.points)] | join(",")' $T/scale.json)"

echo "== Set up: a new subject taught by the class teacher, one approved assessment =="
SUBJ=$(curl -s -b $ADMIN -X POST "$BASE/classes/subjects" $J -d '{"name":"R6 Art & Craft","code":"R6ART"}' | jq -r '.subject.id')
TID=$(curl -s -b $ADMIN "$BASE/classes/teachers" | jq -r '.teachers[] | select(.full_name=="Otieno Odhiambo") | .id')
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X POST "$BASE/classes/assign-teacher" $J -d "{\"teacherId\":\"$TID\",\"classId\":1,\"subjectId\":$SUBJ}")
check "teacher assigned to the new subject in Grade 5 Green" 201 "$CODE"
TERM=$(curl -s -b $ADMIN "$BASE/academic/terms/current" | jq -r '.term.id')
curl -s -b $TEACHER "$BASE/students?classId=1" > $T/studs.json
AMANI=$(jq -r '.students[] | select(.full_name=="Amani Kamau") | .id' $T/studs.json)
BRIAN=$(jq -r '.students[] | select(.full_name=="Brian Mutua") | .id' $T/studs.json)
CYNTHIA=$(jq -r '.students[] | select(.full_name=="Cynthia Wafula") | .id' $T/studs.json)
AID=$(curl -s -b $TEACHER -X POST "$BASE/assessments" $J -d "{\"classId\":1,\"subjectId\":$SUBJ,\"termId\":$TERM,\"name\":\"R6 Test\",\"maxMarks\":100}" | jq -r '.assessment.id')
curl -s -b $TEACHER -X POST "$BASE/assessments/$AID/marks" $J \
  -d "{\"marks\":[{\"studentId\":\"$AMANI\",\"marksObtained\":95},{\"studentId\":\"$BRIAN\",\"marksObtained\":62},{\"studentId\":\"$CYNTHIA\",\"marksObtained\":12}]}" > $T/marks.json
check "95% is graded EE1" EE1 "$(jq -r --arg s $AMANI '.marks[] | select(.student_id==$s) | .grade' $T/marks.json)"
check "62% is graded ME1" ME1 "$(jq -r --arg s $BRIAN '.marks[] | select(.student_id==$s) | .grade' $T/marks.json)"
check "12% is graded BE1" BE1 "$(jq -r --arg s $CYNTHIA '.marks[] | select(.student_id==$s) | .grade' $T/marks.json)"

echo "== Class results sheet only counts APPROVED marks =="
curl -s -b $TEACHER "$BASE/reports/classes/1/results?termId=$TERM" > $T/res0.json
check "unapproved subject is not on the sheet yet" 0 "$(jq --argjson s $SUBJ '[.subjects[] | select(.id==$s)] | length' $T/res0.json)"
curl -s -b $TEACHER -X POST "$BASE/assessments/$AID/submit" > /dev/null
curl -s -b $ADMIN -X POST "$BASE/assessments/$AID/approve" $J -d '{}' > /dev/null
curl -s -b $TEACHER "$BASE/reports/classes/1/results?termId=$TERM" > $T/res.json
check "after approval the subject appears" 1 "$(jq --argjson s $SUBJ '[.subjects[] | select(.id==$s)] | length' $T/res.json)"
check "Amani's average 95% -> EE1" "95,EE1,8" "$(jq -r --arg s $AMANI --arg k $SUBJ '.learners[] | select(.id==$s) | .scores[$k] | "\(.pct),\(.grade),\(.points)"' $T/res.json)"
check "Brian 62% -> ME1, 6 points" "ME1,6" "$(jq -r --arg s $BRIAN --arg k $SUBJ '.learners[] | select(.id==$s) | .scores[$k] | "\(.grade),\(.points)"' $T/res.json)"
check "Cynthia 12% -> BE1, 2 points" "BE1,2" "$(jq -r --arg s $CYNTHIA --arg k $SUBJ '.learners[] | select(.id==$s) | .scores[$k] | "\(.grade),\(.points)"' $T/res.json)"
check "every learner has a mean grade and a position" 3 "$(jq '[.learners[] | select(.meanGrade != null and .position != null)] | length' $T/res.json)"
check "positions run from 1" 1 "$(jq '[.learners[].position] | min' $T/res.json)"
check "class average is graded" true "$(jq '.classAverage.grade != null' $T/res.json)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER "$BASE/reports/classes/1/results")
check "term is required" 422 "$CODE"

echo "== Who may see a class's results sheet =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $SENIOR "$BASE/reports/classes/1/results?termId=$TERM")
check "a teacher with no link to the class cannot" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $PARENT "$BASE/reports/classes/1/results?termId=$TERM")
check "a parent cannot" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $SENIOR "$BASE/reports/classes/1/results.xlsx?termId=$TERM")
check "...nor download its Excel file" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN "$BASE/reports/classes/1/results?termId=$TERM")
check "admin can" 200 "$CODE"
CODE=$(curl -s -o /dev/null "$BASE/reports/classes/1/results.xlsx?termId=$TERM" -w "%{http_code}")
check "anonymous visitors cannot" 401 "$CODE"

echo "== Class teacher downloads the results as an Excel file =="
CODE=$(curl -s -D $T/h.txt -o $T/class.xlsx -w "%{http_code}" -b $TEACHER "$BASE/reports/classes/1/results.xlsx?termId=$TERM")
check "download succeeds" 200 "$CODE"
check "served as an Excel workbook" 1 "$(grep -ci 'spreadsheetml.sheet' $T/h.txt)"
check "offered as an attachment .xlsx" 1 "$(grep -i 'content-disposition' $T/h.txt | grep -ci '\.xlsx')"
check "it is a real, openable workbook" yes "$(sheets $T/class.xlsx >/dev/null 2>&1 && echo yes || echo no)"
echo "     sheets: $(sheets $T/class.xlsx)"
xl $T/class.xlsx > $T/class.txt
check "learner names are in the sheet" 3 "$(grep -c 'Amani Kamau\|Brian Mutua\|Cynthia Wafula' $T/class.txt | awk '{print ($1>=3)?3:$1}')"
check "CBC levels appear in the sheet" yes "$(grep -q 'EE1' $T/class.txt && grep -q 'ME1' $T/class.txt && grep -q 'BE1' $T/class.txt && echo yes || echo no)"
check "the new subject is a column" 1 "$(grep -c 'R6 Art' $T/class.txt | awk '{print ($1>=1)?1:0}')"
check "there is a grading key" yes "$(grep -qi 'Exceeding' $T/class.txt && grep -qi 'Below' $T/class.txt && echo yes || echo no)"

echo "== A changed grading scale regrades marks already saved =="
jq '{scale: [.scale[] | if .grade=="EE1" then .min=96 elif .grade=="EE2" then .min=75 else . end] | map(if .grade=="EE2" then .max=95 else . end)}' $T/scale.json > $T/scale2.json
CODE=$(curl -s -o $T/put.json -w "%{http_code}" -b $ADMIN -X PUT "$BASE/settings/grading-scale" $J -d @$T/scale2.json)
check "admin saves a stricter scale (EE1 now needs 96%)" 200 "$CODE"
check "the response says marks were regraded" true "$(jq '.marksRegraded > 0' $T/put.json)"
curl -s -b $TEACHER "$BASE/reports/classes/1/results?termId=$TERM" > $T/res2.json
check "Amani's 95% is now EE2" EE2 "$(jq -r --arg s $AMANI --arg k $SUBJ '.learners[] | select(.id==$s) | .scores[$k].grade' $T/res2.json)"
check "the saved mark itself was regraded (not just the display)" EE2 "$(curl -s -b $TEACHER "$BASE/assessments/$AID/marks" | jq -r --arg s $AMANI '.marks[] | select(.student_id==$s) | .grade')"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PUT "$BASE/settings/grading-scale" $J -d '{"scale":[{"min":10,"max":100,"grade":"A"}]}')
check "a scale that doesn't start at 0% is refused" 422 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X PUT "$BASE/settings/grading-scale" $J -d @$T/scale.json)
check "a teacher cannot change the scale" 403 "$CODE"
curl -s -o /dev/null -b $ADMIN -X PUT "$BASE/settings/grading-scale" $J -d @<(jq '{scale: .scale}' $T/scale.json)
check "restoring the CBC scale puts Amani back on EE1" EE1 "$(curl -s -b $TEACHER "$BASE/reports/classes/1/results?termId=$TERM" | jq -r --arg s $AMANI --arg k $SUBJ '.learners[] | select(.id==$s) | .scores[$k].grade')"

echo "== Admin bulk-download area: who can use it =="
check "admin sees the catalogue" 200 "$(curl -s -o $T/cat.json -w '%{http_code}' -b $ADMIN "$BASE/exports/catalog")"
check "catalogue lists the sections" yes "$(jq -r '[.sections[].key] | (index("learners") != null and index("results") != null and index("marks") != null and index("fees") != null) | if . then "yes" else "no" end' $T/cat.json)"
for who in TEACHER SENIOR FIN PARENT; do
  CODE=$(curl -s -o /dev/null -w "%{http_code}" -b ${!who} "$BASE/exports/catalog"); check "$who cannot open the catalogue" 403 "$CODE"
  CODE=$(curl -s -o /dev/null -w "%{http_code}" -b ${!who} "$BASE/exports/workbook?sections=learners"); check "$who cannot download the school workbook" 403 "$CODE"
done
check "anonymous visitors cannot" 401 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/exports/workbook?sections=learners")"

echo "== Admin downloads school data =="
check "choosing nothing is refused" 422 "$(curl -s -o /dev/null -w '%{http_code}' -b $ADMIN "$BASE/exports/workbook")"
check "an unknown section is refused" 422 "$(curl -s -o /dev/null -w '%{http_code}' -b $ADMIN "$BASE/exports/workbook?sections=learners,bogus")"
check "a bad term is refused" 422 "$(curl -s -o /dev/null -w '%{http_code}' -b $ADMIN "$BASE/exports/workbook?sections=marks&termId=abc")"
CODE=$(curl -s -D $T/h2.txt -o $T/people.xlsx -w "%{http_code}" -b $ADMIN "$BASE/exports/workbook?sections=learners,parents,staff")
check "learners + parents + staff download" 200 "$CODE"
echo "     sheets: $(sheets $T/people.xlsx)"
xl $T/people.xlsx > $T/people.txt
check "has a Summary sheet" yes "$(sheets $T/people.xlsx | grep -q Summary && echo yes || echo no)"
check "learners are listed with their class and entry number" yes "$(grep -q 'Amani Kamau' $T/people.txt && grep -q 'BC-DEMO-0001' $T/people.txt && echo yes || echo no)"
check "parents appear with phone/ID columns" yes "$(grep -qi 'Njeri Kamau' $T/people.txt && grep -qi 'ID' $T/people.txt && echo yes || echo no)"
check "no password hash anywhere in the file" 0 "$(grep -c '\$2[aby]\$' $T/people.txt)"
check "no password column anywhere" 0 "$(grep -ci 'password_hash\|^[^	]*	password|' $T/people.txt)"

CODE=$(curl -s -D $T/h3.txt -o $T/all.xlsx -w "%{http_code}" -b $ADMIN "$BASE/exports/workbook?sections=all&termId=$TERM")
check "'everything' for one term downloads" 200 "$CODE"
echo "     sheets: $(sheets $T/all.xlsx)"
xl $T/all.xlsx > $T/all.txt
check "fee/finance data is included for admin" yes "$(sheets $T/all.xlsx | grep -qi 'fee' && echo yes || echo no)"
check "marks (detailed) include the R6 test marks" yes "$(grep -q 'R6 Test' $T/all.txt && echo yes || echo no)"
check "class result sheets are included (one per class)" yes "$(sheets $T/all.xlsx | grep -q 'Grade 5 Green' && echo yes || echo no)"
check "admission enquiries included" yes "$(sheets $T/all.xlsx | grep -qi 'enquir\|admission' && echo yes || echo no)"
check "no password hash anywhere in the whole-school file" 0 "$(grep -c '\$2[aby]\$' $T/all.txt)"
check "'everything' for all terms still works (class sheets skipped, with a note)" 200 "$(curl -s -o $T/all2.xlsx -w '%{http_code}' -b $ADMIN "$BASE/exports/workbook?sections=all&termId=all")"
check "downloading class results without a term is refused" 422 "$(curl -s -o /dev/null -w '%{http_code}' -b $ADMIN "$BASE/exports/workbook?sections=results")"

echo "== Every bulk export is audited =="
curl -s -b $ADMIN "$BASE/audit-logs?limit=100" > $T/audit.json
check "an admin's export is in the audit log" yes "$(jq -r '[.auditLogs[] | select(.action=="export.workbook")] | if length > 0 then "yes" else "no" end' $T/audit.json)"

check "the audit entry says which sections were exported" yes "$(jq -r '[.auditLogs[] | select(.action=="export.workbook") | .details.sections[]] | if index("learners") != null then "yes" else "no" end' $T/audit.json)"
check "the audit entry names who exported" yes "$(jq -r '[.auditLogs[] | select(.action=="export.workbook" and .actor_name != null)] | if length > 0 then "yes" else "no" end' $T/audit.json)"

echo; echo "Round 6: $PASS passed, $FAIL failed"
rm -rf $T
[ "$FAIL" = "0" ]
