#!/bin/bash
# Round 8: bulk import of learners + parents (admin only) — checks, safety, siblings, re-runs, volume.
set -uo pipefail
BASE="http://localhost:3000/api"
PASS=0; FAIL=0
curl() { command curl --connect-timeout 3 --max-time 60 "$@"; }
check() { [ "$2" = "$3" ] && { PASS=$((PASS+1)); echo "  OK   $1 (got $3)"; } || { FAIL=$((FAIL+1)); echo "  FAIL $1 (expected $2, got $3)"; }; }
login() { curl -s -c "$1" -X POST "$BASE/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$2\",\"password\":\"${3:-Demo@2026}\"}" > /dev/null; }
J='-H Content-Type:application/json'
# imp <cookie> <preview|""> <csv file> <createMissingClasses true|false> <out file>  -> http code
imp() { jq -Rs --argjson c "$4" '{text:., createMissingClasses:$c}' "$3" | curl -s -o "$5" -w "%{http_code}" -b "$1" -X POST "$BASE/import/students${2:+/$2}" $J --data-binary @-; }
students_count() { curl -s -b "$1" "$BASE/students" | jq '.students | length'; }

ADMIN=$(mktemp); TEACHER=$(mktemp); FIN=$(mktemp); PARENT=$(mktemp); NONE=$(mktemp)
login $ADMIN grace.wanjiru@githuraiprimary.ac.ke; login $TEACHER otieno.odhiambo@githuraiprimary.ac.ke
login $FIN susan.kariuki@githuraiprimary.ac.ke; login $PARENT njeri.kamau@example.com

echo "== Who may import =="
check "admin downloads the sample file" 200 "$(curl -s -o /tmp/r8t.csv -w '%{http_code}' -b $ADMIN $BASE/import/students/template)"
check "...it has the expected headings" true "$(grep -q 'Pupil Full Name' /tmp/r8t.csv && grep -q 'Birth Certificate Number' /tmp/r8t.csv && echo true || echo false)"
check "teacher cannot download the template" 403 "$(curl -s -o /dev/null -w '%{http_code}' -b $TEACHER $BASE/import/students/template)"
check "finance cannot import" 403 "$(curl -s -o /dev/null -w '%{http_code}' -b $FIN -X POST $BASE/import/students/preview $J -d '{"text":"x"}')"
check "a parent cannot import" 403 "$(curl -s -o /dev/null -w '%{http_code}' -b $PARENT -X POST $BASE/import/students $J -d '{"text":"x"}')"
check "a signed-out visitor cannot import" 401 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/import/students $J -d '{"text":"x"}')"
printf 'Pupil Full Name,Grade,Admission Number,Birth Certificate Number\nA,Grade 6 Blue,X1,C1\n' > /tmp/r8tc.csv
check "a class teacher cannot import (even into their own class)" 403 "$(imp $TEACHER '' /tmp/r8tc.csv true /dev/null)"

