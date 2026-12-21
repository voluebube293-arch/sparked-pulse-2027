import { randomBytes, randomInt, randomUUID } from "node:crypto";
import {
    HttpError,
    audit,
    attachSessionCookies,
    clearSessionCookies,
    clients,
    createSession,
    enforceSameOrigin,
    errorResponse,
    getSession,
    htmlEscape,
    json,
    rateLimit,
    readJson,
    requireCsrf,
    requireEmail,
    requireRole,
    requireText,
    requireOneOf,
    sendEmail
} from "./lib.js";
import { handleAdmin } from "./admin-routes.js";
import { handleCandidateResults } from "./result-routes.js";
import { handlePortal } from "./portal-routes.js";
import { handleResendWebhook } from "./email-webhook.js";

const subjects = ["english", "biology", "chemistry", "physics"];
const questionTypes = ["multiple_choice", "passage", "image", "diagram", "table", "calculation"];
const publicQuestionColumns = "id,subject,topic,question_type,prompt,instruction,options,passage_id,image_path,image_caption,table_data,marks";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function pathFor(request) {
    const pathname = new URL(request.url).pathname;
    return pathname.replace(/^\/(?:\.netlify\/functions\/api|api)(?=\/|$)/, "") || "/";
}

function routeParts(request) {
    return pathFor(request).split("/").filter(Boolean).map((part) => decodeURIComponent(part));
}

function method(request, expected) {
    if (request.method.toUpperCase() !== expected) throw new HttpError(405, "Method not allowed.");
}

function supabaseError(error, fallback = "The request could not be completed.") {
    if (!error) return;
    if (error.code === "P0001") throw new HttpError(409, error.message || fallback);
    if (error.code === "28000" || error.code === "42501") throw new HttpError(403, error.message || "You do not have permission to perform this action.");
    if (error.code === "22023" || error.code === "22P02") throw new HttpError(400, error.message || fallback);
    if (error.code === "P0002") throw new HttpError(404, error.message || "The requested record was not found.");
    console.error("Supabase operation failed", error);
    throw new HttpError(500, fallback);
}

async function requireUser(request, admin, role) {
    const user = await getSession(request, admin);
    if (role) requireRole(user, role);
    return user;
}

function csrfBootstrap(request) {
    method(request, "GET");
    const cookie = randomBytes(32).toString("base64url");
    const secure = process.env.URL?.startsWith("https://") || (process.env.NODE_ENV === "production" && !process.env.URL?.includes("localhost"));
    const response = json({ ready: true });
    const headers = new Headers(response.headers);
    headers.append("Set-Cookie", `sp_csrf=${encodeURIComponent(cookie)}; Path=/; Max-Age=43200; SameSite=Lax${secure ? "; Secure" : ""}`);
    return new Response(response.body, { status: response.status, headers });
}

async function getAttempt(admin, userId, options = {}) {
    let query = admin.from("attempts").select("*").eq("candidate_id", userId)
        .order("started_at", { ascending: false }).limit(1);
    if (options.examId) query = query.eq("exam_id", options.examId);
    if (options.status) query = query.eq("status", options.status);
    const { data, error } = await query.maybeSingle();
    if (error) supabaseError(error, "Unable to load examination status.");
    return data;
}

