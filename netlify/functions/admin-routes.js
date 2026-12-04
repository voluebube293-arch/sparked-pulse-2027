import { randomBytes, randomInt, randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import {
    HttpError,
    audit,
    decryptExamCredential,
    enforceSameOrigin,
    encryptExamCredential,
    htmlEscape,
    json,
    requireCsrf,
    requireEmail,
    requireOneOf,
    requireRole,
    requireText,
    sendEmail,
    readJson
} from "./lib.js";

const SUBJECTS = ["english", "biology", "chemistry", "physics"];
const TYPES = ["multiple_choice", "passage", "image", "diagram", "table", "calculation"];
const QUESTION_COLUMNS = "id,jamb_year,subject,question_number,topic,question_type,prompt,instruction,options,passage_id,image_path,image_caption,table_data,marks,difficulty,published,created_at,updated_at";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertMethod(request, expected) {
    if (request.method.toUpperCase() !== expected) throw new HttpError(405, "Method not allowed.");
}

function errorFromDb(error, fallback = "The requested operation could not be completed.") {
    if (!error) return;
    if (error.code === "P0001") throw new HttpError(409, error.message);
    if (error.code === "P0002") throw new HttpError(404, error.message);
    if (error.code === "22023" || error.code === "22P02") throw new HttpError(400, error.message);
    if (error.code === "28000") throw new HttpError(403, error.message);
    if (error.code === "23505") throw new HttpError(409, "A record with that name already exists.");
    if (error.code === "23503") throw new HttpError(409, "This record is still referenced by another record and cannot be removed.");
    console.error("Admin database operation failed", error);
    throw new HttpError(500, fallback);
}

function queryParam(request, name) {
    return new URL(request.url).searchParams.get(name)?.trim() || "";
}

function optionalText(value, field, max) {
    if (value == null || value === "") return "";
    if (typeof value !== "string" || value.length > max) throw new HttpError(400, `${field} is too long.`);
    return value.trim();
}

function sanitizeAdminEmailHtml(value) {
    const allowedTags = new Set(["p", "br", "strong", "b", "em", "i", "u", "ul", "ol", "li", "blockquote", "h2", "h3"]);
    return value
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<\s*(\/?)\s*([a-z0-9]+)\b[^>]*>/gi, (tag, closing, name) => {
            const normalized = name.toLowerCase();
            if (!allowedTags.has(normalized)) return "";
            return `<${closing ? "/" : ""}${normalized}>`;
        });
}

function idList(value, field, max = 500) {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > max || value.some((id) => typeof id !== "string" || !UUID_PATTERN.test(id))) {
        throw new HttpError(400, `${field} contains invalid selections.`);
    }
    return [...new Set(value)];
}

function scheduledStatus(exam, now = Date.now()) {
    if (exam.status !== "published") return exam.status;
    if (new Date(exam.closes_at).getTime() <= now) return "completed";
    if (new Date(exam.starts_at).getTime() <= now) return "active";
    return "published";
}

function schedulePayload(body, user, examId = null) {
    const subjects = Array.isArray(body.subjects) ? [...new Set(body.subjects)] : [];
    if (!subjects.length || subjects.some((subject) => !SUBJECTS.includes(subject))) {
        throw new HttpError(400, "Choose one or more valid examination subjects.");
    }
    const startsAt = new Date(body.startsAt);
    const closesAt = new Date(body.closesAt);
    const duration = Number(body.durationMinutes);
    const questionCount = Number(body.questionCount);
    const subjectQuestionCounts = Object.fromEntries(subjects.map((subject) => [subject, Number(body.subjectQuestionCounts?.[subject]) || 0]));
    const questionIds = idList(body.questionIds, "Question selection", 1000);
    if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(closesAt.getTime()) || closesAt <= startsAt) {
        throw new HttpError(400, "The closing time must be after the start time.");
    }
    if (!Number.isInteger(duration) || duration < 1 || duration > 600) {
        throw new HttpError(400, "Duration must be between 1 and 600 minutes.");
    }
    if (!Number.isInteger(questionCount) || questionCount < subjects.length || questionCount > 1000) {
        throw new HttpError(400, "Question count must cover every selected subject and be no more than 1000.");
    }
    if (Object.values(subjectQuestionCounts).some((count) => !Number.isInteger(count) || count < 1)
        || Object.values(subjectQuestionCounts).reduce((sum, count) => sum + count, 0) !== questionCount) {
        throw new HttpError(400, "Per-subject question counts must add up to the examination total.");
    }
    const status = body.status === "scheduled" ? "scheduled" : "draft";
    return {
        p_exam_id: examId,
        p_admin_id: user.id,
        p_name: requireText(body.name, "Examination name", { max: 160 }),
        p_description: optionalText(body.description, "Description", 5000),
        p_instructions: optionalText(body.instructions, "Instructions", 12000),
        p_starts_at: startsAt.toISOString(),
        p_closes_at: closesAt.toISOString(),
        p_duration_minutes: duration,
        p_question_count: questionCount,
        p_calculator_allowed: Boolean(body.calculatorAllowed),
        p_randomize_questions: Boolean(body.randomizeQuestions),
        p_randomize_options: Boolean(body.randomizeOptions),
        p_subject_question_counts: subjectQuestionCounts,
        p_subjects: subjects,
        p_question_ids: questionIds,
        p_candidate_ids: idList(body.candidateIds, "Candidate list"),
        p_cohort_ids: idList(body.cohortIds, "Cohort list"),
        p_status: status
    };
}

function examinationFeaturePayload(body, subjects) {
    const calculatorType = requireOneOf(body.calculatorType || "scientific", ["basic", "scientific"], "calculator type");
    const allowedFunctions = ["percent", "square_root", "powers", "trigonometry", "inverse_trigonometry", "logarithms", "constants", "memory"];
    const calculatorFunctions = body.calculatorFunctions == null ? [] : body.calculatorFunctions;
    if (!Array.isArray(calculatorFunctions) || calculatorFunctions.some((item) => !allowedFunctions.includes(item))) {
        throw new HttpError(400, "Choose valid calculator functions.");
    }
    const subjectRules = subjects.map((subject) => {
        const rule = body.subjectRules?.[subject] || {};
        const instructions = optionalText(rule.instructions, `${subject} instructions`, 12000);
        const rawTime = rule.timeAllocationMinutes;
        const timeAllocationMinutes = rawTime == null || rawTime === "" ? null : Number(rawTime);
        const negativeMarking = Number(rule.negativeMarking ?? 0);
        if (timeAllocationMinutes !== null && (!Number.isInteger(timeAllocationMinutes) || timeAllocationMinutes < 1 || timeAllocationMinutes > 600)) {
            throw new HttpError(400, `${subject} time allocation must be between 1 and 600 minutes.`);
        }
        if (!Number.isFinite(negativeMarking) || negativeMarking < 0 || negativeMarking > 1000) {
            throw new HttpError(400, `${subject} negative marking must be zero or a positive number no greater than 1000.`);
        }
        return { subject, instructions, timeAllocationMinutes, negativeMarking };
    });
    return { calculatorType, calculatorFunctions: [...new Set(calculatorFunctions)], subjectRules };
}

async function listScheduledExams(admin) {
    const { data: exams, error } = await admin.from("examinations")
        .select("id,name,description,instructions,starts_at,closes_at,duration_minutes,question_count,subject_question_counts,calculator_allowed,calculator_type,calculator_functions,venue,checkin_required,fullscreen_required,tab_warning_enabled,randomize_questions,randomize_options,status,published_at,created_at,updated_at")
        .order("starts_at", { ascending: false })
        .limit(500);
    errorFromDb(error);
    const ids = (exams || []).map((exam) => exam.id);
    if (!ids.length) return [];
    const [subjects, access, cohortLinks, questionLinks] = await Promise.all([
        admin.from("examination_subjects").select("examination_id,subject_code,instructions,time_allocation_minutes,negative_marking").in("examination_id", ids),
        admin.from("examination_candidate_access").select("examination_id,candidate_id").in("examination_id", ids),
        admin.from("examination_cohorts").select("examination_id,cohort_id,cohorts(id,name)").in("examination_id", ids),
        admin.from("examination_questions").select("examination_id,question_id,position").in("examination_id", ids).order("position", { ascending: true })
    ]);
    [subjects.error, access.error, cohortLinks.error, questionLinks.error].forEach((error) => errorFromDb(error));
    const byExam = (rows) => rows.data || [];
    return exams.map((exam) => ({
        id: exam.id,
        name: exam.name,
        description: exam.description,
        instructions: exam.instructions,
        startsAt: exam.starts_at,
        closesAt: exam.closes_at,
        durationMinutes: exam.duration_minutes,
        questionCount: exam.question_count,
        subjectQuestionCounts: exam.subject_question_counts || {},
        calculatorAllowed: exam.calculator_allowed,
        calculatorType: exam.calculator_type,
        calculatorFunctions: exam.calculator_functions || [],
        venue: exam.venue || "Online examination",
        checkinRequired: exam.checkin_required !== false,
        fullscreenRequired: Boolean(exam.fullscreen_required),
        tabWarningEnabled: exam.tab_warning_enabled !== false,
        randomizeQuestions: exam.randomize_questions,
        randomizeOptions: exam.randomize_options,
        status: scheduledStatus(exam),
        publicationState: exam.status,
        publishedAt: exam.published_at,
        subjects: byExam(subjects).filter((item) => item.examination_id === exam.id).map((item) => item.subject_code),
        subjectRules: Object.fromEntries(byExam(subjects).filter((item) => item.examination_id === exam.id).map((item) => [item.subject_code, {
            instructions: item.instructions || "",
            timeAllocationMinutes: item.time_allocation_minutes,
            negativeMarking: Number(item.negative_marking || 0)
        }])),
        candidateIds: byExam(access).filter((item) => item.examination_id === exam.id).map((item) => item.candidate_id),
        cohorts: byExam(cohortLinks).filter((item) => item.examination_id === exam.id).map((item) => item.cohorts).filter(Boolean),
        questionIds: byExam(questionLinks).filter((item) => item.examination_id === exam.id).map((item) => item.question_id),
        createdAt: exam.created_at,
        updatedAt: exam.updated_at
    }));
}

