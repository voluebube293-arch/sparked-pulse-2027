begin;

alter table public.examinations
    add column if not exists calculator_type text not null default 'scientific',
    add column if not exists calculator_functions jsonb not null default '[]'::jsonb;

do $$ begin
    alter table public.examinations
        add constraint examinations_calculator_type_check
        check (calculator_type in ('basic', 'scientific'));
exception when duplicate_object then null;
end $$;

do $$ begin
    alter table public.examinations
        add constraint examinations_calculator_functions_check
        check (jsonb_typeof(calculator_functions) = 'array');
exception when duplicate_object then null;
end $$;

alter table public.questions
    add column if not exists question_number integer;

do $$ begin
    alter table public.questions
        add constraint questions_question_number_check
        check (question_number is null or question_number between 1 and 1000);
exception when duplicate_object then null;
end $$;

alter table public.passages
    add column if not exists instructions text not null default '';

alter table public.examination_subjects
    add column if not exists instructions text not null default '',
    add column if not exists time_allocation_minutes integer,
    add column if not exists negative_marking numeric(7,2) not null default 0;

do $$ begin
    alter table public.examination_subjects
        add constraint examination_subjects_time_allocation_check
        check (time_allocation_minutes is null or time_allocation_minutes between 1 and 600);
exception when duplicate_object then null;
end $$;

do $$ begin
    alter table public.examination_subjects
        add constraint examination_subjects_negative_marking_check
        check (negative_marking >= 0);
exception when duplicate_object then null;
end $$;

alter table public.email_logs
    add column if not exists subject text,
    add column if not exists body_preview text;

alter table public.email_logs drop constraint if exists email_logs_email_type_check;
alter table public.email_logs add constraint email_logs_email_type_check
    check (email_type in ('result_published', 'admin_result_notice', 'system', 'exam_access', 'admin_message'));

create index if not exists questions_subject_number_idx
    on public.questions(subject, question_number)
    where question_number is not null;