async function getCandidateExams(admin, userId) {
    const [published, directAccess, cohortMembership, activeAttemptResult] = await Promise.all([
        admin.from("examinations")
            .select("id,name,description,instructions,starts_at,closes_at,duration_minutes,question_count,subject_question_counts,calculator_allowed,calculator_type,calculator_functions,venue,checkin_required,fullscreen_required,tab_warning_enabled,status")
            .eq("status", "published").order("starts_at", { ascending: true }).limit(500),
        admin.from("examination_candidate_access").select("examination_id").eq("candidate_id", userId),
        admin.from("cohort_members").select("cohort_id").eq("candidate_id", userId),
        getAttempt(admin, userId, { status: "in_progress" })
    ]);
    [published.error, directAccess.error, cohortMembership.error].forEach((error) => {
        if (error) supabaseError(error, "Unable to load examination access.");
    });
    let activeAttempt = activeAttemptResult;
    let finalizedAttempt = null;
    if (activeAttempt && Date.now() >= new Date(activeAttempt.expires_at).getTime()) {
        ({ attempt: finalizedAttempt } = await finalizeAttempt(admin, { id: userId }, activeAttempt, `expired:${activeAttempt.id}`));
        activeAttempt = null;
    }

    const publishedExams = published.data || [];
    const examIds = publishedExams.map((exam) => exam.id);
    const cohortIds = (cohortMembership.data || []).map((item) => item.cohort_id);
    const [cohortAccess, subjects, attempts] = examIds.length
        ? await Promise.all([
            cohortIds.length
                ? admin.from("examination_cohorts").select("examination_id").in("examination_id", examIds).in("cohort_id", cohortIds)
                : Promise.resolve({ data: [], error: null }),
            admin.from("examination_subjects").select("examination_id,subject_code,instructions,time_allocation_minutes,negative_marking").in("examination_id", examIds),
            admin.from("attempts").select("id,exam_id,status,expires_at,started_at,submitted_at,submission_reference")
                .eq("candidate_id", userId).in("exam_id", examIds).order("started_at", { ascending: false })
        ])
        : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
    [cohortAccess.error, subjects.error, attempts.error].forEach((error) => {
        if (error) supabaseError(error, "Unable to load examination access.");
    });
    const eligibleIds = new Set([
        ...(directAccess.data || []).map((item) => item.examination_id),
        ...(cohortAccess.data || []).map((item) => item.examination_id)
    ]);
    const attemptByExam = new Map((attempts.data || []).map((attempt) => [attempt.exam_id, attempt]));
    const subjectByExam = new Map();
    for (const item of subjects.data || []) {
        const values = subjectByExam.get(item.examination_id) || [];
        values.push({
            code: item.subject_code,
            instructions: item.instructions || "",
            timeAllocationMinutes: item.time_allocation_minutes,
            negativeMarking: Number(item.negative_marking || 0)
        });
        subjectByExam.set(item.examination_id, values);
    }
    const now = Date.now();
    return {
        scheduledMode: publishedExams.length > 0,
        activeAttempt: activeAttempt ? {
            id: activeAttempt.id,
            examId: activeAttempt.exam_id,
            status: activeAttempt.status,
            expiresAt: activeAttempt.expires_at
        } : null,
        examinations: publishedExams.filter((exam) => eligibleIds.has(exam.id)).map((exam) => {
            const previousAttempt = attemptByExam.get(exam.id);
            const attempt = finalizedAttempt?.id === previousAttempt?.id ? finalizedAttempt : previousAttempt;
            const starts = new Date(exam.starts_at).getTime();
            const closes = new Date(exam.closes_at).getTime();
            const status = closes <= now ? "completed" : starts <= now ? "active" : "published";
            return {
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
                subjects: (subjectByExam.get(exam.id) || []).map((subject) => subject.code),
                status,
                canStart: !activeAttempt && !attempt && starts <= now && closes > now,
                attemptStatus: attempt?.status || null,
                attemptExpiresAt: attempt?.expires_at || null
            };
        })
    };
}

async function getCandidateCheckin(admin, user, examId) {
    if (!UUID_PATTERN.test(examId)) throw new HttpError(400, "Choose a valid examination.");
    const availability = await getCandidateExams(admin, user.id);
    const exam = availability.examinations.find((item) => item.id === examId);
    if (!exam) throw new HttpError(404, "This examination is not assigned to your candidate account.");

    const [{ data: profile, error: profileError }, { data: credential, error: credentialError }, { data: checkin, error: checkinError }] = await Promise.all([
        admin.from("profiles").select("full_name,email,candidate_number,phone_number,whatsapp_number,whatsapp_updates_consent,phone_number_verified_at,whatsapp_number_verified_at,institution").eq("id", user.id).single(),
        admin.from("examination_access").select("examination_number,status,valid_from,valid_until").eq("examination_id", examId).eq("candidate_id", user.id).maybeSingle(),
        admin.from("examination_checkins").select("acknowledged_instructions_at,confirmed_at").eq("examination_id", examId).eq("candidate_id", user.id).maybeSingle()
    ]);
    if (profileError) supabaseError(profileError, "Unable to load candidate details.");
    if (credentialError) supabaseError(credentialError, "Unable to load examination credentials.");
    if (checkinError) supabaseError(checkinError, "Unable to load check-in status.");
    if (!credential || credential.status === "revoked") throw new HttpError(403, "An active examination credential is required for this examination.");
    const [{ data: subjects, error: subjectsError }, { data: attempt, error: attemptError }] = await Promise.all([
        admin.from("examination_subjects").select("subject_code,instructions,time_allocation_minutes,negative_marking").eq("examination_id", examId),
        admin.from("attempts").select("id,status").eq("candidate_id", user.id).eq("exam_id", examId).order("started_at", { ascending: false }).limit(1).maybeSingle()
    ]);
    if (subjectsError) supabaseError(subjectsError);
    if (attemptError) supabaseError(attemptError);
    return {
        candidate: {
            fullName: profile.full_name,
            email: profile.email,
            candidateNumber: profile.candidate_number,
            phoneNumber: profile.phone_number || "",
            whatsappNumber: profile.whatsapp_number || "",
            whatsappUpdatesConsent: Boolean(profile.whatsapp_updates_consent),
            phoneNumberVerified: Boolean(profile.phone_number_verified_at),
            whatsappNumberVerified: Boolean(profile.whatsapp_number_verified_at),
            institution: profile.institution || ""
        },
        examination: {
            id: exam.id,
            name: exam.name,
            description: exam.description,
            instructions: exam.instructions,
            startsAt: exam.startsAt,
            closesAt: exam.closesAt,
            durationMinutes: exam.durationMinutes,
            questionCount: exam.questionCount,
            subjectQuestionCounts: exam.subjectQuestionCounts,
            calculatorAllowed: exam.calculatorAllowed,
            calculatorType: exam.calculatorType,
            venue: exam.venue,
            checkinRequired: exam.checkinRequired,
            fullscreenRequired: exam.fullscreenRequired,
            tabWarningEnabled: exam.tabWarningEnabled,
            subjects: subjects || []
        },
        examinationNumber: credential.examination_number,
        credentialStatus: credential.status,
        credentialValidFrom: credential.valid_from,
        credentialValidUntil: credential.valid_until,
        checkin: checkin || null,
        attemptStatus: attempt?.status || null
    };
}

