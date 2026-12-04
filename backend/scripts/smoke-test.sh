#!/bin/bash
# Manual end-to-end smoke test against a running local server + seeded database.
# Not part of automated CI (see tests/ for Jest specs) — this is for a human to skim.
set -uo pipefail
BASE="http://localhost:3000/api"
PASS=0
FAIL=0

# Shadow curl with a version that always has a timeout, so a stuck request fails fast
# instead of hanging the whole script.
curl() { command curl --connect-timeout 3 --max-time 8 "$@"; }

check() {
  local desc="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    PASS=$((PASS+1)); echo "  OK   $desc (got $actual)"
  else
    FAIL=$((FAIL+1)); echo "  FAIL $desc (expected $expected, got $actual)"
  fi
}

jar() { mktemp; }
ADMIN_JAR=$(jar); TEACHER_JAR=$(jar); PARENT_JAR=$(jar); FINANCE_JAR=$(jar); OUTSIDER_JAR=$(jar)

echo "== AUTH =="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -c "$ADMIN_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"grace.wanjiru@githuraiprimary.ac.ke","password":"Demo@2026"}')
check "admin login" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"grace.wanjiru@githuraiprimary.ac.ke","password":"wrongpassword"}')
check "wrong password rejected" 401 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -c "$TEACHER_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"otieno.odhiambo@githuraiprimary.ac.ke","password":"Demo@2026"}')
check "teacher login" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -c "$PARENT_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"njeri.kamau@example.com","password":"Demo@2026"}')
check "parent login" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -c "$FINANCE_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"susan.kariuki@githuraiprimary.ac.ke","password":"Demo@2026"}')
check "finance login" 200 "$CODE"

CODE=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/students")
check "unauthenticated request rejected" 401 "$CODE"

echo "== RBAC: user management =="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/users" -H 'Content-Type: application/json' \
  -d '{"fullName":"Test Outsider Parent","email":"outsider.parent@example.com","role":"parent","password":"Weak12"}')
check "weak password rejected" 422 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/users" -H 'Content-Type: application/json' \
  -d '{"fullName":"Test Outsider Parent","email":"outsider.parent@example.com","role":"parent","password":"Outsider123"}')
check "admin creates outsider parent" 201 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/users" -H 'Content-Type: application/json' \
  -d '{"fullName":"Should Fail","email":"shouldfail@example.com","role":"parent","password":"Whatever123"}')
check "teacher forbidden from creating users" 403 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -c "$OUTSIDER_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"outsider.parent@example.com","password":"Outsider123"}')
check "outsider parent login" 200 "$CODE"

echo "== Reference data =="
curl -s -b "$ADMIN_JAR" "$BASE/classes" -o /tmp/classes.json
GRADE5_ID=$(jq -r '.classes[] | select(.name=="Grade 5 Green") | .id' /tmp/classes.json)
echo "  Grade 5 Green id: $GRADE5_ID"

curl -s -b "$ADMIN_JAR" "$BASE/classes/subjects" -o /tmp/subjects.json
MATH_ID=$(jq -r '.subjects[] | select(.name=="Mathematics") | .id' /tmp/subjects.json)
ENGLISH_ID=$(jq -r '.subjects[] | select(.name=="English") | .id' /tmp/subjects.json)

curl -s -b "$ADMIN_JAR" "$BASE/academic/terms" -o /tmp/terms.json
TERM_ID=$(jq -r '.terms[] | select(.is_current==true) | .id' /tmp/terms.json)

curl -s -b "$PARENT_JAR" "$BASE/students/my-children" -o /tmp/children.json
AMANI_ID=$(jq -r '.students[] | select(.full_name=="Amani Kamau") | .id' /tmp/children.json)
FAITH_ID=$(jq -r '.students[] | select(.full_name=="Faith Kamau") | .id' /tmp/children.json)
echo "  Amani id: $AMANI_ID / Faith id: $FAITH_ID / Term id: $TERM_ID"

echo "== Scoping: teacher classes/subjects =="
curl -s -b "$TEACHER_JAR" "$BASE/classes/mine" -o /tmp/myclasses.json
CLASS_COUNT=$(jq '.classes | length' /tmp/myclasses.json)
check "teacher sees exactly 2 assigned classes" 2 "$CLASS_COUNT"

