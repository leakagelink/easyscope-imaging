-- HanScope admin panel setup.
-- Run once in Lovable: More > Database > Manage > SQL editor. Safe to run again.

-- pgcrypto comes preinstalled on the backend. Fail early if this editor cannot manage logins.
do $$ begin
  if not has_table_privilege('auth.users', 'insert') or not has_table_privilege('auth.users', 'update')
     or not has_table_privilege('auth.users', 'delete') or not has_table_privilege('auth.identities', 'insert') then
    raise exception 'This SQL editor cannot manage login accounts';
  end if;
end $$;

-- ---------------------------------------------------------------- tables

create table if not exists public.app_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.app_admins enable row level security;
revoke all on public.app_admins from anon, authenticated;
grant all on public.app_admins to service_role;

create table if not exists public.app_blocked_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.app_blocked_users enable row level security;
revoke all on public.app_blocked_users from anon, authenticated;
grant all on public.app_blocked_users to service_role;

create table if not exists public.app_settings (
  id integer primary key default 1 check (id = 1),
  announcement text not null default '',
  announcement_enabled boolean not null default false,
  support_email text not null default 'hanscopecam@gmail.com',
  min_password_length integer not null default 6 check (min_password_length between 4 and 64),
  updated_at timestamptz not null default now()
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
grant select on public.app_settings to anon, authenticated;
grant all on public.app_settings to service_role;
drop policy if exists "anyone reads settings" on public.app_settings;
create policy "anyone reads settings" on public.app_settings for select to anon, authenticated using (true);

create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  admin_id uuid,
  admin_email text not null default '',
  action text not null,
  target text not null default '',
  created_at timestamptz not null default now()
);
alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from anon, authenticated;
grant all on public.admin_audit_log to service_role;

-- ---------------------------------------------------------------- access helpers

create or replace function public.is_app_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_admins where user_id = auth.uid());
$$;

create or replace function public.is_app_blocked() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_blocked_users where user_id = auth.uid());
$$;

revoke all on function public.is_app_admin() from public, anon;
revoke all on function public.is_app_blocked() from public, anon;
grant execute on function public.is_app_admin() to authenticated, service_role;
grant execute on function public.is_app_blocked() to authenticated, service_role;

-- Admins reach every row. Blocked users lose access at once, even with a live session.
do $$ declare t text; begin
  foreach t in array array['doctors','clinics','clinic_locations','patients','reports','clinical_media'] loop
    execute format('drop policy if exists "admin full access" on public.%I', t);
    execute format('create policy "admin full access" on public.%I for all to authenticated using ((select public.is_app_admin())) with check ((select public.is_app_admin()))', t);
    execute format('drop policy if exists "blocked users denied" on public.%I', t);
    execute format('create policy "blocked users denied" on public.%I as restrictive for all to authenticated using (not (select public.is_app_blocked())) with check (not (select public.is_app_blocked()))', t);
  end loop;
end $$;

do $$ begin
  drop policy if exists "clinical admin full access" on storage.objects;
  create policy "clinical admin full access" on storage.objects for all to authenticated
    using (bucket_id = 'clinical' and (select public.is_app_admin()))
    with check (bucket_id = 'clinical' and (select public.is_app_admin()));
  drop policy if exists "clinical blocked users denied" on storage.objects;
  create policy "clinical blocked users denied" on storage.objects as restrictive for all to authenticated
    using (not (select public.is_app_blocked()))
    with check (not (select public.is_app_blocked()));
exception when insufficient_privilege then
  raise warning 'Storage access for admins could not be added: %', sqlerrm;
end $$;

-- ---------------------------------------------------------------- internal helpers

create or replace function public.hs_require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_app_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
end $$;

-- The SQL editor may stop halfway, before the grants at the end are tightened.
-- Calls from the app always arrive through the "authenticator" login.
create or replace function public.hs_require_setup_or_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if session_user in ('authenticator', 'anon', 'authenticated') and not public.is_app_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
end $$;
create or replace function public.hs_log(p_action text, p_target text) returns void
language sql security definer set search_path = public as $$
  insert into public.admin_audit_log (admin_id, admin_email, action, target)
  select auth.uid(), coalesce((select email from auth.users where id = auth.uid()), ''), p_action, coalesce(p_target, '') where public.is_app_admin();
