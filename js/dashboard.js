(() => {
    const api = window.SparkEdAPI;
    const VIEWS = {
        dashboard: "Dashboard",
        exams: "Available Examinations",
        results: "My Results",
        resources: "Study Resources",
        progress: "My Progress",
        notifications: "Notifications",
        history: "Examination History",
        profile: "My Profile",
        settings: "Settings"
    };
    const SUBJECT_CODES = ["english", "biology", "chemistry", "physics"];
    const SUBJECT_NAMES = { english: "English Language", biology: "Biology", chemistry: "Chemistry", physics: "Physics" };
    const PHONE_PATTERN = /^\+?[0-9\s().-]{7,20}$/;
    const LEGACY_EXAM_NAME = "SparkEd Pulse™ CBT examination";

    const RESOURCES = {
        english: {
            summary: "Comprehension, lexis and structure, oral English and the recommended text.",
            topics: [
                "Comprehension and summary passages",
                "Lexis: synonyms, antonyms and words in context",
                "Structure: concord, tenses, pronouns and prepositions",
                "Idioms, figurative expressions and sentence interpretation",
                "Oral English: vowels, consonants, stress and rhyme",
                "The JAMB recommended literature text"
            ],
            tips: [
                "Read each passage once for meaning before looking at the questions, then return to the lines each question points to.",
                "For lexis questions, substitute every option into the sentence and keep the one that preserves its meaning and grammar.",
                "Practise stress and vowel-sound questions aloud; they reward familiarity more than memorisation."
            ]
        },
        biology: {
            summary: "Variety of organisms, form and function, ecology, heredity and evolution.",
            topics: [
                "Classification and the variety of living organisms",
                "Cell structure, cell division and transport across membranes",
                "Nutrition, respiration, transport and excretion",
                "Support, movement, reproduction and coordination",
                "Ecology: ecosystems, food chains and population studies",
                "Heredity, variation and evolution"
            ],
            tips: [
                "Draw and label diagrams from memory: the heart, kidney nephron, flower and eye appear frequently.",
                "Build comparison tables (mitosis vs meiosis, aerobic vs anaerobic respiration) to separate similar processes.",
                "Learn genetic-cross layouts so ratio questions take seconds, not minutes."
            ]
        },
        chemistry: {
            summary: "Atomic structure, bonding, stoichiometry, physical and organic chemistry.",
            topics: [
                "Separation techniques and the particulate nature of matter",
                "Atomic structure, the periodic table and chemical bonding",
                "Mole concept, stoichiometry and the gas laws",
                "Acids, bases, salts and volumetric analysis",
                "Electrolysis, redox, energy changes, rates and equilibrium",
                "Organic chemistry, metals and non-metals"
            ],
            tips: [
                "Write units at every step of mole calculations; most wrong answers come from a skipped conversion.",
                "Memorise the first 20 elements with their valencies and the common radicals.",
                "For organic chemistry, learn functional groups and one typical reaction for each homologous series."
            ]
        },
        physics: {
            summary: "Mechanics, heat, waves and optics, electricity, magnetism and modern physics.",
            topics: [
                "Measurement, units, scalars and vectors",
                "Motion, Newton's laws, work, energy and power",
                "Heat, gas laws and thermal properties of matter",
                "Waves, sound, light, reflection and refraction",
                "Electrostatics, current electricity and circuits",
                "Magnetism, electromagnetic induction and modern physics"
            ],
            tips: [
                "Keep a one-page formula sheet and rewrite it weekly until you can reproduce it without notes.",
                "Sketch the situation (forces, rays, circuits) before calculating; it exposes the right formula.",
                "Check whether the calculator is permitted in the examination details and practise with the same type."
            ]
        }
    };
    const TECHNIQUES = [
        "Open the examination from Available Examinations, read the details and instructions, complete check-in, then enter your examination number and PIN.",
        "Budget your time per subject using the time guidance in the instructions. Move on from any question that takes more than two minutes.",
        "Use the question palette to flag questions for review and to spot any you have left unanswered.",
        "Check the instructions for negative marking. Where it applies, unanswered questions are not deducted.",
        "Keep the examination tab in focus. Leaving full screen or switching tabs may be recorded as a security event.",
        "Submit only once you have reviewed flagged questions. Each examination allows one submission."
    ];

    const byId = (id) => document.getElementById(id);
    const state = {
        user: null,
        data: null,
        contact: null,
        view: null,
        params: new URLSearchParams(),
        clockOffset: 0,
        examFilter: "all",
        resourceFilter: "all",
        notificationFilter: "all",
        showDismissed: false,
        prefs: { use24Hour: false, showWelcomeNotice: true, startView: "dashboard" },
        read: new Set(),
        dismissed: new Set()
    };

    /* ---------- helpers ---------- */

    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props || {})) {
            if (value === undefined || value === null || value === false) continue;
            if (key === "className") node.className = value;
            else if (key === "text") node.textContent = value;
            else if (key === "dataset") Object.assign(node.dataset, value);
            else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
            else node.setAttribute(key, value === true ? "" : String(value));
        }
        for (const child of children.flat(Infinity)) {
            if (child === undefined || child === null || child === false) continue;
            node.append(child instanceof Node ? child : document.createTextNode(String(child)));
        }
        return node;
    }

    function storageKey(name) {
        return `sparked:portal:${name}:${state.user?.id || "anonymous"}`;
    }

    function readStorage(name, fallback) {
        try {
            const raw = localStorage.getItem(storageKey(name));
            return raw ? JSON.parse(raw) : fallback;
        } catch {
            return fallback;
        }
    }

    function writeStorage(name, value) {
        try { localStorage.setItem(storageKey(name), JSON.stringify(value)); } catch { /* storage unavailable */ }
    }

    function now() {
        return Date.now() + state.clockOffset;
    }

    function time(value) {
        const parsed = value ? new Date(value).getTime() : NaN;
        return Number.isNaN(parsed) ? null : parsed;
    }

    function formatDate(value, withTime = true) {
        const stamp = time(value);
        if (stamp === null) return "—";
        const options = withTime
            ? { dateStyle: "medium", timeStyle: "short", hourCycle: state.prefs.use24Hour ? "h23" : "h12" }
            : { dateStyle: "medium" };
        return new Intl.DateTimeFormat(undefined, options).format(stamp);
    }

    function relative(value) {
        const stamp = time(value);
        if (stamp === null) return "";
        const diff = stamp - now();
        const abs = Math.abs(diff);
        const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
        const units = [["day", 86400000], ["hour", 3600000], ["minute", 60000]];
        for (const [unit, size] of units) {
            if (abs >= size || unit === "minute") return format.format(Math.round(diff / size), unit);
        }
        return "";
    }

    function percent(value) {
        return value === null || value === undefined || Number.isNaN(Number(value)) ? "—" : `${Math.round(Number(value) * 10) / 10}%`;
    }

    function plural(count, word, suffix = "s") {
        return `${count} ${word}${count === 1 ? "" : suffix}`;
    }

    function initials(name) {
        const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
        return ((parts[0]?.[0] || "S") + (parts.length > 1 ? parts.at(-1)[0] : "")).toUpperCase();
    }

    function firstName(name) {
        return String(name || "Student").trim().split(/\s+/)[0] || "Student";
    }

    function examQuery(examId) {
        return examId ? `?examId=${encodeURIComponent(examId)}` : "";
    }

    function emptyState(message, action) {
        return el("div", { className: "portal-empty" },
            el("p", { text: message }),
            action ? el("a", { className: "button button-outline", href: action.href, text: action.label }) : null);
    }

    function badge(label, tone) {
        return el("span", { className: `portal-badge tone-${tone}`, text: label });
    }

    function meter(value, label) {
        const width = value === null || value === undefined ? 0 : Math.max(0, Math.min(100, Number(value)));
        return el("div", {
            className: "portal-meter",
            role: "meter",
            "aria-valuemin": "0",
            "aria-valuemax": "100",
            "aria-valuenow": String(Math.round(width)),
            "aria-label": label
        }, el("span", { style: `width:${width}%` }));
    }

    function showAlert(message, retry) {
        const box = byId("portalAlert");
        box.replaceChildren(el("span", { text: message }));
        if (retry) box.append(el("button", { type: "button", className: "portal-text-button", text: "Try again", onclick: retry }));
        box.hidden = false;
    }

    function setStatus(id, message, tone = "info") {
        const node = byId(id);
        node.textContent = message;
        node.dataset.tone = tone;
    }

    /* ---------- derived data ---------- */

    function examState(exam) {
        const starts = time(exam.startsAt);
        const closes = time(exam.closesAt);
        if (exam.attemptStatus === "submitted") return { key: "submitted", group: "completed", label: "Submitted", tone: "done" };
        if (exam.attemptStatus === "in_progress") return { key: "in_progress", group: "open", label: "In progress", tone: "live" };
        if (exam.legacy) return { key: "open", group: "open", label: "Available", tone: "open" };
        if (closes !== null && closes <= now()) return { key: "closed", group: "completed", label: "Closed", tone: "muted" };
        if (exam.canStart) return { key: "open", group: "open", label: "Open now", tone: "open" };
        if (starts !== null && starts > now()) return { key: "upcoming", group: "upcoming", label: "Upcoming", tone: "upcoming" };
        return { key: "blocked", group: "open", label: "Unavailable", tone: "muted" };
    }

    function examinations() {
        const availability = state.data?.availability || {};
        if (availability.scheduledMode) return availability.examinations || [];
        if (availability.error) return [];
        // Without scheduled examinations the platform runs a single PIN-protected CBT examination.
        const legacyAttempt = (state.data?.history || []).find((item) => !item.examId);
        return [{
            id: null,
            legacy: true,
            name: LEGACY_EXAM_NAME,
            description: "JAMB-style computer-based practice examination covering all four SparkEd Pulse™ subjects.",
            subjects: SUBJECT_CODES,
            durationMinutes: 120,
            questionCount: null,
            venue: "Online examination",
            checkinRequired: false,
            attemptStatus: legacyAttempt ? (legacyAttempt.status === "in_progress" && legacyAttempt.expired ? "submitted" : legacyAttempt.status) : null
        }];
    }

    function sortedExaminations() {
        const order = { in_progress: 0, open: 1, blocked: 2, upcoming: 3, submitted: 4, closed: 5 };
        return examinations().map((exam) => ({ exam, status: examState(exam) })).sort((a, b) => {
            const rank = order[a.status.key] - order[b.status.key];
            if (rank) return rank;
            const direction = a.status.group === "completed" ? -1 : 1;
            return ((time(a.exam.startsAt) || 0) - (time(b.exam.startsAt) || 0)) * direction;
        });
    }

    function attemptHistory() {
        return state.data?.history || [];
    }

    function publishedResults() {
        return attemptHistory().filter((item) => item.result?.published)
            .sort((a, b) => (time(b.result.publishedAt) || 0) - (time(a.result.publishedAt) || 0));
    }

    function pendingResults() {
        return attemptHistory().filter((item) => item.status === "submitted" && item.result && !item.result.published);
    }

    function activeAttempt() {
        const attempt = state.data?.availability?.activeAttempt;
        if (attempt && time(attempt.expiresAt) > now()) return attempt;
        const legacy = attemptHistory().find((item) => !item.examId && item.status === "in_progress" && !item.expired);
        return legacy ? { id: legacy.attemptId, examId: null, expiresAt: legacy.expiresAt } : null;
    }

    function notifications() {
        return (state.data?.notifications || []).filter((item) => state.prefs.showWelcomeNotice || item.id !== "welcome");
    }

    function visibleNotifications() {
        return notifications().filter((item) => !state.dismissed.has(item.id));
    }

    function unreadCount() {
        return visibleNotifications().filter((item) => !state.read.has(item.id)).length;
    }

    function actionHref(action) {
        if (!action) return null;
        if (action.href && /^[a-z]+\.html(?:[?#][^\s]*)?$/i.test(action.href)) return action.href;
        if (action.view && VIEWS[action.view]) {
            const params = new URLSearchParams();
            if (action.examId) params.set("exam", action.examId);
            if (action.attemptId) params.set("attempt", action.attemptId);
            return `#${action.view}${params.size ? `?${params}` : ""}`;
        }
        return null;
    }

    /* ---------- rendering: shared ---------- */

    function renderChrome() {
        const name = state.data.profile.fullName || state.user.fullName || "Student";
        const candidateNumber = state.data.profile.candidateNumber;
        for (const id of ["sidebarAvatar", "topbarAvatar", "profileAvatar"]) byId(id).textContent = initials(name);
        byId("sidebarName").textContent = name;
        byId("topbarName").textContent = firstName(name);
        byId("sidebarCandidateNumber").textContent = candidateNumber || "SparkEd candidate";

        const openCount = examinations().filter((exam) => ["open", "in_progress"].includes(examState(exam).key)).length;
        const examCount = byId("navExamCount");
        examCount.hidden = !openCount;
        examCount.textContent = String(openCount);
        examCount.setAttribute("aria-label", `${plural(openCount, "examination")} open`);

        const unread = unreadCount();
        for (const id of ["navNotificationCount", "topbarBellCount"]) {
            const node = byId(id);
            node.hidden = !unread;
            node.textContent = unread > 9 ? "9+" : String(unread);
        }
        byId("navNotificationCount").setAttribute("aria-label", `${unread} unread`);
        byId("topbarBell").setAttribute("aria-label", unread ? `Notifications, ${unread} unread` : "Notifications");
    }

    function statTile({ label, value, note, href, tone }) {
        return el("a", { className: `stat-tile tone-${tone}`, href },
            el("span", { className: "stat-label", text: label }),
            el("strong", { text: value }),
            el("small", { text: note }));
    }

    function examMeta(exam) {
        const items = [];
        if (exam.legacy) {
            items.push(["Date", "Available when your PIN is issued"]);
        } else {
            items.push(["Opens", formatDate(exam.startsAt)]);
            items.push(["Closes", formatDate(exam.closesAt)]);
        }
        items.push(["Duration", exam.durationMinutes ? `${exam.durationMinutes} minutes` : "—"]);
        if (exam.questionCount) items.push(["Questions", String(exam.questionCount)]);
        items.push(["Venue", exam.venue || "Online examination"]);
        if (!exam.legacy) items.push(["Calculator", exam.calculatorAllowed ? `${exam.calculatorType || "Basic"} permitted` : "Not permitted"]);
        return el("dl", { className: "exam-meta" }, items.map(([term, value]) => el("div", {}, el("dt", { text: term }), el("dd", { text: value }))));
    }

    function subjectChips(codes) {
        const list = (codes || []).length ? codes : [];
        if (!list.length) return el("p", { className: "portal-muted", text: "Subjects will be confirmed by the administrator." });
        return el("ul", { className: "subject-chips", "aria-label": "Subjects" },
            list.map((code) => el("li", { className: `subject-chip subject-${code}`, text: SUBJECT_NAMES[code] || code })));
    }

    function examActions(exam, status, compact = false) {
        const actions = [];
        const instructionsHref = exam.legacy ? "instructions.html" : `instructions.html${examQuery(exam.id)}`;
        if (status.key === "in_progress") {
            actions.push(el("a", { className: "button button-primary", href: `exam.html${examQuery(exam.id)}`, text: "Resume examination" }));
        } else if (status.key === "open") {
            actions.push(el("a", { className: "button button-primary", href: instructionsHref, text: compact ? "Open" : "View details & instructions" }));
        } else if (status.key === "upcoming") {
            actions.push(el("a", { className: "button button-outline", href: instructionsHref, text: compact ? "Details" : (exam.checkinRequired ? "View details & check in" : "View details") }));
        } else if (status.key === "submitted") {
            const result = attemptHistory().find((item) => (item.examId || null) === (exam.id || null) && item.status === "submitted");
            if (result?.result?.published) {
                actions.push(el("a", { className: "button button-primary", href: `#results?attempt=${encodeURIComponent(result.attemptId)}`, text: "View result" }));
            }
            if (!compact) actions.push(el("a", { className: "button button-outline", href: `submitted.html${examQuery(exam.id)}`, text: "View submission" }));
        } else if (status.key === "closed") {
            actions.push(el("button", { type: "button", className: "button button-outline", disabled: true, text: "Examination closed" }));
        } else {
            actions.push(el("button", { type: "button", className: "button button-outline", disabled: true, text: "Finish your current examination first" }));
        }
        return actions;
    }

    function examTiming(exam, status) {
        if (exam.legacy) return status.key === "submitted" ? "Your submission has been received." : "Enter the PIN issued by the administrator to begin.";
        if (status.key === "upcoming") return `Opens ${relative(exam.startsAt)}`;
        if (status.key === "open") return `Closes ${relative(exam.closesAt)}`;
        if (status.key === "in_progress") return exam.attemptExpiresAt ? `Time ends ${relative(exam.attemptExpiresAt)}` : "Your attempt is running.";
        if (status.key === "submitted") return "You have submitted this examination.";
        if (status.key === "closed") return `Closed ${relative(exam.closesAt)}`;
        return "Another examination is in progress on your account.";
    }

    /* ---------- rendering: dashboard ---------- */

    function renderDashboard() {
        const { profile, progress } = state.data;
        const hour = new Date().getHours();
        byId("welcomeGreeting").textContent = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
        byId("welcomeName").textContent = firstName(profile.fullName);
        byId("welcomeDate").textContent = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now());
        byId("welcomeCandidateNumber").textContent = profile.candidateNumber || "Pending";
        byId("welcomeJambYear").textContent = String(profile.jambYear || 2027);

        const exams = sortedExaminations();
        const open = exams.filter(({ status }) => status.key === "open").length;
        const upcoming = exams.filter(({ status }) => status.key === "upcoming").length;
        const published = publishedResults();
        const parts = [];
        parts.push(open ? `${plural(open, "examination")} ${open === 1 ? "is" : "are"} open now` : "No examination is open right now");
        if (upcoming) parts.push(`${upcoming} upcoming`);
        const resultsText = published.length ? ` You have ${plural(published.length, "published result")}.` : " Your published results will appear here.";
        byId("welcomeSummary").textContent = `${parts.join(", ")}.${resultsText}`;

        const active = activeAttempt();
        const banner = byId("activeAttemptBanner");
        banner.hidden = !active;
        if (active) {
            const exam = examinations().find((item) => (item.id || null) === (active.examId || null));
            byId("activeAttemptText").textContent = `${exam?.name || "Your examination"} is still running. Time ends ${relative(active.expiresAt)} (${formatDate(active.expiresAt)}).`;
            byId("activeAttemptResume").href = `exam.html${examQuery(active.examId)}`;
        }

        byId("statTiles").replaceChildren(
            statTile({ label: "Open now", value: String(open), note: open ? "Ready to start" : "Nothing open", href: "#exams", tone: "blue" }),
            statTile({ label: "Upcoming", value: String(upcoming), note: "Scheduled for you", href: "#exams", tone: "violet" }),
            statTile({ label: "Published results", value: String(published.length), note: `${pendingResults().length} awaiting publication`, href: "#results", tone: "amber" }),
            statTile({ label: "Average score", value: percent(progress.averagePercentage), note: progress.bestPercentage !== null ? `Best ${percent(progress.bestPercentage)}` : "No results yet", href: "#progress", tone: "green" })
        );

        const upcomingList = exams.filter(({ status }) => ["in_progress", "open", "upcoming"].includes(status.key)).slice(0, 3);
        byId("homeUpcoming").replaceChildren(upcomingList.length
            ? el("ul", { className: "compact-list" }, upcomingList.map(({ exam, status }) => el("li", { className: "compact-item" },
                el("div", { className: "compact-main" },
                    el("strong", { text: exam.name }),
                    el("small", { text: exam.legacy ? `${exam.durationMinutes} minutes · All four subjects` : `${formatDate(exam.startsAt)} · ${exam.durationMinutes} min` }),
                    el("small", { className: "compact-note", text: examTiming(exam, status) })),
                el("div", { className: "compact-side" }, badge(status.label, status.tone), examActions(exam, status, true)))))
            : emptyState("No upcoming examinations. New examinations appear here when an administrator publishes them for you.", { href: "#exams", label: "Browse examinations" }));

        byId("homeResults").replaceChildren(published.length
            ? el("ul", { className: "compact-list" }, published.slice(0, 3).map((item) => el("li", { className: "compact-item" },
                el("div", { className: "compact-main" },
                    el("strong", { text: item.examName }),
                    el("small", { text: `Published ${formatDate(item.result.publishedAt, false)}` })),
                el("div", { className: "compact-side" },
                    el("span", { className: "score-pill", text: item.result.maxAggregate ? `${item.result.aggregate}/${item.result.maxAggregate}` : String(item.result.aggregate) }),
                    el("a", { className: "button button-outline", href: `#results?attempt=${encodeURIComponent(item.attemptId)}`, text: "View" })))))
            : emptyState(pendingResults().length
                ? `${plural(pendingResults().length, "submission")} ${pendingResults().length === 1 ? "is" : "are"} awaiting result publication.`
                : "You have no published results yet.", { href: "#results", label: "Go to My Results" }));

        byId("homeSubjects").replaceChildren(el("ul", { className: "subject-progress-list" }, progress.subjects.map((subject) => el("li", {},
            el("div", { className: "subject-progress-head" },
                el("span", { text: subject.name }),
                el("strong", { text: subject.attempts ? percent(subject.averagePercentage) : "No data" })),
            meter(subject.averagePercentage, `${subject.name} average score`)))));

        const recent = visibleNotifications().slice(0, 4);
        byId("homeNotifications").replaceChildren(recent.length
            ? el("ul", { className: "compact-list" }, recent.map((item) => {
                const href = actionHref(item.action);
                return el("li", { className: `compact-item notification-compact${state.read.has(item.id) ? "" : " is-unread"}` },
                    el("span", { className: `notification-dot type-${item.type}`, "aria-hidden": "true" }),
                    el("div", { className: "compact-main" },
                        el("strong", { text: item.title }),
                        el("small", { text: item.message })),
                    href ? el("a", { className: "portal-text-button", href, text: item.action.label, onclick: () => markRead(item.id) }) : null);
            }))
            : emptyState("You are all caught up."));
    }

    /* ---------- rendering: examinations ---------- */

    function renderExams() {
        const errorBox = byId("examAvailabilityError");
        const availabilityError = state.data.availability.error;
        errorBox.hidden = !availabilityError;
        errorBox.textContent = availabilityError ? `${availabilityError} Use refresh to try again.` : "";

        document.querySelectorAll("[data-exam-filter]").forEach((button) => {
            const active = button.dataset.examFilter === state.examFilter;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", String(active));
        });

        const list = sortedExaminations().filter(({ status }) => state.examFilter === "all" || status.group === state.examFilter);
        const container = byId("examList");
        if (!list.length) {
            const message = state.examFilter === "all"
                ? "No examinations have been published for your account yet. You will be notified here when an administrator publishes one."
                : "No examinations match this filter.";
            container.replaceChildren(emptyState(message, state.examFilter === "all" ? null : { href: "#exams", label: "Show all examinations" }));
            if (state.examFilter !== "all") container.querySelector("a").addEventListener("click", (event) => { event.preventDefault(); setExamFilter("all"); });
            return;
        }
        container.replaceChildren(...list.map(({ exam, status }) => el("article", {
            className: `exam-card state-${status.key}`,
            dataset: { examId: exam.id || "legacy" }
        },
            el("div", { className: "exam-card-head" },
                el("div", {},
                    el("h3", { text: exam.name }),
                    el("p", { className: "exam-timing", text: examTiming(exam, status) })),
                badge(status.label, status.tone)),
            exam.description ? el("p", { className: "exam-description", text: exam.description }) : null,
            subjectChips(exam.subjects),
            examMeta(exam),
            el("div", { className: "exam-card-foot" },
                el("div", { className: "exam-flags" },
                    exam.checkinRequired ? el("span", { className: `exam-flag${exam.checkedIn ? " is-done" : ""}`, text: exam.checkedIn ? "Checked in" : "Check-in required" }) : null,
                    exam.fullscreenRequired ? el("span", { className: "exam-flag", text: "Full screen required" }) : null,
                    el("span", { className: "exam-flag", text: "PIN required" })),
                el("div", { className: "exam-actions" }, examActions(exam, status))))));
    }

    function setExamFilter(filter) {
        state.examFilter = filter;
        renderExams();
    }

    /* ---------- rendering: results ---------- */

    function renderResults() {
        const published = publishedResults();
        const pending = pendingResults();
        const progress = state.data.progress;
        byId("resultsSummary").replaceChildren(
            statTile({ label: "Published", value: String(published.length), note: "Results released", href: "#results", tone: "amber" }),
            statTile({ label: "Awaiting publication", value: String(pending.length), note: "Under review", href: "#history", tone: "violet" }),
            statTile({ label: "Average", value: percent(progress.averagePercentage), note: "Across published results", href: "#progress", tone: "green" }),
            statTile({ label: "Best", value: percent(progress.bestPercentage), note: "Highest percentage", href: "#progress", tone: "blue" })
        );

        const container = byId("resultsList");
        const sections = [];
        if (published.length) {
            sections.push(el("h3", { className: "list-heading", text: "Published results" }));
            sections.push(...published.map((item) => {
                const result = item.result;
                return el("article", { className: "result-card", dataset: { attemptId: item.attemptId } },
                    el("div", { className: "result-card-head" },
                        el("div", {},
                            el("h3", { text: item.examName }),
                            el("p", { className: "portal-muted", text: `Submitted ${formatDate(item.submittedAt)} · Published ${formatDate(result.publishedAt)}${item.submissionReference ? ` · Ref ${item.submissionReference}` : ""}` })),
                        el("div", { className: "result-score" },
                            el("strong", { text: result.maxAggregate ? `${result.aggregate}` : String(result.aggregate) }),
                            el("span", { text: result.maxAggregate ? `of ${result.maxAggregate} marks` : "aggregate" }),
                            result.percentage !== null ? el("em", { text: percent(result.percentage) }) : null)),
                    result.subjects.length
                        ? el("ul", { className: "result-subjects" }, result.subjects.map((subject) => el("li", {},
                            el("div", { className: "subject-progress-head" },
                                el("span", { text: subject.name }),
                                el("strong", { text: subject.maxMarks ? `${subject.score}/${subject.maxMarks}` : String(subject.score) })),
                            meter(subject.percentage, `${subject.name} score`),
                            el("small", { className: "portal-muted", text: subject.total ? `${subject.correct} correct · ${subject.answered} of ${subject.total} answered` : "" }))))
                        : el("p", { className: "portal-muted", text: "A subject breakdown is not available for this result." }),
                    el("div", { className: "result-actions" },
                        el("a", { className: "button button-primary", href: `review.html${examQuery(item.examId)}`, text: "Review answers" }),
                        el("a", { className: "button button-outline", href: `submitted.html${examQuery(item.examId)}`, text: "Submission details" }),
                        el("a", { className: "button button-outline", href: "#progress", text: "See progress" })));
            }));
        }
        if (pending.length) {
            sections.push(el("h3", { className: "list-heading", text: "Awaiting publication" }));
            sections.push(el("ul", { className: "pending-list" }, pending.map((item) => el("li", { className: "pending-item", dataset: { attemptId: item.attemptId } },
                el("div", {},
                    el("strong", { text: item.examName }),
                    el("small", { text: `Submitted ${formatDate(item.submittedAt)}${item.submissionReference ? ` · Ref ${item.submissionReference}` : ""}` }),
                    item.result.availableAt ? el("small", { text: `Expected after ${formatDate(item.result.availableAt, false)}` }) : null),
                badge(item.result.label, "upcoming"),
                el("a", { className: "button button-outline", href: `submitted.html${examQuery(item.examId)}`, text: "View submission" })))));
        }
        if (!sections.length) {
            container.replaceChildren(emptyState("You have not received any results yet. Results appear after you submit an examination and the administrators publish it.", { href: "#exams", label: "View available examinations" }));
            return;
        }
        container.replaceChildren(...sections);
    }

    /* ---------- rendering: resources ---------- */

    function renderResources() {
        const focus = state.data.progress.focusTopics || [];
        const focusBody = byId("resourceFocus");
        if (focus.length) {
            focusBody.replaceChildren(
                el("p", { className: "portal-muted", text: "Based on questions you missed in your published results:" }),
                el("ul", { className: "focus-list" }, focus.slice(0, 6).map((topic) => el("li", {},
                    el("div", { className: "focus-main" },
                        el("strong", { text: topic.topic }),
                        el("small", { text: `${topic.subjectName} · ${topic.correct}/${topic.total} correct` })),
                    meter(topic.accuracy, `${topic.topic} accuracy`),
                    el("button", {
                        type: "button",
                        className: "portal-text-button",
                        text: "Open guide",
                        onclick: () => { setResourceFilter(topic.subject); byId("resourceList").scrollIntoView({ behavior: "smooth", block: "start" }); }
                    })))));
        } else {
            focusBody.replaceChildren(emptyState(publishedResults().length
                ? "Great work — no weak topics were found in your published results. Keep revising across all subjects."
                : "Once a result is published, the topics you found hardest will be recommended here."));
        }

        document.querySelectorAll("[data-resource-filter]").forEach((button) => {
            const active = button.dataset.resourceFilter === state.resourceFilter;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", String(active));
        });

        const latestReview = publishedResults()[0];
        const codes = state.resourceFilter === "all" ? SUBJECT_CODES : [state.resourceFilter];
        byId("resourceList").replaceChildren(...codes.map((code) => {
            const guide = RESOURCES[code];
            const subjectProgress = state.data.progress.subjects.find((item) => item.code === code);
            const missed = focus.filter((topic) => topic.subject === code);
            return el("article", { className: `resource-card subject-border-${code}`, dataset: { subject: code } },
                el("header", {},
                    el("span", { className: `subject-chip subject-${code}`, text: SUBJECT_NAMES[code] }),
                    el("small", { className: "portal-muted", text: subjectProgress?.attempts ? `Your average: ${percent(subjectProgress.averagePercentage)}` : "No published score yet" })),
                el("p", { text: guide.summary }),
                el("details", { open: state.resourceFilter !== "all" || undefined },
                    el("summary", { text: "Syllabus areas" }),
                    el("ul", { className: "resource-topics" }, guide.topics.map((topic) => el("li", { text: topic })))),
                el("details", {},
                    el("summary", { text: "Revision tips" }),
                    el("ul", { className: "resource-tips" }, guide.tips.map((tip) => el("li", { text: tip })))),
                missed.length ? el("div", { className: "resource-missed" },
                    el("strong", { text: "Your topics to revisit" }),
                    el("ul", {}, missed.map((topic) => el("li", { text: `${topic.topic} (${percent(topic.accuracy)} accuracy)` })))) : null,
                el("div", { className: "resource-actions" },
                    latestReview ? el("a", { className: "button button-outline", href: `review.html${examQuery(latestReview.examId)}`, text: "Review your latest answers" }) : null,
                    el("a", { className: "button button-outline", href: "#exams", text: "Find an examination" })));
        }));

        byId("techniqueList").replaceChildren(...TECHNIQUES.map((tip) => el("li", { text: tip })));
    }

    function setResourceFilter(filter) {
        state.resourceFilter = SUBJECT_CODES.includes(filter) ? filter : "all";
        renderResources();
    }

    /* ---------- rendering: progress ---------- */

    function renderProgress() {
        const progress = state.data.progress;
        byId("progressStats").replaceChildren(
            statTile({ label: "Submitted attempts", value: String(progress.submittedAttempts), note: "All time", href: "#history", tone: "blue" }),
            statTile({ label: "Published results", value: String(progress.publishedResults), note: "Used for progress", href: "#results", tone: "amber" }),
            statTile({ label: "Average score", value: percent(progress.averagePercentage), note: "Across results", href: "#results", tone: "green" }),
            statTile({ label: "Best score", value: percent(progress.bestPercentage), note: "Personal best", href: "#results", tone: "violet" })
        );

        byId("progressSubjects").replaceChildren(el("ul", { className: "subject-progress-list detailed" }, progress.subjects.map((subject) => {
            let change = null;
            if (subject.latestPercentage !== null && subject.previousPercentage !== null) {
                const delta = Math.round((subject.latestPercentage - subject.previousPercentage) * 10) / 10;
                change = el("span", { className: `progress-delta ${delta > 0 ? "up" : delta < 0 ? "down" : "flat"}`, text: delta > 0 ? `▲ ${delta} pts` : delta < 0 ? `▼ ${Math.abs(delta)} pts` : "No change" });
            }
            return el("li", {},
                el("div", { className: "subject-progress-head" },
                    el("span", { text: subject.name }),
                    el("strong", { text: subject.attempts ? percent(subject.averagePercentage) : "No data" })),
                meter(subject.averagePercentage, `${subject.name} average score`),
                el("small", { className: "portal-muted" }, subject.attempts
                    ? `${plural(subject.attempts, "result")} · Best ${percent(subject.bestPercentage)} · Latest ${percent(subject.latestPercentage)} · ${subject.correct}/${subject.total} correct `
                    : "Take an examination that includes this subject to see progress.", change));
        })));

        const trend = progress.trend || [];
        byId("progressTrend").replaceChildren(trend.length
            ? el("ol", { className: "trend-chart", "aria-label": "Percentage score for each published result, oldest first" }, trend.map((point) => el("li", {},
                el("span", { className: "trend-value", text: percent(point.percentage) }),
                el("span", { className: "trend-bar-track" }, el("span", { className: "trend-bar", style: `height:${Math.max(4, Math.min(100, point.percentage || 0))}%` })),
                el("span", { className: "trend-label", text: point.examName, title: point.examName }),
                el("small", { text: formatDate(point.publishedAt, false) }))))
            : emptyState("Your score trend appears after your first result is published."));

        const topicList = (items, empty) => items.length
            ? el("ul", { className: "focus-list" }, items.map((topic) => el("li", {},
                el("div", { className: "focus-main" },
                    el("strong", { text: topic.topic }),
                    el("small", { text: `${topic.subjectName} · ${topic.correct}/${topic.total} correct` })),
                meter(topic.accuracy, `${topic.topic} accuracy`),
                el("span", { className: "focus-percent", text: percent(topic.accuracy) }))))
            : emptyState(empty);
        byId("progressFocus").replaceChildren(topicList(progress.focusTopics || [], "No topics to revisit yet."));
        byId("progressStrong").replaceChildren(topicList(progress.strongTopics || [], "Strong topics appear once you answer at least two questions on a topic with 75% accuracy."));
    }

    /* ---------- rendering: notifications ---------- */

    function markRead(id, read = true) {
        if (read) state.read.add(id); else state.read.delete(id);
        writeStorage("read", [...state.read]);
        renderChrome();
        if (state.view === "notifications") renderNotifications();
        if (state.view === "dashboard") renderDashboard();
    }

    function renderNotifications() {
        document.querySelectorAll("[data-notification-filter]").forEach((button) => {
            const active = button.dataset.notificationFilter === state.notificationFilter;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", String(active));
        });
        const all = notifications();
        const dismissedCount = all.filter((item) => state.dismissed.has(item.id)).length;
        const restore = byId("restoreDismissed");
        restore.hidden = !dismissedCount;
        restore.textContent = state.showDismissed ? "Hide dismissed notifications" : `Show dismissed notifications (${dismissedCount})`;
        byId("markAllRead").disabled = !unreadCount();

        const items = all.filter((item) => state.showDismissed || !state.dismissed.has(item.id)).filter((item) => {
            if (state.notificationFilter === "all") return true;
            if (state.notificationFilter === "unread") return !state.read.has(item.id);
            if (state.notificationFilter === "result") return item.type === "result" || item.type === "info" && item.id.startsWith("result-");
            return item.type === state.notificationFilter;
        });
        const list = byId("notificationList");
        if (!items.length) {
            list.replaceChildren(el("li", {}, emptyState(state.notificationFilter === "all" ? "You have no notifications." : "No notifications match this filter.")));
            return;
        }
        list.replaceChildren(...items.map((item) => {
            const unread = !state.read.has(item.id);
            const dismissed = state.dismissed.has(item.id);
            const href = actionHref(item.action);
            return el("li", { className: `notification-item type-${item.type}${unread ? " is-unread" : ""}${dismissed ? " is-dismissed" : ""}` },
                el("span", { className: `notification-icon type-${item.type}`, "aria-hidden": "true", text: { exam: "✎", result: "★", action: "!", info: "i" }[item.type] || "i" }),
                el("div", { className: "notification-body" },
                    el("div", { className: "notification-title" },
                        el("strong", { text: item.title }),
                        unread ? el("span", { className: "notification-new", text: "New" }) : null),
                    el("p", { text: item.message }),
                    el("small", { className: "portal-muted", text: `${relative(item.at)} · ${formatDate(item.at)}` }),
                    el("div", { className: "notification-actions" },
                        href ? el("a", { className: "button button-primary", href, text: item.action.label, onclick: () => markRead(item.id) }) : null,
                        el("button", { type: "button", className: "portal-text-button", text: unread ? "Mark as read" : "Mark as unread", onclick: () => markRead(item.id, unread) }),
                        el("button", {
                            type: "button",
                            className: "portal-text-button",
                            text: dismissed ? "Restore" : "Dismiss",
                            onclick: () => {
                                if (dismissed) state.dismissed.delete(item.id);
                                else { state.dismissed.add(item.id); state.read.add(item.id); writeStorage("read", [...state.read]); }
                                writeStorage("dismissed", [...state.dismissed]);
                                renderChrome();
                                renderNotifications();
                            }
                        }))));
        }));
    }

    /* ---------- rendering: history ---------- */

    function renderHistory() {
        const items = attemptHistory();
        const body = byId("historyBody");
        const table = body.closest(".history-table-wrap");
        table.hidden = !items.length;
        byId("historyEmpty").replaceChildren(items.length ? "" : emptyState("You have not started any examinations yet.", { href: "#exams", label: "View available examinations" }));
        body.replaceChildren(...items.map((item) => {
            const running = item.status === "in_progress" && !item.expired;
            const status = item.status === "submitted"
                ? badge("Submitted", "done")
                : running ? badge("In progress", "live") : badge("Time expired", "muted");
            const actions = [];
            if (running) actions.push(el("a", { className: "button button-primary", href: `exam.html${examQuery(item.examId)}`, text: "Resume" }));
            if (item.status === "submitted") {
                if (item.result?.published) {
                    actions.push(el("a", { className: "button button-primary", href: `#results?attempt=${encodeURIComponent(item.attemptId)}`, text: "Result" }));
                    actions.push(el("a", { className: "button button-outline", href: `review.html${examQuery(item.examId)}`, text: "Review" }));
                }
                actions.push(el("a", { className: "button button-outline", href: `submitted.html${examQuery(item.examId)}`, text: "Submission" }));
            }
            let resultText = "—";
            if (item.result?.published) resultText = item.result.maxAggregate ? `${item.result.aggregate}/${item.result.maxAggregate} (${percent(item.result.percentage)})` : String(item.result.aggregate);
            else if (item.result) resultText = item.result.label;
            else if (item.status === "submitted") resultText = "Awaiting review";
            return el("tr", { dataset: { attemptId: item.attemptId } },
                el("th", { scope: "row", "data-label": "Examination" },
                    el("strong", { text: item.examName }),
                    item.durationMinutes ? el("small", { text: `${item.durationMinutes} minutes` }) : null),
                el("td", { "data-label": "Started", text: formatDate(item.startedAt) }),
                el("td", { "data-label": "Submitted", text: item.submittedAt ? formatDate(item.submittedAt) : "—" }),
                el("td", { "data-label": "Reference" }, el("code", { text: item.submissionReference || "—" })),
                el("td", { "data-label": "Status" }, status),
                el("td", { "data-label": "Result", text: resultText }),
                el("td", { "data-label": "Actions" }, el("div", { className: "history-actions" }, actions)));
        }));
    }

    /* ---------- rendering: profile ---------- */

    function contact() {
        const profile = state.data.profile;
        return state.contact || {
            phoneNumber: profile.phoneNumber,
            whatsappNumber: profile.whatsappNumber,
            institution: profile.institution,
            whatsappUpdatesConsent: false,
            phoneNumberVerified: profile.phoneNumberVerified,
            whatsappNumberVerified: false
        };
    }

    function renderProfile(resetForm = true) {
        const profile = state.data.profile;
        const details = contact();
        byId("profileName").textContent = profile.fullName;
        byId("profileEmailLine").textContent = profile.email;
        const rows = [
            ["Full name", profile.fullName],
            ["Registered email", profile.email],
            ["SparkEd candidate number", profile.candidateNumber || "Assigned at check-in"],
            ["JAMB year", String(profile.jambYear || 2027)],
            ["Primary phone", details.phoneNumber ? `${details.phoneNumber} · ${details.phoneNumberVerified ? "Verified" : "Unverified"}` : "Not provided"],
            ["WhatsApp", details.whatsappNumber || "Not provided"],
            ["Institution", details.institution || "Not provided"],
            ["Member since", formatDate(profile.createdAt, false)]
        ];
        byId("profileDetails").replaceChildren(...rows.map(([term, value]) => el("div", {}, el("dt", { text: term }), el("dd", { text: value }))));
        if (!resetForm) return;
        byId("profilePhone").value = details.phoneNumber || "";
        byId("profileWhatsapp").value = details.whatsappNumber || "";
        byId("profileInstitution").value = details.institution || "";
        byId("profileWhatsappConsent").checked = Boolean(details.whatsappUpdatesConsent);
        byId("profilePhoneState").textContent = details.phoneNumber ? (details.phoneNumberVerified ? "Verified by the administrators." : "Unverified until administrator review.") : "Required before check-in for some examinations.";
        byId("profileWhatsappState").textContent = details.whatsappNumber ? (details.whatsappNumberVerified ? "Verified." : "Unverified.") : "";
    }

    /* ---------- rendering: settings ---------- */

    function renderSettings() {
        byId("pref24Hour").checked = Boolean(state.prefs.use24Hour);
        byId("prefShowWelcomeTips").checked = state.prefs.showWelcomeNotice !== false;
        byId("prefStartView").value = state.prefs.startView || "dashboard";
    }

    /* ---------- routing ---------- */

    const renderers = {
        dashboard: renderDashboard,
        exams: renderExams,
        results: renderResults,
        resources: renderResources,
        progress: renderProgress,
        notifications: renderNotifications,
        history: renderHistory,
        profile: () => renderProfile(),
        settings: renderSettings
    };

    function parseHash() {
        const raw = location.hash.slice(1);
        const [key, query = ""] = raw.split("?");
        return { key: VIEWS[key] ? key : null, params: new URLSearchParams(query) };
    }

    function highlight() {
        const examId = state.params.get("exam");
        const attemptId = state.params.get("attempt");
        let target = null;
        if (examId) target = document.querySelector(`[data-view="${state.view}"] [data-exam-id="${CSS.escape(examId)}"]`);
        if (attemptId) target = document.querySelector(`[data-view="${state.view}"] [data-attempt-id="${CSS.escape(attemptId)}"]`);
        if (!target) return;
        target.classList.add("is-highlighted");
        requestAnimationFrame(() => target.scrollIntoView({ behavior: "smooth", block: "center" }));
        window.setTimeout(() => target.classList.remove("is-highlighted"), 3200);
    }

    function showView(moveFocus = true) {
        if (!state.data) return;
        const { key, params } = parseHash();
        const view = key || "dashboard";
        state.view = view;
        state.params = params;
        if (view === "exams" && params.get("exam")) state.examFilter = "all";
        if (view === "resources" && params.get("subject")) state.resourceFilter = SUBJECT_CODES.includes(params.get("subject")) ? params.get("subject") : "all";
        document.querySelectorAll(".portal-view").forEach((section) => { section.hidden = section.dataset.view !== view; });
        document.querySelectorAll(".portal-nav a[data-nav]").forEach((link) => {
            if (link.dataset.nav === view) link.setAttribute("aria-current", "page");
            else link.removeAttribute("aria-current");
        });
        byId("viewTitle").textContent = VIEWS[view];
        document.title = `${VIEWS[view]} | SparkEd Pulse™ 2027`;
        renderers[view]();
        closeSidebar();
        if (moveFocus) {
            window.scrollTo({ top: 0 });
            byId("portalMain").focus({ preventScroll: true });
        }
        highlight();
    }

    function renderAll() {
        renderChrome();
        renderProfile();
        showView(false);
    }

    /* ---------- sidebar ---------- */

    function openSidebar() {
        document.body.classList.add("sidebar-open");
        byId("sidebarBackdrop").hidden = false;
        byId("sidebarOpen").setAttribute("aria-expanded", "true");
        byId("portalSidebar").querySelector(".portal-nav a")?.focus();
    }

    function closeSidebar() {
        if (!document.body.classList.contains("sidebar-open")) return;
        document.body.classList.remove("sidebar-open");
        byId("sidebarBackdrop").hidden = true;
        byId("sidebarOpen").setAttribute("aria-expanded", "false");
    }

    /* ---------- data ---------- */

    async function loadSummary() {
        const [summary, contactPayload] = await Promise.all([
            api.get("/portal/summary"),
            api.get("/auth/profile").catch(() => null)
        ]);
        state.data = summary;
        state.contact = contactPayload?.profile || null;
        const serverNow = time(summary.serverNow);
        state.clockOffset = serverNow ? serverNow - Date.now() : 0;
    }

    async function refresh() {
        const button = byId("refreshData");
        button.disabled = true;
        button.classList.add("is-spinning");
        try {
            await loadSummary();
            byId("portalAlert").hidden = true;
            renderChrome();
            renderProfile(state.view !== "profile");
            showView(false);
        } catch (error) {
            if (error.status === 401) { location.replace("login.html"); return; }
            showAlert(error.message, refresh);
        } finally {
            button.disabled = false;
            button.classList.remove("is-spinning");
        }
    }

    async function signOut() {
        document.querySelectorAll("[data-signout]").forEach((button) => { button.disabled = true; });
        try { await api.post("/auth/logout"); } catch { /* the session may already be gone */ }
        location.assign("login.html");
    }

    async function start() {
        try {
            const session = await api.get("/auth/me");
            const user = session?.user;
            if (!user) { location.replace("login.html"); return; }
            if (user.role === "admin") { location.replace("admin.html"); return; }
            state.user = user;
            state.prefs = { ...state.prefs, ...readStorage("prefs", {}) };
            state.read = new Set(readStorage("read", []));
            state.dismissed = new Set(readStorage("dismissed", []));
            await loadSummary();
            if (!parseHash().key) history.replaceState(null, "", `#${VIEWS[state.prefs.startView] ? state.prefs.startView : "dashboard"}`);
            byId("portalLoading").hidden = true;
            renderAll();
        } catch (error) {
            if (error.status === 401) { location.replace("login.html"); return; }
            byId("portalLoading").hidden = true;
            showAlert(error.message || "Unable to load your dashboard.", () => { byId("portalAlert").hidden = true; byId("portalLoading").hidden = false; start(); });
        }
    }

    /* ---------- events ---------- */

    window.addEventListener("hashchange", () => showView(true));
    document.addEventListener("click", (event) => {
        if (event.target.closest("[data-nav]")) closeSidebar();
    });
    byId("sidebarOpen").addEventListener("click", openSidebar);
    byId("sidebarClose").addEventListener("click", closeSidebar);
    byId("sidebarBackdrop").addEventListener("click", closeSidebar);
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && document.body.classList.contains("sidebar-open")) {
            closeSidebar();
            byId("sidebarOpen").focus();
        }
    });
    byId("refreshData").addEventListener("click", refresh);
    document.querySelectorAll("[data-signout]").forEach((button) => button.addEventListener("click", signOut));

    document.querySelectorAll("[data-exam-filter]").forEach((button) => button.addEventListener("click", () => setExamFilter(button.dataset.examFilter)));
    document.querySelectorAll("[data-resource-filter]").forEach((button) => button.addEventListener("click", () => setResourceFilter(button.dataset.resourceFilter)));
    document.querySelectorAll("[data-notification-filter]").forEach((button) => button.addEventListener("click", () => {
        state.notificationFilter = button.dataset.notificationFilter;
        renderNotifications();
    }));
    byId("markAllRead").addEventListener("click", () => {
        visibleNotifications().forEach((item) => state.read.add(item.id));
        writeStorage("read", [...state.read]);
        renderChrome();
        renderNotifications();
    });
    byId("restoreDismissed").addEventListener("click", () => {
        state.showDismissed = !state.showDismissed;
        renderNotifications();
    });

    const profileForm = byId("profileForm");
    byId("profileWhatsapp").addEventListener("input", (event) => {
        if (!event.currentTarget.value.trim()) byId("profileWhatsappConsent").checked = false;
    });
    profileForm.addEventListener("reset", (event) => {
        event.preventDefault();
        renderProfile();
        setStatus("profileStatus", "Changes discarded.");
    });
    profileForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const phoneNumber = byId("profilePhone").value.trim();
        const whatsappNumber = byId("profileWhatsapp").value.trim();
        const institution = byId("profileInstitution").value.trim();
        if (!phoneNumber || !PHONE_PATTERN.test(phoneNumber)) return setStatus("profileStatus", "Enter a valid primary phone number (7–20 digits, optional +).", "error");
        if (whatsappNumber && !PHONE_PATTERN.test(whatsappNumber)) return setStatus("profileStatus", "Enter a valid WhatsApp number or leave it blank.", "error");
        if (institution.length > 160) return setStatus("profileStatus", "Institution name must be 160 characters or fewer.", "error");
        const submit = profileForm.querySelector('button[type="submit"]');
        submit.disabled = true;
        setStatus("profileStatus", "Saving contact information…");
        try {
            const result = await api.put("/auth/profile", {
                phoneNumber,
                whatsappNumber,
                institution,
                whatsappUpdatesConsent: byId("profileWhatsappConsent").checked && Boolean(whatsappNumber)
            });
            await loadSummary().catch(() => {
                state.contact = { ...contact(), phoneNumber, whatsappNumber, institution, whatsappUpdatesConsent: result.whatsappUpdatesConsent };
            });
            renderChrome();
            renderProfile();
            setStatus("profileStatus", result.phoneNumberVerified
                ? "Contact information saved. Your primary phone number is verified."
                : "Contact information saved. Phone numbers remain unverified until administrator review.", "success");
        } catch (error) {
            if (error.status === 401) { location.replace("login.html"); return; }
            setStatus("profileStatus", error.message, "error");
        } finally {
            submit.disabled = false;
        }
    });

    const passwordForm = byId("passwordForm");
    byId("showPasswords").addEventListener("change", (event) => {
        for (const id of ["currentPassword", "newPassword", "confirmNewPassword"]) byId(id).type = event.currentTarget.checked ? "text" : "password";
    });
    passwordForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const currentPassword = byId("currentPassword").value;
        const newPassword = byId("newPassword").value;
        const confirmPassword = byId("confirmNewPassword").value;
        if (!currentPassword) return setStatus("passwordStatus", "Enter your current password.", "error");
        if (newPassword.length < 10) return setStatus("passwordStatus", "Use a new password with at least 10 characters.", "error");
        if (newPassword !== confirmPassword) return setStatus("passwordStatus", "The new passwords do not match.", "error");
        if (newPassword === currentPassword) return setStatus("passwordStatus", "Choose a new password that is different from your current password.", "error");
        const submit = passwordForm.querySelector('button[type="submit"]');
        submit.disabled = true;
        setStatus("passwordStatus", "Updating password…");
        try {
            await api.put("/auth/password", { currentPassword, newPassword, confirmPassword });
            passwordForm.reset();
            byId("showPasswords").dispatchEvent(new Event("change"));
            setStatus("passwordStatus", "Password updated. Other devices have been signed out.", "success");
        } catch (error) {
            if (error.status === 401 && /session/i.test(error.message)) { location.replace("login.html"); return; }
            setStatus("passwordStatus", error.message, "error");
        } finally {
            submit.disabled = false;
        }
    });

    byId("revokeSessions").addEventListener("click", async (event) => {
        if (!window.confirm("Sign out of SparkEd Pulse™ on every other device?")) return;
        const button = event.currentTarget;
        button.disabled = true;
        setStatus("sessionsStatus", "Signing out other devices…");
        try {
            await api.delete("/auth/sessions");
            setStatus("sessionsStatus", "All other devices have been signed out.", "success");
        } catch (error) {
            setStatus("sessionsStatus", error.message, "error");
        } finally {
            button.disabled = false;
        }
    });

    byId("preferencesForm").addEventListener("change", () => {
        state.prefs = {
            use24Hour: byId("pref24Hour").checked,
            showWelcomeNotice: byId("prefShowWelcomeTips").checked,
            startView: VIEWS[byId("prefStartView").value] ? byId("prefStartView").value : "dashboard"
        };
        writeStorage("prefs", state.prefs);
        renderChrome();
        setStatus("preferencesStatus", "Preferences saved on this device.", "success");
    });
    byId("preferencesForm").addEventListener("submit", (event) => event.preventDefault());

    start();
})();
