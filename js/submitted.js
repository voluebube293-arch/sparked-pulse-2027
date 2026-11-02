(() => {
    const api = window.SparkEdAPI;
    const examId = new URLSearchParams(location.search).get("examId");
    const examQuery = examId ? `?examId=${encodeURIComponent(examId)}` : "";
    const reference = document.getElementById("submissionReference");
    const email = document.getElementById("resultEmail");
    const reviewButton = document.getElementById("reviewButton");
    const copyButton = document.getElementById("copyReference");

    copyButton.addEventListener("click", async () => {
        const value = reference.textContent.trim();
        if (!value || value === "Loading reference...") return;
        try {
            await navigator.clipboard.writeText(value);
            copyButton.textContent = "Copied";
            window.setTimeout(() => { copyButton.textContent = "Copy"; }, 1600);
        } catch {
            copyButton.textContent = "Copy unavailable";
        }
    });

    (async () => {
        const sessionReference = sessionStorage.getItem("sparked:submission-reference");
        if (sessionReference) reference.textContent = sessionReference;
        try {
            const response = await api.get(`/exam/submission${examQuery}`);
            reference.textContent = response.submissionReference || sessionReference || "Submission received";
            email.textContent = response.email || "Your registered email address";
            if (response.resultAvailableAt) {
                const availableDate = new Date(response.resultAvailableAt);
                if (!Number.isNaN(availableDate.getTime())) {
                    document.querySelector(".processing-card p").textContent = `Your result is being reviewed and is expected to be available after ${availableDate.toLocaleDateString()}.`;
                }
            }
            if (response.reviewAvailable) {
                if (examId) reviewButton.href = `review.html?examId=${encodeURIComponent(examId)}`;
                reviewButton.textContent = "Review published answers →";
                reviewButton.removeAttribute("aria-disabled");
                reviewButton.removeAttribute("data-review-locked");
                reviewButton.classList.remove("button-outline");
                reviewButton.classList.add("button-primary");
            }
        } catch (error) {
            if (error.status === 401) {
                location.replace("login.html");
                return;
            }
            if (error.status !== 404) email.textContent = "Result details will appear after the service reconnects.";
        }
    })();
})();
