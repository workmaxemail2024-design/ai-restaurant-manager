ALTER TABLE public.captiva_cashsheet_shifts
  ADD COLUMN payouts_count integer, ADD COLUMN payouts_amount numeric(12,2),
  ADD COLUMN payins_count integer, ADD COLUMN payins_amount numeric(12,2),
  ADD COLUMN cashdrops_count integer, ADD COLUMN cashdrops_amount numeric(12,2);
ALTER TABLE public.captiva_cashsheet_shifts ADD CONSTRAINT cashsheet_movements_paired CHECK (
  (payouts_count IS NULL) = (payouts_amount IS NULL) AND (payins_count IS NULL) = (payins_amount IS NULL)
  AND (cashdrops_count IS NULL) = (cashdrops_amount IS NULL)
  AND coalesce(payouts_count,0) >= 0 AND coalesce(payins_count,0) >= 0 AND coalesce(cashdrops_count,0) >= 0);
COMMENT ON COLUMN public.captiva_cashsheet_shifts.payouts_count IS 'Cash sheet "Payouts/Drawings: (n)". NULL = not recorded on the source (unknown), never zero.';

CREATE OR REPLACE FUNCTION public.import_captiva_cashsheet(
  p_location_id uuid, p_store_id text, p_source_kind text, p_file_name text, p_file_sha256 text, p_shifts jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rest uuid; v_import uuid; s jsonb; t jsonb; v_existing record; v_shift uuid;
  v_ins int := 0; v_enr int := 0; v_kind text; v_upd jsonb; v_skip int := 0; v_min date; v_max date; v_sum numeric; v_pos int;
BEGIN
  IF NOT public.is_trusted_backend_session() THEN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='42501'; END IF;
    IF NOT (public.user_is_owner() OR public.user_has_permission('finance','edit')) THEN
      RAISE EXCEPTION 'Importing cash sheets needs Owner or Finance Edit permission' USING ERRCODE='42501'; END IF;
    IF p_location_id NOT IN (SELECT public.get_user_location_ids()) THEN
      RAISE EXCEPTION 'You do not have access to this location' USING ERRCODE='42501'; END IF;
  END IF;
  SELECT restaurant_id INTO v_rest FROM public.locations WHERE id = p_location_id;
  IF v_rest IS NULL THEN RAISE EXCEPTION 'Unknown location'; END IF;
  IF NOT public.is_trusted_backend_session() AND v_rest IS DISTINCT FROM public.get_user_restaurant_id() THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pos_captiva_store_bindings b WHERE b.location_id = p_location_id
     AND b.restaurant_id = v_rest AND b.store_id = p_store_id AND b.active) THEN
    RAISE EXCEPTION 'Store % is not the Captiva store for this location', p_store_id USING ERRCODE='22023'; END IF;
  IF p_source_kind NOT IN ('pdf_upload','entered_snapshot') THEN RAISE EXCEPTION 'Invalid source kind'; END IF;
  IF p_source_kind = 'pdf_upload' AND (p_file_sha256 IS NULL OR p_file_sha256 !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'Uploaded file fingerprint missing'; END IF;
  IF jsonb_typeof(p_shifts) <> 'array' OR jsonb_array_length(p_shifts) = 0 OR jsonb_array_length(p_shifts) > 500 THEN
    RAISE EXCEPTION 'No shifts to import'; END IF;

  SELECT min((x->>'trading_date')::date), max((x->>'trading_date')::date) INTO v_min, v_max FROM jsonb_array_elements(p_shifts) x;
  INSERT INTO public.captiva_cashsheet_imports(restaurant_id, location_id, store_id, source_kind, file_name, file_sha256, period_start, period_end, imported_by)
  VALUES (v_rest, p_location_id, p_store_id, p_source_kind, left(p_file_name,255), p_file_sha256, v_min, v_max, auth.uid()) RETURNING id INTO v_import;

  FOR s IN SELECT * FROM jsonb_array_elements(p_shifts) LOOP
    IF coalesce(s->>'cashpoint','') = '' OR coalesce(s->>'shift','') = '' OR s->>'trading_date' IS NULL
       OR s->>'total_payments' IS NULL OR s->>'total_declared' IS NULL OR s->>'difference' IS NULL OR jsonb_typeof(s->'tenders') <> 'array' OR jsonb_array_length(s->'tenders') = 0 THEN
      RAISE EXCEPTION 'Shift is missing required detail (date, cashpoint, shift, totals or payment analysis)'; END IF;
    SELECT coalesce(sum((x->>'payments')::numeric),0) INTO v_sum FROM jsonb_array_elements(s->'tenders') x;
    IF abs(v_sum - (s->>'total_payments')::numeric) > 0.01 THEN
      RAISE EXCEPTION 'Payment analysis (%) does not add up to total payments (%) for % cashpoint % shift %', v_sum, s->>'total_payments', s->>'trading_date', s->>'cashpoint', s->>'shift'; END IF;
    IF abs((s->>'cash_declared')::numeric + (s->>'noncash_declared')::numeric - (s->>'total_declared')::numeric) > 0.01 THEN
      RAISE EXCEPTION 'Declarations do not add up for % cashpoint % shift %', s->>'trading_date', s->>'cashpoint', s->>'shift'; END IF;
    IF abs((s->>'total_payments')::numeric - (s->>'total_declared')::numeric - (s->>'difference')::numeric) > 0.01 THEN
      RAISE EXCEPTION 'Difference is not payments minus declarations for % cashpoint % shift %', s->>'trading_date', s->>'cashpoint', s->>'shift'; END IF;
    FOREACH v_kind IN ARRAY ARRAY['payouts','payins','cashdrops'] LOOP
      IF ((s->>(v_kind||'_count')) IS NULL) <> ((s->>(v_kind||'_amount')) IS NULL) OR coalesce((s->>(v_kind||'_count'))::int,0) < 0 THEN
        RAISE EXCEPTION 'Cash movement % needs both a count and an amount', v_kind; END IF;
    END LOOP;

    SELECT * INTO v_existing FROM public.captiva_cashsheet_shifts
     WHERE location_id = p_location_id AND trading_date = (s->>'trading_date')::date AND cashpoint = s->>'cashpoint' AND shift = s->>'shift';
    IF FOUND THEN
      IF v_existing.total_payments = (s->>'total_payments')::numeric AND v_existing.total_declared = (s->>'total_declared')::numeric
         AND v_existing.difference = (s->>'difference')::numeric AND v_existing.certified = (s->>'certified')::boolean
         AND v_existing.cash_declared = (s->>'cash_declared')::numeric AND v_existing.noncash_declared = (s->>'noncash_declared')::numeric
         AND v_existing.status IS NOT DISTINCT FROM left(coalesce(s->>'status','UNKNOWN'),40)
         AND v_existing.status_amount IS NOT DISTINCT FROM nullif(s->>'status_amount','')::numeric
         AND (SELECT coalesce(jsonb_agg(jsonb_build_array(lower(tender), payments, declared, variance) ORDER BY lower(tender)), '[]')
                FROM public.captiva_cashsheet_tenders WHERE shift_id = v_existing.id)
           = (SELECT coalesce(jsonb_agg(jsonb_build_array(lower(left(x->>'tender',80)), (x->>'payments')::numeric, (x->>'declared')::numeric, (x->>'variance')::numeric) ORDER BY lower(left(x->>'tender',80))), '[]')
                FROM jsonb_array_elements(s->'tenders') x) THEN
        -- cash movements: unknown (NULL) may be enriched once; recorded values must match exactly
        v_upd := '{}'::jsonb;
        FOREACH v_kind IN ARRAY ARRAY['payouts','payins','cashdrops'] LOOP
          IF (s->>(v_kind||'_count')) IS NULL THEN CONTINUE; END IF;
          IF (to_jsonb(v_existing)->>(v_kind||'_count')) IS NULL THEN
            v_upd := v_upd || jsonb_build_object(v_kind||'_count', (s->>(v_kind||'_count'))::int, v_kind||'_amount', (s->>(v_kind||'_amount'))::numeric);
          ELSIF (to_jsonb(v_existing)->>(v_kind||'_count'))::int <> (s->>(v_kind||'_count'))::int
             OR (to_jsonb(v_existing)->>(v_kind||'_amount'))::numeric <> (s->>(v_kind||'_amount'))::numeric THEN
            RAISE EXCEPTION 'Different % already stored for % cashpoint % shift % — not overwritten', v_kind, s->>'trading_date', s->>'cashpoint', s->>'shift' USING ERRCODE='23505';
          END IF;
        END LOOP;
        IF v_upd <> '{}'::jsonb THEN
          UPDATE public.captiva_cashsheet_shifts SET
            payouts_count = coalesce(payouts_count, (v_upd->>'payouts_count')::int), payouts_amount = coalesce(payouts_amount, (v_upd->>'payouts_amount')::numeric),
            payins_count = coalesce(payins_count, (v_upd->>'payins_count')::int), payins_amount = coalesce(payins_amount, (v_upd->>'payins_amount')::numeric),
            cashdrops_count = coalesce(cashdrops_count, (v_upd->>'cashdrops_count')::int), cashdrops_amount = coalesce(cashdrops_amount, (v_upd->>'cashdrops_amount')::numeric)
          WHERE id = v_existing.id;
          v_enr := v_enr + 1; CONTINUE;
        END IF;
        v_skip := v_skip + 1; CONTINUE;
      END IF;
      RAISE EXCEPTION 'A different cash sheet is already stored for % cashpoint % shift % — not combined or overwritten', s->>'trading_date', s->>'cashpoint', s->>'shift' USING ERRCODE='23505';
    END IF;

    INSERT INTO public.captiva_cashsheet_shifts(import_id, restaurant_id, location_id, store_id, trading_date, cashpoint, shift, currency,
      opened_time, closed_time, certified, cash_declared, noncash_declared, total_declared, total_payments, difference, status, status_amount,
      payouts_count, payouts_amount, payins_count, payins_amount, cashdrops_count, cashdrops_amount)
    VALUES (v_import, v_rest, p_location_id, p_store_id, (s->>'trading_date')::date, s->>'cashpoint', s->>'shift', coalesce(s->>'currency','EUR'),
      nullif(s->>'opened_time',''), nullif(s->>'closed_time',''), (s->>'certified')::boolean, (s->>'cash_declared')::numeric, (s->>'noncash_declared')::numeric,
      (s->>'total_declared')::numeric, (s->>'total_payments')::numeric, (s->>'difference')::numeric, left(coalesce(s->>'status','UNKNOWN'),40), nullif(s->>'status_amount','')::numeric,
      (s->>'payouts_count')::int, (s->>'payouts_amount')::numeric, (s->>'payins_count')::int, (s->>'payins_amount')::numeric, (s->>'cashdrops_count')::int, (s->>'cashdrops_amount')::numeric)
    RETURNING id INTO v_shift;
    v_pos := 0;
    FOR t IN SELECT * FROM jsonb_array_elements(s->'tenders') LOOP
      v_pos := v_pos + 1;
      INSERT INTO public.captiva_cashsheet_tenders(shift_id, restaurant_id, location_id, tender, payments, declared, variance, position)
      VALUES (v_shift, v_rest, p_location_id, left(t->>'tender',80), (t->>'payments')::numeric, (t->>'declared')::numeric, (t->>'variance')::numeric, v_pos);
    END LOOP;
    v_ins := v_ins + 1;
  END LOOP;

  IF v_ins = 0 AND v_enr = 0 THEN
    DELETE FROM public.captiva_cashsheet_imports WHERE id = v_import;
    RETURN jsonb_build_object('import_id', null, 'inserted', 0, 'skipped', v_skip, 'enriched', 0);
  END IF;
  UPDATE public.captiva_cashsheet_imports SET shifts_inserted = v_ins, shifts_skipped = v_skip WHERE id = v_import;
  RETURN jsonb_build_object('import_id', v_import, 'inserted', v_ins, 'skipped', v_skip, 'enriched', v_enr);
END $$;
REVOKE EXECUTE ON FUNCTION public.import_captiva_cashsheet(uuid,text,text,text,text,jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.import_captiva_cashsheet(uuid,text,text,text,text,jsonb) TO authenticated, service_role;

UPDATE public.captiva_cashsheet_shifts s SET payouts_count=0, payouts_amount=0, payins_count=0, payins_amount=0, cashdrops_count=0, cashdrops_amount=0
FROM public.captiva_cashsheet_imports i
WHERE i.id = s.import_id AND i.source_kind = 'entered_snapshot' AND s.store_id = '02137' AND s.trading_date = '2026-11-28'
  AND s.cashpoint = '01' AND s.shift = '001' AND s.total_payments = 7623.75 AND s.payouts_count IS NULL;