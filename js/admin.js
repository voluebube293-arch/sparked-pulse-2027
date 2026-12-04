(() => {
    "use strict";

    const api = window.SparkEdAPI;
    const byId = (id) => document.getElementById(id);

    function renderMarkedText(element, value) {
        element.replaceChildren();
        const source = String(value ?? "");
        const markers = /__[^_\n]+__/g;
        let cursor = 0;
        for (const match of source.matchAll(markers)) {
            if (match.index > cursor) element.append(document.createTextNode(source.slice(cursor, match.index)));
            const underlined = document.createElement("u");
            underlined.textContent = match[0].slice(2, -2);
            element.append(underlined);
            cursor = match.index + match[0].length;
        }
        if (cursor < source.length) element.append(document.createTextNode(source.slice(cursor)));
    }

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
            "Email centre",
            "Compose authorized messages and monitor provider delivery status."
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
        candidatesById: new Map(),
        examinations: [],
        questionBank: [],
        credentials: [],
        generatedCredentials: new Map(),
        activeCredentialExamId: null,
        importRows: [],
        importImages: new Map(),
        importImageUrls: [],
        questionSetPreviewUrls: []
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
                byId("scheduledExamCalculator").addEventListener("change", () => {
                    byId("calculatorRulesGroup").hidden = !byId("scheduledExamCalculator").checked;
                });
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
        state.candidatesById = new Map(candidates.map((candidate) => [candidate.id, candidate]));

        const rows = candidates.map((candidate) => {
            return rowWithActions(
                [
                    candidate.fullName,
                    candidate.candidateNumber || "—",
                    candidate.email,
                    `${candidate.phoneNumber || "No phone"}${candidate.phoneNumber ? (candidate.phoneNumberVerified ? " (verified)" : " (unverified)") : ""}${candidate.whatsappNumber ? ` / WhatsApp: ${candidate.whatsappNumber}${candidate.whatsappNumberVerified ? " (verified)" : " (unverified)"}${candidate.whatsappUpdatesConsent ? " (updates opted in)" : ""}` : ""}`,
                    candidate.jambYear || 2027,
                    date(candidate.createdAt),
                    candidate.disabledAt ? "Disabled" : "Active"
                ],
                [
                    {
                        label: "Edit contact",
                        action: "edit-candidate-contact",
                        id: candidate.id,
                        style: "button-outline"
                    },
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
            8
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
                label: "Duplicate",
                action: "duplicate-question",
                id: question.id
            },
            {
                label: question.published ? "Unpublish" : "Publish",
                action: "toggle-question",
                id: question.id,
                style: "button-outline"
            },
            {
                label: "Delete",
                action: "delete-question",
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
        const setExamSelect = byId("questionSetExam");
        const currentSetExam = setExamSelect.value;
        setExamSelect.replaceChildren(new Option("Save to question bank only", ""));
        list(examPayload, "examinations").filter((exam) => ["draft", "scheduled"].includes(exam.publicationState)).forEach((exam) => {
            const label = `${exam.name} (${exam.publicationState})`;
            importExamSelect.add(new Option(label, exam.id));
            setExamSelect.add(new Option(label, exam.id));
        });
        if ([...importExamSelect.options].some((option) => option.value === currentExam)) importExamSelect.value = currentExam;
        if ([...setExamSelect.options].some((option) => option.value === currentSetExam)) setExamSelect.value = currentSetExam;

        const questions = list(payload, "questions");

        const rows = questions.map((question) => {
            return rowWithActions(
                [
                    question.questionNumber || "—",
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
            8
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
            card.dataset.importIndex = String(index);
            card.className = `question-import-row${item.errors?.length || item.jsonError ? " invalid" : " valid"}`;
            const heading = document.createElement("div");
            heading.className = "question-import-row-heading";
            const title = document.createElement("strong");
            title.textContent = `Row ${item.rowNumber}: ${item.question?.subject || "Unknown subject"}`;
            const stateLabel = document.createElement("span");
            stateLabel.textContent = item.errors?.length || item.jsonError ? "Needs correction" : "Valid draft";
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
                refreshQuestionImportValidation();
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

    function refreshQuestionImportValidation() {
        const duplicateKeys = new Set();
        const duplicateRows = new Set();
        state.importRows.forEach((item, index) => {
            if (item.jsonError) return;
            const question = item.question || {};
            const key = `${String(question.subject || "").trim().toLowerCase()}:${String(question.prompt || "").trim().toLowerCase()}`;
            if (!question.prompt) return;
            if (duplicateKeys.has(key)) duplicateRows.add(index);
            duplicateKeys.add(key);
        });

        let validCount = 0;
        state.importRows.forEach((item, index) => {
            const question = item.question || {};
            const errors = [];
            if (!["english", "biology", "chemistry", "physics"].includes(question.subject)) errors.push("Unknown subject.");
            if (typeof question.prompt !== "string" || !question.prompt.trim()) errors.push("Question text is required.");
            if (!["multiple_choice", "passage", "image", "diagram", "table", "calculation"].includes(question.type)) errors.push("Question type is invalid.");
            for (const letter of ["A", "B", "C", "D"]) {
                if (typeof question.options?.[letter] !== "string" || !question.options[letter].trim()) errors.push(`Option ${letter} is required.`);
            }
            if (!["A", "B", "C", "D"].includes(question.correctAnswer)) errors.push("Correct answer must be A, B, C, or D.");
            if (!Number.isFinite(Number(question.marks)) || Number(question.marks) <= 0 || Number(question.marks) > 1000) errors.push("Marks must be greater than zero.");
            if (!["unspecified", "easy", "medium", "hard"].includes(question.difficulty || "unspecified")) errors.push("Difficulty must be easy, medium, hard, or blank.");
            if (question.tableData && (!Array.isArray(question.tableData.headers) || !Array.isArray(question.tableData.rows))) errors.push("Table data must contain headers and rows arrays.");
            if (duplicateRows.has(index)) errors.push("Duplicate question text for this subject.");
            item.errors = errors;

            const card = byId("questionImportPreview").querySelector(`[data-import-index="${index}"]`);
            if (card) {
                card.classList.toggle("invalid", Boolean(item.jsonError || errors.length));
                card.classList.toggle("valid", !item.jsonError && !errors.length);
                card.querySelector(".question-import-row-heading span").textContent = item.jsonError || errors.length ? "Needs correction" : "Valid draft";
                const errorList = card.querySelector(".question-import-errors");
                errorList.replaceChildren();
                (item.jsonError ? [item.jsonError] : errors).forEach((message) => {
                    const errorItem = document.createElement("li");
                    errorItem.textContent = message;
                    errorList.append(errorItem);
                });
            }
            if (!item.jsonError && !errors.length) validCount += 1;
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
        const headers = ["questionNumber", "subject", "topic", "question", "instruction", "optionA", "optionB", "optionC", "optionD", "correctAnswer", "explanation", "marks", "difficulty", "type", "passage", "passageInstructions", "tableData", "imagePath", "imageCaption"];
        const example = ["1", "biology", "cells", "Example question?", "", "Option A", "Option B", "Option C", "Option D", "A", "Explanation", "1", "easy", "multiple_choice", "", "", "", "", ""];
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

    function addQuestionSetRow() {
        const container = byId("questionSetRows");
        const card = document.createElement("article");
        card.className = "question-set-row";
        const header = document.createElement("div");
        header.className = "question-set-row-heading";
        const title = document.createElement("strong");
        title.textContent = `Question ${container.children.length + 1}`;
        const remove = button("Remove", "remove-question-set-row", null);
        remove.addEventListener("click", () => {
            card.remove();
            [...container.children].forEach((row, index) => {
                row.querySelector(".question-set-row-heading strong").textContent = `Question ${index + 1}`;
            });
        });
        header.append(title, remove);
        card.append(header);

        const field = (labelText, name, tag = "input", options = {}) => {
            const group = document.createElement("div");
            group.className = "form-group";
            const label = document.createElement("label");
            label.textContent = labelText;
            const input = document.createElement(tag);
            input.dataset.field = name;
            if (tag === "select" && name === "type") {
                for (const [value, text] of [
                    ["multiple_choice", "Multiple choice"], ["passage", "Passage-based"], ["image", "Image-based"],
                    ["diagram", "Diagram-based"], ["table", "Table-based"], ["calculation", "Calculation"]
                ]) input.add(new Option(text, value));
            } else if (tag === "select" && name === "correctAnswer") {
                input.add(new Option("Select answer", ""));
                ["A", "B", "C", "D"].forEach((value) => input.add(new Option(value, value)));
            } else if (tag === "input" && options.type) input.type = options.type;
            if (options.rows) input.rows = options.rows;
            if (options.min) input.min = options.min;
            if (options.max) input.max = options.max;
            if (options.step) input.step = options.step;
            if (options.accept) input.accept = options.accept;
            if (options.required) input.required = true;
            if (options.maxLength) input.maxLength = options.maxLength;
            if (options.placeholder) input.placeholder = options.placeholder;
            label.htmlFor = `question-set-${crypto.randomUUID()}`;
            input.id = label.htmlFor;
            group.append(label, input);
            return group;
        };

        const row = document.createElement("div");
        row.className = "form-row";
        row.append(
            field("Question number", "questionNumber", "input", { type: "number", min: "1", max: "1000", step: "1" }),
            field("Topic", "topic", "input", { maxLength: 120 }),
            field("Question type", "type", "select"),
            field("Marks", "marks", "input", { type: "number", min: "0.01", max: "1000", step: "0.01", required: true })
        );
        card.append(row, field("Question text", "prompt", "textarea", { rows: 3, maxLength: 10000, required: true }));
        card.append(field("Question-specific instructions", "instruction", "textarea", { rows: 2, maxLength: 12000 }));

        const options = document.createElement("div");
        options.className = "form-row";
        for (const letter of ["A", "B", "C", "D"]) {
            options.append(field(`Option ${letter}`, `option${letter}`, "textarea", { rows: 2, maxLength: 5000, required: true }));
        }
        card.append(options);
        const answerRow = document.createElement("div");
        answerRow.className = "form-row";
        answerRow.append(
            field("Correct answer", "correctAnswer", "select"),
            field("Difficulty", "difficulty", "select")
        );
        const difficulty = answerRow.querySelector('[data-field="difficulty"]');
        ["unspecified", "easy", "medium", "hard"].forEach((value) => difficulty.add(new Option(value[0].toUpperCase() + value.slice(1), value)));
        card.append(answerRow, field("Explanation or marking notes", "explanation", "textarea", { rows: 2, maxLength: 12000 }));

        const advanced = document.createElement("details");
        advanced.className = "question-set-advanced";
        const summary = document.createElement("summary");
        summary.textContent = "Passage, image, and table (optional)";
        advanced.append(summary);
        advanced.append(field("Passage text", "passage", "textarea", { rows: 4, maxLength: 30000 }));
        advanced.append(field("Passage instructions", "passageInstructions", "textarea", { rows: 2, maxLength: 12000 }));
        const mediaRow = document.createElement("div");
        mediaRow.className = "form-row";
        mediaRow.append(
            field("Question image or diagram", "image", "input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/svg+xml" }),
            field("Image description", "imageCaption", "input", { maxLength: 240 })
        );
        advanced.append(mediaRow, field("Table data (JSON with headers and rows)", "tableData", "textarea", { rows: 3, placeholder: '{"headers":["Item","Value"],"rows":[["A","10"]]}' }));
        card.append(advanced);
        container.append(card);
    }

    function previewQuestionSet() {
        state.questionSetPreviewUrls.forEach((url) => URL.revokeObjectURL(url));
        state.questionSetPreviewUrls = [];
        const preview = byId("questionSetPreview");
        preview.replaceChildren();
        const cards = [...byId("questionSetRows").children];
        if (!cards.length) throw new Error("Add at least one question before previewing.");
        const heading = document.createElement("h4");
        heading.textContent = `${subjectNames[byId("questionSetSubject").value]} question set`;
        preview.append(heading);
        cards.forEach((card, index) => {
            const get = (name) => card.querySelector(`[data-field="${name}"]`);
            const item = document.createElement("article");
            item.className = "question-set-preview-item";
            const title = document.createElement("strong");
            title.textContent = `Question ${get("questionNumber").value || index + 1}`;
            item.append(title);
            for (const [field, className] of [["passage", "question-preview-passage"], ["passageInstructions", "question-preview-instruction"], ["instruction", "question-preview-instruction"], ["prompt", "question-preview-prompt"]]) {
                const value = get(field).value.trim();
                if (!value) continue;
                const text = document.createElement(field === "passage" ? "blockquote" : "p");
                text.className = className;
                text.textContent = value;
                item.append(text);
            }
            const imageFile = get("image").files[0];
            if (imageFile) {
                const image = document.createElement("img");
                const url = URL.createObjectURL(imageFile);
                state.questionSetPreviewUrls.push(url);
                image.src = url;
                image.alt = get("imageCaption").value.trim() || `Preview image for question ${index + 1}`;
                item.append(image);
            }
            if (get("tableData").value.trim()) {
                const table = document.createElement("pre");
                table.textContent = get("tableData").value;
                item.append(table);
            }
            const listElement = document.createElement("ol");
            listElement.type = "A";
            for (const letter of ["A", "B", "C", "D"]) {
                const option = document.createElement("li");
                option.textContent = get(`option${letter}`).value.trim() || "(Option missing)";
                listElement.append(option);
            }
            item.append(listElement);
            const note = document.createElement("small");
            note.textContent = `${get("type").selectedOptions[0].textContent} · ${get("marks").value || "0"} mark(s) · correct answer: ${get("correctAnswer").value || "not selected"}`;
            item.append(note);
            preview.append(item);
        });
        preview.hidden = false;
        preview.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    async function saveQuestionSet() {
        const cards = [...byId("questionSetRows").children];
        if (!cards.length) throw new Error("Add at least one question to the subject set.");
        const subject = byId("questionSetSubject").value;
        const examId = byId("questionSetExam").value;
        const savedIds = [];
        const savedCards = [];
        const errors = [];
        const numbers = new Set();
        const saveButton = byId("saveQuestionSet");
        saveButton.disabled = true;
        try {
            for (const [index, card] of cards.entries()) {
                const get = (name) => card.querySelector(`[data-field="${name}"]`);
                if (!card.querySelector('[data-field="prompt"]').value.trim()
                    || ["A", "B", "C", "D"].some((letter) => !get(`option${letter}`).value.trim())
                    || !get("correctAnswer").value
                    || !Number(get("marks").value)) {
                    errors.push(`Question card ${index + 1}: fill the question, all four options, correct answer, and marks.`);
                    continue;
                }
                const numberValue = get("questionNumber").value ? Number(get("questionNumber").value) : null;
                if (numberValue !== null && (!Number.isInteger(numberValue) || numberValue < 1 || numberValue > 1000 || numbers.has(numberValue))) {
                    errors.push(`Question card ${index + 1}: question number is invalid or duplicated in this set.`);
                    continue;
                }
                if (numberValue !== null) numbers.add(numberValue);
                let tableData = null;
                if (get("tableData").value.trim()) {
                    try {
                        tableData = JSON.parse(get("tableData").value);
                        if (!Array.isArray(tableData.headers) || !Array.isArray(tableData.rows)) throw new Error();
                    } catch {
                        errors.push(`Question card ${index + 1}: table data must be valid JSON with headers and rows.`);
                        continue;
                    }
                }
                try {
                    let imagePath = null;
                    const image = get("image").files[0];
                    if (image) {
                        const form = new FormData();
                        form.append("image", image);
                        const upload = await api.upload("/admin/questions/assets", form);
                        imagePath = upload.path;
                    }
                    const body = {
                        subject,
                        questionNumber: numberValue,
                        topic: get("topic").value.trim() || null,
                        type: get("type").value,
                        prompt: get("prompt").value.trim(),
                        instruction: get("instruction").value,
                        passage: get("passage").value.trim() || null,
                        passageInstructions: get("passageInstructions").value,
                        imagePath,
                        imageCaption: get("imageCaption").value.trim() || null,
                        tableData,
                        options: Object.fromEntries(["A", "B", "C", "D"].map((letter) => [letter, get(`option${letter}`).value.trim()])),
                        correctAnswer: get("correctAnswer").value,
                        explanation: get("explanation").value,
                        marks: Number(get("marks").value),
                        difficulty: get("difficulty").value,
                        published: false
                    };
                    const result = await api.post("/admin/questions", body);
                    savedIds.push(result.id);
                    savedCards.push(card);
                } catch (error) {
                    errors.push(`Question card ${index + 1}: ${error.message}`);
                }
            }
            let assignmentMessage = "";
            if (examId && savedIds.length) {
                try {
                    const assigned = await api.post(`/admin/exams/${encodeURIComponent(examId)}/questions`, { questionIds: savedIds });
                    assignmentMessage = ` ${assigned.assigned} question(s) assigned to the selected examination.`;
                } catch (error) {
                    assignmentMessage = ` Drafts were saved but assignment failed: ${error.message}`;
                }
            }
            byId("questionSetStatus").textContent = `${savedIds.length} draft(s) saved; ${errors.length} row(s) need correction or failed.${assignmentMessage}${errors.length ? ` ${errors[0]}` : ""}`;
            if (savedIds.length) {
                savedCards.forEach((card) => card.remove());
                if (!byId("questionSetRows").children.length) addQuestionSetRow();
                byId("questionSetPreview").hidden = true;
                await loadQuestions();
            }
        } finally {
            saveButton.disabled = false;
        }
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
            questionNumber: byId("editorQuestionNumber").value ? Number(byId("editorQuestionNumber").value) : null,
            type: byId("editorType").value,
            topic: byId("editorTopic").value.trim() || null,
            passage: byId("editorPassage").value.trim() || null,
            passageInstructions: byId("editorPassageInstructions").value,
            instruction: byId("editorQuestionInstruction").value,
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

    function moveSelectedOptions(select, direction) {
        const options = [...select.options];
        if (direction < 0) {
            for (let index = 1; index < options.length; index += 1) {
                if (options[index].selected && !options[index - 1].selected) {
                    [options[index - 1], options[index]] = [options[index], options[index - 1]];
                }
            }
        } else {
            for (let index = options.length - 2; index >= 0; index -= 1) {
                if (options[index].selected && !options[index + 1].selected) {
                    [options[index], options[index + 1]] = [options[index + 1], options[index]];
                }
            }
        }
        select.replaceChildren(...options);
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
        hideScheduledExamPreview();
        byId("scheduledExamId").value = "";
        byId("cancelScheduledExamEdit").hidden = true;
        byId("examScheduleForm").querySelector('[data-schedule-status="scheduled"]').textContent = "Save as scheduled";
        byId("calculatorRulesGroup").hidden = !byId("scheduledExamCalculator").checked;
        updateSubjectQuestionTotal();
    }

    function hideScheduledExamPreview() {
        const preview = byId("scheduledExamPreview");
        preview.replaceChildren();
        preview.hidden = true;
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
        state.questionBank = list(questionPayload, "questions");
        state.examinations = examinations;
        populateSelect("scheduledExamCandidates", candidates, (item) => `${item.fullName} <${item.email}>`);
        populateSelect("cohortCandidates", candidates, (item) => `${item.fullName} <${item.email}>`);
        populateSelect("scheduledExamCohorts", cohorts, (item) => item.name);
        populateSelect("scheduledExamQuestions", state.questionBank, (item) => `${subjectNames[item.subject] || item.subject} · ${item.questionNumber ? `#${item.questionNumber} · ` : ""}${item.published ? "" : "(draft) · "}${item.prompt.slice(0, 100)}`);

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
            cell.colSpan = 10;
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
            row.append(textCell(credential.checkinAt
                ? `Checked in ${date(credential.checkinAt)}`
                : "Not checked in"));
            row.append(textCell(credential.emailStatus === "not_sent" ? "Not sent" : credential.emailStatus));

            const actionsCell = document.createElement("td");
            const actions = document.createElement("div");
            actions.className = "admin-result-actions";
            actions.append(button("Copy number", "copy-exam-number", credential.candidateId, "button-outline"));
            if (pin) {
                actions.append(button("Copy PIN", "copy-exam-pin", credential.candidateId, "button-outline"));
                actions.append(button("Copy credentials", "copy-exam-credentials", credential.candidateId, "button-outline"));
            }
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

    async function loadExamSecurityLog() {
        const examId = state.activeCredentialExamId;
        if (!examId) throw new Error("Select an examination before viewing its check-in log.");
        const body = byId("examSecurityLogBody");
        body.replaceChildren();
        const payload = await api.get(`/admin/exams/${encodeURIComponent(examId)}/check-ins`);
        const records = [
            ...(payload.checkins || []).map((item) => ({
                candidate: `${item.candidateName}${item.candidateNumber ? ` · ${item.candidateNumber}` : ""}`,
                event: "Instructions acknowledged",
                details: "Candidate confirmed examination details and instructions.",
                time: item.confirmedAt
            })),
            ...(payload.events || []).filter((item) => item.type !== "checkin_confirmed").map((item) => ({
                candidate: `${item.candidateName}${item.candidateNumber ? ` · ${item.candidateNumber}` : ""}`,
                event: item.type.replaceAll("_", " "),
                details: item.details?.message || "—",
                time: item.occurredAt
            }))
        ].sort((a, b) => new Date(b.time) - new Date(a.time));
        if (!records.length) {
            const row = document.createElement("tr");
            const cell = textCell("No check-in or security events recorded.");
            cell.colSpan = 4;
            row.append(cell);
            body.append(row);
        } else {
            records.forEach((item) => {
                const row = document.createElement("tr");
                [item.candidate, item.event, item.details, date(item.time)].forEach((value) => row.append(textCell(value)));
                body.append(row);
            });
        }
        byId("examSecurityLogPanel").hidden = false;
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
            byId("credentialEmailStatus").textContent = `${(response.credentials || []).length} credential(s) generated. PINs are shown once in this page; no email was sent.` + (response.warning ? ` ${response.warning}` : "");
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
            venue: byId("scheduledExamVenue").value.trim() || "Online examination",
            checkinRequired: byId("scheduledExamCheckinRequired").checked,
            fullscreenRequired: byId("scheduledExamFullscreenRequired").checked,
            tabWarningEnabled: byId("scheduledExamTabWarning").checked,
            instructions: byId("scheduledExamInstructions").value.trim(),
            startsAt: new Date(startsAtValue).toISOString(),
            closesAt: new Date(closesAtValue).toISOString(),
            durationMinutes: Number(byId("scheduledExamDuration").value),
            questionCount: Object.values(subjectQuestionCounts).reduce((sum, count) => sum + count, 0),
            subjectQuestionCounts,
            questionIds: selectedValues(byId("scheduledExamQuestions")),
            calculatorAllowed: byId("scheduledExamCalculator").checked,
            calculatorType: byId("scheduledExamCalculatorType").value,
            calculatorFunctions: [...document.querySelectorAll("[data-calculator-function-choice]:checked")].map((item) => item.dataset.calculatorFunctionChoice),
            subjectRules: Object.fromEntries(subjects.map((subject) => [subject, {
                instructions: document.querySelector(`[data-subject-instructions="${subject}"]`).value,
                timeAllocationMinutes: document.querySelector(`[data-subject-time="${subject}"]`).value || null,
                negativeMarking: Number(document.querySelector(`[data-subject-negative="${subject}"]`).value || 0)
            }])),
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

    function previewScheduledExam() {
        const preview = byId("scheduledExamPreview");
        preview.replaceChildren();
        const questionIds = selectedValues(byId("scheduledExamQuestions"));
        if (!questionIds.length) {
            const note = document.createElement("p");
            note.textContent = "No fixed question set is selected. Automatic assembly cannot be previewed as an exact paper.";
            preview.append(note);
            preview.hidden = false;
            return;
        }
        const questionMap = new Map(state.questionBank.map((question) => [question.id, question]));
        const questions = questionIds.map((id) => questionMap.get(id)).filter(Boolean);
        const title = document.createElement("h3");
        title.textContent = byId("scheduledExamName").value.trim() || "Examination paper preview";
        preview.append(title);
        const expectedCount = Number(byId("scheduledExamQuestionCount").value) || 0;
        if (questions.length !== expectedCount) {
            const note = document.createElement("p");
            note.className = "question-preview-warning";
            note.textContent = `Previewing ${questions.length} currently selected question(s) of ${expectedCount}. Complete the assigned set before publishing.`;
            preview.append(note);
        }
        const actualSubjectCounts = new Map();
        questions.forEach((question) => actualSubjectCounts.set(question.subject, (actualSubjectCounts.get(question.subject) || 0) + 1));
        document.querySelectorAll('input[name="scheduledSubject"]:checked').forEach((checkbox) => {
            const expected = Number(document.querySelector(`[data-subject-count="${checkbox.value}"]`).value) || 0;
            const actual = actualSubjectCounts.get(checkbox.value) || 0;
            if (actual !== expected) {
                const note = document.createElement("p");
                note.className = "question-preview-warning";
                note.textContent = `${subjectNames[checkbox.value] || checkbox.value}: ${actual} selected of ${expected} configured.`;
                preview.append(note);
            }
        });
        const instructionText = byId("scheduledExamInstructions").value;
        if (instructionText) {
            const section = document.createElement("section");
            const title = document.createElement("h4");
            title.textContent = "General candidate instructions";
            const text = document.createElement("p");
            text.textContent = instructionText;
            section.append(title, text);
            preview.append(section);
        }
        questions.forEach((question, index) => {
            const card = document.createElement("article");
            card.className = "scheduled-exam-preview-question";
            const heading = document.createElement("h4");
            heading.textContent = `${index + 1}. ${subjectNames[question.subject] || question.subject}${question.questionNumber ? ` · Question ${question.questionNumber}` : ""}${question.published ? "" : " · Draft (approval required)"}`;
            card.append(heading);
            const ruleText = document.querySelector(`[data-subject-instructions="${question.subject}"]`)?.value || "";
            if (ruleText) {
                const rule = document.createElement("p");
                rule.className = "question-preview-instruction";
                rule.textContent = ruleText;
                card.append(rule);
            }
            if (question.passage) {
                const passage = document.createElement("blockquote");
                passage.textContent = question.passage;
                card.append(passage);
            }
            for (const instruction of [question.passageInstructions, question.instruction]) {
                if (!instruction) continue;
                const note = document.createElement("p");
                note.className = "question-preview-instruction";
                note.textContent = instruction;
                card.append(note);
            }
            const prompt = document.createElement("p");
            renderMarkedText(prompt, question.prompt);
            card.append(prompt);
            if (question.imageUrl) {
                const image = document.createElement("img");
                image.src = question.imageUrl;
                image.alt = question.imageCaption || `Question ${index + 1} image`;
                card.append(image);
            }
            if (question.tableData) {
                const table = document.createElement("pre");
                table.textContent = JSON.stringify(question.tableData, null, 2);
                card.append(table);
            }
            const options = document.createElement("ol");
            options.type = "A";
            for (const letter of ["A", "B", "C", "D"]) {
                const option = document.createElement("li");
                option.textContent = question.options?.[letter] || question.options?.[letter.toLowerCase()] || "";
                options.append(option);
            }
            card.append(options);
            preview.append(card);
        });
        preview.hidden = false;
        preview.scrollIntoView({ behavior: "smooth", block: "nearest" });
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
        byId("scheduledExamVenue").value = exam.venue || "Online examination";
        byId("scheduledExamCheckinRequired").checked = exam.checkinRequired !== false;
        byId("scheduledExamFullscreenRequired").checked = Boolean(exam.fullscreenRequired);
        byId("scheduledExamTabWarning").checked = exam.tabWarningEnabled !== false;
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
        const orderedSelectedOptions = (exam.questionIds || [])
            .map((id) => [...byId("scheduledExamQuestions").options].find((option) => option.value === id))
            .filter(Boolean);
        byId("scheduledExamQuestions").prepend(...orderedSelectedOptions);
        byId("scheduledExamCalculator").checked = Boolean(exam.calculatorAllowed);
        byId("scheduledExamCalculatorType").value = exam.calculatorType || "scientific";
        document.querySelectorAll("[data-calculator-function-choice]").forEach((input) => {
            input.checked = (exam.calculatorFunctions || []).includes(input.dataset.calculatorFunctionChoice);
        });
        for (const subject of ["english", "biology", "chemistry", "physics"]) {
            const rule = exam.subjectRules?.[subject] || {};
            document.querySelector(`[data-subject-instructions="${subject}"]`).value = rule.instructions || "";
            document.querySelector(`[data-subject-time="${subject}"]`).value = rule.timeAllocationMinutes || "";
            document.querySelector(`[data-subject-negative="${subject}"]`).value = rule.negativeMarking ?? 0;
        }
        byId("calculatorRulesGroup").hidden = !exam.calculatorAllowed;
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
            result.candidate?.full_name ||
            result.candidate?.fullName ||
            result.candidateName ||
            "Candidate";

        byId("resultCandidateEmail").textContent =
            result.candidate?.email ||
            result.email ||
            "";

        byId("adminReviewNotes").value =
            result.review_notes || "";

        renderCandidateAnswers(result.answers || []);

        renderCorrectionFields(scores);

        byId("resultDetailPanel").hidden = false;

        byId("resultDetailPanel").scrollIntoView({
            behavior: "smooth",
            block: "nearest"
        });
    }

    function renderCandidateAnswers(answers) {
        let section = byId("resultAnswersSection");
        if (!section) {
            section = document.createElement("section");
            section.id = "resultAnswersSection";
            section.className = "result-answers-section";
            byId("resultDetailPanel").insertBefore(
                section,
                byId("resultDetailPanel").querySelector(".form-group")
            );
        }
        section.replaceChildren();

        const heading = document.createElement("h4");
        heading.textContent = "Candidate's submitted answers";
        section.append(heading);

        if (!answers.length) {
            const empty = document.createElement("p");
            empty.textContent = "No per-question answer records were stored for this submission.";
            section.append(empty);
            return;
        }

        const summary = document.createElement("p");
        const answered = answers.filter((item) => item.selectedAnswer).length;
        summary.textContent = `${answered} answered of ${answers.length} questions. Open a question to inspect the candidate's choice against the answer key.`;
        section.append(summary);

        const list = document.createElement("div");
        list.className = "result-answers-list";

        for (const item of answers) {
            const details = document.createElement("details");
            details.className = "result-answer-item";
            if (item.selectedAnswer && item.isCorrect) details.classList.add("answer-correct");
            else if (item.selectedAnswer) details.classList.add("answer-wrong");

            const label = document.createElement("summary");
            const state = item.selectedAnswer
                ? (item.isCorrect ? "correct" : "wrong")
                : "not answered";
            label.textContent = `Q${item.position ?? "—"} · ${(item.subject || "").toUpperCase()} · ${state}${item.selectedAnswer ? ` · chose ${item.selectedAnswer}` : ""}${item.correctAnswer ? ` · key ${item.correctAnswer}` : ""} · ${item.marks} mark(s)`;
            details.append(label);

            const body = document.createElement("div");
            body.className = "result-answer-body";

            const prompt = document.createElement("p");
            renderMarkedText(prompt, item.prompt);
            body.append(prompt);

            const chosen = document.createElement("p");
            chosen.textContent = `Candidate selected: ${item.selectedAnswer || "— (no answer)"}`;
            const key = document.createElement("p");
            key.textContent = `Answer key: ${item.correctAnswer || "—"}`;
            body.append(chosen, key);

            details.append(body);
            list.append(details);
        }

        section.append(list);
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
        const [payload, candidatePayload] = await Promise.all([
            api.get("/admin/emails", {
                search: byId("emailSearch").value.trim(),
                status: byId("emailStatusFilter").value
            }),
            api.get("/admin/candidates")
        ]);
        populateSelect("emailCandidateRecipients", list(candidatePayload, "candidates"), (item) => `${item.fullName} <${item.email}>`);

        const rows = list(payload, "emails").map((item) => {
            return rowWithActions(
                [
                    item.candidateName,
                    item.recipient,
                    item.emailType,
                    item.subject,
                    date(item.sentAt || item.createdAt),
                    item.status === "sent" ? "Accepted by provider" : item.status,
                    item.reference,
                    item.error || "—"
                ],
                item.status === "failed" && ["admin_result_notice", "result_published"].includes(item.emailType)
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
            9
        );
    }

    function sanitizedEmailPreview(source) {
        const permitted = new Set(["P", "BR", "STRONG", "B", "EM", "I", "U", "UL", "OL", "LI", "BLOCKQUOTE", "H2", "H3"]);
        const parsed = new DOMParser().parseFromString(String(source || ""), "text/html");
        const clean = (node, parent) => {
            for (const child of [...node.childNodes]) {
                if (child.nodeType === Node.TEXT_NODE) {
                    parent.append(document.createTextNode(child.nodeValue || ""));
                } else if (child.nodeType === Node.ELEMENT_NODE) {
                    if (permitted.has(child.tagName)) {
                        const element = document.createElement(child.tagName.toLowerCase());
                        parent.append(element);
                        clean(child, element);
                    } else {
                        clean(child, parent);
                    }
                }
            }
        };
        const output = document.createElement("div");
        clean(parsed.body, output);
        return output.innerHTML;
    }

    function previewAdminEmail() {
        byId("emailPreviewSubject").textContent = byId("adminEmailSubject").value.trim() || "(No subject)";
        byId("emailPreviewContent").innerHTML = sanitizedEmailPreview(byId("emailBodyText").innerHTML);
        byId("emailPreviewPanel").hidden = false;
        byId("emailPreviewPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    function sendAdminEmail() {
        const candidateIds = selectedValues(byId("emailCandidateRecipients"));
        const recipient = byId("adminEmailRecipient").value.trim();
        const subject = byId("adminEmailSubject").value.trim();
        const bodyHtml = sanitizedEmailPreview(byId("emailBodyText").innerHTML);
        const recipientCount = candidateIds.length + (recipient ? 1 : 0);
        if (!recipientCount) throw new Error("Enter an email address or select at least one candidate.");
        if (!subject) throw new Error("Enter an email subject.");
        if (!byId("emailBodyText").textContent.trim()) throw new Error("Enter an email message.");
        confirmAction(
            `Send this email to ${recipientCount} recipient(s)?`,
            "The provider's accepted status is not a delivery confirmation. Delivery updates appear in the activity log when available.",
            async () => {
                const buttonElement = byId("sendAdminEmail");
                buttonElement.disabled = true;
                byId("adminEmailSendStatus").textContent = "Sending email...";
                try {
                    const response = await api.post("/admin/emails/send", { candidateIds, recipient, subject, html: bodyHtml });
                    const accepted = (response.results || []).filter((item) => item.status === "sent").length;
                    const failed = (response.results || []).length - accepted;
                    const logWarnings = (response.results || []).filter((item) => item.warning).length;
                    byId("adminEmailSendStatus").textContent = `${accepted} accepted by the provider; ${failed} failed; ${logWarnings} activity-log update warning(s). Accepted is not the same as delivered.`;
                    await loadEmails();
                } finally {
                    buttonElement.disabled = false;
                }
            }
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
        if (action === "edit-candidate-contact") {
            const candidate = state.candidatesById.get(id);
            if (!candidate) throw new Error("Candidate details are no longer available. Refresh the candidate list.");
            const fullName = prompt("Full legal name:", candidate.fullName);
            if (fullName === null) return;
            const phoneNumber = prompt("Primary phone number:", candidate.phoneNumber || "");
            if (phoneNumber === null) return;
            const whatsappNumber = prompt("WhatsApp number (optional):", candidate.whatsappNumber || "");
            if (whatsappNumber === null) return;
            const institution = prompt("Institution or school (optional):", candidate.institution || "");
            if (institution === null) return;
            const verifyPhone = Boolean(phoneNumber && confirm("Have you independently verified this primary phone number?"));
            const verifyWhatsapp = Boolean(whatsappNumber && confirm("Have you independently verified this WhatsApp number?"));
            const whatsappUpdatesConsent = Boolean(whatsappNumber && candidate.whatsappUpdatesConsent);
            await api.put(`/admin/candidates/${encodeURIComponent(id)}/contact`, {
                fullName,
                phoneNumber,
                whatsappNumber,
                institution,
                whatsappUpdatesConsent,
                verifyPhone,
                verifyWhatsapp
            });
            alert("Candidate details updated and audited.", "success");
            await loadCandidates();
        } else if (action === "toggle-candidate") {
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

        } else if (action === "edit-question" || action === "duplicate-question") {
            const response = await api.get(
                `/admin/questions/${encodeURIComponent(id)}`
            );

            const question = response.question || response;

            byId("questionId").value = action === "duplicate-question" ? "" : question.id;

            byId("questionEditorTitle").textContent =
                action === "duplicate-question" ? "Duplicate examination question" : "Edit examination question";

            byId("editorSubject").value = question.subject;
                byId("editorQuestionNumber").value = question.questionNumber || "";
            byId("editorType").value = question.type;
            byId("editorDifficulty").value = question.difficulty || "unspecified";

            byId("editorPassage").value =
                question.passage || "";
            byId("editorPassageInstructions").value = question.passageInstructions || "";
            byId("editorQuestionInstruction").value = question.instruction || "";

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
                action !== "duplicate-question" && Boolean(question.published);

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

        } else if (action === "delete-question") {
            confirmAction(
                "Delete this question?",
                "Questions assigned to an examination or used in an attempt cannot be deleted.",
                async () => {
                    await api.delete(`/admin/questions/${encodeURIComponent(id)}`);
                    alert("Question deleted from the private examination bank.", "success");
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

        } else if (action === "copy-exam-number" || action === "copy-exam-credentials") {
            const credential = state.credentials.find((item) => item.candidateId === id);
            if (!credential) throw new Error("The examination credential could not be found.");
            const number = credential.examinationNumber;
            if (action === "copy-exam-credentials") {
                const generated = state.generatedCredentials.get(`${state.activeCredentialExamId}:${id}`);
                if (!generated?.pin) throw new Error("This PIN is no longer visible. Regenerate the credential to reveal a new PIN.");
                await navigator.clipboard.writeText(`Examination number: ${number}\nPIN: ${generated.pin}`);
                byId("credentialEmailStatus").textContent = "Examination number and PIN copied to clipboard.";
            } else {
                await navigator.clipboard.writeText(number);
                byId("credentialEmailStatus").textContent = "Examination number copied to clipboard.";
            }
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
                .slice(0, 7)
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
        byId("addQuestionSetRow").addEventListener("click", addQuestionSetRow);
        byId("saveQuestionSet").addEventListener("click", () => saveQuestionSet().catch(handleError));
        byId("previewQuestionSet").addEventListener("click", () => {
            try {
                previewQuestionSet();
            } catch (error) {
                handleError(error);
            }
        });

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

        byId("previewAdminEmail").addEventListener("click", previewAdminEmail);
        byId("sendAdminEmail").addEventListener("click", () => {
            sendAdminEmail().catch(handleError);
        });
        document.querySelectorAll("[data-email-format]").forEach((buttonElement) => {
            buttonElement.addEventListener("click", () => {
                byId("emailBodyText").focus();
                document.execCommand(buttonElement.dataset.emailFormat, false);
            });
        });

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
            byId("editorQuestionNumber").value = "";
            byId("editorPassageInstructions").value = "";
            byId("editorQuestionInstruction").value = "";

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
        byId("previewScheduledExam").addEventListener("click", previewScheduledExam);
        byId("examScheduleForm").addEventListener("input", hideScheduledExamPreview);
        byId("examScheduleForm").addEventListener("change", hideScheduledExamPreview);
        byId("moveScheduledQuestionUp").addEventListener("click", () => moveSelectedOptions(byId("scheduledExamQuestions"), -1));
        byId("moveScheduledQuestionDown").addEventListener("click", () => moveSelectedOptions(byId("scheduledExamQuestions"), 1));
        document.querySelectorAll('input[name="scheduledSubject"], [data-subject-count]').forEach((input) => {
            input.addEventListener("change", updateSubjectQuestionTotal);
            input.addEventListener("input", updateSubjectQuestionTotal);
        });

        byId("closeCredentialPanel").addEventListener("click", () => {
            byId("examCredentialPanel").hidden = true;
        });
        byId("loadExamSecurityLog").addEventListener("click", () => loadExamSecurityLog().catch(handleError));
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
            if (!byId("questionSetRows").children.length) addQuestionSetRow();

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