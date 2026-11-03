import { createClient } from "@supabase/supabase-js";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const SESSION_COOKIE = "sp_session";
const CSRF_COOKIE = "sp_csrf";
const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;

export class HttpError extends Error {
    constructor(status, message, details = null) {
        super(message);
        this.status = status;
        this.details = details;
    }
}

export function clients() {
    const url = process.env.SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const anonKey = process.env.SUPABASE_ANON_KEY;
    if (!url || !serviceKey || !anonKey) throw new HttpError(503, "The database service is not configured.");
    return {
        url,
        admin: createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } }),
        auth: createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
    };
}

export function json(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store, private",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "same-origin",
            ...extraHeaders
        }
    });
}

export function errorResponse(error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : "An unexpected server error occurred.";
    const details = error instanceof HttpError ? error.details : null;
    if (status === 500) console.error("API error", error);
    return json({ error: { message, details } }, status);
}

export function enforceSameOrigin(request) {
    const origin = request.headers.get("origin");
    if (!origin) return;
    let supplied;
    let expected;
    try {
        supplied = new URL(origin).origin;
        expected = new URL(request.url).origin;
    } catch {
        throw new HttpError(403, "Request origin is not allowed.");
    }
    if (supplied !== expected) throw new HttpError(403, "Request origin is not allowed.");
}

export async function readJson(request, maxBytes = 1024 * 1024) {
    const length = Number(request.headers.get("content-length") || 0);
    if (length > maxBytes) throw new HttpError(413, "Request payload is too large.");
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw new HttpError(413, "Request payload is too large.");
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch {
        throw new HttpError(400, "Request body must be valid JSON.");
    }
}

export function requireText(value, label, { min = 1, max = 1000 } = {}) {
    if (typeof value !== "string") throw new HttpError(400, `${label} is required.`);
    const normalized = value.trim();
    if (normalized.length < min || normalized.length > max) throw new HttpError(400, `${label} must be between ${min} and ${max} characters.`);
    return normalized;
}

export function requireEmail(value) {
    const email = requireText(value, "Email address", { min: 3, max: 254 }).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
    return email;
}

export function requireOneOf(value, choices, label) {
    if (!choices.includes(value)) throw new HttpError(400, `Invalid ${label}.`);
    return value;
}

function parseCookies(request) {
    return Object.fromEntries((request.headers.get("cookie") || "").split(";").map((part) => {
        const index = part.indexOf("=");
        return index < 0 ? ["", ""] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
    }).filter(([key]) => key));
}

function cookieOptions(maxAge, httpOnly) {
    const secure = process.env.URL?.startsWith("https://") || (process.env.NODE_ENV === "production" && !process.env.URL?.includes("localhost"));
    return `Path=/; Max-Age=${maxAge}; SameSite=Lax${httpOnly ? "; HttpOnly" : ""}${secure ? "; Secure" : ""}`;
}

function sha256(value) {
    return createHash("sha256").update(value).digest("hex");
}

function setCookies(headers, sessionToken, csrfToken) {
    if (sessionToken) headers.append("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; ${cookieOptions(SESSION_LIFETIME_SECONDS, true)}`);
    if (csrfToken) headers.append("Set-Cookie", `${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}; ${cookieOptions(SESSION_LIFETIME_SECONDS, false)}`);
}

export async function createSession(admin, userId, role) {
    const sessionToken = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_LIFETIME_SECONDS * 1000).toISOString();
    const { error } = await admin.from("app_sessions").insert({ session_hash: sha256(sessionToken), user_id: userId, expires_at: expiresAt });
    if (error) throw new HttpError(500, "Unable to create a secure session.");
    return { sessionToken, csrfToken, expiresAt, role };
}

