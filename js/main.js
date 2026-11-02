(() => {
    const intro = document.getElementById("introScreen");
    if (!intro) return;

    const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 2400;
    window.setTimeout(() => {
        intro.hidden = true;
    }, delay);
})();
