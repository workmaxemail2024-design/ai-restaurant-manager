CREATE TABLE public.captiva_cashsheet_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE RESTRICT,
  store_id text NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('pdf_upload','entered_snapshot')),
  file_name text,
  file_sha256 text,
  period_start date NOT NULL,
  period_end date NOT NULL,
  shifts_inserted int NOT NULL DEFAULT 0,
  shifts_skipped int NOT NULL DEFAULT 0,
  imported_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.captiva_cashsheet_imports TO authenticated;
GRANT ALL ON public.captiva_cashsheet_imports TO service_role;
ALTER TABLE public.captiva_cashsheet_imports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "cashsheet imports readable in scope" ON public.captiva_cashsheet_imports FOR SELECT TO authenticated
  USING (restaurant_id = public.get_user_restaurant_id() AND location_id IN (SELECT public.get_user_location_ids()));

CREATE TABLE public.captiva_cashsheet_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id uuid NOT NULL REFERENCES public.captiva_cashsheet_imports(id) ON DELETE RESTRICT,
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE RESTRICT,
  store_id text NOT NULL,
  trading_date date NOT NULL,
  cashpoint text NOT NULL,
  shift text NOT NULL,
  currency text NOT NULL DEFAULT 'EUR',
  opened_time text,
  closed_time text,
  certified boolean NOT NULL,
  cash_declared numeric(12,2) NOT NULL,
  noncash_declared numeric(12,2) NOT NULL,
  total_declared numeric(12,2) NOT NULL,
  total_payments numeric(12,2) NOT NULL,
  difference numeric(12,2) NOT NULL,
  status text NOT NULL,
  status_amount numeric(12,2),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (location_id, trading_date, cashpoint, shift)
);
GRANT SELECT ON public.captiva_cashsheet_shifts TO authenticated;
GRANT ALL ON public.captiva_cashsheet_shifts TO service_role;
ALTER TABLE public.captiva_cashsheet_shifts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "cashsheet shifts readable in scope" ON public.captiva_cashsheet_shifts FOR SELECT TO authenticated
  USING (restaurant_id = public.get_user_restaurant_id() AND location_id IN (SELECT public.get_user_location_ids()));
CREATE INDEX captiva_cashsheet_shifts_scope ON public.captiva_cashsheet_shifts (restaurant_id, location_id, trading_date);

CREATE TABLE public.captiva_cashsheet_tenders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id uuid NOT NULL REFERENCES public.captiva_cashsheet_shifts(id) ON DELETE RESTRICT,
  restaurant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  tender text NOT NULL,
  payments numeric(12,2) NOT NULL,
  declared numeric(12,2) NOT NULL,
  variance numeric(12,2) NOT NULL,
  position int NOT NULL,
  UNIQUE (shift_id, tender)
);
GRANT SELECT ON public.captiva_cashsheet_tenders TO authenticated;
GRANT ALL ON public.captiva_cashsheet_tenders TO service_role;
ALTER TABLE public.captiva_cashsheet_tenders ENABLE ROW LEVEL SECURITY;
CREATE POLICY "cashsheet tenders readable in scope" ON public.captiva_cashsheet_tenders FOR SELECT TO authenticated
  USING (restaurant_id = public.get_user_restaurant_id() AND location_id IN (SELECT public.get_user_location_ids()));

