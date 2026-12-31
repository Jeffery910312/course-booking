-- v0.7.1 schema: scheduled launch (sale_starts_at) and scheduled sunset (sale_ends_at) for card plans.

alter table card_plans
  add column sale_starts_at timestamptz(3),
  add column sale_ends_at timestamptz(3),
  add constraint card_plans_sale_window
    check (sale_starts_at is null or sale_ends_at is null or sale_ends_at > sale_starts_at);

create index card_plans_sale_schedule
  on card_plans(sale_starts_at, sale_ends_at)
  where active and plan_kind = 'GENERAL';
