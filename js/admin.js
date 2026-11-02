(() => {
    "use strict";

    const api = window.SparkEdAPI;
    const byId = (id) => document.getElementById(id);

    const views = [
        "overview",
        "candidates",
        "attempts",
        "questions",
        "exams",
        "results",
        "emails",
        "settings"
    ];

    const titles = {
        overview: [
            "Dashboard overview",
            "Monitor candidates, examination activity and result processing."
        ],
        candidates: [
            "Registered candidates",
            "Review candidate accounts and registration details."
        ],
        attempts: [
            "Examination attempts",
            "Monitor active, submitted and completed examination sessions."
        ],
        questions: [
            "Question management",
            "Add and edit private examination-bank content."
        ],
        exams: [
            "Examination management",
            "Schedule, publish and manage candidate examinations."
        ],
        results: [
            "Result management",
            "Review, correct, approve and publish examination results."
        ],
        emails: [
            "Result email delivery",
            "Monitor publication notification delivery."
        ],
        settings: [
            "Administrator settings",
            "View account and platform configuration."
        ]
    };

    const subjectNames = {
        english: "English Language",
        biology: "Biology",
        chemistry: "Chemistry",
        physics: "Physics"
    };

    const state = {
        activeView: "overview",
        selectedResultId: null,
        pendingConfirmation: null,
        profile: null,
        examinations: [],
        credentials: [],
        generatedCredentials: new Map(),
        activeCredentialExamId: null,
        importRows: [],
        importImages: new Map(),
        importImageUrls: []
    };

    let currentImagePath = null;

    // --------------------------------------------------
    // GENERAL HELPERS
    // --------------------------------------------------

    function alert(message, kind = "info") {
        const element = byId("adminAlert");

        if (!element) {
            console.error(message);
            return;
        }

        element.textContent = message;
        element.className = `admin-alert ${kind}`;
        element.hidden = false;
    }

    function clearAlert() {
        const element = byId("adminAlert");
        if (element) element.hidden = true;
    }

    function textCell(value) {
        const cell = document.createElement("td");

        cell.textContent =
            value === null || value === undefined || value === ""
                ? "—"
                : String(value);

        return cell;
    }

    function button(label, action, id, style = "button-outline") {
        const element = document.createElement("button");

        element.type = "button";
        element.className = `button ${style}`;
        element.textContent = label;
        element.dataset.action = action;

        if (id !== undefined && id !== null) {
            element.dataset.id = id;
        }

        return element;
    }

    function rowWithActions(cells, actions = []) {
        const row = document.createElement("tr");

        cells.forEach((value) => {
            row.append(textCell(value));
        });

        if (actions.length) {
            const cell = document.createElement("td");
            const group = document.createElement("div");

            group.className = "admin-result-actions";

            actions.forEach((item) => {
                group.append(
                    button(
                        item.label,
                        item.action,
                        item.id,
                        item.style
                    )
                );
            });

            cell.append(group);
            row.append(cell);
        }

        return row;
    }

    function replaceRows(id, rows, emptyText, columns) {
        const body = byId(id);

        if (!body) {
            console.error(`Missing table body: ${id}`);
            return;
        }

        body.replaceChildren();

        if (!rows.length) {
            const row = document.createElement("tr");
            const cell = textCell(emptyText);

            cell.colSpan = columns;
            row.append(cell);
            body.append(row);

            return;
        }

        rows.forEach((row) => body.append(row));
    }

    function list(payload, key) {
        if (Array.isArray(payload)) return payload;

        if (Array.isArray(payload?.[key])) {
            return payload[key];
        }

        return [];
    }

    function date(value) {
        if (!value) return "—";

        const parsed = new Date(value);

        return Number.isNaN(parsed.getTime())
            ? String(value)
            : parsed.toLocaleString();
    }

    function debounce(callback, delay) {
        let timeout;

        return (...args) => {
            window.clearTimeout(timeout);

            timeout = window.setTimeout(() => {
                callback(...args);
            }, delay);
        };
    }

    // --------------------------------------------------
    // NAVIGATION
    // --------------------------------------------------

    function switchView(name) {
        if (!views.includes(name)) return;

        clearAlert();

        state.activeView = name;

        views.forEach((view) => {
            const section = byId(`view-${view}`);

            if (section) {
                section.hidden = view !== name;
                section.classList.toggle("active", view === name);
            }
        });

        document.querySelectorAll("[data-admin-view]").forEach((item) => {
            item.classList.toggle(
                "active",
                item.dataset.adminView === name
            );
        });

        if (byId("adminPageTitle")) {
            byId("adminPageTitle").textContent = titles[name][0];
        }

        if (byId("adminPageDescription")) {
            byId("adminPageDescription").textContent = titles[name][1];
        }

        loadView(name).catch(handleError);
    }

    // --------------------------------------------------
    // DASHBOARD OVERVIEW
    // --------------------------------------------------

    async function loadOverview() {
        const result = await api.get("/admin/overview");
        const stats = result.stats || result;

        byId("statCandidates").textContent = stats.candidates ?? 0;
        byId("statStarted").textContent = stats.started ?? 0;
        byId("statSubmissions").textContent = stats.submissions ?? 0;
        byId("statPending").textContent = stats.pendingApproval ?? 0;

        const rows = list(result, "recentSubmissions").map((item) => {
            return rowWithActions(
                [
                    item.candidateName || item.candidate?.fullName,
                    item.submissionReference,
                    date(item.submittedAt),
                    item.status
                ],
                [
                    {
                        label: "Review",
                        action: "open-result",
                        id: item.resultId || item.id
                    }
                ]
            );
        });

        replaceRows(
            "recentSubmissions",
            rows,
            "No submissions received yet.",
            5
        );
    }

    // --------------------------------------------------
    // CANDIDATE MANAGEMENT
    // --------------------------------------------------

    async function loadCandidates() {
        const payload = await api.get("/admin/candidates", {
            search: byId("candidateSearch").value.trim()
        });

        const candidates = list(payload, "candidates");

        const rows = candidates.map((candidate) => {
            return rowWithActions(
                [
                    candidate.fullName,
                    candidate.email,
                    candidate.jambYear || 2027,
                    date(candidate.createdAt),
                    candidate.disabledAt ? "Disabled" : "Active"
                ],
                [
                    {
                        label: candidate.disabledAt ? "Enable" : "Disable",
                        action: "toggle-candidate",
                        id: candidate.id,
                        style: candidate.disabledAt
                            ? "button-primary"
                            : "button-outline"
                    }
                ]
            );
        });

        replaceRows(
            "candidateTableBody",
            rows,
            "No candidates match this search.",
            6
        );
    }

    async function createCandidate(event) {
        event.preventDefault();

        const form = event.currentTarget;

        if (!form.reportValidity()) return;

        const submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;

        try {
            const response = await api.post("/admin/candidates", {
                fullName: byId("newCandidateName").value.trim(),
                email: byId("newCandidateEmail").value.trim()
            });

            form.reset();

            alert(
                `Candidate invitation sent to ${response.candidate.email}.`,
                "success"
            );

            await loadCandidates();
        } finally {
            submit.disabled = false;
        }
    }

    // --------------------------------------------------
    // EXAMINATION ATTEMPTS
    // --------------------------------------------------

    async function loadAttempts() {
        const payload = await api.get("/admin/attempts", {
            search: byId("attemptSearch").value.trim(),
            status: byId("attemptStatusFilter").value
        });

        const rows = list(payload, "attempts").map((attempt) => {
            return rowWithActions(
                [
                    attempt.candidateName || attempt.candidate?.fullName,
                    attempt.submissionReference || attempt.id,
                    date(attempt.startedAt),
                    date(attempt.submittedAt),
                    attempt.status
                ],
                attempt.resultId
                    ? [
                        {
                            label: "Review",
                            action: "open-result",
                            id: attempt.resultId
                        }
                    ]
                    : []
            );
        });

        replaceRows(
            "attemptTableBody",
            rows,
            "No examination attempts found.",
            6
        );
    }

    // --------------------------------------------------
    // QUESTION MANAGEMENT
    // --------------------------------------------------

    function questionActions(question) {
        return [
            {
                label: "Edit",
                action: "edit-question",
                id: question.id
            },
            {
                label: question.published ? "Unpublish" : "Publish",
                action: "toggle-question",
                id: question.id,
                style: "button-outline"
            }
        ];
    }

    async function loadQuestions() {
        const [payload, examPayload] = await Promise.all([api.get("/admin/questions", {
            subject: byId("questionSubjectFilter").value,
            type: byId("questionTypeFilter").value,
            topic: byId("questionTopicFilter").value.trim()
        }), api.get("/admin/exams")]);
        const importExamSelect = byId("bulkImportExam");
        const currentExam = importExamSelect.value;
        importExamSelect.replaceChildren(new Option("Do not assign yet", ""));
        list(examPayload, "examinations").filter((exam) => ["draft", "scheduled"].includes(exam.publicationState)).forEach((exam) => {
            importExamSelect.add(new Option(`${exam.name} (${exam.publicationState})`, exam.id));
        });
        if ([...importExamSelect.options].some((option) => option.value === currentExam)) importExamSelect.value = currentExam;

        const questions = list(payload, "questions");

        const rows = questions.map((question) => {
            return rowWithActions(
                [
                    question.id,
                    subjectNames[question.subject] || question.subject,
                    question.prompt,
                    (question.type || "multiple_choice").replaceAll("_", " "),
                    question.difficulty || "unspecified",
                    question.published ? "Published" : "Draft"
                ],
                questionActions(question)
            );
        });

        replaceRows(
            "questionTableBody",
            rows,
            "No questions found for these filters.",
            7
        );
    }

    function renderQuestionImportPreview() {
        const container = byId("questionImportPreview");
        state.importImageUrls.forEach((url) => URL.revokeObjectURL(url));
        state.importImageUrls = [];
        container.replaceChildren();
        let validCount = 0;
        state.importRows.forEach((item, index) => {
            const card = document.createElement("article");
            card.className = `question-import-row${item.errors?.length ? " invalid" : " valid"}`;
            const heading = document.createElement("div");
            heading.className = "question-import-row-heading";
            const title = document.createElement("strong");
            title.textContent = `Row ${item.rowNumber}: ${item.question?.subject || "Unknown subject"}`;
            const stateLabel = document.createElement("span");
            stateLabel.textContent = item.errors?.length ? "Needs correction" : "Valid draft";
            heading.append(title, stateLabel);

            const editor = document.createElement("textarea");
            editor.rows = 7;
            editor.setAttribute("aria-label", `Edit imported question row ${item.rowNumber} as JSON`);
            editor.value = JSON.stringify(item.question, null, 2);
            editor.addEventListener("input", () => {
                try {
                    item.question = JSON.parse(editor.value);
                    item.jsonError = "";
                } catch {
                    item.jsonError = "Enter valid JSON to edit this row.";
                }
                byId("commitQuestionImport").disabled = !state.importRows.some((row) => !row.errors?.length && !row.jsonError);
            });

            const errors = document.createElement("ul");
            errors.className = "question-import-errors";
            (item.jsonError ? [item.jsonError] : item.errors || []).forEach((message) => {
                const errorItem = document.createElement("li");
                errorItem.textContent = message;
                errors.append(errorItem);
            });
            const imageFile = state.importImages.get(questionImageKey(item.question?.questionNumber));
            if (imageFile) {
                const image = document.createElement("img");
                const previewUrl = URL.createObjectURL(imageFile);
                state.importImageUrls.push(previewUrl);
                image.src = previewUrl;
                image.alt = `Preview for question ${item.question.questionNumber}`;
                image.className = "question-import-image-preview";
                card.append(image);
            }
            const remove = button("Remove", "remove-import-row", String(index), "button-outline");
            remove.addEventListener("click", () => {
                state.importRows.splice(index, 1);
                renderQuestionImportPreview();
            });
            card.append(heading, editor, errors, remove);
            container.append(card);
            if (!item.errors?.length && !item.jsonError) validCount += 1;
        });
        byId("commitQuestionImport").disabled = validCount === 0;
        byId("questionImportStatus").textContent = state.importRows.length
            ? `${validCount} valid draft(s); ${state.importRows.length - validCount} row(s) need correction or removal.`
            : "";
    }

    async function previewQuestionImport() {
        const file = byId("questionImportFile").files[0];
        const source = byId("questionImportText").value.trim();
        const imageFiles = [...byId("questionImportImages").files];
        let response;
        if (file) {
            const form = new FormData();
            form.append("file", file);
            response = await api.upload("/admin/questions/import/preview", form);
        } else {
            const content = source || JSON.stringify({ questions: state.importRows.map((item) => item.question) });
            if (!content || content === "{\"questions\":[]}") throw new Error("Choose a question file or paste CSV/JSON first.");
            const format = !source || source.startsWith("[") || source.startsWith("{") ? "json" : "csv";
            response = await api.post("/admin/questions/import/preview", { format, content });
        }
        state.importRows = list(response, "rows");
        state.importImages = new Map();
        const unmatchedImages = [];
        for (const imageFile of imageFiles) {
            const key = questionImageKey(imageFile.name);
            const match = state.importRows.find((item) => questionImageKey(item.question?.questionNumber) === key);
            if (match) state.importImages.set(key, imageFile);
            else unmatchedImages.push(imageFile.name);
        }
        byId("questionImportFile").value = "";
        byId("questionImportImages").value = "";
        byId("questionImportText").value = "";
        renderQuestionImportPreview();
        if (unmatchedImages.length) byId("questionImportStatus").textContent += ` Unmatched image file(s): ${unmatchedImages.join(", ")}. Use matching question-number filenames.`;
    }

    async function commitQuestionImport() {
        const rows = state.importRows.filter((item) => !item.errors?.length && !item.jsonError);
        if (!rows.length) throw new Error("There are no valid questions to save.");
        const buttonElement = byId("commitQuestionImport");
        buttonElement.disabled = true;
        try {
            const ready = [];
            for (const item of rows) {
                const question = { ...item.question };
                const imageFile = state.importImages.get(questionImageKey(question.questionNumber));
                if (imageFile) {
                    const form = new FormData();
                    form.append("image", imageFile);
                    const uploaded = await api.upload("/admin/questions/assets", form);
                    question.imagePath = uploaded.path;
                    if (!question.imageCaption) question.imageCaption = imageFile.name;
                }
                ready.push({ rowNumber: item.rowNumber, question });
            }
            const response = await api.post("/admin/questions/import/commit", {
                rows: ready,
                examId: byId("bulkImportExam").value || null
            });
            const failures = list(response, "results").filter((item) => item.status === "failed");
            byId("questionImportStatus").textContent = `${response.imported || 0} question(s) saved as drafts; ${response.failed || 0} failed.${failures.length ? ` First error: ${failures[0].error}` : ""}`;
            state.importRows = [];
            state.importImages.clear();
            byId("questionImportPreview").replaceChildren();
            await loadQuestions();
        } finally {
            buttonElement.disabled = false;
        }
    }

    function downloadQuestionTemplate() {
        const headers = ["questionNumber", "subject", "topic", "question", "optionA", "optionB", "optionC", "optionD", "correctAnswer", "explanation", "marks", "difficulty", "type", "passage", "tableData", "imagePath", "imageCaption"];
        const example = ["1", "biology", "cells", "Example question?", "Option A", "Option B", "Option C", "Option D", "A", "Explanation", "1", "easy", "multiple_choice", "", "", "", ""];
        const csv = [headers, example].map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\r\n");
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "sparked-pulse-question-template.csv";
        link.click();
        URL.revokeObjectURL(url);
    }

    function questionImageKey(value) {
        return String(value || "")
            .replace(/\.[^.]+$/, "")
            .trim()
            .replace(/^q[-_]?/i, "")
            .replace(/^0+(?=\d)/, "")
            .toLowerCase();
    }

    async function saveQuestion(event) {
        event.preventDefault();

        const form = event.currentTarget;

        if (!form.reportValidity()) return;

        const questionId = byId("questionId").value;
        const imageFile = byId("editorImage").files[0];

        let imagePath = currentImagePath;

        if (imageFile) {
            const upload = new FormData();

            upload.append("image", imageFile);

            const uploaded = await api.upload(
                "/admin/questions/assets",
                upload
            );

            imagePath = uploaded.path;
        }

        const question = {
            subject: byId("editorSubject").value,
            type: byId("editorType").value,
            topic: byId("editorTopic").value.trim() || null,
            passage: byId("editorPassage").value.trim() || null,
            prompt: byId("editorQuestion").value.trim(),
            tableData: null,
            imagePath: imagePath || null,
            imageCaption: byId("editorImageCaption").value.trim() || null,

            options: {
                A: byId("editorOptionA").value.trim(),
                B: byId("editorOptionB").value.trim(),
                C: byId("editorOptionC").value.trim(),
                D: byId("editorOptionD").value.trim()
            },

            correctAnswer: byId("editorCorrectAnswer").value,
            marks: Number(byId("editorMarks").value),
            difficulty: byId("editorDifficulty").value,
            explanation: byId("editorExplanation").value.trim(),
            published: byId("editorPublished").checked
        };

        const tableData = byId("editorTableData").value.trim();

        if (tableData) {
            try {
                question.tableData = JSON.parse(tableData);

                if (
                    !Array.isArray(question.tableData.headers) ||
                    !Array.isArray(question.tableData.rows)
                ) {
                    throw new Error();
                }
            } catch {
                byId("editorTableData").setCustomValidity(
                    "Enter JSON with headers and rows arrays."
                );

                byId("editorTableData").reportValidity();

                byId("editorTableData").setCustomValidity("");

                return;
            }
        }

        if (questionId) {
            await api.put(
                `/admin/questions/${encodeURIComponent(questionId)}`,
                question
            );
        } else {
            await api.post("/admin/questions", question);
        }

        byId("questionEditor").hidden = true;

        form.reset();

        byId("questionId").value = "";
        currentImagePath = null;

        alert(
            "Question saved to the private examination bank.",
            "success"
        );

        await loadQuestions();
    }

    // --------------------------------------------------
    // EXAMINATION SETTINGS
    // --------------------------------------------------

    async function loadSettings() {
        const payload = await api.get("/admin/settings");
        const settings = payload.settings || payload;

        byId("examName").value =
            settings.name || "SparkEd Pulse 2027 CBT Examination";

        byId("examYear").value = settings.jambYear || 2027;

        byId("examDuration").value =
            settings.durationMinutes || 120;

        byId("examTotalQuestions").value =
            settings.questionLimit ?? "";

        byId("randomizeQuestions").checked =
            Boolean(settings.randomizeQuestions);

        byId("randomizeOptions").checked =
            Boolean(settings.randomizeOptions);

        byId("enableReview").checked =
            settings.allowReview !== false;

        byId("adminDisplayName").value =
            state.profile?.fullName || "";

        byId("adminEmail").value =
            state.profile?.email || "";
    }

    function selectedValues(select) {
        return [...select.selectedOptions].map((option) => option.value);
    }

    function populateSelect(id, items, labelFor) {
        const select = byId(id);
        const selected = new Set(selectedValues(select));
        select.replaceChildren();
        items.forEach((item) => {
            const option = document.createElement("option");
            option.value = item.id;
            option.textContent = labelFor(item);
            option.selected = selected.has(item.id);
            select.append(option);
        });
    }

    function localDateTime(value) {
        if (!value) return "";
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) return "";
        return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16);
    }

    function resetScheduledExamForm() {
        byId("examScheduleForm").reset();
        byId("scheduledExamId").value = "";
        byId("cancelScheduledExamEdit").hidden = true;
        byId("examScheduleForm").querySelector('[data-schedule-status="scheduled"]').textContent = "Save as scheduled";
        updateSubjectQuestionTotal();
    }

    async function loadExams() {
        const [examPayload, candidatePayload, cohortPayload, questionPayload] = await Promise.all([
            api.get("/admin/exams"),
            api.get("/admin/candidates"),
            api.get("/admin/cohorts"),
            api.get("/admin/questions")
        ]);
        const examinations = list(examPayload, "examinations");
        const candidates = list(candidatePayload, "candidates");
        const cohorts = list(cohortPayload, "cohorts");
        state.examinations = examinations;
        populateSelect("scheduledExamCandidates", candidates, (item) => `${item.fullName} <${item.email}>`);
        populateSelect("cohortCandidates", candidates, (item) => `${item.fullName} <${item.email}>`);
        populateSelect("scheduledExamCohorts", cohorts, (item) => item.name);
        populateSelect("scheduledExamQuestions", list(questionPayload, "questions").filter((item) => item.published), (item) => `${subjectNames[item.subject] || item.subject} · ${item.prompt.slice(0, 100)}`);

        const rows = examinations.map((exam) => {
            const actions = [];
            if (["draft", "scheduled"].includes(exam.publicationState)) {
                actions.push({ label: "Edit", action: "edit-exam", id: exam.id });
            }
            if (["scheduled", "published"].includes(exam.publicationState)) {
                actions.push({ label: "Manage PINs", action: "credentials-exam", id: exam.id });
            }
            if (exam.publicationState === "draft") {
                actions.push({ label: "Schedule", action: "schedule-exam", id: exam.id });
            } else if (exam.publicationState === "scheduled") {
                actions.push({ label: "Publish", action: "publish-exam", id: exam.id, style: "button-primary" });
            } else if (exam.publicationState === "published" && exam.status === "published") {
                actions.push({ label: "Unpublish", action: "unpublish-exam", id: exam.id });
            }
            if (!["completed", "cancelled"].includes(exam.status)) {
                actions.push({ label: "Cancel", action: "cancel-exam", id: exam.id });
            }
            return rowWithActions(
                [
                    exam.name,
                    `${date(exam.startsAt)} – ${date(exam.closesAt)}`,
                    (exam.subjects || []).map((subject) => subjectNames[subject] || subject).join(", "),
                    `${exam.candidateIds.length} candidates, ${exam.cohorts.length} cohorts`,
                    exam.status
                ],
                actions
            );
        });
        replaceRows("scheduledExamTableBody", rows, "No scheduled examinations yet.", 6);

        const cohortRows = cohorts.map((cohort) => rowWithActions([
            cohort.name,
            cohort.candidateIds.length
        ]));
        replaceRows("cohortTableBody", cohortRows, "No cohorts created yet.", 2);
    }

    function renderCredentialRows() {
        const body = byId("examCredentialTableBody");
        body.replaceChildren();
        if (!state.credentials.length) {
            const row = document.createElement("tr");
            const cell = textCell("No examination credentials have been issued.");
            cell.colSpan = 9;
            row.append(cell);
            body.append(row);
            return;
        }
        state.credentials.forEach((credential) => {
            const row = document.createElement("tr");
            const selectCell = document.createElement("td");
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.dataset.credentialId = credential.id;
            checkbox.setAttribute("aria-label", `Select credential for ${credential.candidateName}`);
            selectCell.append(checkbox);
            row.append(selectCell);
            [credential.candidateName, credential.candidateId, credential.examinationNumber].forEach((value) => row.append(textCell(value)));

            const pinCell = document.createElement("td");
            const pin = state.generatedCredentials.get(`${state.activeCredentialExamId}:${credential.candidateId}`)?.pin;
            const pinText = document.createElement("span");
            pinText.className = "credential-pin";
            pinText.textContent = pin || "Hidden; generate again to reveal";
            pinCell.append(pinText);
            row.append(pinCell);
            row.append(textCell(`${date(credential.validFrom)} – ${date(credential.validUntil)}`));
            row.append(textCell(credential.status));
            row.append(textCell(credential.emailStatus === "not_sent" ? "Not sent" : credential.emailStatus));

            const actionsCell = document.createElement("td");
            const actions = document.createElement("div");
            actions.className = "admin-result-actions";
            if (pin) actions.append(button("Copy PIN", "copy-exam-pin", credential.candidateId, "button-outline"));
            if (credential.status === "issued") actions.append(button("Revoke", "revoke-exam-credential", credential.id, "button-outline"));
            actionsCell.append(actions);
            row.append(actionsCell);
            body.append(row);
        });
    }

    async function openCredentialManager(examId) {
        const exam = state.examinations.find((item) => item.id === examId);
        if (!exam) return;
        state.activeCredentialExamId = examId;
        byId("credentialExamId").value = examId;
        byId("credentialExamTitle").textContent = `Candidate access: ${exam.name}`;
        byId("credentialEmailStatus").textContent = "";
        byId("examCredentialPanel").hidden = false;
        await loadCredentials();
        byId("examCredentialPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    }

    async function loadCredentials() {
        const examId = state.activeCredentialExamId;
        if (!examId) return;
        const [payload, candidatePayload] = await Promise.all([
            api.get(`/admin/exams/${encodeURIComponent(examId)}/credentials`),
            api.get("/admin/candidates")
        ]);
        state.credentials = list(payload, "credentials");
        populateSelect("credentialCandidateSelect", list(candidatePayload, "candidates"), (item) => `${item.fullName} <${item.email}>`);
        renderCredentialRows();
    }

    async function generateExamCredentials() {
        const examId = state.activeCredentialExamId;
        const candidateIds = selectedValues(byId("credentialCandidateSelect"));
        if (!candidateIds.length) throw new Error("Select one or more eligible candidates first.");
        const validUntil = byId("credentialValidUntil").value
            ? new Date(byId("credentialValidUntil").value).toISOString()
            : null;
        const buttonElement = byId("generateCredentialsButton");
        buttonElement.disabled = true;
        try {
            const response = await api.post(`/admin/exams/${encodeURIComponent(examId)}/credentials`, { candidateIds, validUntil });
            for (const credential of response.credentials || []) {
                state.generatedCredentials.set(`${examId}:${credential.candidate_id}`, {
                    examinationNumber: credential.examination_number,
                    pin: credential.pin
                });
            }
            byId("credentialEmailStatus").textContent = `${(response.credentials || []).length} credential(s) generated. PINs are shown once in this page; no email was sent.`;
            await loadCredentials();
        } finally {
            buttonElement.disabled = false;
        }
    }

    async function emailSelectedCredentials() {
        const credentialIds = [...byId("examCredentialTableBody").querySelectorAll("input[data-credential-id]:checked")]
            .map((checkbox) => checkbox.dataset.credentialId);
        if (!credentialIds.length) throw new Error("Select one or more issued credentials to email.");
        const buttonElement = byId("sendCredentialsButton");
        buttonElement.disabled = true;
        try {
            const response = await api.post(`/admin/exams/${encodeURIComponent(state.activeCredentialExamId)}/credentials/send`, { credentialIds });
            const sent = (response.results || []).filter((item) => item.status === "sent").length;
            const failed = (response.results || []).length - sent;
            byId("credentialEmailStatus").textContent = failed
                ? `${sent} email(s) sent, ${failed} failed. Check delivery status and retry failed messages after correcting email configuration.`
                : `${sent} email(s) sent. Provider delivery status may update later.`;
            await loadCredentials();
        } finally {
            buttonElement.disabled = false;
        }
    }

    function exportCredentialRegister() {
        const rows = [["Candidate name", "Candidate ID", "Examination number", "PIN", "Status", "Valid until", "Email status"]];
        for (const credential of state.credentials) {
            const pin = state.generatedCredentials.get(`${state.activeCredentialExamId}:${credential.candidateId}`)?.pin || "";
            rows.push([credential.candidateName, credential.candidateId, credential.examinationNumber, pin, credential.status, credential.validUntil, credential.emailStatus]);
        }
        const csv = rows.map((row) => row.map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",")).join("\r\n");
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "sparked-pulse-exam-access.csv";
        link.click();
        URL.revokeObjectURL(url);
    }

    async function saveScheduledExam(event) {
        event.preventDefault();
        const form = event.currentTarget;
        if (!form.reportValidity()) return;
        const startsAtValue = byId("scheduledExamStartsAt").value;
        const closesAtValue = byId("scheduledExamClosesAt").value;
        const subjects = [...document.querySelectorAll('input[name="scheduledSubject"]:checked')].map((item) => item.value);
        const subjectQuestionCounts = Object.fromEntries(subjects.map((subject) => [subject, Number(document.querySelector(`[data-subject-count="${subject}"]`).value)]));
        if (!subjects.length) throw new Error("Choose at least one subject.");
        if (!startsAtValue || !closesAtValue) throw new Error("Choose both an examination start and closing time.");
        const examId = byId("scheduledExamId").value;
        const body = {
            name: byId("scheduledExamName").value.trim(),
            description: byId("scheduledExamDescription").value.trim(),
            instructions: byId("scheduledExamInstructions").value.trim(),
            startsAt: new Date(startsAtValue).toISOString(),
            closesAt: new Date(closesAtValue).toISOString(),
            durationMinutes: Number(byId("scheduledExamDuration").value),
            questionCount: Object.values(subjectQuestionCounts).reduce((sum, count) => sum + count, 0),
            subjectQuestionCounts,
            questionIds: selectedValues(byId("scheduledExamQuestions")),
            calculatorAllowed: byId("scheduledExamCalculator").checked,
            randomizeQuestions: byId("scheduledExamRandomizeQuestions").checked,
            randomizeOptions: byId("scheduledExamRandomizeOptions").checked,
            subjects,
            candidateIds: selectedValues(byId("scheduledExamCandidates")),
            cohortIds: selectedValues(byId("scheduledExamCohorts")),
            status: event.submitter?.dataset.scheduleStatus === "scheduled" ? "scheduled" : "draft"
        };
        const submitButtons = [...form.querySelectorAll('button[type="submit"]')];
        submitButtons.forEach((buttonElement) => { buttonElement.disabled = true; });
        try {
            if (examId) await api.put(`/admin/exams/${encodeURIComponent(examId)}`, body);
            else await api.post("/admin/exams", body);
            resetScheduledExamForm();
            alert(body.status === "scheduled" ? "Examination saved as scheduled. Publish it to make it available to eligible candidates." : "Examination saved as a draft.", "success");
            await loadExams();
        } finally {
            submitButtons.forEach((buttonElement) => { buttonElement.disabled = false; });
        }
    }

    function updateSubjectQuestionTotal() {
        let total = 0;
        document.querySelectorAll('input[name="scheduledSubject"]').forEach((checkbox) => {
            const count = document.querySelector(`[data-subject-count="${checkbox.value}"]`);
            count.disabled = !checkbox.checked;
            if (checkbox.checked) total += Number(count.value) || 0;
        });
        byId("scheduledExamQuestionCount").value = total;
    }

    async function saveCohort(event) {
        event.preventDefault();
        const form = event.currentTarget;
        if (!form.reportValidity()) return;
        const buttonElement = form.querySelector('button[type="submit"]');
        buttonElement.disabled = true;
        try {
            await api.post("/admin/cohorts", {
                name: byId("cohortName").value.trim(),
                description: byId("cohortDescription").value.trim(),
                candidateIds: selectedValues(byId("cohortCandidates"))
            });
            form.reset();
            alert("Candidate cohort created.", "success");
            await loadExams();
        } finally {
            buttonElement.disabled = false;
        }
    }

    function editScheduledExam(id) {
        const exam = state.examinations.find((item) => item.id === id);
        if (!exam) return;
        byId("scheduledExamId").value = exam.id;
        byId("scheduledExamName").value = exam.name;
        byId("scheduledExamDescription").value = exam.description || "";
        byId("scheduledExamInstructions").value = exam.instructions || "";
        byId("scheduledExamStartsAt").value = localDateTime(exam.startsAt);
        byId("scheduledExamClosesAt").value = localDateTime(exam.closesAt);
        byId("scheduledExamDuration").value = exam.durationMinutes;
        byId("scheduledExamQuestionCount").value = exam.questionCount;
        document.querySelectorAll('input[name="scheduledSubject"]').forEach((item) => {
            item.checked = exam.subjects.includes(item.value);
            const count = document.querySelector(`[data-subject-count="${item.value}"]`);
            count.value = exam.subjectQuestionCounts?.[item.value] || 0;
            count.disabled = !item.checked;
        });
        const selectedQuestionIds = new Set(exam.questionIds || []);
        [...byId("scheduledExamQuestions").options].forEach((option) => {
            option.selected = selectedQuestionIds.has(option.value);
        });
        byId("scheduledExamCalculator").checked = Boolean(exam.calculatorAllowed);
        byId("scheduledExamRandomizeQuestions").checked = Boolean(exam.randomizeQuestions);
        byId("scheduledExamRandomizeOptions").checked = Boolean(exam.randomizeOptions);
        for (const [selectId, selected] of [
            ["scheduledExamCandidates", exam.candidateIds],
            ["scheduledExamCohorts", exam.cohorts.map((cohort) => cohort.id)]
        ]) {
            const selectedIds = new Set(selected);
            [...byId(selectId).options].forEach((option) => { option.selected = selectedIds.has(option.value); });
        }
        byId("cancelScheduledExamEdit").hidden = false;
        byId("examScheduleForm").querySelector('[data-schedule-status="scheduled"]').textContent = "Save changes";
        byId("examScheduleForm").scrollIntoView({ behavior: "smooth", block: "start" });
    }

    async function transitionScheduledExam(id, action) {
        const labels = { schedule: "schedule", publish: "publish", unpublish: "unpublish", cancel: "cancel" };
        const message = action === "publish"
            ? "Eligible candidates will be able to access this examination during its permitted window."
            : action === "unpublish"
                ? "Candidates will no longer be able to start this examination. Active attempts prevent unpublishing."
                : action === "cancel"
                    ? "This examination will no longer accept new attempts. Existing attempts are preserved."
                    : "This examination will be marked as scheduled but will not yet be available to candidates.";
        confirmAction(`${labels[action][0].toUpperCase()}${labels[action].slice(1)} examination?`, message, async () => {
            await api.post(`/admin/exams/${encodeURIComponent(id)}/${action}`, {});
            alert(`Examination ${action}d.`, "success");
            await loadExams();
        });
    }

    // --------------------------------------------------
    // RESULT MANAGEMENT
    // --------------------------------------------------

    async function loadResults() {
        const payload = await api.get("/admin/results", {
            search: byId("resultSearch").value.trim(),
            status: byId("resultStatusFilter").value
        });

        const rows = list(payload, "results").map((result) => {
            return rowWithActions(
                [
                    result.candidateName || result.candidate?.fullName,
                    result.scores?.english ?? "—",
                    result.scores?.biology ?? "—",
                    result.scores?.chemistry ?? "—",
                    result.scores?.physics ?? "—",
                    result.aggregate ?? "—",
                    result.status
                ],
                [
                    {
                        label: "Open",
                        action: "open-result",
                        id: result.id
                    }
                ]
            );
        });

        replaceRows(
            "resultTableBody",
            rows,
            "No results match this search.",
            8
        );
    }

    async function openResult(id) {
        const response = await api.get(
            `/admin/results/${encodeURIComponent(id)}`
        );

        const result = response.result || response;

        state.selectedResultId = result.id;

        const scores = result.scores || {};

        ["english", "biology", "chemistry", "physics"].forEach((subject) => {
            byId(
                `result${subject[0].toUpperCase()}${subject.slice(1)}`
            ).textContent = scores[subject] ?? "—";
        });

        byId("resultAggregate").textContent =
            result.aggregate ?? "—";

        byId("resultCandidateName").textContent =
            result.candidate?.fullName ||
            result.candidateName ||
            "Candidate";

        byId("resultCandidateEmail").textContent =
            result.candidate?.email ||
            result.email ||
            "";

        byId("adminReviewNotes").value =
            result.reviewNotes || "";

        renderCorrectionFields(scores);

        byId("resultDetailPanel").hidden = false;

        byId("resultDetailPanel").scrollIntoView({
            behavior: "smooth",
            block: "nearest"
        });
    }

    function renderCorrectionFields(scores) {
        let form = byId("resultCorrectionForm");

        if (!form) {
            form = document.createElement("form");
            form.id = "resultCorrectionForm";

            const heading = document.createElement("h4");

            heading.textContent = "Correct scores (if needed)";

            const grid = document.createElement("div");

            grid.className = "form-row";

            for (const subject of [
                "english",
                "biology",
                "chemistry",
                "physics"
            ]) {
                const group = document.createElement("div");
                group.className = "form-group";

                const label = document.createElement("label");
                const input = document.createElement("input");

                label.htmlFor = `corrected-${subject}`;
                label.textContent = subjectNames[subject];

                input.id = `corrected-${subject}`;
                input.name = subject;
                input.type = "number";
                input.min = "0";
                input.step = "0.01";
                input.required = true;

                group.append(label, input);
                grid.append(group);
            }

            const save = document.createElement("button");

            save.type = "submit";
            save.className = "button button-outline";
            save.textContent = "Save score corrections";

            form.append(heading, grid, save);

            byId("resultDetailPanel").insertBefore(
                form,
                byId("resultDetailPanel").querySelector(".form-group")
            );

            form.addEventListener("submit", (event) => {
                saveCorrections(event).catch(handleError);
            });
        }

        ["english", "biology", "chemistry", "physics"].forEach((subject) => {
            byId(`corrected-${subject}`).value =
                scores[subject] ?? 0;
        });
    }

    async function saveCorrections(event) {
        event.preventDefault();

        const form = event.currentTarget;

        if (
            !state.selectedResultId ||
            !form.reportValidity()
        ) {
            return;
        }

        const scores = Object.fromEntries(
            ["english", "biology", "chemistry", "physics"].map((subject) => {
                return [
                    subject,
                    Number(byId(`corrected-${subject}`).value)
                ];
            })
        );

        await api.put(
            `/admin/results/${encodeURIComponent(state.selectedResultId)}/scores`,
            {
                scores,
                notes: byId("adminReviewNotes").value.trim()
            }
        );

        alert(
            "Score corrections saved. The result remains unpublished until approved.",
            "success"
        );

        await loadResults();
        await openResult(state.selectedResultId);
    }

    // --------------------------------------------------
    // EMAIL MANAGEMENT
    // --------------------------------------------------

    async function loadEmails() {
        const payload = await api.get("/admin/emails", {
            search: byId("emailSearch").value.trim(),
            status: byId("emailStatusFilter").value
        });

        const rows = list(payload, "emails").map((item) => {
            return rowWithActions(
                [
                    item.candidateName,
                    item.recipient,
                    item.emailType,
                    date(item.sentAt),
                    item.status,
                    item.reference
                ],
                item.status === "failed"
                    ? [
                        {
                            label: "Retry",
                            action: "retry-email",
                            id: item.id,
                            style: "button-outline"
                        }
                    ]
                    : []
            );
        });

        replaceRows(
            "emailTableBody",
            rows,
            "No email deliveries found.",
            7
        );
    }

    // --------------------------------------------------
    // VIEW LOADER
    // --------------------------------------------------

    async function loadView(name) {
        if (name === "overview") return loadOverview();
        if (name === "candidates") return loadCandidates();
        if (name === "attempts") return loadAttempts();
        if (name === "questions") return loadQuestions();
        if (name === "exams") return Promise.all([loadExams(), loadSettings()]);
        if (name === "results") return loadResults();
        if (name === "emails") return loadEmails();

        if (name === "settings") {
            byId("adminDisplayName").value =
                state.profile?.fullName || "";

            byId("adminEmail").value =
                state.profile?.email || "";
        }
    }

    // --------------------------------------------------
    // ERROR HANDLING
    // --------------------------------------------------

    function handleError(error) {
        console.error("SparkEd administrator error:", error);

        if (error?.status === 401 || error?.status === 403) {
            alert(
                "Your administrator session is no longer valid. Please sign in again.",
                "error"
            );

            window.setTimeout(() => {
                location.replace("login.html");
            }, 1200);

            return;
        }

        alert(
            error?.message ||
            "The requested administrator action failed.",
            "error"
        );
    }

    // --------------------------------------------------
    // CONFIRMATION MODAL
    // --------------------------------------------------

    function confirmAction(title, message, action) {
        state.pendingConfirmation = action;

        byId("adminConfirmTitle").textContent = title;
        byId("adminConfirmMessage").textContent = message;

        byId("adminConfirmModal").hidden = false;
        byId("confirmAdminAction").focus();
    }

    // --------------------------------------------------
    // ACTION HANDLER
    // --------------------------------------------------

    async function handleAction(action, id) {
        if (action === "toggle-candidate") {
            confirmAction(
                "Change candidate access?",
                "This change affects the candidate's ability to sign in.",
                async () => {
                    await api.post(
                        `/admin/candidates/${encodeURIComponent(id)}/toggle-access`
                    );

                    await loadCandidates();
                }
            );

        } else if (action === "edit-question") {
            const response = await api.get(
                `/admin/questions/${encodeURIComponent(id)}`
            );

            const question = response.question || response;

            byId("questionId").value = question.id;

            byId("questionEditorTitle").textContent =
                "Edit examination question";

            byId("editorSubject").value = question.subject;
            byId("editorType").value = question.type;
            byId("editorDifficulty").value = question.difficulty || "unspecified";

            byId("editorPassage").value =
                question.passage || "";

            byId("editorQuestion").value =
                question.prompt || "";

            currentImagePath =
                question.imagePath || null;

            byId("editorTopic").value =
                question.topic || "";

            byId("editorTableData").value =
                question.tableData
                    ? JSON.stringify(question.tableData, null, 2)
                    : "";

            byId("editorImageCaption").value =
                question.imageCaption || "";

            byId("editorOptionA").value =
                question.options?.A || "";

            byId("editorOptionB").value =
                question.options?.B || "";

            byId("editorOptionC").value =
                question.options?.C || "";

            byId("editorOptionD").value =
                question.options?.D || "";

            byId("editorCorrectAnswer").value =
                question.correctAnswer || "";

            byId("editorMarks").value =
                question.marks || 1;

            byId("editorExplanation").value =
                question.explanation || "";

            byId("editorPublished").checked =
                Boolean(question.published);

            byId("passageEditorGroup").hidden =
                question.type !== "passage";

            byId("questionEditor").hidden = false;

            byId("questionEditor").scrollIntoView({
                behavior: "smooth",
                block: "nearest"
            });

        } else if (action === "toggle-question") {
            confirmAction(
                "Change question publication?",
                "Only published questions are available to newly started examinations.",
                async () => {
                    await api.post(
                        `/admin/questions/${encodeURIComponent(id)}/toggle-publication`
                    );

                    await loadQuestions();
                }
            );

        } else if (action === "open-result") {
            await openResult(id);

        } else if (action === "retry-email") {
            confirmAction(
                "Retry this email?",
                "A new delivery attempt will be recorded. The result itself will not change.",
                async () => {
                    await api.post(
                        `/admin/emails/${encodeURIComponent(id)}/retry`,
                        {}
                    );

                    alert("Email retry was accepted.", "success");

                    await loadEmails();
                }
            );

        } else if (action === "edit-exam") {
            editScheduledExam(id);

        } else if (action === "schedule-exam") {
            transitionScheduledExam(id, "schedule");

        } else if (action === "publish-exam") {
            transitionScheduledExam(id, "publish");

        } else if (action === "unpublish-exam") {
            transitionScheduledExam(id, "unpublish");

        } else if (action === "cancel-exam") {
            transitionScheduledExam(id, "cancel");

        } else if (action === "credentials-exam") {
            await openCredentialManager(id);

        } else if (action === "revoke-exam-credential") {
            confirmAction(
                "Revoke this examination credential?",
                "Only an unused credential can be revoked. This will prevent the candidate from starting with it.",
                async () => {
                    await api.post(`/admin/exams/${encodeURIComponent(state.activeCredentialExamId)}/credentials/${encodeURIComponent(id)}/revoke`, {});
                    byId("credentialEmailStatus").textContent = "Credential revoked.";
                    await loadCredentials();
                }
            );

        } else if (action === "copy-exam-pin") {
            const credential = state.generatedCredentials.get(`${state.activeCredentialExamId}:${id}`);
            if (!credential?.pin) throw new Error("This PIN is no longer visible. Regenerate the credential to reveal a new PIN.");
            await navigator.clipboard.writeText(credential.pin);
            byId("credentialEmailStatus").textContent = "PIN copied to clipboard.";
        }
    }

    // --------------------------------------------------
    // CANDIDATE CSV EXPORT
    // --------------------------------------------------

    function exportCandidates() {
        const rows = [
            ...byId("candidateTableBody").querySelectorAll("tr")
        ].map((row) => {
            return [...row.cells]
                .slice(0, 5)
                .map((cell) => cell.textContent.trim());
        });

        const csv = rows.map((row) => {
            return row.map((value) => {
                return `"${value.replaceAll('"', '""')}"`;
            }).join(",");
        }).join("\r\n");

        const url = URL.createObjectURL(
            new Blob([csv], {
                type: "text/csv;charset=utf-8"
            })
        );

        const link = document.createElement("a");

        link.href = url;
        link.download = "sparked-pulse-candidates.csv";

        link.click();

        URL.revokeObjectURL(url);
    }

    // --------------------------------------------------
    // EVENT LISTENERS
    // --------------------------------------------------

    function bind() {
        document.querySelectorAll("[data-admin-view]").forEach((item) => {
            item.addEventListener("click", () => {
                switchView(item.dataset.adminView);
            });
        });

        document.querySelectorAll("[data-admin-view-link]").forEach((item) => {
            item.addEventListener("click", () => {
                switchView(item.dataset.adminViewLink);
            });
        });

        byId("refreshAdmin").addEventListener("click", () => {
            loadView(state.activeView).catch(handleError);
        });

        byId("adminLogout").addEventListener("click", async () => {
            try {
                await api.post("/auth/logout");
            } catch (error) {
                console.error("Logout error:", error);
            } finally {
                location.replace("login.html");
            }
        });

        byId("exportCandidates").addEventListener(
            "click",
            exportCandidates
        );

        byId("candidateCreateForm").addEventListener(
            "submit",
            (event) => createCandidate(event).catch(handleError)
        );

        byId("candidateSearch").addEventListener(
            "input",
            debounce(() => loadCandidates().catch(handleError), 250)
        );

        byId("attemptSearch").addEventListener(
            "input",
            debounce(() => loadAttempts().catch(handleError), 250)
        );

        byId("attemptStatusFilter").addEventListener(
            "change",
            () => loadAttempts().catch(handleError)
        );

        byId("questionSubjectFilter").addEventListener(
            "change",
            () => loadQuestions().catch(handleError)
        );

        byId("questionTopicFilter").addEventListener(
            "input",
            debounce(() => loadQuestions().catch(handleError), 250)
        );

        byId("questionTypeFilter").addEventListener(
            "change",
            () => loadQuestions().catch(handleError)
        );

        byId("downloadQuestionTemplate").addEventListener("click", downloadQuestionTemplate);
        byId("previewQuestionImport").addEventListener("click", () => previewQuestionImport().catch(handleError));
        byId("commitQuestionImport").addEventListener("click", () => commitQuestionImport().catch(handleError));

        byId("resultSearch").addEventListener(
            "input",
            debounce(() => loadResults().catch(handleError), 250)
        );

        byId("resultStatusFilter").addEventListener(
            "change",
            () => loadResults().catch(handleError)
        );

        byId("emailSearch").addEventListener(
            "input",
            debounce(() => loadEmails().catch(handleError), 250)
        );

        byId("emailStatusFilter").addEventListener(
            "change",
            () => loadEmails().catch(handleError)
        );

        [
            "recentSubmissions",
            "candidateTableBody",
            "attemptTableBody",
            "questionTableBody",
            "scheduledExamTableBody",
            "examCredentialTableBody",
            "resultTableBody",
            "emailTableBody"
        ].forEach((id) => {
            byId(id).addEventListener("click", (event) => {
                const target = event.target.closest("[data-action]");

                if (target) {
                    handleAction(
                        target.dataset.action,
                        target.dataset.id
                    ).catch(handleError);
                }
            });
        });

        byId("addQuestionButton").addEventListener("click", () => {
            byId("questionForm").reset();

            byId("questionId").value = "";
            currentImagePath = null;

            byId("questionEditorTitle").textContent =
                "Add examination question";

            byId("questionEditor").hidden = false;

            byId("questionEditor").scrollIntoView({
                behavior: "smooth",
                block: "nearest"
            });
        });

        [
            "closeQuestionEditor",
            "cancelQuestionEditor"
        ].forEach((id) => {
            byId(id).addEventListener("click", () => {
                byId("questionEditor").hidden = true;
            });
        });

        byId("editorType").addEventListener("change", () => {
            byId("passageEditorGroup").hidden =
                byId("editorType").value !== "passage";
        });

        byId("questionForm").addEventListener(
            "submit",
            (event) => saveQuestion(event).catch(handleError)
        );

        byId("examSettingsForm").addEventListener(
            "submit",
            async (event) => {
                event.preventDefault();

                const settings = {
                    name: byId("examName").value.trim(),

                    durationMinutes:
                        Number(byId("examDuration").value),

                    questionLimit:
                        byId("examTotalQuestions").value
                            ? Number(byId("examTotalQuestions").value)
                            : null,

                    randomizeQuestions:
                        byId("randomizeQuestions").checked,

                    randomizeOptions:
                        byId("randomizeOptions").checked,

                    allowReview:
                        byId("enableReview").checked
                };

                const submit =
                    event.currentTarget.querySelector(
                        'button[type="submit"]'
                    );

                submit.disabled = true;

                try {
                    await api.put("/admin/settings", settings);

                    alert(
                        "Examination settings saved for future attempts.",
                        "success"
                    );
                } catch (error) {
                    handleError(error);
                } finally {
                    submit.disabled = false;
                }
            }
        );

        byId("examScheduleForm").addEventListener(
            "submit",
            (event) => saveScheduledExam(event).catch(handleError)
        );

        byId("cohortForm").addEventListener(
            "submit",
            (event) => saveCohort(event).catch(handleError)
        );

        byId("cancelScheduledExamEdit").addEventListener("click", resetScheduledExamForm);
        document.querySelectorAll('input[name="scheduledSubject"], [data-subject-count]').forEach((input) => {
            input.addEventListener("change", updateSubjectQuestionTotal);
            input.addEventListener("input", updateSubjectQuestionTotal);
        });

        byId("closeCredentialPanel").addEventListener("click", () => {
            byId("examCredentialPanel").hidden = true;
        });
        byId("generateCredentialsButton").addEventListener("click", () => {
            generateExamCredentials().catch(handleError);
        });
        byId("sendCredentialsButton").addEventListener("click", () => {
            emailSelectedCredentials().catch(handleError);
        });
        byId("exportCredentialsButton").addEventListener("click", exportCredentialRegister);
        byId("selectAllCredentials").addEventListener("change", (event) => {
            byId("examCredentialTableBody").querySelectorAll("input[data-credential-id]").forEach((checkbox) => {
                checkbox.checked = event.currentTarget.checked;
            });
        });

        byId("generateExamPin").addEventListener("click", () => {
            confirmAction(
                "Generate a new examination PIN?",
                "The previous PIN will be invalidated. The new PIN will be shown only once.",
                async () => {
                    const response = await api.post(
                        "/admin/exam-pin",
                        {}
                    );

                    byId("examPinStatus").textContent =
                        `New examination PIN (shown once): ${response.pin}`;
                }
            );
        });

        byId("closeResultDetail").addEventListener("click", () => {
            byId("resultDetailPanel").hidden = true;
        });

        byId("markResultReviewed").addEventListener("click", () => {
            confirmAction(
                "Mark result as reviewed?",
                "This records the review decision but does not publish the result.",
                async () => {
                    await api.post(
                        `/admin/results/${encodeURIComponent(state.selectedResultId)}/review`,
                        {
                            notes: byId("adminReviewNotes").value.trim()
                        }
                    );

                    alert("Result marked as reviewed.", "success");

                    await loadResults();
                }
            );
        });

        byId("approveResult").addEventListener("click", () => {
            confirmAction(
                "Approve this result?",
                "Approval is required before publication. The candidate will not see it yet.",
                async () => {
                    await api.post(
                        `/admin/results/${encodeURIComponent(state.selectedResultId)}/approve`,
                        {
                            notes: byId("adminReviewNotes").value.trim()
                        }
                    );

                    alert(
                        "Result approved. It remains private until published.",
                        "success"
                    );

                    await loadResults();
                }
            );
        });

        byId("publishResult").addEventListener("click", () => {
            confirmAction(
                "Publish result and send email?",
                "The candidate will gain access to the result and answer explanations.",
                async () => {
                    await api.post(
                        `/admin/results/${encodeURIComponent(state.selectedResultId)}/publish`,
                        {
                            notes: byId("adminReviewNotes").value.trim()
                        }
                    );

                    alert(
                        "Result published and notification queued.",
                        "success"
                    );

                    byId("resultDetailPanel").hidden = true;

                    await loadResults();
                }
            );
        });

        byId("cancelAdminAction").addEventListener("click", () => {
            state.pendingConfirmation = null;
            byId("adminConfirmModal").hidden = true;
        });

        byId("confirmAdminAction").addEventListener(
            "click",
            async () => {
                const action = state.pendingConfirmation;

                if (!action) return;

                const confirmButton = byId("confirmAdminAction");

                confirmButton.disabled = true;

                try {
                    await action();

                    byId("adminConfirmModal").hidden = true;
                    state.pendingConfirmation = null;

                } catch (error) {
                    handleError(error);

                } finally {
                    confirmButton.disabled = false;
                }
            }
        );

        byId("adminConfirmModal").addEventListener(
            "click",
            (event) => {
                if (event.target === byId("adminConfirmModal")) {
                    byId("cancelAdminAction").click();
                }
            }
        );
    }

    // --------------------------------------------------
    // AUTHENTICATION RESPONSE NORMALISATION
    // --------------------------------------------------

    async function getAuthenticatedUser(response) {
        let payload = response;

        // Support an API helper that returns a Fetch Response.
        if (payload && typeof payload.json === "function") {
            payload = await payload.json();
        }

        // Support common API response structures.
        return (
            payload?.user ||
            payload?.data?.user ||
            payload?.result?.user ||
            payload?.data ||
            payload?.result ||
            payload
        );
    }

    // --------------------------------------------------
    // ADMINISTRATOR INITIALISATION
    // --------------------------------------------------

    async function initialize() {
        try {
            // Check that the API helper exists before using it.
            if (!api || typeof api.get !== "function") {
                throw new Error(
                    "SparkEdAPI is not available. Check that the API helper script loads before admin.js."
                );
            }

            // Verify the currently signed-in account.
            const response = await api.get("/auth/me");

            console.log(
                "SparkEd authentication response:",
                response
            );

            const user = await getAuthenticatedUser(response);

            state.profile = user;

            console.log(
                "SparkEd detected administrator profile:",
                state.profile
            );

            // Do not silently send a user to candidate instructions.
            if (!state.profile || !state.profile.role) {
                alert(
                    "The server did not return an account role. Administrator access could not be verified. Check the browser console.",
                    "error"
                );

                return;
            }

            if (state.profile.role !== "admin") {
                alert(
                    `This account does not have administrator access. Detected role: ${state.profile.role}.`,
                    "error"
                );

                return;
            }

            // Administrator authentication succeeded.
            byId("adminProfile").textContent = (
                state.profile.fullName ||
                state.profile.email ||
                "ADMIN"
            ).slice(0, 24);

            console.log(
                "SparkEd administrator authentication successful."
            );

            bind();

            await loadOverview();

        } catch (error) {
            console.error(
                "SparkEd administrator initialisation failed:",
                error
            );

            handleError(error);
        }
    }

    // Start the administrator dashboard.
    initialize();

})();