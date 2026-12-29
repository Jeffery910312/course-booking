alter table journal_entries add column posting_tx xid8;
alter table journal_entries alter column posting_tx set default pg_current_xact_id();
create or replace function posting_guard() returns trigger language plpgsql as $$
begin
 if TG_TABLE_NAME='journal_entries' then
 new.posting_tx:=pg_current_xact_id();
 perform check_period(new.posting_date);
 elsif TG_TABLE_NAME='journal_lines' then
 if not exists(select from journal_entries where id=new.entry_id and posting_tx=pg_current_xact_id()) then raise exception 'journal already posted'; end if;
 else perform check_period((new.created_at at time zone 'Asia/Taipei')::date); end if;
 return new;
end $$;