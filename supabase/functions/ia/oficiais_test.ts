import assert from 'node:assert/strict';
import * as nucleoDados from '../dados-oficiais/nucleo.ts';
import {candidatosMarca, conferirEstoque, linhaProduto, janelas, modosDeAcao, normalizar, padraoBusca, type Produto, resumirAgrofit, resumirProdutos, resumirZarc, textoOficiais} from './oficiais.ts';
const assertEquals = (a: unknown, b: unknown) => assert.deepEqual(a, b);

Deno.test('as cópias batem com dados-oficiais/nucleo.ts', () => {
  for (const d of ['0'.repeat(27) + '222222222', '34' + '0'.repeat(25) + '222222222', '0000022233300000000000000000000000000'.slice(0, 36)]) assertEquals(janelas(d), nucleoDados.janelas(d));
  assertEquals(normalizar('Ferrugem-asiática da Soja'), nucleoDados.normalizar('Ferrugem-asiática da Soja'));
});

Deno.test('Agrofit: ingredientes registrados, sem marca e sem dose; busca pelo alvo', () => {
  assertEquals(padraoBusca('Ferrugem-asiática da soja', 'Soja'), '%ferrugem%asiatica%');
  assertEquals(padraoBusca('buva'), '%buva%');
  const r = resumirAgrofit([
    {cultura: 'Soja', alvo_comum: 'Ferrugem-asiática', alvo_cientifico: 'Phakopsora pachyrhizi', ingrediente: 'azoxistrobina + ciproconazol', classe: 'Fungicida', modo_acao: 'sistêmico', produtos: 12},
    {cultura: 'Soja', alvo_comum: 'Ferrugem', alvo_cientifico: 'Phakopsora pachyrhizi', ingrediente: 'mancozebe', classe: 'Fungicida', modo_acao: 'contato', produtos: 20},
    {cultura: 'Soja', alvo_comum: 'Ferrugem-asiática', alvo_cientifico: 'Phakopsora pachyrhizi', ingrediente: 'azoxistrobina + ciproconazol', classe: 'Fungicida', modo_acao: 'sistêmico', produtos: 3},
    {cultura: 'Todas as culturas', alvo_comum: 'Ferrugem-asiática', alvo_cientifico: 'Phakopsora pachyrhizi', ingrediente: 'Bacillus subtilis (Biológico)', classe: 'Fungicida microbiológico', modo_acao: '', produtos: 40, organico: true},
  ], 'Soja', 'Ferrugem-asiática', '28/11/2026')!;
  assertEquals(r.titulo, 'Registrado no MAPA (Agrofit) — Soja × Ferrugem-asiática');
  assertEquals(r.fonte, 'Agrofit/MAPA, dados abertos (atualizado em 28/11/2026)');
  assertEquals(r.linhas[0], '3 ingredientes ativos em 75 registros ativos. Alvo no Agrofit: Ferrugem-asiática (Phakopsora pachyrhizi); Ferrugem (Phakopsora pachyrhizi).');
  assertEquals(r.linhas.slice(1, 4), ['mancozebe — Fungicida (contato) · 20 produtos', 'azoxistrobina + ciproconazol — Fungicida (sistêmico) · 15 produtos',
    'Bacillus subtilis (Biológico) — Fungicida microbiológico · 40 produtos · registro para "todas as culturas" · permitido no orgânico']);
  assert.ok(r.linhas.at(-1)!.includes('receituário'));
  assertEquals(resumirAgrofit([], 'Soja', 'x'), null);
  // modos de ação escritos de jeitos diferentes viram uma lista só
  const m = resumirAgrofit([
    {cultura: 'Soja', alvo_comum: 'Buva', alvo_cientifico: 'Conyza bonariensis', ingrediente: 'glifosato', classe: 'Herbicida', modo_acao: 'Sistêmico; Seletivo;', produtos: 2},
    {cultura: 'Soja', alvo_comum: 'Buva', alvo_cientifico: 'Conyza bonariensis', ingrediente: 'glifosato', classe: 'Herbicida', modo_acao: 'sistêmico, Sistêmico/Seletivo', produtos: 1},
  ], 'Soja', 'Buva')!;
  assertEquals(m.linhas[1], 'glifosato — Herbicida (sistêmico, seletivo) · 3 produtos');
  // como vem no Agrofit de verdade
  assertEquals(modosDeAcao('não seletivo de ação sistêmica; sistêmico; de ação total; seeltivo condicional'), ['sistêmico', 'seletivo', 'não seletivo']);
  assertEquals(modosDeAcao('de ação não sistêmica, contato'), ['contato']);
  assertEquals(modosDeAcao('mesostêmico; sistemico; sistêmcio'), ['sistêmico', 'mesostêmico']);
  assertEquals(modosDeAcao('protetor; de contato'), ['contato', 'protetor']);
  assertEquals(modosDeAcao(''), []);
});

Deno.test('ZARC: janelas na ordem da safra (outubro antes de janeiro)', () => {
  // AD1 grupo III de Passo Fundo (safra 2026/2027): 01/10–30/11 30%, 01/12–10/12 40%, 11/01–20/01 40%, 21/01–31/01 30%
  const d = '043' + '0'.repeat(24) + '333333' + '400';
  assertEquals(janelas(d).map(j => j.de), ['01/10', '01/12', '11/01', '21/01']);
  assertEquals(nucleoDados.janelas(d), janelas(d));
});