echo "== Assessment/marks workflow =="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/assessments" -H 'Content-Type: application/json' \
  -d "{\"classId\":$GRADE5_ID,\"subjectId\":$ENGLISH_ID,\"termId\":$TERM_ID,\"name\":\"Should Fail - Not Assigned\",\"maxMarks\":100}")
check "teacher blocked from creating assessment for unassigned subject" 403 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/assessments" -H 'Content-Type: application/json' \
  -d "{\"classId\":$GRADE5_ID,\"subjectId\":$MATH_ID,\"termId\":$TERM_ID,\"name\":\"End-term, Term 2\",\"maxMarks\":100}")
check "teacher creates assessment for assigned subject" 201 "$CODE"
NEW_ASSESSMENT_ID=$(jq -r '.assessment.id' /tmp/r.json)

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/assessments/$NEW_ASSESSMENT_ID/submit")
check "submit blocked with zero marks entered" 422 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/assessments/$NEW_ASSESSMENT_ID/marks" -H 'Content-Type: application/json' \
  -d "{\"marks\":[{\"studentId\":\"$AMANI_ID\",\"marksObtained\":91,\"teacherComment\":\"Excellent.\"}]}")
check "teacher enters marks" 200 "$CODE"
GRADE_COMPUTED=$(jq -r '.marks[0].grade' /tmp/r.json)
PCT_COMPUTED=$(jq -r '.marks[0].percentage' /tmp/r.json)
check "auto-computed percentage correct" "91.00" "$PCT_COMPUTED"
check "auto-computed grade correct (91 -> EE1)" "EE1" "$GRADE_COMPUTED"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/assessments/$NEW_ASSESSMENT_ID/submit")
check "teacher submits assessment" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/assessments/$NEW_ASSESSMENT_ID/marks" -H 'Content-Type: application/json' \
  -d "{\"marks\":[{\"studentId\":\"$AMANI_ID\",\"marksObtained\":95}]}")
check "marks locked after submission" 409 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/assessments/$NEW_ASSESSMENT_ID/approve")
check "teacher forbidden from approving" 403 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/assessments/$NEW_ASSESSMENT_ID/approve")
check "admin approves assessment" 200 "$CODE"

echo "== Parent-facing results visibility =="
curl -s -b "$PARENT_JAR" "$BASE/students/$AMANI_ID/marks" -o /tmp/parent_marks.json
HAS_NEW=$(jq --arg n "End-term, Term 2" '[.marks[] | select(.assessment_name==$n)] | length' /tmp/parent_marks.json)
check "parent sees newly approved result" 1 "$HAS_NEW"

curl -s -b "$ADMIN_JAR" "$BASE/assessments?status=submitted" -o /tmp/pending.json
SCIENCE_ID=$(jq -r '.assessments[] | select(.name=="Mid-term, Term 2" and .subject_name=="Science") | .id' /tmp/pending.json)
HAS_SCIENCE=$(jq --arg n "Mid-term, Term 2" '[.marks[] | select(.assessment_name==$n and .subject_name=="Science")] | length' /tmp/parent_marks.json)
check "parent does NOT see still-pending science mid-term" 0 "$HAS_SCIENCE"

echo "== Reject -> re-edit -> resubmit workflow =="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/assessments/$SCIENCE_ID/reject" -H 'Content-Type: application/json' -d '{"comment":"Please recheck Cynthia'"'"'s score."}')
check "admin rejects science mid-term" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/assessments/$SCIENCE_ID/marks" -H 'Content-Type: application/json' \
  -d "{\"marks\":[{\"studentId\":\"$AMANI_ID\",\"marksObtained\":73}]}")
check "teacher can re-edit marks after rejection" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/assessments/$SCIENCE_ID/submit")
check "teacher resubmits after fixing" 200 "$CODE"

echo "== Cross-family access control =="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$OUTSIDER_JAR" "$BASE/students/$AMANI_ID/marks")
check "unrelated parent blocked from another family's child" 403 "$CODE"

curl -s -b "$TEACHER_JAR" "$BASE/classes" -o /tmp/allclasses.json
GRADE2_ID=$(jq -r '.classes[] | select(.name=="Grade 2 Sun") | .id' /tmp/allclasses.json)
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/attendance" -H 'Content-Type: application/json' \
  -d "{\"classId\":$GRADE2_ID,\"date\":\"2026-08-24\",\"records\":[{\"studentId\":\"$FAITH_ID\",\"status\":\"present\"}]}")
