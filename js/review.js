(() => {
    const api = window.SparkEdAPI;
    const lockedPanel = document.getElementById("reviewLockedPanel");
    const reviewContent = document.getElementById("reviewContent");
    const subjects = ["english", "biology", "chemistry", "physics"];
    const subjectNames = { english: "English Language", biology: "Biology", chemistry: "Chemistry", physics: "Physics" };
    const state = { data: null, subject: "english", questions: [], index: 0 };
    const byId = (id) => document.getElementById(id);
    const examId = new URLSearchParams(location.search).get("examId");
    const resultsQuery = examId ? `?examId=${encodeURIComponent(examId)}` : "";

    function showLocked(message) {
        reviewContent.hidden = true;
        lockedPanel.hidden = false;
        if (message) byId("lockedStatus").textContent = message;
    }

    function setText(id, value) {
        const element = byId(id);
        if (element) element.textContent = value ?? "";
    }

    function subjectQuestions() {
        return state.data.questions.filter((question) => question.subject === state.subject);
    }

    function renderList() {
        const questions = subjectQuestions();
        const list = byId("reviewQuestionList");
        const fragment = document.createDocumentFragment();
        questions.forEach((question, index) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = String(index + 1);
            button.setAttribute("aria-label", `Question ${index + 1}, ${question.isCorrect ? "correct" : question.selectedAnswer ? "incorrect" : "unanswered"}`);
            if (question.isCorrect) button.classList.add("correct");
            else if (question.selectedAnswer) button.classList.add("incorrect");
            if (index === state.index) button.classList.add("active");
            button.addEventListener("click", () => { state.index = index; renderQuestion(); });
            fragment.append(button);
        });
        list.replaceChildren(fragment);
        setText("reviewQuestionCount", `${questions.length} questions`);
    }

    function renderQuestion() {
        const questions = subjectQuestions();
        const question = questions[state.index];
        if (!question) return;
        setText("reviewCurrentSubject", subjectNames[state.subject]);
        setText("reviewQuestionNumber", `QUESTION ${String(state.index + 1).padStart(2, "0")}`);
        setText("reviewAnswerStatus", question.selectedAnswer ? (question.isCorrect ? "CORRECT" : "INCORRECT") : "UNANSWERED");
        byId("reviewAnswerStatus").classList.toggle("incorrect", Boolean(question.selectedAnswer && !question.isCorrect));
        const passage = byId("reviewPassage");
        passage.hidden = !question.passage;
        if (question.passage) api.renderMath(byId("reviewPassageText"), question.passage);
        api.renderMath(byId("reviewQuestionText"), question.prompt || "");

        const media = byId("reviewQuestionMedia");
        media.hidden = !question.imageUrl;
        if (question.imageUrl) {
            byId("reviewQuestionImage").src = question.imageUrl;
            setText("reviewImageCaption", question.imageCaption || "");
        } else byId("reviewQuestionImage").removeAttribute("src");

        const table = question.tableData;
        const tableWrapper = byId("reviewQuestionTable");
        if (table && Array.isArray(table.headers) && Array.isArray(table.rows)) {
            const header = document.createElement("tr");
            table.headers.forEach((value) => {
                const cell = document.createElement("th");
                cell.textContent = String(value);
                header.append(cell);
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
            byId("reviewTableHead").replaceChildren(header);
            byId("reviewTableBody").replaceChildren(body);
            tableWrapper.hidden = false;
        } else {
            tableWrapper.hidden = true;
            byId("reviewTableHead").replaceChildren();
            byId("reviewTableBody").replaceChildren();
        }

        const optionKeys = ["A", "B", "C", "D"];
        optionKeys.forEach((key) => {
            const option = byId(`reviewOption${key}`);
            api.renderMath(option, question.options?.[key] ?? question.options?.[key.toLowerCase()] ?? "");
            const wrapper = option.closest(".review-option");
            wrapper.classList.toggle("user-answer", question.selectedAnswer === key);
            wrapper.classList.toggle("correct-answer", question.correctAnswer === key);
            const tag = wrapper.querySelector("small");
            tag.textContent = question.correctAnswer === key ? "Correct answer" : question.selectedAnswer === key ? "Your answer" : "";
        });
        setText("correctAnswerText", question.correctAnswer ? `${question.correctAnswer}: ${question.options?.[question.correctAnswer] || ""}` : "Not available");
        setText("answerExplanation", question.explanation || "No explanation was provided for this question.");
        byId("previousReviewQuestion").disabled = state.index === 0;
        byId("nextReviewQuestion").disabled = state.index === questions.length - 1;
        renderList();
    }

    function setSubject(subject) {
        if (!subjects.includes(subject) || !state.data?.questions.some((question) => question.subject === subject)) return;
        state.subject = subject;
        state.index = 0;
        document.querySelectorAll("[data-review-subject]").forEach((button) => {
            const active = button.dataset.reviewSubject === subject;
            button.classList.toggle("active", active);
            button.setAttribute("aria-selected", String(active));
        });
        renderQuestion();
    }

    function renderSummary(data) {
        const questions = data.questions || [];
        const correct = questions.filter((question) => question.isCorrect).length;
        const unanswered = questions.filter((question) => !question.selectedAnswer).length;
        setText("reviewCandidateName", data.candidate?.fullName || "Candidate");
        setText("reviewReference", data.submissionReference || "—");
        setText("reviewTotalQuestions", questions.length);
        setText("reviewCorrectCount", correct);
        setText("reviewWrongCount", questions.length - correct - unanswered);
        setText("reviewUnansweredCount", unanswered);
    }

    byId("previousReviewQuestion").addEventListener("click", () => {
        if (state.index > 0) { state.index -= 1; renderQuestion(); }
    });
    byId("nextReviewQuestion").addEventListener("click", () => {
        if (state.index < subjectQuestions().length - 1) { state.index += 1; renderQuestion(); }
    });
    document.querySelectorAll("[data-review-subject]").forEach((button) => button.addEventListener("click", () => setSubject(button.dataset.reviewSubject)));

    (async () => {
        try {
            const response = await api.get(`/results/me${resultsQuery}`);
            if (!response?.published || !Array.isArray(response.questions)) {
                showLocked(response?.statusMessage || "Awaiting result publication");
                return;
            }
            state.data = response;
            state.questions = response.questions;
            document.querySelectorAll("[data-review-subject]").forEach((button) => {
                button.hidden = !response.questions.some((question) => question.subject === button.dataset.reviewSubject);
            });
            reviewContent.hidden = false;
            lockedPanel.hidden = true;
            renderSummary(response);
            setSubject(response.questions.find((question) => subjects.includes(question.subject))?.subject || "english");
        } catch (error) {
            if (error.status === 401) { location.replace("login.html"); return; }
            if (error.status === 403 || error.status === 404 || error.status === 423) {
                showLocked(error.details?.statusMessage || "Awaiting result publication");
                return;
            }
            showLocked("Unable to load your review right now. Please try again shortly.");
        }
    })();
})();
