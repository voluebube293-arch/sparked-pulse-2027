create or replace function public.set_exam_pin(p_pin text, p_admin_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
    if not exists (select 1 from public.profiles where id = p_admin_id and role = 'admin' and disabled_at is null) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;
    if p_pin is null or p_pin !~ '^[0-9]{8}$' then
        raise exception using errcode = '22023', message = 'PIN must contain exactly eight digits';
    end if;
    update public.exam_settings
    set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), updated_by = p_admin_id, updated_at = now()
    where singleton = true;
end;
$$;

create or replace function public.save_admin_question(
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
    p_published boolean
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare new_passage_id uuid;
        saved_id uuid;
        existing_passage_id uuid;
begin
    if not exists (select 1 from public.profiles where id = p_actor_id and role = 'admin' and disabled_at is null) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;
    if p_correct_answer not in ('A', 'B', 'C', 'D') then
        raise exception using errcode = '22023', message = 'A correct answer is required';
    end if;

    if p_passage is not null and char_length(trim(p_passage)) > 0 then
        if p_question_id is not null then
            select passage_id into existing_passage_id from public.questions where id = p_question_id for update;
        end if;
        if existing_passage_id is not null and (select count(*) from public.questions where passage_id = existing_passage_id) = 1 then
            update public.passages
            set subject = p_subject, content = trim(p_passage), updated_at = now()
            where id = existing_passage_id
            returning id into new_passage_id;
        else
            insert into public.passages(subject, content, created_by)
            values (p_subject, trim(p_passage), p_actor_id)
            returning id into new_passage_id;
        end if;
    end if;

    if p_question_id is null then
        insert into public.questions (subject, topic, question_type, prompt, options, passage_id, image_path, image_caption, table_data, marks, published, created_by)
        values (p_subject, nullif(trim(p_topic), ''), p_question_type, trim(p_prompt), p_options, new_passage_id, p_image_path, nullif(trim(p_image_caption), ''), p_table_data, p_marks, coalesce(p_published, false), p_actor_id)
        returning id into saved_id;
    else
        update public.questions set
            subject = p_subject,
            topic = nullif(trim(p_topic), ''),
            question_type = p_question_type,
            prompt = trim(p_prompt),
            options = p_options,
            passage_id = new_passage_id,
            image_path = p_image_path,
            image_caption = nullif(trim(p_image_caption), ''),
            table_data = p_table_data,
            marks = p_marks,
            published = coalesce(p_published, false),
            updated_at = now()
        where id = p_question_id
        returning id into saved_id;
        if saved_id is null then
            raise exception using errcode = 'P0002', message = 'Question not found';
        end if;
    end if;

    insert into public.question_keys(question_id, correct_answer, explanation, updated_by)
    values (saved_id, p_correct_answer, coalesce(p_explanation, ''), p_actor_id)
    on conflict (question_id) do update set
        correct_answer = excluded.correct_answer,
        explanation = excluded.explanation,
        updated_by = excluded.updated_by,
        updated_at = now();

    insert into public.audit_logs(actor_id, action, target_type, target_id)
    values (p_actor_id, case when p_question_id is null then 'question.created' else 'question.updated' end, 'question', saved_id::text);
    return saved_id;
end;
$$;

revoke all on function public.set_exam_pin(text, uuid) from public, anon, authenticated;
revoke all on function public.save_admin_question(uuid, uuid, text, text, public.exam_question_type, text, jsonb, text, text, text, jsonb, numeric, text, text, boolean) from public, anon, authenticated;
grant execute on function public.set_exam_pin(text, uuid) to service_role;
grant execute on function public.save_admin_question(uuid, uuid, text, text, public.exam_question_type, text, jsonb, text, text, text, jsonb, numeric, text, text, boolean) to service_role;
