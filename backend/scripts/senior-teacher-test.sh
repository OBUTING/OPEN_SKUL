#!/bin/bash
set -uo pipefail
BASE="http://localhost:3000/api"
PASS=0; FAIL=0
curl() { command curl --connect-timeout 3 --max-time 8 "$@"; }
check() { [ "$2" = "$3" ] && { PASS=$((PASS+1)); echo "  OK   $1 (got $3)"; } || { FAIL=$((FAIL+1)); echo "  FAIL $1 (expected $2, got $3)"; }; }

ADMIN_JAR=$(mktemp); TEACHER_JAR=$(mktemp); SENIOR_JAR=$(mktemp); PARENT_JAR=$(mktemp)
curl -s -c "$ADMIN_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"grace.wanjiru@githuraiprimary.ac.ke","password":"Demo@2026"}' > /dev/null
curl -s -c "$TEACHER_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"otieno.odhiambo@githuraiprimary.ac.ke","password":"Demo@2026"}' > /dev/null
curl -s -c "$SENIOR_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"james.mwangi@githuraiprimary.ac.ke","password":"Demo@2026"}' > /dev/null
curl -s -c "$PARENT_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"njeri.kamau@example.com","password":"Demo@2026"}' > /dev/null

echo "== Timetable ownership moved to senior teacher =="
curl -s -b "$SENIOR_JAR" "$BASE/auth/me" -o /tmp/sme.json
SENIOR_ID=$(jq -r '.user.id' /tmp/sme.json)

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/timetable" -H 'Content-Type: application/json' \
  -d "{\"teacherId\":\"$SENIOR_ID\",\"classId\":3,\"subjectId\":2,\"dayOfWeek\":2,\"startTime\":\"09:00\",\"endTime\":\"09:40\"}")
check "head teacher can no longer create timetable slots" 403 "$CODE"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" "$BASE/timetable")
check "head teacher can still VIEW the full timetable" 200 "$CODE"

CODE=$(curl -s -o /tmp/slot.json -w "%{http_code}" -b "$SENIOR_JAR" -X POST "$BASE/timetable" -H 'Content-Type: application/json' \
  -d "{\"teacherId\":\"$SENIOR_ID\",\"classId\":3,\"subjectId\":2,\"dayOfWeek\":2,\"startTime\":\"09:00\",\"endTime\":\"09:40\"}")
check "senior teacher creates a timetable slot" 201 "$CODE"
SLOT_ID=$(jq -r '.id' /tmp/slot.json)

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$SENIOR_JAR" -X DELETE "$BASE/timetable/$SLOT_ID")
check "senior teacher removes a timetable slot" 200 "$CODE"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/timetable" -H 'Content-Type: application/json' \
  -d "{\"teacherId\":\"$SENIOR_ID\",\"classId\":3,\"subjectId\":2,\"dayOfWeek\":2,\"startTime\":\"09:00\",\"endTime\":\"09:40\"}")
check "a plain teacher cannot create timetable slots either" 403 "$CODE"

echo "== Senior teacher retains all regular teacher capabilities =="
curl -s -b "$SENIOR_JAR" "$BASE/classes/mine" -o /tmp/smine.json
SENIOR_CLASS_COUNT=$(jq '.classes | length' /tmp/smine.json)
check "senior teacher sees their own assigned class(es)" "1" "$SENIOR_CLASS_COUNT"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$SENIOR_JAR" -X POST "$BASE/students" -H 'Content-Type: application/json' \
  -d '{"admissionNumber":"GPS-2026-0900","fullName":"Senior Test Learner","birthCertificateNo":"BC-TEST-0900","classId":3}')
check "senior teacher can register a student in their own class" 201 "$CODE"

echo "== Class teacher / subject teacher assignment =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X PATCH "$BASE/classes/2/class-teacher" -H 'Content-Type: application/json' \
  -d '{"teacherId":"'"$SENIOR_ID"'"}')
check "admin sets a class teacher for an existing class" 200 "$CODE"

curl -s -b "$ADMIN_JAR" "$BASE/classes" -o /tmp/classes_after.json
NEW_CT=$(jq -r '.classes[] | select(.id==2) | .class_teacher_name' /tmp/classes_after.json)
check "class teacher change is reflected in the class list" "James Mwangi" "$NEW_CT"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/classes/assign-teacher" -H 'Content-Type: application/json' \
  -d '{"teacherId":"'"$(curl -s -b "$TEACHER_JAR" "$BASE/auth/me" | jq -r .user.id)"'","classId":3,"subjectId":1}')
check "admin assigns a teacher as an assisting/partner teacher in another class" 201 "$CODE"

curl -s -b "$ADMIN_JAR" "$BASE/classes/assignments" -o /tmp/allassign.json
ASSIGN_COUNT=$(jq '.assignments | length' /tmp/allassign.json)
echo "  total subject-teacher assignments school-wide: $ASSIGN_COUNT"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$SENIOR_JAR" "$BASE/classes/teachers")
check "senior teacher can list teachers for scheduling" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$TEACHER_JAR" "$BASE/classes/teachers")
check "a plain teacher cannot (narrow endpoint, senior teacher + admin only)" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$PARENT_JAR" "$BASE/classes/assignments")
check "parent forbidden from the assignments overview" 403 "$CODE"

echo ""
echo "================================"
echo " PASS: $PASS   FAIL: $FAIL"
echo "================================"
