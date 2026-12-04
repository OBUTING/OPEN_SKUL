#!/bin/bash
set -uo pipefail
BASE="http://localhost:3000/api"
PASS=0; FAIL=0
curl() { command curl --connect-timeout 3 --max-time 8 "$@"; }
check() { [ "$2" = "$3" ] && { PASS=$((PASS+1)); echo "  OK   $1 (got $3)"; } || { FAIL=$((FAIL+1)); echo "  FAIL $1 (expected $2, got $3)"; }; }

ADMIN_JAR=$(mktemp); TEACHER_JAR=$(mktemp); SENIOR_JAR=$(mktemp); FINANCE_JAR=$(mktemp); PARENT_JAR=$(mktemp)
curl -s -c "$ADMIN_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"grace.wanjiru@githuraiprimary.ac.ke","password":"Demo@2026"}' > /dev/null
curl -s -c "$TEACHER_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"otieno.odhiambo@githuraiprimary.ac.ke","password":"Demo@2026"}' > /dev/null
curl -s -c "$SENIOR_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"james.mwangi@githuraiprimary.ac.ke","password":"Demo@2026"}' > /dev/null
curl -s -c "$FINANCE_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"susan.kariuki@githuraiprimary.ac.ke","password":"Demo@2026"}' > /dev/null
curl -s -c "$PARENT_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"njeri.kamau@example.com","password":"Demo@2026"}' > /dev/null

ADMIN_ID=$(curl -s -b "$ADMIN_JAR" "$BASE/auth/me" | jq -r .user.id)

echo "== Head teacher can now be assigned to teach =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/classes/assign-teacher" -H 'Content-Type: application/json' \
  -d "{\"teacherId\":\"$ADMIN_ID\",\"classId\":1,\"subjectId\":1}")
check "admin assigns head teacher to teach Math in Grade 5 Green" 201 "$CODE"

curl -s -b "$ADMIN_JAR" "$BASE/classes/mine" -o /tmp/htmine.json
HT_CLASS_COUNT=$(jq '.classes | length' /tmp/htmine.json)
check "head teacher now sees own classes via /classes/mine" "1" "$HT_CLASS_COUNT"

curl -s -b "$ADMIN_JAR" "$BASE/classes/teachers" -o /tmp/htteachers.json
HT_IN_LIST=$(jq --arg id "$ADMIN_ID" '[.teachers[] | select(.id==$id)] | length' /tmp/htteachers.json)
check "head teacher appears in the assignable-teachers list" "1" "$HT_IN_LIST"

echo "== Head teacher's teaching actions are properly scoped (not a free pass) =="
CODE=$(curl -s -o /tmp/htassess.json -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/assessments" -H 'Content-Type: application/json' \
  -d '{"classId":1,"subjectId":1,"termId":1,"name":"HT Test Assessment","maxMarks":100}')
check "head teacher creates an assessment for a subject they're assigned to" 201 "$CODE"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/assessments" -H 'Content-Type: application/json' \
  -d '{"classId":2,"subjectId":3,"termId":1,"name":"Should Fail","maxMarks":100}')
check "head teacher blocked from an assessment for a subject NOT assigned to them" 403 "$CODE"

echo "== Head teacher's existing UNRESTRICTED admin powers are preserved =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/students" -H 'Content-Type: application/json' \
  -d '{"admissionNumber":"GPS-2026-0999","fullName":"HT Registered Learner","birthCertificateNo":"BC-TEST-0999","classId":2}')
check "head teacher still registers a student into ANY class (not just their own)" 201 "$CODE"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/announcements" -H 'Content-Type: application/json' \
  -d '{"type":"announcement","title":"School-wide test","body":"Testing unrestricted posting."}')
check "head teacher still posts school-wide (unscoped) announcements" 201 "$CODE"

echo "== Pre-existing bug fix: senior teacher can list assessments =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$SENIOR_JAR" "$BASE/assessments")
check "senior teacher can list assessments (was silently broken before)" 200 "$CODE"

echo "== Finance can now load students =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$FINANCE_JAR" "$BASE/students?classId=1")
check "finance staff can load students by class (was broken)" 200 "$CODE"

echo "== Reset password =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/users/$ADMIN_ID/reset-password" -H 'Content-Type: application/json' -d '{"newPassword":"Whatever123"}')
check "admin resets own password via the endpoint" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"grace.wanjiru@githuraiprimary.ac.ke","password":"Whatever123"}')
check "can log in with the NEW reset password (proves reset actually took effect)" 200 "$CODE"
# restore the standard demo password so every other test script's hardcoded login keeps working
curl -s -b "$ADMIN_JAR" -X POST "$BASE/users/$ADMIN_ID/reset-password" -H 'Content-Type: application/json' -d '{"newPassword":"Demo@2026"}' > /dev/null
curl -s -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"grace.wanjiru@githuraiprimary.ac.ke","password":"Demo@2026"}' -c "$ADMIN_JAR" > /dev/null

echo "== Delete users =="
CODE=$(curl -s -o /tmp/throwaway.json -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/users" -H 'Content-Type: application/json' \
  -d '{"fullName":"Throwaway Account","email":"throwaway.delete.test@example.com","role":"teacher","password":"Throwaway123"}')
THROWAWAY_ID=$(jq -r '.user.id' /tmp/throwaway.json)
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X DELETE "$BASE/users/$THROWAWAY_ID")
check "admin deletes a fresh account with zero activity" 200 "$CODE"

CODE=$(curl -s -o /tmp/delfail.json -w "%{http_code}" -b "$ADMIN_JAR" -X DELETE "$BASE/users/$(curl -s -b "$TEACHER_JAR" "$BASE/auth/me" | jq -r .user.id)")
check "admin blocked from hard-deleting a teacher with real activity" 409 "$CODE"
DEL_CODE=$(jq -r '.error.code' /tmp/delfail.json)
check "the block gives a specific, actionable error code" "HAS_ACTIVITY" "$DEL_CODE"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X DELETE "$BASE/users/$ADMIN_ID")
check "admin cannot delete their own account" 400 "$CODE"

echo "== Finance: money in / money out / expenditure =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$FINANCE_JAR" -X POST "$BASE/finance/expenses" -H 'Content-Type: application/json' \
  -d '{"category":"Supplies","description":"Exercise books","amount":5000,"termId":1}')
check "finance records an expense" 201 "$CODE"

curl -s -b "$FINANCE_JAR" "$BASE/finance/summary?termId=1" -o /tmp/finsummary.json
MONEY_OUT=$(jq -r '.moneyOut' /tmp/finsummary.json)
check "finance summary reflects the recorded expense" "5000" "$MONEY_OUT"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$TEACHER_JAR" "$BASE/finance/summary")
check "a plain teacher is forbidden from finance data" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$PARENT_JAR" "$BASE/finance/expenses")
check "a parent is forbidden from finance data" 403 "$CODE"

echo ""
echo "================================"
echo " PASS: $PASS   FAIL: $FAIL"
echo "================================"