async function notifyAdminOfSubmission(admin, attempt, candidate, result) {
    const recipient = process.env.ADMIN_EMAIL || "admin@example.com";
    const detailsUrl = `${process.env.URL || ""}/admin.html`;
    const safeName = htmlEscape(candidate.full_name);
    const safeReference = htmlEscape(attempt.submission_reference);
    const safeUrl = htmlEscape(detailsUrl);
    await sendEmail({
        to: recipient,
        subject: `SparkEd Pulse result awaiting review: ${attempt.submission_reference}`,
        type: "admin_result_notice",
        candidateId: candidate.id,
        resultId: result.id,
        text: `A result is awaiting administrator review. Candidate: ${candidate.full_name}; reference: ${attempt.submission_reference}.`,
        html: `<p>A candidate examination has been submitted and is awaiting review.</p><p>Candidate: ${safeName}<br>Reference: ${safeReference}</p><p><a href="${safeUrl}">Open administrator dashboard</a></p>`
    }, admin);
}

async function finalizeAttempt(admin, user, attempt, idempotencyKey, pendingAnswers = []) {
    const { data, error } = await admin.rpc("submit_exam_attempt", {
        p_candidate_id: user.id,
        p_submission_key: idempotencyKey,
        p_pending_answers: pendingAnswers
    });
    if (error) supabaseError(error, "Unable to submit the examination.");
    const submitted = data;
    if (!submitted?.id) throw new HttpError(500, "The examination submission could not be confirmed.");

    const [{ data: candidate, error: candidateError }, { data: result, error: resultError }] = await Promise.all([
        admin.from("profiles").select("id,full_name,email").eq("id", user.id).single(),
        admin.from("results").select("id,status,aggregate,available_at").eq("attempt_id", submitted.id).single()
    ]);
    if (candidateError) supabaseError(candidateError);
    if (resultError) supabaseError(resultError);

    const { data: previousNotice, error: noticeError } = await admin.from("email_logs")
        .select("id,status")
        .eq("result_id", result.id)
        .eq("email_type", "admin_result_notice")
        .maybeSingle();
    if (noticeError) supabaseError(noticeError);
    if (!previousNotice || previousNotice.status === "failed") await notifyAdminOfSubmission(admin, submitted, candidate, result);
    return { attempt: submitted, candidate, result };
}

async function signedImageUrl(admin, path) {
    if (!path) return null;
    const { data, error } = await admin.storage.from("question-assets").createSignedUrl(path, 3 * 60 * 60);
    if (error) {
        console.error("Unable to sign question image", error.message);
        return null;
    }
    return data.signedUrl;
}

