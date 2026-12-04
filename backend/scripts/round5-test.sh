#!/bin/bash
# Round 5: class-teacher-only registration, unique birth certificate, unregistered-children filter,
# parent password reset (scoped), class roster CSV, results PDFs, attendance export, admin
# oversight, subject/assignment management, admissions & contact inbox.
set -uo pipefail
BASE="http://localhost:3000/api"
PASS=0; FAIL=0
curl() { command curl --connect-timeout 3 --max-time 10 "$@"; }
check() { [ "$2" = "$3" ] && { PASS=$((PASS+1)); echo "  OK   $1 (got $3)"; } || { FAIL=$((FAIL+1)); echo "  FAIL $1 (expected $2, got $3)"; }; }
login() { curl -s -c "$1" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$2\",\"password\":\"${3:-Demo@2026}\"}" > /dev/null; }
J='-H Content-Type:application/json'

ADMIN=$(mktemp); TEACHER=$(mktemp); SENIOR=$(mktemp); FIN=$(mktemp); PARENT=$(mktemp)
login $ADMIN grace.wanjiru@githuraiprimary.ac.ke; login $TEACHER otieno.odhiambo@githuraiprimary.ac.ke
login $SENIOR james.mwangi@githuraiprimary.ac.ke; login $FIN susan.kariuki@githuraiprimary.ac.ke; login $PARENT njeri.kamau@example.com

echo "== Only the class teacher registers learners; entry number is mandatory and unique =="
# Otieno = class teacher of Grade 5 Green (id 1); James = class teacher of Grade 2 Sun (id 3).
CODE=$(curl -s -o /tmp/r5s1.json -w "%{http_code}" -b $TEACHER -X POST "$BASE/students" $J \
  -d '{"admissionNumber":"GPS-R5-001","fullName":"Round Five Learner","birthCertificateNo":"BC-R5-001","classId":1}')
check "class teacher registers a learner into their own class" 201 "$CODE"
S1=$(jq -r '.student.id' /tmp/r5s1.json)
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X POST "$BASE/students" $J \
  -d '{"admissionNumber":"GPS-R5-002","fullName":"Dup Cert","birthCertificateNo":"BC-R5-001","classId":1}')
check "same birth certificate entry no. is refused (child cannot be registered twice)" 409 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X POST "$BASE/students" $J \
  -d '{"admissionNumber":"GPS-R5-001","fullName":"Dup Adm","birthCertificateNo":"BC-R5-099","classId":1}')
check "same admission number is refused" 409 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X POST "$BASE/students" $J \
  -d '{"admissionNumber":"GPS-R5-003","fullName":"No Cert","classId":1}')
check "missing birth certificate entry no. is refused" 422 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X POST "$BASE/students" $J \
  -d '{"admissionNumber":"GPS-R5-004","fullName":"Wrong Class","birthCertificateNo":"BC-R5-004","classId":3}')
check "a teacher who is NOT that class's class teacher cannot register into it" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $PARENT -X POST "$BASE/students" $J \
  -d '{"admissionNumber":"GPS-R5-005","fullName":"Parent Try","birthCertificateNo":"BC-R5-005","classId":1}')
check "a parent cannot register learners" 403 "$CODE"

echo "== Parent form only offers children without a registered parent =="
curl -s -b $TEACHER "$BASE/students?classId=1&unassignedParent=true" -o /tmp/r5un.json
check "new learner is in the not-yet-registered list" "true" "$(jq --arg id "$S1" '[.students[].id] | index($id) != null' /tmp/r5un.json)"
check "a learner who already has a parent is NOT in that list" "false" "$(jq '[.students[].full_name] | index("Amani Kamau") != null' /tmp/r5un.json)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $SENIOR -X POST "$BASE/parents/register" $J \
  -d "{\"fullName\":\"Wrong Teacher Parent\",\"email\":\"wrong.teacher@example.com\",\"phone\":\"0711000111\",\"idNumber\":\"11112222\",\"studentId\":\"$S1\",\"relationship\":\"mother\"}")