async function saveScheduledExam(request, admin, user, examId = null) {
    const body = await readJson(request, 64 * 1024);
    const schedule = schedulePayload(body, user, examId);
    let partialQuestionOrder = null;
    if (!schedule.p_question_ids.length) {
        schedule.p_question_ids = null;
    } else if (schedule.p_question_ids.length !== schedule.p_question_count) {
        if (!examId) throw new HttpError(400, "Select the complete question set when creating an examination.");
        const { data: currentLinks, error: currentLinksError } = await admin.from("examination_questions")
            .select("question_id")
            .eq("examination_id", examId || "");
        errorFromDb(currentLinksError);
        const currentIds = new Set((currentLinks || []).map((item) => item.question_id));
        if (schedule.p_question_ids.length !== currentIds.size || schedule.p_question_ids.some((id) => !currentIds.has(id))) {
            throw new HttpError(400, "Select a complete examination question set, or manage partial assignments in the direct question-set editor.");
        }
        partialQuestionOrder = schedule.p_question_ids;
        schedule.p_question_ids = null;
    }
    const features = examinationFeaturePayload(body, schedule.p_subjects);
    const { data, error } = await admin.rpc("save_scheduled_exam", schedule);
    errorFromDb(error, "Unable to save the examination schedule.");
    const { error: featureError } = await admin.rpc("save_exam_feature_config", {
        p_exam_id: data,
        p_admin_id: user.id,
        p_calculator_type: features.calculatorType,
        p_calculator_functions: features.calculatorFunctions,
        p_subject_rules: features.subjectRules
    });
    errorFromDb(featureError, "Schedule saved, but calculator and subject rules could not be saved. Reopen the schedule and retry.");
    const { error: checkinConfigError } = await admin.rpc("save_exam_checkin_config", {
        p_exam_id: data,
        p_admin_id: user.id,
        p_venue: optionalText(body.venue || "Online examination", "Examination venue", 240),
        p_checkin_required: body.checkinRequired !== false,
        p_fullscreen_required: Boolean(body.fullscreenRequired),
        p_tab_warning_enabled: body.tabWarningEnabled !== false
    });
    errorFromDb(checkinConfigError, "Schedule saved, but check-in and examination security settings could not be saved. Reopen the schedule and retry.");
    if (partialQuestionOrder) {
        const { error: orderError } = await admin.rpc("reorder_exam_questions", {
            p_exam_id: data,
            p_admin_id: user.id,
            p_question_ids: partialQuestionOrder
        });
        errorFromDb(orderError, "Schedule saved, but the question order could not be updated.");
    }
    return json({ saved: true, id: data }, examId ? 200 : 201);
}

async function listExamCredentials(admin, examId) {
    const { data: credentials, error } = await admin.from("examination_access")
        .select("id,candidate_id,examination_number,status,valid_from,valid_until,used_at,created_at")
        .eq("examination_id", examId)
        .order("created_at", { ascending: false })
        .limit(1000);
    errorFromDb(error);
    const ids = [...new Set((credentials || []).map((item) => item.candidate_id))];
    const [profiles, emailLogs, checkins] = await Promise.all([
        getProfileMap(admin, ids),
        admin.from("email_logs").select("candidate_id,status,error,sent_at")
            .eq("exam_id", examId).eq("email_type", "exam_access"),
        admin.from("examination_checkins").select("candidate_id,acknowledged_instructions_at,confirmed_at")
            .eq("examination_id", examId)
    ]);
    errorFromDb(emailLogs.error);
    errorFromDb(checkins.error);
    const emailByCandidate = new Map((emailLogs.data || []).map((item) => [item.candidate_id, item]));
    const checkinByCandidate = new Map((checkins.data || []).map((item) => [item.candidate_id, item]));
    return (credentials || []).map((item) => {
        const profile = profiles.get(item.candidate_id);
        const email = emailByCandidate.get(item.candidate_id);
        return {
            id: item.id,
            candidateId: item.candidate_id,
            candidateName: profile?.full_name || "Candidate",
            email: profile?.email || "",
            phoneNumber: profile?.phone_number || "",
            whatsappNumber: profile?.whatsapp_number || "",
            whatsappUpdatesConsent: Boolean(profile?.whatsapp_updates_consent),
            candidateNumber: profile?.candidate_number || "",
            checkinAt: checkinByCandidate.get(item.candidate_id)?.confirmed_at || null,
            instructionsAcknowledgedAt: checkinByCandidate.get(item.candidate_id)?.acknowledged_instructions_at || null,
            examinationNumber: item.examination_number,
            status: item.status,
            validFrom: item.valid_from,
            validUntil: item.valid_until,
            usedAt: item.used_at,
            createdAt: item.created_at,
            emailStatus: email?.status || "not_sent",
            emailError: email?.status === "failed" ? email.error : null,
            emailSentAt: email?.sent_at || null
        };
    });
}

async function issueExamCredentials(request, admin, user, examId) {
    const body = await readJson(request, 96 * 1024);
    const candidateIds = idList(body.candidateIds, "Candidate list", 250);
    if (!candidateIds.length) throw new HttpError(400, "Select at least one candidate.");
    const { data: exam, error: examError } = await admin.from("examinations")
        .select("id,starts_at,closes_at")
        .eq("id", examId)
        .in("status", ["scheduled", "published"])
        .maybeSingle();
    errorFromDb(examError);
    if (!exam) throw new HttpError(404, "Scheduled examination not found.");

    const buildAccesses = (pinFactory) => candidateIds.map((candidateId) => {
        const pin = pinFactory();
        const encrypted = encryptExamCredential(pin);
        return {
            candidateId,
            examinationNumber: `SP27-${randomBytes(5).toString("hex").toUpperCase()}`,
            pin,
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            tag: encrypted.tag,
            validUntil: body.validUntil || exam.closes_at
        };
    });
    // PINs are exactly eight numeric digits (0-9).
    let accesses = buildAccesses(() => String(randomInt(0, 100000000)).padStart(8, "0"));
    let { data, error } = await admin.rpc("issue_exam_access_batch", {
        p_exam_id: examId,
        p_admin_id: user.id,
        p_accesses: accesses
    });
    let warning = null;
    if (error && /Generated examination credentials are invalid/i.test(error.message || "")) {
        // The database has not yet been updated to accept 8-digit PINs.
        // Fall back to the legacy 16-character format so credential generation keeps working.
        warning = "The database still expects the legacy 16-character PIN format. Apply database/hotfix-issue-exam-access-batch.sql to switch to 8-digit PINs; credentials were generated in the legacy format.";
        accesses = buildAccesses(() => randomBytes(8).toString("hex").toUpperCase());
        ({ data, error } = await admin.rpc("issue_exam_access_batch", {
            p_exam_id: examId,
            p_admin_id: user.id,
            p_accesses: accesses
        }));
    }
    errorFromDb(error, "Unable to issue examination credentials.");
    return json({ credentials: data || [], warning }, 201);
}

async function sendExamCredentials(request, admin, user, examId) {
    const body = await readJson(request, 32 * 1024);
    const credentialIds = idList(body.credentialIds, "Credential list", 250);
    if (!credentialIds.length) throw new HttpError(400, "Select one or more credentials to email.");
    const { data: exam, error: examError } = await admin.from("examinations")
        .select("id,name,starts_at,closes_at,duration_minutes,instructions")
        .eq("id", examId)
        .maybeSingle();
    errorFromDb(examError);
    if (!exam) throw new HttpError(404, "Examination not found.");
    const { data: credentials, error } = await admin.from("examination_access")
        .select("id,candidate_id,examination_number,pin_ciphertext,pin_iv,pin_tag,credential_version,status")
        .eq("examination_id", examId)
        .in("id", credentialIds);
    errorFromDb(error);
    if ((credentials || []).length !== credentialIds.length) throw new HttpError(404, "One or more selected credentials were not found.");
    const profiles = await getProfileMap(admin, credentials.map((item) => item.candidate_id));
    const results = [];
    for (const credential of credentials) {
        const candidate = profiles.get(credential.candidate_id);
        if (credential.status !== "issued") {
            results.push({ credentialId: credential.id, candidateId: credential.candidate_id, status: "failed", error: "Only issued credentials can be emailed." });
            continue;
        }
        let pin;
        try {
            pin = decryptExamCredential(credential);
        } catch {
            throw new HttpError(503, "Credential decryption failed. Do not rotate SESSION_SECRET after issuing credentials; issue a replacement if it has changed.");
        }
        const instructionsUrl = `${process.env.URL || ""}/instructions.html`;
        const safeName = htmlEscape(candidate?.full_name || "Candidate");
        const safeExam = htmlEscape(exam.name);
        const safeNumber = htmlEscape(credential.examination_number);
        const safePin = htmlEscape(pin);
        const safeInstructions = htmlEscape(exam.instructions || "Read the instructions in your candidate portal before starting.");
        const delivery = await sendEmail({
            to: candidate.email,
            candidateId: candidate.id,
            examId,
            credentialVersion: credential.credential_version,
            type: "exam_access",
            subject: `Examination access: ${exam.name}`,
            text: `Hello ${candidate.full_name}, your examination number is ${credential.examination_number} and your PIN is ${pin}. Open ${instructionsUrl} during the examination window.`,
            html: `<p>Hello ${safeName},</p><p><strong>${safeExam}</strong></p><p>Examination number: ${safeNumber}<br>PIN: ${safePin}</p><p>${safeInstructions}</p><p><a href="${htmlEscape(instructionsUrl)}">Open candidate instructions</a></p>`
        }, admin);
        results.push({
            credentialId: credential.id,
            candidateId: candidate.id,
            status: delivery.sent ? "sent" : "failed",
            alreadySent: Boolean(delivery.alreadySent),
            error: delivery.sent ? null : delivery.reason || "Email delivery failed.",
            providerId: delivery.providerId || null
        });
    }
    await audit(admin, user.id, "exam.credentials_email_requested", "examination", examId, { count: results.length });
    return json({ results });
}

