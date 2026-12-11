create table public.labor_hourly_sales_targets (
  store_id uuid not null references public.stores(id) on delete cascade,
  business_date date not null,
  hour_start time not null check (hour_start < time '24:00' and extract(minute from hour_start) = 0 and extract(second from hour_start) = 0),
  target_sales numeric(12, 2) not null check (target_sales >= 0 and target_sales < 10000000000),
  primary key (store_id, business_date, hour_start)
);

alter table public.labor_hourly_sales_targets enable row level security;
revoke all on table public.labor_hourly_sales_targets from public, anon, authenticated;
grant select, insert, update, delete on table public.labor_hourly_sales_targets to service_role;
