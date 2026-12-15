# Feature planning: what the ERP has that Attenly doesn't (yet)

Written 15 Dec 2026 after logging into newerp.kluniversity.in with a real student account (Y25 B.Tech PBL, CSE) and opening every page in the student menu that only reads. Pages that pay, register, start a test or quiz, or submit a form were **not** opened, so what they show is inferred from the menu alone. Everything below the "Audit" heading is what the ERP actually served that day; no student data is copied here.

## Audit: every student page on the ERP, and whether Attenly covers it

| ERP menu item | What it serves (seen 15 Dec) | In Attenly |
|---|---|---|
| Attendance register | Per-course L/T/P/S attendance, per-class register | ✅ Attendance, History |
| Timetable | Weekly grid | ✅ Timetable, calendar feed |
| Courses › Handouts | Each course's credits + evaluation plan | ✅ used by Estimate CGPA |
| Courses › Internals | Component marks per course | ✅ Marks |
| Courses › **Assignments** | Year/semester search → one row per course × L/P/S with section; each row links to the assignments posted for it | ❌ |
| Courses › **Material** | Same shape as Assignments; each row links to uploaded course material | ❌ |
| Courses › Session Feedback | Per-session feedback forms | ⚠️ Feedback covers end-of-course forms only |
| CRT › Courses, Attendance | Placement-training (CRT) courses and their attendance; empty for this account | ❌ |
| Counselling Diary | Counsellor's notes, date, category, student/parent | ✅ Profile |
| SAC › Register to Club, Club Events, **My SIL Points**, Projects, Internships, Trainings | Club registrations, events with points/penalty points, SIL points total; all empty for this account | ❌ |
| Exam › **End Exam Result** (semendresult) | Per semester: Registered/Obtained credits, Cumulative, **SGPA as the ERP computes it**, "Registered but Missing in Exam" list, then the grade rows | ⚠️ grades shown via My CGPA; the per-semester ERP SGPA and the "missing in exam" list are not |
| Exam › Exam Seating Room | Exam date, slot, course, room | ✅ Marks (exam rooms) |
| Exam › In Sem Answer Scripts | Scanned booklets | ✅ Booklets |
| Exam › Take an Exam | Online exam (not opened) | ❌ out of scope (writes) |
| **Hallticket** | Picks a study year/semester + Regular/Supplementary, then "Get Hallticket" | ❌ |
| Feedback | Course feedback forms | ✅ Feedback |
| Fees › My Payments, Fee structure | Orders, receipts, dues | ✅ Payments |
| Fees › Verify Payment Status | Answered HTTP 404 on 15 Dec | — |
| Fees › PAY – … (14 heads) | Payment gateways | ❌ out of scope (payments) |
| Hostel › Enrollment, Room Registration, **My Hostel Room Info** | Room, building, floor, meal type (empty for a day scholar) | ❌ |
| **Library** › My Book Borrowings, **My Dues History**, Titles List | Issued books with issue/return dates; outstanding fine total | ❌ |
| **No Dues** › My Dues/Fines, Apply, Application Status | Consolidated dues by head (sem, hostel, transport, re-registration, betterment, certification, detained, fine) + fine payment history | ⚠️ Payments reads the dues line, not the per-head table or the fine history |
| My CGPA | Totals (registered/declared/obtained/awaiting credits, cumulative, CGPA), "Result Not Yet Declared" list, degree-attainment note, grade list, and a **View page per course with Internal / External / Total marks and lab/theory split** | ✅ **new this release**: all of it on the CGPA screen |
| Profile | Personal and academic details | ✅ Profile |
| Psychometric tests (16PF, reasoning, aptitude, MPQ), Start Quiz | Tests (not opened) | ❌ out of scope (writes) |
| Circulars | Registrar circulars + PDFs | ✅ Circulars |
| Transport › Bus Seat Info | Bus, seat, route/stage, yearly fee per year | ✅ Profile |
| **Raise Ticket** (Ticketing/Grievances) | List of raised tickets with status, assignee, closing remarks | ❌ |
| Infra › Software List | University-licensed software (80 items, 4 pages) | ❌ |
| Course registration (regular, betterment, fail/re-course, detained, certificate) | "Registration Process is closed" / "closed on 13 Dec 2026" status pages | ❌ |
| Career Choice | Ranked career choices (add form) | ❌ |
| Notifications | HTTP 403 for students on 15 Dec | — |

## What to build next, in order

Ordered by how often a student would open it × how little it costs to build on what Attenly already reads.

### 1. "Result declared" alerts (High value, Medium effort)

The sync already reads My CGPA every 10 minutes; the ERP's own "Result Not Yet Declared" list (now parsed, `parseCgpaSummary`) tells exactly when a course moves from pending to graded. Diff it between syncs and tell the student: *"Machine Learning: A+ (Internal 54, External 32, Total 86)"*.

