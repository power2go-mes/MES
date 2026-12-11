-- Harden quarantine dispositions and serialize production-order release counters.
-- Existing rows are not changed by this migration.

create or replace function public.release_battery_transaction(
    p_battery_id text
) returns jsonb as $$
declare
    v_battery record;
    v_order record;
    v_completed integer;
    v_module_count integer;
    v_passed_module_tests integer;
    v_battery_tests_passed boolean;
begin
    perform public.require_permission('MANAGE_PRODUCTION');
    select * into v_battery from public.batteries where id = p_battery_id for update;
    if not found then raise exception 'Battery % not found', p_battery_id; end if;
    if v_battery.status in ('RELEASED', 'FINISHED') then
        raise exception 'Battery has already been released';
    end if;

    if exists (
        select 1 from public.quarantine_records q
        where q.status in ('OPEN', 'RESOLVED')
          and upper(coalesce(q.disposed_of_as, '')) = 'REWORK'
          and (
            (q.entity_type = 'BATTERY' and q.entity_id = p_battery_id)
            or (q.entity_type = 'MODULE' and exists (select 1 from public.modules m where m.id = q.entity_id and m.battery_id = p_battery_id))
            or (q.entity_type = 'CELL' and exists (
              select 1 from public.module_cells mc join public.modules m on m.id = mc.module_id
              where mc.cell_id = q.entity_id and m.battery_id = p_battery_id
            ))
          )
    ) then
        raise exception 'Battery cannot be released while a component is pending rework';
    end if;

    select count(*) into v_module_count from public.modules where battery_id = p_battery_id;
    if v_module_count = 0 then raise exception 'Battery has no modules assigned'; end if;
    select count(*) into v_passed_module_tests
    from public.modules m
    where m.battery_id = p_battery_id
      and (m.qc_result_json->>'status' = 'PASSED' or exists (
        select 1 from public.module_tests mt where mt.module_id = m.id and mt.test_type = 'QC' and mt.passed = true
      ));
    if v_passed_module_tests < v_module_count then
        raise exception 'Not all modules have passed QC inspection (% of % passed)', v_passed_module_tests, v_module_count;
    end if;
    if v_battery.bms_id is null and v_battery.bmu_id is null then
        raise exception 'Battery requires an assigned BMS or BMU';
    end if;
    select exists(select 1 from public.battery_tests where battery_id = p_battery_id and passed = true and test_type = 'EOL') into v_battery_tests_passed;
    if not v_battery_tests_passed then raise exception 'Battery has not passed final EOL test'; end if;

    update public.batteries set status = 'RELEASED', lifecycle_status = 'IN_STOCK', current_step = 'RELEASED', progress_percent = 100, updated_at = now() where id = p_battery_id;
    insert into public.release_records (id, battery_id, released_by, released_at, release_notes, checklist_json)
    values ('rel-' || gen_random_uuid()::text, p_battery_id, auth.uid(), now(), 'Released through final QC sign-off', '{}'::jsonb);

    if v_battery.production_order_id is not null then
        -- Lock the order row before reading counters so concurrent releases cannot overwrite one another.
        select * into v_order from public.production_orders where id = v_battery.production_order_id for update;
        if found then
            v_completed := coalesce(v_order.quantity_completed, 0) + 1;
            update public.production_orders
            set quantity_completed = v_completed,
                quantity_in_process = greatest(coalesce(quantity_in_process, 0) - 1, 0),
                status = case when v_completed >= target_quantity then 'COMPLETED'::order_status else 'IN_PROCESS'::order_status end,
                updated_at = now()
            where id = v_battery.production_order_id;
        end if;
    end if;

    insert into public.audit_logs (entity_type, entity_id, action, actor, result, details)
    values ('BATTERY', p_battery_id, 'RELEASE', coalesce(auth.uid()::text, 'SYSTEM'), 'SUCCESS', 'Battery released successfully');
    perform public.record_genealogy_event('BATTERY', p_battery_id, 'RELEASED', null, null, jsonb_build_object('release_recorded', true));
    select * into v_battery from public.batteries where id = p_battery_id;
    return to_jsonb(v_battery);
end;
$$ language plpgsql security definer;

create or replace function public.resolve_quarantine_transaction(
    p_quarantine_id text,
    p_disposition text,
    p_notes text
) returns jsonb as $$
declare
    v_record record;
    v_parent_battery_id text;
    v_disposition text := upper(trim(p_disposition));
