# SparkEd Pulse 2027 CBT Engine

Vanilla HTML/CSS/JavaScript examination client with a Netlify Functions API, Supabase Auth/PostgreSQL/Storage, and optional Resend transactional email. The browser never receives a service-role key, stored password, examination PIN hash, or unpublished answer key.

## Requirements

- Node.js 22.13 or newer within major version 22 or 24
- npm
- A Supabase project
- A Netlify account for hosted deployment
- A Resend account for transactional email (recommended for production)

## Install

```sh
npm install
cp .env.example .env
```

On Windows PowerShell, use `Copy-Item .env.example .env`. Replace every placeholder in `.env` with credentials from your own accounts. Never commit `.env` or put service-role/email keys in browser JavaScript.

## Supabase Setup

1. Create a Supabase project and copy the project URL, anon key, and service-role key into the matching local environment variables. Keep the service-role key server-only.
2. Open the Supabase SQL editor and run `database/schema.sql` first. It creates the tables, RLS restrictions, signup profile trigger, four subjects, 120-minute settings, private question asset bucket, rate limiter, and transactional exam functions.
3. Run `database/admin-routines.sql` second. It installs the PIN hashing and atomic private question/key save routines.
4. Review `database/exam-scheduling-migration.sql` before applying it to an existing project. It adds scheduled examinations, candidate/cohort eligibility, exam-linked attempts, per-candidate examination numbers and PINs, and bulk question-import support without deleting existing attempt data. The migration is not run by the application or build; apply it before using scheduled exams or individual credentials.
5. Apply `database/exam-feature-enhancements.sql` after confirming the prior schema, admin routines, and examination scheduling objects exist in the target project. It adds per-exam calculator rules, question numbers and passage instructions, subject marking rules, email activity metadata, controlled question reordering, and server-side negative-marking calculation. This script is additive and is not run by the application or build.
6. Apply `database/candidate-checkin-admission.sql` only after the scheduled-exam and feature-enhancement migrations. It adds candidate numbers and optional contact fields, exam venue/check-in/security settings, private check-in records, and reviewable session-event logs. It does not expose credentials or run automatically during deployment.
7. This repository does not track the live Supabase migration history. Before applying migrations to a populated project, confirm prerequisites against Supabase's migration history and live schema (including `examinations`, `examination_questions`, `examination_subjects`, `email_logs`, `questions`, `passages`, and `submit_exam_attempt`). Do not infer that a migration was applied because its SQL file exists. Back up the project and apply to staging first.
8. To apply a migration manually, open the correct project in the Supabase Dashboard, choose **SQL Editor → New query**, paste the contents of the migration in dependency order, review the target project, and run it. Apply `schema.sql`, `admin-routines.sql`, `exam-scheduling-migration.sql`, `exam-feature-enhancements.sql`, then `candidate-checkin-admission.sql` only when earlier prerequisites are missing and have been verified. Deployment does not execute SQL migrations.
9. In Supabase Auth settings, configure the site URL and allowed redirect URLs for both local development (`http://localhost:8888/login.html?registered=1`) and the production Netlify domain. Choose whether email confirmation is required.
10. Register the first account through the registration page. In the SQL editor, promote only the intended operator account:

```sql
update public.profiles
set role = 'admin', updated_at = now()
where email = 'voluebube293@gmail.com';
```

The signup trigger always creates `candidate` accounts. A role submitted by a browser is ignored. Do not expose or share the service-role key to promote accounts.

11. Sign in at `login.html` using the administrator account's email and password. For scheduled examinations, assign candidates or cohorts, save and schedule the examination, then use **Manage PINs** to issue candidate-specific examination numbers and PINs. PIN hashes and encrypted delivery copies are stored server-side. The eight-digit PIN in administrator settings remains only for the legacy, non-scheduled examination flow.
12. Add and publish questions for each subject used by a scheduled examination. Scheduled exam publication is rejected if its subjects do not have enough published questions.

## Email Setup

`RESEND_API_KEY` and `ADMIN_EMAIL` can be configured before deployment. Leave `EMAIL_FROM` blank until you have verified a sending domain in Resend; do not use the example domain or an unverified address. Leave `RESEND_WEBHOOK_SECRET` blank until the application has a deployed HTTPS URL and you create its webhook in Resend. The webhook URL will then be `https://YOUR_SITE/api/webhooks/resend`; use the signing secret Resend returns for that webhook. The webhook endpoint intentionally rejects requests when this secret is absent. Set `EXAM_CREDENTIAL_ENCRYPTION_KEY` to a separate 32-byte random hexadecimal value in local and Netlify function environments; keep it stable while encrypted credential emails may need retrying, and never expose it to browser code.

Administrators can invite candidates from the Registered candidates view. The invitation opens a password-setup page, then signs the candidate into the portal. Invitations use the Supabase Auth email provider; configure its SMTP settings separately from Resend, which is used by the admin email centre and examination/result notifications.

Supabase Auth SMTP is configured in **Authentication → SMTP Settings**. Supabase's built-in mailer is intended for development: it can send only to authorized project-team addresses and has a low rate limit. Registration confirmation and candidate invitations to general recipients require custom SMTP. Resend can provide SMTP credentials, but sending still requires a verified sender domain. Resend's `resend.dev` recipient addresses can simulate delivered, bounced, complained, and suppressed outcomes after a valid sender is configured; they do not replace sender verification.