create or replace function public.save_exam_feature_config(
    p_exam_id uuid,
    p_admin_id uuid,
    p_calculator_type text,
    p_calculator_functions jsonb,
    p_subject_rules jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare exam_row public.examinations%rowtype;
        item jsonb;
        v_subject_code text;
        v_instructions text;
        v_time_minutes integer;
        v_deduction numeric;
        allowed_functions text[] := array['percent', 'square_root', 'powers', 'trigonometry', 'inverse_trigonometry', 'logarithms', 'constants', 'memory'];
begin
    if not exists (
        select 1 from public.profiles
        where id = p_admin_id and role = 'admin' and disabled_at is null
    ) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;
    select * into exam_row from public.examinations where id = p_exam_id for update;
    if not found or exam_row.status not in ('draft', 'scheduled') then
        raise exception using errcode = 'P0001', message = 'Only draft or scheduled examinations can be configured';
    end if;
    if p_calculator_type not in ('basic', 'scientific')
        or p_calculator_functions is null
        or p_subject_rules is null
        or jsonb_typeof(p_calculator_functions) <> 'array'
        or jsonb_typeof(p_subject_rules) <> 'array'
        or jsonb_array_length(p_subject_rules) > 4 then
        raise exception using errcode = '22023', message = 'Invalid examination feature configuration';
    end if;
    if exists (
        select 1 from jsonb_array_elements_text(p_calculator_functions) as selected(value)
        where not selected.value = any(allowed_functions)
    ) then
        raise exception using errcode = '22023', message = 'Calculator function selection is invalid';
    end if;
    if exists (
        select 1
        from jsonb_array_elements(p_subject_rules) as rule(value)
        group by rule.value->>'subject'
        having count(*) > 1
    ) then
        raise exception using errcode = '22023', message = 'Each subject may have one rule configuration';
    end if;

    update public.examinations
    set calculator_type = p_calculator_type,
        calculator_functions = p_calculator_functions,
        updated_at = now()
    where id = p_exam_id;

    for item in select value from jsonb_array_elements(p_subject_rules) loop
        v_subject_code := item->>'subject';
        v_instructions := coalesce(item->>'instructions', '');
        v_time_minutes := nullif(item->>'timeAllocationMinutes', '')::integer;
        v_deduction := coalesce(nullif(item->>'negativeMarking', '')::numeric, 0);
        if v_subject_code not in ('english', 'biology', 'chemistry', 'physics')
            or char_length(v_instructions) > 12000
            or (v_time_minutes is not null and v_time_minutes not between 1 and 600)
            or v_deduction < 0
            or not exists (
                select 1 from public.examination_subjects
                where examination_id = p_exam_id and examination_subjects.subject_code = v_subject_code
            ) then
            raise exception using errcode = '22023', message = 'Subject instructions or marking rules are invalid';
        end if;
        update public.examination_subjects
        set instructions = v_instructions,
            time_allocation_minutes = v_time_minutes,
            negative_marking = v_deduction
        where examination_id = p_exam_id
          and examination_subjects.subject_code = v_subject_code;
    end loop;
end;
$$;

create or replace function public.save_admin_question_complete(
    p_question_id uuid,
    p_actor_id uuid,
    p_subject text,
    p_topic text,
    p_question_type public.exam_question_type,
    p_prompt text,
    p_options jsonb,
    p_passage text,
    p_image_path text,
    p_image_caption text,
    p_table_data jsonb,
    p_marks numeric,
    p_correct_answer text,
    p_explanation text,
    p_published boolean,
    p_instruction text,
    p_question_number integer,
    p_passage_instructions text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare saved_id uuid;
        saved_passage_id uuid;
begin
    if p_instruction is not null and char_length(p_instruction) > 12000 then
        raise exception using errcode = '22023', message = 'Question instructions must be 12,000 characters or fewer';
    end if;
    if p_passage_instructions is not null and char_length(p_passage_instructions) > 12000 then
        raise exception using errcode = '22023', message = 'Passage instructions must be 12,000 characters or fewer';
    end if;
    if p_question_number is not null and p_question_number not between 1 and 1000 then
        raise exception using errcode = '22023', message = 'Question number must be between 1 and 1000';
    end if;
    if p_question_number is not null then
        perform pg_advisory_xact_lock(hashtextextended('question-number:' || p_subject || ':' || p_question_number::text, 0));
    end if;
    perform pg_advisory_xact_lock(hashtextextended('question-text:' || p_subject || ':' || lower(btrim(p_prompt)), 0));
    if p_question_number is not null and exists (
        select 1 from public.questions
        where subject = p_subject
          and question_number = p_question_number
          and id is distinct from p_question_id
    ) then
        raise exception using errcode = '23505', message = 'Question number is already used in this subject';
    end if;
    if exists (
        select 1 from public.questions
        where subject = p_subject
          and lower(btrim(prompt)) = lower(btrim(p_prompt))
          and id is distinct from p_question_id
    ) then
        raise exception using errcode = '23505', message = 'Duplicate question text in this subject';
    end if;

    saved_id := public.save_admin_question(
        p_question_id, p_actor_id, p_subject, p_topic, p_question_type, p_prompt,
        p_options, p_passage, p_image_path, p_image_caption, p_table_data, p_marks,
        p_correct_answer, p_explanation, p_published
    );
    update public.questions
    set instruction = coalesce(p_instruction, ''),
        question_number = p_question_number,
        updated_at = now()
    where id = saved_id
    returning passage_id into saved_passage_id;
    if saved_passage_id is not null then
        update public.passages
        set instructions = coalesce(p_passage_instructions, ''),
            updated_at = now()
        where id = saved_passage_id;
    end if;
    return saved_id;
end;
$$;

revoke all on function public.save_exam_feature_config(uuid, uuid, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_exam_feature_config(uuid, uuid, text, jsonb, jsonb) to service_role;
revoke all on function public.save_admin_question_complete(uuid, uuid, text, text, public.exam_question_type, text, jsonb, text, text, text, jsonb, numeric, text, text, boolean, text, integer, text) from public, anon, authenticated;
grant execute on function public.save_admin_question_complete(uuid, uuid, text, text, public.exam_question_type, text, jsonb, text, text, text, jsonb, numeric, text, text, boolean, text, integer, text) to service_role;

create or replace function public.reorder_exam_questions(p_exam_id uuid, p_admin_id uuid, p_question_ids uuid[])
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare exam_row public.examinations%rowtype;
begin
    if not exists (
        select 1 from public.profiles
        where id = p_admin_id and role = 'admin' and disabled_at is null
    ) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;
    select * into exam_row from public.examinations where id = p_exam_id for update;
    if not found or exam_row.status not in ('draft', 'scheduled') then
        raise exception using errcode = 'P0001', message = 'Only draft or scheduled examinations can be reordered';
    end if;
    if p_question_ids is null
        or cardinality(p_question_ids) > exam_row.question_count
        or cardinality(p_question_ids) <> (select count(distinct question_id) from unnest(p_question_ids) as selected(question_id))
        or cardinality(p_question_ids) <> (select count(*) from public.examination_questions where examination_id = p_exam_id)
        or exists (
            select 1
            from unnest(p_question_ids) as selected(question_id)
            left join public.examination_questions assigned
                on assigned.examination_id = p_exam_id and assigned.question_id = selected.question_id
            where assigned.question_id is null
        ) then
        raise exception using errcode = '22023', message = 'The question order must include each currently assigned question exactly once';
    end if;

    update public.examination_questions
    set position = position + 10000
    where examination_id = p_exam_id;
    update public.examination_questions assigned
    set position = selected.position::integer
    from unnest(p_question_ids) with ordinality as selected(question_id, position)
    where assigned.examination_id = p_exam_id
      and assigned.question_id = selected.question_id;
    insert into public.audit_logs(actor_id, action, target_type, target_id)
    values (p_admin_id, 'exam.questions_reordered', 'examination', p_exam_id::text);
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
        'english', greatest(0, coalesce(sum(case when q.subject = 'english' and ra.is_correct then ra.marks else 0 end), 0)
            - coalesce(sum(case when q.subject = 'english' and ra.selected_answer is not null and not ra.is_correct then coalesce(es.negative_marking, 0) else 0 end), 0)),
        'biology', greatest(0, coalesce(sum(case when q.subject = 'biology' and ra.is_correct then ra.marks else 0 end), 0)
            - coalesce(sum(case when q.subject = 'biology' and ra.selected_answer is not null and not ra.is_correct then coalesce(es.negative_marking, 0) else 0 end), 0)),
        'chemistry', greatest(0, coalesce(sum(case when q.subject = 'chemistry' and ra.is_correct then ra.marks else 0 end), 0)
            - coalesce(sum(case when q.subject = 'chemistry' and ra.selected_answer is not null and not ra.is_correct then coalesce(es.negative_marking, 0) else 0 end), 0)),
        'physics', greatest(0, coalesce(sum(case when q.subject = 'physics' and ra.is_correct then ra.marks else 0 end), 0)
            - coalesce(sum(case when q.subject = 'physics' and ra.selected_answer is not null and not ra.is_correct then coalesce(es.negative_marking, 0) else 0 end), 0))
    ), greatest(0, coalesce(sum(case when ra.is_correct then ra.marks else 0 end), 0)
        - coalesce(sum(case when ra.selected_answer is not null and not ra.is_correct then coalesce(es.negative_marking, 0) else 0 end), 0))
    into totals, earned
    from public.result_answers ra
    join public.questions q on q.id = ra.question_id
    left join public.examination_subjects es
        on es.examination_id = current_attempt.exam_id
       and es.subject_code = q.subject
    where ra.result_id = new_result_id;

    update public.results set scores = totals, aggregate = earned, updated_at = now() where id = new_result_id;
    insert into public.audit_logs (actor_id, action, target_type, target_id)
    values (p_candidate_id, 'exam.submitted', 'attempt', current_attempt.id::text);
    return current_attempt;
end;
$$;

revoke all on function public.submit_exam_attempt(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.submit_exam_attempt(uuid, text, jsonb) to service_role;
revoke all on function public.reorder_exam_questions(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.reorder_exam_questions(uuid, uuid, uuid[]) to service_role;

commit;
