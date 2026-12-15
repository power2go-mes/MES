create table if not exists public.application_error_events (
    id uuid primary key default gen_random_uuid(),
    occurred_at timestamptz not null default now(),
    actor_id uuid references public.profiles(id) on delete set null,
    source text not null check (source in ('BROWSER', 'API', 'DATABASE')),
    severity text not null check (severity in ('WARNING', 'ERROR')),
    error_code text,
    message text not null,
    route text,
    http_method text,
    http_status integer
);

create index if not exists idx_application_error_events_occurred_at
    on public.application_error_events(occurred_at desc);
create index if not exists idx_application_error_events_severity
    on public.application_error_events(severity, occurred_at desc);

alter table public.application_error_events enable row level security;

drop policy if exists "Read Application Errors" on public.application_error_events;
create policy "Read Application Errors"
    on public.application_error_events
    for select
    using (public.has_permission('READ_MES') or public.has_permission('ALL'));

drop policy if exists "Write Application Errors" on public.application_error_events;
create policy "Write Application Errors"
    on public.application_error_events
    for insert
    with check (actor_id = auth.uid() and (public.has_permission('READ_MES') or public.has_permission('ALL')));

revoke all on public.application_error_events from anon, authenticated;
grant select, insert on public.application_error_events to authenticated;

do $$
begin
    if not exists (
        select 1
        from pg_policies
        where schemaname = 'public'
          and tablename = 'cell_tests'
          and policyname = 'Read Cell Tests'
    ) then
        create policy "Read Cell Tests"
            on public.cell_tests
            for select
            using (public.has_permission('READ_MES') or public.has_permission('ALL'));
    end if;
end;
$$;

create or replace function public.get_application_issue_import_rows(p_offset integer default 0, p_limit integer default 100)
returns table (id text, import_id text, error_message text, created_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
begin
    if not (public.has_permission('READ_MES') or public.has_permission('ALL')) then
        raise exception using errcode = '42501', message = 'Permission denied';
    end if;
    return query
    select r.id, r.import_id, r.error_message, r.created_at
    from public.supplier_import_rows r
    where r.status = 'INVALID'
    order by r.created_at desc
    offset greatest(coalesce(p_offset, 0), 0)
    limit least(greatest(coalesce(p_limit, 100), 1), 100);
end;
$$;

revoke all on function public.get_application_issue_import_rows(integer, integer) from public, anon;
grant execute on function public.get_application_issue_import_rows(integer, integer) to authenticated;
