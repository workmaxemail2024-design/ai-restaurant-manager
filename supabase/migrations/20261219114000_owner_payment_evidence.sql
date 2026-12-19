create table public.pos_owner_payment_days (
 source_id uuid primary key references public.pos_captiva_daily_sources(id) on delete cascade,
 restaurant_id uuid not null, location_id uuid not null, store_id text not null,
 trading_date date not null, observed_at timestamptz not null default now(),
 orders jsonb not null check(jsonb_typeof(orders)='array'),
 request_id uuid unique not null
);
create index pos_owner_payment_loc_date on public.pos_owner_payment_days(restaurant_id,location_id,trading_date);
alter table public.pos_owner_payment_days enable row level security;
revoke all on public.pos_owner_payment_days from public,anon,authenticated;
grant select on public.pos_owner_payment_days to authenticated;
grant select,insert on public.pos_owner_payment_days to service_role;
create policy owner_payment_read on public.pos_owner_payment_days for select to authenticated using (
 restaurantai_private.can_review_pos(restaurant_id,location_id,'view') and exists (
 select 1 from public.user_restaurants u join public.roles r on r.id=u.role_id and r.restaurant_id=u.restaurant_id
 where u.restaurant_id=pos_owner_payment_days.restaurant_id and u.user_id=(select auth.uid()) and u.is_active and lower(r.name)='owner' and r.permissions @> '{"full_access":true}'::jsonb));
create function public.capture_owner_payments(p_store text,p_day date,p_orders jsonb,p_request uuid,p_preview boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare src public.pos_captiva_daily_sources%rowtype; totals record; previous jsonb;
begin
 if p_day >= (now() at time zone 'Europe/Dublin')::date or p_orders is null or jsonb_typeof(p_orders)<>'array' then return 'invalid'; end if;
 select d.* into src from public.pos_captiva_daily_sources d
 join public.pos_captiva_store_bindings b on b.store_id=d.store_id and b.restaurant_id=d.restaurant_id and b.location_id=d.location_id and b.active
 where d.store_id=p_store and d.trading_date=p_day order by d.observed_at desc,d.id desc limit 1;
 if src.id is null or src.journal_coverage is distinct from 'complete' then return 'awaiting_complete_source'; end if;
 select count(*) n, count(p->>'amount') known,
 coalesce(sum((p->>'amount')::numeric) filter(where p->>'status'='standard'),0) std,
 coalesce(sum((p->>'amount')::numeric) filter(where p->>'status'='refund'),0) refunds,
 coalesce(sum((p->>'amount')::numeric) filter(where p->>'status'='other'),0) other
 into totals from jsonb_array_elements(p_orders) o cross join lateral jsonb_array_elements(o->'payments') p;
 if totals.n<>totals.known or totals.n is distinct from src.journal_payment_records or totals.std is distinct from src.journal_standard_payments or totals.refunds is distinct from src.journal_refund_payments or totals.other is distinct from src.journal_other_payments then return 'payment_mismatch'; end if;
 if exists (select 1 from public.pos_captiva_event_sources x join public.pos_exception_events e on e.id=x.event_id
 where x.source_id=src.id and (select count(*) from jsonb_array_elements(p_orders) o cross join lateral jsonb_array_elements(o->'events') ev where ev->>'event_key'=e.source_event_key)<>1) then return 'event_mismatch'; end if;
 if p_preview is not false then return 'validated'; end if;
 insert into public.pos_owner_payment_days(source_id,restaurant_id,location_id,store_id,trading_date,orders,request_id)
 values(src.id,src.restaurant_id,src.location_id,p_store,p_day,p_orders,p_request) on conflict(source_id) do nothing;
 if found then return 'saved'; end if;
 select orders into previous from public.pos_owner_payment_days where source_id=src.id;
 if previous=p_orders then return 'unchanged'; end if;
 return 'snapshot_conflict';
end $$;
revoke all on function public.capture_owner_payments(text,date,jsonb,uuid,boolean) from public,anon,authenticated;
grant execute on function public.capture_owner_payments(text,date,jsonb,uuid,boolean) to service_role;