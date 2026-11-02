(() => {
    const api = window.SparkEdAPI;
    const form = document.getElementById("examAccessForm");
    if (!form) return;

    const alertBox = document.getElementById("accessAlert");
    const pinInput = document.getElementById("examPin");
    const examNumberInput = document.getElementById("examNumber");
    const rules = document.getElementById("confirmRules");
    const startButton = document.getElementById("beginExamButton");
    const state = { activeAttempt: null, scheduledMode: false, selectedExam: null, examinations: [] };

    function showError(message) {
        alertBox.textContent = message;
        alertBox.hidden = false;
    }

    function updateButton() {
        const examCanStart = !state.scheduledMode || Boolean(state.selectedExam?.canStart);
        const missingExamNumber = state.scheduledMode && !examNumberInput.value.trim();
        startButton.disabled = !rules.checked || !pinInput.value.trim() || missingExamNumber || !examCanStart;
        if (state.scheduledMode) {
            startButton.firstChild.textContent = state.selectedExam?.canStart
                ? "Verify PIN and start examination "
                : "Select an open examination ";
        }
    }

    function setCandidate(user) {
        const name = document.getElementById("candidateName");
        const email = document.getElementById("candidateEmail");
        if (name && user?.fullName) name.textContent = user.fullName;
        if (email && user?.email) email.textContent = user.email;
    }

    function renderExaminations(examinations) {
        const list = document.getElementById("scheduledExamList");
        list.replaceChildren();
        if (!examinations.length) {
            const empty = document.createElement("p");
            empty.className = "scheduled-exam-empty";
            empty.textContent = "No published examinations are assigned to your account.";
            list.append(empty);
            form.hidden = true;
            return;
        }

        form.hidden = false;
        examinations.forEach((exam) => {
            const card = document.createElement("article");
            card.className = "scheduled-exam-option";
            const heading = document.createElement("div");
            heading.className = "scheduled-exam-option-heading";
            const title = document.createElement("h3");
            title.textContent = exam.name;
            const status = document.createElement("span");
            status.className = `scheduled-exam-status status-${exam.status}`;
            status.textContent = exam.attemptStatus === "submitted" ? "Completed" : exam.status;
            heading.append(title, status);

            const details = document.createElement("p");
            const subjects = (exam.subjects || []).join(", ");
            details.textContent = `${new Date(exam.startsAt).toLocaleString()} · ${exam.durationMinutes} minutes · ${exam.questionCount} questions · ${subjects}`;
            card.append(heading, details);
            if (exam.description) {
                const description = document.createElement("p");
                description.textContent = exam.description;
                card.append(description);
            }
            if (exam.instructions) {
                const instructions = document.createElement("p");
                instructions.className = "scheduled-exam-instructions";
                instructions.textContent = exam.instructions;
                card.append(instructions);
            }

            const select = document.createElement("button");
            select.type = "button";
            select.className = "button button-outline scheduled-exam-select";
            select.textContent = state.selectedExam?.id === exam.id ? "Selected" : "Select examination";
            select.setAttribute("aria-pressed", String(state.selectedExam?.id === exam.id));
            select.addEventListener("click", () => {
                state.selectedExam = exam;
                document.querySelectorAll(".scheduled-exam-option").forEach((item) => item.classList.remove("selected"));
                card.classList.add("selected");
                document.querySelectorAll(".scheduled-exam-select").forEach((item) => {
                    item.textContent = "Select examination";
                    item.setAttribute("aria-pressed", "false");
                });
                select.textContent = "Selected";
                select.setAttribute("aria-pressed", "true");
                const selected = document.getElementById("selectedScheduledExam");
                selected.textContent = exam.canStart
                    ? `Selected: ${exam.name}. Enter the examination PIN when you are ready.`
                    : `Selected: ${exam.name}. It opens ${new Date(exam.startsAt).toLocaleString()}.`;
                selected.hidden = false;
                updateButton();
            });
            card.append(select);
            list.append(card);
        });
    }

    rules.addEventListener("change", updateButton);
    pinInput.addEventListener("input", updateButton);
    examNumberInput.addEventListener("input", updateButton);
    document.querySelector(".logout-link")?.addEventListener("click", async (event) => {
        event.preventDefault();
        try { await api.post("/auth/logout"); } finally { location.assign("login.html"); }
    });

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        alertBox.hidden = true;
        if (!form.reportValidity()) return;
        if (!rules.checked) return showError("Confirm that you have read and understood the examination rules.");

        startButton.disabled = true;
        startButton.setAttribute("aria-busy", "true");
        try {
            const body = { pin: pinInput.value };
            if (state.scheduledMode) {
                body.examId = state.selectedExam.id;
                body.examinationNumber = examNumberInput.value.trim();
            }
            const response = await api.post("/exam/start", body);
            pinInput.value = "";
            examNumberInput.value = "";
            const examId = response?.attempt?.examId || state.selectedExam?.id;
            location.assign(examId ? `exam.html?examId=${encodeURIComponent(examId)}` : "exam.html");
        } catch (error) {
            if (error.status === 409) {
                location.assign("submitted.html");
                return;
            }
            showError(error.message);
            updateButton();
        } finally {
            startButton.removeAttribute("aria-busy");
        }
    });

    (async () => {
        try {
            const session = await api.get("/auth/me");
            const user = session?.user || session;
            if (user?.role === "admin") {
                location.assign("admin.html");
                return;
            }
            if (!user) {
                location.replace("login.html");
                return;
            }
            setCandidate(user);

            const availability = await api.get("/exam/available");
            state.scheduledMode = Boolean(availability.scheduledMode);
            state.activeAttempt = availability.activeAttempt;
            if (state.activeAttempt?.status === "in_progress") {
                const examId = state.activeAttempt.examId;
                location.assign(examId ? `exam.html?examId=${encodeURIComponent(examId)}` : "exam.html");
                return;
            }
            if (state.scheduledMode) {
                document.getElementById("scheduledExamsSection").hidden = false;
                document.getElementById("legacyExamOverview").hidden = true;
                document.getElementById("legacySubjectSection").hidden = true;
                document.getElementById("examNumberGroup").hidden = false;
                examNumberInput.disabled = false;
                examNumberInput.required = true;
                examNumberInput.maxLength = 32;
                pinInput.maxLength = 16;
                state.examinations = availability.examinations || [];
                renderExaminations(state.examinations);
                updateButton();
                return;
            }

            examNumberInput.disabled = true;
            examNumberInput.required = false;
            examNumberInput.value = "";
            pinInput.maxLength = 8;

            try {
                const status = await api.get("/exam/status");
                if (status?.attempt?.status === "in_progress") {
                    location.assign("exam.html");
                    return;
                }
                if (status?.attempt?.status === "submitted") location.assign("submitted.html");
            } catch (error) {
                if (![404, 409].includes(error.status)) throw error;
            }
            updateButton();
        } catch (error) {
            if (error.status === 401) {
                location.replace("login.html");
                return;
            }
            showError(error.message);
        }
    })();
})();