$$;

create or replace function public.hs_clean_email(p_email text) returns text
language plpgsql immutable set search_path = public as $$
declare v text := lower(btrim(coalesce(p_email, '')));
begin
  if v !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v) > 254 then
    raise exception 'Enter a valid login ID or email';
  end if;
  return v;
end $$;

create or replace function public.hs_hash_password(p_password text) returns text
language plpgsql volatile security definer set search_path = public, extensions as $$
declare v_min integer;
begin
  perform public.hs_require_setup_or_admin();
  select min_password_length into v_min from public.app_settings where id = 1;
  v_min := coalesce(v_min, 6);
  if length(coalesce(p_password, '')) < v_min then
    raise exception 'Password must be at least % characters', v_min;
  end if;
  if octet_length(p_password) > 72 then
    raise exception 'Password is too long (72 characters maximum)';
  end if;
  return crypt(p_password, gen_salt('bf', 10));
end $$;

create or replace function public.hs_insert_user(p_email text, p_hash text) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare v_id uuid := gen_random_uuid();
begin
  perform public.hs_require_setup_or_admin();
  if exists (select 1 from auth.users where lower(email) = p_email) then
    raise exception 'A user with this login ID already exists';
  end if;
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token
  ) values (
    '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', p_email, p_hash, now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{"email_verified":true}'::jsonb, now(), now(),
    '', '', '', '', '', '', '', ''
  );
  insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (v_id::text, v_id, jsonb_build_object('sub', v_id::text, 'email', p_email, 'email_verified', true, 'phone_verified', false),
          'email', now(), now(), now());
  return v_id;
end $$;

create or replace function public.hs_end_sessions(p_user uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.hs_require_setup_or_admin();
  delete from auth.sessions where user_id = p_user;
exception when insufficient_privilege or undefined_table then
  null;
end $$;

create or replace function public.hs_set_login(p_user uuid, p_email text, p_password text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare v_old text; v_new text;
begin
  perform public.hs_require_setup_or_admin();
  select email into v_old from auth.users where id = p_user;
  if not found then raise exception 'User not found'; end if;

  if coalesce(btrim(p_email), '') <> '' then
    v_new := public.hs_clean_email(p_email);
    if v_new is distinct from lower(v_old) then
      if exists (select 1 from auth.users where lower(email) = v_new and id <> p_user) then
        raise exception 'A user with this login ID already exists';
      end if;
      update auth.users set email = v_new, email_change = '', email_change_token_new = '',
        email_change_token_current = '', email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now()
      where id = p_user;
      update auth.identities set identity_data = identity_data || jsonb_build_object('email', v_new), updated_at = now()
      where user_id = p_user and provider = 'email';
    end if;
  end if;

  if coalesce(p_password, '') <> '' then
    update auth.users set encrypted_password = public.hs_hash_password(p_password),
      email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now()
    where id = p_user;
  end if;
end $$;

create or replace function public.hs_save_profile(p_user uuid, p_profile jsonb) returns void
language plpgsql volatile security definer set search_path = public as $$
declare v_clinic uuid;
begin
  perform public.hs_require_setup_or_admin();
  insert into public.doctors (user_id) values (p_user) on conflict (user_id) do nothing;
  update public.doctors set
    doctor_name = coalesce(p_profile->>'doctor_name', doctor_name),
    qualification = coalesce(p_profile->>'qualification', qualification),
    registration_number = coalesce(p_profile->>'registration_number', registration_number)
  where user_id = p_user;

  select id into v_clinic from public.clinics where doctor_id = p_user order by is_primary desc, created_at limit 1;
  if v_clinic is null then
    insert into public.clinics (doctor_id, is_primary) values (p_user, true) returning id into v_clinic;
  end if;
  update public.clinics set
    clinic_name = coalesce(p_profile->>'clinic_name', clinic_name),
    phone = coalesce(p_profile->>'phone', phone),
    address = coalesce(p_profile->>'address', address)
  where id = v_clinic;
end $$;

-- ---------------------------------------------------------------- admin API

create or replace function public.admin_list_users() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.hs_require_admin();
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
      select u.id, u.email, u.created_at, u.last_sign_in_at,
        exists (select 1 from public.app_admins a where a.user_id = u.id) as is_admin,
        (exists (select 1 from public.app_blocked_users b where b.user_id = u.id)
          or coalesce(u.banned_until > now(), false)) as blocked,
        coalesce(d.doctor_name, '') as doctor_name,
        coalesce(d.qualification, '') as qualification,
        coalesce(d.registration_number, '') as registration_number,
        coalesce(c.clinic_name, '') as clinic_name,
        coalesce(c.phone, '') as phone,
        coalesce(c.address, '') as address,
        (select count(*) from public.patients p where p.doctor_id = u.id and p.patient_id is distinct from 'GALLERY') as patients,
        (select count(*) from public.reports r where r.doctor_id = u.id) as reports,
        (select count(*) from public.clinical_media m where m.doctor_id = u.id) as media
      from auth.users u
      left join public.doctors d on d.user_id = u.id
      left join lateral (
        select * from public.clinics cl where cl.doctor_id = u.id order by cl.is_primary desc, cl.created_at limit 1
      ) c on true
    ) x
  ), '[]'::jsonb);