echo "== The check (preview) reads everything and saves nothing =="
cat > /tmp/r8a.csv <<'CSV'
Pupil Full Name,Gender,Grade,Admission Number,Birth Certificate Number,Date of Birth,Parent/Guardian Name,Parent Email,Parent ID Number,Parent Phone Number,Relationship to Pupil
R8 Alpha One,Female,Grade 6 Blue,GPS/R8/001,R8CERT001,14/03/2016,R8 Parent Aunt,r8.aunt@example.com,23456789,712345678,Aunt
R8 Beta Two,Male,grade 7  blue,GPS/R8/002,R8CERT002,02/09/2014,R8 Parent Aunt,r8.aunt@example.com,23456789,+254 712 345 678,Aunt
R8 Gamma Three,Male,Grade 6 Blue,GPS/R8/003,R8CERT003,31/02/2015,R8 Parent Bad,r8.bad@example.com,,0712345679,Mother
R8 Delta Four,Female,Grade 6 Blue,GPS/R8/001,R8CERT004,01/01/2015,R8 Parent Dup,r8.dup@example.com,,0712345680,Mother
R8 Epsilon Five,Female,Grade 6 Blue,GPS/R8/005,R8CERT005,05/05/2015,Staff Clash,otieno.odhiambo@githuraiprimary.ac.ke,,0712345681,Mother
R8 Zeta Six,Male,Grade 6 Blue,GPS/R8/006,R8CERT006,,,,,,
Amani Kamau,Female,Grade 5 Green,GPS-2021-0342,BC-DEMO-0001,,,,,,
Brian Impostor,Female,Grade 5 Green,GPS-2021-0288,R8CERT008,,,,,,
R8 Theta Eight,Female,Grade 6 Blue,GPS/R8/009,R8CERT009,01/01/2015,R8 Parent Phone,r8.phone@example.com,,07123,Mother
R8 Iota Nine,Female,Grade 6 Blue,GPS/R8/010,R8CERT010,01/01/2015,R8 Rel,r8.rel@example.com,,0712345682,Cousin
CSV
BEFORE=$(students_count $ADMIN)
check "preview works (classes may be created)" 200 "$(imp $ADMIN preview /tmp/r8a.csv true /tmp/r8p.json)"
check "10 rows read" 10 "$(jq .summary.rows /tmp/r8p.json)"
check "4 new learners (incl. the one in a class that will be created)" 4 "$(jq .summary.newLearners /tmp/r8p.json)"
check "1 already registered (same admission no. AND entry no. as a demo learner)" 1 "$(jq .summary.alreadyRegistered /tmp/r8p.json)"
check "5 rows need fixing" 5 "$(jq .summary.needFixing /tmp/r8p.json)"
check "2 new parent accounts (the aunt is shared by two children)" 2 "$(jq .summary.newParents /tmp/r8p.json)"
check "1 learner has no parent in the file" 1 "$(jq .summary.learnersWithoutParent /tmp/r8p.json)"
check "the class to be created is named properly" "Grade 7 Blue" "$(jq -r '.summary.classesToCreate | join(",")' /tmp/r8p.json)"
check "impossible date (31/02) is caught" true "$(jq '[.problems[] | select(.admissionNumber=="GPS/R8/003") | .problems[]] | any(test("not a real date"))' /tmp/r8p.json)"
check "an admission number repeated inside the file is caught" true "$(jq '[.problems[] | select(.row==5) | .problems[]] | any(test("already used on row 2"))' /tmp/r8p.json)"
check "a parent email that belongs to a teacher is refused" true "$(jq '[.problems[] | .problems[]] | any(test("teacher account, not a parent"))' /tmp/r8p.json)"
check "an existing admission number with a different entry no. is refused" true "$(jq '[.problems[] | .problems[]] | any(test("already belongs to a different learner"))' /tmp/r8p.json)"
check "a too-short phone number is caught" true "$(jq '[.problems[] | .problems[]] | any(test("Kenyan mobile"))' /tmp/r8p.json)"
check "an unknown relationship only warns (saved as 'other')" true "$(jq '[.warnings[] | .warnings[]] | any(test("saved as \"other\""))' /tmp/r8p.json)"
check "preview saved nothing" "$BEFORE" "$(students_count $ADMIN)"
check "without 'create classes', the missing class is reported and that row is held back" "Grade 7 Blue" "$(imp $ADMIN preview /tmp/r8a.csv false /tmp/r8p2.json >/dev/null; jq -r '.summary.classesMissing | join(",")' /tmp/r8p2.json)"
check "...so only 3 rows would be added" 3 "$(jq .summary.newLearners /tmp/r8p2.json)"

echo "== Pasted-from-Excel (tab) and other layouts =="
printf 'Name\tClass\tAdmission No\tBirth Certificate Entry No\nR8 Tab One\tGrade 6 Blue\tGPS/R8/101\tR8CERT101\n' > /tmp/r8tab.csv
check "tab-separated text with different heading names is understood" 1 "$(imp $ADMIN preview /tmp/r8tab.csv false /tmp/r8o.json >/dev/null; jq .summary.newLearners /tmp/r8o.json)"
printf 'Name;Class;Admission No;Birth Certificate Entry No\nR8 Semi One;Grade 6 Blue;GPS/R8/102;R8CERT102\n' > /tmp/r8semi.csv
check "semicolon-separated text too" 1 "$(imp $ADMIN preview /tmp/r8semi.csv false /tmp/r8o.json >/dev/null; jq .summary.newLearners /tmp/r8o.json)"
printf 'Name,Class\nA,B\n' > /tmp/r8bad.csv
check "a file missing required headings is refused with a clear message" 422 "$(imp $ADMIN preview /tmp/r8bad.csv true /tmp/r8o.json)"
check "...naming what is missing" true "$(jq -r '.error.message' /tmp/r8o.json | grep -q 'Admission Number' && echo true || echo false)"
check "empty input is refused" 422 "$(curl -s -o /dev/null -w '%{http_code}' -b $ADMIN -X POST $BASE/import/students $J -d '{"text":"   "}')"

