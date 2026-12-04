-- Preserve pack suffixes when a pack row is deleted. Existing battery rows
-- are only read to seed each sequence; no production records are updated.
-- The same advisory lock used by both pack-creation RPCs prevents a creation
-- from racing sequence initialization or the function updates.
do $migration$
declare
    v_max_suffix bigint;
    v_definition text;
    v_old text;
    v_new text;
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
                select greatest(
                    coalesce($1, 0),
                    coalesce(max((substring(old_data->>'serial_number' from '([0-9]+)$'))::bigint), 0)
                )
                  from recovery.record_history
                 where schema_name = 'public'
                   and table_name = 'batteries'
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
                select greatest(
                    coalesce($1, 0),
                    coalesce(max((substring(old_data->>'serial_number' from '([0-9]+)$'))::bigint), 0)
                )
                  from recovery.record_history
                 where schema_name = 'public'
                   and table_name = 'batteries'
                   and operation in ('UPDATE', 'DELETE')
                   and old_data->>'serial_number' ~* '^P2G-BP-(7[.]5|8)KWH-[0-9]{4}-[0-9]+$'
            $history$ into v_max_suffix using v_max_suffix;
        end if;
        perform setval('public.battery_pack_7_5kwh_serial_seq'::regclass, coalesce(v_max_suffix, 1), v_max_suffix is not null);
    end if;

    -- Replace only the pack-number allocation snippets in the two existing
    -- creation RPCs, preserving their deployed bodies and all other behavior.
    select pg_get_functiondef('public.create_pack_battery_shell_transaction(text,text)'::regprocedure)
      into v_definition;
    v_old := $old_pack$
    select coalesce(max((substring(serial_number from '([0-9]+)$'))::integer), 0) + 1
      into v_next_number
      from public.batteries
            where serial_number like 'P2G-BP-' || regexp_replace(to_char(case when coalesce(v_product.capacity_kwh, 5) = 8 then 7.5 else coalesce(v_product.capacity_kwh, 5) end, 'FM999990.##'), '0+$', '') || 'KWH-%';
$old_pack$;
    v_new := $new_pack$
    if case when coalesce(v_product.capacity_kwh, 5) = 8 then 7.5 else coalesce(v_product.capacity_kwh, 5) end <= 5.5 then
        v_next_number := nextval('public.battery_pack_5kwh_serial_seq');
    else
        v_next_number := nextval('public.battery_pack_7_5kwh_serial_seq');
    end if;
$new_pack$;
    if position(v_old in v_definition) = 0 then
        raise exception 'Pack shell RPC did not match the expected serial allocation block; no RPC was changed';
    end if;
    execute replace(v_definition, v_old, v_new);

    select pg_get_functiondef('public.create_production_order_transaction(text,integer,text,text)'::regprocedure)
      into v_definition;
    v_old := $old_order$
    select coalesce(max((substring(serial_number from '([0-9]+)$'))::integer), 0) + 1
    into v_next_battery_number
    from public.batteries
    where serial_number ~ ('^P2G-BP-' || regexp_replace(to_char(case when coalesce(v_capacity_kwh, 5) = 8 then 7.5 else coalesce(v_capacity_kwh, 5) end, 'FM999990.##'), '0+$', '') || 'KWH-[0-9]{4}-[0-9]{4}$');
$old_order$;
    v_new := $new_order$
    if case when coalesce(v_capacity_kwh, 5) = 8 then 7.5 else coalesce(v_capacity_kwh, 5) end <= 5.5 then
        v_next_battery_number := nextval('public.battery_pack_5kwh_serial_seq');
        perform setval('public.battery_pack_5kwh_serial_seq', v_next_battery_number + p_quantity - 1, true);
    else
        v_next_battery_number := nextval('public.battery_pack_7_5kwh_serial_seq');
        perform setval('public.battery_pack_7_5kwh_serial_seq', v_next_battery_number + p_quantity - 1, true);
    end if;
$new_order$;
    if position(v_old in v_definition) = 0 then
        raise exception 'Production order RPC did not match the expected battery serial allocation block; no RPC was changed';
    end if;

    if position('v_next_battery_number bigint;' in v_definition) = 0 then
        v_definition := replace(v_definition, 'v_next_battery_number integer;', 'v_next_battery_number bigint;');
    end if;
    execute replace(v_definition, v_old, v_new);
end;
$migration$;