begin
    perform public.require_permission('MANAGE_PRODUCTION');
    if v_disposition not in ('RELEASE_APPROVED', 'SCRAP', 'REWORK') then
        raise exception 'Unsupported quarantine disposition %', p_disposition;
    end if;
    select * into v_record from public.quarantine_records where id = p_quarantine_id for update;
    if not found then raise exception 'Quarantine record % not found', p_quarantine_id; end if;
    if v_record.status = 'RESOLVED' then raise exception 'Quarantine record % is already resolved', p_quarantine_id; end if;

    if v_record.entity_type = 'CELL' then
        select m.battery_id into v_parent_battery_id
        from public.module_cells mc join public.modules m on m.id = mc.module_id
        where mc.cell_id = v_record.entity_id limit 1;
    elsif v_record.entity_type = 'MODULE' then
        select battery_id into v_parent_battery_id from public.modules where id = v_record.entity_id;
    elsif v_record.entity_type in ('BMS', 'BMU') then
        if v_record.entity_type = 'BMS' then select reserved_for_battery_id into v_parent_battery_id from public.bms_units where id = v_record.entity_id;
        else select reserved_for_battery_id into v_parent_battery_id from public.bmu_units where id = v_record.entity_id;
        end if;
    elsif v_record.entity_type = 'BATTERY' then
        v_parent_battery_id := v_record.entity_id;
    end if;

    update public.quarantine_records
    set status = 'RESOLVED', disposed_of_as = v_disposition, disposition_notes = p_notes,
        resolved_by = auth.uid(), resolved_at = now()
    where id = p_quarantine_id;

    if v_disposition = 'SCRAP' then
        if v_record.entity_type = 'CELL' then update public.cells set status = 'REJECTED'::cell_status, lifecycle_status = 'SCRAP' where id = v_record.entity_id;
        elsif v_record.entity_type = 'MODULE' then update public.modules set status = 'FAILED'::module_status, lifecycle_status = 'SCRAP', updated_at = now() where id = v_record.entity_id;
        elsif v_record.entity_type = 'BATTERY' then update public.batteries set status = 'QUARANTINED'::battery_status, lifecycle_status = 'SCRAP', current_step = 'SCRAP', updated_at = now() where id = v_record.entity_id;
        elsif v_record.entity_type = 'BMS' then update public.bms_units set status = 'FAILED'::controller_status where id = v_record.entity_id;
        elsif v_record.entity_type = 'BMU' then update public.bmu_units set status = 'FAILED'::controller_status where id = v_record.entity_id;
        end if;
    elsif v_disposition = 'REWORK' then
        -- Rework is not a release. Keep the component unavailable until a later repair/retest flow creates a new approval.
        if v_record.entity_type = 'CELL' then update public.cells set status = 'QUARANTINED'::cell_status, lifecycle_status = 'DAMAGE' where id = v_record.entity_id;
        elsif v_record.entity_type = 'MODULE' then update public.modules set status = 'FAILED'::module_status, lifecycle_status = 'DAMAGE', updated_at = now() where id = v_record.entity_id;
        elsif v_record.entity_type = 'BATTERY' then update public.batteries set status = 'QUARANTINED'::battery_status, lifecycle_status = 'DAMAGE', updated_at = now() where id = v_record.entity_id;
        elsif v_record.entity_type = 'BMS' then update public.bms_units set status = 'QUARANTINED'::controller_status where id = v_record.entity_id;
        elsif v_record.entity_type = 'BMU' then update public.bmu_units set status = 'QUARANTINED'::controller_status where id = v_record.entity_id;
        end if;
    else
        if v_record.entity_type = 'CELL' then update public.cells set status = case when v_parent_battery_id is null then 'AVAILABLE'::cell_status else 'RESERVED'::cell_status end, lifecycle_status = case when v_parent_battery_id is null then 'FLOOR_STOCK' else 'IN_PACK' end, reserved_for_battery_id = v_parent_battery_id where id = v_record.entity_id;
        elsif v_record.entity_type = 'MODULE' then update public.modules set status = 'PASSED'::module_status, updated_at = now() where id = v_record.entity_id;
        elsif v_record.entity_type = 'BATTERY' then update public.batteries set status = 'IN_PROCESS'::battery_status, lifecycle_status = 'IN_PROCESS', updated_at = now() where id = v_record.entity_id;
        elsif v_record.entity_type = 'BMS' then update public.bms_units set status = case when reserved_for_battery_id is not null then 'ASSIGNED'::controller_status else 'AVAILABLE'::controller_status end where id = v_record.entity_id;
        elsif v_record.entity_type = 'BMU' then update public.bmu_units set status = case when reserved_for_battery_id is not null then 'ASSIGNED'::controller_status else 'AVAILABLE'::controller_status end where id = v_record.entity_id;
        end if;
    end if;

    -- Any failed/rework child keeps its parent battery quarantined until separately cleared.
    if v_parent_battery_id is not null and v_disposition in ('SCRAP', 'REWORK') and v_record.entity_type <> 'BATTERY' then
        update public.batteries set status = 'QUARANTINED'::battery_status, lifecycle_status = 'DAMAGE', updated_at = now() where id = v_parent_battery_id;
        if not exists (select 1 from public.quarantine_records where entity_type = 'BATTERY' and entity_id = v_parent_battery_id and status = 'OPEN') then
            insert into public.quarantine_records (id, entity_type, entity_id, reason, status, created_at)
            values ('qr-' || gen_random_uuid()::text, 'BATTERY', v_parent_battery_id, 'Child component requires rework or was scrapped', 'OPEN', null, now());
        end if;
    end if;

    insert into public.audit_logs (entity_type, entity_id, action, actor, result, details)
    values (v_record.entity_type, v_record.entity_id, 'RESOLVE_QUARANTINE', coalesce(auth.uid()::text, 'SYSTEM'), 'SUCCESS', 'Disposition: ' || v_disposition || ' Notes: ' || p_notes);
    select * into v_record from public.quarantine_records where id = p_quarantine_id;
    return to_jsonb(v_record);
end;
$$ language plpgsql security definer;
