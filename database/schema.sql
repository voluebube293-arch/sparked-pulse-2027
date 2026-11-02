create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
alter extension pgcrypto set schema extensions;

do $$ begin
    create type public.app_role as enum ('candidate', 'admin');
exception when duplicate_object then null;
end $$;

do $$ begin
    create type public.exam_question_type as enum ('multiple_choice', 'passage', 'image', 'diagram', 'table', 'calculation');
exception when duplicate_object then null;
end $$;

create table if not exists public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    full_name text not null check (char_length(full_name) between 3 and 100),
    email text not null unique,
    jamb_year integer not null default 2027 check (jamb_year = 2027),
    role public.app_role not null default 'candidate',
    disabled_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create or replace function public.handle_new_candidate()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
    insert into public.profiles (id, full_name, email, jamb_year, role)
    values (
        new.id,
        coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), 'Candidate'),
        lower(new.email),
        2027,
        'candidate'
    )
    on conflict (id) do update set
        full_name = excluded.full_name,
        email = excluded.email,
        updated_at = now();
    return new;
end;
$$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute function public.handle_new_candidate();

create table if not exists public.subjects (
    code text primary key check (code in ('english', 'biology', 'chemistry', 'physics')),
    name text not null unique,
    position smallint not null unique check (position between 1 and 4)
);

insert into public.subjects (code, name, position) values
    ('english', 'English Language', 1),
    ('biology', 'Biology', 2),
    ('chemistry', 'Chemistry', 3),
    ('physics', 'Physics', 4)
on conflict (code) do update set name = excluded.name, position = excluded.position;

create table if not exists public.exam_settings (
    singleton boolean primary key default true check (singleton),
    name text not null default 'SparkEd Pulse 2027 CBT Examination',
    jamb_year integer not null default 2027 check (jamb_year = 2027),
    duration_minutes integer not null default 120 check (duration_minutes = 120),
    question_limit integer check (question_limit is null or question_limit >= 4),
    randomize_questions boolean not null default false,
    randomize_options boolean not null default false,
    allow_review boolean not null default true,
    active boolean not null default true,
    pin_hash text,
    updated_by uuid references public.profiles(id),
    updated_at timestamptz not null default now()
);

