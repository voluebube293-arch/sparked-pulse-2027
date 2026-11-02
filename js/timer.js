(() => {
    function formatRemaining(milliseconds) {
        const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
    }

    function start(expiresAt, onExpire, serverNow = new Date().toISOString()) {
        const deadline = new Date(expiresAt).getTime();
        const serverTimestamp = new Date(serverNow).getTime();
        const timer = document.getElementById("examTimer");
        const container = document.getElementById("timerContainer");
        if (!Number.isFinite(deadline) || !Number.isFinite(serverTimestamp) || !timer || !container) throw new Error("The server did not provide a valid examination expiry time.");
        const clockOffset = serverTimestamp - Date.now();
        let expired = false;
        let interval;

        const tick = () => {
            const remaining = Math.max(0, deadline - (Date.now() + clockOffset));
            timer.textContent = formatRemaining(remaining);
            container.classList.toggle("warning", remaining > 0 && remaining <= 10 * 60 * 1000);
            container.classList.toggle("danger", remaining > 0 && remaining <= 2 * 60 * 1000);
            if (remaining === 0 && !expired) {
                expired = true;
                window.clearInterval(interval);
                onExpire();
            }
        };

        interval = window.setInterval(tick, 250);
        tick();
        return () => window.clearInterval(interval);
    }

    window.SparkEdTimer = { start };
})();
