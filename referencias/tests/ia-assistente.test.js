'use strict';
// Assistente (ia-assistente.js): o resumo da fazenda que vai para a IA
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const www = path.join(__dirname, '../../app/src/main/assets/www');
function app(db) {
  const ctx = vm.createContext({Math, Date, JSON, Number, String, Array, Object, Set, Infinity, console, db, VIEWS: {}, TITLES: {}, ACTIONS: {},
    sessionStorage: {getItem: () => null, setItem() {}}, window: {}, today: () => '2026-11-27',
    fieldName: id => (db.fields.find(f => f.id === id) || {}).name || '', machineName: id => (db.machines.find(m => m.id === id) || {}).name || ''});
  vm.runInContext(fs.readFileSync(path.join(www, 'ia-assistente.js'), 'utf8') + '\nthis.f = {iaContexto, iaFormatar: typeof iaFormatar === "function" ? iaFormatar : null};', ctx);
  return ctx.f;
}
const base = () => ({settings: {farm: 'Fazenda Teste'}, machines: [{id: 'm1', name: 'Trator 7230J', type: 'Trator', hours: 1492, nextService: 1500}],
  fields: [{id: 't1', name: 'Talhão 3 A', area: 90.5, crop: 'Milho', season: '2026/27', plantingDate: '2026-11-10', parteDe: {nome: 'Talhão 3'}}],
  operations: [{id: 'o1', date: '2026-11-26', type: 'Plantio', fieldId: 't1', machineId: 'm1', status: 'Concluída', area: 30}, {id: 'o2', date: '2026-06-01', type: 'Colheita', fieldId: 't1', status: 'Concluída'}, {id: 'o3', date: '2026-12-02', type: 'Pulverização', fieldId: 't1', status: 'Programada'}],
  chuvas: [{date: '2026-11-25', mm: 18, fieldId: ''}, {date: '2026-11-25', mm: 20, fieldId: 't1'}, {date: '2026-11-12', mm: 7.5, fieldId: ''}, {date: '2026-10-01', mm: 40, fieldId: ''}],
  colheitas: [{fieldId: 't1', cultura: 'Ervilhaca', season: '2026', date: '2026-11-20', kg: 6000}], stock: [{name: 'Glifosato', qty: 10, min: 20, unit: 'L'}],
  lots: [], monitoramentos: [], aplicacoes: [], maintenances: [], romaneios: []});

test('resumo: operações recentes e programadas, sem as antigas; nomes no lugar dos códigos', () => {
  const {iaContexto} = app(base()), c = iaContexto('2026-11-27');
  assert.deepEqual(c.operacoes.map(o => o.tipo), ['Pulverização', 'Plantio']);
  assert.equal(c.operacoes[1].talhao, 'Talhão 3 A'); assert.equal(c.operacoes[1].maquina, 'Trator 7230J');
  assert.equal(c.talhoes[0].parteDe, 'Talhão 3');
  assert.equal(c.colheitas[0].sacas60, 100);
  assert.equal(c.estoque[0].abaixoDoMinimo, true);
});

test('chuva: somas prontas (um valor por dia, o maior dos locais) e desde o plantio', () => {
  const {iaContexto} = app(base()), c = iaContexto('2026-11-27');
  assert.equal(c.chuvas.somas.ultimos7dias, 20);
  assert.equal(c.chuvas.somas.ultimos30dias, 27.5);
  assert.equal(c.chuvas.somas.esteMes, 27.5);
  assert.equal(c.chuvas.somas.diasSemChuvaDesdeUltima, 2);
  assert.equal(c.chuvas.desdePlantio[0].mm, 27.5);
});

test('município da sede vai pelo nome (para o ZARC); coordenadas não', () => {
  const db = base(); db.settings.local = {lat: -28.123456, lon: -52.654321}; db.settings.municipioSede = {nome: 'Passo Fundo', uf: 'RS', lat: -28.123456, lon: -52.654321};
  const c = app(db).iaContexto('2026-11-27');
  assert.deepEqual({...c.municipio}, {nome: 'Passo Fundo', uf: 'RS'});
  assert.doesNotMatch(JSON.stringify(c), /-28\.1|-52\.6/);
});

