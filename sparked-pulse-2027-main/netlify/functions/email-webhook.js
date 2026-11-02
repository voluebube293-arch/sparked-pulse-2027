import { createHmac, timingSafeEqual } from "node:crypto";
import { HttpError, json } from "./lib.js";

function verifySignature(request, rawBody) {
    const secret = process.env.RESEND_WEBHOOK_SECRET;
    if (!secret) throw new HttpError(503, "Email webhook verification is not configured.");
    const id = request.headers.get("svix-id") || "";
    const timestamp = request.headers.get("svix-timestamp") || "";
    const signatureHeader = request.headers.get("svix-signature") || "";
    const timestampNumber = Number(timestamp);
    if (!id || !Number.isFinite(timestampNumber) || Math.abs(Date.now() / 1000 - timestampNumber) > 300) {
        throw new HttpError(401, "Invalid or expired email webhook signature.");
    }

    const secretBytes = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
    const signedContent = `${id}.${timestamp}.${rawBody}`;
    const expected = createHmac("sha256", secretBytes).update(signedContent).digest("base64");
    const candidates = signatureHeader.split(" ").filter(Boolean).map((value) => value.split(",")).filter(([version]) => version === "v1").map(([, signature]) => signature);
    const expectedBytes = Buffer.from(expected);
    const valid = candidates.some((signature) => {
        const supplied = Buffer.from(signature || "");
        return supplied.length === expectedBytes.length && timingSafeEqual(supplied, expectedBytes);
    });
    if (!valid) throw new HttpError(401, "Invalid or expired email webhook signature.");
}

export async function handleResendWebhook(request, admin) {
    if (request.method.toUpperCase() !== "POST") throw new HttpError(405, "Method not allowed.");
    const length = Number(request.headers.get("content-length") || 0);
    if (length > 64 * 1024) throw new HttpError(413, "Webhook payload is too large.");
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > 64 * 1024) throw new HttpError(413, "Webhook payload is too large.");
    verifySignature(request, rawBody);

    let event;
    try {
        event = JSON.parse(rawBody);
    } catch {
        throw new HttpError(400, "Webhook payload must be valid JSON.");
    }
    const providerId = event?.data?.email_id || event?.data?.id;
    if (typeof providerId !== "string" || providerId.length > 200) return json({ received: true, updated: false });

    const statusByEvent = {
        "email.sent": "sent",
        "email.delivered": "delivered",
        "email.delivery_delayed": "pending",
        "email.bounced": "failed",
        "email.complained": "failed"
    };
    const status = statusByEvent[event.type];
    if (!status) return json({ received: true, updated: false });

    const { data, error } = await admin.from("email_logs")
        .update({ status, error: status === "failed" ? String(event.data?.bounce?.message || event.data?.reason || event.type).slice(0, 500) : null })
        .eq("provider_id", providerId)
        .select("id");
    if (error) {
        console.error("Unable to update email webhook delivery", error);
        throw new HttpError(500, "Unable to record email delivery status.");
    }
    return json({ received: true, updated: Boolean(data?.length) });
}
