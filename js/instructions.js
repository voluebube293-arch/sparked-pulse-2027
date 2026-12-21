(() => {
    const api = window.SparkEdAPI;
    const form = document.getElementById("examAccessForm");
    if (!form) return;

    const alertBox = document.getElementById("accessAlert");
    const pinInput = document.getElementById("examPin");
    const examNumberInput = document.getElementById("examNumber");
    const rules = document.getElementById("confirmRules");
    const startButton = document.getElementById("beginExamButton");
    const requestedExamId = new URLSearchParams(location.search).get("examId");
    const state = {
        activeAttempt: null,
        scheduledMode: false,
        selectedExam: null,
        checkin: null,
        checkinData: null,
        examinations: []
    };
    const subjectNames = {
        english: "English Language",
        biology: "Biology",
        chemistry: "Chemistry",
        physics: "Physics"
    };

    function showError(message) {
        alertBox.textContent = message;
        alertBox.hidden = false;
    }

    function updateButton() {
        const examCanStart = !state.scheduledMode || Boolean(state.selectedExam?.canStart);
        const missingExamNumber = state.scheduledMode && !examNumberInput.value.trim();
        const checkinComplete = !state.scheduledMode || Boolean(state.checkin);
        startButton.disabled = !rules.checked || !pinInput.value.trim() || missingExamNumber || !examCanStart || !checkinComplete;
        if (state.scheduledMode) {
            startButton.firstChild.textContent = state.selectedExam?.canStart
                ? (checkinComplete ? "Verify PIN and start examination " : "Complete check-in first ")
                : "Select an open examination ";
        }
    }

    function setCandidate(user) {
        const name = document.getElementById("candidateName");
        const email = document.getElementById("candidateEmail");
        if (name && user?.fullName) name.textContent = user.fullName;
        if (email && user?.email) email.textContent = user.email;
    }

    function renderAdmissionSlip(details) {
        const { candidate, examination } = details;
        const slip = document.getElementById("admissionSlip");
        slip.replaceChildren();
        const brand = document.createElement("header");
        brand.className = "admission-slip-header";
        const heading = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = "SPARKED PULSE™ 2027";
        const subtitle = document.createElement("span");
        subtitle.textContent = "EXAMINATION ADMISSION SLIP";
        heading.append(title, subtitle);
        brand.append(heading);
        const reference = document.createElement("span");
        reference.className = "admission-slip-reference";
        reference.textContent = candidate.candidateNumber;
        brand.append(reference);
        slip.append(brand);

        const headingExam = document.createElement("h2");
        headingExam.textContent = examination.name;
        slip.append(headingExam);
        const detailsGrid = document.createElement("dl");
        detailsGrid.className = "admission-slip-details";
        const entries = [
            ["Candidate", candidate.fullName],
            ["SparkEd candidate number", candidate.candidateNumber],
            ["Examination number", details.examinationNumber],
            ["Registered email", candidate.email],
            ["Primary phone", candidate.phoneNumber || "Not provided"],
            ["WhatsApp", candidate.whatsappNumber || "Not provided"],
            ["Institution", candidate.institution || "Not provided"],
            ["Examination date and time", new Date(examination.startsAt).toLocaleString()],
            ["Duration", `${examination.durationMinutes} minutes`],
            ["Venue", examination.venue || "Online examination"],
            ["Subjects", examination.subjects.map((subject) => `${subjectNames[subject.subject_code] || subject.subject_code} (${examination.subjectQuestionCounts?.[subject.subject_code] || 0} questions)`).join(", ")],
            ["Total questions", String(examination.questionCount)],
            ["Calculator", examination.calculatorAllowed ? `${examination.calculatorType} calculator permitted` : "Not permitted"]
        ];
        entries.forEach(([label, value]) => {
            const term = document.createElement("dt");
            term.textContent = label;
            const description = document.createElement("dd");
            description.textContent = value;
            detailsGrid.append(term, description);
        });
        slip.append(detailsGrid);
        const instructions = document.createElement("section");
        instructions.className = "admission-slip-instructions";
        const instructionsHeading = document.createElement("h3");
        instructionsHeading.textContent = "Examination instructions";
        const instructionsText = document.createElement("p");
        instructionsText.textContent = examination.instructions || "Follow the instructions presented in the examination interface.";
        instructions.append(instructionsHeading, instructionsText);
        for (const subject of examination.subjects) {
            const details = [];
            if (subject.instructions) details.push(subject.instructions);
            if (subject.time_allocation_minutes) details.push(`Time guidance: ${subject.time_allocation_minutes} minutes.`);
            if (Number(subject.negative_marking) > 0) details.push(`Incorrect answers are subject to a ${subject.negative_marking}-mark deduction; unanswered questions are not deducted.`);
            if (!details.length) continue;
            const subjectInstruction = document.createElement("p");
            subjectInstruction.textContent = `${subjectNames[subject.subject_code] || subject.subject_code}: ${details.join(" ")}`;
            instructions.append(subjectInstruction);
        }
        slip.append(instructions);
        const note = document.createElement("p");
        note.className = "admission-slip-secret-note";
        note.textContent = "Keep this slip private. Your examination PIN is never printed or included in a QR code.";
        slip.append(note);
        document.getElementById("checkinExamTitle").textContent = `Check-in: ${examination.name}`;
        document.getElementById("scheduledCheckinPanel").hidden = false;
        state.checkin = Boolean(details.checkin?.acknowledged_instructions_at) || !examination.checkinRequired;
        document.getElementById("examAccessForm").hidden = Boolean(examination.checkinRequired && !details.checkin);
        document.getElementById("checkinAcknowledge").checked = Boolean(details.checkin);
        document.getElementById("confirmCheckin").disabled = Boolean(details.checkin?.acknowledged_instructions_at);
        document.getElementById("confirmCheckin").textContent = details.checkin ? "Check-in confirmed" : "Confirm details and check in";
        document.getElementById("examNumber").value = details.examinationNumber;
        rules.checked = state.checkin;
        updateButton();
    }

    async function selectExamination(exam, card, buttonElement) {
        state.selectedExam = exam;
        state.checkin = null;
        state.checkinData = null;
        document.querySelectorAll(".scheduled-exam-option").forEach((item) => item.classList.remove("selected"));
        card.classList.add("selected");
        document.querySelectorAll(".scheduled-exam-select").forEach((item) => {
            item.textContent = "Select examination";
            item.setAttribute("aria-pressed", "false");
        });
        buttonElement.textContent = "Selected";
        buttonElement.setAttribute("aria-pressed", "true");
        document.getElementById("scheduledCheckinPanel").hidden = true;
        form.hidden = true;
        const selected = document.getElementById("selectedScheduledExam");
        selected.textContent = exam.canStart
            ? `Selected: ${exam.name}. Review your admission slip and complete check-in.`
            : `Selected: ${exam.name}. It opens ${new Date(exam.startsAt).toLocaleString()}.`;
        selected.hidden = false;
        try {
            const details = await api.get(`/exam/checkin?examId=${encodeURIComponent(exam.id)}`);
            if (state.selectedExam?.id !== exam.id) return;
            state.checkinData = details;
            state.checkin = Boolean(details.checkin?.acknowledged_instructions_at) || !details.examination.checkinRequired;
            renderAdmissionSlip(details);
            document.getElementById("examAccessForm").hidden = Boolean(details.examination.checkinRequired && !state.checkin);
            document.getElementById("examNumberGroup").hidden = false;
            examNumberInput.disabled = false;
            examNumberInput.required = true;
            pinInput.maxLength = 16;
        } catch (error) {
            if (state.selectedExam?.id !== exam.id) return;
            showError(error.message);
            document.getElementById("scheduledCheckinPanel").hidden = true;
            document.getElementById("examAccessForm").hidden = false;
        }
        updateButton();
    }

    function renderExaminations(examinations) {
        const list = document.getElementById("scheduledExamList");
        list.replaceChildren();
        if (!examinations.length) {
            const empty = document.createElement("p");
            empty.className = "scheduled-exam-empty";
            empty.textContent = "This examination is not available to your account. Return to your dashboard to choose an available examination.";
            const back = document.createElement("a");
            back.href = "dashboard.html#exams";
            back.className = "button button-outline scheduled-exam-select";
            back.textContent = "Back to available examinations";
            list.append(empty, back);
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
            select.addEventListener("click", () => selectExamination(exam, card, select));
            card.append(select);
            list.append(card);
            if (exam.id === requestedExamId) {
                select.hidden = true;
                selectExamination(exam, card, select);
            }
        });
    }

    const contactForm = document.getElementById("candidateContactForm");
    contactForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const status = document.getElementById("candidateContactStatus");
        const buttonElement = contactForm.querySelector('button[type="submit"]');
        buttonElement.disabled = true;
        status.textContent = "Saving contact information...";
        try {
            const result = await api.put("/auth/profile", {
                phoneNumber: document.getElementById("profilePhone").value,
                whatsappNumber: document.getElementById("profileWhatsapp").value,
                whatsappUpdatesConsent: document.getElementById("profileWhatsappConsent").checked,
                institution: document.getElementById("profileInstitution").value
            });
            status.textContent = result.phoneNumberVerified
                ? "Contact information saved. Your primary phone number has been verified."
                : "Contact information saved. Phone numbers remain unverified until administrator review.";
            if (!document.getElementById("profileWhatsapp").value.trim()) document.getElementById("profileWhatsappConsent").checked = false;
            if (state.checkinData) {
                const updated = await api.get(`/exam/checkin?examId=${encodeURIComponent(state.selectedExam.id)}`);
                state.checkinData = updated;
                renderAdmissionSlip(updated);
            }
        } catch (error) {
            status.textContent = error.message;
        } finally {
            buttonElement.disabled = false;
        }
    });

    document.getElementById("profileWhatsapp").addEventListener("input", (event) => {
        if (!event.currentTarget.value.trim()) document.getElementById("profileWhatsappConsent").checked = false;
    });
    document.getElementById("checkinAcknowledge").addEventListener("change", (event) => {
        document.getElementById("confirmCheckin").disabled = !event.currentTarget.checked || Boolean(state.checkin);
    });
    document.getElementById("confirmCheckin").addEventListener("click", async () => {
        if (!state.selectedExam || !document.getElementById("checkinAcknowledge").checked) return;
        const buttonElement = document.getElementById("confirmCheckin");
        buttonElement.disabled = true;
        try {
            await api.post(`/exam/checkin?examId=${encodeURIComponent(state.selectedExam.id)}`, {
                examId: state.selectedExam.id,
                acknowledgeInstructions: true
            });
            state.checkin = true;
            state.checkinData.checkin = { acknowledged_instructions_at: new Date().toISOString() };
            buttonElement.textContent = "Check-in confirmed";
            document.getElementById("examAccessForm").hidden = false;
            rules.checked = true;
            updateButton();
        } catch (error) {
            showError(error.message);
            buttonElement.disabled = false;
        }
    });
    document.getElementById("reportCheckinDetails").addEventListener("click", async () => {
        const status = document.getElementById("checkinReportStatus");
        const message = document.getElementById("checkinCorrection").value.trim();
        if (!state.selectedExam || message.length < 5) {
            status.textContent = "Describe the incorrect detail (at least five characters).";
            return;
        }
        try {
            await api.post("/exam/checkin-report", { examId: state.selectedExam.id, message });
            status.textContent = "Correction request sent to the examination administrators. Please wait for review before proceeding if this affects your eligibility.";
        } catch (error) {
            status.textContent = error.message;
        }
    });
    document.getElementById("printAdmissionSlip").addEventListener("click", () => window.print());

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
            if (error.status === 409 && error.details?.status === "submitted") {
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
            const profilePayload = await api.get("/auth/profile");
            const profile = profilePayload.profile;
            document.getElementById("profileCandidateNumber").value = profile.candidateNumber || "";
            document.getElementById("profileEmail").value = profile.email || "";
            document.getElementById("profilePhone").value = profile.phoneNumber || "";
            document.getElementById("profileWhatsapp").value = profile.whatsappNumber || "";
            document.getElementById("profileWhatsappConsent").checked = Boolean(profile.whatsappUpdatesConsent);
            document.getElementById("profileInstitution").value = profile.institution || "";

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
                form.querySelector(".form-checkbox").hidden = true;
                document.getElementById("examNumberGroup").hidden = false;
                examNumberInput.disabled = false;
                examNumberInput.required = true;
                examNumberInput.maxLength = 32;
                pinInput.maxLength = 16;
                if (!requestedExamId) {
                    location.replace("dashboard.html#exams");
                    return;
                }
                state.examinations = (availability.examinations || []).filter((exam) => exam.id === requestedExamId);
                const examination = state.examinations[0];
                if (examination?.attemptStatus === "submitted") {
                    location.replace(`submitted.html?examId=${encodeURIComponent(examination.id)}`);
                    return;
                }
                if (examination && requestedExamId) {
                    document.title = `${examination.name} | Examination Instructions | SparkEd Pulse™ 2027`;
                    document.getElementById("placardExamName").textContent = examination.name.toUpperCase();
                }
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
