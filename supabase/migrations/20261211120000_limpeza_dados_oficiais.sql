-- MercaPlant — bases oficiais (Agrofit e ZARC): limpeza das versões antigas no próprio banco e agendador mais econômico.
-- 1) A função dados-oficiais apagava a versão antiga pela API, que corta qualquer comando em 8 segundos: com ~143 mil
--    linhas do Agrofit o apagamento não terminava e as versões se acumulavam (~70 MB por semana).
--    Agora o pg_cron (sem esse corte) apaga aos poucos, 20 mil linhas por tabela a cada 10 minutos, só o que não é
--    a versão atual nem a que está sendo importada.
-- 2) O agendador chamava a função a cada minuto mesmo sem nada a fazer (~43 mil chamadas por mês). Agora só chama
--    quando há importação em andamento ou vencida (Agrofit a cada 7 dias, ZARC a cada 15, iguais a FONTES em index.ts).
-- 3) Índices: chaves estrangeiras sem índice (avisos do Supabase) e um índice repetido da chave primária.

create or replace function public.dados_oficiais_limpar(p_lote int default 20000) returns int
language plpgsql security definer set search_path = public as $$
declare n int := 0; m int; f record;
begin
  for f in select fonte, atual, versao from dados_oficiais
           where atual is not null and (rodando_ate is null or rodando_ate < now()) loop
    if f.fonte = 'agrofit' then
      delete from agrofit a using (select ctid from agrofit where versao <> f.atual and versao is distinct from f.versao limit p_lote) x
        where a.ctid = x.ctid;
      get diagnostics m = row_count; n := n + m;
      delete from agrofit_marca a using (select ctid from agrofit_marca where versao <> f.atual and versao is distinct from f.versao limit p_lote) x
        where a.ctid = x.ctid;
      get diagnostics m = row_count; n := n + m;
    elsif f.fonte = 'zarc' then
      delete from zarc a using (select ctid from zarc where versao <> f.atual and versao is distinct from f.versao limit p_lote) x
        where a.ctid = x.ctid;
      get diagnostics m = row_count; n := n + m;
    end if;
  end loop;
  return n;
end $$;

-- Há trabalho para a função dados-oficiais? (ninguém rodando agora, e uma importação em andamento ou vencida)
create or replace function public.dados_oficiais_pendente() returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from dados_oficiais where rodando_ate > now())
    and (exists (select 1 from dados_oficiais where versao is not null and versao is distinct from atual and proximo < total)
      or exists (select 1 from (values ('agrofit', 7), ('zarc', 15)) f(fonte, dias)
                 left join dados_oficiais d on d.fonte = f.fonte
                 where d.fonte is null or d.concluido is null or d.concluido < now() - make_interval(days => f.dias)));
$$;

revoke all on function public.dados_oficiais_limpar(int) from public, anon, authenticated;
revoke all on function public.dados_oficiais_pendente() from public, anon, authenticated;

-- mesmo nome: o pg_cron troca o comando do agendamento que já existe
select cron.schedule('dados-oficiais', '* * * * *', $cron$
  select net.http_post(
    url := 'https://gfvtudfdhooavcchdpnm.supabase.co/functions/v1/dados-oficiais',
    body := '{"acao":"passo"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', 'sb_publishable_BxbOeMIvyAlyTkCMy3sUWg__PpRKnYK',
      'x-dados-chave', (select token from public.dados_oficiais_chave limit 1)),
    timeout_milliseconds := 150000)
  where public.dados_oficiais_pendente();
$cron$);

select cron.schedule('dados-oficiais-limpar', '*/10 * * * *', $cron$ select public.dados_oficiais_limpar(); $cron$);

create index if not exists farm_members_user_idx on public.farm_members (user_id);
create index if not exists farms_created_by_idx on public.farms (created_by);
create index if not exists farms_proprietario_idx on public.farms (proprietario);
create index if not exists farms_sede_por_idx on public.farms (sede_por);
create index if not exists farm_proprietario_atualizado_por_idx on public.farm_proprietario (atualizado_por);
drop index if exists public.farm_members_farm_user_idx; -- igual à chave primária (farm_id, user_id)