async function revokeExamCredential(admin, user, examId, accessId) {
    if (!UUID_PATTERN.test(accessId)) throw new HttpError(400, "Invalid credential selection.");
    const { data: credential, error: lookupError } = await admin.from("examination_access")
        .select("id")
        .eq("id", accessId)
        .eq("examination_id", examId)
        .maybeSingle();
    errorFromDb(lookupError);
    if (!credential) throw new HttpError(404, "Credential not found for this examination.");
    const { error } = await admin.rpc("revoke_exam_access", { p_access_id: accessId, p_admin_id: user.id });
    errorFromDb(error, "Unable to revoke this credential.");
    await audit(admin, user.id, "exam.credential_revoked", "exam_access", accessId);
    return json({ revoked: true });
}

function dateIso(value) {
    return value ? new Date(value).toISOString() : null;
}

async function getProfileMap(admin, ids) {
    if (!ids.length) return new Map();
    const { data, error } = await admin.from("profiles").select("id,full_name,email,jamb_year,candidate_number,phone_number,whatsapp_number,whatsapp_updates_consent,phone_number_verified_at,whatsapp_number_verified_at,institution,created_at,disabled_at").in("id", [...new Set(ids)]);
    errorFromDb(error);
    return new Map((data || []).map((profile) => [profile.id, profile]));
}

async function signedImage(admin, path) {
    if (!path) return { url: null, path: null };
    const { data, error } = await admin.storage.from("question-assets").createSignedUrl(path, 60 * 60);
    if (error) {
        console.error("Image URL signing failed", error.message);
        return { url: null, path };
    }
    return { url: data.signedUrl, path };
}

async function questionPayload(admin, question, includeKey = true) {
    const [{ data: passage, error: passageError }, image] = await Promise.all([
        question.passage_id ? admin.from("passages").select("content,instructions").eq("id", question.passage_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
        signedImage(admin, question.image_path)
    ]);
    errorFromDb(passageError);
    const result = {
        id: question.id,
        subject: question.subject,
        questionNumber: question.question_number,
        topic: question.topic,
        type: question.question_type,
        prompt: question.prompt,
        instruction: question.instruction,
        options: question.options,
        passage: passage?.content || null,
        passageInstructions: passage?.instructions || "",
        imageUrl: image.url,
        imagePath: image.path,
        imageCaption: question.image_caption,
        tableData: question.table_data,
        marks: question.marks,
        difficulty: question.difficulty || "unspecified",
        published: question.published,
        createdAt: question.created_at
    };
    if (includeKey) {
        const { data: key, error } = await admin.from("question_keys").select("correct_answer,explanation").eq("question_id", question.id).maybeSingle();
        errorFromDb(error);
        result.correctAnswer = key?.correct_answer ?? null;
        result.explanation = key?.explanation ?? null;
    }
    return result;
}

async function listAdminQuestions(request, admin) {
    let query = admin.from("questions").select(QUESTION_COLUMNS).order("created_at", { ascending: false }).limit(500);
    const subject = queryParam(request, "subject");
    const type = queryParam(request, "type");
    const topic = queryParam(request, "topic");
    if (SUBJECTS.includes(subject)) query = query.eq("subject", subject);
    if (TYPES.includes(type)) query = query.eq("question_type", type);
    if (topic) query = query.ilike("topic", `%${topic.replace(/[%_,]/g, " ")}%`);
    const { data, error } = await query;
    errorFromDb(error);
    return json({ questions: await Promise.all((data || []).map((item) => questionPayload(admin, item))) });
}

async function getAdminQuestion(id, admin) {
    const { data: question, error } = await admin.from("questions").select(QUESTION_COLUMNS).eq("id", id).maybeSingle();
    errorFromDb(error);
    if (!question) throw new HttpError(404, "Question not found.");
    return json({ question: await questionPayload(admin, question) });
}

async function saveAdminQuestion(request, admin, user, questionId = null) {
    const body = await readJson(request, 128 * 1024);
    const subject = requireOneOf(body.subject, SUBJECTS, "subject");
    const type = requireOneOf(body.type, TYPES, "question type");
    const prompt = requireText(body.prompt, "Question text", { max: 10000 });
    const topic = body.topic == null ? null : requireText(body.topic, "Topic", { max: 120 });
    const questionNumber = body.questionNumber == null || body.questionNumber === "" ? null : Number(body.questionNumber);
    if (questionNumber !== null && (!Number.isInteger(questionNumber) || questionNumber < 1 || questionNumber > 1000)) {
        throw new HttpError(400, "Question number must be a whole number between 1 and 1000.");
    }
    const correctAnswer = requireOneOf(body.correctAnswer, ["A", "B", "C", "D"], "correct answer");
    const marks = Number(body.marks);
    if (!Number.isFinite(marks) || marks <= 0 || marks > 1000) throw new HttpError(400, "Marks must be a positive number.");
    const options = body.options;
    if (!options || ["A", "B", "C", "D"].some((key) => typeof options[key] !== "string" || options[key].trim().length === 0 || options[key].length > 5000)) {
        throw new HttpError(400, "Enter all four answer options.");
    }
    let tableData = body.tableData ?? null;
    if (tableData !== null && (!Array.isArray(tableData.headers) || !Array.isArray(tableData.rows) || tableData.headers.length > 30 || tableData.rows.length > 200)) {
        throw new HttpError(400, "Table data must contain valid headers and rows.");
    }
    if (questionNumber !== null) {
        let duplicateQuery = admin.from("questions").select("id").eq("subject", subject).eq("question_number", questionNumber);
        if (questionId) duplicateQuery = duplicateQuery.neq("id", questionId);
        const { data: duplicate, error: duplicateError } = await duplicateQuery.limit(1);
        errorFromDb(duplicateError, "Unable to validate the question number.");
        if (duplicate?.length) throw new HttpError(409, `Question number ${questionNumber} is already used in ${subject}.`);
    }
    const { data, error } = await admin.rpc("save_admin_question_complete", {
        p_question_id: questionId,
        p_actor_id: user.id,
        p_subject: subject,
        p_topic: topic,
        p_question_type: type,
        p_prompt: prompt,
        p_options: options,
        p_passage: typeof body.passage === "string" ? body.passage : null,
        p_image_path: typeof body.imagePath === "string" ? body.imagePath : null,
        p_image_caption: typeof body.imageCaption === "string" ? body.imageCaption : null,
        p_table_data: tableData,
        p_marks: marks,
        p_correct_answer: correctAnswer,
        p_explanation: typeof body.explanation === "string" ? body.explanation.slice(0, 12000) : "",
            p_published: Boolean(body.published),
            p_instruction: typeof body.instruction === "string" ? body.instruction : "",
            p_question_number: questionNumber,
            p_passage_instructions: typeof body.passageInstructions === "string" ? body.passageInstructions : ""
        });
        if (error?.code === "23505" && /duplicate question text/i.test(error.message || "")) {
            throw new HttpError(409, "This question text already exists in this subject.");
        }
        errorFromDb(error, "Unable to save the question.");
        const difficulty = requireOneOf(body.difficulty || "unspecified", ["unspecified", "easy", "medium", "hard"], "difficulty");
        const { error: difficultyError } = await admin.from("questions").update({ difficulty }).eq("id", data);
        errorFromDb(difficultyError, "Question was saved but difficulty could not be updated.");
    return json({ saved: true, id: data }, questionId ? 200 : 201);
}

function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (quoted) {
            if (character === '"' && text[index + 1] === '"') {
                cell += '"';
                index += 1;
            } else if (character === '"') quoted = false;
            else cell += character;
        } else if (character === '"' && cell === "") quoted = true;
        else if (character === ",") {
            row.push(cell);
            cell = "";
        } else if (character === "\n") {
            row.push(cell.replace(/\r$/, ""));
            if (row.some((value) => value.trim())) rows.push(row);
            row = [];
            cell = "";
        } else cell += character;
    }
    if (quoted) throw new HttpError(400, "CSV contains an unclosed quoted field.");
    row.push(cell.replace(/\r$/, ""));
    if (row.some((value) => value.trim())) rows.push(row);
    if (rows.length < 2) throw new HttpError(400, "CSV must contain a header row and at least one question.");
    const headers = rows[0].map((value) => value.replace(/^\uFEFF/, "").trim());
    return rows.slice(1).map((cells) => Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""])));
}

function normalizeQuestionRow(raw, rowNumber) {
    const source = Object.fromEntries(Object.entries(raw || {}).map(([key, value]) => [String(key).toLowerCase().replace(/[^a-z0-9]/g, ""), value]));
    const value = (...names) => {
        for (const name of names) {
            const found = source[name.replace(/[^a-z0-9]/gi, "").toLowerCase()];
            if (found !== undefined && found !== null && String(found).trim() !== "") return found;
        }
        return "";
    };
    const subjectRaw = String(value("subject") || "").trim().toLowerCase();
    const subject = ({ "englishlanguage": "english", "english": "english", "biology": "biology", "chemistry": "chemistry", "physics": "physics" })[subjectRaw.replace(/[^a-z]/g, "")] || subjectRaw;
    const typeRaw = String(value("questionType", "type") || "multiple_choice").trim().toLowerCase().replace(/[\s-]+/g, "_");
    const type = ({ "mcq": "multiple_choice", "multiplechoice": "multiple_choice", "passagebased": "passage", "imagebased": "image", "diagrambased": "diagram", "tablebased": "table", "calculationquestion": "calculation" })[typeRaw.replace(/_/g, "")] || typeRaw;
    const correctAnswer = String(value("correctAnswer", "correct", "answerKey") || "").trim().toUpperCase();
    const options = {
        A: String(value("optionA", "a", "choiceA") || "").trim(),
        B: String(value("optionB", "b", "choiceB") || "").trim(),
        C: String(value("optionC", "c", "choiceC") || "").trim(),
        D: String(value("optionD", "d", "choiceD") || "").trim()
    };
    const marks = Number(value("marks") || 1);
    let tableData = value("tableData", "table");
    if (typeof tableData === "string" && tableData.trim()) {
        try { tableData = JSON.parse(tableData); } catch { tableData = "invalid"; }
    }
    const suppliedQuestionNumber = value("questionNumber", "number", "no");
    const rawQuestionNumber = suppliedQuestionNumber === "" ? rowNumber - 1 : suppliedQuestionNumber;
    const question = {
        questionNumber: Number(rawQuestionNumber),
        subject,
        topic: String(value("topic") || "").trim() || null,
        prompt: String(value("prompt", "question", "questionText") || "").trim(),
        instruction: String(value("instruction", "questionInstruction") || ""),
        type,
        options,
        correctAnswer,
        explanation: String(value("explanation") || "").trim(),
        marks,
        difficulty: String(value("difficulty") || "unspecified").trim().toLowerCase(),
        passage: String(value("passage", "sharedPassage") || "").trim() || null,
        passageInstructions: String(value("passageInstructions", "passageInstruction") || ""),
        imagePath: String(value("imagePath") || "").trim() || null,
        imageCaption: String(value("imageCaption") || "").trim() || null,
        tableData: tableData === "invalid" ? null : tableData || null
    };
    const errors = [];
    if (!SUBJECTS.includes(question.subject)) errors.push("Unknown subject.");
    if (!Number.isInteger(question.questionNumber) || question.questionNumber < 1 || question.questionNumber > 1000) errors.push("Question number must be a whole number from 1 to 1000.");
    if (!question.prompt) errors.push("Question text is required.");
    for (const [letter, option] of Object.entries(options)) if (!option) errors.push(`Option ${letter} is required.`);
    if (!["A", "B", "C", "D"].includes(correctAnswer)) errors.push("Correct answer must be A, B, C, or D.");
    if (!TYPES.includes(type)) errors.push("Question type is invalid.");
    if (!Number.isFinite(marks) || marks <= 0 || marks > 1000) errors.push("Marks must be greater than zero.");
    if (!["unspecified", "easy", "medium", "hard"].includes(question.difficulty)) errors.push("Difficulty must be easy, medium, hard, or blank.");
    if (question.instruction.length > 12000 || question.passageInstructions.length > 12000) errors.push("Question and passage instructions must be 12,000 characters or fewer.");
    if (tableData === "invalid" || (tableData && (!Array.isArray(tableData.headers) || !Array.isArray(tableData.rows)))) errors.push("Table data must be JSON with headers and rows arrays.");
    return { rowNumber, question, errors, duplicate: false };
}

