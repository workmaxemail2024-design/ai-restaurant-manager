create table public.owner_cash_sheet_versions (
  restaurant_id uuid not null references public.restaurants(id),
  location_id uuid not null references public.locations(id),
  trading_date date not null,
  revision integer not null check (revision > 0),
  sheet jsonb not null check (jsonb_typeof(sheet)='object'),
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid not null default auth.uid(),
  primary key (restaurant_id,location_id,trading_date,revision)
);
alter table public.owner_cash_sheet_versions enable row level security;
revoke all on public.owner_cash_sheet_versions from public, anon, authenticated;
grant select,insert(restaurant_id,location_id,trading_date,revision,sheet) on public.owner_cash_sheet_versions to authenticated;

create policy active_owner_sheets on public.owner_cash_sheet_versions
for all to authenticated using (
  restaurantai_private.can_review_pos(restaurant_id,location_id,'view') and exists (
    select 1 from public.user_restaurants u
    join public.roles r on r.id=u.role_id and r.restaurant_id=u.restaurant_id
    where u.user_id=(select auth.uid()) and u.restaurant_id=owner_cash_sheet_versions.restaurant_id
    and u.is_active and lower(r.name)='owner' and r.permissions @> '{"full_access":true}'::jsonb
  )
);

create function restaurantai_private.validate_owner_cash_sheet()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  amounts text[] := array['openingFloat','cashReceipts','payIns','drawerRefunds','payouts','safeDrops','closingCount','retainedFloat','dropsInBag','bankCredit'];
  labels text[] := array['manager','notes','bankReference','bankDate'];
  data jsonb := new.sheet;
  today date := (now() at time zone 'Europe/Dublin')::date;
  next_revision integer;
  k text;
  started boolean := false;
begin
  if new.trading_date > today or not isfinite(new.trading_date) then
    raise exception 'Select a trading date up to today' using errcode='23514';
  end if;
  if jsonb_typeof(data) is distinct from 'object' or
     (data - amounts - labels - 'bankMatched') <> '{}'::jsonb or
     jsonb_typeof(data->'bankMatched') is distinct from 'boolean' then
    raise exception 'Invalid sheet fields' using errcode='23514';
  end if;
  foreach k in array (amounts || labels) loop
    if jsonb_typeof(data->k) is distinct from 'string' then
      raise exception 'Missing or invalid field %',k using errcode='23514';
    end if;
    if k=any(amounts) and data->>k <> '' and data->>k !~ '^[0-9]{1,8}([.][0-9]{1,2})?$' then
      raise exception 'Invalid amount %',k using errcode='23514';
    end if;
    if (data->>k) ~ '[^[:space:]]' then started:=true; end if;
  end loop;
  if not started or length(data->>'manager')>100 or length(data->>'notes')>2000
    or length(data->>'bankReference')>150 then
    raise exception 'Empty sheet or text too long' using errcode='23514';
  end if;
  if data->>'bankDate' <> '' and (data->>'bankDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (data->>'bankDate')::date>today) then
    raise exception 'Invalid bank date' using errcode='23514';
  end if;
  if (data->>'bankMatched')::boolean and data->>'bankCredit'='' then
    raise exception 'Matched bank credit is missing' using errcode='23514';
  end if;
  select coalesce(max(v.revision),0)+1 into next_revision from public.owner_cash_sheet_versions v
  where v.restaurant_id=new.restaurant_id and v.location_id=new.location_id and v.trading_date=new.trading_date;
  if next_revision is distinct from new.revision then
    raise exception 'Reload the latest version before saving' using errcode='23505';
  end if;
  new.created_at:=clock_timestamp();
  new.created_by:=auth.uid();
  return new;
end $$;
revoke all on function restaurantai_private.validate_owner_cash_sheet() from public,anon,authenticated;
create trigger check_owner_cash_sheet before insert on public.owner_cash_sheet_versions
for each row execute function restaurantai_private.validate_owner_cash_sheet();
notify pgrst,'reload schema';