import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { decryptExamCredential, encryptExamCredential, HttpError, enforceSameOrigin, htmlEscape, requireEmail, requireText } from "../netlify/functions/lib.js";
import { handleAdmin } from "../netlify/functions/admin-routes.js";
import apiHandler from "../netlify/functions/api.js";

test("email validation normalizes addresses", () => {
    assert.equal(requireEmail("  CANDIDATE@EXAMPLE.COM "), "candidate@example.com");
});

test("email validation rejects malformed addresses", () => {
    assert.throws(() => requireEmail("not-an-email"), (error) => error instanceof HttpError && error.status === 400);
});

test("text validation trims and enforces length", () => {
    assert.equal(requireText("  candidate  ", "Name", { min: 3, max: 20 }), "candidate");
    assert.throws(() => requireText("x", "Name", { min: 3, max: 20 }), HttpError);
});

test("HTML values are escaped before email rendering", () => {
    assert.equal(htmlEscape(`<script a='"'>&`), "&lt;script a=&#39;&quot;&#39;&gt;&amp;");
});

test("mutating requests must use the same origin", () => {
    const request = new Request("https://cbt.example/api/exam/submit", { headers: { origin: "https://evil.example" } });
    assert.throws(() => enforceSameOrigin(request), (error) => error instanceof HttpError && error.status === 403);
});

test("CSRF bootstrap issues its cookie without requiring Supabase credentials", async () => {
    const previous = {
        url: process.env.URL,
        nodeEnv: process.env.NODE_ENV,
        supabaseUrl: process.env.SUPABASE_URL,
        anonKey: process.env.SUPABASE_ANON_KEY,
        serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY
    };
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.URL = "https://cbt.example";
    process.env.NODE_ENV = "production";

    try {
        const response = await apiHandler(new Request("https://cbt.example/api/auth/csrf"));
        const payload = await response.json();
        const cookie = response.headers.get("set-cookie") || "";
        assert.equal(response.status, 200);
        assert.deepEqual(payload, { ready: true });
        assert.match(cookie, /sp_csrf=[^;]+/);
        assert.match(cookie, /Path=\//);
        assert.match(cookie, /SameSite=Lax/);
        assert.match(cookie, /Secure/);
    } finally {
        for (const [key, value] of [
            ["URL", previous.url],
            ["NODE_ENV", previous.nodeEnv],
            ["SUPABASE_URL", previous.supabaseUrl],
            ["SUPABASE_ANON_KEY", previous.anonKey],
            ["SUPABASE_SERVICE_ROLE_KEY", previous.serviceKey]
        ]) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
});

test("administrator can invite a candidate with candidate-only metadata", async () => {
    let invitation;
    const admin = {
        auth: {
            admin: {
                inviteUserByEmail: async (email, options) => {
                    invitation = { email, options };
                    return { data: { user: { id: "candidate-id" } }, error: null };
                }
            }
        },
        from: () => ({ insert: async () => ({ error: null }) })
    };
    const request = new Request("https://cbt.example/api/admin/candidates", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            origin: "https://cbt.example",
            cookie: "sp_csrf=test-token",
            "x-csrf-token": "test-token"
        },
        body: JSON.stringify({ fullName: "Candidate Person", email: "CANDIDATE@example.com" })
    });

    const response = await handleAdmin(request, ["admin", "candidates"], admin, { id: "admin-id", role: "admin" });
    const payload = await response.json();

    assert.equal(response.status, 201);
    assert.equal(payload.candidate.email, "candidate@example.com");
    assert.equal(invitation.email, "candidate@example.com");
    assert.deepEqual(invitation.options.data, { full_name: "Candidate Person", jamb_year: 2027 });
});

test("candidate invitation rejects requests without a CSRF token", async () => {
    let invited = false;
    const admin = {
        auth: { admin: { inviteUserByEmail: async () => { invited = true; } } },
        from: () => ({ insert: async () => ({ error: null }) })
    };
    const request = new Request("https://cbt.example/api/admin/candidates", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://cbt.example" },
        body: JSON.stringify({ fullName: "Candidate Person", email: "candidate@example.com" })
    });

    await assert.rejects(
        handleAdmin(request, ["admin", "candidates"], admin, { id: "admin-id", role: "admin" }),
        (error) => error instanceof HttpError && error.status === 403
    );
    assert.equal(invited, false);
});

