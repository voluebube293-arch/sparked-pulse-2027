(() => {
    function render(container, questions, state, onSelect) {
        const fragment = document.createDocumentFragment();
        questions.forEach((question, index) => {
            const button = document.createElement("button");
            const answer = state.answers.get(question.id);
            const marked = state.review.has(question.id);
            button.type = "button";
            button.textContent = String(index + 1);
            button.dataset.questionId = question.id;
            button.setAttribute("aria-label", `Question ${index + 1}${answer ? ", answered" : ", unanswered"}${marked ? ", marked for review" : ""}`);
            if (answer) button.classList.add("answered");
            if (marked) button.classList.add("review");
            if (question.id === state.currentId) {
                button.classList.add("current");
                button.setAttribute("aria-current", "step");
            }
            button.addEventListener("click", () => onSelect(question.id));
            fragment.append(button);
        });
        container.replaceChildren(fragment);
    }

    window.SparkEdPalette = { render };
})();
