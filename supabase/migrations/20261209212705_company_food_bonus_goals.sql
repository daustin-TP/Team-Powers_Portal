create or replace function bonus_private.defaults()
returns jsonb language sql immutable set search_path = '' as $$
  select '{"pool":5,"gm":80,"supervisor":30,"food":30,"labor":40,"load":10,"adt":10,"extreme":10,"cares_free":2,"cares_fee":50,
    "food_exceeds":0.50,"food_meets":1.00,"food_penalty":2.50}'::jsonb
$$;

create function bonus_private.company_goals(store_goals jsonb, rules jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(store_goals,'{}') || jsonb_build_object('food',jsonb_build_object(
    'exceeds',rules->'food_exceeds','meets',rules->'food_meets','penalty',rules->'food_penalty'
  ))
$$;
revoke all on function bonus_private.company_goals(jsonb,jsonb) from public, anon, authenticated;

create or replace function bonus_private.bonus(p_period date, p_action text, p_store uuid, p_week date, p_version integer, p_values jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role public.portal_role := public.current_portal_role();
  can_approve boolean;
  today date := (now() at time zone 'America/Chicago')::date;
  calendar public.company_fiscal_periods%rowtype;
  rules jsonb;
  store_row record;
  saved bonus_private.store_periods%rowtype;
  scan_week date;
  inputs jsonb;
  base_inputs jsonb;
  period_import jsonb;
  period_inputs jsonb;
  period_estimate jsonb;
  goals jsonb;
  suggestion jsonb;
  report jsonb;
  weeks jsonb;
  stores jsonb := '[]';
  areas jsonb := '[]';
  week_inputs jsonb;
  entry record;
  edit_note text;
  action_detail jsonb;
begin
  if actor is null or actor_role is null or actor_role not in ('admin','manager','supervisor') then
    raise sqlstate '42501' using message='Period Bonuses are available to assigned store leaders.';
  end if;
  can_approve := actor_role='admin' and exists (select 1 from bonus_private.approvers where profile_id=actor);
  if p_action='pending_count' then
    if not can_approve then return '0'::jsonb; end if;
    select period_start into p_period from public.company_fiscal_periods where today between period_start and period_end;
    return to_jsonb((
      select count(*) from public.stores s
      left join bonus_private.store_periods b on b.store_id=s.id and b.period_start=p_period
      cross join lateral (select bonus_private.suggest(s.id,p_period)-'food' as proposed) suggestion
      where s.active and s.store_number ~ '^[0-9]+$' and b.finalized_at is null
        and proposed<>'{}'::jsonb and proposed is distinct from (b.dismissed-'food')
    ));
  end if;
  select * into calendar from public.company_fiscal_periods where period_start=p_period;
  if not found then raise sqlstate 'PT400' using message='Choose a valid company fiscal period.'; end if;

  if p_action not in ('read','preview') then
    if p_action='save_week' then
      if actor_role not in ('admin','manager') then
        raise sqlstate '42501' using message='Only assigned managers and admins can enter weekly results.';
      end if;
    elsif actor_role<>'admin' then
      raise sqlstate '42501' using message='Only an admin can make this change.';
    end if;
    if p_action not in ('save_week','save_period','approve_goals','deny_goals','finalize','save_rules') then
      raise sqlstate 'PT400' using message='Unknown bonus action.';
    end if;
    if p_action in ('approve_goals','deny_goals','finalize') and not can_approve then
      raise sqlstate '42501' using message='Only the designated bonus approver can make this decision.';
    end if;
    perform pg_advisory_xact_lock(22815,1);
  end if;

  select r.rules into rules from bonus_private.period_rules r where r.period_start<=p_period
    order by r.period_start desc limit 1;
  rules := bonus_private.defaults() || coalesce(rules,'{}');
  if p_action='save_rules' then
    if jsonb_typeof(p_values->'rules') is distinct from 'object' or p_values->'previous' is distinct from rules
      or (select array_agg(key order by key) from jsonb_object_keys(p_values->'rules') key)
           is distinct from (select array_agg(key order by key) from jsonb_object_keys(rules) key) then
      raise sqlstate 'PT409' using message='Reload the period and check the rule changes.';
    end if;
    for entry in select * from jsonb_each(p_values->'rules') loop
      if jsonb_typeof(entry.value)<>'number' or (entry.value::text)::numeric not between (case when entry.key in ('food_exceeds','food_meets','food_penalty') then -100 else 0 end) and
        (case when entry.key='cares_fee' then 10000 else 100 end) then
        raise sqlstate 'PT400' using message='Enter a valid value for each payout rule.';
      end if;
    end loop;
    if not can_approve and bonus_private.company_goals('{}',p_values->'rules') is distinct from bonus_private.company_goals('{}',rules) then
      raise sqlstate '42501' using message='Only the designated bonus approver can change company food goals.';
    end if;
    rules := p_values->'rules';
    if (rules->>'food_exceeds')::numeric >= (rules->>'food_meets')::numeric
      or (rules->>'food_meets')::numeric >= (rules->>'food_penalty')::numeric then
      raise sqlstate 'PT400' using message='Food variance thresholds must increase from Exceeds to Meets to Penalty.';
    end if;
    if (rules->>'food')::numeric+(rules->>'labor')::numeric+(rules->>'load')::numeric
      +(rules->>'adt')::numeric+(rules->>'extreme')::numeric<>100
      or (rules->>'cares_free')::numeric<>trunc((rules->>'cares_free')::numeric) then
      raise sqlstate 'PT400' using message='The metric weights must total 100%, and the Customer Cares allowance must be a whole number.';
    end if;
    insert into bonus_private.period_rules(period_start,rules,updated_by) values (p_period,rules,actor)
    on conflict (period_start) do update set rules=excluded.rules,updated_by=actor,updated_at=now();
    return '{}'::jsonb;
  end if;

  if p_action='preview' then
    if not coalesce(public.can_access_store(p_store),false) or not exists (
      select 1 from public.stores s where s.id=p_store and s.active and s.store_number ~ '^[0-9]+$'
    ) then
      raise sqlstate '42501' using message='You do not have access to this store.';
    end if;
    inputs := p_values->'inputs';
    if jsonb_typeof(inputs) is distinct from 'object' or exists (
      select 1 from jsonb_each(inputs) e where jsonb_typeof(e.value)<>'number'
    ) then
      raise sqlstate 'PT400' using message='Enter valid numbers to preview the bonus.';
    end if;
    select * into saved from bonus_private.store_periods where period_start=p_period and store_id=p_store;
    period_estimate := coalesce(saved.finalized->'estimate',bonus_private.estimate(inputs,bonus_private.company_goals(saved.goals,rules),rules));
    return case when actor_role='manager' then period_estimate-'supervisor' else period_estimate end;
  end if;

  if p_action<>'read' then
    if p_store is null or not exists (select 1 from public.stores s where s.id=p_store and s.active and s.store_number ~ '^[0-9]+$')
      or not coalesce(public.can_access_store(p_store),false) then
      raise sqlstate '42501' using message='You do not have access to this store.';
    end if;
    insert into bonus_private.store_periods(period_start,store_id) values (p_period,p_store) on conflict do nothing;
    select * into saved from bonus_private.store_periods where period_start=p_period and store_id=p_store for update;
    if saved.version is distinct from p_version then
      raise sqlstate 'PT409' using message='Someone updated this store. Reload the period and review the latest values.';
    end if;
    if saved.finalized_at is not null then
      raise sqlstate 'PT409' using message='This store’s bonus was finalized for payroll.';
    end if;
    edit_note := trim(coalesce(p_values->>'note',''));
    action_detail := '{}'::jsonb;
    if p_action in ('save_week','save_period') then
      inputs := p_values->'inputs';
      if jsonb_typeof(inputs) is distinct from 'object' then
        raise sqlstate 'PT400' using message='Enter valid bonus inputs.';
      end if;
      for entry in select * from jsonb_each(inputs) loop
        if entry.key not in ('awus','food','labor','load','adt','extreme','cash','cares')
          or jsonb_typeof(entry.value)<>'number' then
          raise sqlstate 'PT400' using message='Enter valid numbers for the eight bonus inputs.';
        end if;
        if (entry.value::text)::numeric not between (case entry.key when 'food' then -100 when 'cash' then -10000000 else 0 end) and 10000000
          or (entry.key='cares' and (entry.value::text)::numeric<>trunc((entry.value::text)::numeric)) then
          raise sqlstate 'PT400' using message='Review the bonus input amounts. Customer Cares must be a whole number.';
        end if;
      end loop;
      if p_action='save_week' then
        if p_week is null or p_week<calendar.period_start or p_week>calendar.period_end
          or (p_week-calendar.period_start)%7<>6 or p_week>=today
          or (actor_role='manager' and calendar.period_end<today) then
          raise sqlstate 'PT400' using message='Managers can edit completed weeks during an open fiscal period.';
        end if;
        action_detail := jsonb_build_object('week',p_week,'before',saved.weekly_edits->(p_week::text),'after',inputs);
        saved.weekly_edits := saved.weekly_edits || jsonb_build_object(p_week::text,inputs);
      else
        if calendar.period_end>=today or length(edit_note) not between 1 and 1200 then
          raise sqlstate 'PT400' using message='After the period closes, add a note explaining the final inputs or PWR corrections.';
        end if;
        action_detail := jsonb_build_object('before',saved.period_edits,'after',inputs,'note',edit_note);
        saved.period_edits := inputs;
      end if;
    elsif p_action in ('approve_goals','deny_goals') then
      suggestion := bonus_private.suggest(p_store,least(p_period,today))-'food';
      if ((p_values->'suggestion')-'food') is distinct from suggestion then
        raise sqlstate 'PT409' using message='The suggested goals changed. Reload before deciding.';
      end if;
      if p_action='deny_goals' then
        saved.dismissed := suggestion;
        action_detail := jsonb_build_object('suggestion',suggestion);
      else
        inputs := p_values->'exceeds';
        if jsonb_typeof(inputs) is distinct from 'object' or not inputs ?& array['labor','load','adt','extreme'] then
          raise sqlstate 'PT400' using message='Enter all five Exceeds goals before approval.';
        end if;
        for entry in select * from bonus_private.metric_rules() where metric<>'food' loop
          if jsonb_typeof(inputs->entry.metric) is distinct from 'number'
            or (inputs->>entry.metric)::numeric not between (case when entry.metric='food' then -100 else 0 end) and 10000 then
            raise sqlstate 'PT400' using message='Enter valid values for the Exceeds goals.';
          end if;
        end loop;
        goals := bonus_private.thresholds(inputs-'food');
        action_detail := jsonb_build_object('before',saved.goals,'after',goals,'suggestion',suggestion,'note',edit_note);
        saved.goals := goals;
        saved.dismissed := suggestion;
      end if;
    else
      select metrics into period_import from public.kpi_period_results where period_start=p_period and store_id=p_store;
      if period_import is null or calendar.period_end>=today then
        raise sqlstate 'PT400' using message='Import the official full-period KPI report before finalizing the bonus.';
      end if;
      period_inputs := bonus_private.import_inputs(period_import,calendar.week_count) || saved.period_edits;
      if p_values->'inputs' is distinct from period_inputs or p_values->'rules' is distinct from rules then
        raise sqlstate 'PT409' using message='The report inputs or payout rules changed. Reload and review before finalizing.';
      end if;
      goals := bonus_private.company_goals(saved.goals,rules);
      period_estimate := bonus_private.estimate(period_inputs,goals,rules);
      if not (period_estimate->>'complete')::boolean then
        raise sqlstate 'PT400' using message='Approve the goals and confirm all eight period inputs before finalizing.';
      end if;
      saved.finalized := jsonb_build_object('inputs',period_inputs,'rules',rules,'estimate',period_estimate,'goals',goals);
      saved.finalized_at := now();
      action_detail := jsonb_build_object('gm',period_estimate->'gm','am',period_estimate->'am','supervisor',period_estimate->'supervisor');
    end if;
    update bonus_private.store_periods set
      version=saved.version+1, goals=saved.goals, dismissed=saved.dismissed, weekly_edits=saved.weekly_edits,
      period_edits=saved.period_edits, finalized=saved.finalized, finalized_at=saved.finalized_at,
      history=saved.history||jsonb_build_array(jsonb_build_object('at',now(),'by',actor,'action',p_action,'detail',action_detail))
    where period_start=p_period and store_id=p_store;
    return '{}'::jsonb;
  end if;

  for store_row in select s.id,s.name,s.store_number from public.stores s
    where s.active and s.store_number ~ '^[0-9]+$' and public.can_access_store(s.id) order by s.name
  loop
    select * into saved from bonus_private.store_periods where period_start=p_period and store_id=store_row.id;
    goals := coalesce(saved.finalized->'goals',bonus_private.company_goals(saved.goals,rules));
    weeks := '[]';
    for scan_week in select p_period+i from generate_series(6,calendar.week_count*7-1,7) i loop
      select metrics into report from public.kpi_weekly_results where store_id=store_row.id and week_end=scan_week;
      base_inputs := bonus_private.import_inputs(report,1);
      week_inputs := base_inputs||coalesce(saved.weekly_edits->(scan_week::text),'{}');
      period_estimate := bonus_private.estimate(week_inputs,goals,coalesce(saved.finalized->'rules',rules));
      weeks := weeks||jsonb_build_array(jsonb_build_object('end',scan_week,'base',base_inputs,
        'inputs',week_inputs,'editable',scan_week<today and (actor_role='admin' or (actor_role='manager' and today<=calendar.period_end)) and saved.finalized_at is null,
        'estimate',case when actor_role='manager' then period_estimate-'supervisor' else period_estimate end));
    end loop;
    select metrics into period_import from public.kpi_period_results where store_id=store_row.id and period_start=p_period;
    base_inputs := bonus_private.import_inputs(period_import,calendar.week_count);
    period_inputs := coalesce(saved.finalized->'inputs',base_inputs||coalesce(saved.period_edits,'{}'));
    period_estimate := coalesce(saved.finalized->'estimate',bonus_private.estimate(period_inputs,goals,rules));
    suggestion := case when actor_role='admin' and saved.finalized_at is null
      then bonus_private.suggest(store_row.id,least(p_period,today))-'food' else '{}'::jsonb end;
    stores := stores||jsonb_build_array(jsonb_build_object(
      'id',store_row.id,'name',store_row.name,'number',store_row.store_number,'version',coalesce(saved.version,0),
      'weeks',weeks,'goals',goals,'official',period_import is not null,'base',base_inputs,'inputs',period_inputs,
      'estimate',case when actor_role='manager' then period_estimate-'supervisor' else period_estimate end,
      'finalized_at',saved.finalized_at
    ) || case when actor_role='admin' then jsonb_build_object('suggestion',suggestion,'dismissed',saved.dismissed-'food',
      'suggested_goals',bonus_private.company_goals(bonus_private.thresholds((select coalesce(jsonb_object_agg(key,value->'exceeds'),'{}') from jsonb_each(suggestion))),rules),
      'history',coalesce(saved.history,'[]')) else '{}'::jsonb end);
  end loop;

  if actor_role='admin' then
    select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name,'stores',(
      select coalesce(jsonb_agg(s.id),'[]') from public.stores s
      where s.id=p.store_id or exists (select 1 from public.profile_store_assignments a where a.profile_id=p.id and a.store_id=s.id)
    )) order by p.full_name),'[]') into areas from public.profiles p where p.active and p.role='supervisor';
  end if;
  return jsonb_build_object('stores',stores,'areas',areas,'closed',calendar.period_end<today)
    || case when actor_role='admin' then jsonb_build_object('rules',rules,'can_approve',can_approve) else '{}'::jsonb end;
end;
$$;