test('o financeiro não vai para a IA', () => {
  const db = base(); db.expenses = [{value: 9150}]; db.contas = [{valor: 18900}];
  const s = JSON.stringify(app(db).iaContexto('2026-11-27'));
  assert.ok(!s.includes('9150') && !s.includes('18900'));
});

test('Edy: ids para preparar registros, tipos de operação e produtividade (custo só para o administrador)', () => {
  const db = base();
  const extras = papel => ({OP_TYPES: ['Plantio', 'Colheita'], nvVinculado: () => true, nv: {papel},
    safrasConhecidas: () => ['2025/26'], resumoSafra: s => ({s, scha: 62.4, area: 90.5, sacas: 5647, chuva: 812, custoSc: 71.2,
      col: [{nome: 'Talhão 3 A', cultura: 'Soja', area: 90.5, sacas: 5647, scha: 62.4, custo: 402000, custoHa: 4441.99, custoSc: 71.19}]})});
  const ctx = papel => {
    const c = vm.createContext({Math, Date, JSON, Number, String, Array, Object, Set, Infinity, console, db, VIEWS: {}, TITLES: {}, ACTIONS: {},
      sessionStorage: {getItem: () => null, setItem() {}}, window: {}, today: () => '2026-11-27', fieldName: () => '', machineName: () => '', ...extras(papel)});
    vm.runInContext(fs.readFileSync(path.join(www, 'ia-assistente.js'), 'utf8') + '\nthis.c = iaContexto("2026-11-27");', c);
    return JSON.parse(JSON.stringify(c.c));
  };
  const membro = ctx('member'), adm = ctx('admin');
  assert.equal(membro.talhoes[0].id, 't1'); assert.equal(membro.maquinas[0].id, 'm1'); assert.equal(membro.operacoes[0].id, 'o3');
  assert.deepEqual(membro.tiposOperacao, ['Plantio', 'Colheita']);
  assert.deepEqual(membro.produtividade[0].talhoes[0], {talhao: 'Talhão 3 A', cultura: 'Soja', ha: 90.5, sacas: 5647, scHa: 62.4});
  assert.equal(membro.produtividade[0].custoPorSaca, undefined);
  assert.equal(adm.produtividade[0].talhoes[0].custoHa, 4441.99);
  assert.equal(adm.produtividade[0].custoPorSaca, 71.2);
});