async function importSourceRows(request) {
    const contentType = request.headers.get("content-type") || "";
    let format;
    let text;
    let file;
    if (contentType.includes("multipart/form-data")) {
        const form = await request.formData();
        file = form.get("file");
        format = String(form.get("format") || "").toLowerCase();
        if (!file || typeof file.arrayBuffer !== "function" || file.size < 1 || file.size > 5 * 1024 * 1024) {
            throw new HttpError(413, "Choose an import file up to 5 MB.");
        }
        if (!format) format = String(file.name || "").split(".").pop().toLowerCase();
    } else {
        const body = await readJson(request, 5 * 1024 * 1024);
        format = String(body.format || "json").toLowerCase();
        text = typeof body.content === "string" ? body.content : JSON.stringify(body.rows || []);
        if (Buffer.byteLength(text, "utf8") > 4 * 1024 * 1024) throw new HttpError(413, "Import content must be under 4 MB.");
    }

    if (format === "xlsx") {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(Buffer.from(await file.arrayBuffer()));
        const worksheet = workbook.worksheets[0];
        if (!worksheet || worksheet.rowCount < 2 || worksheet.rowCount > 501) throw new HttpError(400, "The first worksheet must contain headers and no more than 500 questions.");
        const headers = worksheet.getRow(1).values.slice(1).map((value) => String(value ?? "").trim());
        const rows = [];
        worksheet.eachRow((row, rowNumber) => {
            if (rowNumber === 1) return;
            const values = row.values.slice(1);
            const record = {};
            headers.forEach((header, index) => {
                const cell = values[index];
                if (cell && typeof cell === "object" && (cell.formula || cell.sharedFormula)) {
                    record[header] = "[formula not allowed]";
                } else if (cell && typeof cell === "object" && "text" in cell) record[header] = cell.text;
                else record[header] = cell ?? "";
            });
            rows.push(record);
        });
        return rows;
    }
    if (format === "csv") return parseCsv(file ? Buffer.from(await file.arrayBuffer()).toString("utf8") : text);
    if (format === "json") {
        let parsed;
        try { parsed = JSON.parse(file ? Buffer.from(await file.arrayBuffer()).toString("utf8") : text); }
        catch { throw new HttpError(400, "JSON import is not valid JSON."); }
        const rows = Array.isArray(parsed) ? parsed : parsed?.questions;
        if (!Array.isArray(rows) || rows.length < 1 || rows.length > 500) throw new HttpError(400, "JSON must contain 1 to 500 question records or a questions array.");
        return rows;
    }
    if (format === "docx") throw new HttpError(415, "DOCX import is not supported. Use the CSV template, XLSX, or JSON format.");
    throw new HttpError(415, "Choose a CSV, XLSX, or JSON import.");
}

async function previewQuestionImport(request, admin) {
    const rawRows = await importSourceRows(request);
    if (rawRows.length > 500) throw new HttpError(413, "Import no more than 500 questions at once.");
    const rows = rawRows.map((row, index) => normalizeQuestionRow(row, index + 2));
    const subjects = [...new Set(rows.filter((item) => SUBJECTS.includes(item.question.subject)).map((item) => item.question.subject))];
    const existing = subjects.length
        ? await admin.from("questions").select("subject,prompt,question_number").in("subject", subjects).limit(5000)
        : { data: [], error: null };
    errorFromDb(existing.error, "Unable to check question duplicates.");
    const duplicateKeys = new Set((existing.data || []).map((item) => `${item.subject}:${item.prompt.trim().toLowerCase()}`));
    const batchKeys = new Set();
    const questionNumbers = new Set((existing.data || []).filter((item) => item.question_number != null).map((item) => `${item.subject}:${item.question_number}`));
    for (const row of rows) {
        const key = `${row.question.subject}:${row.question.prompt.trim().toLowerCase()}`;
        if (row.question.prompt && (duplicateKeys.has(key) || batchKeys.has(key))) {
            row.duplicate = true;
            row.errors.push("Duplicate question text for this subject.");
        }
        const numberKey = `${row.question.subject}:${row.question.questionNumber}`;
        if (row.question.questionNumber && questionNumbers.has(numberKey)) row.errors.push(`Question number ${row.question.questionNumber} is already used in this subject.`);
        if (row.question.questionNumber) questionNumbers.add(numberKey);
        if (row.question.prompt) batchKeys.add(key);
    }
    return json({ rows, validCount: rows.filter((item) => item.errors.length === 0).length, failedCount: rows.filter((item) => item.errors.length > 0).length });
}

async function commitQuestionImport(request, admin, user) {
    const body = await readJson(request, 4 * 1024 * 1024);
    if (!Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 250) throw new HttpError(400, "Commit 1 to 250 previewed questions at a time.");
    let exam = null;
    if (body.examId) {
        const { data, error } = await admin.from("examinations").select("id,status,question_count").eq("id", body.examId).in("status", ["draft", "scheduled"]).maybeSingle();
        errorFromDb(error);
        if (!data) throw new HttpError(409, "Questions can only be assigned to a draft or scheduled examination.");
        exam = data;
        const { count, error: countError } = await admin.from("examination_questions").select("question_id", { count: "exact", head: true }).eq("examination_id", exam.id);
        errorFromDb(countError);
        if ((count || 0) + body.rows.length > exam.question_count) throw new HttpError(400, "The imported batch exceeds the examination question count.");
    }

    const rows = body.rows.map((item, index) => normalizeQuestionRow(item.question || item, index + 2));
    const duplicateKeys = new Set();
    const subjects = [...new Set(rows.map((item) => item.question.subject).filter((subject) => SUBJECTS.includes(subject)))];
    const existing = subjects.length ? await admin.from("questions").select("subject,prompt,question_number").in("subject", subjects).limit(5000) : { data: [], error: null };
    errorFromDb(existing.error, "Unable to recheck question duplicates.");
    for (const item of existing.data || []) duplicateKeys.add(`${item.subject}:${item.prompt.trim().toLowerCase()}`);
    const questionNumbers = new Set((existing.data || []).filter((item) => item.question_number != null).map((item) => `${item.subject}:${item.question_number}`));

    let position = 0;
    if (exam) {
        const { data, error } = await admin.from("examination_questions").select("position").eq("examination_id", exam.id).order("position", { ascending: false }).limit(1).maybeSingle();
        errorFromDb(error);
        position = data?.position || 0;
    }
    const results = [];
    const passageCache = new Map();
    for (const item of rows) {
        const question = item.question;
        const duplicateKey = `${question.subject}:${question.prompt.trim().toLowerCase()}`;
        const numberKey = `${question.subject}:${question.questionNumber}`;
        if (item.errors.length || duplicateKeys.has(duplicateKey) || questionNumbers.has(numberKey)) {
            results.push({ rowNumber: item.rowNumber, status: "failed", error: item.errors[0] || (questionNumbers.has(numberKey) ? `Question number ${question.questionNumber} is already used in this subject.` : "Duplicate question text for this subject.") });
            continue;
        }
        duplicateKeys.add(duplicateKey);
        questionNumbers.add(numberKey);
        const { data: savedId, error: saveError } = await admin.rpc("save_admin_question_complete", {
            p_question_id: null,
            p_actor_id: user.id,
            p_subject: question.subject,
            p_topic: question.topic,
            p_question_type: question.type,
            p_prompt: question.prompt,
            p_options: question.options,
            p_passage: question.passage,
            p_image_path: question.imagePath,
            p_image_caption: question.imageCaption,
            p_table_data: question.tableData,
            p_marks: question.marks,
            p_correct_answer: question.correctAnswer,
            p_explanation: question.explanation,
            p_published: false,
            p_instruction: question.instruction,
            p_question_number: question.questionNumber,
            p_passage_instructions: question.passageInstructions
        });
        if (saveError) {
            results.push({ rowNumber: item.rowNumber, status: "failed", error: saveError.message || "Question could not be saved." });
            continue;
        }
        const { error: difficultyError } = await admin.from("questions").update({ difficulty: question.difficulty }).eq("id", savedId);
        if (difficultyError) {
            results.push({ rowNumber: item.rowNumber, status: "failed", error: "Question saved as draft, but difficulty could not be updated." });
            continue;
        }

        if (question.passage) {
            const key = `${question.subject}:${question.passage}`;
            const { data: savedQuestion, error: passageQueryError } = await admin.from("questions").select("passage_id").eq("id", savedId).single();
            errorFromDb(passageQueryError);
            if (!passageCache.has(key)) passageCache.set(key, savedQuestion.passage_id);
            else if (savedQuestion.passage_id !== passageCache.get(key)) {
                const { error: relinkError } = await admin.from("questions").update({ passage_id: passageCache.get(key) }).eq("id", savedId);
                errorFromDb(relinkError);
                if (savedQuestion.passage_id) await admin.from("passages").delete().eq("id", savedQuestion.passage_id);
            }
        }
        if (exam) {
            position += 1;
            const { error: assignmentError } = await admin.from("examination_questions").insert({ examination_id: exam.id, question_id: savedId, position });
            if (assignmentError) {
                results.push({ rowNumber: item.rowNumber, status: "failed", id: savedId, error: "Question saved as a draft but could not be assigned to the examination." });
                continue;
            }
        }
        results.push({ rowNumber: item.rowNumber, status: "saved", id: savedId, published: false });
    }
    await audit(admin, user.id, "questions.bulk_imported", "question_batch", null, { imported: results.filter((item) => item.status === "saved").length, failed: results.filter((item) => item.status === "failed").length, examId: exam?.id || null });
    return json({ results, imported: results.filter((item) => item.status === "saved").length, failed: results.filter((item) => item.status === "failed").length });
}

