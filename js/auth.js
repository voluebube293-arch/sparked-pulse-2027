(() => {
    const api = window.SparkEdAPI;
    const alertBox = document.querySelector("#registerAlert, #loginAlert");
    const registrationForm = document.getElementById("registrationForm");
    const loginForm = document.getElementById("loginForm");

    function showAlert(message, type = "error") {
        if (!alertBox) return;
        alertBox.textContent = message;
        alertBox.dataset.state = type;
        alertBox.hidden = false;
    }

    function setBusy(form, busy) {
        const button = form.querySelector('button[type="submit"]');
        if (!button) return;
        button.disabled = busy;
        button.setAttribute("aria-busy", String(busy));
    }

    document.querySelectorAll("[data-password-toggle]").forEach((button) => {
        button.addEventListener("click", () => {
            const input = document.getElementById(button.dataset.passwordToggle);
            if (!input) return;
            const visible = input.type === "password";
            input.type = visible ? "text" : "password";
            button.textContent = visible ? "Hide" : "Show";
            button.setAttribute("aria-label", `${visible ? "Hide" : "Show"} password`);
            button.setAttribute("aria-pressed", String(visible));
        });
    });

    if (registrationForm) {
        registrationForm.addEventListener("submit", async (event) => {
            event.preventDefault();
            alertBox.hidden = true;

            const form = new FormData(registrationForm);
            const fullName = String(form.get("fullName") || "").trim();
            const email = String(form.get("email") || "").trim().toLowerCase();
            const password = String(form.get("password") || "");
            const confirmation = String(form.get("confirmPassword") || "");
            const terms = document.getElementById("terms");

            if (!registrationForm.reportValidity()) return;
            if (fullName.length < 3) return showAlert("Enter your full name (at least 3 characters).");
            if (password.length < 10) return showAlert("Use a password with at least 10 characters.");
            if (password !== confirmation) return showAlert("The passwords do not match.");
            if (!terms?.checked) return showAlert("Please confirm the examination rules and privacy terms.");

            setBusy(registrationForm, true);
            try {
                const result = await api.post("/auth/register", {
                    fullName,
                    email,
                    password,
                    jambYear: 2027
                });
                registrationForm.reset();
                document.getElementById("jambYear").value = "2027";
                if (result.requiresEmailConfirmation) {
                    showAlert("Registration complete. Check your email to confirm your account, then sign in to open your student dashboard.", "success");
                    return;
                }
                showAlert("Registration complete. Opening your student dashboard...", "success");
                try {
                    const session = await api.post("/auth/login", { email, password });
                    const user = session?.user || session;
                    location.assign(user?.role === "admin" ? "admin.html" : "instructions.html");
                    return;
                } catch {
                    showAlert("Registration complete. Sign in with your email and password to open your student dashboard.", "success");
                }
            } catch (error) {
                showAlert(error.message);
            } finally {
                setBusy(registrationForm, false);
            }
        });
    }

    if (loginForm) {
        if (new URLSearchParams(location.search).has("registered")) {
            showAlert("Your account is ready. Sign in to continue.", "success");
        }

        loginForm.addEventListener("submit", async (event) => {
            event.preventDefault();
            alertBox.hidden = true;
            if (!loginForm.reportValidity()) return;

            const form = new FormData(loginForm);
            const email = String(form.get("email") || "").trim().toLowerCase();
            const password = String(form.get("password") || "");
            if (!email || !password) return showAlert("Enter your registered email and password.");

            setBusy(loginForm, true);
            try {
                const response = await api.post("/auth/login", { email, password });
                const user = response?.user || response;
                location.assign(user?.role === "admin" ? "admin.html" : "instructions.html");
            } catch (error) {
                showAlert(error.message);
                setBusy(loginForm, false);
            }
        });
    }
})();
