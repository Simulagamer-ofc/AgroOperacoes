-- MercaPlant — voz do Edy: a resposta lida em voz alta pela IA do Google (função ia, ação falar).
-- Cada pedaço de áudio conta à parte das perguntas (limite IA_VOZ_LIMITE_DIA por pessoa por dia).
alter table public.ia_uso add column if not exists voz int not null default 0;

-- Soma 1 pedaço de voz no dia e devolve o total; -1 se já passou do limite (não soma)
create or replace function public.ia_contar_voz(p_user uuid, p_farm uuid, p_limite int) returns int
language plpgsql security definer set search_path = public as $$
declare v_dia date := (now() at time zone 'America/Sao_Paulo')::date; v_n int;
begin
  insert into public.ia_uso as u (user_id, dia, farm_id, n, voz) values (p_user, v_dia, p_farm, 0, 1)
  on conflict (user_id, dia) do update set voz = u.voz + 1, atualizado_em = now()
    where u.voz < p_limite
  returning voz into v_n;
  return coalesce(v_n, -1);
end $$;

revoke all on function public.ia_contar_voz(uuid, uuid, int) from public, anon, authenticated;
