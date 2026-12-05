-- Saves pack additions, removals, slot order, and rack location atomically.
-- Removed packs and their attached modules/cells return to IN_STOCK lifecycle.
create or replace function public.save_rack_pack_layout_transaction(
    p_rack_id text,
    p_battery_ids text[],
    p_location text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_rack public.racks%rowtype;
    v_voltage_type text;
    v_shell_type text;
    v_pack_code text;
    v_pack_kwh numeric(6,2);
    v_max_slots integer;
    v_current_ids text[];
    v_removed_ids text[];
    v_added_ids text[];
    v_removed_serials jsonb;
    v_pack_count integer;
    v_actual_kwh numeric(8,2);
    v_power_label text;
    v_slot record;
begin
    perform public.require_permission('MANAGE_PRODUCTION');

    if nullif(trim(p_rack_id), '') is null then
        raise exception 'Rack ID is required.';
    end if;
    if p_battery_ids is null or cardinality(p_battery_ids) = 0 then
        raise exception 'A rack must retain at least one battery pack.';
    end if;
    if array_position(p_battery_ids, null) is not null or
       (select count(*) from unnest(p_battery_ids) as requested(id)) <>
       (select count(distinct id) from unnest(p_battery_ids) as requested(id)) then
        raise exception 'The selected pack list contains an empty or duplicate ID.';
    end if;
    if nullif(trim(p_location), '') is null then
        raise exception 'Rack location is required.';
    end if;

    select * into v_rack
      from public.racks
     where id = p_rack_id
     for update;
    if not found then raise exception 'Rack % was not found.', p_rack_id; end if;
    if v_rack.status <> 'IN_STOCK' then
        raise exception 'Only an in-stock rack can be edited. Current status: %.', v_rack.status;
    end if;
    if nullif(trim(coalesce(v_rack.issued_to_person, '')), '') is not null then
        raise exception 'This rack is currently issued and cannot be edited.';
    end if;

    v_voltage_type := upper(coalesce(v_rack.voltage_type,
        case when v_rack.required_pack_template_code = 'PACK_7_5KWH' then 'HV' else 'LV' end));
    v_shell_type := upper(coalesce(v_rack.shell_type,
        case when v_rack.rack_template_code like '%CABINET%' then 'CABINET' else 'RACK' end));
    if v_voltage_type not in ('LV', 'HV') then
        raise exception 'Rack voltage type is invalid and cannot be edited safely.';
    end if;
    if v_shell_type not in ('RACK', 'CABINET') then
        raise exception 'Rack shell type is invalid and cannot be edited safely.';
    end if;

    v_pack_code := case when v_voltage_type = 'HV' then 'PACK_7_5KWH' else 'PACK_5KWH' end;
    v_pack_kwh := case when v_voltage_type = 'HV' then 7.5 else 5.0 end;

    select coalesce(
               nullif(v_rack.max_pack_capacity, 0), shell.max_slots,
               case
                   when coalesce(v_rack.actual_capacity_kwh, 0) >= 75 then 10
                   when coalesce(v_rack.actual_capacity_kwh, 0) in (52.5, 67.5) then 9
                   when coalesce(v_rack.actual_capacity_kwh, 0) >= 60 then 8
                   when coalesce(v_rack.actual_capacity_kwh, 0) >= 45 then 6
                   when v_voltage_type = 'HV' then 10
                   else 5
               end
           )
      into v_max_slots
      from (select 1) seed
      left join public.rack_shell_templates shell on shell.id = v_rack.shell_template_id;

    if cardinality(p_battery_ids) > v_max_slots then
        raise exception 'This rack accepts at most % packs.', v_max_slots;
    end if;

    select coalesce(array_agg(rp.battery_id order by rp.pack_slot_index), array[]::text[])
      into v_current_ids
      from public.rack_packs rp
     where rp.rack_id = p_rack_id;
    if v_rack.installed_pack_count is not null and v_rack.installed_pack_count <> cardinality(v_current_ids) then
        raise exception 'Rack pack count does not match its installed pack links; resolve that mismatch before editing.';
    end if;

    select coalesce(array_agg(id), array[]::text[]) into v_removed_ids
      from unnest(v_current_ids) as current_pack(id)
     where not (id = any(p_battery_ids));
    select coalesce(array_agg(id), array[]::text[]) into v_added_ids
      from unnest(p_battery_ids) as requested(id)
     where not (id = any(v_current_ids));

    -- Lock all affected battery rows in a stable order before validation or writes.
    perform b.id
      from public.batteries b
     where b.id = any(v_current_ids || p_battery_ids)
     order by b.id
     for update;
    if (select count(*) from public.batteries where id = any(p_battery_ids)) <> cardinality(p_battery_ids) then
        raise exception 'One or more selected packs no longer exist.';
    end if;
    if exists (select 1 from public.rack_packs rp where rp.battery_id = any(v_added_ids)) then
        raise exception 'One or more selected packs are already assigned to another rack/cabinet.';
    end if;
    if exists (
        select 1 from public.batteries b
         where b.id = any(v_removed_ids)
           and nullif(trim(coalesce(b.issued_to_person, '')), '') is not null
    ) then
        raise exception 'An installed pack is issued and cannot be removed from the rack.';
    end if;

    for v_slot in
        select b.id, b.serial_number, b.status, b.pack_template_code, b.issued_to_person, pt.capacity_kwh
          from unnest(p_battery_ids) with ordinality as requested(id, ordinal)
          join public.batteries b on b.id = requested.id
          left join public.product_templates pt on pt.id = b.product_id
         order by requested.ordinal
    loop
        if v_slot.id = any(v_added_ids) then
            if v_slot.status not in ('RELEASED', 'FINISHED', 'WAREHOUSE') then
                raise exception 'Pack % is not in released/finished/warehouse status.', v_slot.serial_number;
            end if;
            if nullif(trim(coalesce(v_slot.issued_to_person, '')), '') is not null then
                raise exception 'Pack % is currently issued.', v_slot.serial_number;
            end if;
        end if;
        if v_slot.id = any(v_added_ids) then
            if v_voltage_type = 'LV' and (
                coalesce(v_slot.pack_template_code, '') = 'PACK_7_5KWH' or coalesce(v_slot.capacity_kwh, 5.0) >= 7.0
            ) then
                raise exception 'Pack % is not compatible with this LV rack; only 5 kWh packs are allowed.', v_slot.serial_number;
            end if;
            if v_voltage_type = 'HV' and (
                coalesce(v_slot.pack_template_code, '') = 'PACK_5KWH' or coalesce(v_slot.capacity_kwh, 7.5) < 7.0
            ) then
                raise exception 'Pack % is not compatible with this HV rack; only 7.5 kWh packs are allowed.', v_slot.serial_number;
            end if;
        end if;
    end loop;

    if p_battery_ids is distinct from v_current_ids then
        -- Move links to a temporary, unused range so unique slot indexes remain valid while reordering.
        update public.rack_packs
           set pack_slot_index = pack_slot_index + v_max_slots + 1
         where rack_id = p_rack_id;

        delete from public.rack_packs
         where rack_id = p_rack_id and battery_id = any(v_removed_ids);

        for v_slot in
            select requested.id, requested.ordinal::integer - 1 as slot_index
              from unnest(p_battery_ids) with ordinality as requested(id, ordinal)
             order by requested.ordinal
        loop
            if v_slot.id = any(v_current_ids) then
                update public.rack_packs
                   set pack_slot_index = v_slot.slot_index
                 where rack_id = p_rack_id and battery_id = v_slot.id;
            else
                insert into public.rack_packs(rack_id, battery_id, pack_slot_index)
                values (p_rack_id, v_slot.id, v_slot.slot_index);
                update public.batteries set lifecycle_status = 'IN_RACK', updated_at = now() where id = v_slot.id;
                update public.modules set lifecycle_status = 'IN_RACK', updated_at = now() where battery_id = v_slot.id;
                update public.cells c
                   set lifecycle_status = 'IN_RACK', updated_at = now()
                 where c.reserved_for_battery_id = v_slot.id
                    or exists (
                        select 1 from public.module_cells mc
                        join public.modules m on m.id = mc.module_id
                        where mc.cell_id = c.id and m.battery_id = v_slot.id
                    );
                perform public.record_genealogy_event(
                    'BATTERY', v_slot.id, 'ASSIGNED_TO_RACK', 'RACK', p_rack_id,
                    jsonb_build_object('slot_index', v_slot.slot_index)
                );
            end if;
        end loop;
    end if;

    update public.batteries set lifecycle_status = 'IN_STOCK', updated_at = now()
     where id = any(v_removed_ids);
    update public.modules set lifecycle_status = 'IN_STOCK', updated_at = now()
     where battery_id = any(v_removed_ids);
    update public.cells c
       set lifecycle_status = 'IN_STOCK', updated_at = now()
     where c.reserved_for_battery_id = any(v_removed_ids)
        or exists (
            select 1 from public.module_cells mc
            join public.modules m on m.id = mc.module_id
            where mc.cell_id = c.id and m.battery_id = any(v_removed_ids)
        );

    v_pack_count := cardinality(p_battery_ids);
    v_actual_kwh := v_pack_count * v_pack_kwh;
    v_power_label := case
        when v_actual_kwh = floor(v_actual_kwh) then v_actual_kwh::integer::text
        else trim(to_char(v_actual_kwh, 'FM999999990.0'))
    end;

    update public.racks
       set location = trim(p_location),
           installed_pack_count = v_pack_count,
           required_pack_count = v_pack_count,
           required_pack_template_code = v_pack_code,
           actual_capacity_kwh = v_actual_kwh,
           rack_template_code = v_shell_type || '_' || v_power_label || 'KWH',
           updated_at = now()
     where id = p_rack_id;

    select coalesce(jsonb_agg(b.serial_number order by b.serial_number), '[]'::jsonb)
      into v_removed_serials
      from public.batteries b where b.id = any(v_removed_ids);

    insert into public.lifecycle_events(entity_type, entity_id, from_status, to_status, reason, recorded_by)
    values (
        'RACK', p_rack_id, v_rack.status, v_rack.status,
        'Updated pack layout/location; ' || cardinality(v_added_ids) || ' added, ' || cardinality(v_removed_ids) || ' removed.',
        auth.uid()
    );
    perform public.record_genealogy_event(
        'RACK', p_rack_id, 'PACK_LAYOUT_UPDATED', null, null,
        jsonb_build_object(
            'previous_battery_ids', to_jsonb(v_current_ids),
            'battery_ids', to_jsonb(p_battery_ids),
            'removed_battery_ids', to_jsonb(v_removed_ids),
            'added_battery_ids', to_jsonb(v_added_ids),
            'location', trim(p_location),
            'actual_capacity_kwh', v_actual_kwh
        )
    );
    perform public.record_genealogy_event(
        'BATTERY', unnest_id, 'REMOVED_FROM_RACK', 'RACK', p_rack_id,
        jsonb_build_object('returned_lifecycle_status', 'IN_STOCK')
    ) from unnest(v_removed_ids) as removed(unnest_id);

    return jsonb_build_object(
        'rackId', p_rack_id,
        'serialNumber', v_rack.serial_number,
        'status', v_rack.status,
        'location', trim(p_location),
        'installedPackCount', v_pack_count,
        'maxPackCapacity', v_max_slots,
        'actualCapacityKwh', v_actual_kwh,
        'rackTemplateCode', v_shell_type || '_' || v_power_label || 'KWH',
        'batteryIds', to_jsonb(p_battery_ids),
        'removedBatterySerials', v_removed_serials
    );
end;
$$;
