-- v0.8.1 schema: lock studio brand icon, add user real_name, nickname, and avatar customization (DEFAULT / CUSTOM / LINE).

-- 1. Lock studio brand icon permanently to the official BRAND icon
update studio_settings
set logo_style = 'BRAND',
    logo_text = ''
where id = 1
  and (logo_style <> 'BRAND' or logo_text <> '');

alter table studio_settings
  add constraint studio_logo_locked
    check (logo_style = 'BRAND' and logo_text = '');

-- 2. User real name, nickname, and avatar customization
alter table users
  add column real_name text not null default ''
    check (char_length(real_name) <= 120),
  add column nickname text not null default ''
    check (char_length(nickname) <= 60),
  add column avatar_mode text not null default 'DEFAULT'
    check (avatar_mode in ('DEFAULT', 'CUSTOM', 'LINE')),
  add column avatar_data_url text
    check (
      avatar_data_url is null
      or (
        char_length(avatar_data_url) <= 200000
        and avatar_data_url ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$'
      )
    ),
  add constraint users_custom_avatar_present
    check (avatar_mode <> 'CUSTOM' or avatar_data_url is not null);

-- Backfill existing users' real_name from student/teacher profiles or email prefix
update users u
set real_name = left(coalesce(
  nullif(btrim(s.name), ''),
  nullif(btrim(t.name), ''),
  split_part(u.email, '@', 1)
), 120)
from (select id from users) base
left join students s on s.user_id = base.id
left join teachers t on t.user_id = base.id
where u.id = base.id
  and u.real_name = '';

-- Keep users.real_name synced whenever a student or teacher record is created or renamed
create function sync_user_real_name() returns trigger language plpgsql as $$
begin
  update users
  set real_name = left(new.name, 120)
  where id = new.user_id
    and real_name is distinct from left(new.name, 120);
  return null;
end $$;

create trigger sync_student_real_name
  after insert or update of name on students
  for each row execute function sync_user_real_name();

create trigger sync_teacher_real_name
  after insert or update of name on teachers
  for each row execute function sync_user_real_name();
