#!/bin/bash
# Round 7: admins (head / deputy / super admin) admit and register learners into any class,
# register their parents, and admit applicants straight from the admissions inbox.
set -uo pipefail
BASE="http://localhost:3000/api"
PASS=0; FAIL=0
curl() { command curl --connect-timeout 3 --max-time 10 "$@"; }
check() { [ "$2" = "$3" ] && { PASS=$((PASS+1)); echo "  OK   $1 (got $3)"; } || { FAIL=$((FAIL+1)); echo "  FAIL $1 (expected $2, got $3)"; }; }
login() { curl -s -c "$1" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$2\",\"password\":\"${3:-Demo@2026}\"}" > /dev/null; }
J='-H Content-Type:application/json'
post() { curl -s -o "$3" -w "%{http_code}" -b "$1" -X POST "$BASE/$2" $J -d "$4"; }

ADMIN=$(mktemp); TEACHER=$(mktemp); FIN=$(mktemp); PARENT=$(mktemp)
login $ADMIN grace.wanjiru@githuraiprimary.ac.ke; login $TEACHER otieno.odhiambo@githuraiprimary.ac.ke
login $FIN susan.kariuki@githuraiprimary.ac.ke; login $PARENT njeri.kamau@example.com

echo "== Admin registers learners into any class =="
# Grade 6 Blue (id 2) and Grade 2 Sun (id 3) are NOT Otieno's class; the head teacher is nobody's class teacher.
CODE=$(post $ADMIN students /tmp/r7a.json '{"admissionNumber":"GPS-R7-001","fullName":"Admin Registered One","birthCertificateNo":"BC-R7-001","classId":2}')
check "head teacher registers a learner into Grade 6 Blue" 201 "$CODE"
A1=$(jq -r '.student.id' /tmp/r7a.json); check "the learner is placed in that class" 2 "$(jq -r '.student.class_id' /tmp/r7a.json)"
CODE=$(post $ADMIN students /dev/null '{"admissionNumber":"GPS-R7-002","fullName":"Admin Registered Two","birthCertificateNo":"BC-R7-002","classId":3}')
check "...and into Grade 2 Sun (a different class)" 201 "$CODE"
CODE=$(post $ADMIN students /dev/null '{"admissionNumber":"GPS-R7-003","fullName":"No Class","birthCertificateNo":"BC-R7-003"}')
check "a learner must be placed in a class (admins too)" 422 "$CODE"
CODE=$(post $ADMIN students /dev/null '{"admissionNumber":"GPS-R7-004","fullName":"Ghost Class","birthCertificateNo":"BC-R7-004","classId":9999}')
check "a class that does not exist is refused" 422 "$CODE"
CODE=$(post $ADMIN students /dev/null '{"admissionNumber":"GPS-R7-005","fullName":"Same Cert","birthCertificateNo":"BC-R7-001","classId":2}')
check "admins cannot register the same child twice (duplicate entry no.)" 409 "$CODE"
CODE=$(post $ADMIN students /dev/null '{"admissionNumber":"GPS-R7-001","fullName":"Same Adm","birthCertificateNo":"BC-R7-099","classId":2}')
check "...or reuse an admission number" 409 "$CODE"
CODE=$(post $TEACHER students /dev/null '{"admissionNumber":"GPS-R7-006","fullName":"Wrong Class","birthCertificateNo":"BC-R7-006","classId":2}')
check "a class teacher still cannot register into another teacher's class" 403 "$CODE"
CODE=$(post $FIN students /dev/null '{"admissionNumber":"GPS-R7-007","fullName":"Finance Try","birthCertificateNo":"BC-R7-007","classId":2}')
check "finance cannot register learners" 403 "$CODE"
CODE=$(post $PARENT students /dev/null '{"admissionNumber":"GPS-R7-008","fullName":"Parent Try","birthCertificateNo":"BC-R7-008","classId":2}')
check "a parent cannot register learners" 403 "$CODE"

echo "== Admin registers the parent, across classes =="
check "new learner is in the 'no parent yet' list" true "$(curl -s -b $ADMIN "$BASE/students?classId=2&unassignedParent=true" | jq --arg id "$A1" '[.students[].id] | index($id) != null')"
CODE=$(post $ADMIN parents/register /tmp/r7p.json "{\"fullName\":\"R7 Parent\",\"email\":\"r7.parent@example.com\",\"phone\":\"0712000111\",\"idNumber\":\"22334455\",\"studentId\":\"$A1\",\"relationship\":\"mother\"}")
check "admin registers a parent for a learner in another teacher's class" 201 "$CODE"
check "a temporary password is issued" true "$(jq '.temporaryPassword != null' /tmp/r7p.json)"
check "the learner leaves the 'no parent yet' list" false "$(curl -s -b $ADMIN "$BASE/students?classId=2&unassignedParent=true" | jq --arg id "$A1" '[.students[].id] | index($id) != null')"
CODE=$(post $TEACHER parents/register /dev/null "{\"fullName\":\"Sneaky\",\"email\":\"sneaky@example.com\",\"phone\":\"0712345678\",\"studentId\":\"$A1\"}")
check "a subject teacher (not the class teacher) cannot register that learner's parent" 403 "$CODE"