end $$;

create or replace function public.admin_create_user(p_email text, p_password text, p_profile jsonb default '{}'::jsonb, p_is_admin boolean default false)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare v_email text; v_id uuid;
begin
  perform public.hs_require_admin();
  v_email := public.hs_clean_email(p_email);
  v_id := public.hs_insert_user(v_email, public.hs_hash_password(p_password));
  if p_is_admin then
    insert into public.app_admins (user_id) values (v_id);
  else
    perform public.hs_save_profile(v_id, coalesce(p_profile, '{}'::jsonb));
  end if;
  perform public.hs_log(case when p_is_admin then 'Created admin' else 'Created user' end, v_email);
  return v_id;
end $$;

create or replace function public.admin_update_user(p_user uuid, p_email text default null, p_password text default null, p_profile jsonb default null)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.hs_require_admin();
  if p_user = auth.uid() then
    raise exception 'Use My Account to change your own login';
  end if;
  perform public.hs_set_login(p_user, p_email, p_password);
  if coalesce(p_password, '') <> '' then perform public.hs_end_sessions(p_user); end if;
  if p_profile is not null and not exists (select 1 from public.app_admins where user_id = p_user) then
    perform public.hs_save_profile(p_user, p_profile);
  end if;
  perform public.hs_log(case when coalesce(p_password, '') <> '' then 'Updated user and password' else 'Updated user' end,
    (select email from auth.users where id = p_user));
end $$;

create or replace function public.admin_set_blocked(p_user uuid, p_blocked boolean) returns void
language plpgsql volatile security definer set search_path = public as $$
declare v_email text;
begin
  perform public.hs_require_admin();
  if p_user = auth.uid() then raise exception 'You cannot block your own account'; end if;
  select email into v_email from auth.users where id = p_user;
  if not found then raise exception 'User not found'; end if;
  if p_blocked then
    if exists (select 1 from public.app_admins where user_id = p_user) then
      raise exception 'Remove admin access before blocking this user';
    end if;
    insert into public.app_blocked_users (user_id) values (p_user) on conflict do nothing;
    update auth.users set banned_until = now() + interval '100 years', updated_at = now() where id = p_user;
    perform public.hs_end_sessions(p_user);
  else
    delete from public.app_blocked_users where user_id = p_user;
    update auth.users set banned_until = null, updated_at = now() where id = p_user;
  end if;
  perform public.hs_log(case when p_blocked then 'Blocked user' else 'Unblocked user' end, v_email);
end $$;

create or replace function public.admin_set_role(p_user uuid, p_is_admin boolean) returns void
language plpgsql volatile security definer set search_path = public as $$
declare v_email text;
begin
  perform public.hs_require_admin();
  if p_user = auth.uid() then raise exception 'You cannot change your own role'; end if;
  select email into v_email from auth.users where id = p_user;
  if not found then raise exception 'User not found'; end if;
  if p_is_admin then
    if exists (select 1 from public.app_blocked_users where user_id = p_user) then
      raise exception 'Unblock this user first';
    end if;
    insert into public.app_admins (user_id) values (p_user) on conflict do nothing;
  else
    delete from public.app_admins where user_id = p_user;
  end if;
  perform public.hs_log(case when p_is_admin then 'Granted admin access' else 'Removed admin access' end, v_email);
