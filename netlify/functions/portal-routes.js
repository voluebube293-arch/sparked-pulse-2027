import { HttpError, json, requireRole } from "./lib.js";

const SUBJECT_CODES = ["english", "biology", "chemistry", "physics"];
const SUBJECT_NAMES = { english: "English Language", biology: "Biology", chemistry: "Chemistry", physics: "Physics" };
const RESULT_LABELS = {
    pending: "Awaiting review",
    reviewed: "Under review",
    approved: "Approved; awaiting publication",
    published: "Published"
};
const MAX_ATTEMPTS = 100;
const MAX_PUBLISHED_BREAKDOWNS = 25;

function fail(error, message) {
    if (!error) return;
    console.error("Candidate portal query failed", error);
    throw new HttpError(500, message);
}

function round(value, digits = 1) {
    const factor = 10 ** digits;
    return Math.round(Number(value || 0) * factor) / factor;
}

function percentage(score, max) {
    return max > 0 ? round((Number(score || 0) / max) * 100) : null;
}

async function optionalQuery(promise) {
    // Tables introduced by later migrations may not exist on every project.
    // The portal should still load with the information that is available.
    const { data, error } = await promise;
    if (error) {
        console.warn("Optional candidate portal query skipped", error.code || error.message);
        return [];
    }
    return data || [];
}

async function loadBreakdowns(admin, publishedResults) {
    const breakdowns = new Map();
    await Promise.all(publishedResults.slice(0, MAX_PUBLISHED_BREAKDOWNS).map(async (result) => {
        const { data, error } = await admin.from("result_answers")
            .select("is_correct,selected_answer,marks,subject:question_snapshot->>subject,topic:question_snapshot->>topic")
            .eq("result_id", result.id)
            .limit(1000);
        if (error) {
            console.warn("Result breakdown unavailable", error.code || error.message);
            return;
        }
        breakdowns.set(result.id, data || []);
    }));
    return breakdowns;
}

function summariseResult(result, answers) {
    if (!result) return null;
    const published = result.status === "published" && Boolean(result.published_at);
    const summary = {
        id: result.id,
        status: published ? "published" : result.status,
        label: published ? RESULT_LABELS.published : (RESULT_LABELS[result.status] || "Awaiting review"),
        published,
        availableAt: result.available_at,
        publishedAt: published ? result.published_at : null
    };
    if (!published) return summary;

    const scores = result.scores || {};
    const subjectTotals = new Map();
    for (const answer of answers || []) {
        const code = answer.subject;
        if (!code) continue;
        const entry = subjectTotals.get(code) || { maxMarks: 0, correct: 0, answered: 0, total: 0 };
        entry.maxMarks += Number(answer.marks || 0);
        entry.total += 1;
        if (answer.selected_answer) entry.answered += 1;
        if (answer.is_correct) entry.correct += 1;
        subjectTotals.set(code, entry);
    }
    const subjectCodes = subjectTotals.size
        ? SUBJECT_CODES.filter((code) => subjectTotals.has(code))
        : SUBJECT_CODES.filter((code) => Number(scores[code] || 0) > 0);
    const subjects = subjectCodes.map((code) => {
        const totals = subjectTotals.get(code) || { maxMarks: 0, correct: 0, answered: 0, total: 0 };
        return {
            code,
            name: SUBJECT_NAMES[code] || code,
            score: round(scores[code], 2),
            maxMarks: round(totals.maxMarks, 2),
            correct: totals.correct,
            answered: totals.answered,
            total: totals.total,
            percentage: percentage(scores[code], totals.maxMarks)
        };
    });
    const maxAggregate = subjects.reduce((sum, subject) => sum + subject.maxMarks, 0);
    return {
        ...summary,
        aggregate: round(result.aggregate, 2),
        maxAggregate: round(maxAggregate, 2),
        percentage: percentage(result.aggregate, maxAggregate),
        subjects
    };
}

