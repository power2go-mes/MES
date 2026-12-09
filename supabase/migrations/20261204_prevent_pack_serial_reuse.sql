-- Preserve pack suffixes when pack rows are deleted. Existing rows and recovery
-- history are read only to seed counters; no production records are rewritten.
-- Both existing pack creation RPCs take the same advisory lock during allocation.
begin;

do $migration$
declare
    v_max_suffix bigint;
begin
    perform pg_advisory_xact_lock(hashtext('P2G-battery-serials'));

    if to_regclass('public.battery_pack_5kwh_serial_seq') is null then
        create sequence public.battery_pack_5kwh_serial_seq;
        select max((substring(serial_number from '([0-9]+)$'))::bigint)
          into v_max_suffix
          from public.batteries
         where serial_number ~* '^P2G-BP-5KWH-[0-9]{4}-[0-9]+$';
        if to_regclass('recovery.record_history') is not null then
            execute $history$
                select greatest(coalesce($1, 0), coalesce(max((substring(old_data->>'serial_number' from '([0-9]+)$'))::bigint), 0))
                  from recovery.record_history
                 where schema_name = 'public' and table_name = 'batteries'
                   and operation in ('UPDATE', 'DELETE')
                   and old_data->>'serial_number' ~* '^P2G-BP-5KWH-[0-9]{4}-[0-9]+$'
            $history$ into v_max_suffix using v_max_suffix;
        end if;
        perform setval('public.battery_pack_5kwh_serial_seq'::regclass, coalesce(v_max_suffix, 1), v_max_suffix is not null);
    end if;

    if to_regclass('public.battery_pack_7_5kwh_serial_seq') is null then
        create sequence public.battery_pack_7_5kwh_serial_seq;
        select max((substring(serial_number from '([0-9]+)$'))::bigint)
          into v_max_suffix
          from public.batteries
         where serial_number ~* '^P2G-BP-(7[.]5|8)KWH-[0-9]{4}-[0-9]+$';
        if to_regclass('recovery.record_history') is not null then
            execute $history$
                select greatest(coalesce($1, 0), coalesce(max((substring(old_data->>'serial_number' from '([0-9]+)$'))::bigint), 0))
                  from recovery.record_history
                 where schema_name = 'public' and table_name = 'batteries'
                   and operation in ('UPDATE', 'DELETE')
                   and old_data->>'serial_number' ~* '^P2G-BP-(7[.]5|8)KWH-[0-9]{4}-[0-9]+$'
            $history$ into v_max_suffix using v_max_suffix;
        end if;
        perform setval('public.battery_pack_7_5kwh_serial_seq'::regclass, coalesce(v_max_suffix, 1), v_max_suffix is not null);
    end if;
end;
$migration$;
create or replace function public.create_production_order_transaction(
    p_product_id text,
    p_quantity integer,
    p_order_number text,
    p_battery_serial_prefix text default null
) returns jsonb as $$
declare
    v_order_id text;
    v_required_cells integer;
    v_cells_available integer;
    v_cell_ids text[];
    v_battery_ids text[] := array[]::text[];
    v_battery_id text;
    v_battery_serial text;
    v_module_id text;
    v_module_serial text;
    v_serial_prefix text;
    v_product_model text;
    v_battery_name text;
    v_voltage_type text;
    v_capacity_kwh numeric;
    v_serial_base text;
    v_production_period text;
    v_capacity_suffix text;
    v_next_battery_number bigint;
    v_next_module_number integer;
    v_serial_override text;
    v_num_modules integer;
    v_cells_per_module integer;
    v_total_cells_per_battery integer;
    v_po_record record;
    v_reserved_cell record;
    v_cell_serial_prefix text;
    v_next_cell_number integer;
    i integer;
    j integer;
    v_cell_slice_ids text[];