echo "== Admitting applicants from the admissions inbox =="
for n in 1 2 3; do curl -s -o /dev/null -X POST "$BASE/public/admissions" $J -d "{\"guardianName\":\"R7 Guardian $n\",\"childName\":\"R7 Applicant $n\",\"gradeApplied\":\"Grade 5\",\"phone\":\"07990000$n\"}"; done
ENQ=$(curl -s -b $ADMIN "$BASE/inquiries/admissions" | jq -r '[.enquiries[] | select(.child_name|startswith("R7 Applicant"))] | sort_by(.child_name) | map(.id) | join(" ")')
E1=$(echo $ENQ | cut -d' ' -f1); E2=$(echo $ENQ | cut -d' ' -f2); E3=$(echo $ENQ | cut -d' ' -f3)
check "three applications are waiting in the inbox" 3 "$(echo $ENQ | wc -w)"
CODE=$(post $ADMIN students /tmp/r7e1.json "{\"admissionNumber\":\"GPS-R7-101\",\"fullName\":\"R7 Applicant 1\",\"birthCertificateNo\":\"BC-R7-101\",\"classId\":1,\"admissionEnquiryId\":\"$E1\"}")
check "admin admits an applicant (registers them into Grade 5 Green)" 201 "$CODE"
S1=$(jq -r '.student.id' /tmp/r7e1.json)
Q=$(curl -s -b $ADMIN "$BASE/inquiries/admissions" | jq --arg id "$E1" '.enquiries[] | select(.id==$id)')
check "the application is now 'admitted'" admitted "$(echo "$Q" | jq -r '.status')"
check "...linked to the learner it became" "$S1" "$(echo "$Q" | jq -r '.student_id')"
check "...showing the learner's admission number" GPS-R7-101 "$(echo "$Q" | jq -r '.student_admission_number')"
check "...and the class" "Grade 5 Green" "$(echo "$Q" | jq -r '.student_class_name')"
check "who admitted them is recorded" true "$(echo "$Q" | jq '.admitted_by != null and .admitted_at != null')"
CODE=$(post $ADMIN students /dev/null "{\"admissionNumber\":\"GPS-R7-102\",\"fullName\":\"Double Admit\",\"birthCertificateNo\":\"BC-R7-102\",\"classId\":1,\"admissionEnquiryId\":\"$E1\"}")
check "the same applicant cannot be admitted twice" 409 "$CODE"
check "...and no second learner was created" 0 "$(curl -s -b $ADMIN "$BASE/students?classId=1" | jq '[.students[] | select(.admission_number=="GPS-R7-102")] | length')"
CODE=$(post $ADMIN students /dev/null "{\"admissionNumber\":\"GPS-R7-103\",\"fullName\":\"Dup Cert Admit\",\"birthCertificateNo\":\"BC-R7-101\",\"classId\":1,\"admissionEnquiryId\":\"$E2\"}")
check "admitting with an entry number already in use is refused" 409 "$CODE"
check "...and the application stays open (nothing half-done)" new "$(curl -s -b $ADMIN "$BASE/inquiries/admissions" | jq -r --arg id "$E2" '.enquiries[] | select(.id==$id) | .status')"
CODE=$(post $ADMIN students /dev/null '{"admissionNumber":"GPS-R7-104","fullName":"No Such App","birthCertificateNo":"BC-R7-104","classId":1,"admissionEnquiryId":"00000000-0000-4000-8000-000000000000"}')
check "an application that does not exist is refused" 404 "$CODE"
CODE=$(post $ADMIN students /dev/null '{"admissionNumber":"GPS-R7-105","fullName":"Bad Id","birthCertificateNo":"BC-R7-105","classId":1,"admissionEnquiryId":"not-a-uuid"}')
check "a malformed application id is refused" 422 "$CODE"
CODE=$(post $TEACHER students /dev/null "{\"admissionNumber\":\"GPS-R7-106\",\"fullName\":\"Teacher Admit\",\"birthCertificateNo\":\"BC-R7-106\",\"classId\":1,\"admissionEnquiryId\":\"$E3\"}")
check "a class teacher cannot admit applicants (even into their own class)" 403 "$CODE"
check "...and the application is untouched" new "$(curl -s -b $ADMIN "$BASE/inquiries/admissions" | jq -r --arg id "$E3" '.enquiries[] | select(.id==$id) | .status')"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/inquiries/admissions/$E1" $J -d '{"status":"new"}')
check "an admitted application's status can no longer be changed" 409 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/inquiries/admissions/$E3" $J -d '{"status":"admitted"}')
check "'admitted' cannot be set by hand — only by admitting a learner" 422 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $ADMIN -X PATCH "$BASE/inquiries/admissions/$E3" $J -d '{"status":"contacted"}')
check "other statuses still work on open applications" 200 "$CODE"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -b $TEACHER "$BASE/inquiries/admissions")
check "teachers still cannot read the admissions inbox" 403 "$CODE"
check "the dashboard 'new applications' count still ignores admitted ones" true "$(curl -s -b $ADMIN "$BASE/reports/summary" | jq '.newEnquiries >= 1')"

echo "== Admitted learner flows into the rest of the system =="
check "the admitted learner appears in their class roster" true "$(curl -s -b $ADMIN "$BASE/classes/1/roster" | jq --arg id "$S1" '[.roster[].student_id] | index($id) != null')"
check "the class teacher sees the admitted learner in their class" true "$(curl -s -b $TEACHER "$BASE/students?classId=1" | jq --arg id "$S1" '[.students[].id] | index($id) != null')"
curl -s -b $ADMIN "$BASE/exports/workbook?sections=enquiries" -o /tmp/r7enq.xlsx
check "the enquiries export records who each applicant became" true "$(cd /tmp && rm -rf r7x && mkdir r7x && cd r7x && unzip -q ../r7enq.xlsx && grep -rl 'GPS-R7-101' . | head -1 | grep -q . && echo true || echo false)"
check "admitting is audit-logged" true "$(curl -s -b $ADMIN "$BASE/audit-logs?limit=200" | jq '[.logs[]? // .entries[]? // .auditLogs[]? | select(.action=="student.admit")] | length > 0' 2>/dev/null || echo false)"

echo; echo "Round 7: $PASS passed, $FAIL failed"
[ "$FAIL" = "0" ]
