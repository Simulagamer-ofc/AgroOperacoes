import assert from 'node:assert/strict';
const assertEquals = (a: unknown, b: unknown) => assert.deepEqual(a, b);
import {acoesQuebradas, erroGemini, instrucaoFoto, lerDiagnostico, esquemaBoletim, esquemaChat, fontesDaResposta, instrucaoAssistente, instrucaoGuia, instrucaoTecnica, lerChat, normalizarAcoes, normalizarBoletim, textoDaResposta} from './nucleo.ts';

const G = [{id: 'cultivada', rot: 'Outra espécie cultivada'}, {id: 'silvestre', rot: 'Silvestre'}, {id: 'nt', rot: 'Nociva tolerada'}];

Deno.test('normaliza números com vírgula, data brasileira e grupos fora da lista', () => {
  const b = normalizarBoletim({data: '12/11/2026', boletim: ' 1234/26 ', germinacao: '92', pureza: '98,7', outrasPct: 0.3, amostraG: '500', umidade: 130,
    encontradas: [{nome: 'Azevém', n: 3, grupo: 'nt'}, {nome: 'Nabo', n: 1.4, grupo: 'nenhum'}, {nome: '', n: 2, grupo: 'nt'}], avisos: ['ok']}, G);
  assertEquals(b.data, '2026-11-12'); assertEquals(b.boletim, '1234/26');
  assertEquals(b.germinacao, 92); assertEquals(b.pureza, 98.7); assertEquals(b.outrasPct, 0.3); assertEquals(b.amostraG, 500);
  assertEquals(b.umidade, null); // fora de 0–100
  assertEquals(b.encontradas, [{nome: 'Azevém', n: 3, grupo: 'nt'}, {nome: 'Nabo', n: 1, grupo: ''}]);
});

Deno.test('data no futuro ou ilegível não entra; aviso de data', () => {
  const b = normalizarBoletim({data: '31/12/2099', encontradas: [], avisos: []}, G);
  assertEquals(b.data, null);
  assertEquals(normalizarBoletim({data: 'ontem', encontradas: [], avisos: []}, G).avisos.length, 1);
});

Deno.test('esquema com os grupos da espécie e texto da resposta', () => {
  const e = esquemaBoletim(G) as {properties: {encontradas: {items: {properties: {grupo: {enum: string[]}}}}}};
  assertEquals(e.properties.encontradas.items.properties.grupo.enum, ['cultivada', 'silvestre', 'nt', 'nenhum']);
  assertEquals(textoDaResposta({candidates: [{content: {parts: [{text: '{"a":'}, {text: '1}'}]}}]}), '{"a":1}');
});

Deno.test('erros do Gemini viram mensagem clara', () => {
  assertEquals(erroGemini(429, '').status, 429);
  assertEquals(erroGemini(400, 'API key not valid').status, 503);
  assertEquals(erroGemini(503, '').status, 502);
  const conta = erroGemini(403, '{"error":{"code":403,"message":"Your billing account has a payment or verification issue. Check your billing details","status":"PERMISSION_DENIED"}}');
  assertEquals(conta.status, 503); assertEquals(/pendência de pagamento/.test(conta.msg), true);
  const cota = erroGemini(429, 'You exceeded your current quota, please check your plan and billing details.');
  assertEquals(cota.status, 503); assertEquals(/cota da IA/.test(cota.msg), true);
  assertEquals(erroGemini(403, 'PERMISSION_DENIED').msg.includes('recusou a chave'), true);
});

import {conversa} from './nucleo.ts';
Deno.test('assistente: conversa começa pela pessoa, corta o histórico e leva os dados na última pergunta', () => {
  const h = [{de: 'ia', texto: 'Olá'}, ...Array.from({length: 12}, (_, i) => ({de: i % 2 ? 'ia' : 'pessoa', texto: 't' + i}))] as {de: 'pessoa' | 'ia', texto: string}[];
  const c = conversa(h, 'Quanto choveu?', '{"chuvas":[]}');
  assertEquals(c[0].role, 'user');
  assertEquals(c.at(-1)!.role, 'user');
  assert.ok(c.at(-1)!.parts[0].text.includes('PERGUNTA: Quanto choveu?') && c.at(-1)!.parts[0].text.includes('"chuvas"'));
  assert.ok(c.length <= 9);
  assert.ok(instrucaoAssistente('27/11/2026').includes('NÃO receite'));
});

