begin;

alter table public.profiles
    add column if not exists candidate_number text not null
        default ('SP27-CAND-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
    add column if not exists phone_number text not null default '',
    add column if not exists whatsapp_number text not null default '',
    add column if not exists whatsapp_updates_consent boolean not null default false,
    add column if not exists whatsapp_consent_updated_at timestamptz,
    add column if not exists phone_number_verified_at timestamptz,
    add column if not exists whatsapp_number_verified_at timestamptz,
    add column if not exists institution text not null default '';

create unique index if not exists profiles_candidate_number_unique
    on public.profiles(candidate_number);

alter table public.examinations
    add column if not exists venue text not null default 'Online examination',
    add column if not exists checkin_required boolean not null default true,
    add column if not exists fullscreen_required boolean not null default false,
    add column if not exists tab_warning_enabled boolean not null default true;

create table if not exists public.examination_checkins (
    id uuid primary key default gen_random_uuid(),
    examination_id uuid not null references public.examinations(id) on delete cascade,
    candidate_id uuid not null references public.profiles(id) on delete cascade,
    acknowledged_instructions_at timestamptz not null,
    confirmed_at timestamptz not null default now(),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (examination_id, candidate_id)
);

create table if not exists public.examination_security_events (
    id uuid primary key default gen_random_uuid(),
    examination_id uuid references public.examinations(id) on delete set null,
    candidate_id uuid not null references public.profiles(id) on delete cascade,
    event_type text not null check (event_type in (
        'checkin_confirmed',
        'details_reported',
        'authentication_failure',
        'exam_started',
        'exam_submitted',
        'tab_hidden',
        'fullscreen_exit'
    )),
    details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
    occurred_at timestamptz not null default now()
);

create index if not exists examination_checkins_candidate_idx
    on public.examination_checkins(candidate_id, examination_id);
create index if not exists examination_security_events_exam_time_idx
    on public.examination_security_events(examination_id, occurred_at desc);
create index if not exists examination_security_events_candidate_time_idx
    on public.examination_security_events(candidate_id, occurred_at desc);

alter table public.examination_checkins enable row level security;
alter table public.examination_security_events enable row level security;
revoke all on public.examination_checkins, public.examination_security_events from anon, authenticated;
grant select, insert, update, delete on public.examination_checkins, public.examination_security_events to service_role;
grant select, insert, update, delete on public.profiles, public.examinations to service_role;

create or replace function public.save_exam_checkin_config(
    p_exam_id uuid,
    p_admin_id uuid,
    p_venue text,
    p_checkin_required boolean,
    p_fullscreen_required boolean,
    p_tab_warning_enabled boolean
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
    if not exists (
        select 1 from public.profiles
        where id = p_admin_id and role = 'admin' and disabled_at is null
    ) then
        raise exception using errcode = '28000', message = 'Administrator access required';
    end if;

    update public.examinations
    set venue = left(trim(coalesce(p_venue, 'Online examination')), 240),
        checkin_required = coalesce(p_checkin_required, true),
        fullscreen_required = coalesce(p_fullscreen_required, false),
        tab_warning_enabled = coalesce(p_tab_warning_enabled, true),
        updated_by = p_admin_id,
        updated_at = now()
    where id = p_exam_id
      and status in ('draft', 'scheduled');

    if not found then
        raise exception using errcode = 'P0002', message = 'Editable examination not found';
    end if;
end;
$$;

revoke all on function public.save_exam_checkin_config(uuid, uuid, text, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.save_exam_checkin_config(uuid, uuid, text, boolean, boolean, boolean) to service_role;

commit;
