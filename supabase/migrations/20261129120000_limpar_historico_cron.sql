-- MercaPlant — limpeza do histórico do agendador (pg_cron).
-- O agendador roda a importação das bases oficiais a cada minuto e guarda uma linha de histórico por vez
-- (~1 MB por dia, sem limite). Todo dia às 3h (horário de Brasília = 06:00 UTC) apaga o que tem mais de 7 dias.
select cron.unschedule('limpar-historico-cron') where exists (select 1 from cron.job where jobname = 'limpar-historico-cron');
select cron.schedule('limpar-historico-cron', '0 6 * * *', $cron$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
$cron$);