// Conversa: perguntas seguintes, copiar e conversas guardadas no aparelho
function appConversa() {
  const guardado = {}, sess = {};
  const ctx = vm.createContext({Math, Date, JSON, Number, String, Array, Object, Set, Infinity, console, db: base(), VIEWS: {}, TITLES: {}, ACTIONS: {},
    sessionStorage: {getItem: k => sess[k] ?? null, setItem: (k, v) => { sess[k] = v; }, removeItem: k => { delete sess[k]; }},
    localStorage: {setItem: (k, v) => { guardado[k] = v; }}, safeStorage: {get: k => guardado[k] ?? null, set: (k, v) => { guardado[k] = v; }},
    nv: {fazenda: {id: 'faz-1'}}, window: {}, today: () => '2026-11-27', esc: x => String(x)});
  vm.runInContext(fs.readFileSync(path.join(www, 'ia-assistente.js'), 'utf8') + `
    this.f = {iaSeguintes, iaTextoPuro, iaPartesFala, iaBolhas, iaHistLer, iaGuardar, iaFormatarGuia, iaContextoFoto, por: c => { iaConversa = c; }, conv: () => iaConversa, IA_SUG_FOTO};`, ctx);
  return {...ctx.f, guardado};
}
test('perguntas seguintes: pelo diagnóstico, pelo Agrofit ou pelo ZARC; nada depois de erro', () => {
  const {iaSeguintes, IA_SUG_FOTO} = appConversa();
  assert.deepEqual([...iaSeguintes({de: 'ia', diagnostico: {alvo: 'Buva', tipo: 'Planta daninha'}})], ['Qual o melhor momento para controlar buva?', 'Como evitar buva na próxima safra?', IA_SUG_FOTO]);
  assert.equal(iaSeguintes({de: 'ia', oficiais: [{titulo: 'Registrado no MAPA (Agrofit) — Soja × Ferrugem-asiática'}]})[0], 'Qual o nível de controle de ferrugem-asiática na soja?');
  assert.equal(iaSeguintes({de: 'ia', oficiais: [{titulo: 'ZARC — Passo Fundo/RS, safra 2026/2027'}]})[0], 'Qual grupo de maturação é melhor para Passo Fundo/RS?');
  assert.equal(iaSeguintes({de: 'ia', erro: true, diagnostico: {alvo: 'x', tipo: 'Praga'}}).length, 0);
  assert.equal(iaSeguintes({de: 'ia', texto: 'Choveu 20 mm.'}).length, 0);
});
test('copiar: texto sem a marcação', () => {
  assert.equal(appConversa().iaTextoPuro('**Prováveis:** buva (*Conyza*)\n- palhada'), 'Prováveis: buva (Conyza)\n• palhada');
});
test('conversas guardadas: sem as fotos, com título da primeira pergunta e da fazenda certa', () => {
  const a = appConversa();
  a.por([{de: 'pessoa', texto: '', fotos: ['data:image/jpeg;base64,AAAA']}, {de: 'ia', texto: 'Ferrugem', diagnostico: {alvo: 'Ferrugem', tipo: 'Doença'}}]);
  a.iaGuardar();
  const l = a.iaHistLer();
  assert.equal(l.length, 1); assert.equal(l[0].fazenda, 'faz-1'); assert.equal(l[0].titulo, a.IA_SUG_FOTO);
  assert.equal(l[0].conversa[0].fotos, undefined); assert.equal(l[0].conversa[0].fotosN, 1);
  assert.doesNotMatch(a.guardado['agro-ia-conversas'], /base64/);
  a.por([...a.conv(), {de: 'pessoa', texto: 'E o nível de ação?'}]); a.iaGuardar();
  assert.equal(a.iaHistLer().length, 1); // mesma conversa, atualizada
});

test('guia de cultivo: cada "## título" vira seção que abre e fecha (a primeira aberta)', () => {
  const {iaFormatarGuia} = appConversa();
  const h = iaFormatarGuia('Guia da ervilhaca.\n## Planejamento\n- cobertura\n## Semeadura\n**Densidade:** 50 kg/ha');
  assert.match(h, /^<p>Guia da ervilhaca\.<\/p><details class="edy-sec" open><summary>Planejamento<\/summary><ul><li>cobertura<\/li><\/ul><\/details><details class="edy-sec"><summary>Semeadura<\/summary>/);
  assert.match(h, /<b>Densidade:<\/b> 50 kg\/ha/);
  assert.equal(iaFormatarGuia('Sem títulos'), '<p>Sem títulos</p>');
  // a IA às vezes copia a descrição da seção junto com o título: fica só o nome
  assert.match(iaFormatarGuia('## Planejamento — finalidade (grão/semente), rotação\n- x\n## Colheita e pós-colheita — ponto de colheita\n- y'), /<summary>Planejamento<\/summary>.*<summary>Colheita e pós-colheita<\/summary>/s);
});
test('foto: o Edy recebe só os nomes do estoque (para conferir o registro), sem quantidades', () => {
  const c = appConversa().iaContextoFoto();
  assert.deepEqual([...c.estoque], ['Glifosato']);
  assert.doesNotMatch(JSON.stringify(c), /"saldo"|"minimo"/);
});

