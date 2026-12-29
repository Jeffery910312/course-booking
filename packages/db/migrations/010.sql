create table external_identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  provider text not null check (provider in ('LINE')),
  provider_subject text not null,
  display_name text,
  picture_url text,
  linked_at timestamptz not null default now(),
  unique (provider, provider_subject),
  unique (user_id, provider)
);

create table notification_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  channel text not null default 'LINE' check (channel in ('LINE')),
  event_type text not null,
  dedupe_key text not null unique,
  payload jsonb not null,
  status text not null default 'PENDING' check (status in ('PENDING','SENT','SKIPPED_UNLINKED','FAILED')),
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index notification_outbox_status_created on notification_outbox(status, created_at);
create index notification_outbox_user_created on notification_outbox(user_id, created_at desc);

create table announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) > 0),
  body text not null check (length(trim(body)) > 0),
  audience text not null default 'ALL' check (audience in ('ALL','STUDENTS','TEACHERS')),
  level text not null default 'INFO' check (level in ('INFO','WARNING','PROMO')),
  pinned boolean not null default false,
  starts_at timestamptz not null default now(),
  ends_at timestamptz check (ends_at is null or ends_at > starts_at),
  active boolean not null default true,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index announcements_active_pinned_created on announcements(active, pinned desc, created_at desc);
