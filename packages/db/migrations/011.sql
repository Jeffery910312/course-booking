alter table teacher_pay_rules
  drop constraint if exists teacher_pay_rules_rule_type_check,
  add constraint teacher_pay_rules_rule_type_check
    check (rule_type in (
      'BASE_SALARY','PER_SESSION','HOURLY','ATTENDANCE_TIER',
      'BASE_PLUS_HEAD','PER_POINT','REVENUE_SHARE',
      'BASE_PLUS_POINT','POINT_TIER'
    )),
  add column min_guarantee_minor bigint not null default 0 check (min_guarantee_minor >= 0),
  add column guarantee_mode text not null default 'IF_ATTENDED'
    check (guarantee_mode in ('IF_ATTENDED','ALWAYS_IF_COMPLETED')),
  add column threshold_points bigint not null default 0 check (threshold_points >= 0);

alter table teacher_pay_tiers
  add column min_points bigint not null default 0 check (min_points >= 0),
  drop constraint if exists teacher_pay_tiers_rule_id_min_people_key,
  add constraint teacher_pay_tiers_rule_people_points_key unique (rule_id, min_people, min_points);
