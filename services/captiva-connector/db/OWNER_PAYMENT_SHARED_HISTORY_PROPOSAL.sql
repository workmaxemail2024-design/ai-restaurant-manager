-- PROPOSED ONLY: do not run against production without review and a rollback plan.
-- Extends capture_owner_payments event validation to allow byte-identical
-- cross-order history event references while preserving per-order evidence.
-- Keep official journal/payment totals authoritative. No sales posting.
BEGIN;
CREATE OR REPLACE FUNCTION public.capture_owner_payments(
  p_store text, p_day date, p_orders jsonb, p_request uuid, p_preview boolean
) RETURNS text
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  src public.pos_captiva_daily_sources%rowtype;
  totals record;
  previous jsonb;
BEGIN
  IF p_day >= (now() at time zone 'Europe/Dublin')::date
     OR p_orders IS NULL OR jsonb_typeof(p_orders) <> 'array'
  THEN RETURN 'invalid'; END IF;

  SELECT d.* INTO src
  FROM public.pos_captiva_daily_sources d
  JOIN public.pos_captiva_store_bindings b
    ON b.store_id=d.store_id AND b.restaurant_id=d.restaurant_id
    AND b.location_id=d.location_id AND b.active
  WHERE d.store_id=p_store AND d.trading_date=p_day
  ORDER BY d.observed_at DESC, d.id DESC LIMIT 1;

  IF src.id IS NULL OR src.journal_coverage IS DISTINCT FROM 'complete'
  THEN RETURN 'awaiting_complete_source'; END IF;

  SELECT count(*) n, count(p->>'amount') known,
    coalesce(sum((p->>'amount')::numeric) FILTER (WHERE p->>'status'='standard'),0) std,
    coalesce(sum((p->>'amount')::numeric) FILTER (WHERE p->>'status'='refund'),0) refunds,
    coalesce(sum((p->>'amount')::numeric) FILTER (WHERE p->>'status'='other'),0) other
  INTO totals
  FROM jsonb_array_elements(p_orders) o
  CROSS JOIN LATERAL jsonb_array_elements(o->'payments') p;

  IF totals.n<>totals.known OR totals.n IS DISTINCT FROM src.journal_payment_records
     OR totals.std IS DISTINCT FROM src.journal_standard_payments
     OR totals.refunds IS DISTINCT FROM src.journal_refund_payments
     OR totals.other IS DISTINCT FROM src.journal_other_payments
  THEN RETURN 'payment_mismatch'; END IF;

  -- Each staged exception must have matching payment evidence. Duplicate
  -- references across distinct orders are allowed *only* when their supplied
  -- event fields agree exactly. Do not lose order association.
  IF EXISTS (
    SELECT 1 FROM public.pos_captiva_event_sources x
    JOIN public.pos_exception_events e ON e.id=x.event_id
    WHERE x.source_id=src.id
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_orders) o
        CROSS JOIN LATERAL jsonb_array_elements(o->'events') ev
        WHERE ev->>'event_key'=e.source_event_key
      )
  ) THEN RETURN 'event_mismatch'; END IF;

  -- Same-order repeated event identifiers remain invalid.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_orders) o
    CROSS JOIN LATERAL jsonb_array_elements(o->'events') ev
    WHERE ev->>'event_key' IS NOT NULL
    GROUP BY o->>'order_key', ev->>'event_key'
    HAVING count(*) > 1
  ) THEN RETURN 'event_mismatch'; END IF;

  -- Shared cross-order references must agree in ALL retained event fields
  -- (event key, type, timestamp and operator), not merely the identifier.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT ev->>'event_key' AS key,
        count(DISTINCT ev) AS variants
      FROM jsonb_array_elements(p_orders) o
      CROSS JOIN LATERAL jsonb_array_elements(o->'events') ev
      WHERE ev->>'event_key' IS NOT NULL
      GROUP BY ev->>'event_key'
      HAVING count(DISTINCT ev) > 1
    ) conflict
  ) THEN RETURN 'event_mismatch'; END IF;

  IF p_preview IS NOT false THEN RETURN 'validated'; END IF;

  INSERT INTO public.pos_owner_payment_days
    (source_id,restaurant_id,location_id,store_id,trading_date,orders,request_id)
  VALUES
    (src.id,src.restaurant_id,src.location_id,p_store,p_day,p_orders,p_request)
  ON CONFLICT(source_id) DO NOTHING;
  IF found THEN RETURN 'saved'; END IF;

  SELECT orders INTO previous FROM public.pos_owner_payment_days
  WHERE source_id=src.id;
  IF previous=p_orders THEN RETURN 'unchanged'; END IF;
  RETURN 'snapshot_conflict';
END
$function$;
COMMIT;
