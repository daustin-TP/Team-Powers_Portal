alter table public.labor_scheduling_events
  add column historical_demand_weight numeric not null default 1
  check (historical_demand_weight between 0 and 1);

update public.labor_scheduling_events
set historical_demand_weight = 0.25
where scope = 'company'
  and category = 'promotion'
  and name = 'Boost Week'
  and status = 'active'
  and start_date = date '2026-11-30'
  and end_date = date '2026-12-09';