begin
    perform public.require_permission('MANAGE_ORDERS');
    if p_product_id is null or nullif(trim(p_product_id), '') is null then
        raise exception 'Product id is required';
    end if;
    if p_quantity is null or p_quantity <= 0 then
        raise exception 'Production quantity must be greater than zero';
    end if;
    if nullif(trim(p_order_number), '') is null then
        raise exception 'Order number is required';
    end if;
    select serial_prefix, product_model, battery_name, voltage_type, capacity_kwh, num_modules, cells_per_module, total_cells
    into v_serial_prefix, v_product_model, v_battery_name, v_voltage_type, v_capacity_kwh, v_num_modules, v_cells_per_module, v_total_cells_per_battery
    from public.product_templates
    where id = p_product_id and active = true;

    if not found then
        raise exception 'Product template % not found or inactive', p_product_id;
    end if;

    v_voltage_type := upper(coalesce(v_voltage_type, case when v_serial_prefix ilike '%HV%' then 'HV' else 'LV' end));
    if v_voltage_type not in ('LV', 'HV') then
        raise exception 'Product template % must specify LV or HV voltage type', p_product_id;
    end if;
    v_product_model := upper(regexp_replace(trim(coalesce(v_product_model, '')), '[^a-zA-Z0-9.]+', '', 'g'));
    if v_product_model = '' then
        raise exception 'Product template % must specify a product model', p_product_id;
    end if;
    v_production_period := to_char(current_date, 'DDMM');
    v_capacity_suffix := regexp_replace(regexp_replace(trim(to_char(coalesce(v_capacity_kwh, 5), 'FM99990.99')), '0+$', '', 'g'), '\.$', '', 'g');
    v_serial_override := trim(coalesce(p_battery_serial_prefix, ''));
    v_serial_base := 'P2G-BP-' || regexp_replace(to_char(case when coalesce(v_capacity_kwh, 5) = 8 then 7.5 else coalesce(v_capacity_kwh, 5) end, 'FM999990.##'), '0+$', '') || 'KWH-' || v_production_period;
    v_next_battery_number := 0;
    perform pg_advisory_xact_lock(hashtext('P2G-battery-serials'));
    if (case when coalesce(v_capacity_kwh, 5) = 8 then 7.5 else coalesce(v_capacity_kwh, 5) end) <= 5.5 then
        v_next_battery_number := nextval('public.battery_pack_5kwh_serial_seq');
        perform setval('public.battery_pack_5kwh_serial_seq', v_next_battery_number + p_quantity - 1, true);
    else
        v_next_battery_number := nextval('public.battery_pack_7_5kwh_serial_seq');
        perform setval('public.battery_pack_7_5kwh_serial_seq', v_next_battery_number + p_quantity - 1, true);
    end if;
    perform pg_advisory_xact_lock(hashtext('P2G-module-serials'));
    select coalesce(max((substring(serial_number from '([0-9]+)$'))::integer), 0) + 1
    into v_next_module_number
    from public.modules
    where serial_number ~ '^P2G-MOD-[0-9]{4}-[0-9]+$';

    v_required_cells := v_total_cells_per_battery * p_quantity;

    -- Assign traceable production serials when cells become reserved.
    v_cell_serial_prefix := 'P2G-CL-' || to_char(current_date, 'MMDD');
    perform pg_advisory_xact_lock(hashtext(v_cell_serial_prefix));
    select coalesce(max((substring(internal_serial from '([0-9]+)$'))::integer), 0) + 1
    into v_next_cell_number
    from public.cells
    where internal_serial like v_cell_serial_prefix || '-%';

    select array_agg(id) into v_cell_ids from (
        select id from public.cells
                where status in ('AVAILABLE', 'IMPORTED', 'ACKNOWLEDGED', 'OCV_TESTED', 'GRADED')
                    and lifecycle_status <> 'SCRAP'
                    and reserved_for_order_id is null
                    and reserved_for_battery_id is null
        order by created_at asc
        limit v_required_cells
        for update
    ) x;

    v_cells_available := coalesce(array_length(v_cell_ids, 1), 0);
    if v_cells_available < v_required_cells then
        raise exception 'Insufficient cell inventory to start production order. Required: %, Available: %', v_required_cells, v_cells_available;
    end if;

    v_order_id := coalesce(p_order_number, 'PO-' || extract(epoch from now())::bigint::text);
    insert into public.production_orders (id, order_number, product_id, target_quantity, quantity_in_process, status)
    values (v_order_id, v_order_id, p_product_id, p_quantity, p_quantity, 'IN_PROCESS');

    for i in 1..p_quantity loop
        v_battery_id := 'bat-' || gen_random_uuid()::text;
        v_battery_serial := v_serial_base || '-' || lpad((v_next_battery_number + i - 1)::text, 4, '0');
        v_battery_ids := array_append(v_battery_ids, v_battery_id);

        insert into public.batteries (id, serial_number, production_order_id, product_id, current_step, status, progress_percent, step_results_json)
        values (
            v_battery_id,
            v_battery_serial,
            v_order_id,
            p_product_id,
            'CELL_IDENTIFICATION',
            'CREATED',
            5,
            '{
              "CELL_IDENTIFICATION": {"stepName": "Cell Identification & Verification", "status": "READY", "mode": "AUTO"},
              "CELL_TESTING": {"stepName": "OCV & IR Testing", "status": "PENDING", "mode": "AUTO"},
              "GRADING": {"stepName": "Automatic Cell Grading", "status": "PENDING", "mode": "AUTO"},
              "CELL_MATCHING": {"stepName": "Module Cell Matching", "status": "PENDING", "mode": "AUTO"},
              "MODULE_ASSEMBLY": {"stepName": "Module Assembly", "status": "PENDING", "mode": "MANUAL"},
              "LASER_WELDING": {"stepName": "Laser Busbar Welding", "status": "PENDING", "mode": "AUTO"},
              "MODULE_QC": {"stepName": "Module QC Inspection", "status": "PENDING", "mode": "MANUAL"},
              "BATTERY_ASSEMBLY": {"stepName": "Battery Enclosure Assembly", "status": "PENDING", "mode": "MANUAL"},
              "BMS_INTEGRATION": {"stepName": "BMS Harness & Comms Testing", "status": "PENDING", "mode": "AUTO"},
              "FINAL_TESTING": {"stepName": "Pack High-Pot & Dyn Load Test", "status": "PENDING", "mode": "AUTO"},
              "FINAL_QC": {"stepName": "Final Quality Release & Label", "status": "PENDING", "mode": "MANUAL"}
            }'::jsonb
        );

        for j in 1..v_num_modules loop
            v_module_id := 'mod-' || gen_random_uuid()::text;
            v_module_serial := 'P2G-MOD-' || to_char(current_date, 'DDMM') || '-' || lpad(v_next_module_number::text, 5, '0');
            v_next_module_number := v_next_module_number + 1;

            insert into public.modules (id, battery_id, production_order_id, module_index, serial_number, status)
            values (v_module_id, v_battery_id, v_order_id, j - 1, v_module_serial, 'CREATED');
        end loop;

        v_cell_slice_ids := v_cell_ids[((i - 1) * v_total_cells_per_battery + 1) : (i * v_total_cells_per_battery)];
        for j in 1..v_total_cells_per_battery loop
            update public.cells
            set internal_serial = v_cell_serial_prefix || '-' || lpad(v_next_cell_number::text, 5, '0'),
                status = 'RESERVED',
                reserved_for_order_id = v_order_id,
                reserved_for_battery_id = v_battery_id
            where id = v_cell_slice_ids[j];
            v_next_cell_number := v_next_cell_number + 1;
        end loop;
    end loop;

    insert into public.audit_logs (entity_type, entity_id, action, actor, result, details)
    values ('ORDER', v_order_id, 'CREATE_PO', coalesce(auth.uid()::text, 'SYSTEM'), 'SUCCESS', 'Created order ' || v_order_id || ' for ' || p_quantity || ' batteries');

    select * into v_po_record from public.production_orders where id = v_order_id;

    return jsonb_build_object(
        'order', to_jsonb(v_po_record),
        'batteryIds', to_jsonb(v_battery_ids)
    );