check "another class's teacher cannot register a parent for this learner" 403 "$CODE"
CODE=$(curl -s -o /tmp/r5par.json -w "%{http_code}" -b $TEACHER -X POST "$BASE/parents/register" $J \
  -d "{\"fullName\":\"R5 Parent\",\"email\":\"r5.parent@example.com\",\"phone\":\"0711000222\",\"idNumber\":\"22223333\",\"studentId\":\"$S1\",\"relationship\":\"mother\"}")
check "class teacher registers the parent" 201 "$CODE"
PID=$(jq -r '.parent.id' /tmp/r5par.json); TEMP=$(jq -r '.temporaryPassword' /tmp/r5par.json)
curl -s -b $TEACHER "$BASE/students?classId=1&unassignedParent=true" -o /tmp/r5un2.json
check "after registering the parent the learner disappears from the list" "false" "$(jq --arg id "$S1" '[.students[].id] | index($id) != null' /tmp/r5un2.json)"

echo "== Parent password reset: scoped, and the old password stops working =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/auth/login" $J -d "{\"email\":\"r5.parent@example.com\",\"password\":\"$TEMP\"}")
check "new parent can log in with the temporary password" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $SENIOR -X POST "$BASE/parents/$PID/reset-password")
check "a teacher of a different class cannot reset this parent's password" 403 "$CODE"
CODE=$(curl -s -o /tmp/r5reset.json -w "%{http_code}" -b $TEACHER -X POST "$BASE/parents/$PID/reset-password")
check "the parent's class teacher can reset it" 200 "$CODE"
TEMP2=$(jq -r '.temporaryPassword' /tmp/r5reset.json)
CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/auth/login" $J -d "{\"email\":\"r5.parent@example.com\",\"password\":\"$TEMP\"}")
check "the old password no longer works" 401 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/auth/login" $J -d "{\"email\":\"r5.parent@example.com\",\"password\":\"$TEMP2\"}")
check "the new temporary password works" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $PARENT -X POST "$BASE/parents/$PID/reset-password")
check "a parent cannot reset another parent's password" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $FIN -X POST "$BASE/parents/$PID/reset-password")
check "finance cannot reset passwords" 403 "$CODE"

echo "== Class roster / downloadable area =="
CODE=$(curl -s -o /tmp/r5roster.csv -w "%{http_code}" -b $TEACHER "$BASE/classes/1/roster/export")
check "class teacher downloads their class roster CSV" 200 "$CODE"
check "roster CSV has the parent's phone and ID number" "1" "$(grep -c '0711000222,22223333' /tmp/r5roster.csv)"
check "roster CSV never contains a password column" "0" "$(head -1 /tmp/r5roster.csv | grep -ci password)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $SENIOR "$BASE/classes/1/roster/export")
check "another class's teacher cannot download this roster" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN "$BASE/classes/1/roster")
check "admin can view any class roster" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $FIN "$BASE/classes/1/roster")
check "finance can view any class roster" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $PARENT "$BASE/classes/1/roster")
check "parent cannot view a class roster" 403 "$CODE"
curl -s -b $ADMIN "$BASE/classes" -o /tmp/r5classes.json
check "admin sees every class with its class teacher" "Otieno Odhiambo" "$(jq -r '.classes[] | select(.id==1) | .class_teacher_name' /tmp/r5classes.json)"
CODE=$(curl -s -o /tmp/r5fin.json -w "%{http_code}" -b $FIN "$BASE/students?classId=1")
check "finance lists students by class" 200 "$CODE"

echo "== Results as PDF =="
curl -s -b $PARENT "$BASE/students" -o /tmp/r5kids.json 2>/dev/null
AMANI=$(curl -s -b $TEACHER "$BASE/students?classId=1" | jq -r '.students[] | select(.full_name=="Amani Kamau") | .id')
curl -s -b $PARENT -o /tmp/r5amani.pdf -D /tmp/r5amani.h -w "" "$BASE/reports/students/$AMANI/results.pdf"
check "parent downloads own child's results PDF" "application/pdf" "$(grep -i '^content-type' /tmp/r5amani.h | tr -d '\r' | awk '{print $2}' | cut -d';' -f1)"
check "the PDF really is a PDF" "%PDF" "$(head -c 4 /tmp/r5amani.pdf)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $PARENT "$BASE/reports/students/$S1/results.pdf")
check "parent cannot download a PDF for someone else's child" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER "$BASE/reports/students/$AMANI/results.pdf")
check "class teacher downloads a learner's results PDF" 200 "$CODE"
CODE=$(curl -s -o /tmp/r5class.pdf -w "%{http_code}" -b $TEACHER "$BASE/reports/classes/1/results.pdf?termId=1")
check "class teacher downloads the whole-class results PDF" 200 "$CODE"
check "the class PDF really is a PDF" "%PDF" "$(head -c 4 /tmp/r5class.pdf)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER "$BASE/reports/classes/1/results.pdf")
check "class PDF without a term is refused" 422 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $SENIOR "$BASE/reports/classes/1/results.pdf?termId=1")
check "a teacher not assigned to the class cannot download its PDF" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $PARENT "$BASE/reports/classes/1/results.pdf?termId=1")
check "a parent cannot download a class PDF" 403 "$CODE"

