-- v0.6.0 schema: white-label studio branding, customizable themes, and default studio settings.

create table studio_settings (
  id smallint primary key default 1 check (id = 1),
  studio_name text not null default '日常教室'
    check (char_length(btrim(studio_name)) between 1 and 60),
  studio_subtitle text not null default '課程預約與教室營運'
    check (char_length(studio_subtitle) <= 120),
  logo_style text not null default 'BRAND'
    check (logo_style in ('BRAND', 'LOTUS', 'SPARK', 'STUDIO', 'MONOGRAM')),
  logo_text text not null default ''
    check (char_length(logo_text) <= 8),
  theme_preset text not null default 'FOREST'
    check (theme_preset in ('FOREST', 'TERRACOTTA', 'OCEAN', 'PLUM', 'SLATE', 'ESPRESSO', 'CUSTOM')),
  custom_primary_hex text
    check (custom_primary_hex is null or custom_primary_hex ~ '^#[0-9A-Fa-f]{6}$'),
  custom_accent_hex text
    check (custom_accent_hex is null or custom_accent_hex ~ '^#[0-9A-Fa-f]{6}$'),
  default_color_mode text not null default 'AUTO'
    check (default_color_mode in ('AUTO', 'LIGHT', 'DARK')),
  border_radius_style text not null default 'ROUNDED'
    check (border_radius_style in ('ROUNDED', 'BALANCED', 'SHARP')),
  contact_phone text not null default ''
    check (char_length(contact_phone) <= 60),
  contact_address text not null default ''
    check (char_length(contact_address) <= 200),
  business_hours text not null default ''
    check (char_length(business_hours) <= 200),
  announcement_banner text not null default ''
    check (char_length(announcement_banner) <= 240),
  booking_cancel_hours_default int not null default 12
    check (booking_cancel_hours_default between 0 and 720),
  updated_at timestamptz(3) not null default now(),
  updated_by uuid references users(id),
  check (theme_preset <> 'CUSTOM' or custom_primary_hex is not null)
);

create trigger no_delete
  before delete on studio_settings
  for each row execute function deny_change();
create trigger no_truncate
  before truncate on studio_settings
  for each statement execute function deny_change();

insert into studio_settings(id) values (1) on conflict (id) do nothing;