function buildProgress(history, breakdowns) {
    const published = history.filter((item) => item.result?.published)
        .sort((a, b) => new Date(a.result.publishedAt) - new Date(b.result.publishedAt));
    const subjects = SUBJECT_CODES.map((code) => {
        const entries = published.flatMap((item) => item.result.subjects.filter((subject) => subject.code === code && subject.maxMarks > 0)
            .map((subject) => ({ ...subject, examName: item.examName, publishedAt: item.result.publishedAt })));
        if (!entries.length) return { code, name: SUBJECT_NAMES[code], attempts: 0, averagePercentage: null, bestPercentage: null, latestPercentage: null, previousPercentage: null, correct: 0, total: 0 };
        const correct = entries.reduce((sum, entry) => sum + entry.correct, 0);
        const total = entries.reduce((sum, entry) => sum + entry.total, 0);
        return {
            code,
            name: SUBJECT_NAMES[code],
            attempts: entries.length,
            averagePercentage: round(entries.reduce((sum, entry) => sum + (entry.percentage || 0), 0) / entries.length),
            bestPercentage: Math.max(...entries.map((entry) => entry.percentage || 0)),
            latestPercentage: entries.at(-1).percentage,
            previousPercentage: entries.length > 1 ? entries.at(-2).percentage : null,
            correct,
            total
        };
    });

    const topics = new Map();
    for (const item of published) {
        for (const answer of breakdowns.get(item.result.id) || []) {
            if (!answer.topic || !answer.subject) continue;
            const key = `${answer.subject}::${answer.topic}`;
            const entry = topics.get(key) || { subject: answer.subject, subjectName: SUBJECT_NAMES[answer.subject] || answer.subject, topic: answer.topic, correct: 0, total: 0 };
            entry.total += 1;
            if (answer.is_correct) entry.correct += 1;
            topics.set(key, entry);
        }
    }
    const topicList = [...topics.values()].map((entry) => ({ ...entry, accuracy: percentage(entry.correct, entry.total) }));
    const focusTopics = topicList.filter((entry) => entry.correct < entry.total)
        .sort((a, b) => (a.accuracy - b.accuracy) || ((b.total - b.correct) - (a.total - a.correct)))
        .slice(0, 8);
    const strongTopics = topicList.filter((entry) => entry.total >= 2 && entry.accuracy >= 75)
        .sort((a, b) => b.accuracy - a.accuracy || b.total - a.total)
        .slice(0, 6);

    const percentages = published.map((item) => item.result.percentage).filter((value) => value !== null);
    return {
        publishedResults: published.length,
        submittedAttempts: history.filter((item) => item.status === "submitted").length,
        averagePercentage: percentages.length ? round(percentages.reduce((sum, value) => sum + value, 0) / percentages.length) : null,
        bestPercentage: percentages.length ? Math.max(...percentages) : null,
        trend: published.map((item) => ({
            attemptId: item.attemptId,
            examName: item.examName,
            publishedAt: item.result.publishedAt,
            aggregate: item.result.aggregate,
            maxAggregate: item.result.maxAggregate,
            percentage: item.result.percentage
        })),
        subjects,
        focusTopics,
        strongTopics
    };
}

function buildNotifications({ profile, availability, history, checkedInExamIds }) {
    const notifications = [];
    const now = Date.now();
    const soon = 7 * 24 * 60 * 60 * 1000;

    if (availability.activeAttempt) {
        const exam = availability.examinations.find((item) => item.id === availability.activeAttempt.examId);
        notifications.push({
            id: `attempt-active:${availability.activeAttempt.id}`,
            type: "action",
            title: "Examination in progress",
            message: `${exam?.name || "Your examination"} is in progress. Resume it before the timer ends.`,
            at: new Date().toISOString(),
            expiresAt: availability.activeAttempt.expiresAt,
            action: { label: "Resume examination", href: availability.activeAttempt.examId ? `exam.html?examId=${encodeURIComponent(availability.activeAttempt.examId)}` : "exam.html" }
        });
    }

    for (const exam of availability.examinations) {
        if (exam.attemptStatus) continue;
        const starts = new Date(exam.startsAt).getTime();
        const closes = new Date(exam.closesAt).getTime();
        if (exam.canStart) {
            notifications.push({
                id: `exam-open:${exam.id}`,
                type: "exam",
                title: "Examination open",
                message: `${exam.name} is open now. Review the instructions and enter your PIN before it closes.`,
                at: exam.startsAt,
                closesAt: exam.closesAt,
                action: { label: "View examination", view: "exams", examId: exam.id }
            });
        } else if (starts > now) {
            notifications.push({
                id: `exam-assigned:${exam.id}`,
                type: "exam",
                title: starts - now <= soon ? "Examination coming up" : "New examination assigned",
                message: `${exam.name} has been scheduled for you.`,
                at: exam.startsAt,
                startsAt: exam.startsAt,
                action: { label: "View examination", view: "exams", examId: exam.id }
            });
        }
        if (exam.checkinRequired && closes > now && !checkedInExamIds.has(exam.id)) {
            notifications.push({
                id: `checkin-required:${exam.id}`,
                type: "action",
                title: "Check-in required",
                message: `Review your admission slip and check in for ${exam.name} before entering your PIN.`,
                at: exam.startsAt,
                action: { label: "Open check-in", href: `instructions.html?examId=${encodeURIComponent(exam.id)}` }
            });
        }
    }

    for (const item of history) {
        if (item.status !== "submitted" || !item.result) continue;
        if (item.result.published) {
            notifications.push({
                id: `result-published:${item.result.id}`,
                type: "result",
                title: "Result published",
                message: `Your result for ${item.examName} has been published.`,
                at: item.result.publishedAt,
                action: { label: "View result", view: "results", attemptId: item.attemptId }
            });
        } else {
            notifications.push({
                id: `result-pending:${item.result.id}:${item.result.status}`,
                type: "info",
                title: "Submission received",
                message: `${item.examName} was submitted (reference ${item.submissionReference || "pending"}). Result status: ${item.result.label}.`,
                at: item.submittedAt,
                availableAt: item.result.availableAt,
                action: { label: "View history", view: "history", attemptId: item.attemptId }
            });
        }
    }

    if (!profile.phoneNumber) {
        notifications.push({
            id: "profile-phone-missing",
            type: "action",
            title: "Complete your profile",
            message: "Add your primary phone number. Some examinations require it before check-in.",
            at: profile.createdAt || new Date().toISOString(),
            action: { label: "Update profile", view: "profile" }
        });
    }

    notifications.push({
        id: "welcome",
        type: "info",
        title: "Welcome to SparkEd Pulse™",
        message: "Your student dashboard brings together your examinations, results, progress and study resources.",
        at: profile.createdAt || new Date().toISOString(),
        action: { label: "Browse study resources", view: "resources" }
    });

    return notifications.sort((a, b) => new Date(b.at) - new Date(a.at));
}