test('voz: a resposta vira pedaços (o primeiro curto, para começar a falar logo), sem linhas vazias ou só de símbolos', () => {
  const {iaPartesFala} = appConversa();
  assert.deepEqual([...iaPartesFala('**Resumo:** choveu 20 mm.\n\n---\n- Pode pulverizar amanhã cedo.')], ['**Resumo:** choveu 20 mm.\n- Pode pulverizar amanhã cedo.']);
  const guia = Array.from({length: 40}, (_, k) => `## Seção ${k}\n- ${'Linha de orientação técnica para o produtor. '.repeat(3)}`).join('\n');
  const p = iaPartesFala(guia);
  assert.ok(p.length > 3 && p.length <= 12);
  assert.ok(p[0].length <= 140, 'primeiro pedaço curto (começa a falar logo)');
  assert.ok(p[1].length <= 450 && p[2].length <= 900, 'os seguintes crescem: ficam prontos antes de o anterior acabar');
  assert.ok(p.slice(1).every(x => x.length <= 1300));
  const longa = iaPartesFala('Frase número um bem comprida para o teste. '.repeat(30));
  assert.ok(longa.length >= 2 && longa[0].length <= 140, 'linha comprida quebra nas frases');
  assert.equal(iaPartesFala('').length, 0);
});
test('voz: botão Ouvir em cada resposta do Edy (não nos erros nem nas mensagens da pessoa)', () => {
  const a = appConversa();
  a.por([{de: 'pessoa', texto: 'Choveu?'}, {de: 'ia', texto: 'Choveu 20 mm.'}, {de: 'ia', texto: '⚠️ Sem internet', erro: true}]);
  const h = a.iaBolhas();
  assert.equal((h.match(/data-act="ia-ouvir"/g) || []).length, 1);
  assert.match(h, /data-act="ia-ouvir" data-id="1"[^>]*>🔊 Ouvir/);
});
test('voz: guarda só o áudio da última resposta, por 24 horas (ouvir de novo não pede ao servidor)', async () => {
  const pedidos = [], relogios = [];
  const ctx = vm.createContext({Math, Date, JSON, Number, String, Array, Object, Set, Map, Promise, Infinity, console, db: base(), VIEWS: {}, TITLES: {}, ACTIONS: {},
    sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}}, localStorage: {setItem() {}}, safeStorage: {get: () => null, set() {}},
    nv: {fazenda: {id: 'faz-1'}}, window: {}, today: () => '2026-11-27', esc: x => String(x),
    setTimeout: (fn, ms) => { relogios.push(ms); return relogios.length; }, clearTimeout() {},
    nvHttp: async (_u, o) => { pedidos.push(o.body.texto); return {arrayBuffer: async () => new ArrayBuffer(8)}; }});
  vm.runInContext(fs.readFileSync(path.join(www, 'ia-assistente.js'), 'utf8') + `
    iaSom = {decodeAudioData: (ab, ok) => ok({duration: 1, bytes: ab.byteLength})};
    this.f = {iaVozDa, iaAudioParte, iaVozApagar, guardada: () => iaVozGuardada, IA_VOZ_GUARDA};`, ctx);
  const {iaVozDa, iaAudioParte, iaVozApagar, guardada, IA_VOZ_GUARDA} = ctx.f, t0 = Date.parse('2026-11-29T12:00:00Z');
  assert.equal(IA_VOZ_GUARDA, 24 * 3600e3);
  let g = iaVozDa('Resposta A', t0);
  assert.equal((await iaAudioParte(g, 'pedaço 1')).bytes, 8);
  g = iaVozDa('Resposta A', t0 + 3600e3); await iaAudioParte(g, 'pedaço 1'); // ouvir de novo: do guardado (e decodifica de novo, inteiro)
  assert.equal((await iaAudioParte(g, 'pedaço 1')).bytes, 8);
  assert.deepEqual(pedidos, ['pedaço 1']);
  assert.equal(relogios.at(-1), 24 * 3600e3, 'apaga sozinho 24 horas depois do último uso');
  g = iaVozDa('Resposta B', t0 + 7200e3); await iaAudioParte(g, 'pedaço 1'); // outra resposta: o áudio da A sai
  assert.equal(guardada().texto, 'Resposta B'); assert.equal(pedidos.length, 2);
  g = iaVozDa('Resposta B', t0 + 7200e3 + IA_VOZ_GUARDA + 1); await iaAudioParte(g, 'pedaço 1'); // passou de 24 horas: pede de novo
  assert.equal(pedidos.length, 3);
  iaVozApagar(); assert.equal(guardada(), null);
});
