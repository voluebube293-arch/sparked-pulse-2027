import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const htmlFiles = readdirSync(root).filter((name) => name.endsWith(".html"));
const missing = [];

for (const file of htmlFiles) {
    const html = readFileSync(join(root, file), "utf8");
    for (const match of html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+)["']/gi)) {
        const resource = match[1];
        if (/^(?:https?:|data:|#)/i.test(resource)) continue;
        if (!existsSync(join(root, resource))) missing.push(`${file} -> ${resource}`);
    }
}

if (missing.length) {
    console.error("Missing local HTML resources:\n" + missing.join("\n"));
    process.exitCode = 1;
}

for (const directory of ["js", "netlify/functions"]) {
    for (const file of readdirSync(join(root, directory)).filter((name) => name.endsWith(".js"))) {
        execFileSync(process.execPath, ["--check", join(directory, file)], { stdio: "inherit" });
    }
}

const schema = readFileSync(join(root, "database/schema.sql"), "utf8");
const routines = readFileSync(join(root, "database/admin-routines.sql"), "utf8");
const examMigration = readFileSync(join(root, "database/exam-scheduling-migration.sql"), "utf8");
for (const expected of ["public.profiles", "public.attempts", "public.saved_answers", "public.question_keys", "public.results", "public.result_answers", "public.email_logs", "public.attempt_questions"]) {
    if (!schema.includes(expected)) {
        console.error(`Database schema is missing ${expected}.`);
        process.exitCode = 1;
    }
}
for (const expected of ["public.set_exam_pin", "public.save_admin_question"]) {
    if (!routines.includes(expected)) {
        console.error(`Admin SQL routines are missing ${expected}.`);
        process.exitCode = 1;
    }
}
for (const expected of [
    "public.examinations",
    "public.examination_subjects",
    "public.examination_cohorts",
    "public.examination_candidate_access",
    "public.cohorts",
    "public.cohort_members",
    "add column if not exists exam_id",
    "attempts_one_active_per_candidate_idx",
    "public.start_scheduled_exam_attempt",
    "public.save_scheduled_exam",
    "public.transition_scheduled_exam",
    "public.save_admin_cohort"
]) {
    if (!examMigration.toLowerCase().includes(expected.toLowerCase())) {
        console.error(`Exam scheduling migration is missing ${expected}.`);
        process.exitCode = 1;
    }
}

const profileTrigger = schema.indexOf("create or replace function public.handle_new_candidate");
const subjectsTable = schema.indexOf("create table if not exists public.subjects");
const resultsStart = schema.indexOf("create table if not exists public.results (");
const resultsEnd = schema.indexOf("\n);", resultsStart);
const resultAnswersStart = schema.indexOf("create table if not exists public.result_answers (");
const dollarQuoteCount = (schema.match(/\$\$/g) || []).length;
if (profileTrigger < 0 || subjectsTable < 0 || profileTrigger > subjectsTable) {
    console.error("The Auth profile trigger must be defined before dependent user flows.");
    process.exitCode = 1;
}
if (resultsStart < 0 || resultsEnd < 0 || resultAnswersStart < resultsEnd || schema.slice(resultsStart, resultsEnd).includes("create or replace function")) {
    console.error("The results table definition is not structurally closed before result_answers.");
    process.exitCode = 1;
}
if (dollarQuoteCount % 2 !== 0) {
    console.error("SQL dollar-quoted function bodies are not balanced.");
    process.exitCode = 1;
}

if (process.exitCode) process.exit(process.exitCode);
console.log(`Checked ${htmlFiles.length} HTML pages, local resources, browser/server JavaScript syntax, and required database contracts.`);
