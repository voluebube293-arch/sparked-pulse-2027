import { createClient } from "@supabase/supabase-js";
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const examId = "33a34cb1-e45e-49d1-85ca-4bfc0bb426a2";
const startsAt = "2026-11-26T00:00:00Z";
const closesAt = "2026-11-28T23:59:00Z";
const { error: examError } = await admin.from("examinations")
  .update({ starts_at: startsAt, closes_at: closesAt, updated_at: new Date().toISOString() })
  .eq("id", examId);
console.log("exam window update:", examError ? examError.message : "ok");
const { error: accessError } = await admin.from("examination_access")
  .update({ valid_until: closesAt })
  .eq("examination_id", examId)
  .eq("status", "issued");
console.log("credential validity update:", accessError ? accessError.message : "ok");
const { data: check } = await admin.from("examinations").select("starts_at,closes_at,status").eq("id", examId).single();
console.log("window now:", JSON.stringify(check));
