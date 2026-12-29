insert into users(email,status) values('system@internal.invalid','SUSPENDED');
create unique index one_salary_item on payroll_items(statement_id,source_id) where item_type='SESSION';
alter table migration_batches add column rollback_at timestamptz;