CREATE OR REPLACE FUNCTION public.import_captiva_cashsheet(
  p_location_id uuid, p_store_id text, p_source_kind text, p_file_name text, p_file_sha256 text, p_shifts jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rest uuid; v_import uuid; s jsonb; t jsonb; v_existing record; v_shift uuid;
  v_ins int := 0; v_skip int := 0; v_min date; v_max date; v_sum numeric; v_pos int;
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
       OR s->>'total_payments' IS NULL OR s->>'total_declared' IS NULL OR jsonb_typeof(s->'tenders') <> 'array' OR jsonb_array_length(s->'tenders') = 0 THEN
      RAISE EXCEPTION 'Shift is missing required detail (date, cashpoint, shift, totals or payment analysis)'; END IF;
    SELECT coalesce(sum((x->>'payments')::numeric),0) INTO v_sum FROM jsonb_array_elements(s->'tenders') x;
    IF abs(v_sum - (s->>'total_payments')::numeric) > 0.01 THEN
      RAISE EXCEPTION 'Payment analysis (%) does not add up to total payments (%) for % cashpoint % shift %', v_sum, s->>'total_payments', s->>'trading_date', s->>'cashpoint', s->>'shift'; END IF;
    IF abs((s->>'cash_declared')::numeric + (s->>'noncash_declared')::numeric - (s->>'total_declared')::numeric) > 0.01 THEN
      RAISE EXCEPTION 'Declarations do not add up for % cashpoint % shift %', s->>'trading_date', s->>'cashpoint', s->>'shift'; END IF;

    SELECT * INTO v_existing FROM public.captiva_cashsheet_shifts
     WHERE location_id = p_location_id AND trading_date = (s->>'trading_date')::date AND cashpoint = s->>'cashpoint' AND shift = s->>'shift';
    IF FOUND THEN
      IF v_existing.total_payments = (s->>'total_payments')::numeric AND v_existing.total_declared = (s->>'total_declared')::numeric
         AND v_existing.difference = (s->>'difference')::numeric AND v_existing.certified = (s->>'certified')::boolean THEN
        v_skip := v_skip + 1; CONTINUE;
      END IF;
      RAISE EXCEPTION 'A different cash sheet is already stored for % cashpoint % shift % — not combined or overwritten', s->>'trading_date', s->>'cashpoint', s->>'shift' USING ERRCODE='23505';
    END IF;

    INSERT INTO public.captiva_cashsheet_shifts(import_id, restaurant_id, location_id, store_id, trading_date, cashpoint, shift, currency,
      opened_time, closed_time, certified, cash_declared, noncash_declared, total_declared, total_payments, difference, status, status_amount)
    VALUES (v_import, v_rest, p_location_id, p_store_id, (s->>'trading_date')::date, s->>'cashpoint', s->>'shift', coalesce(s->>'currency','EUR'),
      nullif(s->>'opened_time',''), nullif(s->>'closed_time',''), (s->>'certified')::boolean, (s->>'cash_declared')::numeric, (s->>'noncash_declared')::numeric,
      (s->>'total_declared')::numeric, (s->>'total_payments')::numeric, (s->>'difference')::numeric, left(coalesce(s->>'status','UNKNOWN'),40), nullif(s->>'status_amount','')::numeric)
    RETURNING id INTO v_shift;
    v_pos := 0;
    FOR t IN SELECT * FROM jsonb_array_elements(s->'tenders') LOOP
      v_pos := v_pos + 1;
      INSERT INTO public.captiva_cashsheet_tenders(shift_id, restaurant_id, location_id, tender, payments, declared, variance, position)
      VALUES (v_shift, v_rest, p_location_id, left(t->>'tender',80), (t->>'payments')::numeric, (t->>'declared')::numeric, (t->>'variance')::numeric, v_pos);
    END LOOP;
    v_ins := v_ins + 1;
  END LOOP;

  IF v_ins = 0 THEN
    DELETE FROM public.captiva_cashsheet_imports WHERE id = v_import;
    RETURN jsonb_build_object('import_id', null, 'inserted', 0, 'skipped', v_skip);
  END IF;
  UPDATE public.captiva_cashsheet_imports SET shifts_inserted = v_ins, shifts_skipped = v_skip WHERE id = v_import;
  RETURN jsonb_build_object('import_id', v_import, 'inserted', v_ins, 'skipped', v_skip);
END $$;
REVOKE EXECUTE ON FUNCTION public.import_captiva_cashsheet(uuid,text,text,text,text,jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.import_captiva_cashsheet(uuid,text,text,text,text,jsonb) TO authenticated, service_role;

-- Authorised entered snapshot (not original file bytes)
DO $$
DECLARE v_imp uuid; v_shift uuid;
BEGIN
  INSERT INTO public.captiva_cashsheet_imports(restaurant_id, location_id, store_id, source_kind, file_name, period_start, period_end, shifts_inserted)
  VALUES ('a0b99d43-c1c5-40d6-9bf9-7a8f8f4bdf7c','461a2edc-108d-4923-89c4-ac7a9f8cb9e1','02137','entered_snapshot','Cashpoint Report 02137 2026-11-28 (entered snapshot)','2026-11-28','2026-11-28',1)
  RETURNING id INTO v_imp;
  INSERT INTO public.captiva_cashsheet_shifts(import_id, restaurant_id, location_id, store_id, trading_date, cashpoint, shift, currency, opened_time, closed_time,
    certified, cash_declared, noncash_declared, total_declared, total_payments, difference, status, status_amount)
  VALUES (v_imp,'a0b99d43-c1c5-40d6-9bf9-7a8f8f4bdf7c','461a2edc-108d-4923-89c4-ac7a9f8cb9e1','02137','2026-11-28','01','001','EUR','13:37:00',NULL,
    false,0,0,0,7623.75,7623.75,'SHORT',7623.75) RETURNING id INTO v_shift;
  INSERT INTO public.captiva_cashsheet_tenders(shift_id, restaurant_id, location_id, tender, payments, declared, variance, position) VALUES
    (v_shift,'a0b99d43-c1c5-40d6-9bf9-7a8f8f4bdf7c','461a2edc-108d-4923-89c4-ac7a9f8cb9e1','Visa Card',5196.05,0,-5196.05,1),
    (v_shift,'a0b99d43-c1c5-40d6-9bf9-7a8f8f4bdf7c','461a2edc-108d-4923-89c4-ac7a9f8cb9e1','Cash',2177.70,0,-2177.70,2),
    (v_shift,'a0b99d43-c1c5-40d6-9bf9-7a8f8f4bdf7c','461a2edc-108d-4923-89c4-ac7a9f8cb9e1','Voucher',250.00,0,-250.00,3);
END $$;