async function listResults(request, admin) {
    let query = admin.from("results").select("id,attempt_id,candidate_id,status,scores,aggregate,available_at,created_at,published_at")
        .order("created_at", { ascending: false }).limit(500);
    const status = queryParam(request, "status");
    if (["pending", "reviewed", "approved", "published"].includes(status)) query = query.eq("status", status);
    const { data: results, error } = await query;
    errorFromDb(error);
    const profiles = await getProfileMap(admin, (results || []).map((item) => item.candidate_id));
    const { data: attempts, error: attemptError } = await admin.from("attempts").select("id,submission_reference,submitted_at").in("id", (results || []).map((item) => item.attempt_id));
    errorFromDb(attemptError);
    const attemptMap = new Map((attempts || []).map((attempt) => [attempt.id, attempt]));
    const search = queryParam(request, "search").toLowerCase();
    const rows = (results || []).map((item) => {
        const profile = profiles.get(item.candidate_id);
        const attempt = attemptMap.get(item.attempt_id);
        return {
            id: item.id,
            candidateName: profile?.full_name || "Candidate",
            candidateEmail: profile?.email || "",
            submissionReference: attempt?.submission_reference || "—",
            submittedAt: attempt?.submitted_at || null,
            scores: item.scores,
            aggregate: item.aggregate,
            status: item.status,
            availableAt: item.available_at
        };
    }).filter((item) => !search || `${item.candidateName} ${item.candidateEmail} ${item.submissionReference}`.toLowerCase().includes(search));
    return json({ results: rows });
}

async function getResult(id, admin) {
    const { data: result, error } = await admin.from("results").select("*").eq("id", id).maybeSingle();
    errorFromDb(error);
    if (!result) throw new HttpError(404, "Result not found.");
    const [{ data: candidate, error: candidateError }, { data: attempt, error: attemptError }, { data: answers, error: answersError }, { data: positions, error: positionsError }] = await Promise.all([
        admin.from("profiles").select("id,full_name,email").eq("id", result.candidate_id).single(),
        admin.from("attempts").select("id,submission_reference,submitted_at,started_at").eq("id", result.attempt_id).single(),
        admin.from("result_answers").select("question_id,selected_answer,correct_answer,is_correct,marks,explanation,question_snapshot").eq("result_id", id),
        admin.from("attempt_questions").select("question_id,position").eq("attempt_id", result.attempt_id)
    ]);
    errorFromDb(candidateError);
    errorFromDb(attemptError);
    errorFromDb(answersError);
    errorFromDb(positionsError);
    const positionMap = new Map((positions || []).map((item) => [item.question_id, item.position]));
    const candidateAnswers = (answers || []).map((item) => {
        const snapshot = item.question_snapshot || {};
        return {
            position: positionMap.get(item.question_id) ?? null,
            subject: snapshot.subject || "",
            prompt: snapshot.prompt || "",
            selectedAnswer: item.selected_answer,
            correctAnswer: item.correct_answer,
            isCorrect: Boolean(item.is_correct),
            marks: Number(item.marks || 0)
        };
    }).sort((left, right) => (left.position ?? 9999) - (right.position ?? 9999));
    return { ...result, candidate, submissionReference: attempt.submission_reference, submittedAt: attempt.submitted_at, startedAt: attempt.started_at, answers: candidateAnswers };
}

async function updateResultStatus(admin, user, resultId, nextStatus, notes = "") {
    const result = await getResult(resultId, admin);
    if (nextStatus === "reviewed" && result.status !== "pending") throw new HttpError(409, "Only pending results can be marked reviewed.");
    if (nextStatus === "approved" && result.status !== "reviewed") throw new HttpError(409, "Mark the result reviewed before approval.");
    if (nextStatus === "published") {
        if (result.status !== "approved") throw new HttpError(409, "Approve the result before publication.");
        if (new Date(result.available_at).getTime() > Date.now()) throw new HttpError(409, "This result can be published after its two-day processing window.", { availableAt: result.available_at });
    }
    const update = { status: nextStatus, review_notes: notes.slice(0, 5000), updated_at: new Date().toISOString() };
    if (nextStatus === "reviewed") Object.assign(update, { reviewed_by: user.id, reviewed_at: new Date().toISOString() });
    if (nextStatus === "approved") Object.assign(update, { approved_by: user.id, approved_at: new Date().toISOString() });
    if (nextStatus === "published") Object.assign(update, { published_by: user.id, published_at: new Date().toISOString() });
    const { data, error } = await admin.from("results").update(update).eq("id", resultId).eq("status", result.status).select("id,status,published_at").maybeSingle();
    errorFromDb(error);
    if (!data) throw new HttpError(409, "The result changed while you were reviewing it. Refresh and try again.");
    await audit(admin, user.id, `result.${nextStatus}`, "result", resultId);
    if (nextStatus === "published") {
        const reviewUrl = `${process.env.URL || ""}/review.html`;
        const safeName = htmlEscape(result.candidate.full_name);
        const safeUrl = htmlEscape(reviewUrl);
        await sendEmail({
            to: result.candidate.email,
            candidateId: result.candidate_id,
            resultId,
            type: "result_published",
            subject: "Your SparkEd Pulse 2027 result is available",
            text: `Hello ${result.candidate.full_name}, your result is published. Sign in to review your result and answers.`,
            html: `<p>Hello ${safeName},</p><p>Your SparkEd Pulse 2027 result has been published.</p><p><a href="${safeUrl}">Sign in to review your result and answers</a></p>`
        }, admin);
    }
    return data;
}

