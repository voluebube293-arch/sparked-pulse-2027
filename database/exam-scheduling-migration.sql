begin;

create table if not exists public.cohorts (
    id uuid primary key default gen_random_uuid(),
    name text not null unique check (char_length(trim(name)) between 1 and 120),
    description text not null default '' check (char_length(description) <= 1000),
    created_by uuid not null references public.profiles(id),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.cohort_members (
    cohort_id uuid not null references public.cohorts(id) on delete cascade,
    candidate_id uuid not null references public.profiles(id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (cohort_id, candidate_id)
);

create index if not exists cohort_members_candidate_idx
    on public.cohort_members(candidate_id, cohort_id);

create table if not exists public.examinations (
    id uuid primary key default gen_random_uuid(),
    name text not null check (char_length(trim(name)) between 1 and 160),
    description text not null default '' check (char_length(description) <= 5000),
    instructions text not null default '' check (char_length(instructions) <= 12000),
    starts_at timestamptz not null,
    closes_at timestamptz not null,
    duration_minutes integer not null check (duration_minutes between 1 and 600),
    question_count integer not null check (question_count between 1 and 1000),
    subject_question_counts jsonb not null default '{}'::jsonb check (jsonb_typeof(subject_question_counts) = 'object'),
    calculator_allowed boolean not null default false,
    randomize_questions boolean not null default false,
    randomize_options boolean not null default false,
    status text not null default 'draft'
        check (status in ('draft', 'scheduled', 'published', 'active', 'completed', 'cancelled')),
    published_at timestamptz,
    created_by uuid not null references public.profiles(id),
    updated_by uuid not null references public.profiles(id),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    check (closes_at > starts_at)
);

create index if not exists examinations_status_window_idx
    on public.examinations(status, starts_at, closes_at);

create table if not exists public.examination_subjects (
    examination_id uuid not null references public.examinations(id) on delete cascade,
    subject_code text not null references public.subjects(code),
    primary key (examination_id, subject_code)
);

create table if not exists public.examination_candidate_access (
    examination_id uuid not null references public.examinations(id) on delete cascade,
    candidate_id uuid not null references public.profiles(id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (examination_id, candidate_id)
);

create table if not exists public.examination_cohorts (
    examination_id uuid not null references public.examinations(id) on delete cascade,
    cohort_id uuid not null references public.cohorts(id) on delete cascade,
    primary key (examination_id, cohort_id)
);

create index if not exists examination_candidate_access_candidate_idx
    on public.examination_candidate_access(candidate_id, examination_id);

alter table public.attempts
    add column if not exists exam_id uuid references public.examinations(id) on delete restrict;

alter table public.questions
    add column if not exists difficulty text not null default 'unspecified';

do $$ begin
    alter table public.questions add constraint questions_difficulty_check
        check (difficulty in ('unspecified', 'easy', 'medium', 'hard'));
exception when duplicate_object then null;
end $$;

create table if not exists public.examination_questions (
    examination_id uuid not null references public.examinations(id) on delete cascade,
    question_id uuid not null references public.questions(id) on delete restrict,
    position integer not null check (position > 0),
    primary key (examination_id, question_id),
    unique (examination_id, position)
);

alter table public.examinations
    add column if not exists subject_question_counts jsonb not null default '{}'::jsonb;

create table if not exists public.examination_access (
    id uuid primary key default gen_random_uuid(),
    examination_id uuid not null references public.examinations(id) on delete cascade,
    candidate_id uuid not null references public.profiles(id) on delete cascade,
    examination_number text not null unique,
    pin_hash text not null,
    pin_ciphertext text not null,
    pin_iv text not null,
    pin_tag text not null,
    credential_version uuid not null default gen_random_uuid(),
    status text not null default 'issued' check (status in ('issued', 'used', 'revoked')),
    valid_from timestamptz not null,
    valid_until timestamptz not null,
    used_at timestamptz,
    used_attempt_id uuid references public.attempts(id) on delete set null,
    generated_by uuid not null references public.profiles(id),
    revoked_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    check (valid_until > valid_from),
    unique (examination_id, candidate_id)
);

create index if not exists examination_access_candidate_idx
    on public.examination_access(candidate_id, examination_id, status);

create index if not exists examination_questions_position_idx
    on public.examination_questions(examination_id, position);

alter table public.email_logs
    add column if not exists exam_id uuid references public.examinations(id) on delete set null;
alter table public.email_logs
    add column if not exists credential_version uuid;

alter table public.email_logs drop constraint if exists email_logs_email_type_check;
alter table public.email_logs add constraint email_logs_email_type_check
    check (email_type in ('result_published', 'admin_result_notice', 'system', 'exam_access'));

create unique index if not exists email_logs_exam_access_unique
    on public.email_logs(exam_id, candidate_id, email_type, credential_version)
    where exam_id is not null and email_type = 'exam_access';

alter table public.attempts
    drop constraint if exists attempts_candidate_id_key;

create unique index if not exists attempts_one_legacy_per_candidate_idx
    on public.attempts(candidate_id)
    where exam_id is null;

create unique index if not exists attempts_one_per_exam_candidate_idx
    on public.attempts(exam_id, candidate_id)
    where exam_id is not null;

create unique index if not exists attempts_one_active_per_candidate_idx
    on public.attempts(candidate_id)
    where status = 'in_progress';

alter table public.cohorts enable row level security;
alter table public.cohort_members enable row level security;
alter table public.examinations enable row level security;
alter table public.examination_subjects enable row level security;
alter table public.examination_cohorts enable row level security;
alter table public.examination_candidate_access enable row level security;
alter table public.examination_questions enable row level security;
alter table public.examination_access enable row level security;

revoke all on public.cohorts, public.cohort_members, public.examinations,
    public.examination_subjects, public.examination_cohorts, public.examination_candidate_access,
    public.examination_questions, public.examination_access
    from anon, authenticated;

grant select, insert, update, delete on public.cohorts, public.cohort_members,
    public.examinations, public.examination_subjects, public.examination_cohorts,
    public.examination_candidate_access, public.examination_questions, public.examination_access
    to service_role;

grant usage on schema public to service_role;

create or replace function public.save_exam_answer(p_candidate_id uuid, p_question_id uuid, p_answer text, p_marked boolean)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare current_attempt public.attempts%rowtype;
begin
    if not exists (
        select 1 from public.profiles
        where id = p_candidate_id and role = 'candidate' and disabled_at is null
    ) then
        raise exception using errcode = '28000', message = 'Candidate account is unavailable';
    end if;
    select * into current_attempt
    from public.attempts
    where candidate_id = p_candidate_id and status = 'in_progress'
    order by started_at desc
    limit 1
    for update;
    if not found then
        raise exception using errcode = 'P0001', message = 'No active examination attempt';
    end if;
    if now() >= current_attempt.expires_at then
        raise exception using errcode = 'P0001', message = 'Examination time has expired';
    end if;
    if not (p_question_id = any(current_attempt.question_ids)) then
        raise exception using errcode = '22023', message = 'Question is not part of this examination';
    end if;
    if p_answer is not null and p_answer not in ('A', 'B', 'C', 'D') then
        raise exception using errcode = '22023', message = 'Invalid answer option';
    end if;
    if p_answer is not null and not exists (
        select 1 from public.attempt_questions aq
        where aq.attempt_id = current_attempt.id
          and aq.question_id = p_question_id
          and aq.option_source_map ? p_answer
    ) then
        raise exception using errcode = '22023', message = 'Answer option is not available for this question';
    end if;

    insert into public.saved_answers (attempt_id, question_id, answer, marked_for_review, saved_at)
    values (current_attempt.id, p_question_id, p_answer, coalesce(p_marked, false), now())
    on conflict (attempt_id, question_id) do update set
        answer = excluded.answer,
        marked_for_review = excluded.marked_for_review,
        saved_at = now();
end;
$$;

create or replace function public.submit_exam_attempt(p_candidate_id uuid, p_submission_key text, p_pending_answers jsonb default '[]'::jsonb)
returns public.attempts
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare current_attempt public.attempts%rowtype;
        new_result_id uuid;
        earned numeric;
        totals jsonb;
        item jsonb;
begin
    if not exists (
        select 1 from public.profiles
        where id = p_candidate_id and role = 'candidate' and disabled_at is null
    ) then
        raise exception using errcode = '28000', message = 'Candidate account is unavailable';
    end if;
    select * into current_attempt
    from public.attempts
    where candidate_id = p_candidate_id and status = 'in_progress'
    order by started_at desc
    limit 1
    for update;
    if not found then
        select * into current_attempt
        from public.attempts
        where candidate_id = p_candidate_id and submission_key = p_submission_key
        order by started_at desc
        limit 1;
        if found then return current_attempt; end if;
        raise exception using errcode = 'P0001', message = 'No examination attempt found';
    end if;

    if now() < current_attempt.expires_at then
        if jsonb_typeof(coalesce(p_pending_answers, '[]'::jsonb)) <> 'array' then
            raise exception using errcode = '22023', message = 'Pending answers must be an array';
        end if;
        for item in select value from jsonb_array_elements(coalesce(p_pending_answers, '[]'::jsonb)) loop
            if jsonb_typeof(item) <> 'object' or nullif(item->>'questionId', '') is null then
                raise exception using errcode = '22023', message = 'Each pending answer must include a question';
            end if;
            if not ((item->>'questionId')::uuid = any(current_attempt.question_ids)) then
                raise exception using errcode = '22023', message = 'Question is not part of this examination';
            end if;
            if item->>'answer' is not null and item->>'answer' not in ('A', 'B', 'C', 'D') then
                raise exception using errcode = '22023', message = 'Invalid answer option';
            end if;
            if item->>'answer' is not null and not exists (
                select 1 from public.attempt_questions aq
                where aq.attempt_id = current_attempt.id
                  and aq.question_id = (item->>'questionId')::uuid
                  and aq.option_source_map ? (item->>'answer')
            ) then
                raise exception using errcode = '22023', message = 'Answer option is not available for this question';
            end if;
            insert into public.saved_answers (attempt_id, question_id, answer, marked_for_review, saved_at)
            values (current_attempt.id, (item->>'questionId')::uuid, item->>'answer', coalesce((item->>'markedForReview')::boolean, false), now())
            on conflict (attempt_id, question_id) do update set
                answer = excluded.answer,
                marked_for_review = excluded.marked_for_review,
                saved_at = now();
        end loop;
    end if;

    update public.attempts set
        status = 'submitted',
        submitted_at = now(),
        submission_reference = coalesce(submission_reference, 'SP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
        submission_key = coalesce(submission_key, p_submission_key)
    where id = current_attempt.id
    returning * into current_attempt;

    insert into public.results (attempt_id, candidate_id, status, available_at)
    values (current_attempt.id, p_candidate_id, 'pending', current_attempt.submitted_at + interval '2 days')
    on conflict (attempt_id) do update set attempt_id = excluded.attempt_id
    returning id into new_result_id;

    insert into public.result_answers (result_id, question_id, selected_answer, correct_answer, question_snapshot, presented_options, is_correct, marks, explanation)
    select new_result_id,
           q.id,
           a.answer,
           (select source.display_key from jsonb_each_text(aq.option_source_map) as source(display_key, source_key) where source.source_key = k.correct_answer limit 1)::char(1),
           aq.question_snapshot,
           aq.presented_options,
           coalesce((aq.option_source_map->>a.answer) = k.correct_answer, false),
           q.marks,
           k.explanation
    from unnest(current_attempt.question_ids) with ordinality as ordered(question_id, position)
    join public.questions q on q.id = ordered.question_id
    join public.question_keys k on k.question_id = q.id
    join public.attempt_questions aq on aq.attempt_id = current_attempt.id and aq.question_id = q.id
    left join public.saved_answers a on a.attempt_id = current_attempt.id and a.question_id = q.id
    on conflict (result_id, question_id) do update set
        selected_answer = excluded.selected_answer,
        correct_answer = excluded.correct_answer,
        question_snapshot = excluded.question_snapshot,
        presented_options = excluded.presented_options,
        is_correct = excluded.is_correct,
        marks = excluded.marks,
        explanation = excluded.explanation;

    select jsonb_build_object(
        'english', coalesce(sum(case when q.subject = 'english' and ra.is_correct then ra.marks else 0 end), 0),
        'biology', coalesce(sum(case when q.subject = 'biology' and ra.is_correct then ra.marks else 0 end), 0),
        'chemistry', coalesce(sum(case when q.subject = 'chemistry' and ra.is_correct then ra.marks else 0 end), 0),
        'physics', coalesce(sum(case when q.subject = 'physics' and ra.is_correct then ra.marks else 0 end), 0)
    ), coalesce(sum(case when ra.is_correct then ra.marks else 0 end), 0)
    into totals, earned
    from public.result_answers ra
    join public.questions q on q.id = ra.question_id
    where ra.result_id = new_result_id;

    update public.results set scores = totals, aggregate = earned, updated_at = now() where id = new_result_id;
    insert into public.audit_logs (actor_id, action, target_type, target_id)
    values (p_candidate_id, 'exam.submitted', 'attempt', current_attempt.id::text);
    return current_attempt;
end;
$$;

create or replace function public.issue_exam_access_batch(p_exam_id uuid, p_admin_id uuid, p_accesses jsonb)
returns table(access_id uuid, credential_version uuid, candidate_id uuid, full_name text, email text, examination_number text, pin text, valid_from timestamptz, valid_until timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare scheduled public.examinations%rowtype;
        item jsonb;
        v_candidate_id uuid;
        v_exam_number text;
        v_pin text;
        v_valid_from timestamptz;
        v_valid_until timestamptz;
        v_access_id uuid;
        v_credential_version uuid;
        v_existing public.examination_access%rowtype;
        v_candidate public.profiles%rowtype;
        v_count integer := 0;
begin
    if not exists (select 1 from public.profiles where id = p_admin_id and role = 'admin' and disabled_at is null) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;
    select * into scheduled from public.examinations where id = p_exam_id and status in ('scheduled', 'published') for update;
    if not found then
        raise exception using errcode = 'P0002', message = 'Schedule this examination before issuing credentials';
    end if;
    if jsonb_typeof(p_accesses) <> 'array' or jsonb_array_length(p_accesses) < 1 or jsonb_array_length(p_accesses) > 250 then
        raise exception using errcode = '22023', message = 'Select between 1 and 250 candidates';
    end if;
    if jsonb_array_length(p_accesses) <> (select count(distinct value->>'candidateId') from jsonb_array_elements(p_accesses)) then
        raise exception using errcode = '22023', message = 'A candidate may appear only once in each generation batch';
    end if;

    perform pg_advisory_xact_lock(hashtext('sparked-exam-pin-uniqueness')::bigint);
    for item in select value from jsonb_array_elements(p_accesses) loop
        v_candidate_id := (item->>'candidateId')::uuid;
        v_exam_number := upper(item->>'examinationNumber');
        v_pin := upper(item->>'pin');
        if v_exam_number !~ '^SP[0-9]{2}-[A-F0-9]{10}$' or v_pin !~ '^([0-9]{8}|[A-F0-9]{16})$' then
            raise exception using errcode = '22023', message = 'Generated examination credentials are invalid';
        end if;
        select * into v_candidate from public.profiles
        where id = v_candidate_id and role = 'candidate' and disabled_at is null;
        if not found then
            raise exception using errcode = '22023', message = 'Only enabled candidate accounts can receive credentials';
        end if;
        if not (
            exists (select 1 from public.examination_candidate_access where examination_id = p_exam_id and examination_candidate_access.candidate_id = v_candidate_id)
            or exists (
                select 1 from public.examination_cohorts eligible
                join public.cohort_members membership on membership.cohort_id = eligible.cohort_id
                where eligible.examination_id = p_exam_id and membership.candidate_id = v_candidate_id
            )
        ) then
            raise exception using errcode = '28000', message = 'Candidate is not assigned to this examination';
        end if;

        select * into v_existing from public.examination_access
        where examination_id = p_exam_id and examination_access.candidate_id = v_candidate_id
        for update;
        if found and v_existing.status = 'used' then
            raise exception using errcode = 'P0001', message = 'A used examination credential cannot be replaced';
        end if;
        if exists (select 1 from public.attempts where attempts.candidate_id = v_candidate_id and exam_id = p_exam_id and status = 'in_progress') then
            raise exception using errcode = 'P0001', message = 'An active examination attempt prevents credential replacement';
        end if;
        if exists (
            select 1 from public.examination_access access
            where access.examination_number = v_exam_number
              and not (access.examination_id = p_exam_id and access.candidate_id = v_candidate_id)
        ) then
            raise exception using errcode = '23505', message = 'Examination number collision; retry generation';
        end if;
        if exists (
            select 1 from public.examination_access access
            where extensions.crypt(v_pin, access.pin_hash) = access.pin_hash
              and not (access.examination_id = p_exam_id and access.candidate_id = v_candidate_id)
        ) then
            raise exception using errcode = '23505', message = 'PIN collision; retry generation';
        end if;

        v_valid_from := scheduled.starts_at;
        v_valid_until := least(coalesce(nullif(item->>'validUntil', '')::timestamptz, scheduled.closes_at), scheduled.closes_at);
        if v_valid_until <= v_valid_from then
            raise exception using errcode = '22023', message = 'Credential expiry must be after the examination opens';
        end if;
        insert into public.examination_access(
            examination_id, candidate_id, examination_number, pin_hash,
            pin_ciphertext, pin_iv, pin_tag, credential_version, status, valid_from, valid_until,
            used_at, used_attempt_id, generated_by, revoked_at, updated_at
        ) values (
            p_exam_id, v_candidate_id, v_exam_number,
            extensions.crypt(v_pin, extensions.gen_salt('bf', 10)),
            item->>'ciphertext', item->>'iv', item->>'tag',
            gen_random_uuid(),
            'issued', v_valid_from, v_valid_until, null, null, p_admin_id, null, now()
        )
        on conflict (examination_id, candidate_id) do update set
            examination_number = excluded.examination_number,
            pin_hash = excluded.pin_hash,
            pin_ciphertext = excluded.pin_ciphertext,
            pin_iv = excluded.pin_iv,
            pin_tag = excluded.pin_tag,
            credential_version = excluded.credential_version,
            status = 'issued',
            valid_from = excluded.valid_from,
            valid_until = excluded.valid_until,
            used_at = null,
            used_attempt_id = null,
            generated_by = excluded.generated_by,
            revoked_at = null,
            updated_at = now()
        returning id, credential_version into v_access_id, v_credential_version;
        access_id := v_access_id;
        credential_version := v_credential_version;
        candidate_id := v_candidate_id;
        full_name := v_candidate.full_name;
        email := v_candidate.email;
        examination_number := v_exam_number;
        pin := v_pin;
        valid_from := v_valid_from;
        valid_until := v_valid_until;
        return next;
        v_count := v_count + 1;
    end loop;
    insert into public.audit_logs(actor_id, action, target_type, target_id, details)
    values (p_admin_id, 'exam.credentials_issued', 'examination', p_exam_id::text, jsonb_build_object('candidate_count', v_count));
end;
$$;

create or replace function public.revoke_exam_access(p_access_id uuid, p_admin_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare access_row public.examination_access%rowtype;
begin
    if not exists (select 1 from public.profiles where id = p_admin_id and role = 'admin' and disabled_at is null) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;
    select * into access_row from public.examination_access where id = p_access_id for update;
    if not found then
        raise exception using errcode = 'P0002', message = 'Examination access record not found';
    end if;
    if access_row.status <> 'issued' then
        raise exception using errcode = 'P0001', message = 'Only unused issued credentials can be revoked';
    end if;
    if exists (select 1 from public.attempts where id = access_row.used_attempt_id and status = 'in_progress') then
        raise exception using errcode = 'P0001', message = 'Credentials for an active attempt cannot be revoked';
    end if;
    update public.examination_access set status = 'revoked', revoked_at = now(), updated_at = now() where id = p_access_id;
    insert into public.audit_logs(actor_id, action, target_type, target_id)
    values (p_admin_id, 'exam.credential_revoked', 'exam_access', p_access_id::text);
end;
$$;

create or replace function public.start_scheduled_exam_attempt(p_candidate_id uuid, p_exam_id uuid, p_exam_number text, p_pin text)
returns public.attempts
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare settings public.exam_settings%rowtype;
        scheduled public.examinations%rowtype;
        current_attempt public.attempts%rowtype;
    access_row public.examination_access%rowtype;
    locked_profile_id uuid;
        selected_ids uuid[];
    subject_ids uuid[];
    quota_count integer;
    subject_row record;
        question_row record;
        display_keys text[] := array['A', 'B', 'C', 'D'];
        source_keys text[];
        presented jsonb;
        source_map jsonb;
        question_snapshot jsonb;
        position_index integer := 0;
        option_index integer;
begin
    select id into locked_profile_id from public.profiles
    where id = p_candidate_id and role = 'candidate' and disabled_at is null
    for update;
    if not found then
        raise exception using errcode = '28000', message = 'Candidate account is unavailable';
    end if;

    select * into current_attempt
    from public.attempts
    where candidate_id = p_candidate_id and exam_id = p_exam_id
    for update;
    if found then
        if current_attempt.status = 'in_progress' and current_attempt.expires_at <= now() then
            return public.submit_exam_attempt(p_candidate_id, 'expired:' || current_attempt.id::text, '[]'::jsonb);
        end if;
        select * into access_row from public.examination_access
        where examination_id = p_exam_id
          and candidate_id = p_candidate_id
          and examination_number = upper(p_exam_number)
          and status = 'used'
          and used_attempt_id = current_attempt.id
        for update;
        if not found or extensions.crypt(upper(p_pin), access_row.pin_hash) <> access_row.pin_hash then
            raise exception using errcode = '28000', message = 'The examination credentials are invalid';
        end if;
        return current_attempt;
    end if;

    if exists (
        select 1 from public.attempts
        where candidate_id = p_candidate_id and status = 'in_progress'
    ) then
        raise exception using errcode = 'P0001', message = 'Finish your active examination before starting another';
    end if;

    select * into scheduled from public.examinations
    where id = p_exam_id and status = 'published'
      and starts_at <= now() and closes_at > now()
    for update;
    if not found then
        raise exception using errcode = 'P0001', message = 'This examination is not currently open';
    end if;

    if not (
        exists (
            select 1 from public.examination_candidate_access access
            where access.examination_id = scheduled.id and access.candidate_id = p_candidate_id
        )
        or exists (
            select 1 from public.cohort_members membership
            join public.examination_cohorts eligible on eligible.cohort_id = membership.cohort_id
            where eligible.examination_id = scheduled.id and membership.candidate_id = p_candidate_id
        )
    ) then
        raise exception using errcode = '28000', message = 'You are not eligible for this examination';
    end if;

        select * into access_row from public.examination_access
        where examination_id = scheduled.id
            and candidate_id = p_candidate_id
            and examination_number = upper(p_exam_number)
            and status = 'issued'
            and valid_from <= now()
            and valid_until > now()
        for update;
        if not found or extensions.crypt(upper(p_pin), access_row.pin_hash) <> access_row.pin_hash then
        raise exception using errcode = '28000', message = 'The examination PIN is invalid';
    end if;

        select * into settings from public.exam_settings where singleton = true;

    if (select count(*) from public.examination_subjects where examination_id = scheduled.id) = 0 then
        raise exception using errcode = '22023', message = 'This examination has no subjects configured';
    end if;
    if scheduled.question_count < (select count(*) from public.examination_subjects where examination_id = scheduled.id) then
        raise exception using errcode = '22023', message = 'Question count must cover every selected subject';
    end if;

    select array_agg(question_id order by
        case when scheduled.randomize_questions then random() end,
        position
    ) into selected_ids
    from public.examination_questions
    where examination_id = scheduled.id;

    if coalesce(cardinality(selected_ids), 0) = 0 then
        selected_ids := '{}'::uuid[];
        for subject_row in select subject_code from public.examination_subjects where examination_id = scheduled.id loop
            quota_count := coalesce((scheduled.subject_question_counts->>subject_row.subject_code)::integer, 0);
            if quota_count < 1 then
                raise exception using errcode = '22023', message = 'A subject question quota is missing';
            end if;
            select array_agg(question_id order by
                case when scheduled.randomize_questions then random() end,
                created_at,
                question_id
            ) into subject_ids
            from (
                select q.id as question_id, q.created_at
                from public.questions q
                where q.jamb_year = settings.jamb_year
                  and q.subject = subject_row.subject_code
                  and q.published
                order by case when scheduled.randomize_questions then random() end, q.created_at, q.id
                limit quota_count
            ) chosen;
            if coalesce(cardinality(subject_ids), 0) <> quota_count then
                raise exception using errcode = 'P0001', message = 'Not enough published questions for a selected subject';
            end if;
            selected_ids := selected_ids || subject_ids;
        end loop;
        if scheduled.randomize_questions then
            select array_agg(question_id order by random()) into selected_ids
            from unnest(selected_ids) as selected(question_id);
        end if;
    end if;

    if coalesce(cardinality(selected_ids), 0) <> scheduled.question_count then
        raise exception using errcode = 'P0001', message = 'There are not enough published questions for this examination';
    end if;

    insert into public.attempts (candidate_id, exam_id, jamb_year, question_ids, started_at, expires_at)
    values (
        p_candidate_id,
        scheduled.id,
        settings.jamb_year,
        selected_ids,
        now(),
        least(now() + make_interval(mins => scheduled.duration_minutes), scheduled.closes_at)
    )
    returning * into current_attempt;

    update public.examination_access set
        status = 'used',
        used_at = now(),
        used_attempt_id = current_attempt.id,
        updated_at = now()
    where id = access_row.id;

    for question_row in
        select q.id, q.options, q.subject, q.topic, q.question_type, q.prompt, q.instruction,
            p.content as passage, q.image_path, q.image_caption, q.table_data, q.marks
        from unnest(selected_ids) with ordinality as ordered(question_id, position)
        join public.questions q on q.id = ordered.question_id
        left join public.passages p on p.id = q.passage_id
        order by ordered.position
    loop
        position_index := position_index + 1;
        if scheduled.randomize_options then
            select array_agg(option_key order by random()) into source_keys
            from unnest(display_keys) as shuffled(option_key);
        else
            source_keys := display_keys;
        end if;
        question_snapshot := jsonb_build_object(
            'subject', question_row.subject,
            'topic', question_row.topic,
            'type', question_row.question_type,
            'prompt', question_row.prompt,
            'instruction', question_row.instruction,
            'passage', question_row.passage,
            'imagePath', question_row.image_path,
            'imageCaption', question_row.image_caption,
            'tableData', question_row.table_data,
            'marks', question_row.marks
        );
        presented := '{}'::jsonb;
        source_map := '{}'::jsonb;
        for option_index in 1..4 loop
            presented := presented || jsonb_build_object(display_keys[option_index], question_row.options->>source_keys[option_index]);
            source_map := source_map || jsonb_build_object(display_keys[option_index], source_keys[option_index]);
        end loop;
        insert into public.attempt_questions (attempt_id, question_id, position, question_snapshot, presented_options, option_source_map)
        values (current_attempt.id, question_row.id, position_index, question_snapshot, presented, source_map);
    end loop;

    insert into public.audit_logs (actor_id, action, target_type, target_id, details)
    values (p_candidate_id, 'exam.started', 'attempt', current_attempt.id::text, jsonb_build_object('examination_id', scheduled.id));
    return current_attempt;
end;
$$;

create or replace function public.save_admin_cohort(
    p_cohort_id uuid,
    p_admin_id uuid,
    p_name text,
    p_description text,
    p_candidate_ids uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare saved_id uuid;
begin
    if not exists (select 1 from public.profiles where id = p_admin_id and role = 'admin' and disabled_at is null) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;
    if p_name is null or char_length(trim(p_name)) not between 1 and 120 then
        raise exception using errcode = '22023', message = 'Cohort name must contain 1 to 120 characters';
    end if;
    if exists (
        select 1
        from unnest(coalesce(p_candidate_ids, '{}'::uuid[])) as selected(candidate_id)
        left join public.profiles candidate on candidate.id = selected.candidate_id
        where candidate.role is distinct from 'candidate' or candidate.disabled_at is not null
    ) then
        raise exception using errcode = '22023', message = 'Cohorts can include enabled candidate accounts only';
    end if;

    if p_cohort_id is null then
        insert into public.cohorts(name, description, created_by)
        values (trim(p_name), coalesce(p_description, ''), p_admin_id)
        returning id into saved_id;
    else
        update public.cohorts set
            name = trim(p_name),
            description = coalesce(p_description, ''),
            updated_at = now()
        where id = p_cohort_id
        returning id into saved_id;
        if saved_id is null then
            raise exception using errcode = 'P0002', message = 'Cohort not found';
        end if;
    end if;

    delete from public.cohort_members where cohort_id = saved_id;
    insert into public.cohort_members(cohort_id, candidate_id)
    select saved_id, selected.candidate_id
    from unnest(coalesce(p_candidate_ids, '{}'::uuid[])) as selected(candidate_id)
    on conflict do nothing;
    insert into public.audit_logs(actor_id, action, target_type, target_id)
    values (p_admin_id, 'cohort.saved', 'cohort', saved_id::text);
    return saved_id;
end;
$$;

create or replace function public.save_scheduled_exam(
    p_exam_id uuid,
    p_admin_id uuid,
    p_name text,
    p_description text,
    p_instructions text,
    p_starts_at timestamptz,
    p_closes_at timestamptz,
    p_duration_minutes integer,
    p_question_count integer,
    p_calculator_allowed boolean,
    p_randomize_questions boolean,
    p_randomize_options boolean,
    p_subject_question_counts jsonb,
    p_subjects text[],
    p_question_ids uuid[],
    p_candidate_ids uuid[],
    p_cohort_ids uuid[],
    p_status text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare saved_id uuid;
        existing_status text;
    subject_count integer;
    total_subject_questions integer := 0;
begin
    if not exists (select 1 from public.profiles where id = p_admin_id and role = 'admin' and disabled_at is null) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;
    if p_name is null or char_length(trim(p_name)) not between 1 and 160
        or char_length(coalesce(p_description, '')) > 5000
        or char_length(coalesce(p_instructions, '')) > 12000 then
        raise exception using errcode = '22023', message = 'Examination details are invalid';
    end if;
    if p_starts_at is null or p_closes_at is null or p_closes_at <= p_starts_at then
        raise exception using errcode = '22023', message = 'The closing time must be after the start time';
    end if;
    if p_duration_minutes not between 1 and 600 or p_question_count not between 1 and 1000 then
        raise exception using errcode = '22023', message = 'Duration or question count is outside the allowed range';
    end if;
    if coalesce(cardinality(p_subjects), 0) = 0
        or cardinality(p_subjects) <> (select count(distinct subject) from unnest(p_subjects) as chosen(subject))
        or exists (select 1 from unnest(p_subjects) as chosen(subject) where not exists (select 1 from public.subjects where code = chosen.subject)) then
        raise exception using errcode = '22023', message = 'Choose one or more valid subjects';
    end if;
    if jsonb_typeof(coalesce(p_subject_question_counts, '{}'::jsonb)) <> 'object' then
        raise exception using errcode = '22023', message = 'Subject question counts must be an object';
    end if;
    for subject_count in select 1 loop
        exit;
    end loop;
    for subject_count in
        select coalesce(nullif(p_subject_question_counts->>chosen.subject, '')::integer, 0)
        from unnest(p_subjects) as chosen(subject)
    loop
        if subject_count < 1 then
            raise exception using errcode = '22023', message = 'Each selected subject needs at least one question';
        end if;
        total_subject_questions := total_subject_questions + subject_count;
    end loop;
    if total_subject_questions <> p_question_count then
        raise exception using errcode = '22023', message = 'Total question count must match the subject question counts';
    end if;
    if p_question_ids is not null and cardinality(p_question_ids) > 0 then
        if cardinality(p_question_ids) <> p_question_count
            or cardinality(p_question_ids) <> (select count(distinct selected_id) from unnest(p_question_ids) as selected(selected_id))
            or exists (
                select 1 from unnest(p_question_ids) as selected(question_id)
                left join public.questions question on question.id = selected.question_id
                where question.id is null or not (question.subject = any(p_subjects))
            ) then
            raise exception using errcode = '22023', message = 'Selected questions must be unique and match the examination subjects and question count';
        end if;
    end if;
    if p_status not in ('draft', 'scheduled') then
        raise exception using errcode = '22023', message = 'An examination can only be saved as a draft or scheduled';
    end if;
    if exists (
        select 1
        from unnest(coalesce(p_candidate_ids, '{}'::uuid[])) as selected(candidate_id)
        left join public.profiles candidate on candidate.id = selected.candidate_id
        where candidate.role is distinct from 'candidate' or candidate.disabled_at is not null
    ) then
        raise exception using errcode = '22023', message = 'Eligible candidates must be enabled candidate accounts';
    end if;
    if exists (
        select 1 from unnest(coalesce(p_cohort_ids, '{}'::uuid[])) as selected(cohort_id)
        left join public.cohorts cohort on cohort.id = selected.cohort_id
        where cohort.id is null
    ) then
        raise exception using errcode = '22023', message = 'One or more selected cohorts do not exist';
    end if;

    if p_exam_id is null then
        insert into public.examinations(
            name, description, instructions, starts_at, closes_at, duration_minutes,
            question_count, subject_question_counts, calculator_allowed, randomize_questions, randomize_options,
            status, created_by, updated_by
        ) values (
            trim(p_name), coalesce(p_description, ''), coalesce(p_instructions, ''),
            p_starts_at, p_closes_at, p_duration_minutes, p_question_count, p_subject_question_counts,
            coalesce(p_calculator_allowed, false), coalesce(p_randomize_questions, false),
            coalesce(p_randomize_options, false), p_status, p_admin_id, p_admin_id
        ) returning id into saved_id;
    else
        select status into existing_status from public.examinations where id = p_exam_id for update;
        if not found then
            raise exception using errcode = 'P0002', message = 'Examination not found';
        end if;
        if existing_status not in ('draft', 'scheduled') then
            raise exception using errcode = 'P0001', message = 'Published or cancelled examinations cannot be edited';
        end if;
        update public.examinations set
            name = trim(p_name),
            description = coalesce(p_description, ''),
            instructions = coalesce(p_instructions, ''),
            starts_at = p_starts_at,
            closes_at = p_closes_at,
            duration_minutes = p_duration_minutes,
            question_count = p_question_count,
            subject_question_counts = p_subject_question_counts,
            calculator_allowed = coalesce(p_calculator_allowed, false),
            randomize_questions = coalesce(p_randomize_questions, false),
            randomize_options = coalesce(p_randomize_options, false),
            status = p_status,
            updated_by = p_admin_id,
            updated_at = now()
        where id = p_exam_id
        returning id into saved_id;
    end if;

    delete from public.examination_subjects where examination_id = saved_id;
    insert into public.examination_subjects(examination_id, subject_code)
    select saved_id, subject from unnest(p_subjects) as chosen(subject);
    delete from public.examination_candidate_access where examination_id = saved_id;
    insert into public.examination_candidate_access(examination_id, candidate_id)
    select saved_id, candidate_id from unnest(coalesce(p_candidate_ids, '{}'::uuid[])) as chosen(candidate_id)
    on conflict do nothing;
    delete from public.examination_cohorts where examination_id = saved_id;
    insert into public.examination_cohorts(examination_id, cohort_id)
    select saved_id, cohort_id from unnest(coalesce(p_cohort_ids, '{}'::uuid[])) as chosen(cohort_id)
    on conflict do nothing;
    if p_question_ids is not null then
        delete from public.examination_questions where examination_id = saved_id;
        insert into public.examination_questions(examination_id, question_id, position)
        select saved_id, question_id, position::integer
        from unnest(p_question_ids) with ordinality as selected(question_id, position);
    end if;
    insert into public.audit_logs(actor_id, action, target_type, target_id)
    values (p_admin_id, case when p_exam_id is null then 'exam.created' else 'exam.updated' end, 'examination', saved_id::text);
    return saved_id;
end;
$$;

create or replace function public.transition_scheduled_exam(p_exam_id uuid, p_admin_id uuid, p_action text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare scheduled public.examinations%rowtype;
        available_questions integer;
    subject_quota integer;
    assigned_count integer;
        subject_row record;
        next_status text;
begin
    if not exists (select 1 from public.profiles where id = p_admin_id and role = 'admin' and disabled_at is null) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;
    select * into scheduled from public.examinations where id = p_exam_id for update;
    if not found then
        raise exception using errcode = 'P0002', message = 'Examination not found';
    end if;

    if p_action = 'schedule' then
        if scheduled.status not in ('draft', 'scheduled') then
            raise exception using errcode = 'P0001', message = 'Only drafts can be scheduled';
        end if;
        next_status := 'scheduled';
    elsif p_action = 'publish' then
        if scheduled.status <> 'scheduled' then
            raise exception using errcode = 'P0001', message = 'Schedule this examination before publishing it';
        end if;
        if not exists (select 1 from public.examination_subjects where examination_id = scheduled.id)
            or (
                not exists (
                    select 1
                    from public.examination_candidate_access eligible
                    join public.profiles candidate on candidate.id = eligible.candidate_id
                    where eligible.examination_id = scheduled.id
                      and candidate.role = 'candidate'
                      and candidate.disabled_at is null
                )
                and not exists (
                    select 1
                    from public.examination_cohorts eligible
                    join public.cohort_members membership on membership.cohort_id = eligible.cohort_id
                    join public.profiles candidate on candidate.id = membership.candidate_id
                    where eligible.examination_id = scheduled.id
                      and candidate.role = 'candidate'
                      and candidate.disabled_at is null
                )
            ) then
            raise exception using errcode = '22023', message = 'Select at least one subject and eligible candidate or cohort';
        end if;
        if not exists (
            select 1 from public.examination_access access
            join public.profiles candidate on candidate.id = access.candidate_id
            where access.examination_id = scheduled.id
              and access.status = 'issued'
              and candidate.role = 'candidate'
              and candidate.disabled_at is null
        ) then
            raise exception using errcode = 'P0001', message = 'Issue credentials to at least one eligible candidate before publication';
        end if;
        for subject_row in select subject_code from public.examination_subjects where examination_id = scheduled.id loop
            subject_quota := coalesce((scheduled.subject_question_counts->>subject_row.subject_code)::integer, 0);
            select count(*) into available_questions from public.questions
            where subject = subject_row.subject_code and jamb_year = 2027 and published;
            if subject_quota < 1 or available_questions < subject_quota then
                raise exception using errcode = 'P0001', message = 'A selected subject does not have enough published questions for its quota';
            end if;
        end loop;
        if exists (select 1 from public.examination_questions where examination_id = scheduled.id) then
            select count(*) into assigned_count from public.examination_questions where examination_id = scheduled.id;
            if assigned_count <> scheduled.question_count then
                raise exception using errcode = 'P0001', message = 'The assigned question set must match the exam total';
            end if;
            if exists (
                select 1
                from public.examination_questions assigned
                join public.questions question on question.id = assigned.question_id
                where assigned.examination_id = scheduled.id
                  and (not question.published or not exists (
                      select 1 from public.examination_subjects subject
                      where subject.examination_id = scheduled.id and subject.subject_code = question.subject
                  ))
            ) then
                raise exception using errcode = 'P0001', message = 'All assigned questions must be published and belong to selected subjects';
            end if;
        end if;
        next_status := 'published';
    elsif p_action = 'unpublish' then
        if scheduled.status <> 'published' then
            raise exception using errcode = 'P0001', message = 'Only published examinations can be unpublished';
        end if;
        if scheduled.closes_at <= now() then
            raise exception using errcode = 'P0001', message = 'A completed examination cannot be unpublished';
        end if;
        if exists (select 1 from public.attempts where exam_id = scheduled.id and status = 'in_progress') then
            raise exception using errcode = 'P0001', message = 'An examination with active attempts cannot be unpublished';
        end if;
        next_status := 'scheduled';
    elsif p_action = 'cancel' then
        if scheduled.status in ('completed', 'cancelled') then
            raise exception using errcode = 'P0001', message = 'This examination can no longer be cancelled';
        end if;
        if scheduled.status = 'published' and scheduled.closes_at <= now() then
            raise exception using errcode = 'P0001', message = 'A completed examination can no longer be cancelled';
        end if;
        next_status := 'cancelled';
    else
        raise exception using errcode = '22023', message = 'Unsupported examination action';
    end if;

    update public.examinations set
        status = next_status,
        published_at = case when next_status = 'published' then now() else null end,
        updated_by = p_admin_id,
        updated_at = now()
    where id = scheduled.id;
    insert into public.audit_logs(actor_id, action, target_type, target_id)
    values (p_admin_id, 'exam.' || p_action, 'examination', scheduled.id::text);
    return next_status;
end;
$$;

revoke all on function public.save_exam_answer(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.submit_exam_attempt(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.start_scheduled_exam_attempt(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.save_admin_cohort(uuid, uuid, text, text, uuid[]) from public, anon, authenticated;
revoke all on function public.save_scheduled_exam(uuid, uuid, text, text, text, timestamptz, timestamptz, integer, integer, boolean, boolean, boolean, jsonb, text[], uuid[], uuid[], uuid[], text) from public, anon, authenticated;
revoke all on function public.transition_scheduled_exam(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.issue_exam_access_batch(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.revoke_exam_access(uuid, uuid) from public, anon, authenticated;
grant execute on function public.save_exam_answer(uuid, uuid, text, boolean) to service_role;
grant execute on function public.submit_exam_attempt(uuid, text, jsonb) to service_role;
grant execute on function public.start_scheduled_exam_attempt(uuid, uuid, text, text) to service_role;
grant execute on function public.save_admin_cohort(uuid, uuid, text, text, uuid[]) to service_role;
grant execute on function public.save_scheduled_exam(uuid, uuid, text, text, text, timestamptz, timestamptz, integer, integer, boolean, boolean, boolean, jsonb, text[], uuid[], uuid[], uuid[], text) to service_role;
grant execute on function public.transition_scheduled_exam(uuid, uuid, text) to service_role;
grant execute on function public.issue_exam_access_batch(uuid, uuid, jsonb) to service_role;
grant execute on function public.revoke_exam_access(uuid, uuid) to service_role;

commit;