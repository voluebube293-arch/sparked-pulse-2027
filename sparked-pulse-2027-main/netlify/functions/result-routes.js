import { HttpError, json, requireRole } from "./lib.js";

function fail(error, message) {
    if (!error) return;
    if (error.code === "P0002") throw new HttpError(404, message);
    console.error("Result query failed", error);
    throw new HttpError(500, message);
}

async function signedImage(admin, path) {
    if (!path) return null;
    const { data, error } = await admin.storage.from("question-assets").createSignedUrl(path, 3 * 60 * 60);
    if (error) return null;
    return data.signedUrl;
}

export async function handleCandidateResults(request, parts, admin, user) {
    requireRole(user, "candidate");
    if (request.method.toUpperCase() !== "GET" || parts.length !== 2 || parts[1] !== "me") {
        throw new HttpError(404, "Result route not found.");
    }

    const examId = new URL(request.url).searchParams.get("examId");
    if (examId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(examId)) {
        throw new HttpError(400, "Invalid examination selection.");
    }
    let attemptQuery = admin.from("attempts")
        .select("id,status,submission_reference")
        .eq("candidate_id", user.id)
        .order("started_at", { ascending: false })
        .limit(1);
    if (examId) attemptQuery = attemptQuery.eq("exam_id", examId);
    const { data: attempt, error: attemptError } = await attemptQuery.maybeSingle();
    fail(attemptError, "Unable to load your examination status.");
    if (!attempt || attempt.status !== "submitted") throw new HttpError(404, "No submitted examination was found.");

    const { data: result, error: resultError } = await admin.from("results")
        .select("id,status,scores,aggregate,available_at,published_at")
        .eq("attempt_id", attempt.id)
        .maybeSingle();
    fail(resultError, "Unable to load the examination result.");
    if (!result || result.status !== "published" || !result.published_at) {
        return json({
            published: false,
            statusMessage: result?.status === "approved" ? "Approved; awaiting publication" : "Awaiting result publication",
            availableAt: result?.available_at || null
        });
    }

    const [{ data: resultAnswers, error: answersError }, { data: questions, error: questionsError }] = await Promise.all([
        admin.from("result_answers").select("question_id,question_snapshot,selected_answer,correct_answer,presented_options,is_correct,marks,explanation").eq("result_id", result.id),
        admin.from("attempt_questions").select("question_id,position").eq("attempt_id", attempt.id).order("position")
    ]);
    fail(answersError, "Unable to load published answers.");
    fail(questionsError, "Unable to load published questions.");

    const answers = new Map((resultAnswers || []).map((item) => [item.question_id, item]));
    const reviewedQuestions = [];

    for (const item of questions || []) {
        const answer = answers.get(item.question_id);
        const snapshot = answer?.question_snapshot;
        if (!answer || !snapshot) continue;
        reviewedQuestions.push({
            id: item.question_id,
            subject: snapshot.subject,
            topic: snapshot.topic,
            type: snapshot.type,
            prompt: snapshot.prompt,
            instruction: snapshot.instruction,
            options: answer.presented_options,
            selectedAnswer: answer.selected_answer,
            correctAnswer: answer.correct_answer,
            isCorrect: answer.is_correct,
            explanation: answer.explanation,
            passage: snapshot.passage,
            imageUrl: await signedImage(admin, snapshot.imagePath),
            imageCaption: snapshot.imageCaption,
            tableData: snapshot.tableData
        });
    }

    const { data: profile, error: profileError } = await admin.from("profiles").select("full_name").eq("id", user.id).single();
    fail(profileError, "Unable to load candidate profile.");
    return json({
        published: true,
        candidate: { fullName: profile.full_name },
        submissionReference: attempt.submission_reference,
        scores: result.scores,
        aggregate: result.aggregate,
        publishedAt: result.published_at,
        questions: reviewedQuestions
    });
}