test("administrator can upload an allowed question image", async () => {
    let uploadPath;
    const admin = {
        storage: {
            from: () => ({
                upload: async (path) => {
                    uploadPath = path;
                    return { error: null };
                }
            })
        }
    };
    const form = new FormData();
    form.append("image", new Blob(["image data"], { type: "image/png" }), "diagram.png");
    const request = new Request("https://cbt.example/api/admin/questions/assets", {
        method: "POST",
        headers: {
            origin: "https://cbt.example",
            cookie: "sp_csrf=test-token",
            "x-csrf-token": "test-token"
        },
        body: form
    });

    const response = await handleAdmin(request, ["admin", "questions", "assets"], admin, { id: "admin-id", role: "admin" });
    const payload = await response.json();

    assert.equal(response.status, 201);
    assert.match(uploadPath, /^questions\/[0-9a-f-]+\.png$/i);
    assert.equal(payload.path, uploadPath);
});

test("administrator can schedule an examination through the protected RPC", async () => {
    let saved;
    const admin = {
        rpc: async (name, args) => {
            saved = { name, args };
            return { data: "exam-id", error: null };
        }
    };
    const request = new Request("https://cbt.example/api/admin/exams", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            origin: "https://cbt.example",
            cookie: "sp_csrf=test-token",
            "x-csrf-token": "test-token"
        },
        body: JSON.stringify({
            name: "Biology Practice",
            startsAt: "2030-04-10T09:00:00.000Z",
            closesAt: "2030-04-10T12:00:00.000Z",
            durationMinutes: 90,
            questionCount: 1,
            subjectQuestionCounts: { biology: 1 },
            subjects: ["biology"],
            questionIds: [],
            candidateIds: [],
            cohortIds: [],
            status: "scheduled"
        })
    });

    const response = await handleAdmin(request, ["admin", "exams"], admin, { id: "admin-id", role: "admin" });
    const payload = await response.json();
    assert.equal(response.status, 201);
    assert.equal(payload.id, "exam-id");
    assert.equal(saved.name, "save_scheduled_exam");
    assert.equal(saved.args.p_status, "scheduled");
    assert.deepEqual(saved.args.p_subjects, ["biology"]);
});

test("examination schedules reject invalid windows before reaching the database", async () => {
    let called = false;
    const admin = { rpc: async () => { called = true; return { data: null, error: null }; } };
    const request = new Request("https://cbt.example/api/admin/exams", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            origin: "https://cbt.example",
            cookie: "sp_csrf=test-token",
            "x-csrf-token": "test-token"
        },
        body: JSON.stringify({
            name: "Invalid schedule",
            startsAt: "2030-04-10T12:00:00.000Z",
            closesAt: "2030-04-10T09:00:00.000Z",
            durationMinutes: 90,
            questionCount: 1,
            subjects: ["biology"]
        })
    });

    await assert.rejects(
        handleAdmin(request, ["admin", "exams"], admin, { id: "admin-id", role: "admin" }),
        (error) => error instanceof HttpError && error.status === 400
    );
    assert.equal(called, false);
});

test("examination schedule writes require CSRF validation", async () => {
    let called = false;
    const admin = { rpc: async () => { called = true; return { data: "exam-id", error: null }; } };
    const request = new Request("https://cbt.example/api/admin/exams", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://cbt.example" },
        body: JSON.stringify({})
    });

    await assert.rejects(
        handleAdmin(request, ["admin", "exams"], admin, { id: "admin-id", role: "admin" }),
        (error) => error instanceof HttpError && error.status === 403
    );
    assert.equal(called, false);
});

test("exam PIN ciphertext can be retried without storing plaintext", () => {
    const previous = process.env.EXAM_CREDENTIAL_ENCRYPTION_KEY;
    process.env.EXAM_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("hex");
    try {
        const pin = "9F1A2B3C4D5E6F70";
        const encrypted = encryptExamCredential(pin);
        const record = {
            pin_ciphertext: encrypted.ciphertext,
            pin_iv: encrypted.iv,
            pin_tag: encrypted.tag
        };
        assert.equal(decryptExamCredential(record), pin);
        assert.equal(JSON.stringify(record).includes(pin), false);
        assert.throws(() => decryptExamCredential({ ...record, pin_tag: Buffer.alloc(16).toString("base64") }));
    } finally {
        if (previous === undefined) delete process.env.EXAM_CREDENTIAL_ENCRYPTION_KEY;
        else process.env.EXAM_CREDENTIAL_ENCRYPTION_KEY = previous;
    }
});