insert into public.exam_settings (singleton) values (true) on conflict do nothing;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('question-assets', 'question-assets', false, 5242880, array['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'])
on conflict (id) do update set public = false, file_size_limit = 5242880, allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.passages (
    id uuid primary key default gen_random_uuid(),
    subject text not null references public.subjects(code),
    title text,
    content text not null check (char_length(content) between 1 and 30000),
    created_by uuid not null references public.profiles(id),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.questions (
    id uuid primary key default gen_random_uuid(),
    jamb_year integer not null default 2027 check (jamb_year = 2027),
    subject text not null references public.subjects(code),
    topic text check (topic is null or char_length(topic) <= 120),
    question_type public.exam_question_type not null default 'multiple_choice',
    prompt text not null check (char_length(prompt) between 1 and 10000),
    instruction text,
    options jsonb not null check (
        jsonb_typeof(options) = 'object'
        and options ? 'A' and options ? 'B' and options ? 'C' and options ? 'D'
        and char_length(options->>'A') <= 5000
        and char_length(options->>'B') <= 5000
        and char_length(options->>'C') <= 5000
        and char_length(options->>'D') <= 5000
    ),
    passage_id uuid references public.passages(id) on delete set null,
    image_path text,
    image_caption text,
    table_data jsonb check (table_data is null or jsonb_typeof(table_data) = 'object'),
    marks numeric(7,2) not null default 1 check (marks > 0),
    published boolean not null default false,
    created_by uuid not null references public.profiles(id),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.question_keys (
    question_id uuid primary key references public.questions(id) on delete cascade,
    correct_answer char(1) not null check (correct_answer in ('A', 'B', 'C', 'D')),
    explanation text not null default '' check (char_length(explanation) <= 12000),
    updated_by uuid not null references public.profiles(id),
    updated_at timestamptz not null default now()
);

create table if not exists public.attempts (
    id uuid primary key default gen_random_uuid(),
    candidate_id uuid not null unique references public.profiles(id),
    jamb_year integer not null default 2027 check (jamb_year = 2027),
    status text not null default 'in_progress' check (status in ('in_progress', 'submitted')),
    question_ids uuid[] not null check (cardinality(question_ids) > 0),
    started_at timestamptz not null default now(),
    expires_at timestamptz not null,
    submitted_at timestamptz,
    submission_reference text unique,
    submission_key text,
    created_at timestamptz not null default now(),
    check (expires_at > started_at),
    check ((status = 'in_progress' and submitted_at is null) or (status = 'submitted' and submitted_at is not null))
);

create table if not exists public.saved_answers (
    attempt_id uuid not null references public.attempts(id) on delete cascade,
    question_id uuid not null references public.questions(id),
    answer char(1) check (answer is null or answer in ('A', 'B', 'C', 'D')),
    marked_for_review boolean not null default false,
    saved_at timestamptz not null default now(),
    primary key (attempt_id, question_id)
);

create table if not exists public.attempt_questions (
    attempt_id uuid not null references public.attempts(id) on delete cascade,
    question_id uuid not null references public.questions(id),
    position integer not null check (position > 0),
    question_snapshot jsonb not null check (jsonb_typeof(question_snapshot) = 'object'),
    presented_options jsonb not null check (jsonb_typeof(presented_options) = 'object'),
    option_source_map jsonb not null check (jsonb_typeof(option_source_map) = 'object'),
    primary key (attempt_id, question_id),
    unique (attempt_id, position)
);

create table if not exists public.results (
    id uuid primary key default gen_random_uuid(),
    attempt_id uuid not null unique references public.attempts(id),
    candidate_id uuid not null references public.profiles(id),
    status text not null default 'pending' check (status in ('pending', 'reviewed', 'approved', 'published')),
    scores jsonb not null default '{"english":0,"biology":0,"chemistry":0,"physics":0}'::jsonb,
    aggregate numeric(9,2) not null default 0 check (aggregate >= 0),
    review_notes text not null default '',
    reviewed_by uuid references public.profiles(id),
    reviewed_at timestamptz,
    approved_by uuid references public.profiles(id),
    approved_at timestamptz,
    published_by uuid references public.profiles(id),
    published_at timestamptz,
    available_at timestamptz not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    check ((status <> 'approved' and approved_at is null) or (status in ('approved', 'published') and approved_at is not null)),
    check ((status <> 'published' and published_at is null) or (status = 'published' and published_at is not null))
);

create table if not exists public.result_answers (
    result_id uuid not null references public.results(id) on delete cascade,
    question_id uuid not null references public.questions(id),
    selected_answer char(1) check (selected_answer is null or selected_answer in ('A', 'B', 'C', 'D')),
    correct_answer char(1) not null check (correct_answer in ('A', 'B', 'C', 'D')),
    question_snapshot jsonb not null check (jsonb_typeof(question_snapshot) = 'object'),
    presented_options jsonb not null check (jsonb_typeof(presented_options) = 'object'),
    is_correct boolean not null,
    marks numeric(7,2) not null check (marks > 0),
    explanation text not null default '',
    primary key (result_id, question_id)
);

create table if not exists public.app_sessions (
    session_hash char(64) primary key,
    user_id uuid not null references public.profiles(id) on delete cascade,
    expires_at timestamptz not null,
    created_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now()
);

create index if not exists app_sessions_user_idx on public.app_sessions(user_id);
create index if not exists app_sessions_expiry_idx on public.app_sessions(expires_at);
create index if not exists questions_published_subject_idx on public.questions(jamb_year, subject, created_at) where published;
create index if not exists attempts_status_expiry_idx on public.attempts(status, expires_at);
create index if not exists results_status_available_idx on public.results(status, available_at);
create index if not exists saved_answers_attempt_idx on public.saved_answers(attempt_id);

create table if not exists public.email_logs (
    id uuid primary key default gen_random_uuid(),
    candidate_id uuid references public.profiles(id),
    result_id uuid references public.results(id),
    recipient text not null,
    email_type text not null check (email_type in ('result_published', 'admin_result_notice', 'system')),
    provider_id text,
    status text not null default 'pending' check (status in ('pending', 'sent', 'delivered', 'failed')),
    error text,
    sent_at timestamptz,
    created_at timestamptz not null default now()
);

create unique index if not exists email_logs_result_type_unique
    on public.email_logs(result_id, email_type)
    where result_id is not null;

create table if not exists public.audit_logs (
    id bigint generated always as identity primary key,
    actor_id uuid references public.profiles(id),
    action text not null,
    target_type text not null,
    target_id text,
    details jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create table if not exists public.auth_rate_limits (
    key_hash char(64) primary key,
    window_started_at timestamptz not null default now(),
    request_count integer not null default 0 check (request_count >= 0)
);

create or replace function public.consume_rate_limit(p_key_hash text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare allowed boolean;
begin
    insert into public.auth_rate_limits as current_limit (key_hash, window_started_at, request_count)
    values (p_key_hash, now(), 1)
    on conflict (key_hash) do update set
        window_started_at = case
            when current_limit.window_started_at + make_interval(secs => p_window_seconds) <= now() then now()
            else current_limit.window_started_at
        end,
        request_count = case
            when current_limit.window_started_at + make_interval(secs => p_window_seconds) <= now() then 1
            else current_limit.request_count + 1
        end
    returning request_count <= p_limit into allowed;
    return allowed;
end;
$$;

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
    select * into current_attempt from public.attempts where candidate_id = p_candidate_id for update;
    if not found or current_attempt.status <> 'in_progress' then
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
    select * into current_attempt from public.attempts where candidate_id = p_candidate_id for update;
    if not found then
        raise exception using errcode = 'P0001', message = 'No examination attempt found';
    end if;
    if current_attempt.status = 'submitted' then
        return current_attempt;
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
    where true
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

create or replace function public.start_exam_attempt(p_candidate_id uuid, p_pin text)
returns public.attempts
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare settings public.exam_settings%rowtype;
        current_attempt public.attempts%rowtype;
    locked_profile_id uuid;
        selected_ids uuid[];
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

    select * into current_attempt from public.attempts where candidate_id = p_candidate_id for update;
    if found then
        if current_attempt.status = 'in_progress' and current_attempt.expires_at <= now() then
            return public.submit_exam_attempt(p_candidate_id, 'expired:' || current_attempt.id::text, '[]'::jsonb);
        end if;
        return current_attempt;
    end if;

    select * into settings from public.exam_settings where singleton = true;
    if not found or not settings.active then
        raise exception using errcode = 'P0001', message = 'Examination is not currently available';
    end if;
    if settings.pin_hash is null or extensions.crypt(p_pin, settings.pin_hash) <> settings.pin_hash then
        raise exception using errcode = '28000', message = 'The examination PIN is invalid';
    end if;

    if exists (
        select 1
        from public.subjects s
        where not exists (
            select 1 from public.questions q
            where q.subject = s.code and q.jamb_year = settings.jamb_year and q.published
        )
    ) then
        raise exception using errcode = 'P0001', message = 'At least one published question is required for every subject';
    end if;

    if settings.randomize_questions then
        with mandatory as (
            select distinct on (q.subject) q.id
            from public.questions q
            where q.jamb_year = settings.jamb_year and q.published
            order by q.subject, random()
        ), extras as (
            select q.id
            from public.questions q
            where q.jamb_year = settings.jamb_year and q.published
              and not exists (select 1 from mandatory m where m.id = q.id)
            order by random()
            limit greatest(coalesce(settings.question_limit, 1000000) - 4, 0)
        ), selected as (
            select id from mandatory
            union all
            select id from extras
        )
        select array_agg(id order by random()) into selected_ids from selected;
    else
        with mandatory as (
            select distinct on (q.subject) q.id, s.position as subject_position, q.created_at
            from public.questions q
            join public.subjects s on s.code = q.subject
            where q.jamb_year = settings.jamb_year and q.published
            order by q.subject, q.created_at, q.id
        ), extras as (
            select q.id, s.position as subject_position, q.created_at
            from public.questions q
            join public.subjects s on s.code = q.subject
            where q.jamb_year = settings.jamb_year and q.published
              and not exists (select 1 from mandatory m where m.id = q.id)
            order by s.position, q.created_at, q.id
            limit greatest(coalesce(settings.question_limit, 1000000) - 4, 0)
        ), selected as (
            select * from mandatory
            union all
            select * from extras
        )
        select array_agg(id order by subject_position, created_at, id) into selected_ids from selected;
    end if;
    if coalesce(cardinality(selected_ids), 0) = 0 then
        raise exception using errcode = 'P0001', message = 'No published questions are available';
    end if;

    insert into public.attempts (candidate_id, jamb_year, question_ids, started_at, expires_at)
    values (p_candidate_id, settings.jamb_year, selected_ids, now(), now() + make_interval(mins => settings.duration_minutes))
    returning * into current_attempt;
    for question_row in
         select q.id, q.options, q.subject, q.topic, q.question_type, q.prompt, q.instruction,
             p.content as passage, q.image_path, q.image_caption, q.table_data, q.marks
        from unnest(selected_ids) with ordinality as ordered(question_id, position)
        join public.questions q on q.id = ordered.question_id
         left join public.passages p on p.id = q.passage_id
        order by ordered.position
    loop
        position_index := position_index + 1;
        if settings.randomize_options then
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
    insert into public.audit_logs (actor_id, action, target_type, target_id)
    values (p_candidate_id, 'exam.started', 'attempt', current_attempt.id::text);
    return current_attempt;
end;
$$;

alter table public.profiles enable row level security;
alter table public.subjects enable row level security;
alter table public.exam_settings enable row level security;
alter table public.passages enable row level security;
alter table public.questions enable row level security;
alter table public.question_keys enable row level security;
alter table public.attempts enable row level security;
alter table public.saved_answers enable row level security;
alter table public.attempt_questions enable row level security;
alter table public.results enable row level security;
alter table public.result_answers enable row level security;
alter table public.app_sessions enable row level security;
alter table public.email_logs enable row level security;
alter table public.audit_logs enable row level security;
alter table public.auth_rate_limits enable row level security;

grant usage on schema public to anon, authenticated, service_role;
revoke create on schema public from public, anon, authenticated;
revoke all on function public.handle_new_candidate() from public, anon, authenticated;

revoke all on public.profiles, public.exam_settings, public.passages, public.questions, public.question_keys,
    public.attempts, public.saved_answers, public.attempt_questions, public.results, public.result_answers, public.app_sessions,
    public.email_logs, public.audit_logs, public.auth_rate_limits from anon, authenticated;
grant select on public.subjects to anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update, delete on public.profiles, public.subjects, public.exam_settings, public.passages,
    public.questions, public.question_keys, public.attempts, public.saved_answers, public.attempt_questions,
    public.results, public.result_answers, public.app_sessions, public.email_logs, public.audit_logs,
    public.auth_rate_limits to service_role;
grant usage, select, update on sequence public.audit_logs_id_seq to service_role;
revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.save_exam_answer(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.submit_exam_attempt(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.start_exam_attempt(uuid, text) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;
grant execute on function public.save_exam_answer(uuid, uuid, text, boolean) to service_role;
grant execute on function public.submit_exam_attempt(uuid, text, jsonb) to service_role;
grant execute on function public.start_exam_attempt(uuid, text) to service_role;