async function adminRoute(request, parts, admin, user) {
    requireRole(user, "admin");
    const collection = parts[1];

    if (collection === "overview" && parts.length === 2) {
        assertMethod(request, "GET");
        const [candidates, attempts, results, recent] = await Promise.all([
            admin.from("profiles").select("id", { count: "exact", head: true }).eq("role", "candidate"),
            admin.from("attempts").select("id", { count: "exact", head: true }),
            admin.from("attempts").select("id", { count: "exact", head: true }).eq("status", "submitted"),
            admin.from("attempts").select("id,candidate_id,submission_reference,submitted_at,status").eq("status", "submitted").order("submitted_at", { ascending: false }).limit(8)
        ]);
        [candidates.error, attempts.error, results.error, recent.error].forEach((error) => errorFromDb(error));
        const { count: pendingCount, error: pendingError } = await admin.from("results").select("id", { count: "exact", head: true }).in("status", ["pending", "reviewed"]);
        errorFromDb(pendingError);
        const resultIds = (recent.data || []).map((item) => item.id);
        const profiles = await getProfileMap(admin, (recent.data || []).map((item) => item.candidate_id));
        const resultMap = new Map();
        if (resultIds.length) {
            const { data: linked, error } = await admin.from("results").select("id,attempt_id").in("attempt_id", resultIds);
            errorFromDb(error);
            linked.forEach((item) => resultMap.set(item.attempt_id, item.id));
        }
        return json({
            stats: { candidates: candidates.count || 0, started: attempts.count || 0, submissions: results.count || 0, pendingApproval: pendingCount || 0 },
            recentSubmissions: (recent.data || []).map((item) => ({
                id: item.id,
                resultId: resultMap.get(item.id),
                candidateName: profiles.get(item.candidate_id)?.full_name || "Candidate",
                submissionReference: item.submission_reference,
                submittedAt: item.submitted_at,
                status: item.status
            }))
        });
    }

    if (collection === "candidates" && parts.length === 2 && request.method === "POST") {
        enforceSameOrigin(request);
        requireCsrf(request);
        const body = await readJson(request, 16 * 1024);
        const fullName = requireText(body.fullName, "Full name", { min: 3, max: 100 });
        const email = requireEmail(body.email);
        const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
            data: { full_name: fullName, jamb_year: 2027 },
            redirectTo: `${process.env.URL || new URL(request.url).origin}/invite.html`
        });
        if (error) {
            if (/already|registered/i.test(error.message)) throw new HttpError(409, "An account with this email address already exists.");
            console.error("Candidate invitation failed", error.message);
            throw new HttpError(400, "Unable to send the invitation. Check Supabase Auth email configuration and try again.");
        }
        if (!data.user) throw new HttpError(502, "Supabase did not confirm candidate creation.");
        await audit(admin, user.id, "candidate.invited", "profile", data.user.id, { email });
        return json({ created: true, candidate: { id: data.user.id, email } }, 201);
    }

    if (collection === "candidates" && parts.length === 2 && request.method === "GET") {
        assertMethod(request, "GET");
        let query = admin.from("profiles").select("id,full_name,email,jamb_year,candidate_number,phone_number,whatsapp_number,whatsapp_updates_consent,phone_number_verified_at,whatsapp_number_verified_at,institution,created_at,disabled_at").eq("role", "candidate").order("created_at", { ascending: false }).limit(500);
        const search = queryParam(request, "search");
        if (search) query = query.or(`full_name.ilike.%${search.replace(/[,%()]/g, " ")}%,email.ilike.%${search.replace(/[,%()]/g, " ")}%`);
        const { data, error } = await query;
        errorFromDb(error);
        return json({ candidates: (data || []).map((item) => ({ id: item.id, fullName: item.full_name, email: item.email, jambYear: item.jamb_year, candidateNumber: item.candidate_number, phoneNumber: item.phone_number || "", whatsappNumber: item.whatsapp_number || "", whatsappUpdatesConsent: Boolean(item.whatsapp_updates_consent), phoneNumberVerified: Boolean(item.phone_number_verified_at), whatsappNumberVerified: Boolean(item.whatsapp_number_verified_at), institution: item.institution || "", createdAt: item.created_at, disabledAt: item.disabled_at })) });
    }

    if (collection === "candidates" && parts.length === 4 && parts[3] === "contact" && request.method === "PUT") {
        enforceSameOrigin(request);
        requireCsrf(request);
        if (!UUID_PATTERN.test(parts[2])) throw new HttpError(400, "Invalid candidate selection.");
        const body = await readJson(request, 8 * 1024);
        const fullName = requireText(body.fullName, "Full legal name", { min: 3, max: 100 });
        const phoneNumber = typeof body.phoneNumber === "string" ? body.phoneNumber.trim() : "";
        const whatsappNumber = typeof body.whatsappNumber === "string" ? body.whatsappNumber.trim() : "";
        const institution = typeof body.institution === "string" ? body.institution.trim() : "";
        if (phoneNumber && !/^\+?[0-9\s().-]{7,20}$/.test(phoneNumber)) throw new HttpError(400, "Enter a valid primary phone number.");
        if (whatsappNumber && !/^\+?[0-9\s().-]{7,20}$/.test(whatsappNumber)) throw new HttpError(400, "Enter a valid WhatsApp number or leave it blank.");
        if (institution.length > 160) throw new HttpError(400, "Institution name must be 160 characters or fewer.");
        const { data: current, error: currentError } = await admin.from("profiles")
            .select("id,phone_number,whatsapp_number").eq("id", parts[2]).eq("role", "candidate").maybeSingle();
        errorFromDb(currentError);
        if (!current) throw new HttpError(404, "Candidate not found.");
        const now = new Date().toISOString();
        const updates = {
            full_name: fullName,
            phone_number: phoneNumber,
            whatsapp_number: whatsappNumber,
            institution,
            whatsapp_updates_consent: Boolean(body.whatsappUpdatesConsent) && Boolean(whatsappNumber),
            whatsapp_consent_updated_at: now,
            updated_at: now
        };
        if (body.verifyPhone === true && phoneNumber) updates.phone_number_verified_at = now;
        else if (phoneNumber !== current.phone_number) updates.phone_number_verified_at = null;
        if (body.verifyWhatsapp === true && whatsappNumber) updates.whatsapp_number_verified_at = now;
        else if (whatsappNumber !== current.whatsapp_number) updates.whatsapp_number_verified_at = null;
        const { error } = await admin.from("profiles").update(updates).eq("id", current.id);
        errorFromDb(error, "Unable to update candidate contact information.");
        await audit(admin, user.id, "candidate.contact_corrected", "profile", current.id, {
            phoneVerified: body.verifyPhone === true,
            whatsappVerified: body.verifyWhatsapp === true
        });
        return json({ updated: true });
    }

    if (collection === "candidates" && parts.length === 4 && parts[3] === "toggle-access") {
        assertMethod(request, "POST");
        requireCsrf(request);
        const { data: profile, error } = await admin.from("profiles").select("id,role,disabled_at").eq("id", parts[2]).eq("role", "candidate").maybeSingle();
        errorFromDb(error);
        if (!profile) throw new HttpError(404, "Candidate not found.");
        const disabledAt = profile.disabled_at ? null : new Date().toISOString();
        const { error: updateError } = await admin.from("profiles").update({ disabled_at: disabledAt, updated_at: new Date().toISOString() }).eq("id", profile.id);
        errorFromDb(updateError);
        if (disabledAt) await admin.from("app_sessions").delete().eq("user_id", profile.id);
        await audit(admin, user.id, disabledAt ? "candidate.disabled" : "candidate.enabled", "profile", profile.id);
        return json({ updated: true, disabledAt });
    }

    if (collection === "attempts" && parts.length === 2) {
        assertMethod(request, "GET");
        let query = admin.from("attempts").select("id,candidate_id,status,started_at,submitted_at,submission_reference").order("started_at", { ascending: false }).limit(500);
        const status = queryParam(request, "status");
        if (["in_progress", "submitted"].includes(status)) query = query.eq("status", status);
        const { data, error } = await query;
        errorFromDb(error);
        const profiles = await getProfileMap(admin, (data || []).map((item) => item.candidate_id));
        const attemptIds = (data || []).map((item) => item.id);
        const resultMap = new Map();
        if (attemptIds.length) {
            const { data: linked, error: linkedError } = await admin.from("results").select("id,attempt_id").in("attempt_id", attemptIds);
            errorFromDb(linkedError);
            linked.forEach((item) => resultMap.set(item.attempt_id, item.id));
        }
        const search = queryParam(request, "search").toLowerCase();
        return json({ attempts: (data || []).map((item) => ({
            id: item.id,
            resultId: resultMap.get(item.id) || null,
            candidateId: item.candidate_id,
            candidateName: profiles.get(item.candidate_id)?.full_name || "Candidate",
            reference: item.submission_reference,
            startedAt: item.started_at,
            submittedAt: item.submitted_at,
            status: item.status
        })).filter((item) => !search || `${item.candidateName} ${item.reference || ""}`.toLowerCase().includes(search)) });
    }

    if (collection === "questions" && parts.length === 2) {
        if (request.method === "GET") return listAdminQuestions(request, admin);
        if (request.method === "POST") {
            requireCsrf(request);
            return saveAdminQuestion(request, admin, user);
        }
        throw new HttpError(405, "Method not allowed.");
    }
    if (collection === "questions" && parts.length === 4 && parts[2] === "import" && parts[3] === "preview") {
        assertMethod(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        return previewQuestionImport(request, admin);
    }
    if (collection === "questions" && parts.length === 4 && parts[2] === "import" && parts[3] === "commit") {
        assertMethod(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        return commitQuestionImport(request, admin, user);
    }
    if (collection === "questions" && parts.length === 3 && request.method === "GET") {
        return getAdminQuestion(parts[2], admin);
    }
    if (collection === "questions" && parts.length === 3 && request.method === "PUT") {
        requireCsrf(request);
        return saveAdminQuestion(request, admin, user, parts[2]);
    }
    if (collection === "questions" && parts.length === 3 && request.method === "DELETE") {
        enforceSameOrigin(request);
        requireCsrf(request);
        if (!UUID_PATTERN.test(parts[2])) throw new HttpError(400, "Invalid question selection.");
        const [examLinks, attemptLinks, legacyAttempts, savedAnswers, resultAnswers] = await Promise.all([
            admin.from("examination_questions").select("question_id", { count: "exact", head: true }).eq("question_id", parts[2]),
            admin.from("attempt_questions").select("question_id", { count: "exact", head: true }).eq("question_id", parts[2]),
            admin.from("attempts").select("id", { count: "exact", head: true }).contains("question_ids", [parts[2]]),
            admin.from("saved_answers").select("question_id", { count: "exact", head: true }).eq("question_id", parts[2]),
            admin.from("result_answers").select("question_id", { count: "exact", head: true }).eq("question_id", parts[2])
        ]);
        [examLinks.error, attemptLinks.error, legacyAttempts.error, savedAnswers.error, resultAnswers.error].forEach((error) => errorFromDb(error));
        if ([examLinks.count, attemptLinks.count, legacyAttempts.count, savedAnswers.count, resultAnswers.count].some((count) => count > 0)) {
            throw new HttpError(409, "This question is assigned to an examination or has been used in an attempt, so it cannot be deleted.");
        }
        const { data: deleted, error } = await admin.from("questions").delete().eq("id", parts[2]).select("id").maybeSingle();
        errorFromDb(error);
        if (!deleted) throw new HttpError(404, "Question not found.");
        await audit(admin, user.id, "question.deleted", "question", parts[2]);
        return json({ deleted: true });
    }
    if (collection === "questions" && parts.length === 4 && parts[3] === "toggle-publication") {
        assertMethod(request, "POST");
        requireCsrf(request);
        const { data: question, error } = await admin.from("questions").select("id,published").eq("id", parts[2]).maybeSingle();
        errorFromDb(error);
        if (!question) throw new HttpError(404, "Question not found.");
        const { error: updateError } = await admin.from("questions").update({ published: !question.published, updated_at: new Date().toISOString() }).eq("id", question.id);
        errorFromDb(updateError);
        await audit(admin, user.id, question.published ? "question.unpublished" : "question.published", "question", question.id);
        return json({ published: !question.published });
    }

    if (collection === "questions" && parts.length === 3 && parts[2] === "assets") {
        assertMethod(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        const form = await request.formData();
        const file = form.get("image");
        if (!file || typeof file.arrayBuffer !== "function") throw new HttpError(400, "Choose an image file.");
        if (file.size < 1 || file.size > 5 * 1024 * 1024) throw new HttpError(413, "Question images must be 5 MB or smaller.");
        const allowed = new Map([["image/png", "png"], ["image/jpeg", "jpg"], ["image/webp", "webp"], ["image/svg+xml", "svg"]]);
        const extension = allowed.get(file.type);
        if (!extension) throw new HttpError(400, "Use a PNG, JPEG, WebP or SVG image.");
        const path = `questions/${randomUUID()}.${extension}`;
        const { error } = await admin.storage.from("question-assets").upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type, upsert: false });
        if (error) throw new HttpError(400, "Unable to upload this question image.");
        return json({ path }, 201);
    }

    if (collection === "cohorts" && parts.length === 2) {
        if (request.method === "GET") {
            const { data, error } = await admin.from("cohorts")
                .select("id,name,description,created_at,cohort_members(candidate_id)")
                .order("name", { ascending: true })
                .limit(500);
            errorFromDb(error);
            return json({ cohorts: (data || []).map((cohort) => ({
                id: cohort.id,
                name: cohort.name,
                description: cohort.description,
                candidateIds: (cohort.cohort_members || []).map((member) => member.candidate_id),
                createdAt: cohort.created_at
            })) });
        }
        if (request.method === "POST") {
            enforceSameOrigin(request);
            requireCsrf(request);
            const body = await readJson(request, 64 * 1024);
            const name = requireText(body.name, "Cohort name", { max: 120 });
            const description = optionalText(body.description, "Cohort description", 1000);
            const candidateIds = idList(body.candidateIds, "Cohort candidates");
            const { data, error } = await admin.rpc("save_admin_cohort", {
                p_cohort_id: null,
                p_admin_id: user.id,
                p_name: name,
                p_description: description,
                p_candidate_ids: candidateIds
            });
            errorFromDb(error, "Unable to save the candidate cohort.");
            return json({ saved: true, id: data }, 201);
        }
        throw new HttpError(405, "Method not allowed.");
    }

    if (collection === "exams" && parts.length === 4 && parts[3] === "credentials") {
        if (request.method === "GET") {
            return json({ credentials: await listExamCredentials(admin, parts[2]) });
        }
        if (request.method === "POST") {
            enforceSameOrigin(request);
            requireCsrf(request);
            return issueExamCredentials(request, admin, user, parts[2]);
        }
        throw new HttpError(405, "Method not allowed.");
    }
    if (collection === "exams" && parts.length === 5 && parts[3] === "credentials" && parts[4] === "send") {
        assertMethod(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        return sendExamCredentials(request, admin, user, parts[2]);
    }
    if (collection === "exams" && parts.length === 6 && parts[3] === "credentials" && parts[5] === "revoke") {
        assertMethod(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        const { error } = await admin.rpc("revoke_exam_access", {
            p_access_id: parts[4],
            p_admin_id: user.id
        });
        errorFromDb(error, "Unable to revoke this credential.");
        await audit(admin, user.id, "exam.credential_revoked", "exam_access", parts[4]);
        return json({ revoked: true });
    }

    if (collection === "exams" && parts.length === 2) {
        if (request.method === "GET") {
            return json({ examinations: await listScheduledExams(admin) });
        }
        if (request.method === "POST") {
            enforceSameOrigin(request);
            requireCsrf(request);
            return saveScheduledExam(request, admin, user);
        }
        throw new HttpError(405, "Method not allowed.");
    }
    if (collection === "exams" && parts.length === 4 && parts[3] === "questions") {
        assertMethod(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        const questionIds = idList((await readJson(request, 32 * 1024)).questionIds, "Question selection", 500);
        if (!questionIds.length) throw new HttpError(400, "Add at least one question to the examination.");
        const { data: exam, error: examError } = await admin.from("examinations")
            .select("id,status,question_count,subject_question_counts")
            .eq("id", parts[2])
            .maybeSingle();
        errorFromDb(examError);
        if (!exam || !["draft", "scheduled"].includes(exam.status)) throw new HttpError(409, "Questions can only be assigned to a draft or scheduled examination.");
        const [{ data: subjects, error: subjectsError }, { data: questions, error: questionsError }, { data: current, error: currentError }] = await Promise.all([
            admin.from("examination_subjects").select("subject_code").eq("examination_id", exam.id),
            admin.from("questions").select("id,subject,question_number").in("id", questionIds),
            admin.from("examination_questions").select("question_id,position,questions(subject,question_number)").eq("examination_id", exam.id).order("position")
        ]);
        [subjectsError, questionsError, currentError].forEach((error) => errorFromDb(error));
        if ((questions || []).length !== questionIds.length) throw new HttpError(404, "One or more selected questions were not found.");
        const allowedSubjects = new Set((subjects || []).map((item) => item.subject_code));
        if (questions.some((item) => !allowedSubjects.has(item.subject))) throw new HttpError(400, "Every selected question must belong to a subject in this examination.");
        const combined = [...(current || []).map((item) => item.questions).filter(Boolean), ...questions];
        if (combined.length > exam.question_count) throw new HttpError(400, "The assigned questions exceed the examination question total.");
        const counts = new Map();
        const numbers = new Set();
        for (const question of combined) {
            counts.set(question.subject, (counts.get(question.subject) || 0) + 1);
            if (question.question_number != null) {
                const key = `${question.subject}:${question.question_number}`;
                if (numbers.has(key)) throw new HttpError(409, `Question number ${question.question_number} is duplicated in ${question.subject}.`);
                numbers.add(key);
            }
        }
        if ([...counts].some(([subject, count]) => count > Number(exam.subject_question_counts?.[subject] || 0))) {
            throw new HttpError(400, "The assigned questions exceed a subject's configured question quota.");
        }
        const startPosition = Math.max(0, ...(current || []).map((item) => item.position));
        const records = questions.map((item, index) => ({
            examination_id: exam.id,
            question_id: item.id,
            position: startPosition + index + 1
        }));
        const { error: insertError } = await admin.from("examination_questions").insert(records);
        errorFromDb(insertError, "Questions could not be assigned. Refresh the examination and try again.");
        await audit(admin, user.id, "exam.questions_assigned", "examination", exam.id, { count: records.length });
        return json({ assigned: records.length });
    }
    if (collection === "exams" && parts.length === 3 && request.method === "PUT") {
        enforceSameOrigin(request);
        requireCsrf(request);
        return saveScheduledExam(request, admin, user, parts[2]);
    }
    if (collection === "exams" && parts.length === 4 && parts[3] === "check-ins" && request.method === "GET") {
        assertMethod(request, "GET");
        const examId = parts[2];
        if (!UUID_PATTERN.test(examId)) throw new HttpError(400, "Invalid examination selection.");
        const [{ data: exam, error: examError }, { data: checkins, error: checkinError }, { data: events, error: eventsError }] = await Promise.all([
            admin.from("examinations").select("id,name").eq("id", examId).maybeSingle(),
            admin.from("examination_checkins").select("candidate_id,acknowledged_instructions_at,confirmed_at").eq("examination_id", examId),
            admin.from("examination_security_events").select("id,candidate_id,event_type,details,occurred_at").eq("examination_id", examId).order("occurred_at", { ascending: false }).limit(500)
        ]);
        errorFromDb(examError);
        errorFromDb(checkinError);
        errorFromDb(eventsError);
        if (!exam) throw new HttpError(404, "Examination not found.");
        const candidateIds = [...new Set([...(checkins || []).map((item) => item.candidate_id), ...(events || []).map((item) => item.candidate_id)])];
        const profiles = await getProfileMap(admin, candidateIds);
        return json({
            examination: { id: exam.id, name: exam.name },
            checkins: (checkins || []).map((item) => ({
                candidateId: item.candidate_id,
                candidateName: profiles.get(item.candidate_id)?.full_name || "Candidate",
                candidateNumber: profiles.get(item.candidate_id)?.candidate_number || "",
                email: profiles.get(item.candidate_id)?.email || "",
                phoneNumber: profiles.get(item.candidate_id)?.phone_number || "",
                whatsappNumber: profiles.get(item.candidate_id)?.whatsapp_number || "",
                whatsappUpdatesConsent: Boolean(profiles.get(item.candidate_id)?.whatsapp_updates_consent),
                confirmedAt: item.confirmed_at,
                instructionsAcknowledgedAt: item.acknowledged_instructions_at
            })),
            events: (events || []).map((item) => ({
                id: item.id,
                candidateId: item.candidate_id,
                candidateName: profiles.get(item.candidate_id)?.full_name || "Candidate",
                candidateNumber: profiles.get(item.candidate_id)?.candidate_number || "",
                type: item.event_type,
                details: item.details,
                occurredAt: item.occurred_at
            }))
        });
    }
    if (collection === "exams" && parts.length === 4 && request.method === "POST") {
        enforceSameOrigin(request);
        requireCsrf(request);
        const action = requireOneOf(parts[3], ["schedule", "publish", "unpublish", "cancel"], "action");
        if (action === "publish") {
            const { data: assigned, error: assignedError } = await admin.from("examination_questions")
                .select("question_id,questions(id,subject,question_number,published)")
                .eq("examination_id", parts[2]);
            errorFromDb(assignedError);
            const seenNumbers = new Set();
            const unpublishedIds = [];
            for (const row of assigned || []) {
                const question = row.questions;
                if (!question) continue;
                if (!question.published) unpublishedIds.push(question.id);
                if (question.question_number == null) continue;
                const key = `${question.subject}:${question.question_number}`;
                if (seenNumbers.has(key)) throw new HttpError(409, `Question number ${question.question_number} is duplicated in ${question.subject}.`);
                seenNumbers.add(key);
            }
            if (unpublishedIds.length) {
                // Publishing the examination publishes its assigned questions so the
                // publish step cannot be blocked by drafts that were left unpublished.
                const { error: publishError } = await admin.from("questions")
                    .update({ published: true, updated_at: new Date().toISOString() })
                    .in("id", unpublishedIds);
                errorFromDb(publishError, "Unable to publish the assigned examination questions.");
                await audit(admin, user.id, "question.published_for_exam", "examination", parts[2], { count: unpublishedIds.length });
            }
        }
        const { data, error } = await admin.rpc("transition_scheduled_exam", {
            p_exam_id: parts[2],
            p_admin_id: user.id,
            p_action: action
        });
        errorFromDb(error, "Unable to change the examination status.");
        return json({ updated: true, status: data });
    }

    if (collection === "exam-pin" && parts.length === 2) {
        assertMethod(request, "POST");
        requireCsrf(request);
        const pin = String(randomInt(0, 100000000)).padStart(8, "0");
        const { error } = await admin.rpc("set_exam_pin", { p_pin: pin, p_admin_id: user.id });
        errorFromDb(error, "Unable to rotate the examination PIN.");
        await audit(admin, user.id, "exam.pin_rotated", "exam_settings");
        return json({ pin });
    }

    if (collection === "settings" && parts.length === 2 && request.method === "GET") {
        const { data, error } = await admin.from("exam_settings").select("name,jamb_year,duration_minutes,question_limit,randomize_questions,randomize_options,allow_review,active").eq("singleton", true).single();
        errorFromDb(error);
        return json({ settings: {
            name: data.name,
            jambYear: data.jamb_year,
            durationMinutes: data.duration_minutes,
            questionLimit: data.question_limit,
            randomizeQuestions: data.randomize_questions,
            randomizeOptions: data.randomize_options,
            allowReview: data.allow_review,
            active: data.active
        } });
    }
    if (collection === "settings" && parts.length === 2 && request.method === "PUT") {
        requireCsrf(request);
        const body = await readJson(request, 32 * 1024);
        const duration = Number(body.durationMinutes);
        const limit = body.questionLimit == null ? null : Number(body.questionLimit);
        if (duration !== 120) throw new HttpError(400, "The examination duration is fixed at 120 minutes.");
        if (limit !== null && (!Number.isInteger(limit) || limit < 4 || limit > 1000)) throw new HttpError(400, "The question limit must be at least four.");
        const update = {
            name: requireText(body.name, "Examination name", { max: 160 }),
            duration_minutes: 120,
            question_limit: limit,
            randomize_questions: Boolean(body.randomizeQuestions),
            randomize_options: Boolean(body.randomizeOptions),
            allow_review: Boolean(body.allowReview),
            updated_by: user.id,
            updated_at: new Date().toISOString()
        };
        const { error } = await admin.from("exam_settings").update(update).eq("singleton", true);
        errorFromDb(error);
        await audit(admin, user.id, "exam.settings_updated", "exam_settings");
        return json({ saved: true });
    }

    if (collection === "results" && parts.length === 2) {
        assertMethod(request, "GET");
        return listResults(request, admin);
    }
    if (collection === "results" && parts.length === 3 && request.method === "GET") {
        return json({ result: await getResult(parts[2], admin) });
    }
    if (collection === "results" && parts.length === 4 && parts[3] === "scores") {
        assertMethod(request, "PUT");
        requireCsrf(request);
        const body = await readJson(request, 16 * 1024);
        const scores = {};
        for (const subject of SUBJECTS) {
            const value = Number(body.scores?.[subject]);
            if (!Number.isFinite(value) || value < 0 || value > 10000) throw new HttpError(400, "Each subject score must be a valid non-negative number.");
            scores[subject] = value;
        }
        const aggregate = Object.values(scores).reduce((sum, value) => sum + value, 0);
        const result = await getResult(parts[2], admin);
        if (["approved", "published"].includes(result.status)) throw new HttpError(409, "Scores cannot be changed after approval.");
        const { error } = await admin.from("results").update({ scores, aggregate, review_notes: String(body.notes || "").slice(0, 5000), updated_at: new Date().toISOString() }).eq("id", parts[2]);
        errorFromDb(error);
        await audit(admin, user.id, "result.scores_corrected", "result", parts[2], { scores });
        return json({ saved: true, aggregate });
    }
    if (collection === "results" && parts.length === 4 && ["review", "approve", "publish"].includes(parts[3])) {
        assertMethod(request, "POST");
        requireCsrf(request);
        const body = await readJson(request, 16 * 1024);
        const transition = { review: "reviewed", approve: "approved", publish: "published" }[parts[3]];
        const result = await updateResultStatus(admin, user, parts[2], transition, String(body.notes || ""));
        return json({ result });
    }

    if (collection === "emails" && parts.length === 3 && parts[2] === "send") {
        assertMethod(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        const body = await readJson(request, 64 * 1024);
        const candidateIds = idList(body.candidateIds, "Candidate selection", 50);
        const manualRecipient = body.recipient ? requireEmail(body.recipient) : null;
        const subject = requireText(body.subject, "Email subject", { max: 200 });
        if (typeof body.html !== "string" || body.html.length > 30000) throw new HttpError(400, "Email body must be no more than 30,000 characters.");
        const html = sanitizeAdminEmailHtml(body.html);
        const text = html.replace(/<\/(p|li|h2|h3|blockquote)>/gi, "\n")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<[^>]*>/g, "")
            .replace(/&nbsp;/gi, " ")
            .trim();
        if (!text) throw new HttpError(400, "Enter an email message.");
        if (!candidateIds.length && !manualRecipient) throw new HttpError(400, "Enter a recipient or select at least one candidate.");

        let candidateRecipients = [];
        if (candidateIds.length) {
            const { data: candidates, error: candidateError } = await admin.from("profiles")
                .select("id,full_name,email")
                .eq("role", "candidate")
                .is("disabled_at", null)
                .in("id", candidateIds);
            errorFromDb(candidateError);
            if ((candidates || []).length !== candidateIds.length) throw new HttpError(404, "One or more selected candidates are unavailable.");
            candidateRecipients = candidates.map((candidate) => ({
                to: requireEmail(candidate.email),
                candidateId: candidate.id,
                candidateName: candidate.full_name
            }));
        }
        const recipients = [...candidateRecipients];
        if (manualRecipient) recipients.push({ to: manualRecipient, candidateId: null, candidateName: "Manual recipient" });
        const uniqueRecipients = [];
        const seenRecipients = new Set();
        for (const recipient of recipients) {
            if (seenRecipients.has(recipient.to)) continue;
            seenRecipients.add(recipient.to);
            uniqueRecipients.push(recipient);
        }
        const bodyPreview = text.slice(0, 1000);
        const results = [];
        for (let index = 0; index < uniqueRecipients.length; index += 2) {
            const batch = uniqueRecipients.slice(index, index + 2);
            const batchResults = await Promise.all(batch.map(async (recipient) => {
                const delivery = await sendEmail({
                    to: recipient.to,
                    candidateId: recipient.candidateId,
                    type: "admin_message",
                    subject,
                    html,
                    text,
                    bodyPreview
                }, admin);
                return {
                    candidateName: recipient.candidateName,
                    recipient: recipient.to,
                    status: delivery.sent ? "sent" : "failed",
                    providerId: delivery.providerId || null,
                    error: delivery.sent ? null : delivery.reason || "Email send failed.",
                    warning: delivery.logUpdated === false ? "The provider accepted the message, but the activity log update failed." : null
                };
            }));
            results.push(...batchResults);
        }
        await audit(admin, user.id, "email.admin_message_sent", "email_log", null, {
            recipientCount: results.length,
            acceptedCount: results.filter((item) => item.status === "sent").length
        });
        return json({ results });
    }

    if (collection === "emails" && parts.length === 2) {
        assertMethod(request, "GET");
        let query = admin.from("email_logs").select("id,candidate_id,result_id,recipient,email_type,subject,body_preview,provider_id,status,error,sent_at,created_at").order("created_at", { ascending: false }).limit(500);
        const status = queryParam(request, "status");
        if (["pending", "sent", "delivered", "failed"].includes(status)) query = query.eq("status", status);
        const { data, error } = await query;
        errorFromDb(error);
        const profiles = await getProfileMap(admin, (data || []).map((item) => item.candidate_id).filter(Boolean));
        const search = queryParam(request, "search").toLowerCase();
        return json({ emails: (data || []).map((item) => ({
            id: item.id,
            candidateName: profiles.get(item.candidate_id)?.full_name || "—",
            recipient: item.recipient,
            emailType: item.email_type,
            subject: item.subject || "",
            bodyPreview: item.body_preview || "",
            sentAt: item.sent_at,
            createdAt: item.created_at,
            status: item.status,
            reference: item.result_id || item.provider_id || "—",
            error: item.error
        })).filter((item) => !search || item.recipient.toLowerCase().includes(search)) });
    }
    if (collection === "emails" && parts.length === 4 && parts[3] === "retry") {
        assertMethod(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        const { data: log, error } = await admin.from("email_logs")
            .select("id,candidate_id,result_id,recipient,email_type,status")
            .eq("id", parts[2])
            .maybeSingle();
        errorFromDb(error);
        if (!log) throw new HttpError(404, "Email delivery record not found.");
        if (log.status !== "failed") throw new HttpError(409, "Only failed email deliveries can be retried.");
        if (!log.result_id || !["admin_result_notice", "result_published"].includes(log.email_type)) {
            throw new HttpError(409, "This email type cannot be retried from the dashboard.");
        }
        const { data: result, error: resultError } = await admin.from("results")
            .select("id,status,candidate_id,attempt_id,available_at")
            .eq("id", log.result_id)
            .single();
        errorFromDb(resultError);
        const { data: candidate, error: candidateError } = await admin.from("profiles")
            .select("id,full_name,email")
            .eq("id", result.candidate_id)
            .single();
        errorFromDb(candidateError);

        let email;
        if (log.email_type === "result_published") {
            if (result.status !== "published") throw new HttpError(409, "Only published-result emails can be retried.");
            const reviewUrl = `${process.env.URL || ""}/review.html`;
            const safeName = htmlEscape(candidate.full_name);
            const safeUrl = htmlEscape(reviewUrl);
            email = {
                to: candidate.email,
                candidateId: candidate.id,
                resultId: result.id,
                type: "result_published",
                subject: "Your SparkEd Pulse 2027 result is available",
                text: `Hello ${candidate.full_name}, your result is published. Sign in to review your result and answers.`,
                html: `<p>Hello ${safeName},</p><p>Your SparkEd Pulse 2027 result has been published.</p><p><a href="${safeUrl}">Sign in to review your result and answers</a></p>`
            };
        } else {
            const recipient = process.env.ADMIN_EMAIL || "admin@example.com";
            const { data: attempt, error: attemptError } = await admin.from("attempts")
                .select("submission_reference")
                .eq("id", result.attempt_id)
                .single();
            errorFromDb(attemptError);
            const adminUrl = `${process.env.URL || ""}/admin.html`;
            email = {
                to: recipient,
                candidateId: candidate.id,
                resultId: result.id,
                type: "admin_result_notice",
                subject: `SparkEd Pulse result awaiting review: ${attempt.submission_reference}`,
                text: `A result is awaiting administrator review. Candidate: ${candidate.full_name}; reference: ${attempt.submission_reference}.`,
                html: `<p>A candidate examination has been submitted and is awaiting review.</p><p>Candidate: ${htmlEscape(candidate.full_name)}<br>Reference: ${htmlEscape(attempt.submission_reference)}</p><p><a href="${htmlEscape(adminUrl)}">Open administrator dashboard</a></p>`
            };
        }
        const delivery = await sendEmail(email, admin);
        if (!delivery.sent) throw new HttpError(502, delivery.reason || "Email retry failed.");
        await audit(admin, user.id, "email.retried", "email_log", log.id);
        return json({ retried: true, providerId: delivery.providerId || null });
    }

    throw new HttpError(404, "Administrator route not found.");
}

export async function handleAdmin(request, parts, admin, user) {
    return adminRoute(request, parts, admin, user);
}