echo "== Attendance by date =="
TODAY=$(date +%F)
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X POST "$BASE/attendance" $J \
  -d "{\"classId\":1,\"date\":\"$TODAY\",\"records\":[{\"studentId\":\"$AMANI\",\"status\":\"present\"}]}")
check "class teacher records attendance" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER "$BASE/attendance/class/1/date/$TODAY")
check "class teacher previews attendance for a date" 200 "$CODE"
CODE=$(curl -s -o /tmp/r5att.csv -w "%{http_code}" -b $TEACHER "$BASE/attendance/class/1/date/$TODAY/export")
check "class teacher downloads attendance CSV for a date" 200 "$CODE"
check "attendance CSV lists a recorded learner as present" "1" "$(grep -c 'Amani Kamau.*present' /tmp/r5att.csv)"
check "attendance CSV lists an unmarked learner as Not marked" "1" "$(grep -c 'Round Five Learner.*Not marked' /tmp/r5att.csv)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $SENIOR "$BASE/attendance/class/1/date/$TODAY/export")
check "an unassigned teacher cannot download this attendance" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN "$BASE/attendance/class/1/date/$TODAY/export")
check "admin can download any class's attendance" 200 "$CODE"

echo "== Admin: subjects and teacher assignments =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X POST "$BASE/classes/subjects" $J -d '{"name":"Kiswahili R5","code":"KSW5"}')
check "admin adds a subject" 201 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X POST "$BASE/classes/subjects" $J -d '{"name":"Kiswahili R5"}')
check "duplicate subject name is refused" 409 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X POST "$BASE/classes/subjects" $J -d '{"name":"Sneaky Subject"}')
check "a teacher cannot add subjects" 403 "$CODE"
curl -s -b $ADMIN "$BASE/classes/subjects" -o /tmp/r5subs.json
check "the new subject appears in the subject list" "1" "$(jq '[.subjects[] | select(.name=="Kiswahili R5")] | length' /tmp/r5subs.json)"
SUBJ=$(jq -r '.subjects[] | select(.name=="Kiswahili R5") | .id' /tmp/r5subs.json)
TID=$(curl -s -b $TEACHER "$BASE/auth/me" | jq -r .user.id); SID=$(curl -s -b $SENIOR "$BASE/auth/me" | jq -r .user.id)
curl -s -b $ADMIN -X POST "$BASE/classes/assign-teacher" $J -d "{\"teacherId\":\"$TID\",\"classId\":1,\"subjectId\":$SUBJ}" -o /tmp/r5asg.json
curl -s -b $ADMIN "$BASE/classes/assignments" -o /tmp/r5all.json
AID=$(jq -r --argjson s "$SUBJ" '.assignments[] | select(.subject_id==$s and .class_id==1) | .id' /tmp/r5all.json)
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/classes/assign-teacher/$AID" $J -d "{\"teacherId\":\"$SID\"}")
check "admin changes which teacher covers a subject in a class" 200 "$CODE"
curl -s -b $ADMIN "$BASE/classes/assignments" -o /tmp/r5all2.json
check "the change is reflected" "James Mwangi" "$(jq -r --argjson a "$AID" '.assignments[] | select(.id==$a) | .teacher_name' /tmp/r5all2.json)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X PATCH "$BASE/classes/assign-teacher/$AID" $J -d "{\"teacherId\":\"$TID\"}")
check "a teacher cannot change assignments" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X DELETE "$BASE/classes/assign-teacher/$AID")
check "admin removes a teacher from a subject and class" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X DELETE "$BASE/classes/assign-teacher/$AID")
check "removing it again reports not found" 404 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X DELETE "$BASE/classes/assign-teacher/1")
check "a teacher cannot remove assignments" 403 "$CODE"