check "teacher blocked from marking attendance for unassigned class" 403 "$CODE"

echo "== Attendance (assigned class) =="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/attendance" -H 'Content-Type: application/json' \
  -d "{\"classId\":$GRADE5_ID,\"date\":\"2026-08-24\",\"records\":[{\"studentId\":\"$AMANI_ID\",\"status\":\"present\"}]}")
check "teacher marks attendance for assigned class" 200 "$CODE"

curl -s -b "$PARENT_JAR" "$BASE/students/$AMANI_ID/attendance" -o /tmp/att.json
RATE=$(jq -r '.summary.attendanceRate' /tmp/att.json)
echo "  Amani's computed attendance rate: $RATE%"

echo "== Fees =="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$FINANCE_JAR" -X POST "$BASE/fees/payments" -H 'Content-Type: application/json' \
  -d "{\"studentId\":\"$AMANI_ID\",\"termId\":$TERM_ID,\"amount\":1000,\"reference\":\"MPESA-TEST01\"}")
check "finance records a payment" 201 "$CODE"

curl -s -b "$PARENT_JAR" "$BASE/students/$AMANI_ID/fees/balance?termId=$TERM_ID" -o /tmp/balance.json
TOTAL_REQ=$(jq -r '.totalRequired' /tmp/balance.json)
TOTAL_PAID=$(jq -r '.totalPaid' /tmp/balance.json)
BALANCE=$(jq -r '.balance' /tmp/balance.json)
check "total required matches fee structure (2500+900+1000)" "4400" "$TOTAL_REQ"
check "total paid reflects seed (400) + new payment (1000)" "1400" "$TOTAL_PAID"
check "balance computed correctly (4400-1400)" "3000" "$BALANCE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/fees/payments" -H 'Content-Type: application/json' \
  -d "{\"studentId\":\"$AMANI_ID\",\"termId\":$TERM_ID,\"amount\":500}")
check "teacher forbidden from recording payments" 403 "$CODE"

echo "== Announcements =="
curl -s -b "$PARENT_JAR" "$BASE/announcements" -o /tmp/ann.json
ANN_COUNT=$(jq '.announcements | length' /tmp/ann.json)
echo "  Parent sees $ANN_COUNT announcements (school-wide + Grade 5 Green scoped)"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/public/announcements")
check "public announcements endpoint is unauthenticated" 200 "$CODE"
PUBLIC_COUNT=$(jq '.announcements | length' /tmp/r.json)
check "public feed excludes the non-public activity notice" 3 "$PUBLIC_COUNT"

echo "== Public forms =="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/public/admissions" -H 'Content-Type: application/json' \
  -d '{"guardianName":"Test Guardian","childName":"Test Child","gradeApplied":"Grade 1","phone":"0712345678"}')
check "public admission enquiry submitted" 201 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/public/contact" -H 'Content-Type: application/json' \
  -d '{"name":"Test Person","email":"test@example.com","message":"Hello there"}')
check "public contact message submitted" 201 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/public/fee-structure")
check "public fee structure (categories only, no student data)" 200 "$CODE"

echo "== Grading scale settings =="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -b "$TEACHER_JAR" -X PUT "$BASE/settings/grading-scale" -H 'Content-Type: application/json' \
  -d '{"scale":[{"min":0,"max":100,"grade":"X"}]}')
check "teacher forbidden from changing grading scale" 403 "$CODE"

echo "== Audit log =="
curl -s -b "$ADMIN_JAR" "$BASE/audit-logs" -o /tmp/audit.json
AUDIT_COUNT=$(jq '.auditLogs | length' /tmp/audit.json)
echo "  $AUDIT_COUNT audit log entries recorded so far"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$TEACHER_JAR" "$BASE/audit-logs")
check "teacher forbidden from viewing audit log" 403 "$CODE"

echo "== Account lockout after repeated failures =="
for i in 1 2 3 4 5; do
  curl -s -o /dev/null -X POST "$BASE/auth/login" -H 'Content-Type: application/json' \
    -d '{"email":"outsider.parent@example.com","password":"wrongpass"}'
done
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' \
  -d '{"email":"outsider.parent@example.com","password":"Outsider123"}')
check "account locked after 5 failed attempts" 423 "$CODE"

echo ""
echo "================================"
echo " PASS: $PASS   FAIL: $FAIL"
echo "================================"