An administrator submission notice is queued after exam submission. Candidate result email is sent only after approval, the 48-hour availability time, and publication. If email credentials are absent, delivery is recorded as failed and can be inspected in the administrator email view. Supabase Auth confirmation emails use Supabase's configured Auth email provider; configure custom SMTP there for production delivery.

The admin email centre supports a manually entered address or up to 50 selected candidates per send. Its activity log distinguishes provider acceptance (`sent`) from a delivery confirmation (`delivered`); configure the signed Resend webhook to receive delivery, bounce, and complaint status updates. Only basic text formatting is accepted in admin-composed HTML. Links and embedded content are stripped for safety.

## Examination Tools

- Scheduled examinations can enable a basic or scientific calculator and select the permitted scientific functions. The calculator launcher is hidden unless the selected examination allows it.
- Admins can enter question sets directly as cards, paste/import CSV, JSON, or XLSX, map separate image uploads by question number, preview the batch, and save questions as drafts. Question instructions, passage instructions, tables, diagrams, options, explanations, marks, and question numbers are validated and saved through the server.
- Subject instructions and negative marking are saved per scheduled examination. A wrong answered question incurs the configured deduction; unanswered questions are not deducted, and each subject score cannot fall below zero. This calculation runs during server-side submission.
- The scheduled examination editor supports ordering assigned questions. Correct answers remain private and are excluded from candidate examination responses.
- Candidates can update phone, optional WhatsApp, optional institution, and WhatsApp-update consent in their authenticated candidate portal. Email and legal name remain account/admin-managed. Changing a phone number clears its verification status; an administrator must review and verify it.
- The candidate portal displays an authenticated admission slip and check-in summary for assigned scheduled exams. It contains no PIN or public QR code. **Print / Download PDF** uses the browser print dialog; select **Save as PDF**. Printing is formatted for A4.
- When enabled for an examination, candidates must provide a primary phone number, review the slip, acknowledge the instructions, and check in before the backend accepts the PIN start request. Incorrect details can be reported to administrators.
- Administrators can set the venue, require check-in, request full-screen mode, and enable tab-visibility event logging. Browser events are review-only signals, not proof of misconduct or automatic disqualification. They do not use camera or microphone surveillance.
- Admins can view candidate contact details in Registered candidates and check-in/security events under **Manage PINs → View check-in and security log**. Contact corrections and verification actions are audited.

## Local Development

```sh
npm run dev
```

Netlify Dev serves the staged site at `http://localhost:8888` and functions under `/api`. Configure `.env` before testing authentication or data flows. The project cannot provide a working exam or administrator session without a configured Supabase project and migration.

Useful checks:

```sh
npm run check
npm test
npm run build
```

`npm run build` runs the wiring/syntax/database-contract checks and stages only the public HTML, CSS, and browser JavaScript in `dist/`. Netlify packages `netlify/functions/` separately.

## Deploy to Netlify

1. Push the repository to your Git provider and create a Netlify site from that repository.
2. Set the site environment variables from `.env.example` in **Site configuration → Environment variables**. Set Supabase URL/keys, `SESSION_SECRET`, Resend values, `EMAIL_FROM`, and `ADMIN_EMAIL`; do not add secrets to committed files.
3. Deploy. The `netlify.toml` build configuration runs `npm run build`, publishes `dist/`, bundles Netlify Functions, and routes `/api/*` to the API function.
4. Add the deployed domain to Supabase Auth's allowed redirect URLs and update the Supabase site URL.
5. Configure the Resend webhook URL and verify a webhook event appears in the admin email-delivery view.
6. Set `URL` to the canonical HTTPS site URL if Netlify does not provide the canonical URL in the deployment context.

## Exam and Result Security

- There is one database-constrained attempt per candidate. Starting again returns the existing attempt; it cannot reset the server expiry.
- The server sets the expiry to 120 minutes from attempt creation. Browser timers display the server-provided expiry and cannot extend it.
- Answer writes, expiry checks, and submission are performed by server functions/database RPCs. Submission is idempotent and locks the attempt.
- Correct answers and explanations are in a private table. Candidate question APIs select only public fields. The published review endpoint reveals result answers only after publication.
- The private question image bucket uses short-lived signed URLs. Admin uploads are limited by type and size.
- Admin authorization is derived from the server-managed profile role and opaque hashed session records. State-changing requests require same-origin and CSRF checks.

## Files

- `js/`: shared API client and the page-specific vanilla JS controllers.
- `netlify/functions/`: API router, shared server security helpers, admin/result handlers, and Resend webhook handler.
- `database/schema.sql`: tables, RLS, auth profile trigger, exam RPCs, and private storage bucket.
- `database/admin-routines.sql`: PIN and secure question/key write RPCs.
- `.env.example`: names and safe placeholders for local/Netlify configuration.

## Not Yet Live-Tested

The local project can connect to the configured staging Supabase project, but candidate workflows have not yet been run through Netlify Dev. Before production, verify local function routing, Supabase Auth email delivery, registration, login, invitation, PIN start, admission-slip printing, profile updates, check-in, security-event review, offline recovery, expiry, submission, two-day publication, and webhook delivery. `EMAIL_FROM` and `RESEND_WEBHOOK_SECRET` remain intentionally unset until a sender domain and deployed HTTPS webhook URL are available.
