begin;

create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table public.devices (
  user_id uuid not null references public.profiles on delete cascade,
  id text not null,
  configuration jsonb not null,
  primary key (user_id, id)
);
create table public.calibration_sessions (
  user_id uuid not null,
  id text not null,
  device_id text not null,
  calibrated_at timestamptz not null,
  feature_version integer not null check (feature_version > 0),
  passed boolean not null,
  ready boolean not null default false,
  calibration jsonb not null,
  rejections jsonb not null default '{}',
  primary key (user_id, id),
  foreign key (user_id, device_id) references public.devices on delete cascade
);
create table public.calibration_samples (
  user_id uuid not null,
  session_id text not null,
  ordinal integer not null check (ordinal >= 0),
  partition text not null check (partition in ('training', 'validation')),
  sample jsonb not null,
  primary key (user_id, session_id, partition, ordinal),
  foreign key (user_id, session_id) references public.calibration_sessions on delete cascade
);
create table public.validation_results (
  user_id uuid not null,
  session_id text not null,
  metrics jsonb not null,
  primary key (user_id, session_id),
  foreign key (user_id, session_id) references public.calibration_sessions on delete cascade
);
create table public.personal_models (
  user_id uuid not null,
  id uuid not null default gen_random_uuid(),
  device_id text not null,
  status text not null check (status in ('candidate', 'rejected', 'approved', 'retired')),
  parameters jsonb,
  metrics jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, id),
  foreign key (user_id, device_id) references public.devices on delete cascade
);
create table public.training_jobs (
  user_id uuid not null,
  id uuid not null default gen_random_uuid(),
  device_id text not null,
  status text not null check (status in ('running', 'completed', 'skipped', 'failed')),
  summary jsonb not null default '{}',
  created_at timestamptz not null default now(),
  primary key (user_id, id),
  foreign key (user_id, device_id) references public.devices on delete cascade
);
create table public.user_preferences (
  user_id uuid primary key references public.profiles on delete cascade,
  preferences jsonb not null default '{}',
  changed_at timestamptz not null default now()
);

do $$
declare relation text;
begin
  foreach relation in array array[
    'profiles','devices','calibration_sessions','calibration_samples','validation_results',
    'personal_models','training_jobs','user_preferences'
  ] loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from anon, authenticated', relation);
    execute format('grant select, insert, update, delete on public.%I to service_role', relation);
    if relation in ('personal_models','training_jobs') then
      execute format('grant select on public.%I to authenticated', relation);
      execute format('create policy own_rows on public.%I for select to authenticated using (user_id = (select auth.uid()))', relation);
    else
      execute format('grant select, insert, update, delete on public.%I to authenticated', relation);
      execute format('create policy own_rows on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', relation);
    end if;
  end loop;
end $$;
commit;
