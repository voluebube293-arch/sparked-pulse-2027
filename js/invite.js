(() => {
    const form = document.getElementById("inviteForm");
    const alertBox = document.getElementById("inviteAlert");
    const token = new URLSearchParams(location.hash.slice(1)).get("access_token");

    document.querySelectorAll("[data-password-toggle]").forEach((button) => {
        button.addEventListener("click", () => {
            const input = document.getElementById(button.dataset.passwordToggle);
            const visible = input.type === "password";
            input.type = visible ? "text" : "password";
            button.textContent = visible ? "Hide" : "Show";
            button.setAttribute("aria-label", `${visible ? "Hide" : "Show"} password`);
            button.setAttribute("aria-pressed", String(visible));
        });
    });

    function showError(message) {
        alertBox.textContent = message;
        alertBox.hidden = false;
    }

    if (!token) {
        showError("This invitation link is invalid or has expired. Ask your administrator to send a new invitation.");
        form.querySelector('button[type="submit"]').disabled = true;
        return;
    }

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        alertBox.hidden = true;
        if (!form.reportValidity()) return;
        const password = document.getElementById("password").value;
        const confirmPassword = document.getElementById("confirmPassword").value;
        if (password !== confirmPassword) {
            showError("The passwords do not match.");
            return;
        }

        const submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
            await window.SparkEdAPI.post("/auth/accept-invite", { accessToken: token, password, confirmPassword });
            location.replace("instructions.html");
        } catch (error) {
            showError(error.message || "Unable to set the password. Request a new invitation.");
            submit.disabled = false;
        }
    });
})();