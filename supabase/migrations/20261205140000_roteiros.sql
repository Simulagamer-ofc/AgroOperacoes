-- Roteiros no campo com o GPS: monitoramento com roteiro (pontos sorteados no talhão, valor de cada ponto, mapa da
-- infestação) e amostra de solo em grade (pontos numerados para coletar e etiquetar). Não é financeira.
-- O rastro da operação fica na própria operação (operations), não precisa de coleção nova.
insert into public.colecoes (store, financeiro) values ('roteiros', false)
on conflict (store) do nothing;