echo "== Admissions and contact inbox =="
CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/public/admissions" $J -d '{"guardianName":"Mama Test","childName":"Baby Test","gradeApplied":"Grade 1","phone":"0722000333"}')
check "public admission enquiry is accepted" 201 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/public/contact" $J -d '{"name":"Visitor","email":"visitor@example.com","message":"Hello school office"}')
check "public contact message is accepted" 201 "$CODE"
curl -s -b $ADMIN "$BASE/inquiries/admissions" -o /tmp/r5adm.json
check "admin sees the admission enquiry" "1" "$(jq '[.enquiries[] | select(.child_name=="Baby Test")] | length' /tmp/r5adm.json)"
EID=$(jq -r '.enquiries[] | select(.child_name=="Baby Test") | .id' /tmp/r5adm.json)
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/inquiries/admissions/$EID" $J -d '{"status":"contacted"}')
check "admin marks an enquiry as contacted" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/inquiries/admissions/$EID" $J -d '{"status":"bogus"}')
check "an invalid status is refused" 422 "$CODE"
curl -s -b $ADMIN "$BASE/inquiries/contact" -o /tmp/r5con.json
check "admin sees the contact message" "1" "$(jq '[.messages[] | select(.name=="Visitor")] | length' /tmp/r5con.json)"
MID=$(jq -r '.messages[] | select(.name=="Visitor") | .id' /tmp/r5con.json)
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/inquiries/contact/$MID" $J -d '{"status":"read"}')
check "admin marks a contact message as read" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/inquiries/contact/$MID" $J -d '{"status":"contacted"}')
check "a contact message cannot take an admissions-only status" 422 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/inquiries/contact/$MID" $J -d '{"status":"closed"}')
check "admin closes a contact message" 200 "$CODE"
curl -s -b $ADMIN "$BASE/reports/summary" -o /tmp/r5sum.json
check "dashboard summary counts unanswered enquiries (1 admission still 'contacted', none new; contact closed)" "0" "$(jq .newEnquiries /tmp/r5sum.json)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER "$BASE/inquiries/admissions")
check "teachers cannot read the admissions inbox" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/inquiries/contact")
check "anonymous visitors cannot read the contact inbox" 401 "$CODE"

echo "== Correcting an entry number (admin only; stays mandatory and unique) =="
S2=$(curl -s -b $TEACHER -X POST "$BASE/students" $J -d '{"admissionNumber":"GPS-R5-EDIT","fullName":"Edit Me","birthCertificateNo":"PENDING-GPS-R5-EDIT","classId":1}' | jq -r '.student.id')
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/students/$S2" $J -d '{"birthCertificateNo":"  BC-R5-EDITED  "}')
check "admin replaces a placeholder entry number" 200 "$CODE"
GOT=$(curl -s -b $ADMIN "$BASE/students?classId=1" | jq -r '.students[] | select(.admission_number=="GPS-R5-EDIT") | .birth_certificate_no')
check "the new entry number is saved, trimmed" "BC-R5-EDITED" "$GOT"
CODE=$(curl -s -o /tmp/r5dup.json -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/students/$S2" $J -d '{"birthCertificateNo":"BC-R5-001"}')
check "an entry number already used by another learner is refused" 409 "$CODE"
check "...with a clear error code" DUPLICATE_BIRTH_CERT "$(jq -r '.error.code // .code' /tmp/r5dup.json)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/students/$S2" $J -d '{"birthCertificateNo":"   "}')
check "a blank entry number is refused" 422 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER -X PATCH "$BASE/students/$S2" $J -d '{"birthCertificateNo":"BC-R5-HACK"}')
check "a teacher cannot edit entry numbers" 403 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $FIN -X PATCH "$BASE/students/$S2" $J -d '{"birthCertificateNo":"BC-R5-HACK"}')
check "finance cannot edit entry numbers" 403 "$CODE"

echo; echo "Round 5: $PASS passed, $FAIL failed"
[ "$FAIL" = "0" ]