async function handleAuth(request, parts, admin, auth) {
    const action = parts[1];
    if (action === "accept-invite") {
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        await rateLimit(admin, request, "accept-invite", 5, 900);
        const body = await readJson(request, 8 * 1024);
        const accessToken = requireText(body.accessToken, "Invitation token", { min: 20, max: 4096 });
        const password = requireText(body.password, "Password", { min: 10, max: 128 });
        if (password !== body.confirmPassword) throw new HttpError(400, "The passwords do not match.");

        const { data: authData, error: authError } = await auth.auth.getUser(accessToken);
        if (authError || !authData.user?.email) throw new HttpError(401, "This invitation link is invalid or has expired. Request a new invitation.");
        const { data: profile, error: profileError } = await admin.from("profiles")
            .select("id,full_name,email,jamb_year,role,disabled_at")
            .eq("id", authData.user.id)
            .maybeSingle();
        if (profileError) supabaseError(profileError);
        if (!profile || profile.role !== "candidate" || profile.disabled_at) throw new HttpError(403, "This candidate account is unavailable.");

        const { error: passwordError } = await admin.auth.admin.updateUserById(profile.id, { password });
        if (passwordError) throw new HttpError(400, "Unable to set the candidate password. Request a new invitation.");
        const session = await createSession(admin, profile.id, profile.role);
        return attachSessionCookies(json({ user: { id: profile.id, fullName: profile.full_name, email: profile.email, role: profile.role } }), session);
    }

    if (action === "register") {
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        await rateLimit(admin, request, "register", 5, 900);
        const body = await readJson(request, 16 * 1024);
        const fullName = requireText(body.fullName, "Full name", { min: 3, max: 100 });
        const email = requireEmail(body.email);
        const password = requireText(body.password, "Password", { min: 10, max: 128 });
        if (body.jambYear !== 2027 && body.jambYear !== "2027") throw new HttpError(400, "JAMB examination year must be 2027.");
        if (body.confirmPassword && body.confirmPassword !== password) throw new HttpError(400, "The passwords do not match.");

        const { data, error } = await auth.auth.signUp({
            email,
            password,
            options: {
                data: { full_name: fullName, jamb_year: 2027 },
                emailRedirectTo: `${process.env.URL || new URL(request.url).origin}/login.html?registered=1`
            }
        });
        if (error) {
            if (error.status === 429) throw new HttpError(429, "Too many registration attempts. Try again later.");
            if (/already|registered/i.test(error.message)) throw new HttpError(409, "An account with this email address already exists.");
            throw new HttpError(400, error.message || "Unable to create the candidate account.");
        }
        if (!data.user) throw new HttpError(400, "Unable to create the candidate account.");
        return json({ registered: true, requiresEmailConfirmation: !data.session }, 201);
    }

    if (action === "login") {
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        await rateLimit(admin, request, "login", 10, 900);
        const body = await readJson(request, 16 * 1024);
        const email = requireEmail(body.email);
        const password = requireText(body.password, "Password", { min: 1, max: 128 });
        const { data, error } = await auth.auth.signInWithPassword({ email, password });
        if (error || !data.user) throw new HttpError(401, "Email or password is incorrect.");
        const { data: profile, error: profileError } = await admin.from("profiles")
            .select("id,full_name,email,jamb_year,role,disabled_at")
            .eq("id", data.user.id)
            .maybeSingle();
        if (profileError) supabaseError(profileError);
        if (!profile || profile.disabled_at) throw new HttpError(403, "This account is not enabled.");
        const session = await createSession(admin, profile.id, profile.role);
        const response = json({ user: { id: profile.id, fullName: profile.full_name, email: profile.email, role: profile.role } });
        return attachSessionCookies(response, session);
    }

    if (action === "logout") {
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        const user = await requireUser(request, admin);
        await admin.from("app_sessions").delete().eq("session_hash", user.sessionHash);
        return clearSessionCookies(json({ signedOut: true }));
    }

    if (action === "password") {
        method(request, "PUT");
        enforceSameOrigin(request);
        requireCsrf(request);
        const user = await requireUser(request, admin, "candidate");
        await rateLimit(admin, request, "password-change", 5, 900);
        const body = await readJson(request, 8 * 1024);
        const currentPassword = requireText(body.currentPassword, "Current password", { min: 1, max: 128 });
        const newPassword = requireText(body.newPassword, "New password", { min: 10, max: 128 });
        if (newPassword !== body.confirmPassword) throw new HttpError(400, "The new passwords do not match.");
        if (newPassword === currentPassword) throw new HttpError(400, "Choose a new password that is different from your current password.");
        const { data: verified, error: verifyError } = await auth.auth.signInWithPassword({ email: user.email, password: currentPassword });
        if (verifyError || verified.user?.id !== user.id) throw new HttpError(401, "Your current password is incorrect.");
        const { error: updateError } = await admin.auth.admin.updateUserById(user.id, { password: newPassword });
        if (updateError) throw new HttpError(400, "Unable to update your password. Try a different password.");
        await admin.from("app_sessions").delete().eq("user_id", user.id).neq("session_hash", user.sessionHash);
        await audit(admin, user.id, "candidate.password_changed", "profile", user.id);
        return json({ updated: true });
    }

    if (action === "sessions") {
        method(request, "DELETE");
        enforceSameOrigin(request);
        requireCsrf(request);
        const user = await requireUser(request, admin, "candidate");
        const { error } = await admin.from("app_sessions").delete().eq("user_id", user.id).neq("session_hash", user.sessionHash);
        if (error) supabaseError(error, "Unable to sign out other sessions.");
        await audit(admin, user.id, "candidate.sessions_revoked", "profile", user.id);
        return json({ revoked: true });
    }

    if (action === "me") {
        method(request, "GET");
        const user = await requireUser(request, admin);
        return json({ user: { id: user.id, fullName: user.full_name, email: user.email, jambYear: user.jamb_year, role: user.role } });
    }
    if (action === "profile") {
        const user = await requireUser(request, admin, "candidate");
        if (request.method === "GET") {
            const { data: profile, error } = await admin.from("profiles")
                .select("full_name,email,candidate_number,phone_number,whatsapp_number,whatsapp_updates_consent,phone_number_verified_at,whatsapp_number_verified_at,institution")
                .eq("id", user.id).single();
            if (error) supabaseError(error);
            return json({ profile: {
                fullName: profile.full_name,
                email: profile.email,
                candidateNumber: profile.candidate_number,
                phoneNumber: profile.phone_number || "",
                whatsappNumber: profile.whatsapp_number || "",
                whatsappUpdatesConsent: Boolean(profile.whatsapp_updates_consent),
                phoneNumberVerified: Boolean(profile.phone_number_verified_at),
                whatsappNumberVerified: Boolean(profile.whatsapp_number_verified_at),
                institution: profile.institution || ""
            } });
        }
        method(request, "PUT");
        enforceSameOrigin(request);
        requireCsrf(request);
        const body = await readJson(request, 8 * 1024);
        const phoneNumber = typeof body.phoneNumber === "string" ? body.phoneNumber.trim() : "";
        const whatsappNumber = typeof body.whatsappNumber === "string" ? body.whatsappNumber.trim() : "";
        const institution = typeof body.institution === "string" ? body.institution.trim() : "";
        if (phoneNumber && !/^\+?[0-9\s().-]{7,20}$/.test(phoneNumber)) throw new HttpError(400, "Enter a valid primary phone number.");
        if (whatsappNumber && !/^\+?[0-9\s().-]{7,20}$/.test(whatsappNumber)) throw new HttpError(400, "Enter a valid WhatsApp number or leave it blank.");
        if (institution.length > 160) throw new HttpError(400, "Institution name must be 160 characters or fewer.");
        const consent = Boolean(body.whatsappUpdatesConsent) && Boolean(whatsappNumber);
        const { data: currentProfile, error: currentProfileError } = await admin.from("profiles")
            .select("phone_number,whatsapp_number,phone_number_verified_at,whatsapp_number_verified_at").eq("id", user.id).single();
        if (currentProfileError) supabaseError(currentProfileError);
        const updates = {
            phone_number: phoneNumber,
            whatsapp_number: whatsappNumber,
            whatsapp_updates_consent: consent,
            whatsapp_consent_updated_at: new Date().toISOString(),
            institution,
            updated_at: new Date().toISOString()
        };
        if (phoneNumber !== currentProfile.phone_number) updates.phone_number_verified_at = null;
        if (whatsappNumber !== currentProfile.whatsapp_number) updates.whatsapp_number_verified_at = null;
        const { error } = await admin.from("profiles").update(updates).eq("id", user.id).eq("role", "candidate");
        if (error) supabaseError(error, "Unable to save candidate contact information.");
        await audit(admin, user.id, "candidate.contact_updated", "profile", user.id, { whatsappConsent: consent });
        return json({
            saved: true,
            whatsappUpdatesConsent: consent,
            phoneNumberVerified: phoneNumber === currentProfile.phone_number && Boolean(currentProfile.phone_number_verified_at),
            whatsappNumberVerified: whatsappNumber === currentProfile.whatsapp_number && Boolean(currentProfile.whatsapp_number_verified_at)
        });
    }
    throw new HttpError(404, "Authentication route not found.");
}

