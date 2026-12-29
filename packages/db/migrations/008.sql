-- 002 already prevents UPDATE, DELETE and TRUNCATE on transfers, lots and ledger.
-- One transfer is one group. Keep the same UUID in the audit and both ledger rows.
alter table card_transfers
  add column actor_id uuid not null references users,
  add column reason text not null check (btrim(reason)<>''),
  add column transfer_group_id uuid generated always as (id) stored not null,
  add unique (id,to_card_id);
create unique index one_rollover_per_source on card_transfers(from_card_id) where kind='ROLLOVER';

-- A recipient card is created before its transfer in the same transaction.
-- The deferred FK also pins the transfer to this specific receiving card.
alter table student_cards
  drop constraint student_cards_check,
  drop constraint student_cards_status_check,
  add column origin_transfer_id uuid,
  add constraint card_origin check (num_nonnulls(order_item_id,batch_id,origin_transfer_id)=1),
  add foreign key (origin_transfer_id,id) references card_transfers(id,to_card_id) deferrable initially deferred,
  add check (status in ('ACTIVE','PENDING_ACTIVATION','EXPIRED','VOIDED','ROLLED_OVER')),
  add check (status<>'ROLLED_OVER' or
    (balance_points=0 and reserved_points=0 and available_value_minor=0 and reserved_value_minor=0));

alter table card_ledger
  add column transfer_group_id uuid references card_transfers(id),
  add constraint transfer_event check (
    (transfer_group_id is not null) =
    (event_type in ('ROLLOVER_OUT','ROLLOVER_IN','TRANSFER_OUT','TRANSFER_IN'))),
  add constraint transfer_available_only check (transfer_group_id is null or
    (reserved_points_delta=0 and reserved_value_delta_minor=0 and allocation_id is null and reversal_of_id is null));
create unique index one_transfer_leg_per_direction on card_ledger(transfer_group_id,(right(event_type,3)='OUT'))
  where transfer_group_id is not null;
-- A rollover credits an existing card. Only TRANSFER_IN issues a new card.
drop index single_card_issue;
create unique index single_card_issue on card_ledger(card_id)
  where event_type in ('PURCHASE_CREDIT','MIGRATION_OPENING_BALANCE','TRANSFER_IN');

-- Retain the byte representation used by 002 for all pre-existing entries.
create or replace function ledger_hash(e card_ledger) returns text language sql stable set timezone='UTC' as $$
 select encode(sha256(convert_to((case when e.transfer_group_id is null
   then to_jsonb(e)-'entry_hash'-'transfer_group_id' else to_jsonb(e)-'entry_hash' end)::text,'UTF8')),'hex')
$$;

-- Post both sides atomically through the existing chain and period guards.
-- No journal: both cards are in the same AVAILABLE account.
create function post_card_transfer() returns trigger language plpgsql as $$
declare src student_cards; dst student_cards;
begin
 perform id from student_cards where id in (new.from_card_id,new.to_card_id) order by id for update;
 select * into strict src from student_cards where id=new.from_card_id;
 select * into strict dst from student_cards where id=new.to_card_id;
 if src.status<>'ACTIVE' or dst.status<>'ACTIVE'
    or (src.expires_at>clock_timestamp() and dst.expires_at>clock_timestamp()) is not true
    or src.balance_points<new.points then raise exception 'unavailable card'; end if;
 if new.kind='ROLLOVER' then
   if src.student_id<>dst.student_id or src.reserved_points<>0
      or src.balance_points<>new.points or src.available_value_minor<>new.amount_minor
      or dst.origin_transfer_id=new.id then raise exception 'invalid rollover'; end if;
 else
   if src.student_id=dst.student_id or dst.origin_transfer_id is distinct from new.id
      or dst.original_points<>new.points or dst.paid_amount_minor<>new.amount_minor
      or dst.valid_from is distinct from src.valid_from or dst.expires_at<>src.expires_at
      or dst.plan_snapshot is distinct from (src.plan_snapshot || jsonb_build_object('transferred_from',src.id))
      or new.amount_minor<>div(src.available_value_minor::numeric*new.points,src.balance_points)
      or not exists(select from card_value_lots where card_id=dst.id
                    and unit_price_num=new.amount_minor and unit_price_den=new.points)
   then raise exception 'invalid transfer'; end if;
 end if;
 insert into card_ledger(card_id,event_type,available_points_delta,available_value_delta_minor,
                         reserved_points_delta,reserved_value_delta_minor,actor_id,reason,transfer_group_id)
 values (src.id,new.kind||'_OUT',-new.points,-new.amount_minor,0,0,new.actor_id,new.reason,new.id),
        (dst.id,new.kind||'_IN',new.points,new.amount_minor,0,0,new.actor_id,new.reason,new.id);
 if new.kind='ROLLOVER' then
   update student_cards set status='ROLLED_OVER' where id=src.id;
 end if;
 return null;
end $$;
create trigger post_transfer after insert on card_transfers for each row execute function post_card_transfer();