end $$;

create or replace function public.admin_delete_user(p_user uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
declare v_email text;
begin
  perform public.hs_require_admin();
  if p_user = auth.uid() then raise exception 'You cannot delete your own account'; end if;
  select email into v_email from auth.users where id = p_user;
  if not found then raise exception 'User not found'; end if;
  delete from public.clinical_media where doctor_id = p_user;
  delete from public.reports where doctor_id = p_user;
  delete from public.patients where doctor_id = p_user;
  delete from public.clinic_locations where doctor_id = p_user;
  delete from public.clinics where doctor_id = p_user;
  delete from public.doctors where user_id = p_user;
  delete from auth.users where id = p_user;
  perform public.hs_log('Deleted user', v_email);
end $$;

create or replace function public.admin_update_self(p_current_password text, p_email text default null, p_password text default null)
returns void language plpgsql volatile security definer set search_path = public, extensions as $$
declare v_hash text;
begin
  perform public.hs_require_admin();
  select encrypted_password into v_hash from auth.users where id = auth.uid();
  if coalesce(v_hash, '') = '' or coalesce(p_current_password, '') = '' or crypt(p_current_password, v_hash) <> v_hash then
    raise exception 'Current password is incorrect';
  end if;
  perform public.hs_set_login(auth.uid(), p_email, p_password);
  perform public.hs_log('Changed own login details', (select email from auth.users where id = auth.uid()));
end $$;

create or replace function public.admin_save_settings(p_settings jsonb) returns void
language plpgsql volatile security definer set search_path = public as $$
declare v_min integer := (p_settings->>'min_password_length')::integer;
begin
  perform public.hs_require_admin();
  if v_min is not null and (v_min < 4 or v_min > 64) then
    raise exception 'Minimum password length must be between 4 and 64';
  end if;
  update public.app_settings set
    announcement = coalesce(p_settings->>'announcement', announcement),
    announcement_enabled = coalesce((p_settings->>'announcement_enabled')::boolean, announcement_enabled),
    support_email = case when p_settings ? 'support_email' then public.hs_clean_email(p_settings->>'support_email') else support_email end,
    min_password_length = coalesce(v_min, min_password_length),
    updated_at = now()
  where id = 1;
  perform public.hs_log('Updated app settings', '');
end $$;

create or replace function public.admin_log(p_action text, p_target text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.hs_require_admin();
  perform public.hs_log(left(p_action, 100), left(p_target, 200));
end $$;

create or replace function public.admin_audit(p_limit integer default 100) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.hs_require_admin();
  return coalesce((
    select jsonb_agg(to_jsonb(l) order by l.id desc)
    from (select * from public.admin_audit_log order by id desc limit least(greatest(coalesce(p_limit, 100), 1), 500)) l
  ), '[]'::jsonb);
end $$;

-- Only signed-in users may call the admin API, and each function checks for admin again.
do $$ declare f record; begin
  for f in
    select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'hs\_%' or p.proname in (
      'admin_list_users','admin_create_user','admin_update_user','admin_set_blocked','admin_set_role',
      'admin_delete_user','admin_update_self','admin_save_settings','admin_log','admin_audit'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname like 'admin\_%' then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- first admin

do $$
declare
  v_email text := 'hello@admin.com';
  v_hash text := '__ADMIN_PASSWORD_HASH__';
  v_id uuid;
begin
  -- Running this again must not bring back the first login after it was changed.
  if exists (select 1 from public.app_admins) then return; end if;
  if v_hash !~ '^\$2[aby]\$' then raise exception 'Admin password hash is missing'; end if;
  select id into v_id from auth.users where lower(email) = v_email;
  if v_id is null then
    v_id := public.hs_insert_user(v_email, v_hash);
  else
    -- Take over any account that already used this address and end its sessions.
    update auth.users set encrypted_password = v_hash, email_confirmed_at = coalesce(email_confirmed_at, now()),
      banned_until = null, updated_at = now() where id = v_id;
    delete from public.app_blocked_users where user_id = v_id;
    perform public.hs_end_sessions(v_id);
  end if;
  insert into public.app_admins (user_id) values (v_id);
end $$;

notify pgrst, 'reload schema';

select 'HanScope admin setup complete' as status, (select count(*) from public.app_admins) as admins;