echo "== The import: saves the good rows, skips the bad, all in one go =="
check "import succeeds" 201 "$(imp $ADMIN '' /tmp/r8a.csv true /tmp/r8i.json)"
check "4 learners saved" 4 "$(jq .saved /tmp/r8i.json)"
check "2 new parent accounts" 2 "$(jq .newParents /tmp/r8i.json)"
check "the new class was created" "Grade 7 Blue" "$(jq -r '.createdClasses | join(",")' /tmp/r8i.json)"
check "5 problem rows were skipped and reported" 5 "$(jq '.skipped | length' /tmp/r8i.json)"
check "one login per NEW parent (the shared aunt gets one)" 2 "$(jq '.credentials | length' /tmp/r8i.json)"
check "the sheet lists both children against the aunt" true "$(jq -r '.credentials[] | select(.email=="r8.aunt@example.com") | .children' /tmp/r8i.json | grep -q 'R8 Alpha One' && jq -r '.credentials[] | select(.email=="r8.aunt@example.com") | .children' /tmp/r8i.json | grep -q 'R8 Beta Two' && echo true || echo false)"
check "the real learners went in, the skipped ones did not" "2,0" "$(curl -s -b $ADMIN $BASE/students | jq -r '[([.students[] | select(.full_name|startswith("R8 Alpha") or startswith("R8 Beta"))] | length), ([.students[] | select(.admission_number=="GPS/R8/003" or .admission_number=="GPS/R8/009")] | length)] | join(",")')"
check "the new class has grade level 'Grade 7' and the learner is in it" "Grade 7" "$(curl -s -b $ADMIN $BASE/students | jq -r '.students[] | select(.admission_number=="GPS/R8/002") | .grade_level')"
PW=$(jq -r '.credentials[] | select(.email=="r8.aunt@example.com") | .temporaryPassword' /tmp/r8i.json)
check "the aunt can sign in with her temporary password" 200 "$(curl -s -o /tmp/r8l.json -w '%{http_code}' -c $PARENT -X POST $BASE/auth/login $J -d "{\"email\":\"r8.aunt@example.com\",\"password\":\"$PW\"}")"
check "...and is made to choose a new one" true "$(jq .user.mustChangePassword /tmp/r8l.json)"
check "she sees both children, in two different classes, as their aunt" "2|aunt" "$(curl -s -b $PARENT $BASE/students/my-children | jq -r '"\(.students | map(.class_name) | unique | length)|\(.students | map(.relationship) | unique | join(","))"')"
check "the child with an unknown relationship is stored as 'other'" other "$(jq -r '.credentials[] | select(.email=="r8.rel@example.com") | .email' /tmp/r8i.json >/dev/null; LOGIN=$(jq -r '.credentials[] | select(.email=="r8.rel@example.com") | .temporaryPassword' /tmp/r8i.json); R=$(mktemp); curl -s -o /dev/null -c $R -X POST $BASE/auth/login $J -d "{\"email\":\"r8.rel@example.com\",\"password\":\"$LOGIN\"}"; curl -s -b $R $BASE/students/my-children | jq -r '.students[0].relationship')"
check "the learner imported without a parent shows in the 'no parent yet' list" true "$(curl -s -b $ADMIN "$BASE/students?unassignedParent=true" | jq '[.students[].admission_number] | index("GPS/R8/006") != null')"
check "the import is audit-logged" true "$(curl -s -b $ADMIN "$BASE/audit-logs?limit=200" | jq '[(.logs // .entries // .auditLogs // [])[] | select(.action=="student.bulk_import")] | length > 0')"
check "no password appears anywhere in the response except the one-time sheet" false "$(jq 'del(.credentials) | tostring | test("temporaryPassword")' /tmp/r8i.json)"

