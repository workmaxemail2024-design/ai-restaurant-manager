create table public.gpf_order_splits (
 source_id uuid primary key references public.pos_captiva_daily_sources(id),
 request_id uuid unique not null, breakdown jsonb not null check(jsonb_typeof(breakdown)='array'),
 received_at timestamptz not null default now()
);
alter table public.gpf_order_splits enable row level security;
revoke all on public.gpf_order_splits from public,anon,authenticated;
grant select on public.gpf_order_splits to authenticated;
grant select,insert on public.gpf_order_splits to service_role;
create policy gpf_read on public.gpf_order_splits for select to authenticated using
(exists(select 1 from public.pos_captiva_daily_sources d where d.id=source_id and d.store_id='02136'));
create view public.gpf_order_breakdown with (security_invoker=true) as
select d.restaurant_id,d.location_id,d.trading_date,d.official_orders,d.official_gross,b.breakdown
from (select distinct on (restaurant_id,location_id,trading_date) * from public.pos_captiva_daily_sources
where store_id='02136' order by restaurant_id,location_id,trading_date,observed_at desc,id desc) d
join public.gpf_order_splits b on b.source_id=d.id where d.journal_coverage='complete';
revoke all on public.gpf_order_breakdown from public,anon,authenticated;
grant select on public.gpf_order_breakdown to authenticated,service_role;
create function public.capture_gpf_split(p_day date,p_rows jsonb,p_request uuid,p_preview boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare src public.pos_captiva_daily_sources%rowtype; evidence jsonb; result jsonb; n int; gross numeric; good boolean; prior jsonb;
begin
 if p_day is null or p_day >= (now() at time zone 'Europe/Dublin')::date or jsonb_typeof(p_rows) is distinct from 'array' or p_request is null then return 'invalid';end if;
 select d.* into src from public.pos_captiva_daily_sources d join public.pos_captiva_store_bindings b
 on d.store_id=b.store_id and d.restaurant_id=b.restaurant_id and d.location_id=b.location_id and b.active
 where d.store_id='02136' and d.trading_date=p_day order by d.observed_at desc,d.id desc limit 1;
 if src.id is null or src.journal_coverage is distinct from 'complete' then return 'no_daily_source'; end if;
 select orders into evidence from public.pos_owner_payment_days where source_id=src.id;
 if evidence is null then return 'awaiting_payments';end if;
 if jsonb_array_length(p_rows)<>src.official_orders or (select count(distinct x->>'key') from jsonb_array_elements(p_rows) x)<>src.official_orders then return 'count_mismatch';end if;
 with ord as (
 select o->>'order_key' k,o->>'order_number' num,
 (select sum((p->>'amount')::numeric*100) from jsonb_array_elements(o->'payments') p where p->>'status'='standard') cents,
 not exists(select 1 from jsonb_array_elements(o->'payments') p where p->>'status' not in ('standard','refund')) valid
 from jsonb_array_elements(evidence) o
 where not exists(select 1 from jsonb_array_elements(o->'events') e where e->>'code'='VOID')
 ), grouped as (
 select x->>'service' service,x->>'provider' provider,count(*) orders,sum(o.cents) cents,
 bool_and(coalesce(o.valid and o.cents>=0 and o.cents=(x->>'cents')::numeric and o.num is not distinct from (x->>'number')
 and x->>'service' in ('dine_in','collection','delivery','unknown')
 and x->>'provider' in ('just_eat','website','other_online','unknown'),false)) ok
 from ord o left join jsonb_array_elements(p_rows) x on o.k=x->>'key' group by 1,2
 )
 select coalesce(sum(orders),0),coalesce(sum(cents),0),coalesce(bool_and(ok),true),
 coalesce(jsonb_agg(jsonb_build_object('service',service,'provider',provider,'orders',orders,'cents',cents::bigint) order by service,provider),'[]'::jsonb)
 into n,gross,good,result from grouped;
 if not good or n is distinct from src.official_orders or gross is distinct from src.official_gross*100 then return 'reconciliation_failed';end if;
 select breakdown into prior from public.gpf_order_splits where source_id=src.id;
 if prior is not null then return case when prior=result then 'unchanged' else 'conflict' end; end if;
 if p_preview is not false then return 'validated';end if;
 insert into public.gpf_order_splits(source_id,request_id,breakdown) values(src.id,p_request,result) on conflict do nothing;
 if found then return 'saved';end if;
 return 'retry';
end;$$;
revoke all on function public.capture_gpf_split(date,jsonb,uuid,boolean) from public,anon,authenticated;
grant execute on function public.capture_gpf_split(date,jsonb,uuid,boolean) to service_role;