- Delivery: Web Push. iOS has supported push for Home Screen web apps since iOS/iPadOS 16.4, but permission can only be asked "in response to direct user interaction" and only once the app is on the Home Screen ([WebKit blog](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados), [MacRumors](https://www.macrumors.com/2023/02/16/ios-16-4-web-push-notifications/)). So: an explicit "Notify me" button in Settings, plus an in-app banner as the fallback.
- Same channel later: attendance dropping under target after a sync, a new circular, a new counselling note.
- Needs: `web-push` (VAPID keys as env vars), a `pushSubscriptions` collection, a diff step in `lib/sync.ts`.

### 2. Hall ticket in one tap (High value near exams, Low–Medium effort)

The page is a form (study year × Regular/Supplementary → "Get Hallticket"). Read it on demand like Booklets do (stream the PDF/HTML back through the server, never exposing the ERP link), and surface it on Marks next to the exam rooms during exam weeks.

- Risk: unseen output format (the form was not submitted during this audit). Build against a captured response first.

### 3. Per-semester ERP SGPA and "missing in exam" (Medium value, Low effort)

End Exam Result prints the ERP's own SGPA per semester and a **"Registered but Missing in Exam"** list. Read it per semester (it is a year × semester search form, same as Internals) and:
- show the ERP's SGPA next to Attenly's computed one on each CGPA section (a mismatch is worth a ticket — the ERP itself says the page is a beta);
- flag a course listed as missing in exam in red on CGPA and in Estimate CGPA.

### 4. Assignments and Material (Medium value, Medium effort)

Both are year × semester searches listing course × L/P/S × section, each linking to what faculty uploaded. A **Courses → Materials** tab with per-course files, opened through the server like circulars. Mark new items since the last visit.

- Unknown: the per-course pages were not opened, so the file format and size limits need a look first.

### 5. Dues, library and fines in one "Money" view (Medium value, Low effort)

Payments already shows orders and a dues line. Add the No Dues page's per-head table (semester, hostel, transport, re-registration, betterment, certification, detained, fine), its fine-payment history, and Library's outstanding amount and borrowed books with return dates (+ a reminder a day before a book is due).

### 6. Tickets (grievances) status (Low–Medium value, Low effort)

Read-only list of raised tickets with status, assignee and closing remarks; the CGPA page could link to "raise a ticket on the ERP" when the ERP's own CGPA disagrees with Attenly's sum.

### 7. Registration windows (Low value most weeks, High on the week it opens)

Regular / betterment / re-course / certificate registration pages say "closed" or "closed on <date>". Check them on sync and show a banner the day one opens ("Certificate course registration is open until …"). Read-only: Attenly never registers.

### 8. SAC: SIL points, club events, internships (Low value for most, Medium for some)

All empty for the audited account, so the table shapes are known but no data was seen. A "Activities" card on Profile with SIL points total and upcoming club events once a real example is available.

### 9. CRT attendance (Low effort once seen)

Same shape as regular attendance but empty for this account. Worth adding the moment a CRT student can be tested, since CRT attendance is often tracked for placement eligibility.

### 10. Small things

- **Software list** (80 licensed products) as a searchable page under More: zero sync cost, useful once per semester.
- **Hostel room info** on Profile for hostellers (empty for day scholars).

## Out of scope on purpose

Anything that pays, registers, submits a test/quiz, raises a ticket or chooses a career option. Attenly only reads, apart from the Feedback button the student presses themselves. Payment pages in particular stay on the ERP.

## Done in this release (for context)

- CGPA: each course's Internal / External / Total marks and every field of its ERP View page; the ERP's own totals, CGPA and not-yet-declared list.
- Exact percentages: Whole / 1 decimal / 2 decimals (cut, never rounded); decimals print at half size beside the whole number so rings stay readable.
- A light/dark switch at the top right with a power-up animation (aura, lightning, shockwave, circular reveal). The reveal uses `document.startViewTransition()`, which is Baseline since Firefox 144 joined Chrome and Safari 18 ([web.dev](https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available), [caniuse](https://caniuse.com/view-transitions)); browsers without it still get the aura and flash, just no circle.
- Estimate CGPA: courses already graded on the ERP are left out; earlier terms' courses whose results aren't declared yet are added; a course with no handout takes its credits from the batch's programme site.
- Bug: failed/aborted fee orders showed a "Receipt" button that could only fail.

## Sources

- ERP pages: newerp.kluniversity.in, student menu, read 15 Dec 2026 (first-hand).
- [WebKit: Web Push for Web Apps on iOS and iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados) and [MacRumors coverage](https://www.macrumors.com/2023/02/16/ios-16-4-web-push-notifications/) — iOS 16.4 web push and its user-gesture rule. (Summarised from search results; the WebKit post itself was not re-read this session.)
- [web.dev: same-document view transitions are Baseline](https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available), [caniuse: View Transitions](https://caniuse.com/view-transitions) — browser support. (Also from search-result summaries.)
