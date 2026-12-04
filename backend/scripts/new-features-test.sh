#!/bin/bash
set -uo pipefail
BASE="http://localhost:3000/api"
PASS=0; FAIL=0
curl() { command curl --connect-timeout 3 --max-time 8 "$@"; }
check() { [ "$2" = "$3" ] && { PASS=$((PASS+1)); echo "  OK   $1 (got $3)"; } || { FAIL=$((FAIL+1)); echo "  FAIL $1 (expected $2, got $3)"; }; }

ADMIN_JAR=$(mktemp); TEACHER_JAR=$(mktemp); PARENT_JAR=$(mktemp)
curl -s -c "$ADMIN_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"grace.wanjiru@githuraiprimary.ac.ke","password":"Demo@2026"}' > /dev/null
curl -s -c "$TEACHER_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"otieno.odhiambo@githuraiprimary.ac.ke","password":"Demo@2026"}' > /dev/null
curl -s -c "$PARENT_JAR" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d '{"email":"njeri.kamau@example.com","password":"Demo@2026"}' > /dev/null

echo "== Head teacher adds a new teacher =="
CODE=$(curl -s -o /tmp/nt.json -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/users" -H 'Content-Type: application/json' \
  -d '{"fullName":"Faith Njoroge","email":"faith.njoroge@githuraiprimary.ac.ke","role":"teacher","password":"Teacher123A"}')
check "admin creates new teacher" 201 "$CODE"

echo "== Teacher registers a student in their own class =="
CODE=$(curl -s -o /tmp/ns.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/students" -H 'Content-Type: application/json' \
  -d '{"admissionNumber":"GPS-2026-0777","fullName":"Wanjiku Test Learner","classId":1,"gender":"female"}')
check "teacher registers student in own class" 201 "$CODE"
NEW_STUDENT_ID=$(jq -r '.student.id' /tmp/ns.json)

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/students" -H 'Content-Type: application/json' \
  -d '{"admissionNumber":"GPS-2026-0778","fullName":"Should Fail","classId":3}')
check "teacher blocked from registering into unassigned class" 403 "$CODE"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$PARENT_JAR" -X POST "$BASE/students" -H 'Content-Type: application/json' \
  -d '{"admissionNumber":"GPS-2026-0779","fullName":"Should Fail","classId":1}')
check "parent forbidden from registering students" 403 "$CODE"

echo "== Teacher registers a parent/guardian, collecting email + phone =="
CODE=$(curl -s -o /tmp/np.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/parents/register" -H 'Content-Type: application/json' \
  -d "{\"fullName\":\"Wanjiku Guardian\",\"email\":\"wanjiku.guardian.test@example.com\",\"phone\":\"0722334455\",\"studentId\":\"$NEW_STUDENT_ID\",\"relationship\":\"mother\"}")
check "teacher registers new parent for their student" 201 "$CODE"
TEMP_PW=$(jq -r '.temporaryPassword' /tmp/np.json)
[ "$TEMP_PW" != "null" ] && [ -n "$TEMP_PW" ] && { PASS=$((PASS+1)); echo "  OK   temporary password returned ($TEMP_PW)"; } || { FAIL=$((FAIL+1)); echo "  FAIL no temporary password returned"; }

echo "== New parent account can actually log in with that temp password =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -c /tmp/np_cookies.txt -X POST "$BASE/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"wanjiku.guardian.test@example.com\",\"password\":\"$TEMP_PW\"}")
check "new parent logs in with temp password" 200 "$CODE"

curl -s -b /tmp/np_cookies.txt "$BASE/students/my-children" -o /tmp/nc.json
CHILD_NAME=$(jq -r '.students[0].full_name' /tmp/nc.json)
check "new parent sees their newly-registered child" "Wanjiku Test Learner" "$CHILD_NAME"

echo "== Registering a second child under the SAME email links, doesn't duplicate the account =="
CODE=$(curl -s -o /tmp/np2.json -w "%{http_code}" -b "$TEACHER_JAR" -X POST "$BASE/parents/register" -H 'Content-Type: application/json' \
  -d "{\"fullName\":\"Wanjiku Guardian\",\"email\":\"wanjiku.guardian.test@example.com\",\"phone\":\"0722334455\",\"studentId\":\"$(jq -r '.student.id' /tmp/ns.json)\",\"relationship\":\"mother\"}")
SECOND_TEMP_PW=$(jq -r '.temporaryPassword' /tmp/np2.json)
check "re-registering same email returns no new temp password (links existing account)" "null" "$SECOND_TEMP_PW"

echo "== Timetable =="
curl -s -b "$TEACHER_JAR" "$BASE/timetable/mine" -o /tmp/tt.json
SLOT_COUNT=$(jq '.slots | length' /tmp/tt.json)
check "teacher has seeded timetable slots" "9" "$SLOT_COUNT"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$PARENT_JAR" "$BASE/timetable/mine")
check "parent forbidden from teacher timetable endpoint" 403 "$CODE"

CODE=$(curl -s -o /tmp/tslot.json -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/timetable" -H 'Content-Type: application/json' \
  -d '{"teacherId":"'"$(curl -s -b "$TEACHER_JAR" "$BASE/auth/me" | jq -r .user.id)"'","classId":1,"subjectId":1,"dayOfWeek":2,"startTime":"11:00","endTime":"11:40"}')
check "admin adds a new timetable slot" 201 "$CODE"

CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_JAR" -X POST "$BASE/timetable" -H 'Content-Type: application/json' \
  -d '{"teacherId":"'"$(curl -s -b "$TEACHER_JAR" "$BASE/auth/me" | jq -r .user.id)"'","classId":3,"subjectId":1,"dayOfWeek":2,"startTime":"11:00","endTime":"11:40"}')
check "cannot schedule a slot for a class/subject the teacher isn't assigned to" 422 "$CODE"

echo ""
echo "================================"
echo " PASS: $PASS   FAIL: $FAIL"
echo "================================"
