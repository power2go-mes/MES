-- Read-path optimization for dashboard summaries; preserves RPC signature and JSON keys.
create or replace function public.get_dashboard_summary(p_start_date date default null, p_end_date date default null)
returns jsonb language sql security definer set search_path = public as $$
with cell_memberships as (
    select cell_id,
        bool_or(in_rack) as in_rack,
        bool_or(in_module) as in_module,
        bool_or(in_pack) as in_pack
    from (
        select mc.cell_id, true as in_rack, false as in_module, false as in_pack
        from public.rack_packs rp
        join public.modules m on m.battery_id = rp.battery_id
        join public.module_cells mc on mc.module_id = m.id
        union all
        select mc.cell_id, false, true, false
        from public.module_cells mc
        join public.modules m on m.id = mc.module_id
        where m.battery_id is null
        union all
        select mc.cell_id, false, false, true
        from public.module_cells mc
        join public.modules m on m.id = mc.module_id
        where m.battery_id is not null
    ) membership_rows
    group by cell_id
), cell_bucket_assignments as (
    select
        c.id,
        c.created_at,
        c.status,
        c.lifecycle_status,
        c.reserved_for_order_id,
        c.reserved_for_battery_id,
        case
            when c.lifecycle_status = 'SOLD' then 'SOLD'
            when c.lifecycle_status = 'SCRAP' or c.status in ('QUARANTINED','REJECTED') then 'SCRAP'
            when coalesce(cm.in_rack, false) then 'IN_RACK'
            when coalesce(cm.in_module, false) then 'IN_MODULE'
            when coalesce(cm.in_pack, false) then 'IN_PACK'
            when c.lifecycle_status = 'FLOOR_STOCK' then 'FLOOR_STOCK'
            else 'IN_STOCK'
        end as bucket,
        (c.lifecycle_status in ('IN_STOCK','FLOOR_STOCK') and c.reserved_for_order_id is null and c.reserved_for_battery_id is null) as is_available,
        (c.status = 'RESERVED' or c.reserved_for_order_id is not null or c.reserved_for_battery_id is not null) as is_reserved,
        (c.status in ('IN_PROCESS','VALIDATING','TESTING','SCANNED','PASSED')) as is_in_process
    from public.cells c
    left join cell_memberships cm on cm.cell_id = c.id
    where (p_start_date is null or c.created_at::date >= p_start_date)
      and (p_end_date is null or c.created_at::date <= p_end_date)
), cell_counts as (
    select
        count(*)::int as total,
        count(*) filter (where is_available)::int as available,
        count(*) filter (where bucket = 'IN_STOCK' and is_available)::int as in_stock,
        count(*) filter (where bucket = 'FLOOR_STOCK' and is_available)::int as floor_stock,
        count(*) filter (where bucket = 'IN_MODULE')::int as assembled,
        count(*) filter (where bucket = 'IN_PACK')::int as in_pack,
        count(*) filter (where bucket = 'IN_RACK')::int as in_rack,
        count(*) filter (where bucket = 'SOLD')::int as sold,
        count(*) filter (where bucket = 'SCRAP')::int as quarantined,
        count(*) filter (where is_reserved)::int as reserved,
        count(*) filter (where is_in_process)::int as in_process
    from cell_bucket_assignments
), battery_counts as (
    select
        count(*) filter (where status in ('FINISHED','RELEASED','DISPATCHED'))::int as finished,
        count(*) filter (where status in ('CREATED','ASSEMBLY','TESTING','QC','IN_PROCESS'))::int as in_process
        from public.batteries
        where (p_start_date is null or created_at::date >= p_start_date)
            and (p_end_date is null or created_at::date <= p_end_date)
), order_counts as (
    select count(*)::int as total,
        count(*) filter (where status = 'IN_PROCESS')::int as in_process,
        count(*) filter (where status = 'COMPLETED')::int as completed,
        count(*) filter (where status = 'PLANNED')::int as planned
        from public.production_orders
        where (p_start_date is null or created_at::date >= p_start_date)
            and (p_end_date is null or created_at::date <= p_end_date)
), machine_counts as (
    select count(*)::int as total, count(*) filter (where status in ('ONLINE','BUSY'))::int as online
    from public.machine_configurations
), quality_counts as (
    select count(*) filter (where passed = true)::int as passed, count(*)::int as total from public.battery_tests
), production_counts as (
    select
        (select coalesce(sum(case when b.status in ('FINISHED','RELEASED','DISPATCHED','WAREHOUSE') then p.capacity_kwh else 0 end), 0)::numeric from public.batteries b join public.product_templates p on p.id = b.product_id) as capacity_produced_kwh,
        (select count(*)::int from public.batteries b where b.status in ('FINISHED','RELEASED','DISPATCHED','WAREHOUSE')) as completed_batteries,
        coalesce(sum(o.target_quantity), 0)::int as target_batteries,
        coalesce(sum(o.quantity_completed), 0)::int as completed_order_batteries,
        coalesce(sum(o.target_quantity * p.capacity_kwh), 0)::numeric as target_capacity_kwh
    from public.production_orders o
    join public.product_templates p on p.id = o.product_id
), attention_counts as (
    select
        (select count(*)::int from public.quarantine_records where status = 'OPEN') as open_quarantines,
        (select count(*)::int from public.machine_configurations where status not in ('ONLINE','BUSY')) as offline_machines,
        (select count(*)::int from public.production_orders where status = 'IN_PROCESS' and quantity_in_process > 0 and updated_at < now() - interval '24 hours') as delayed_orders,
        (select count(*)::int from public.battery_tests where passed = false) + (select count(*)::int from public.module_tests where passed = false) as qc_issues
), summary as (
    select c.total, c.available, c.in_stock, c.floor_stock, c.assembled, c.in_pack, c.in_rack, c.sold, c.quarantined, c.reserved, c.in_process,
        b.finished, b.in_process as batteries_in_process,
        o.total as orders_total, o.in_process as orders_in_process, o.completed as orders_completed, o.planned as orders_planned,
        m.total as machines_total, m.online as machines_online,
        q.passed as quality_passed, q.total as quality_total,
        pc.capacity_produced_kwh, pc.completed_batteries, pc.target_batteries, pc.completed_order_batteries, pc.target_capacity_kwh,
        ac.open_quarantines, ac.offline_machines, ac.delayed_orders, ac.qc_issues
    from cell_counts c, battery_counts b, order_counts o, machine_counts m, quality_counts q, production_counts pc, attention_counts ac
)
select jsonb_build_object(
    'inventory', jsonb_build_object(
        'totalCells', total, 'availableCells', available, 'inStockCells', in_stock, 'floorStockCells', floor_stock, 'inModuleCells', assembled, 'inPackCells', in_pack, 'inRackCells', in_rack, 'soldCells', sold, 'scrapCells', quarantined, 'usedCells', total - available,
        'reservedCells', reserved, 'inProcessCells', in_process, 'assembledCells', assembled,
        'quarantinedCells', quarantined, 'finishedBatteries', finished, 'inProcessBatteries', batteries_in_process,
        'availableBms', (select count(*) from public.bms_units where status = 'AVAILABLE' and reserved_for_battery_id is null),
        'availableBmu', (select count(*) from public.bmu_units where status = 'AVAILABLE' and reserved_for_battery_id is null),
        'totalBms', (select count(*) from public.bms_units), 'totalBmu', (select count(*) from public.bmu_units)
    ),
    'quality', jsonb_build_object('firstPassYieldPercent', coalesce(round(100.0 * quality_passed / nullif(quality_total, 0), 1), 0), 'passedTests', quality_passed, 'totalTests', quality_total, 'quarantinedCount', (select count(*)::int from public.quarantine_records where status = 'OPEN')),
    'orders', jsonb_build_object('total', orders_total, 'inProcess', orders_in_process, 'completed', orders_completed, 'planned', orders_planned),
    'production', jsonb_build_object(
        'capacityProducedKwh', capacity_produced_kwh,
        'targetCapacityKwh', target_capacity_kwh,
        'completedBatteries', completed_batteries,
        'targetBatteries', target_batteries,
        'completedOrderBatteries', completed_order_batteries
    ),
    'attention', jsonb_build_object(
        'openQuarantines', open_quarantines,
        'offlineMachines', offline_machines,
        'delayedOrders', delayed_orders,
        'qcIssues', qc_issues
    ),
    'updatedAt', now(),
    'kpis', jsonb_build_object('totalCellsInInventory', total, 'availableCells', available, 'usedCells', total - available, 'reservedCells', reserved, 'inProcessCells', in_process, 'assembledCells', assembled, 'quarantinedCells', quarantined, 'totalBatteriesCompleted', finished, 'batteriesInProduction', batteries_in_process, 'activeOrders', orders_in_process, 'firstPassYield', coalesce(round(100.0 * quality_passed / nullif(quality_total, 0), 1), 0), 'onlineMachines', machines_online, 'totalMachines', machines_total),
    'machines', coalesce((select jsonb_agg(to_jsonb(m) - 'created_at' - 'updated_at' order by m.name) from public.machine_configurations m), '[]'::jsonb),
    'cellBuckets', jsonb_build_array(jsonb_build_object('label','In Stock','value',in_stock), jsonb_build_object('label','Floor Stock','value',floor_stock), jsonb_build_object('label','In Module','value',assembled), jsonb_build_object('label','In Pack','value',in_pack), jsonb_build_object('label','In Rack','value',in_rack), jsonb_build_object('label','Sold','value',sold), jsonb_build_object('label','Scrap','value',quarantined)),
    'moduleStatusBuckets', jsonb_build_array(
        jsonb_build_object('label', 'Available', 'value', (select count(*)::int from public.modules where lifecycle_status = 'IN_MODULE')),
        jsonb_build_object('label', 'In Pack', 'value', (select count(*)::int from public.modules where lifecycle_status = 'IN_PACK')),
        jsonb_build_object('label', 'In Rack', 'value', (select count(*)::int from public.modules where lifecycle_status = 'IN_RACK')),
        jsonb_build_object('label', 'Sold', 'value', (select count(*)::int from public.modules where lifecycle_status = 'SOLD'))
    ),
    'batteryStatusBuckets', jsonb_build_array(
        jsonb_build_object('label', 'Available', 'value', (select count(*)::int from public.batteries where lifecycle_status = 'IN_STOCK')),
        jsonb_build_object('label', 'In Rack', 'value', (select count(*)::int from public.batteries where lifecycle_status = 'IN_RACK')),
        jsonb_build_object('label', 'Sold', 'value', (select count(*)::int from public.batteries where lifecycle_status = 'SOLD'))
    ),
    'batteryPackBuckets', coalesce((select jsonb_agg(jsonb_build_object('label', pack_name, 'value', pack_count) order by pack_name)
        from (select p.name as pack_name, count(b.id)::int as pack_count
              from public.product_templates p
              left join public.batteries b on b.product_id = p.id
              where p.active = true
              group by p.id, p.name) pack_counts), '[]'::jsonb),
    'batteryPackTrend', coalesce((select jsonb_agg(jsonb_build_object('label', day_label, 'series', series) order by day_label)
        from (
            select day_label, jsonb_agg(jsonb_build_object('name', pack_name, 'value', amount) order by pack_name) as series
            from (
                select to_char(days.day, 'YYYY-MM-DD') as day_label, p.name as pack_name, count(b.id)::int as amount
                from generate_series(current_date - 29, current_date, interval '1 day') as days(day)
                cross join public.product_templates p
                left join public.batteries b on b.product_id = p.id
                    and b.status in ('FINISHED','RELEASED','DISPATCHED')
                    and b.created_at::date = days.day
                where p.active = true
                group by days.day, p.name
            ) daily_pack_counts
            group by day_label
        ) daily_pack_series), '[]'::jsonb),
    'rackStatusBuckets', coalesce((select jsonb_agg(jsonb_build_object('label', status, 'value', amount) order by status) from (select status, count(*)::int as amount from public.racks group by status) rack_counts), '[]'::jsonb),
    'recentBatteries', coalesce((select jsonb_agg(jsonb_build_object('id',recent.id,'serialNumber',recent.serial_number,'productName',recent.product_name,'currentStep',recent.current_step,'progressPercent',recent.progress_percent,'status',recent.status) order by recent.created_at desc) from (select b.id,b.serial_number,p.name as product_name,b.current_step,b.progress_percent,b.status,b.created_at from public.batteries b join public.product_templates p on p.id = b.product_id order by b.created_at desc limit 20) recent), '[]'::jsonb),
    'recentOrders', coalesce((select jsonb_agg(to_jsonb(o) order by o.created_at desc) from (select * from public.production_orders order by created_at desc limit 20) o), '[]'::jsonb),
    'recentAuditLogs', coalesce((select jsonb_agg(to_jsonb(a) order by a.timestamp desc) from (select * from public.audit_logs order by timestamp desc limit 20) a), '[]'::jsonb),
    'batteryBuildTrend', coalesce((select jsonb_agg(jsonb_build_object('label',day_label,'value',amount) order by day_label) from (select to_char(created_at,'YYYY-MM-DD') as day_label,count(*) as amount from public.batteries where status in ('FINISHED','RELEASED','DISPATCHED') group by 1 order by 1 desc limit 7) trend), '[]'::jsonb),
    'finishedPackTrend', coalesce((select jsonb_agg(jsonb_build_object('label',day_label,'value',amount) order by day_label) from (select to_char(created_at,'YYYY-MM-DD') as day_label,count(*) as amount from public.batteries where status in ('FINISHED','RELEASED','DISPATCHED') group by 1 order by 1 desc limit 7) trend), '[]'::jsonb),
    'quarantineOpenCount', (select count(*)::int from public.quarantine_records where status = 'OPEN')
) from summary
where public.has_permission('READ_MES') or public.has_permission('ALL');
$$;
