-- FND-02: Fronteira inicial de empresas e associações de proprietário
-- Tabelas operacionais, Storage e regras financeiras ficam nos marcos posteriores.

create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  timezone text not null default 'America/Sao_Paulo' check (char_length(btrim(timezone)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.company_memberships (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner')),
  status text not null default 'active' check (status in ('active', 'revoked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_memberships_company_user_unique unique (company_id, user_id)
);

create index idx_company_memberships_user_active
  on public.company_memberships (user_id, company_id)
  where status = 'active';

-- Atualiza updated_at de forma segura sem expor função privilegiada ao cliente.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;

create trigger trg_companies_set_updated_at
  before update on public.companies
  for each row
  execute function public.set_updated_at();

create trigger trg_company_memberships_set_updated_at
  before update on public.company_memberships
  for each row
  execute function public.set_updated_at();

-- Ativa e força RLS em todas as tabelas expostas no schema public.
alter table public.companies enable row level security;
alter table public.companies force row level security;

alter table public.company_memberships enable row level security;
alter table public.company_memberships force row level security;

-- Grants mínimos: nenhum acesso a public/anon; apenas leitura (SELECT) para authenticated.
-- Provisionamento e gestão de vínculos ficam restritos ao lado administrativo (service_role).
revoke all on table public.companies from public, anon, authenticated;
revoke all on table public.company_memberships from public, anon, authenticated;

grant select on table public.companies to authenticated;
grant select on table public.company_memberships to authenticated;

-- Políticas de acesso por linha: somente o próprio vínculo ativo e a empresa associada.
create policy "company_memberships_select_own_active"
  on public.company_memberships
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    and status = 'active'
  );

create policy "companies_select_authorized_member"
  on public.companies
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.company_memberships m
      where m.company_id = companies.id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );
