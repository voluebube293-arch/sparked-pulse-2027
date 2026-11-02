import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";

execFileSync(process.execPath, ["scripts/check.mjs"], { stdio: "inherit" });
await mkdir("dist", { recursive: true });
for (const page of (await readdir(".")).filter((file) => file.endsWith(".html"))) {
	await cp(page, join("dist", page));
}
await cp("css", "dist/css", { recursive: true, force: true });
await cp("js", "dist/js", { recursive: true, force: true });
console.log("Static CBT application is ready for Netlify deployment.");