async function handleExam(request, parts, admin) {
    const action = parts[1];
    const user = await requireUser(request, admin, "candidate");

    if (action === "available") {
        method(request, "GET");
        return json(await getCandidateExams(admin, user.id));
    }

    if (action === "checkin") {
        const examId = new URL(request.url).searchParams.get("examId") || "";
        if (request.method === "GET") {
            method(request, "GET");
            return json(await getCandidateCheckin(admin, user, examId));
        }
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        await rateLimit(admin, request, "exam-checkin", 8, 900);
        const body = await readJson(request, 8 * 1024);
        if (body.examId !== examId || body.acknowledgeInstructions !== true) {
            throw new HttpError(400, "Review the examination details and acknowledge the instructions before continuing.");
        }
        const details = await getCandidateCheckin(admin, user, examId);
        if (details.examination.checkinRequired && !details.candidate.phoneNumber) {
            throw new HttpError(409, "Add your primary phone number to your candidate profile before completing examination check-in.");
        }
        if (details.examination.checkinRequired && details.credentialStatus !== "issued") {
            throw new HttpError(409, "Check-in requires an unused, active examination credential.");
        }
        if (details.attemptStatus) throw new HttpError(409, "This examination attempt has already started or been submitted.");
        const now = new Date().toISOString();
        const { error } = await admin.from("examination_checkins").upsert({
            examination_id: examId,
            candidate_id: user.id,
            acknowledged_instructions_at: now,
            confirmed_at: now,
            updated_at: now
        }, { onConflict: "examination_id,candidate_id" });
        if (error) supabaseError(error, "Unable to confirm examination check-in.");
        const { error: eventError } = await admin.from("examination_security_events").insert({
            examination_id: examId,
            candidate_id: user.id,
            event_type: "checkin_confirmed",
            details: { instructionsAcknowledged: true }
        });
        if (eventError) supabaseError(eventError, "Unable to record examination check-in.");
        await audit(admin, user.id, "exam.checkin_confirmed", "examination", examId);
        return json({ checkedIn: true, confirmedAt: now });
    }

    if (action === "checkin-report") {
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        const body = await readJson(request, 4 * 1024);
        if (typeof body.examId !== "string" || !UUID_PATTERN.test(body.examId)) throw new HttpError(400, "Choose a valid examination.");
        const message = requireText(body.message, "Correction details", { min: 5, max: 1000 });
        await getCandidateCheckin(admin, user, body.examId);
        const { error } = await admin.from("examination_security_events").insert({
            examination_id: body.examId,
            candidate_id: user.id,
            event_type: "details_reported",
            details: { message }
        });
        if (error) supabaseError(error, "Unable to report a candidate detail correction.");
        await audit(admin, user.id, "exam.checkin_details_reported", "examination", body.examId);
        return json({ reported: true });
    }

    if (action === "security-event") {
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        await rateLimit(admin, request, "exam-security-event", 30, 900);
        const body = await readJson(request, 4 * 1024);
        const eventType = requireOneOf(body.eventType, ["tab_hidden", "fullscreen_exit"], "event type");
        if (typeof body.examId !== "string" || !UUID_PATTERN.test(body.examId)) throw new HttpError(400, "Invalid examination selection.");
        const attempt = await getAttempt(admin, user.id, { examId: body.examId, status: "in_progress" });
        if (!attempt) throw new HttpError(404, "No active examination session was found.");
        const { error } = await admin.from("examination_security_events").insert({
            examination_id: body.examId,
            candidate_id: user.id,
            event_type: eventType,
            details: {}
        });
        if (error) supabaseError(error, "Unable to record examination session activity.");
        return json({ recorded: true });
    }

    if (action === "status") {
        method(request, "GET");
        const examId = new URL(request.url).searchParams.get("examId") || null;
        if (examId && !UUID_PATTERN.test(examId)) throw new HttpError(400, "Invalid examination selection.");
        let attempt = await getAttempt(admin, user.id, { examId });
        if (attempt?.status === "in_progress" && Date.now() >= new Date(attempt.expires_at).getTime()) {
            ({ attempt } = await finalizeAttempt(admin, user, attempt, `expired:${attempt.id}`));
        }
        return json({ attempt: attempt ? { id: attempt.id, examId: attempt.exam_id, status: attempt.status, expiresAt: attempt.expires_at, startedAt: attempt.started_at, submittedAt: attempt.submitted_at, submissionReference: attempt.submission_reference } : null });
    }

    if (action === "start") {
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        await rateLimit(admin, request, "exam-start", 5, 900);
        const body = await readJson(request, 16 * 1024);
        const pin = requireText(body.pin, "Examination PIN", { min: 8, max: 32 });
        let attempt;
        let error;
        if (body.examId) {
            if (typeof body.examId !== "string" || !UUID_PATTERN.test(body.examId)) throw new HttpError(400, "Choose a valid examination.");
            const details = await getCandidateCheckin(admin, user, body.examId);
            if (details.examination.checkinRequired && !details.checkin?.acknowledged_instructions_at) {
                throw new HttpError(409, "Complete candidate check-in and acknowledge the examination instructions before starting.");
            }
            const examNumber = requireText(body.examinationNumber, "Examination number", { min: 8, max: 32 }).toUpperCase();
            if (!/^SP\d{2}-[A-F0-9]{10}$/.test(examNumber) || !/^([0-9]{8}|[A-F0-9]{16})$/.test(pin.toUpperCase())) {
                throw new HttpError(400, "Enter the examination number and PIN shown on your access message.");
            }
            ({ data: attempt, error } = await admin.rpc("start_scheduled_exam_attempt", {
                p_candidate_id: user.id,
                p_exam_id: body.examId,
                p_exam_number: examNumber,
                p_pin: pin.toUpperCase()
            }));
        } else {
            if (!/^\d{8}$/.test(pin)) throw new HttpError(400, "The legacy examination PIN must contain eight digits.");
            const activeAttempt = await getAttempt(admin, user.id, { status: "in_progress" });
            if (activeAttempt?.exam_id) throw new HttpError(409, "Resume your active scheduled examination.");
            const [scheduled, previousScheduledAttempt] = await Promise.all([
                admin.from("examinations").select("id", { count: "exact", head: true }).eq("status", "published"),
                admin.from("attempts").select("id", { count: "exact", head: true }).eq("candidate_id", user.id).not("exam_id", "is", null)
            ]);
            if (scheduled.error) supabaseError(scheduled.error);
            if (previousScheduledAttempt.error) supabaseError(previousScheduledAttempt.error);
            if (!activeAttempt && ((scheduled.count || 0) > 0 || (previousScheduledAttempt.count || 0) > 0)) {
                throw new HttpError(409, "Select an examination from your candidate portal before starting.");
            }
            ({ data: attempt, error } = await admin.rpc("start_exam_attempt", { p_candidate_id: user.id, p_pin: pin }));
        }
        if (error) {
            if (body.examId) {
                const { error: eventError } = await admin.from("examination_security_events").insert({
                    examination_id: body.examId,
                    candidate_id: user.id,
                    event_type: "authentication_failure",
                    details: { errorCode: error.code || "unknown" }
                });
                if (eventError) supabaseError(eventError, "Examination credentials were rejected, and the security event could not be recorded.");
            }
            supabaseError(error, "Unable to start the examination.");
        }
        if (attempt.status === "submitted") throw new HttpError(409, "This examination attempt has already been submitted.", { status: "submitted" });
        if (body.examId) {
            const { error: eventError } = await admin.from("examination_security_events").insert({
                examination_id: body.examId,
                candidate_id: user.id,
                event_type: "exam_started",
                details: { attemptId: attempt.id }
            });
            if (eventError) supabaseError(eventError, "The attempt started, but its security event could not be recorded.");
        }
        return json({ attempt: { id: attempt.id, examId: attempt.exam_id, status: attempt.status, expiresAt: attempt.expires_at }, serverNow: new Date().toISOString() }, 201);
    }

    if (action === "current") {
        method(request, "GET");
        const examId = new URL(request.url).searchParams.get("examId") || null;
        if (examId && !UUID_PATTERN.test(examId)) throw new HttpError(400, "Invalid examination selection.");
        let attempt = await getAttempt(admin, user.id, { examId, status: "in_progress" });
        if (!attempt) throw new HttpError(404, "No active examination attempt was found.");
        if (attempt.status === "submitted") throw new HttpError(409, "This examination has already been submitted.", { status: "submitted" });
        if (Date.now() >= new Date(attempt.expires_at).getTime()) {
            ({ attempt } = await finalizeAttempt(admin, user, attempt, `expired:${attempt.id}`));
            throw new HttpError(409, "The examination time has ended.", { status: "submitted" });
        }
        const { data: attemptQuestions, error: attemptQuestionsError } = await admin.from("attempt_questions")
            .select("question_id,position,question_snapshot,presented_options")
            .eq("attempt_id", attempt.id)
            .order("position");
        if (attemptQuestionsError) supabaseError(attemptQuestionsError);
        const { data: answers, error: answersError } = await admin.from("saved_answers")
            .select("question_id,answer,marked_for_review")
            .eq("attempt_id", attempt.id);
        if (answersError) supabaseError(answersError);
        let examination = null;
        if (attempt.exam_id) {
            const [{ data: exam, error: examError }, { data: examSubjects, error: examSubjectsError }] = await Promise.all([
                admin.from("examinations").select("name,instructions,calculator_allowed,calculator_type,calculator_functions,fullscreen_required,tab_warning_enabled").eq("id", attempt.exam_id).maybeSingle(),
                admin.from("examination_subjects").select("subject_code,instructions,time_allocation_minutes,negative_marking").eq("examination_id", attempt.exam_id)
            ]);
            if (examError) supabaseError(examError);
            if (examSubjectsError) supabaseError(examSubjectsError);
            examination = exam ? {
                name: exam.name,
                instructions: exam.instructions || "",
                calculator: {
                    allowed: Boolean(exam.calculator_allowed),
                    type: exam.calculator_type,
                    functions: exam.calculator_functions || []
                },
                fullscreenRequired: Boolean(exam.fullscreen_required),
                tabWarningEnabled: exam.tab_warning_enabled !== false,
                subjects: Object.fromEntries((examSubjects || []).map((item) => [item.subject_code, {
                    instructions: item.instructions || "",
                    timeAllocationMinutes: item.time_allocation_minutes,
                    negativeMarking: Number(item.negative_marking || 0)
                }]))
            } : null;
        }
        const questionIds = (attemptQuestions || []).map((item) => item.question_id);
        const { data: metadata, error: metadataError } = questionIds.length
            ? await admin.from("questions").select("id,question_number,passage_id").in("id", questionIds)
            : { data: [], error: null };
        if (metadataError) supabaseError(metadataError);
        const passageIds = [...new Set((metadata || []).map((item) => item.passage_id).filter(Boolean))];
        const { data: passages, error: passagesError } = passageIds.length
            ? await admin.from("passages").select("id,instructions").in("id", passageIds)
            : { data: [], error: null };
        if (passagesError) supabaseError(passagesError);
        const questionMetadata = new Map((metadata || []).map((item) => [item.id, item]));
        const passageInstructions = new Map((passages || []).map((item) => [item.id, item.instructions || ""]));
        const orderedQuestions = [];
        for (const item of attemptQuestions || []) {
            const snapshot = item.question_snapshot;
            if (!snapshot) continue;
            orderedQuestions.push({
                id: item.question_id,
                subject: snapshot.subject,
                topic: snapshot.topic,
                type: snapshot.type,
                questionNumber: questionMetadata.get(item.question_id)?.question_number || null,
                prompt: snapshot.prompt,
                instruction: snapshot.instruction,
                options: item.presented_options,
                passage: snapshot.passage,
                passageInstruction: passageInstructions.get(questionMetadata.get(item.question_id)?.passage_id) || "",
                imageUrl: await signedImageUrl(admin, snapshot.imagePath),
                imageCaption: snapshot.imageCaption,
                tableData: snapshot.tableData
            });
        }
        const answerMap = Object.fromEntries((answers || []).filter((item) => item.answer).map((item) => [item.question_id, item.answer]));
        const markedQuestionIds = (answers || []).filter((item) => item.marked_for_review).map((item) => item.question_id);
        return json({
            attempt: { id: attempt.id, examId: attempt.exam_id, status: attempt.status, expiresAt: attempt.expires_at, startedAt: attempt.started_at },
            serverNow: new Date().toISOString(),
            candidate: { fullName: user.full_name },
            examination,
            questions: orderedQuestions,
            answers: answerMap,
            markedQuestionIds
        });
    }

    if (action === "answer") {
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        const body = await readJson(request, 16 * 1024);
        const questionId = requireText(body.questionId, "Question", { max: 64 });
        const answer = body.answer === null ? null : requireOneOf(body.answer, ["A", "B", "C", "D"], "answer");
        const { error } = await admin.rpc("save_exam_answer", {
            p_candidate_id: user.id,
            p_question_id: questionId,
            p_answer: answer,
            p_marked: Boolean(body.markedForReview)
        });
        if (error) supabaseError(error, "Unable to save this answer.");
        return json({ saved: true });
    }

    if (action === "submit") {
        method(request, "POST");
        enforceSameOrigin(request);
        requireCsrf(request);
        await rateLimit(admin, request, "exam-submit", 10, 900);
        const body = await readJson(request, 128 * 1024);
        const idempotencyKey = requireText(body.idempotencyKey, "Submission key", { min: 8, max: 100 });
        const pendingAnswers = Array.isArray(body.pendingAnswers) ? body.pendingAnswers.slice(0, 1000) : [];
        const attempt = await getAttempt(admin, user.id, { status: "in_progress" });
        if (!attempt) {
            // Idempotent retry: the attempt was already submitted (for example the
            // confirmation response was lost). Return the recorded submission instead
            // of an error so the candidate is not stranded on the examination page.
            const { data: prior, error: priorError } = await admin.from("attempts")
                .select("id,exam_id,status,submission_reference,submitted_at,submission_key")
                .eq("candidate_id", user.id)
                .eq("status", "submitted")
                .order("submitted_at", { ascending: false })
                .limit(1)
                .maybeSingle();
            if (priorError) supabaseError(priorError);
            if (prior) {
                return json({ submitted: true, status: prior.status, submissionReference: prior.submission_reference, submittedAt: prior.submitted_at, alreadySubmitted: true }, 200);
            }
            throw new HttpError(404, "No examination attempt was found.");
        }
        const completed = await finalizeAttempt(admin, user, attempt, idempotencyKey, pendingAnswers);
        if (attempt.exam_id) {
            const { error: eventError } = await admin.from("examination_security_events").insert({
                examination_id: attempt.exam_id,
                candidate_id: user.id,
                event_type: "exam_submitted",
                details: { attemptId: attempt.id }
            });
            if (eventError) supabaseError(eventError, "The examination was submitted, but its security event could not be recorded.");
        }
        return json({ submitted: true, status: completed.attempt.status, submissionReference: completed.attempt.submission_reference, submittedAt: completed.attempt.submitted_at }, 200);
    }

    if (action === "submission") {
        method(request, "GET");
        const examId = new URL(request.url).searchParams.get("examId") || null;
        if (examId && !UUID_PATTERN.test(examId)) throw new HttpError(400, "Invalid examination selection.");
        const attempt = await getAttempt(admin, user.id, { examId });
        if (!attempt || attempt.status !== "submitted") throw new HttpError(404, "No submitted examination was found.");
        const { data: result, error } = await admin.from("results").select("status,available_at,published_at").eq("attempt_id", attempt.id).single();
        if (error) supabaseError(error);
        return json({
            submissionReference: attempt.submission_reference,
            email: user.email,
            resultAvailableAt: result.available_at,
            reviewAvailable: result.status === "published" && Boolean(result.published_at)
        });
    }

    throw new HttpError(404, "Examination route not found.");
}

