(() => {
    const api = window.SparkEdAPI;
    const byId = (id) => document.getElementById(id);
    const state = { attempt: null, questions: [], examination: null, index: 0, answers: new Map(), review: new Set(), pending: new Map(), flushPromise: null, submitted: false, expired: false, serverConnected: false };
    const storageKey = (attemptId) => `sparked:pending:${attemptId}`;
    const subjects = ["english", "biology", "chemistry", "physics"];
    const subjectNames = { english: "English Language", biology: "Biology", chemistry: "Chemistry", physics: "Physics" };
    const examId = new URLSearchParams(location.search).get("examId");
    const examQuery = examId ? `?examId=${encodeURIComponent(examId)}` : "";
    const snapshotKey = examId ? `sparked:exam-snapshot:${examId}` : "sparked:exam-snapshot";
    const radios = [...document.querySelectorAll('input[name="questionAnswer"]')];
    const saveStatus = byId("saveStatus");
    let clearTimer = null;

    function status(message, kind = "") {
        byId("saveStatusText").textContent = message;
        saveStatus.classList.remove("saving", "saved", "error");
        if (kind) saveStatus.classList.add(kind);
        const connection = byId("connectionStatus");
        if (connection) connection.textContent = !navigator.onLine ? "Offline; answers queued" : state.serverConnected ? "Connected to examination service" : "Examination service unavailable";
    }

    function currentQuestion() {
        return state.questions[state.index] || null;
    }

    function questionIndex(id) {
        return state.questions.findIndex((question) => question.id === id);
    }

    function setText(id, value) {
        const element = byId(id);
        if (element) element.textContent = value ?? "";
    }

    function restoreQueue() {
        try {
            const queued = JSON.parse(sessionStorage.getItem(storageKey(state.attempt.id)) || "[]");
            for (const item of queued) {
                if (state.questions.some((question) => question.id === item.questionId)) {
                    state.answers.set(item.questionId, item.answer);
                    if (item.markedForReview) state.review.add(item.questionId);
                    if (!item.markedForReview && item.answer === null) state.review.delete(item.questionId);
                    state.pending.set(item.questionId, item);
                }
            }
        } catch {
            sessionStorage.removeItem(storageKey(state.attempt.id));
        }
    }

    function persistQueue() {
        if (!state.attempt) return;
        sessionStorage.setItem(storageKey(state.attempt.id), JSON.stringify([...state.pending.values()]));
    }

    function updateCounts() {
        const answered = state.questions.filter((question) => state.answers.get(question.id)).length;
        const marked = state.questions.filter((question) => state.review.has(question.id)).length;
        const unanswered = state.questions.length - answered;
        const percentage = state.questions.length ? Math.round((answered / state.questions.length) * 100) : 0;
        setText("answeredCount", answered);
        setText("unansweredCount", unanswered);
        setText("reviewCount", marked);
        setText("completionPercentage", `${percentage}%`);
        byId("completionBar").style.width = `${percentage}%`;
    }

    function currentSubjectQuestions() {
        const subject = byId("paletteSubject").value;
        return state.questions.filter((question) => question.subject === subject);
    }

    function renderPalette() {
        const visible = currentSubjectQuestions();
        window.SparkEdPalette.render(byId("questionPalette"), visible, {
            answers: state.answers,
            review: state.review,
            currentId: currentQuestion()?.id
        }, (id) => {
            const index = questionIndex(id);
            if (index >= 0) {
                state.index = index;
                renderQuestion();
            }
        });
    }

    function fillTable(question) {
        const table = question.tableData;
        const wrapper = byId("questionTable");
        if (!table || !Array.isArray(table.headers) || !Array.isArray(table.rows)) {
            wrapper.hidden = true;
            byId("questionTableHead").replaceChildren();
            byId("questionTableBody").replaceChildren();
            return;
        }
        const head = document.createElement("tr");
        table.headers.forEach((value) => {
            const cell = document.createElement("th");
            cell.textContent = String(value);
            head.append(cell);
        });
        const body = document.createDocumentFragment();
        table.rows.forEach((row) => {
            const tr = document.createElement("tr");
            row.forEach((value) => {
                const cell = document.createElement("td");
                cell.textContent = String(value);
                tr.append(cell);
            });
            body.append(tr);
        });
        byId("questionTableHead").replaceChildren(head);
        byId("questionTableBody").replaceChildren(body);
        wrapper.hidden = false;
    }

    function renderQuestion() {
        const question = currentQuestion();
        if (!question) return;
        const isMockExam11 = [
            "SparkEd Pulse™ 2027 — Mock Examination 1.1",
            "SPARKED PULSE 2027 - MOCK EXAMINATION 1.1"
        ].includes(state.examination?.name);
        document.body.classList.toggle("mock-exam-11", isMockExam11);
        document.body.classList.toggle("mock-exam-11-english", isMockExam11 && question.subject === "english");
        setText("currentSubject", subjectNames[question.subject] || question.subject);
        setText("questionNumber", String(question.questionNumber || state.index + 1).padStart(2, "0"));
        setText("totalQuestions", state.questions.length);
        setText("questionType", (question.type || "multiple choice").replaceAll("_", " ").toUpperCase());
        setText("questionInstruction", question.instruction || "Choose the most appropriate option.");
        api.renderMath(byId("questionText"), question.prompt || "");

        const passage = byId("passagePanel");
        passage.hidden = !question.passage;
        if (question.passage) api.renderMath(byId("passageContent"), question.passage);
        byId("passageContent").hidden = false;
        byId("passageToggle").textContent = "Collapse passage";
        const passageInstruction = byId("passageInstruction");
        passageInstruction.textContent = question.passageInstruction || "";
        passageInstruction.hidden = !question.passageInstruction;

        const subjectRule = state.examination?.subjects?.[question.subject] || {};
        const subjectInstructions = [subjectRule.instructions || ""];
        if (subjectRule.timeAllocationMinutes) {
            subjectInstructions.push(`Suggested subject time: ${subjectRule.timeAllocationMinutes} minutes. The examination timer remains continuous.`);
        }
        if (Number(subjectRule.negativeMarking) > 0) {
            subjectInstructions.push(`Scoring: ${subjectRule.negativeMarking} mark(s) are deducted for each incorrect answer in this subject.`);
        }
        const subjectInstruction = subjectInstructions.filter(Boolean).join("\n\n");
        const subjectInstructionElement = byId("subjectExamInstructions");
        subjectInstructionElement.textContent = subjectInstruction;
        subjectInstructionElement.hidden = !subjectInstruction;

        const media = byId("questionMedia");
        media.hidden = !question.imageUrl;
        if (question.imageUrl) {
            byId("questionImage").src = question.imageUrl;
            setText("questionImageCaption", question.imageCaption || "");
        } else {
            byId("questionImage").removeAttribute("src");
        }
        fillTable(question);

        const answer = state.answers.get(question.id) || "";
        radios.forEach((radio) => {
            const option = question.options?.[radio.value] ?? question.options?.[radio.value.toLowerCase()] ?? "";
            api.renderMath(radio.closest("label").querySelector(".option-text"), option);
            radio.checked = answer === radio.value;
        });
        byId("answerFeedback").textContent = answer ? "Answer saved for this question." : "Select an option to answer this question.";
        byId("previousQuestion").disabled = state.index === 0;
        byId("nextQuestion").disabled = state.index === state.questions.length - 1;
        const marked = state.review.has(question.id);
        byId("flagQuestionButton").setAttribute("aria-pressed", String(marked));
        byId("flagQuestionButton").textContent = marked ? "⚑ Remove review mark" : "⚑ Mark for review";
        byId("reviewQuestion").textContent = marked ? "⚑ Remove review mark" : "⚑ Review later";
        document.querySelectorAll(".subject-progress-item").forEach((item) => {
            item.classList.toggle("active", item.dataset.subject === question.subject);
        });
        byId("paletteSubject").value = question.subject;
        renderPalette();
        updateCounts();
    }

    function updatePending(questionId) {
        const record = {
            questionId,
            answer: state.answers.get(questionId) || null,
            markedForReview: state.review.has(questionId)
        };
        state.pending.set(questionId, record);
        persistQueue();
    }

    async function flushQueue() {
        if (!navigator.onLine || !state.pending.size || state.flushPromise) return state.flushPromise;
        state.flushPromise = (async () => {
            status("Saving answers...", "saving");
            for (const [questionId, record] of [...state.pending.entries()]) {
                try {
                    await api.post("/exam/answer", record);
                    state.serverConnected = true;
                    if (state.pending.get(questionId) === record) state.pending.delete(questionId);
                } catch (error) {
                    state.serverConnected = false;
                    if (error.status === 401) {
                        location.replace("login.html");
                        return;
                    }
                    if (error.status === 409) {
                        state.expired = true;
                        window.setTimeout(() => submitExam(true), 0);
                        return;
                    }
                    status(navigator.onLine ? "Save pending" : "Offline; answers queued", "error");
                    persistQueue();
                    return;
                }
            }
            persistQueue();
            status("All answers saved", "saved");
        })().finally(() => {
            state.flushPromise = null;
        });
        return state.flushPromise;
    }

    function queueAnswer(value) {
        const question = currentQuestion();
        if (!question) return;
        if (value) state.answers.set(question.id, value);
        else state.answers.delete(question.id);
        updatePending(question.id);
        setText("answerFeedback", value ? "Saving your answer..." : "Answer cleared.");
        renderPalette();
        updateCounts();
        status(navigator.onLine ? "Saving..." : "Offline; answer queued", navigator.onLine ? "saving" : "error");
        window.clearTimeout(clearTimer);
        clearTimer = window.setTimeout(flushQueue, 350);
    }

    function toggleReview() {
        const question = currentQuestion();
        if (!question) return;
        if (state.review.has(question.id)) state.review.delete(question.id);
        else state.review.add(question.id);
        updatePending(question.id);
        renderQuestion();
        flushQueue();
    }

    function createIdempotencyKey() {
        if (window.crypto?.randomUUID) return window.crypto.randomUUID();
        const bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }

    async function submitExam(automatic = false) {
        if (state.submitted) return;
        state.submitted = true;
        state.expired = state.expired || automatic;
        byId("submitModal").hidden = true;
        byId("timeExpiredModal").hidden = !automatic;
        if (automatic) setText("timeExpiredStatus", "Submitting saved responses...");
        try {
            await flushQueue();
            const result = await api.post("/exam/submit", {
                idempotencyKey: createIdempotencyKey(),
                pendingAnswers: [...state.pending.values()]
            });
            sessionStorage.removeItem(storageKey(state.attempt.id));
            const reference = result?.submissionReference || result?.attempt?.submissionReference;
            if (reference) sessionStorage.setItem("sparked:submission-reference", reference);
            location.assign(examId ? `submitted.html?examId=${encodeURIComponent(examId)}` : "submitted.html");
        } catch (error) {
            state.submitted = false;
            if (automatic) state.expired = true;
            if (automatic) setText("timeExpiredStatus", `${error.message} Reconnecting will retry submission.`);
            else {
                byId("timeExpiredModal").hidden = true;
                byId("submitModal").hidden = false;
                const modalError = byId("submitModalError");
                modalError.textContent = `${error.message} Your answers are still saved; confirm submission again to retry.`;
                modalError.hidden = false;
                status(error.message, "error");
            }
        }
    }

    function openModal(element) {
        element.hidden = false;
        element.querySelector("button")?.focus();
    }

    async function recordSecurityEvent(eventType) {
        if (!state.attempt?.examId) return;
        try {
            await api.post("/exam/security-event", { examId: state.attempt.examId, eventType });
        } catch {
            const notice = byId("examSecurityNotice");
            notice.textContent = "An examination session event could not be recorded. Your answers remain saved.";
            notice.hidden = false;
        }
    }

    function bindEvents() {
        const fullscreenButton = byId("fullscreenExamButton");
        const securityNotice = byId("examSecurityNotice");
        const securityEnabled = Boolean(state.examination?.tabWarningEnabled);
        fullscreenButton.hidden = !state.examination?.fullscreenRequired;
        if (state.examination?.fullscreenRequired) {
            securityNotice.textContent = "This examination requests full-screen mode. Browser full-screen status is recorded as a review event, not an automatic misconduct finding.";
            securityNotice.hidden = false;
        }
        let enteredFullscreen = Boolean(document.fullscreenElement);
        fullscreenButton.addEventListener("click", async () => {
            try {
                await document.documentElement.requestFullscreen();
                enteredFullscreen = true;
                fullscreenButton.hidden = true;
            } catch {
                securityNotice.textContent = "Full-screen mode is unavailable or was not permitted by this browser. You may continue; this browser signal is not treated as proof of misconduct.";
                securityNotice.hidden = false;
            }
        });
        document.addEventListener("fullscreenchange", () => {
            if (document.fullscreenElement) {
                enteredFullscreen = true;
                fullscreenButton.hidden = true;
                return;
            }
            if (enteredFullscreen) {
                enteredFullscreen = false;
                fullscreenButton.hidden = Boolean(state.examination?.fullscreenRequired);
                void recordSecurityEvent("fullscreen_exit");
            }
        });
        if (securityEnabled) {
            document.addEventListener("visibilitychange", () => {
                if (document.hidden) void recordSecurityEvent("tab_hidden");
            });
        }
        byId("previousQuestion").addEventListener("click", () => {
            if (state.index > 0) { state.index -= 1; renderQuestion(); }
        });
        byId("nextQuestion").addEventListener("click", () => {
            if (state.index < state.questions.length - 1) { state.index += 1; renderQuestion(); }
        });
        radios.forEach((radio) => radio.addEventListener("change", () => queueAnswer(radio.value)));
        byId("flagQuestionButton").addEventListener("click", toggleReview);
        byId("reviewQuestion").addEventListener("click", toggleReview);
        byId("paletteSubject").addEventListener("change", (event) => {
            const first = state.questions.findIndex((question) => question.subject === event.target.value);
            if (first >= 0) { state.index = first; renderQuestion(); }
            else renderPalette();
        });
        byId("subjectProgressBar")?.addEventListener("click", (event) => {
            const item = event.target.closest("[data-subject]");
            if (!item) return;
            const index = state.questions.findIndex((question) => question.subject === item.dataset.subject);
            if (index >= 0) { state.index = index; renderQuestion(); }
        });
        document.querySelector(".subject-progress-bar").addEventListener("click", (event) => {
            const item = event.target.closest("[data-subject]");
            if (!item) return;
            const index = state.questions.findIndex((question) => question.subject === item.dataset.subject);
            if (index >= 0) { state.index = index; renderQuestion(); }
        });
        byId("passageToggle").addEventListener("click", () => {
            const content = byId("passageContent");
            content.hidden = !content.hidden;
            byId("passageToggle").textContent = content.hidden ? "Expand passage" : "Collapse passage";
        });
        byId("openSubmitModal").addEventListener("click", () => {
            setText("modalAnswered", state.questions.filter((question) => state.answers.has(question.id)).length);
            setText("modalUnanswered", state.questions.filter((question) => !state.answers.has(question.id)).length);
            setText("modalReview", state.review.size);
            byId("submitModalError").hidden = true;
            const warning = byId("modalUnansweredWarning");
            const unanswered = state.questions.filter((question) => !state.answers.has(question.id)).length;
            warning.textContent = `You still have ${unanswered} unanswered question${unanswered === 1 ? "" : "s"}. Unanswered questions score zero. You may continue the examination instead of submitting.`;
            warning.hidden = unanswered === 0;
            openModal(byId("submitModal"));
        });
        byId("cancelSubmit").addEventListener("click", () => { byId("submitModal").hidden = true; });
        byId("confirmSubmit").addEventListener("click", () => submitExam(false));
        byId("examMenuButton").addEventListener("click", () => { byId("examMenuPanel").hidden = !byId("examMenuPanel").hidden; });
        byId("sidebarClose").addEventListener("click", () => byId("questionSidebar").classList.remove("active", "mobile-open"));
        byId("togglePalette").addEventListener("click", () => {
            byId("questionSidebar").classList.toggle("active");
            byId("examMenuPanel").hidden = true;
        });
        byId("menuSubmit").addEventListener("click", () => {
            byId("examMenuPanel").hidden = true;
            byId("openSubmitModal").click();
        });
        byId("showKeyboardHelp").addEventListener("click", () => {
            byId("examMenuPanel").hidden = true;
            openModal(byId("keyboardHelpModal"));
        });
        byId("closeKeyboardHelp").addEventListener("click", () => { byId("keyboardHelpModal").hidden = true; });
        document.querySelectorAll(".modal-overlay").forEach((modal) => modal.addEventListener("click", (event) => {
            if (event.target === modal && modal.id !== "timeExpiredModal") modal.hidden = true;
        }));
        document.addEventListener("keydown", (event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
            const key = event.key.toLowerCase();
            if (key === "arrowright" || key === "enter") { event.preventDefault(); byId("nextQuestion").click(); }
            else if (key === "arrowleft") { event.preventDefault(); byId("previousQuestion").click(); }
            else if (["a", "b", "c", "d"].includes(key)) {
                const radio = document.querySelector(`input[name="questionAnswer"][value="${key.toUpperCase()}"]`);
                if (radio) { radio.checked = true; queueAnswer(radio.value); }
            } else if (key === "r") toggleReview();
            else if (key === "p") byId("togglePalette").click();
        });
        window.addEventListener("online", () => {
            flushQueue();
            if (state.expired) submitExam(true);
        });
        window.addEventListener("offline", () => status("Offline; answers queued", "error"));
        window.addEventListener("beforeunload", persistQueue);
        window.setInterval(() => {
            if (!state.submitted && navigator.onLine) api.get(`/exam/status${examQuery}`).then((result) => {
                if (result?.attempt?.status === "submitted") {
                    location.assign(examId ? `submitted.html?examId=${encodeURIComponent(examId)}` : "submitted.html");
                }
            }).catch(() => {});
        }, 30000);
    }

    async function initialize() {
        status("Connecting...");
        let response;
        try {
            response = await api.get(`/exam/current${examQuery}`);
            state.serverConnected = true;
            state.examination = response.examination || null;
            const publicQuestions = (response.questions || []).map((question) => ({
                id: question.id,
                subject: question.subject,
                questionNumber: question.questionNumber,
                type: question.type,
                prompt: question.prompt,
                instruction: question.instruction,
                options: question.options,
                passage: question.passage,
                passageInstruction: question.passageInstruction,
                imageUrl: question.imageUrl,
                imageCaption: question.imageCaption,
                tableData: question.tableData
            }));
                try {
                    sessionStorage.setItem(snapshotKey, JSON.stringify({
                        attempt: { id: response.attempt?.id, expiresAt: response.attempt?.expiresAt, status: response.attempt?.status },
                        serverNow: response.serverNow,
                        examination: response.examination || null,
                        questions: publicQuestions,
                        candidate: response.candidate,
                        answers: response.answers || {},
                        markedQuestionIds: response.markedQuestionIds || []
                    }));
                } catch {}
        } catch (error) {
            state.serverConnected = false;
                if (error.status !== 0) {
                    if (error.status === 401) location.replace("login.html");
                    else if (error.status === 404 || error.status === 409) location.replace("dashboard.html");
                    else {
                        status(error.message, "error");
                        byId("questionText").textContent = `${error.message} Refresh this page to retry.`;
                    }
                    return;
                }
            try {
                response = JSON.parse(sessionStorage.getItem(snapshotKey) || "null");
            } catch {
                response = null;
            }
            if (!response?.attempt?.expiresAt || new Date(response.attempt.expiresAt).getTime() <= Date.now()) {
                status(error.message, "error");
                byId("questionText").textContent = `${error.message} Refresh this page to retry.`;
                return;
            }
            status("Offline; restored this examination from the current tab", "error");
        }

        try {
            state.attempt = response.attempt;
            state.examination = response.examination || null;
            state.questions = Array.isArray(response.questions) ? response.questions : [];
            if (!state.attempt?.id || !state.attempt?.expiresAt || !state.questions.length) throw new Error("The active examination could not be loaded.");
            if (state.attempt.status === "submitted") { location.replace("submitted.html"); return; }
            for (const [questionId, answer] of Object.entries(response.answers || {})) {
                if (answer) state.answers.set(questionId, answer);
            }
            for (const questionId of response.markedQuestionIds || []) state.review.add(questionId);
            restoreQueue();
            setText("candidateName", response.candidate?.fullName || "Candidate");
            setText("candidateAvatar", (response.candidate?.fullName || "S").trim().charAt(0).toUpperCase());
            const examInstructions = response.examination?.instructions || "";
            byId("examInstructionsDisclosure").hidden = !examInstructions;
            byId("examInstructionsText").textContent = examInstructions;
            subjects.forEach((subject) => {
                const item = document.querySelector(`.subject-progress-item[data-subject="${subject}"]`);
                if (item) item.hidden = !state.questions.some((question) => question.subject === subject);
            });
            [...byId("paletteSubject").options].forEach((option) => {
                option.hidden = !state.questions.some((question) => question.subject === option.value);
                option.disabled = option.hidden;
            });
            bindEvents();
            if (response.examination?.calculator) window.SparkEdCalculator?.initialize(response.examination.calculator);
            const requestedQuestion = new URLSearchParams(location.search).get("question");
            const requestedIndex = requestedQuestion ? questionIndex(requestedQuestion) : -1;
            if (requestedIndex >= 0) state.index = requestedIndex;
            renderQuestion();
            window.SparkEdTimer.start(state.attempt.expiresAt, () => submitExam(true), response.serverNow);
            status(state.pending.size ? "Syncing saved answers..." : "Connected", "saved");
            flushQueue();
        } catch (error) {
            if (error.status === 401) { location.replace("login.html"); return; }
            if (error.status === 404 || error.status === 409) { location.replace("dashboard.html"); return; }
            status(error.message, "error");
            byId("questionText").textContent = `${error.message} Refresh this page to retry.`;
        }
    }

    initialize();
})();
