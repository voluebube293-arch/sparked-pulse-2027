(() => {
    const API_ROOT = "/api";
    let csrfReady = null;

    class ApiError extends Error {
        constructor(message, status, details = null) {
            super(message);
            this.name = "ApiError";
            this.status = status;
            this.details = details;
        }
    }

    function csrfToken() {
        const cookie = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("sp_csrf="));
        return cookie ? decodeURIComponent(cookie.slice("sp_csrf=".length)) : "";
    }

    async function request(path, options = {}) {
        const headers = new Headers(options.headers || {});
        const hasBody = options.body !== undefined && options.body !== null;
        const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;

        if (options.method && !["GET", "HEAD", "OPTIONS"].includes(options.method.toUpperCase())) {
            if (!csrfToken()) {
                csrfReady ||= fetch(`${API_ROOT}/auth/csrf`, { credentials: "same-origin", cache: "no-store" }).then((response) => {
                    if (!response.ok) throw new Error("CSRF bootstrap failed");
                }).catch((error) => {
                    csrfReady = null;
                    throw error;
                });
                await csrfReady;
            }
            if (!csrfToken()) throw new ApiError("Unable to establish a secure request token. Refresh the page and retry.", 0);
        }
        if (hasBody && !isFormData && !headers.has("Content-Type")) {
            headers.set("Content-Type", "application/json");
        }
        if (options.method && !["GET", "HEAD", "OPTIONS"].includes(options.method.toUpperCase())) {
            headers.set("X-CSRF-Token", csrfToken());
        }
        headers.set("Accept", "application/json");

        let response;
        try {
            response = await fetch(`${API_ROOT}${path}`, {
                ...options,
                headers,
                credentials: "same-origin",
                cache: "no-store"
            });
        } catch {
            throw new ApiError("Unable to reach the examination service. Check your connection and try again.", 0);
        }

        const contentType = response.headers.get("content-type") || "";
        const payload = contentType.includes("application/json") ? await response.json().catch(() => null) : null;
        if (!response.ok) {
            const message = payload?.error?.message || payload?.message || "The request could not be completed.";
            throw new ApiError(message, response.status, payload?.error?.details || null);
        }
        return payload;
    }

    const api = {
        ApiError,
        get(path, query = {}) {
            const params = new URLSearchParams();
            for (const [key, value] of Object.entries(query)) {
                if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
            }
            const suffix = params.size ? `?${params}` : "";
            return request(`${path}${suffix}`, { method: "GET" });
        },
        post(path, body = {}) {
            return request(path, { method: "POST", body: JSON.stringify(body) });
        },
        put(path, body = {}) {
            return request(path, { method: "PUT", body: JSON.stringify(body) });
        },
        patch(path, body = {}) {
            return request(path, { method: "PATCH", body: JSON.stringify(body) });
        },
        delete(path) {
            return request(path, { method: "DELETE" });
        },
        upload(path, formData) {
            return request(path, { method: "POST", body: formData });
        },
        renderMath(container, value) {
            container.replaceChildren();
            const source = String(value ?? "");
            const expressions = /(\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]|__[^_\n]+__)/g;
            let cursor = 0;
            for (const match of source.matchAll(expressions)) {
                const index = match.index;
                if (index > cursor) container.append(document.createTextNode(source.slice(cursor, index)));
                const token = match[0];
                if (token.startsWith("__") && token.endsWith("__")) {
                    const underlined = document.createElement("u");
                    underlined.className = "tested-expression";
                    underlined.textContent = token.slice(2, -2);
                    container.append(underlined);
                    cursor = index + token.length;
                    continue;
                }
                const display = token.startsWith("$$") || token.startsWith("\\[");
                const latex = token.startsWith("$$") ? token.slice(2, -2) : token.startsWith("\\[") ? token.slice(2, -2) : token.startsWith("\\(") ? token.slice(2, -2) : token.slice(1, -1);
                if (window.katex) {
                    const math = document.createElement(display ? "div" : "span");
                    window.katex.render(latex, math, { displayMode: display, throwOnError: false, trust: false });
                    container.append(math);
                } else {
                    container.append(document.createTextNode(token));
                }
                cursor = index + token.length;
            }
            if (cursor < source.length) container.append(document.createTextNode(source.slice(cursor)));
        }
    };

    window.SparkEdAPI = api;
})();
