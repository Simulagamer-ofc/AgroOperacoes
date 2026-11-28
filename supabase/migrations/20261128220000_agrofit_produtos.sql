-- MercaPlant — Edy: produtos comerciais registrados no Agrofit (modo seguro: nome, empresa, registro e classes; nunca dose).
-- agrofit ganha os números de registro de cada combinação cultura × alvo × ingrediente; agrofit_marca guarda cada produto.
-- Depois de publicar a função dados-oficiais nova: update public.dados_oficiais set concluido = null where fonte = 'agrofit';
-- (reimporta; a versão atual continua valendo até a nova terminar). Só o servidor lê: RLS ligada e sem políticas.

alter table public.agrofit add column if not exists registros text[] not null default '{}';

create table if not exists public.agrofit_marca (
  versao text not null,
  registro text not null,
  marcas text not null default '', marcas_n text[] not null default '{}',
  titular text not null default '', formulacao text not null default '',
  ingrediente text not null default '', classe text not null default '',
  tox text not null default '', amb text not null default '',
  organico boolean not null default false,
  primary key (versao, registro)
);
create index if not exists agrofit_marca_nomes on public.agrofit_marca using gin (marcas_n);
alter table public.agrofit_marca enable row level security;
revoke all on table public.agrofit_marca from anon, authenticated;

-- Soma os registros do Agrofit de um pedaço (agora juntando também os números de registro)
create or replace function public.agrofit_somar(p_linhas jsonb) returns int
language sql security definer set search_path = public as $$
  with x as (
    insert into public.agrofit as a (versao, chave, cultura, cultura_n, alvo_comum, alvo_cientifico, alvo_n, ingrediente, classe, modo_acao, organico, produtos, registros)
    select versao, chave, cultura, cultura_n, alvo_comum, alvo_cientifico, alvo_n, ingrediente, classe, modo_acao, organico, produtos, coalesce(registros, '{}')
    from jsonb_to_recordset(p_linhas) as r(versao text, chave text, cultura text, cultura_n text, alvo_comum text, alvo_cientifico text, alvo_n text,
      ingrediente text, classe text, modo_acao text, organico boolean, produtos int, registros text[])
    on conflict (versao, chave) do update set produtos = a.produtos + excluded.produtos, organico = a.organico or excluded.organico,
      registros = array(select distinct unnest(a.registros || excluded.registros))
    returning 1)
  select count(*)::int from x;
$$;
revoke all on function public.agrofit_somar(jsonb) from public, anon, authenticated;