Deno.test('Edy: nome nas instruções, sem receitar defensivo, fontes oficiais no modo técnico', () => {
  const a = instrucaoAssistente('quinta-feira, 26/11/2026'), t = instrucaoTecnica('quinta-feira, 26/11/2026');
  assert.ok(a.includes('Edy') && !/\bEde\b/.test(a) && a.includes('NÃO receite'));
  assert.ok(t.includes('Embrapa') && t.includes('ZARC') && t.includes('CQFS-RS/SC') && t.includes('NÃO indique marca comercial') && t.includes('NÃO dê dose') && t.includes('NÃO invente'));
  assertEquals((esquemaChat() as {required: string[]}).required, ['resposta', 'acoes']);
});

Deno.test('ações da IA: só o que é possível, sem o essencial a ação cai', () => {
  const a = normalizarAcoes([
    {tipo: 'operacao', tipoOperacao: 'Plantio', talhaoId: 't3', area: '30', status: 'Concluída', data: '2026-11-26'},
    {tipo: 'abastecimento', maquinaId: 'm1', litros: 180, horimetro: 1495.5},
    {tipo: 'reprogramar', operacaoId: 'o8', data: '28/11/2026', hora: '07:30'},
    {tipo: 'chuva', mm: 25, data: '2026-11-30'}, // leitura no futuro vira hoje
    {tipo: 'abastecimento', maquinaId: 'm1'}, // sem litros
    {tipo: 'reprogramar', operacaoId: 'o8'}, // sem data
    {tipo: 'apagar', operacaoId: 'o8'}, // tipo que não existe
    {tipo: 'operacao', tipoOperacao: 'Colheita', talhaoId: '../x', hora: '25:00', area: -3},
  ], '2026-11-26');
  assertEquals(a.length, 5);
  assertEquals(a[0], {tipo: 'operacao', talhaoId: 't3', tipoOperacao: 'Plantio', status: 'Concluída', data: '2026-11-26', area: 30});
  assertEquals(a[1].litros, 180); assertEquals(a[1].horimetro, 1495.5);
  assertEquals(a[2], {tipo: 'reprogramar', operacaoId: 'o8', data: '2026-11-28', hora: '07:30'});
  assertEquals(a[3].data, '2026-11-26');
  assertEquals(a[4], {tipo: 'operacao', tipoOperacao: 'Colheita'});
  // operação que já existe com data nova = reprogramar
  assertEquals(normalizarAcoes([{tipo: 'operacao', operacaoId: 'o8', data: '2026-11-28'}], '2026-11-26'), [{tipo: 'reprogramar', operacaoId: 'o8', data: '2026-11-28'}]);
});

Deno.test('resposta do chat em JSON ou texto puro; fontes da busca sem repetir', () => {
  assertEquals(lerChat('{"resposta":" Preparei o plantio. ","acoes":[{"tipo":"chuva","mm":12}]}', '2026-11-26'), {resposta: 'Preparei o plantio.', acoes: [{tipo: 'chuva', mm: 12}]});
  assertEquals(lerChat('Só texto', '2026-11-26'), {resposta: 'Só texto', acoes: []});
  const f = fontesDaResposta({candidates: [{groundingMetadata: {groundingChunks: [{web: {uri: 'https://x.google/1', title: 'embrapa.br'}}, {web: {uri: 'https://x.google/2', title: 'embrapa.br'}}, {web: {uri: 'http://inseguro', title: 'a'}}, {web: {uri: 'https://x.google/3', title: 'gov.br'}}]}}]});
  assertEquals(f, [{titulo: 'embrapa.br', url: 'https://x.google/1', oficial: true}, {titulo: 'gov.br', url: 'https://x.google/3', oficial: true}]);
});

Deno.test('registro quebrado pela IA: detecta e não deixa passar o tipo quebrado', () => {
  const quebrado = '{"resposta":"ok","acoes":[{"tipo":"operacao","data":"2026-11-26","tipoOperacao":"Plantio,talhaoId:mwyb16aoaibsl,area:30,s"}]}';
  assertEquals(acoesQuebradas(quebrado), true);
  assertEquals(acoesQuebradas('{"resposta":"ok","acoes":[{"tipo":"reprogramar","operacaoId":"o8","data":"2026-11-30","hora":"08:00"}]}'), false);
  assertEquals(acoesQuebradas('{"resposta":"ok","acoes":[{"tipo":"operacao","tipoOperacao":"Preparo de solo","data":"2026-11-26"}]}'), false);
  assertEquals(lerChat(quebrado, '2026-11-26').acoes, []);
  assertEquals(normalizarAcoes([{tipo: 'operacao', tipoOperacao: "Plantio',\n  \"area\": 30", data: '2026-11-26'}], '2026-11-26'), []);
});