test("question import preview accepts CSV and reports invalid rows without writing", async () => {
    let writes = 0;
    const admin = {
        from: () => ({
            select() { return this; },
            in() { return this; },
            limit: async () => ({ data: [], error: null }),
            insert: async () => { writes += 1; return { error: null }; }
        })
    };
    const request = new Request("https://cbt.example/api/admin/questions/import/preview", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            origin: "https://cbt.example",
            cookie: "sp_csrf=test-token",
            "x-csrf-token": "test-token"
        },
        body: JSON.stringify({
            format: "csv",
            content: "subject,topic,question,optionA,optionB,optionC,optionD,correctAnswer,marks,difficulty,type\nbiology,cells,Which is a cell?,Cell,Atom,Tissue,Organ,A,1,easy,multiple_choice\n"
        })
    });
    const response = await handleAdmin(request, ["admin", "questions", "import", "preview"], admin, { id: "admin-id", role: "admin" });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.validCount, 1);
    assert.equal(payload.rows[0].question.correctAnswer, "A");
    assert.equal(payload.rows[0].question.difficulty, "easy");
    assert.equal(writes, 0);
});

test("question import preview parses XLSX and rejects missing options", async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Questions");
    worksheet.addRow(["Subject", "Question", "Option A", "Option B", "Option C", "Option D", "Correct Answer"]);
    worksheet.addRow(["Physics", "Select a unit", "Metre", "Second", "Mass", "Energy", "A"]);
    worksheet.addRow(["Physics", "Incomplete", "One", "", "Three", "Four", "A"]);
    const bytes = await workbook.xlsx.writeBuffer();
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "questions.xlsx");
    const admin = {
        from: () => ({
            select() { return this; },
            in() { return this; },
            limit: async () => ({ data: [], error: null })
        })
    };
    const request = new Request("https://cbt.example/api/admin/questions/import/preview", {
        method: "POST",
        headers: {
            origin: "https://cbt.example",
            cookie: "sp_csrf=test-token",
            "x-csrf-token": "test-token"
        },
        body: form
    });
    const response = await handleAdmin(request, ["admin", "questions", "import", "preview"], admin, { id: "admin-id", role: "admin" });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.validCount, 1);
    assert.equal(payload.failedCount, 1);
    assert.ok(payload.rows[1].errors.some((message) => message.includes("Option B")));
});

test("SQL RPCs validate pending option mappings and restrict execution to service_role", () => {
    const schema = readFileSync(new URL("../database/schema.sql", import.meta.url), "utf8");
    const adminRoutines = readFileSync(new URL("../database/admin-routines.sql", import.meta.url), "utf8");
    const examMigration = readFileSync(new URL("../database/exam-scheduling-migration.sql", import.meta.url), "utf8");
    const backend = readFileSync(new URL("../netlify/functions/api.js", import.meta.url), "utf8");

    assert.match(schema, /aq\.option_source_map\s*\?\s*\(item->>'answer'\)/);
    assert.match(schema, /primary key \(result_id, question_id\)/);
    assert.match(schema, /on conflict \(result_id, question_id\) do update/);
    assert.match(schema, /revoke all on function public\.start_exam_attempt\(uuid, text\) from public, anon, authenticated/i);
    assert.match(schema, /grant execute on function public\.start_exam_attempt\(uuid, text\) to service_role/i);
    assert.match(adminRoutines, /extensions\.crypt\(p_pin, extensions\.gen_salt\('bf', 10\)\)/);
    assert.match(schema, /extensions\.crypt\(p_pin, settings\.pin_hash\)/);
    assert.match(backend, /p_candidate_id:\s*user\.id/);
    assert.doesNotMatch(backend, /p_candidate_id:\s*body\./);
    assert.match(examMigration, /starts_at\s*<=\s*now\(\)\s+and\s+closes_at\s*>\s*now\(\)/i);
    assert.match(examMigration, /examination_candidate_access/);
    assert.match(examMigration, /examination_cohorts/);
    assert.match(examMigration, /access\.status = 'issued'/);
    assert.match(examMigration, /attempts_one_active_per_candidate_idx/);
    assert.match(examMigration, /grant execute on function public\.start_scheduled_exam_attempt\(uuid, uuid, text, text\) to service_role/i);
});
