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

-- Hotfix 2026-11-26 (rev 3): candidate PINs must now be exactly eight numeric
-- digits (0-9). The previous validation required a 16-character hexadecimal
-- PIN, so 8-digit PINs were rejected with "Generated examination credentials
-- are invalid". The legacy 16-character format is still accepted so existing
-- issued credentials keep working. Run this whole file once in the Supabase
-- SQL editor, then retry PIN generation.
--
-- Hotfix 2026-11-14 (rev 2): fixes Postgres error 42702 ("column reference
-- "candidate_id" is ambiguous") in issue_exam_access_batch. The function's
-- RETURNS TABLE names (candidate_id, credential_version, ...) collide with
-- same-named columns inside the function body — both in the attempts check
-- and in the INSERT ... ON CONFLICT ... RETURNING statement — which made
-- credential generation fail with the generic "Unable to issue examination
-- credentials." message on every attempt. The #variable_conflict use_column
-- directive makes PL/pgSQL resolve those names to the table columns.
-- Run this whole file once in the Supabase SQL editor, then retry PIN generation.