export async function handlePortal(request, parts, admin, user, { getCandidateExams }) {
    requireRole(user, "candidate");
    if (request.method.toUpperCase() !== "GET" || parts.length !== 2 || parts[1] !== "summary") {
        throw new HttpError(404, "Portal route not found.");
    }

    const [{ data: profileRow, error: profileError }, { data: attempts, error: attemptsError }, { data: results, error: resultsError }] = await Promise.all([
        admin.from("profiles").select("full_name,email,jamb_year,candidate_number,phone_number,whatsapp_number,institution,phone_number_verified_at,created_at").eq("id", user.id).single(),
        admin.from("attempts").select("id,exam_id,status,started_at,expires_at,submitted_at,submission_reference")
            .eq("candidate_id", user.id).order("started_at", { ascending: false }).limit(MAX_ATTEMPTS),
        admin.from("results").select("id,attempt_id,status,scores,aggregate,available_at,published_at").eq("candidate_id", user.id).limit(MAX_ATTEMPTS)
    ]);
    fail(profileError, "Unable to load your candidate profile.");
    fail(attemptsError, "Unable to load your examination history.");
    fail(resultsError, "Unable to load your results.");

    let availability = { scheduledMode: false, activeAttempt: null, examinations: [] };
    let availabilityError = null;
    try {
        availability = await getCandidateExams(admin, user.id);
    } catch (error) {
        availabilityError = error instanceof HttpError ? error.message : "Unable to load available examinations.";
    }

    const examIds = [...new Set((attempts || []).map((attempt) => attempt.exam_id).filter(Boolean))];
    const assignedIds = availability.examinations.map((exam) => exam.id);
    const [examRows, checkins] = await Promise.all([
        examIds.length ? optionalQuery(admin.from("examinations").select("id,name,duration_minutes").in("id", examIds)) : [],
        assignedIds.length ? optionalQuery(admin.from("examination_checkins").select("examination_id,acknowledged_instructions_at").eq("candidate_id", user.id).in("examination_id", assignedIds)) : []
    ]);
    const examNames = new Map(examRows.map((exam) => [exam.id, exam]));
    const resultByAttempt = new Map((results || []).map((result) => [result.attempt_id, result]));
    const publishedResults = (results || []).filter((result) => result.status === "published" && result.published_at)
        .sort((a, b) => new Date(b.published_at) - new Date(a.published_at));
    const breakdowns = await loadBreakdowns(admin, publishedResults);

    const history = (attempts || []).map((attempt) => {
        const exam = attempt.exam_id ? examNames.get(attempt.exam_id) : null;
        const result = resultByAttempt.get(attempt.id);
        const expired = attempt.status === "in_progress" && new Date(attempt.expires_at).getTime() <= Date.now();
        return {
            attemptId: attempt.id,
            examId: attempt.exam_id || null,
            examName: exam?.name || (attempt.exam_id ? "Scheduled examination" : "SparkEd Pulse™ CBT examination"),
            durationMinutes: exam?.duration_minutes || null,
            status: attempt.status,
            expired,
            startedAt: attempt.started_at,
            expiresAt: attempt.expires_at,
            submittedAt: attempt.submitted_at,
            submissionReference: attempt.submission_reference,
            result: summariseResult(result, result ? breakdowns.get(result.id) : null)
        };
    });

    const profile = {
        fullName: profileRow.full_name,
        email: profileRow.email,
        jambYear: profileRow.jamb_year,
        candidateNumber: profileRow.candidate_number || "",
        phoneNumber: profileRow.phone_number || "",
        whatsappNumber: profileRow.whatsapp_number || "",
        institution: profileRow.institution || "",
        phoneNumberVerified: Boolean(profileRow.phone_number_verified_at),
        createdAt: profileRow.created_at
    };
    const checkedInExamIds = new Set(checkins.filter((item) => item.acknowledged_instructions_at).map((item) => item.examination_id));

    return json({
        serverNow: new Date().toISOString(),
        profile,
        availability: {
            ...availability,
            error: availabilityError,
            examinations: availability.examinations.map((exam) => ({ ...exam, checkedIn: checkedInExamIds.has(exam.id) }))
        },
        history,
        progress: buildProgress(history, breakdowns),
        notifications: buildNotifications({ profile, availability, history, checkedInExamIds })
    });
}