echo "== Re-running and linking existing parents =="
check "importing the same file again adds nothing (422)" 422 "$(imp $ADMIN '' /tmp/r8a.csv true /tmp/r8r.json)"
check "...with a clear reason" true "$(jq -r '.error.code' /tmp/r8r.json | grep -qE 'NOTHING_TO_IMPORT' && echo true || echo false)"
cat > /tmp/r8b.csv <<'CSV'
Pupil Full Name,Gender,Grade,Admission Number,Birth Certificate Number,Date of Birth,Parent/Guardian Name,Parent Email,Parent ID Number,Parent Phone Number,Relationship to Pupil
R8 Kappa Ten,Male,Grade 6 Blue,GPS/R8/011,R8CERT011,01/02/2017,R8 Parent Aunt,R8.Aunt@Example.com,23456789,0712345678,Aunt
CSV
check "a third child for an existing parent (email typed in capitals) is linked, not duplicated" 201 "$(imp $ADMIN '' /tmp/r8b.csv true /tmp/r8j.json)"
check "...no new account and no new password" "0|0|1" "$(jq -r '"\(.newParents)|\(.credentials | length)|\(.linkedExistingParents)"' /tmp/r8j.json)"
check "...the aunt now has three children" 3 "$(curl -s -b $PARENT $BASE/students/my-children | jq '.students | length')"

echo "== Relationships beyond mother/father/guardian =="
ZETA=$(curl -s -b $ADMIN "$BASE/students?unassignedParent=true" | jq -r '.students[] | select(.admission_number=="GPS/R8/006") | .id')
check "registering a parent by hand as 'uncle' works" 201 "$(curl -s -o /dev/null -w '%{http_code}' -b $ADMIN -X POST $BASE/parents/register $J -d "{\"fullName\":\"R8 Uncle\",\"email\":\"r8.uncle@example.com\",\"phone\":\"0712000999\",\"studentId\":\"$ZETA\",\"relationship\":\"uncle\"}")"
check "a made-up relationship is refused" 422 "$(curl -s -o /dev/null -w '%{http_code}' -b $ADMIN -X POST $BASE/parents/register $J -d "{\"fullName\":\"R8 Cousin\",\"email\":\"r8.cousin@example.com\",\"phone\":\"0712000998\",\"studentId\":\"$ZETA\",\"relationship\":\"cousin\"}")"

echo "== A school-sized file over HTTP (400 learners, ~150 parents) =="
node -e '
const rows=["Pupil Full Name,Gender,Grade,Admission Number,Birth Certificate Number,Date of Birth,Parent/Guardian Name,Parent Email,Parent ID Number,Parent Phone Number,Relationship to Pupil"];
const classes=["Grade 8 R8A","Grade 8 R8B"], rel=["Mother","Father","Aunt","Grandmother","Guardian"];
for(let i=1;i<=400;i++){ const p=1+Math.floor((i-1)*150/400);
 rows.push([`Bulk Learner ${i}`,i%2?"Male":"Female",classes[i%2],`GPS/B8/${String(i).padStart(4,"0")}`,`B8CERT${String(i).padStart(5,"0")}`,`${String(1+i%28).padStart(2,"0")}/${String(1+i%12).padStart(2,"0")}/${2010+i%6}`,`Bulk Parent ${p}`,`bulk.parent${p}@example.com`,String(30000000+p),`07${String(10000000+p).slice(0,8)}`,rel[p%5]].join(","));}
require("fs").writeFileSync("/tmp/r8big.csv",rows.join("\n")+"\n");'
START=$(date +%s)
check "the big import succeeds" 201 "$(imp $ADMIN '' /tmp/r8big.csv true /tmp/r8big.json)"
echo "      (took $(( $(date +%s) - START ))s)"
check "400 learners saved" 400 "$(jq .saved /tmp/r8big.json)"
check "150 parent accounts, 150 logins" "150|150" "$(jq -r '"\(.newParents)|\(.credentials | length)"' /tmp/r8big.json)"
check "two classes created" 2 "$(jq '.createdClasses | length' /tmp/r8big.json)"
check "200 learners in each" "200,200" "$(jq -r '[.perClass[].count] | map(tostring) | join(",")' /tmp/r8big.json)"
check "running it again changes nothing" 422 "$(imp $ADMIN '' /tmp/r8big.csv true /tmp/r8r.json)"

echo; echo "Round 8: $PASS passed, $FAIL failed"
[ "$FAIL" = "0" ]
