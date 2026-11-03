(() => {
    "use strict";

    const allowedFunctions = new Set([
        "percent",
        "square_root",
        "powers",
        "trigonometry",
        "inverse_trigonometry",
        "logarithms",
        "constants",
        "memory"
    ]);

    function evaluate(source, functions, degrees) {
        if (source.length > 256) throw new Error("Keep expressions under 256 characters.");
        const tokens = [];
        const pattern = /\s*(?:(\d*\.?\d+(?:e[+-]?\d+)?)|([a-z]+)|([()+\-*/^%]))/iy;
        let cursor = 0;
        while (cursor < source.length) {
            pattern.lastIndex = cursor;
            const match = pattern.exec(source);
            if (!match) throw new Error("Check the expression.");
            tokens.push(match[1] ? Number(match[1]) : match[2] || match[3]);
            if (tokens.length > 128) throw new Error("Use fewer calculator operations.");
            cursor = pattern.lastIndex;
        }
        let index = 0;
        const peek = () => tokens[index];
        const take = () => tokens[index++];
        const number = () => {
            const value = addSubtract();
            if (index !== tokens.length) throw new Error("Check the expression.");
            if (!Number.isFinite(value)) throw new Error("The result is outside the calculator range.");
            return value;
        };
        const addSubtract = () => {
            let value = multiplyDivide();
            while (peek() === "+" || peek() === "-") {
                const operator = take();
                const right = multiplyDivide();
                value = operator === "+" ? value + right : value - right;
            }
            return value;
        };
        const multiplyDivide = () => {
            let value = power();
            while (peek() === "*" || peek() === "/") {
                const operator = take();
                const right = power();
                if (operator === "/" && right === 0) throw new Error("Cannot divide by zero.");
                value = operator === "*" ? value * right : value / right;
            }
            return value;
        };
        const power = () => {
            let value = unary();
            if (peek() === "^") {
                take();
                value **= power();
            }
            return value;
        };
        const unary = () => {
            if (peek() === "+") {
                take();
                return unary();
            }
            if (peek() === "-") {
                take();
                return -unary();
            }
            let value = primary();
            while (peek() === "%") {
                if (!functions.has("percent")) throw new Error("Percentage is not permitted in this examination.");
                take();
                value /= 100;
            }
            return value;
        };
        const primary = () => {
            const token = take();
            if (typeof token === "number") return token;
            if (token === "(") {
                const value = addSubtract();
                if (take() !== ")") throw new Error("Close the bracket.");
                return value;
            }
            if (typeof token !== "string") throw new Error("Enter a number or function.");
            if (token === "pi" && functions.has("constants")) return Math.PI;
            if (token === "e" && functions.has("constants")) return Math.E;
            if (typeof peek() !== "string" || peek() !== "(") throw new Error("Check the expression.");
            take();
            const argument = addSubtract();
            if (take() !== ")") throw new Error("Close the function bracket.");
            const trigonometry = ["sin", "cos", "tan"];
            const inverse = ["asin", "acos", "atan"];
            if (trigonometry.includes(token) && functions.has("trigonometry")) {
                const angle = degrees ? argument * Math.PI / 180 : argument;
                return Math[token](angle);
            }
            if (inverse.includes(token) && functions.has("inverse_trigonometry")) {
                const result = Math[token](argument);
                return degrees ? result * 180 / Math.PI : result;
            }
            if (token === "sqrt" && functions.has("square_root")) return Math.sqrt(argument);
            if (token === "log" && functions.has("logarithms")) return Math.log10(argument);
            if (token === "ln" && functions.has("logarithms")) return Math.log(argument);
            throw new Error("That function is not permitted in this examination.");
        };
        return number();
    }

    function initialize(configuration = {}) {
        const launcher = document.getElementById("calculatorLauncher");
        const panel = document.getElementById("scientificCalculator");
        if (!launcher || !panel || !configuration.allowed) return;

        const functions = new Set((configuration.functions || []).filter((item) => allowedFunctions.has(item)));
        const display = document.getElementById("calculatorDisplay");
        display.maxLength = 256;
        const titlebar = document.getElementById("calculatorTitlebar");
        const error = document.getElementById("calculatorError");
        const content = document.getElementById("calculatorContent");
        let memory = 0;
        let angleDegrees = true;
        let expanded = false;
        let dragging = false;
        let offsetX = 0;
        let offsetY = 0;

        document.querySelectorAll("[data-calculator-function]").forEach((button) => {
            button.hidden = configuration.type !== "scientific" || !functions.has(button.dataset.calculatorFunction);
        });
        const angleButton = document.getElementById("calculatorAngleMode");
        angleButton.hidden = !functions.has("trigonometry") && !functions.has("inverse_trigonometry");
        launcher.hidden = false;

        const showError = (message = "") => { error.textContent = message; };
        const append = (value) => {
            display.value = display.value === "0" || display.value === "Error" ? value : display.value + value;
            showError();
        };
        const currentValue = () => evaluate(display.value || "0", functions, angleDegrees);

        function act(action, value) {
            showError();
            if (action === "clear") display.value = "0";
            else if (action === "delete") display.value = display.value.length > 1 ? display.value.slice(0, -1) : "0";
            else if (action === "insert") append(value);
            else if (action === "sign") display.value = display.value.startsWith("-") ? display.value.slice(1) : `-${display.value}`;
            else if (action === "evaluate") {
                try { display.value = String(Number(currentValue().toPrecision(12))); }
                catch (exception) { display.value = "Error"; showError(exception.message); }
            } else if (action === "angle") {
                angleDegrees = !angleDegrees;
                angleButton.textContent = angleDegrees ? "DEG" : "RAD";
            } else if (action.startsWith("memory-")) {
                try {
                    if (action === "memory-clear") memory = 0;
                    else if (action === "memory-recall") display.value = String(memory);
                    else if (action === "memory-store") memory = currentValue();
                    else if (action === "memory-add") memory += currentValue();
                    else if (action === "memory-subtract") memory -= currentValue();
                } catch (exception) { showError(exception.message); }
            }
        }

        launcher.addEventListener("click", () => {
            panel.hidden = !panel.hidden;
            launcher.setAttribute("aria-expanded", String(!panel.hidden));
            if (!panel.hidden) display.focus();
        });
        document.getElementById("calculatorKeypad").addEventListener("click", (event) => {
            const button = event.target.closest("button");
            if (button) act(button.dataset.calcAction || "insert", button.dataset.calcValue || "");
        });
        display.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === "=") {
                event.preventDefault();
                act("evaluate");
            } else if (event.key === "Escape") act("clear");
            else if (!/^[0-9a-zA-Z()+\-*/^%.]$/.test(event.key) && event.key !== "Backspace" && event.key !== "Delete" && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault();
            }
        });
        display.addEventListener("input", () => showError());
        document.getElementById("calculatorClose").addEventListener("click", () => {
            panel.hidden = true;
            launcher.setAttribute("aria-expanded", "false");
        });
        document.getElementById("calculatorMinimize").addEventListener("click", () => {
            content.hidden = !content.hidden;
            panel.classList.toggle("minimized", content.hidden);
        });
        document.getElementById("calculatorExpand").addEventListener("click", (event) => {
            expanded = !expanded;
            panel.classList.toggle("expanded", expanded);
            event.currentTarget.setAttribute("aria-pressed", String(expanded));
        });
        titlebar.addEventListener("pointerdown", (event) => {
            if (event.target.closest("button")) return;
            const rect = panel.getBoundingClientRect();
            dragging = true;
            offsetX = event.clientX - rect.left;
            offsetY = event.clientY - rect.top;
            panel.style.left = `${rect.left}px`;
            panel.style.top = `${rect.top}px`;
            panel.style.right = "auto";
            panel.style.bottom = "auto";
            titlebar.setPointerCapture(event.pointerId);
        });
        titlebar.addEventListener("pointermove", (event) => {
            if (!dragging) return;
            const margin = 8;
            const x = Math.max(margin, Math.min(window.innerWidth - panel.offsetWidth - margin, event.clientX - offsetX));
            const y = Math.max(margin, Math.min(window.innerHeight - 48, event.clientY - offsetY));
            panel.style.left = `${x}px`;
            panel.style.top = `${y}px`;
        });
        titlebar.addEventListener("pointerup", () => { dragging = false; });
        titlebar.addEventListener("pointercancel", () => { dragging = false; });
        window.addEventListener("resize", () => {
            const rect = panel.getBoundingClientRect();
            if (rect.left > window.innerWidth - 40 || rect.top > window.innerHeight - 40) {
                panel.style.left = "auto";
                panel.style.top = "90px";
                panel.style.right = "12px";
                panel.style.bottom = "auto";
            }
        });
    }

    window.SparkEdCalculator = { initialize };
})();
