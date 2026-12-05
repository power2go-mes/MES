-- Support dynamic pallet cell counts (e.g. 100-cell and 225-cell pallets)
CREATE OR REPLACE FUNCTION public.register_imported_pallet()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF nullif(trim(new.pallet_number), '') IS NOT NULL THEN
        INSERT INTO public.pallets (id, pallet_number, qr_code, supplier_id, import_id, actual_cell_count, expected_cell_count)
        VALUES ('pallet-' || md5(trim(new.pallet_number)), trim(new.pallet_number), 'PALLET-' || upper(md5(trim(new.pallet_number))), new.supplier_id, new.import_id, 1, 1)
        ON CONFLICT (pallet_number) DO UPDATE
        SET actual_cell_count = public.pallets.actual_cell_count + 1,
            expected_cell_count = public.pallets.actual_cell_count + 1,
            updated_at = now();
    END IF;
    RETURN new;
END;
$$;

-- Sync existing IN_STOCK pallets to their actual imported cell count
UPDATE public.pallets p
SET actual_cell_count = sub.cnt,
    expected_cell_count = sub.cnt,
    updated_at = now()
FROM (
    SELECT pallet_number, count(*)::integer AS cnt
    FROM public.cells
    WHERE pallet_number IS NOT NULL
    GROUP BY pallet_number
) sub
WHERE p.pallet_number = sub.pallet_number
  AND p.status = 'IN_STOCK'
  AND sub.cnt > 0
  AND p.expected_cell_count <> sub.cnt;

-- Prevent duplicate pallet scans when pallet is already in FLOOR_STOCK
CREATE OR REPLACE FUNCTION public.move_pallet_to_floor_transaction(p_pallet_qr text, p_location text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_pallet record;
    v_count integer;
BEGIN
    PERFORM public.require_permission('MANAGE_INVENTORY');
    SELECT * INTO v_pallet FROM public.pallets WHERE qr_code = trim(p_pallet_qr) OR pallet_number = trim(p_pallet_qr) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Pallet % not found', p_pallet_qr; END IF;
    IF v_pallet.status = 'FLOOR_STOCK' THEN
        RAISE EXCEPTION 'Pallet % is already in FLOOR_STOCK', v_pallet.pallet_number;
    END IF;
    SELECT count(*) INTO v_count FROM public.cells WHERE pallet_number = v_pallet.pallet_number;
    IF v_count <> v_pallet.expected_cell_count THEN
        RAISE EXCEPTION 'Pallet % contains % cells; expected %', v_pallet.pallet_number, v_count, v_pallet.expected_cell_count;
    END IF;
    UPDATE public.pallets
       SET status = 'FLOOR_STOCK',
           location = coalesce(nullif(trim(p_location), ''), 'PRODUCTION_FLOOR'),
           actual_cell_count = v_count,
           updated_at = now()
     WHERE id = v_pallet.id;
    UPDATE public.cells
       SET status = 'AVAILABLE',
           lifecycle_status = 'FLOOR_STOCK',
           reserved_for_order_id = null,
           reserved_for_battery_id = null,
           updated_at = now()
     WHERE pallet_number = v_pallet.pallet_number AND lifecycle_status = 'IN_STOCK';
    INSERT INTO public.lifecycle_events(entity_type, entity_id, from_status, to_status, reason, recorded_by)
    VALUES ('PALLET', v_pallet.id, 'IN_STOCK', 'FLOOR_STOCK', 'Pallet scanned to floor', auth.uid());
    RETURN jsonb_build_object('palletId', v_pallet.id, 'palletNumber', v_pallet.pallet_number, 'cellCount', v_count, 'status', 'FLOOR_STOCK');
END;
$$;