end;
$$ language plpgsql security definer;

create or replace function public.create_pack_battery_shell_transaction(
    p_product_id text,
    p_order_number text
) returns jsonb as $$
declare
    v_order_id text := trim(p_order_number);
    v_battery_id text := 'bat-' || gen_random_uuid()::text;
    v_battery_serial text;
    v_product record;
    v_next_number integer;
    v_order record;
    v_battery record;
    v_model text;
begin
    perform public.require_permission('MANAGE_PRODUCTION');
    if nullif(trim(p_product_id), '') is null then raise exception 'Product id is required'; end if;
    if nullif(v_order_id, '') is null then raise exception 'Order number is required'; end if;

    select * into v_product from public.product_templates where id = p_product_id and active = true;
    if not found then raise exception 'Product template % not found or inactive', p_product_id; end if;

    perform pg_advisory_xact_lock(hashtext('P2G-battery-serials'));
    select coalesce(max((regexp_match(serial_number, '-(\d+)$'))[1]::integer), 0) + 1
      into v_next_number
      from public.batteries
     where serial_number like 'P2G-BP-' || regexp_replace(to_char(case when coalesce(v_product.capacity_kwh, 5) = 8 then 7.5 else coalesce(v_product.capacity_kwh, 5) end, 'FM999990.##'), '0+$', '') || 'KWH-%';
        v_battery_serial := 'P2G-BP-' || regexp_replace(to_char(case when coalesce(v_product.capacity_kwh, 5) = 8 then 7.5 else coalesce(v_product.capacity_kwh, 5) end, 'FM999990.##'), '0+$', '') || 'KWH-' || to_char(current_date, 'DDMM') || '-' || lpad(v_next_number::text, 4, '0');

    insert into public.production_orders (id, order_number, product_id, target_quantity, quantity_in_process, status)
    values (v_order_id, v_order_id, p_product_id, 1, 1, 'IN_PROCESS');

    insert into public.batteries (id, serial_number, production_order_id, product_id, current_step, status, progress_percent, step_results_json)
    values (
        v_battery_id, v_battery_serial, v_order_id, p_product_id, 'MODULE_ASSEMBLY', 'CREATED', 40,
        jsonb_build_object(
            'MODULE_ASSEMBLY', jsonb_build_object('stepName', 'Module Assembly', 'status', 'READY', 'mode', 'MANUAL'),
            'BATTERY_ASSEMBLY', jsonb_build_object('stepName', 'Battery Enclosure Assembly', 'status', 'PENDING', 'mode', 'MANUAL'),
            'BMS_INTEGRATION', jsonb_build_object('stepName', 'BMS Harness & Comms Testing', 'status', 'PENDING', 'mode', 'AUTO'),
            'FINAL_TESTING', jsonb_build_object('stepName', 'Pack High-Pot & Dyn Load Test', 'status', 'PENDING', 'mode', 'AUTO'),
            'FINAL_QC', jsonb_build_object('stepName', 'Final Quality Release & Label', 'status', 'PENDING', 'mode', 'MANUAL')
        )
    );

    insert into public.audit_logs (entity_type, entity_id, action, actor, result, details)
    values ('BATTERY', v_battery_id, 'CREATE_PACK_BATTERY_SHELL', coalesce(auth.uid()::text, 'SYSTEM'), 'SUCCESS', 'Pack shell created; modules come from standalone module assembly');
    perform public.record_genealogy_event('BATTERY', v_battery_id, 'CREATED', null, null, jsonb_build_object('production_order_id', v_order_id, 'product_id', p_product_id));

    select * into v_order from public.production_orders where id = v_order_id;
    select * into v_battery from public.batteries where id = v_battery_id;
    return jsonb_build_object('order', to_jsonb(v_order), 'batteryIds', jsonb_build_array(v_battery_id), 'battery', to_jsonb(v_battery));
end;
$$ language plpgsql security definer set search_path = public;

commit;