function secure(response) {
    const headers = new Headers(response.headers);
    headers.set("X-Frame-Options", "DENY");
    headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default async function handler(request) {
    try {
        if (request.method === "OPTIONS") return secure(new Response(null, { status: 204, headers: { Allow: "GET,POST,PUT,DELETE,OPTIONS" } }));
        const parts = routeParts(request);
        const isWrite = !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase());
        if (isWrite && parts[0] !== "webhooks") enforceSameOrigin(request);
        if (parts[0] === "auth" && parts[1] === "csrf") return secure(csrfBootstrap(request));
        const { admin, auth } = clients();
        let response;

        if (parts[0] === "webhooks" && parts[1] === "resend") response = await handleResendWebhook(request, admin);
        else if (parts[0] === "auth") response = await handleAuth(request, parts, admin, auth);
        else if (parts[0] === "exam") response = await handleExam(request, parts, admin);
        else if (parts[0] === "portal") {
            const user = await requireUser(request, admin, "candidate");
            response = await handlePortal(request, parts, admin, user, { getCandidateExams });
        } else if (parts[0] === "results") {
            const user = await requireUser(request, admin, "candidate");
            response = await handleCandidateResults(request, parts, admin, user);
        } else if (parts[0] === "admin") {
            const user = await requireUser(request, admin, "admin");
            response = await handleAdmin(request, parts, admin, user);
        } else {
            throw new HttpError(404, "API route not found.");
        }
        return secure(response);
    } catch (error) {
        return secure(errorResponse(error));
    }
}