Deno.test('ZARC: janelas por ciclo juntando solos iguais, sequeiro primeiro', () => {
  const base = {cultura: 'Soja', safra: '2026/2027', municipio: 'Passo Fundo', uf: 'RS', clima: 'Não se aplica', portaria: 'Port.300_de_01-07-2026'};
  const d1 = '0'.repeat(27) + '222222222', d2 = '0'.repeat(28) + '22222223';
  const r = resumirZarc([
    {...base, ciclo: 21, solo: 13, manejo: 'Sequeiro', decs: d1}, {...base, ciclo: 21, solo: 14, manejo: 'Sequeiro', decs: d1}, {...base, ciclo: 21, solo: 11, manejo: 'Sequeiro', decs: d2 + '0'},
    {...base, ciclo: 21, solo: 13, manejo: 'Irrigado', decs: d1},
  ])!;
  assertEquals(r.titulo, 'ZARC — Passo Fundo/RS, safra 2026/2027');
  assertEquals(r.fonte, 'ZARC/MAPA (Portaria 300 de 01-07-2026)');
  assertEquals(r.linhas.slice(0, 2), ['Soja · grupo II — AD3, AD4: 01/10–31/12 (risco 20%)', 'Soja · grupo II — AD1: 11/10–20/12 (risco 20%), 21/12–31/12 (risco 30%)']);
  assert.ok(textoOficiais([r]).includes('DADOS OFICIAIS') && textoOficiais([]) === '');
});

const prod = (registro: string, marcas: string, ingrediente: string): Produto => ({registro, marcas, marcas_n: marcas.split(' / ').map(normalizar), titular: 'Empresa ' + registro, formulacao: 'SL',
  ingrediente, classe: 'Herbicida', tox: 'Categoria 4', amb: 'Classe III', organico: false});
Deno.test('produtos registrados: ordem alfabética, sem dose, e a IA não recebe os nomes comerciais', () => {
  const o = resumirProdutos([prod('2', 'Zeta Max', 'glifosato'), prod('1', 'Alfa 480 / Alfa BR', '2,4-D'), prod('1', 'Alfa 480 / Alfa BR', '2,4-D')], 'Soja', 'Buva')!;
  assertEquals(o.linhas[0], '2 produtos comerciais com registro ativo para buva na soja, em ordem alfabética. Registrado não quer dizer recomendado.');
  assertEquals(o.linhas[1], 'Alfa 480 / Alfa BR — Empresa 1 · 2,4-D · Herbicida · tox. 4 · reg. 1');
  // como vem no Agrofit
  assertEquals(linhaProduto({registro: '1215', marcas: '2,4-D 806 RN', marcas_n: [], titular: 'Rainbow Defensivos Agrícolas Ltda.- Porto Alegre /RS', formulacao: 'SL', ingrediente: '2,4-D-dimetilamina (ácido ariloxialcanóico)',
    classe: 'Herbicida', tox: 'Categoria 4 Produto Pouco Tóxico', amb: 'Produto Perigoso ao Meio Ambiente', organico: false}),
    '2,4-D 806 RN — Rainbow Defensivos Agrícolas Ltda. · 2,4-D-dimetilamina · Herbicida · tox. 4 (pouco tóxico) · amb.: perigoso · reg. 1215');
  // o CSV traz o "–" do Windows como caractere de controle (U+0096)
  assertEquals(linhaProduto({registro: '1215', marcas: 'X', marcas_n: [], titular: 'Y', formulacao: '', ingrediente: 'z', classe: 'Herbicida', tox: 'Categoria 4 \u0096 Produto Pouco Tóxico', amb: 'Produto Perigoso ao Meio Ambiente', organico: false}),
    'X — Y · z · Herbicida · tox. 4 (pouco tóxico) · amb.: perigoso · reg. 1215');
  assert.match(o.linhas.at(-1)!, /receituário agronômico/);
  assert.doesNotMatch(o.linhas.join(' '), /\d+\s*(L|mL|g|kg)\/ha/);
  assert.doesNotMatch(textoOficiais([o]), /Alfa|Zeta/);
  assertEquals(resumirProdutos([], 'Soja', 'Buva'), null);
});
Deno.test('estoque conferido pelo nome comercial: tem / não tem registro para o alvo', () => {
  const achados = [prod('1', 'Alfa 480 / Alfa BR', '2,4-D'), prod('9', 'Beta Plus', 'paraquate')];
  const o = conferirEstoque(['Alfa 480 20 L', 'Beta Plus', 'Ureia', ''], achados, new Set(['1']), 'Soja', 'buva')!;
  assertEquals(o.linhas.slice(0, 2), ['✔ Alfa 480 20 L (2,4-D): tem registro para buva na soja.', '⚠ Beta Plus (paraquate): NÃO tem registro para buva na soja.']);
  assertEquals(conferirEstoque(['Beta Plus'], achados, new Set(), 'Soja', 'Buva')!.titulo, 'Seu estoque × buva na soja');
  assertEquals(conferirEstoque(['Ureia'], achados, new Set(['1']), 'Soja', 'buva'), null);
  assertEquals(candidatosMarca(['Alfa 480 20 L']), ['alfa', 'alfa 480', 'alfa 480 20', 'alfa 480 20 l']);
});