export function attachSessionCookies(response, session) {
    const headers = new Headers(response.headers);
    setCookies(headers, session.sessionToken, session.csrfToken);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function clearSessionCookies(response) {
    const headers = new Headers(response.headers);
    headers.append("Set-Cookie", `${SESSION_COOKIE}=; ${cookieOptions(0, true)}`);
    headers.append("Set-Cookie", `${CSRF_COOKIE}=; ${cookieOptions(0, false)}`);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function getSession(request, admin) {
    const cookies = parseCookies(request);
    const raw = cookies[SESSION_COOKIE];
    if (!raw) throw new HttpError(401, "Sign in to continue.");
    const { data: session, error } = await admin.from("app_sessions")
        .select("session_hash,user_id,expires_at")
        .eq("session_hash", sha256(raw))
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
    if (error || !session) throw new HttpError(401, "Your session has expired. Sign in again.");
    const { data: profile, error: profileError } = await admin.from("profiles")
        .select("id,full_name,email,jamb_year,role,disabled_at")
        .eq("id", session.user_id)
        .maybeSingle();
    if (profileError || !profile || profile.disabled_at) throw new HttpError(401, "This account is unavailable.");
    admin.from("app_sessions").update({ last_seen_at: new Date().toISOString() }).eq("session_hash", session.session_hash).then(() => {}).catch(() => {});
    return { ...profile, sessionHash: session.session_hash };
}

export function requireCsrf(request) {
    const cookies = parseCookies(request);
    const cookieToken = cookies[CSRF_COOKIE] || "";
    const headerToken = request.headers.get("x-csrf-token") || "";
    const left = Buffer.from(cookieToken);
    const right = Buffer.from(headerToken);
    if (!left.length || left.length !== right.length || !timingSafeEqual(left, right)) {
        throw new HttpError(403, "Security token is missing or invalid. Refresh the page and retry.");
    }
}

export function requireRole(user, role) {
    if (user.role !== role) throw new HttpError(403, "You do not have permission to perform this action.");
}

export function clientIp(request) {
    return request.headers.get("x-nf-client-connection-ip") || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export async function rateLimit(admin, request, bucket, maxRequests, windowSeconds) {
    const secret = process.env.SESSION_SECRET;
    if (!secret || Buffer.byteLength(secret, "utf8") < 32) throw new HttpError(503, "A SESSION_SECRET of at least 32 bytes must be configured.");
    const keyHash = createHmac("sha256", secret).update(`${bucket}:${clientIp(request)}`).digest("hex");
    const { data, error } = await admin.rpc("consume_rate_limit", {
        p_key_hash: keyHash,
        p_limit: maxRequests,
        p_window_seconds: windowSeconds
    });
    if (error) throw new HttpError(503, "Rate limiting is temporarily unavailable.");
    if (!data) throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.");
}

export async function audit(admin, actorId, action, targetType, targetId = null, details = {}) {
    const { error } = await admin.from("audit_logs").insert({ actor_id: actorId, action, target_type: targetType, target_id: targetId, details });
    if (error) console.error("Audit log insert failed", error.message);
}

function examCredentialKey() {
    const secret = process.env.EXAM_CREDENTIAL_ENCRYPTION_KEY || "";
    if (!/^[0-9a-f]{64}$/i.test(secret)) throw new HttpError(503, "EXAM_CREDENTIAL_ENCRYPTION_KEY must be configured as 32 random bytes in hexadecimal.");
    return Buffer.from(secret, "hex");
}

export function encryptExamCredential(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", examCredentialKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

export function decryptExamCredential(record) {
    const decipher = createDecipheriv("aes-256-gcm", examCredentialKey(), Buffer.from(record.pin_iv, "base64"));
    decipher.setAuthTag(Buffer.from(record.pin_tag, "base64"));
    return Buffer.concat([
        decipher.update(Buffer.from(record.pin_ciphertext, "base64")),
        decipher.final()
    ]).toString("utf8");
}

export async function sendEmail({ to, subject, html, text, candidateId = null, resultId = null, examId = null, credentialVersion = null, type = "system", bodyPreview = "" }, admin) {
    const { RESEND_API_KEY, EMAIL_FROM } = process.env;
    if (!RESEND_API_KEY || !EMAIL_FROM) {
        const { error } = await admin.from("email_logs").insert({
            candidate_id: candidateId,
            result_id: resultId,
            exam_id: examId,
            credential_version: credentialVersion,
            recipient: to,
            email_type: type,
            subject,
            body_preview: bodyPreview.slice(0, 1000),
            status: "failed",
            error: "Email provider is not configured."
        });
        if (error) throw new HttpError(500, "Unable to record the failed email delivery.");
        return { sent: false, reason: "Email provider is not configured." };
    }

    let log;
    if (examId && candidateId) {
        const { data: existing, error: existingError } = await admin.from("email_logs")
            .select("id,status,provider_id")
            .eq("exam_id", examId)
            .eq("candidate_id", candidateId)
            .eq("credential_version", credentialVersion)
            .eq("email_type", type)
            .maybeSingle();
        if (existingError) throw new HttpError(500, "Unable to inspect email delivery record.");
        if (existing && existing.status !== "failed") {
            return { sent: existing.status === "sent" || existing.status === "delivered", alreadySent: true, providerId: existing.provider_id || null, reason: "A credential email is already queued or sent." };
        }
        if (existing) {
            const { data: retried, error: retryError } = await admin.from("email_logs")
                .update({ status: "pending", error: null, provider_id: null, sent_at: null })
                .eq("id", existing.id)
                .eq("status", "failed")
                .select("id")
                .maybeSingle();
            if (retryError) throw new HttpError(500, "Unable to retry the email delivery.");
            if (!retried) return { sent: false, alreadySent: true, reason: "Another request is retrying this email." };
            log = retried;
        }
    }
    if (resultId) {
        const { data: existing, error: existingError } = await admin.from("email_logs")
            .select("id,status")
            .eq("result_id", resultId)
            .eq("email_type", type)
            .maybeSingle();
        if (existingError) throw new HttpError(500, "Unable to inspect email delivery record.");
        if (existing && existing.status !== "failed") return { sent: false, reason: "An email for this result and event is already queued or sent." };
        if (existing) {
            const { data: retried, error: retryError } = await admin.from("email_logs")
                .update({ status: "pending", error: null, provider_id: null, sent_at: null })
                .eq("id", existing.id)
                .eq("status", "failed")
                .select("id")
                .maybeSingle();
            if (retryError) throw new HttpError(500, "Unable to retry the email delivery.");
            if (!retried) return { sent: false, reason: "Another request is already retrying this email." };
            log = retried;
        }
    }

    if (!log) {
        const { data: created, error: logError } = await admin.from("email_logs").insert({
            candidate_id: candidateId,
            result_id: resultId,
            exam_id: examId,
            credential_version: credentialVersion,
            recipient: to,
            email_type: type,
            subject,
            body_preview: bodyPreview.slice(0, 1000),
            status: "pending"
        }).select("id").single();
        if (logError?.code === "23505") return { sent: false, reason: "An email for this result and event was already queued." };
        if (logError) throw new HttpError(500, "Unable to create email delivery record.");
        log = created;
    }

    try {
        const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
            body: JSON.stringify({ from: EMAIL_FROM, to: [to], subject, html, text })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.message || "Email provider rejected the request.");
        const { error: sentLogError } = await admin.from("email_logs").update({ status: "sent", provider_id: payload.id || null, sent_at: new Date().toISOString(), error: null }).eq("id", log.id);
        if (sentLogError) return { sent: true, providerId: payload.id || null, logUpdated: false };
        return { sent: true, providerId: payload.id || null };
    } catch (error) {
        const { error: failedLogError } = await admin.from("email_logs").update({ status: "failed", error: String(error.message).slice(0, 500) }).eq("id", log.id);
        if (failedLogError) throw new HttpError(500, "Email failed and its delivery status could not be recorded.");
        return { sent: false, reason: "Email delivery failed." };
    }
}

export function htmlEscape(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}
