-- Pontos marcados no campo com o GPS (foco de praga, erva daninha, falha, pedra, erosão…): tipo, posição, talhão,
-- observação, fotos e se já foi resolvido. Marcados sem internet e sincronizados depois. Não é financeira.
insert into public.colecoes (store, financeiro) values ('pontosCampo', false)
on conflict (store) do nothing;