Deno.test('Edy agrônomo pela foto: instruções e leitura do diagnóstico', () => {
  const f = instrucaoFoto('sábado, 28/11/2026');
  assert.ok(f.includes('Edy') && f.includes('confiança') && f.includes('NÃO indique marca comercial') && f.includes('HRAC') && f.includes('ALVO:'));
  const t = 'Linha 1\n**Provável:** Buva (Conyza bonariensis) — confiança alta\n\nALVO: Buva | TIPO: Planta daninha | CONFIANÇA: alta';
  assertEquals(lerDiagnostico(t), {resposta: 'Linha 1\n**Provável:** Buva (Conyza bonariensis) — confiança alta', diagnostico: {alvo: 'Buva', tipo: 'Planta daninha', confianca: 'alta'}});
  assertEquals(lerDiagnostico('texto\n**ALVO:** Ferrugem-asiática | TIPO: doenca | CONFIANCA: média').diagnostico, {alvo: 'Ferrugem-asiática', tipo: 'Doença', confianca: 'media'});
  assertEquals(lerDiagnostico('Não é lavoura.\nALVO: - | TIPO: Nenhum | CONFIANCA: baixa').diagnostico, null);
  assertEquals(lerDiagnostico('sem a linha'), {resposta: 'sem a linha', diagnostico: null});
});

Deno.test('fontes técnicas/oficiais primeiro e marcadas; dúvida técnica no chat', () => {
  const f = fontesDaResposta({candidates: [{groundingMetadata: {groundingChunks: [{web: {uri: 'https://x/1', title: 'agrolink.com.br'}}, {web: {uri: 'https://x/2', title: 'www.embrapa.br'}}, {web: {uri: 'https://x/3', title: 'ufsm.br'}}]}}]});
  assertEquals(f.map(x => [x.titulo, !!x.oficial]), [['www.embrapa.br', true], ['ufsm.br', true], ['agrolink.com.br', false]]);
  assertEquals(lerChat('{"resposta":"Vou pesquisar nas fontes técnicas.","tecnica":true,"acoes":[]}', '2026-11-28').tecnica, true);
  assertEquals(lerChat('{"resposta":"Preparei","tecnica":true,"acoes":[{"tipo":"chuva","mm":3,"data":"2026-11-28"}]}', '2026-11-28').tecnica, undefined);
});

Deno.test('bases oficiais: o chat diz o que consultar; a foto diz a cultura', () => {
  const c = lerChat('{"resposta":"Vou pesquisar nas fontes técnicas.","tecnica":true,"acoes":[],"agrofitCultura":"Soja","agrofitAlvo":"Buva","zarcCultura":null}', '2026-11-28');
  assertEquals(c.consulta, {agrofitCultura: 'Soja', agrofitAlvo: 'Buva'});
  assertEquals(lerDiagnostico('x\nALVO: Buva | TIPO: Planta daninha | CONFIANCA: alta | CULTURA: Soja').diagnostico, {alvo: 'Buva', tipo: 'Planta daninha', confianca: 'alta', cultura: 'Soja'});
});

Deno.test('guia completo da cultura: o chat marca e o agrônomo responde com as seções, sem receita', () => {
  assertEquals(lerChat(JSON.stringify({resposta: 'Vou pesquisar.', acoes: [], tecnica: true, guia: true, zarcCultura: 'Ervilhaca'}), '2026-11-28'),
    {resposta: 'Vou pesquisar.', acoes: [], tecnica: true, guia: true, consulta: {zarcCultura: 'Ervilhaca'}});
  assertEquals(lerChat(JSON.stringify({resposta: 'Ok', acoes: [], guia: false}), '2026-11-28'), {resposta: 'Ok', acoes: []});
  const g = instrucaoGuia('sábado, 28/11/2026');
  for (const s of ['## Planejamento', '## Preparo e correção do solo', '## Adubação', '## Cultivares e sementes', '## Semeadura', '## Manejo durante o ciclo', '## Colheita e pós-colheita', '## Riscos e cuidados', 'Calendário resumido'])
    assert.ok(g.includes(s), s);
  assert.match(g, /NÃO dê dose nem monte receita/);
  assert.ok((esquemaChat().properties as Record<string, unknown>).guia);
  assert.match(instrucaoTecnica('x'), /aconselhe de verdade/);
});
