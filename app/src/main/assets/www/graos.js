'use strict';
/* Nexus Agro — Grãos: moega (romaneio de recebimento), secador (secagem por lote, planilha de hora em hora) e silos
   (saldo, saídas, termometria e horas boas para aerar). Tudo ligado: a carga recebida entra sozinha na colheita do talhão
   e no silo (direto ou depois do secador); o app calcula descontos, água retirada, rendimento do secador, lenha por
   tonelada e custo por saca. Referências técnicas vêm do banco de regras (avaliador), não ficam fixas aqui. */

// Culturas de grão do Brasil. Toda a operação (moega, secador, silo) vale para qualquer uma; classificação em tipo e
// referência de secagem só onde há norma conferida no banco — ou referência cadastrada pela fazenda (Referências técnicas).
const PRODUTOS_GRAO = [['soja', 'Soja'], ['milho', 'Milho'], ['trigo', 'Trigo'], ['arroz', 'Arroz'], ['feijao', 'Feijão'], ['sorgo', 'Sorgo'], ['algodao', 'Algodão (caroço)'],
  ['amendoim', 'Amendoim'], ['girassol', 'Girassol'], ['aveia', 'Aveia'], ['cevada', 'Cevada'], ['centeio', 'Centeio'], ['triticale', 'Triticale'], ['gergelim', 'Gergelim'],
  ['ervilha', 'Ervilha'], ['cafe', 'Café'], ['canola', 'Canola'], ['milheto', 'Milheto'], ['grao_de_bico', 'Grão-de-bico'], ['lentilha', 'Lentilha'], ['chia', 'Chia'], ['crambe', 'Crambe'],
  ['trigo_mourisco', 'Trigo mourisco (sarraceno)'], ['linho', 'Linho (linhaça)'],
  ['aveia_preta', 'Aveia preta'], ['ervilhaca', 'Ervilhaca'], ['azevem', 'Azevém'], ['nabo_forrageiro', 'Nabo forrageiro'],
  ['outro', 'Outro (digitar)']];
// Cultura digitada em “Outro”: vira uma chave própria (ex.: outro:quinoa), para ter referência da fazenda só dela
const slugCultura = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
// Digitado em “Outro” com o nome de um produto da lista (ex.: “Ervilhaca” antes de ela entrar na lista): usa a chave da lista
const chaveProduto = (p, nome) => { if (p !== 'outro' || !nome) return p; const sl = slugCultura(nome), k = PRODUTOS_GRAO.find(([c, n]) => c !== 'outro' && (c === sl || slugCultura(n) === sl)); return k ? k[0] : 'outro:' + sl; };
// Produto pela cultura do talhão (talhão dividido: cada parte com a sua cultura). Pousio ou sem cultura: não muda
function produtoDoTalhao(id) {
  const c = String(find('fields', id)?.crop || '').trim(), sl = slugCultura(c); if (!c || sl === 'pousio') return null;
  const k = PRODUTOS_GRAO.find(([v, n]) => v !== 'outro' && (v === sl || slugCultura(n) === sl));
  return k ? {produto: k[0], nome: ''} : {produto: 'outro', nome: c};
}
const DESTINOS_GRAO = [['comercializacao', 'Grão — venda'], ['armazenamento_graos', 'Grão — armazenagem'], ['racao_animal', 'Grão — ração animal'], ['moagem_alimentacao_humana', 'Grão — moagem / alimentação humana'], ['agroindustria', 'Grão — agroindústria'], ['semente', 'Semente para plantio']];
const COMBUSTIVEIS = [['lenha', 'Lenha', 'm³ st'], ['cavaco', 'Cavaco', 't'], ['glp', 'GLP', 'kg'], ['gas', 'Gás natural', 'm³'], ['diesel', 'Diesel', 'L'], ['outro', 'Outro', 'un']];
const n0 = v => Math.round(Number(v) || 0).toLocaleString('pt-BR'), n1 = v => (Number(v) || 0).toLocaleString('pt-BR', {minimumFractionDigits: 1, maximumFractionDigits: 1});
const nomeProd = (p, nome) => p === 'outro' ? (nome || 'Outro') : String(p || '').startsWith('outro:') ? (nome || p.slice(6).replace(/_/g, ' ')) : (PRODUTOS_GRAO.find(x => x[0] === p) || [, p || '—'])[1];
const unComb = t => (COMBUSTIVEIS.find(x => x[0] === t) || [, , 'un'])[2];
const equipDoTipo = tipo => db.machines.filter(m => m.type === tipo && m.state !== 'Inativa' && m.status !== 'Inativa');
const nomeEquip = id => find('machines', id)?.name || '—';
const kgT = kg => n1((Number(kg) || 0) / 1000) + ' t';
const sacas = kg => n0((Number(kg) || 0) / (typeof KG_SACA_GRAO !== 'undefined' ? KG_SACA_GRAO : 60)) + ' sc';
const agoraISO = () => `${today()}T${nowTime()}`;
const horasEntre = (a, b) => Math.max(0, (new Date(b) - new Date(a)) / 36e5);
const fmtDH = iso => iso ? `${fmtDate(iso.slice(0, 10))} ${iso.slice(11, 16)}` : '—';
// Padrões de desconto: os do último romaneio do mesmo produto (o contrato raramente muda na safra)
const PADRAO_INICIAL = {umidade: 14, impureza: 1, metodoDesc: 'balanco', fatorUmid: '', fatorImp: 1, quebraTecnica: ''};
const padroesGrao = p => ({...PADRAO_INICIAL, ...(db.settings.padroesGrao?.[p] || {})});

// ---------- Cálculos ----------
// Romaneio: peso líquido, descontos (balanço de massa ou tabela do comprador) e peso final seco e limpo
function calcRomaneio(r) {
  const liquido = (Number(r.pesoBruto) || 0) - (Number(r.tara) || 0);
  // Tabela da cooperativa: % de desconto por ponto acima do padrão; balanço de massa: só o excesso de água e impureza
  const tab = r.metodoDesc === 'tabela', acima = (v, p) => Math.max(0, (numOuU(v) ?? 0) - (numOuU(p) ?? 0));
  const outros = (numOuU(r.quebraTecnica) || 0) + (numOuU(r.outrosDesc) || 0);
  const d = liquido > 0 && typeof AV === 'function' && AV() ? AV().descontosCarga({pesoLiquido: liquido, umidade: numOuU(r.umidade), umidadePadrao: numOuU(r.umidadePadrao),
    impureza: numOuU(r.impureza), impurezaPadrao: numOuU(r.impurezaPadrao),
    descUmidadePct: tab && numOuU(r.umidade) != null ? arred2(acima(r.umidade, r.umidadePadrao) * (numOuU(r.fatorUmid) ?? 0)) : numOuU(r.descUmidTabela),
    descImpurezaPct: tab && numOuU(r.impureza) != null ? arred2(acima(r.impureza, r.impurezaPadrao) * (numOuU(r.fatorImp) ?? 1)) : numOuU(r.descImpTabela),
    outrosPct: outros > 0 ? outros : undefined}) : null;
  return {liquido, pesoFinal: d?.pesoFinalKg ?? liquido, descontoKg: d?.descontoTotalKg ?? 0, descontoPct: d?.descontoTotalPct ?? 0, linhas: d?.linhas || []};
}
const arred2 = v => Math.round(v * 10000) / 10000;
const numOuU = v => v === '' || v == null || !Number.isFinite(Number(v)) ? undefined : Number(v);
// Secagem: massa final (água sai, matéria seca fica), água retirada, rendimento, combustível e custo
function calcSecagem(l) {
  const comU = (l.leituras || []).filter(x => numOuU(x.umidade) != null), lu = comU.at(-1);
  const mi = Number(l.massaEntradaKg) || 0, ui = numOuU(l.umidadeEntrada), uf = numOuU(l.umidadeSaida) ?? numOuU(lu?.umidade);
  const mf = mi > 0 && ui != null && uf != null && uf < 100 ? mi * (100 - ui) / (100 - uf) : null;
  const h = horasEntre(l.inicio, l.fim || agoraISO()), agua = mf != null ? mi - mf : null;
  const q = Number(l.combustivel?.qtd) || 0, preco = Number(l.combustivel?.preco) || 0, energia = (Number(l.energia?.kwh) || 0) * (Number(l.energia?.preco) || 0), custo = q * preco + energia;
  // Previsão de término (em andamento): ritmo das duas últimas umidades (ou desde o início) até a umidade desejada
  let previsao = null; const meta = numOuU(l.umidadeMeta);
  if (!l.fim && lu && meta != null && ui != null) {
    const ant = comU.at(-2), t0 = ant ? ant.em : l.inicio, u0 = ant ? Number(ant.umidade) : ui, dh = horasEntre(t0, lu.em), ritmo = dh > 0 ? (u0 - Number(lu.umidade)) / dh : null;
    if (Number(lu.umidade) <= meta) previsao = {chegou: true, meta};
    else if (ritmo > 0) { const fh = (Number(lu.umidade) - meta) / ritmo, fim = new Date(new Date(lu.em).getTime() + fh * 36e5); previsao = {meta, ritmo, faltamH: Math.max(0, horasEntre(agoraISO(), `${isoDate(fim)}T${String(fim.getHours()).padStart(2, '0')}:${String(fim.getMinutes()).padStart(2, '0')}`)), fim}; }
  }
  return {mi, mf, agua, ui, uf, horas: h, pontos: ui != null && uf != null ? ui - uf : null, tph: h >= 0.25 ? mi / 1000 / h : null, ppH: h >= 0.25 && ui != null && uf != null ? (ui - uf) / h : null,
    combPorT: q && mi ? q / (mi / 1000) : null, combPorTAgua: q && agua > 0 ? q / (agua / 1000) : null, custo: custo || null,
    previsao, energia: energia || null, custoT: custo && mf ? custo / (mf / 1000) : null, custoSc: custo && mf ? custo / (mf / (typeof KG_SACA_GRAO !== 'undefined' ? KG_SACA_GRAO : 60)) : null};
}
// Leitura do secador avaliada pelo banco de referências (mesma lógica das leituras avulsas)
function avaliarLeituraSecador(l, leit) {
  if (typeof AV !== 'function' || !AV() || !regrasGraos) return null;
  const tipo = find('machines', l.secadorId)?.tipoSecador, leituras = [];
  if (numOuU(leit.tMassa) != null) leituras.push({ponto: 'massa_graos', variavel: 'temperatura', valor: Number(leit.tMassa)});
  if (numOuU(leit.tAr) != null) leituras.push({ponto: 'ar_entrada', variavel: 'temperatura', valor: Number(leit.tAr)});
  if (!leituras.length) return null;
  const r = AV().avaliarSecagem({equipamentoFamilia: 'secador', produto: chaveProduto(l.produto, l.produtoNome), destino: l.destino, etapa: 'secagem', condicoes: {tipoSecador: tipo || undefined}, leituras}, regrasGraos);
  return r.leituras.map(x => ({ponto: x.ponto, status: x.avaliacao.status, limite: x.avaliacao.limiteMax, regra: x.avaliacao.regraId, acao: x.avaliacao.acaoRecomendada}));
}
function avaliarUmidadeSaida(l, u) {
  if (typeof AV !== 'function' || !AV() || !regrasGraos || numOuU(u) == null) return null;
  const r = AV().avaliarSecagem({equipamentoFamilia: 'secador', produto: chaveProduto(l.produto, l.produtoNome), destino: l.destino, etapa: 'pos_secagem', condicoes: {}, leituras: [{ponto: 'amostra', variavel: 'umidade_graos', valor: Number(u)}], umidadeFinal: Number(u)}, regrasGraos);
  const a = r.leituras[0]?.avaliacao; return a ? {status: a.status, acao: a.acaoRecomendada, regra: a.regraId, max: a.limiteMax} : null;
}
let regrasGraos = null;
const carregarRegrasGraos = () => { if (!regrasGraos && typeof dados === 'function') dados('regras').then(b => { regrasGraos = b; if (['graos'].includes(parseRoute().name)) render(); }).catch(() => {}); };

// ---------- Silos: saldo calculado de todas as entradas e saídas ----------
function movimentosSilo(siloId) {
  const ent = [
    ...db.romaneios.filter(r => r.destinoTipo === 'silo' && r.destinoId === siloId).map(r => ({date: r.date, kg: r.calc?.pesoFinal || 0, umidade: numOuU(r.umidade), tipo: 'Recebido direto', ref: `Romaneio nº ${r.numero}`})),
    ...db.lotesSecagem.filter(l => l.status === 'Concluída' && l.siloId === siloId).map(l => { const c = calcSecagem(l); return {date: (l.fim || '').slice(0, 10), kg: c.mf || 0, umidade: c.uf, tipo: 'Do secador', ref: `Secagem ${nomeProd(l.produto, l.produtoNome)} — ${nomeEquip(l.secadorId)}`}; }),
    ...db.movSilo.filter(m => m.tipo === 'transferencia' && m.destinoSiloId === siloId).map(m => ({date: m.date, kg: Number(m.kg) || 0, tipo: 'Transferência recebida', ref: `de ${nomeEquip(m.siloId)}`})),
    ...db.movSilo.filter(m => m.tipo === 'ajuste' && m.siloId === siloId && Number(m.kg) > 0).map(m => ({date: m.date, kg: Number(m.kg), tipo: 'Ajuste (+)', ref: m.notes || ''}))];
  const sai = db.movSilo.filter(m => m.siloId === siloId && (m.tipo !== 'ajuste' || Number(m.kg) < 0)).map(m => ({date: m.date, kg: Math.abs(Number(m.kg) || 0), tipo: m.tipo === 'transferencia' ? 'Transferência enviada' : m.tipo === 'ajuste' ? 'Ajuste (−)' : 'Saída / expedição', ref: [m.comprador, m.placa, m.tipo === 'transferencia' ? 'para ' + nomeEquip(m.destinoSiloId) : '', m.notes].filter(Boolean).join(' • '), id: m.id}));
  return {ent, sai};
}
function saldoSilo(s) {
  const {ent, sai} = movimentosSilo(s.id), e = ent.reduce((t, x) => t + x.kg, 0), sa = sai.reduce((t, x) => t + x.kg, 0);
  const comU = ent.filter(x => x.umidade != null && x.kg > 0), uMedia = comU.length ? comU.reduce((t, x) => t + x.umidade * x.kg, 0) / comU.reduce((t, x) => t + x.kg, 0) : null;
  const cap = Number(s.capacidadeT) > 0 ? Number(s.capacidadeT) * 1000 : null, saldo = Math.max(0, e - sa);
  return {entrou: e, saiu: sa, saldo, cap, ocupacao: cap ? saldo / cap * 100 : null, uMedia};
}
// Entrada que faria o silo passar da capacidade cadastrada: texto do aviso (ou '' se cabe / sem capacidade)
function avisoCapacidade(siloId, kg, jaContado = 0) {
  const s = find('machines', siloId); if (!s || !(kg > 0)) return '';
  const sd = saldoSilo(s); if (!sd.cap) return '';
  const depois = sd.saldo - jaContado + kg;
  return depois > sd.cap + 1 ? `${s.name} tem ${kgT(sd.saldo - jaContado)} de ${kgT(sd.cap)}: com mais ${kgT(kg)} fica com ${n0(depois / sd.cap * 100)}% da capacidade.` : '';
}
// Termometria: variação de cada cabo desde a leitura anterior do mesmo silo
function termometriaSilo(siloId) {
  const ls = db.termometrias.filter(t => t.siloId === siloId).sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')) || (b.criadoEm || 0) - (a.criadoEm || 0));
  const ult = ls[0], ant = ls[1]; if (!ult) return null;
  const cabos = (ult.cabos || []).map((t, i) => ({cabo: i + 1, t: Number(t), dif: ant && Number.isFinite(Number(ant.cabos?.[i])) ? Number(t) - Number(ant.cabos[i]) : null}));
  const validos = cabos.filter(c => Number.isFinite(c.t)), media = validos.length ? validos.reduce((s, c) => s + c.t, 0) / validos.length : null;
  return {ult, ant, cabos, media, max: validos.length ? Math.max(...validos.map(c => c.t)) : null, subindo: cabos.filter(c => c.dif != null && c.dif >= SUBIDA_CABO)};
}
const SUBIDA_CABO = 2; // critério operacional do app: cabo que subiu 2 °C ou mais desde a última leitura merece verificação
// Aeração: ar pelo menos 5 °C abaixo da temperatura dos grãos (Embrapa Milho e Sorgo, Circular Técnica 55, 2004)
function horasAerar(tGrao) {
  const c = typeof lerClima === 'function' ? lerClima() : null, h = c?.dados?.hourly; if (!h || tGrao == null) return null;
  const agora = `${today()}T${String(new Date().getHours()).padStart(2, '0')}:00`, fim = new Date(Date.now() + 36 * 36e5);
  const fimIso = `${isoDate(fim)}T${String(fim.getHours()).padStart(2, '0')}:00`;
  const boas = h.time.map((t, i) => ({t, ar: h.temperature_2m[i]})).filter(x => x.t >= agora && x.t <= fimIso && x.ar != null && x.ar <= tGrao - 5);
  const faixas = []; boas.forEach(x => { const u = faixas.at(-1), hora = new Date(x.t); if (u && (hora - u.fim) <= 36e5) u.fim = hora; else faixas.push({ini: hora, fim: hora}); });
  return faixas;
}
const fmtFaixa = f => `${f.ini.toLocaleDateString('pt-BR', {weekday: 'short'})} ${String(f.ini.getHours()).padStart(2, '0')}h–${String(f.fim.getHours() + 1).padStart(2, '0')}h`;

// ---------- Moega: romaneio ----------
// Número nunca se repete: considera também os romaneios excluídos (ficam no registro de exclusões)
const proximoRomaneio = () => Math.max(0, ...db.romaneios.map(r => Number(r.numero) || 0), ...db.checklistsGraos.filter(c => c.tipo === 'romaneio_excluido').map(c => Number(c.numero) || 0)) + 1;
// Quem está lançando: login da nuvem; sem nuvem, o responsável da fazenda
const quemUsa = () => (typeof nv !== 'undefined' && nv?.sessao?.email && typeof nvMostrarLogin === 'function' ? nvMostrarLogin(nv.sessao.email) : '') || db.settings.owner || 'Usuário do aparelho';
// Campos do romaneio que entram no histórico de alterações
const CAMPOS_HIST = [['pesoBruto', 'Peso bruto', 'kg'], ['tara', 'Tara', 'kg'], ['umidade', 'Umidade', '%'], ['impureza', 'Impureza', '%'], ['umidadePadrao', 'Umidade padrão', '%'], ['impurezaPadrao', 'Impureza padrão', '%'],
  ['metodoDesc', 'Método de desconto'], ['fatorUmid', 'Desconto por ponto de umidade', '%'], ['fatorImp', 'Desconto por ponto de impureza', '%'], ['quebraTecnica', 'Quebra técnica', '%'], ['outrosDesc', 'Outros descontos', '%'],
  ['destino', 'Destino'], ['dono', 'Dono do grão'], ['depositante', 'Terceiro'], ['fieldId', 'Talhão'], ['produto', 'Produto'], ['produtoNome', 'Cultura'], ['season', 'Safra'], ['date', 'Data'], ['time', 'Hora'], ['placa', 'Placa'], ['motorista', 'Motorista'], ['amostraRetida', 'Amostra de contraprova']];
function valorHist(k, v) {
  if (v === '' || v == null) return '—';
  if (k === 'fieldId') return fieldName(v) || '—';
  if (k === 'destino') return nomeEquip(String(v).split('|')[1]) || '—';
  if (k === 'metodoDesc') return v === 'tabela' ? 'Tabela da cooperativa' : 'Balanço de massa';
  if (k === 'dono') return v === 'terceiro' ? 'Terceiro' : 'Próprio';
  if (k === 'produto') return nomeProd(v);
  if (k === 'date') return fmtDate(v);
  return String(v);
}
function mudancasRomaneio(antes, depois) {
  const igual = (a, b) => { const na = numOuU(a), nb = numOuU(b); return na != null && nb != null ? Math.abs(na - nb) < 1e-9 : String(a ?? '').trim() === String(b ?? '').trim(); };
  const a = {...antes, destino: antes.destinoTipo ? antes.destinoTipo + '|' + antes.destinoId : ''};
  const fmt = (k, v, un) => v === '' || v == null ? '—' : un && numOuU(v) != null ? `${Number(v).toLocaleString('pt-BR', {maximumFractionDigits: 2})} ${un}` : valorHist(k, v);
  return CAMPOS_HIST.filter(([k]) => k in depois && !igual(a[k], depois[k])).map(([k, rot, un]) => ({campo: rot, antes: fmt(k, a[k], un), depois: fmt(k, depois[k], un)}));
}
function romaneioForm(r = {}) {
  const prod0 = r.produto || db.romaneios.slice().sort(byDateDesc)[0]?.produto || 'soja', pad = padroesGrao(prod0);
  const f0 = r.fieldId ? find('fields', r.fieldId) : null;
  const destinos = [...equipDoTipo('Secador').map(m => ({value: 'secador|' + m.id, label: 'Secador — ' + m.name})), ...equipDoTipo('Silo/Armazém').map(m => ({value: 'silo|' + m.id, label: 'Silo direto — ' + m.name}))];
  const doPatio = !r.id && r.pesagemId;
  openForm({title: r.id ? `Romaneio nº ${r.numero}` : doPatio ? `Fechar pesagem — placa ${r.placa}` : 'Nova carga na moega',
    sub: r.id ? 'Toda alteração fica no histórico do romaneio, com quem alterou, quando e o motivo.' : doPatio ? `Peso bruto de ${n0(r.pesoBruto)} kg na chegada (${fmtDate(r.date)} ${r.time || ''}). Pese o caminhão vazio e confira a amostra.` : `Pesagem e amostra. Desconto pelo padrão em uso: umidade ${n1(r.umidadePadrao ?? pad.umidade)}%, impureza ${n1(r.impurezaPadrao ?? pad.impureza)}% (${(r.metodoDesc || pad.metodoDesc) === 'tabela' ? 'tabela da cooperativa' : 'balanço de massa'}${numOuU(r.quebraTecnica ?? pad.quebraTecnica) ? ', quebra técnica ' + n1(r.quebraTecnica ?? pad.quebraTecnica) + '%' : ''}). Para mudar, abra “Contrato e descontos”.`,
    values: {date: today(), time: nowTime(), produto: prod0, season: f0?.season || safrasConhecidas?.()[0] || '', metodoDesc: pad.metodoDesc, fatorUmid: pad.fatorUmid, fatorImp: pad.fatorImp, quebraTecnica: pad.quebraTecnica, dono: 'proprio', umidadePadrao: pad.umidade, impurezaPadrao: pad.impureza,
      destino: r.destinoTipo ? r.destinoTipo + '|' + r.destinoId : r.id ? destinos[0]?.value || '' : '', ...r,
      caminhao: !r.id && typeof caminhaoDaPlaca === 'function' ? caminhaoDaPlaca(r.placa)?.id || '' : ''},
    fields: [
      {k: 'dono', label: 'Dono do grão', type: 'select', options: [{value: 'proprio', label: 'Próprio (da fazenda)'}, {value: 'terceiro', label: 'Terceiro (secagem / armazenagem para outro produtor)'}], required: true},
      {k: 'depositante', label: 'Nome do terceiro', mostrarSe: ['dono', 'terceiro'], placeholder: 'Produtor dono da carga', hint: depositantes().length ? 'Já cadastrados: ' + depositantes().join(', ') : ''},
      {k: 'fieldId', label: 'Talhão de origem', type: 'select', options: fieldOptions, mostrarSe: ['dono', 'proprio'], hint: 'A carga vira colheita deste talhão em Produção. Deixe em branco para grão de terceiros.', full: true},
      {k: 'produto', label: 'Produto', type: 'select', options: PRODUTOS_GRAO.map(([v, l]) => ({value: v, label: l})), required: true},
      {k: 'produtoNome', label: 'Qual cultura', mostrarSe: ['produto', 'outro'], placeholder: 'Ex.: quinoa'},
      {k: 'season', label: 'Safra', mais: true, placeholder: 'Ex.: 2026/27'},
      {k: 'date', label: 'Data', type: 'date', required: true}, {k: 'time', label: 'Hora', type: 'time'},
      ...(!r.id && typeof camposCaminhao === 'function' ? camposCaminhao() : []),
      {k: 'placa', label: 'Placa', placeholder: 'ABC1D23'}, {k: 'motorista', label: 'Motorista'},
      {k: 'pesoBruto', label: 'Peso bruto (kg)', type: 'number', min: 0, required: true}, {k: 'tara', label: 'Tara (kg)', type: 'number', min: 0, required: true, hint: 'Peso do caminhão vazio. Placa com tara cadastrada preenche sozinha.'},
      {k: 'umidade', label: 'Umidade da amostra (%)', type: 'number', min: 0, required: true}, {k: 'impureza', label: 'Impureza e matérias estranhas (%)', type: 'number', min: 0},
      {k: 'umidadePadrao', label: 'Umidade padrão do contrato (%)', mais: true, type: 'number', min: 0, hint: 'Acima dela há desconto. Lembra o último usado.'},
      {k: 'impurezaPadrao', label: 'Impureza padrão do contrato (%)', mais: true, type: 'number', min: 0},
      {k: 'metodoDesc', label: 'Como descontar', mais: true, type: 'select', options: [{value: 'balanco', label: 'Balanço de massa (só o excesso de água e impureza)'}, {value: 'tabela', label: 'Tabela da cooperativa (% por ponto acima do padrão)'}], required: true, full: true},
      {k: 'fatorUmid', label: 'Tabela: desconto por ponto de umidade (%)', mais: true, mostrarSe: ['metodoDesc', 'tabela'], type: 'number', min: 0, hint: 'Ex.: 1,5 = 1,5% do peso por ponto acima do padrão.'},
      {k: 'fatorImp', label: 'Tabela: desconto por ponto de impureza (%)', mais: true, mostrarSe: ['metodoDesc', 'tabela'], type: 'number', min: 0, hint: 'Normalmente 1 (1% por ponto).'},
      {k: 'quebraTecnica', label: 'Quebra técnica (%)', mais: true, type: 'number', min: 0, hint: 'Fixa por carga, se o contrato prevê. Vale nos dois métodos.'},
      {k: 'outrosDesc', label: 'Outros descontos (%)', mais: true, type: 'number', min: 0, hint: 'Ex.: avariados acima da tolerância do comprador.'},
      {k: 'destino', label: 'Da moega vai para', type: 'select', options: r.id ? destinos : [{value: '', label: 'Escolha (sugerido pela umidade)'}, ...destinos], required: true, full: true, hint: destinos.length ? 'O caminhão descarrega na moega. Úmido acima do padrão: secador; já seco: silo direto. O sistema sugere pela umidade da amostra.' : 'Cadastre o secador e os silos em Máquinas (tipo Secador e Silo/Armazém).'},
      {k: 'amostraRetida', label: 'Amostra de contraprova (nº / lacre)', mais: true, placeholder: 'Guardada para contestação', hint: 'Opcional.'},
      {k: 'notes', label: 'Observações', type: 'textarea', mais: true},
      ...(r.id ? [{k: 'motivoAlteracao', label: 'Motivo da alteração', required: false, full: true, placeholder: 'Ex.: tara digitada errada; reamostragem da umidade', hint: 'Obrigatório se mudar peso, amostra, desconto ou destino. Fica no histórico.'}] : [])],
    submit: r.id ? 'Salvar romaneio' : doPatio ? 'Fechar pesagem' : 'Registrar carga', maisRotulo: 'Contrato e descontos, safra, contraprova e observações',
    onSubmit: v => salvarRomaneio(r, v)});
  if (!r.id && typeof taraLigarForm === 'function') taraLigarForm(!!r.usarTaraCad); // placa → tara cadastrada
  if (!r.id) destinoPelaUmidade(destinos);
}
/** Grava o romaneio (nova carga, pesagem do pátio fechada ou edição): validações, descontos, histórico, colheita do talhão. Devolve o erro, se houver. */
function salvarRomaneio(r, v) {
  const doPatio = !r.id && r.pesagemId;
      if (!(v.pesoBruto > 0) || !(v.tara >= 0) || v.pesoBruto <= v.tara) return 'O peso bruto precisa ser maior que a tara';
      if (!v.destino) return 'Escolha para onde o grão vai da moega: secador ou silo';
      delete v.caminhao;
      if (v.dono === 'terceiro' && !v.depositante) return 'Informe o nome do terceiro dono da carga';
      if (v.produto === 'outro' && !v.produtoNome) return 'Escreva qual é a cultura';
      if (v.produto !== 'outro') v.produtoNome = '';
      // Mesma placa registrada há pouco: provável lançamento em dobro
      const placa = String(v.placa || '').replace(/\W/g, '').toUpperCase(), min = t => { const [h, m] = String(t || '00:00').split(':'); return Number(h) * 60 + Number(m); };
      const dup = placa && db.romaneios.find(x => x.id !== r.id && String(x.placa || '').replace(/\W/g, '').toUpperCase() === placa && x.date === v.date && Math.abs(min(x.time) - min(v.time)) <= 30);
      if (dup && romaneioForm.avisoDup !== dup.id + v.pesoBruto) { romaneioForm.avisoDup = dup.id + v.pesoBruto; return `A placa ${v.placa} já tem o romaneio nº ${dup.numero} às ${dup.time} (${n0(dup.calc?.liquido)} kg). Se for outra viagem, toque em registrar de novo.`; }
      if (v.metodoDesc === 'tabela' && v.fatorUmid === '') return 'Informe o desconto por ponto de umidade da tabela';
      const [destinoTipo, destinoId] = v.destino.split('|'), padNovo = padroesGrao(v.produto);
      if (destinoTipo === 'silo' && numOuU(v.umidade) > (numOuU(v.umidadePadrao) ?? padNovo.umidade) && romaneioForm.avisoSilo !== v.pesoBruto + '|' + v.umidade) {
        romaneioForm.avisoSilo = v.pesoBruto + '|' + v.umidade;
        return `Umidade ${n1(v.umidade)}% acima do padrão: o normal é mandar para o secador. Toque em registrar de novo para mandar direto ao silo mesmo assim.`;
      }
      romaneioForm.avisoSilo = '';
      if (destinoTipo === 'silo') {
        const kgNovo = calcRomaneio({...r, ...v, destinoTipo, destinoId}).pesoFinal, ja = r.destinoTipo === 'silo' && r.destinoId === destinoId ? r.calc?.pesoFinal || 0 : 0;
        const cap = avisoCapacidade(destinoId, kgNovo, ja);
        if (cap && romaneioForm.avisoCap !== destinoId + v.pesoBruto) { romaneioForm.avisoCap = destinoId + v.pesoBruto; return `${cap} Toque em registrar de novo para confirmar.`; }
      }
      if (v.placa) v.placa = String(v.placa).trim().toUpperCase();
      const mud = r.id ? mudancasRomaneio(r, v) : [], motivo = String(v.motivoAlteracao || '').trim();
      if (mud.length && !motivo) return `Informe o motivo da alteração (${mud.slice(0, 3).map(m => m.campo.toLowerCase()).join(', ')}${mud.length > 3 ? '…' : ''}): fica no histórico do romaneio`;
      delete v.motivoAlteracao;
      // Tara cadastrada do caminhão (uma pesagem só): fica no romaneio, no histórico e no ticket
      const tc = !r.id && typeof taraCadastradaUsada === 'function' ? taraCadastradaUsada(v) : null;
      const reg = {...r, ...v, id: r.id || uid(), numero: r.numero || proximoRomaneio(), destinoTipo, destinoId, ...(tc ? {taraCadastrada: tc} : {})};
      delete reg.destino; delete reg.usarTaraCad; reg.calc = calcRomaneio(reg);
      const quem = quemUsa(), agora = agoraISO();
      if (!r.id) {
        reg.historico = [...(doPatio ? [{em: r.entrada || `${r.date}T${r.time || '00:00'}`, por: r.chegadaPor || quem, acao: `Pesagem de entrada: ${n0(r.pesoBruto)} kg bruto`}] : []), {em: agora, por: quem, acao: tc ? `Tara cadastrada do caminhão: ${n0(reg.tara)} kg (pesado vazio em ${fmtDate(tc.em)}) — romaneio registrado` : doPatio ? `Pesagem de saída: tara ${n0(reg.tara)} kg — romaneio registrado` : 'Romaneio registrado'}];
        if (doPatio && !tc) reg.saida = agora;
      } else if (mud.length) reg.historico = [...(r.historico || []), {em: agora, por: quem, acao: 'Alterado', motivo, mudancas: mud, finalAntes: r.calc?.pesoFinal, finalDepois: reg.calc.pesoFinal}];
      db.settings.padroesGrao = {...(db.settings.padroesGrao || {}), [v.produto]: {umidade: numOuU(v.umidadePadrao) ?? padNovo.umidade, impureza: numOuU(v.impurezaPadrao) ?? padNovo.impureza, metodoDesc: v.metodoDesc, fatorUmid: v.fatorUmid, fatorImp: v.fatorImp, quebraTecnica: v.quebraTecnica}};
      if (v.dono !== 'terceiro') reg.depositante = '';
      // Colheita do talhão em Produção (peso final, seco e limpo)
      if (reg.fieldId && reg.dono !== 'terceiro') {
        const f = find('fields', reg.fieldId), col = reg.colheitaId ? find('colheitas', reg.colheitaId) : null;
        reg.colheitaId = col?.id || uid();
        upsert('colheitas', {...(col || {}), id: reg.colheitaId, fieldId: reg.fieldId, cultura: f?.crop || nomeProd(reg.produto, reg.produtoNome), season: reg.season || f?.season || '', date: reg.date, kg: Math.round(reg.calc.pesoFinal),
          umidade: reg.umidade, destino: nomeEquip(destinoId), notes: `Romaneio nº ${reg.numero}${reg.placa ? ' • ' + reg.placa : ''} (peso já descontado)`, romaneioId: reg.id});
      } else if (reg.colheitaId) { remove('colheitas', reg.colheitaId); delete reg.colheitaId; }
      upsert('romaneios', reg);
      if (!r.id && typeof taraAtualizar === 'function') taraAtualizar(reg);
      if (doPatio) { const p = find('pesagens', r.pesagemId); if (p) upsert('pesagens', {...p, status: 'fechada', romaneioId: reg.id, fechadaEm: agora}); }
      showToast(`Romaneio nº ${reg.numero}: ${kgT(reg.calc.pesoFinal)} (${sacas(reg.calc.pesoFinal)}) líquidos e limpos → ${nomeEquip(destinoId)}`);
}
// ---------- Chegou carga: um formulário só, de cima para baixo ----------
// De onde vem → caminhão e pesos → amostra → resultado na hora. Com a tara (do cadastro do caminhão ou digitada) o romaneio
// fecha na hora; sem a tara, o caminhão fica no pátio e pesa vazio depois da descarga. Grava igual aos dois formulários
// de antes (salvarRomaneio / salvarChegada): mesmos dados, descontos, histórico e colheita do talhão.
const destinosMoega = () => [...equipDoTipo('Secador').map(m => ({value: 'secador|' + m.id, label: 'Secador — ' + m.name})), ...equipDoTipo('Silo/Armazém').map(m => ({value: 'silo|' + m.id, label: 'Silo direto — ' + m.name}))];
/** Destino pela umidade (acima do padrão: secador; no padrão: silo). */
const destinoAuto = (destinos, umidade, umidadePadrao, produto) => { const pd = numOuU(umidadePadrao) ?? padroesGrao(produto).umidade;
  return (destinos.find(x => x.value.startsWith(Number(umidade) > pd ? 'secador|' : 'silo|')) || destinos[0])?.value || ''; };
function cargaForm() {
  const ultimo = db.romaneios.slice().sort(byDateDesc)[0], prod0 = ultimo?.produto || 'soja', pad = padroesGrao(prod0);
  const destinos = destinosMoega();
  // Colheitas acontecendo agora (ou de hoje) aparecem primeiro: escolhendo uma, talhão, produto e caminhão já vêm dela
  const cols = cargaColheitasAgora();
  const origens = [{value: '', label: 'Escolha a colheita ou o talhão'}, ...cols.map(o => ({value: 'op:' + o.id, label: `Colheita agora — ${fieldName(o.fieldId)}${find('fields', o.fieldId)?.crop ? ' (' + find('fields', o.fieldId).crop + ')' : ''}`})),
    ...db.fields.map(f => ({value: f.id, label: f.name + (f.crop ? ' — ' + f.crop : '')})), {value: 'terceiro', label: 'Carga de terceiro (outro produtor)'}];
  openForm({title: 'Chegou carga', sub: 'Toque no caminhão e digite o peso da balança. O resto já vem da colheita e do cadastro do caminhão.',
    values: {date: today(), time: nowTime(), produto: prod0, season: safrasConhecidas?.()[0] || '', origem: cols.length === 1 ? 'op:' + cols[0].id : '', destino: '', caminhao: '',
      umidadePadrao: pad.umidade, impurezaPadrao: pad.impureza, metodoDesc: pad.metodoDesc, fatorUmid: pad.fatorUmid, fatorImp: pad.fatorImp, quebraTecnica: pad.quebraTecnica},
    fields: [
      {k: 'origem', label: 'De onde vem a carga', type: 'select', options: origens, full: true},
      {k: 'depositante', label: 'Nome do produtor', mostrarSe: ['origem', 'terceiro'], placeholder: 'Dono da carga', hint: depositantes().length ? 'Já cadastrados: ' + depositantes().join(', ') : 'O saldo dele fica separado e não entra como colheita da fazenda.'},
      ...(typeof camposCaminhao === 'function' ? camposCaminhao() : []),
      {k: 'placa', label: 'Placa do caminhão', placeholder: 'ABC1D23'},
      {k: 'tara', label: 'Peso vazio — tara (kg)', type: 'number', min: 0, hint: 'Ainda não pesou vazio? Deixe em branco: o caminhão fica no pátio e pesa vazio depois de descarregar.'},
      {k: 'pesoBruto', label: 'Peso da balança (kg)', type: 'number', min: 0, required: true, full: true},
      {k: 'umidade', label: 'Umidade da amostra (%)', type: 'number', min: 0, mais: true, hint: 'Pode lançar depois: a carga espera no pátio até a amostra.'},
      {k: 'impureza', label: 'Impureza (%)', type: 'number', min: 0, mais: true},
      {k: 'produto', label: 'Produto', type: 'select', options: PRODUTOS_GRAO.map(([v, l]) => ({value: v, label: l})), required: true, mais: true, hint: 'Vem da cultura do talhão.'},
      {k: 'produtoNome', label: 'Qual cultura', mostrarSe: ['produto', 'outro'], mais: true, placeholder: 'Ex.: quinoa'},
      {k: 'destino', label: 'Da moega vai para', type: 'select', options: [{value: '', label: 'Escolher pela umidade'}, ...destinos], full: true, mais: true, hint: destinos.length ? 'Úmido: secador. Seco: silo direto. Escolhe sozinho pela umidade.' : 'Cadastre o secador e os silos em Máquinas (tipo Secador e Silo/Armazém).'},
      {k: 'date', label: 'Data', type: 'date', mais: true, required: true}, {k: 'time', label: 'Hora', type: 'time', mais: true},
      {k: 'motorista', label: 'Motorista', mais: true}, {k: 'season', label: 'Safra', mais: true, placeholder: 'Ex.: 2026/27'},
      {k: 'umidadePadrao', label: 'Umidade padrão do contrato (%)', mais: true, type: 'number', min: 0, hint: 'Acima dela há desconto. Lembra o último usado.'},
      {k: 'impurezaPadrao', label: 'Impureza padrão do contrato (%)', mais: true, type: 'number', min: 0},
      {k: 'metodoDesc', label: 'Como descontar', mais: true, type: 'select', options: [{value: 'balanco', label: 'Balanço de massa (só o excesso de água e impureza)'}, {value: 'tabela', label: 'Tabela da cooperativa (% por ponto acima do padrão)'}], required: true, full: true},
      {k: 'fatorUmid', label: 'Tabela: desconto por ponto de umidade (%)', mais: true, mostrarSe: ['metodoDesc', 'tabela'], type: 'number', min: 0},
      {k: 'fatorImp', label: 'Tabela: desconto por ponto de impureza (%)', mais: true, mostrarSe: ['metodoDesc', 'tabela'], type: 'number', min: 0},
      {k: 'quebraTecnica', label: 'Quebra técnica (%)', mais: true, type: 'number', min: 0},
      {k: 'outrosDesc', label: 'Outros descontos (%)', mais: true, type: 'number', min: 0},
      {k: 'amostraRetida', label: 'Amostra de contraprova (nº / lacre)', mais: true},
      {k: 'notes', label: 'Observações', type: 'textarea', mais: true}],
    submit: 'Registrar carga', maisRotulo: 'Amostra (umidade e impureza), produto, destino, data, motorista e contrato',
    onSubmit: v => {
      if (!String(v.placa || '').trim() && (v.tara === '' || v.tara == null)) return 'Toque no caminhão que chegou (ou digite a placa)';
      if (!v.origem) return 'Escolha de onde vem a carga: a colheita, o talhão ou terceiro';
      const terceiro = v.origem === 'terceiro', opC = v.origem.startsWith('op:') ? find('operations', v.origem.slice(3)) : null;
      v.dono = terceiro ? 'terceiro' : 'proprio'; v.fieldId = terceiro ? '' : opC ? opC.fieldId : v.origem; if (opC) v.operacaoId = opC.id; delete v.origem;
      if (v.tara === '' || v.tara == null) { // sem tara: fica no pátio até pesar vazio
        if (!String(v.placa || '').trim()) return 'Informe a placa: sem a tara, o caminhão fica no pátio esperando pesar vazio';
        return salvarChegada({...v, usarTara: 'pesar'});
      }
      if (v.umidade === '' || v.umidade == null) { // pesada, falta a amostra: espera no pátio até lançar a umidade
        if (!String(v.placa || '').trim()) return 'Informe a placa ou a umidade da amostra';
        return salvarChegada({...v, aguardaAmostra: true});
      }
      if (!v.destino) v.destino = destinoAuto(destinos, v.umidade, v.umidadePadrao, v.produto);
      return salvarRomaneio({}, v);
    }});
  if (typeof taraLigarForm === 'function') taraLigarForm(); // placa ou caminhão → tara do cadastro
  destinoPelaUmidade(destinos);
  cargaLigar(cols);
}
/** Colheitas acontecendo agora (em andamento, ou programadas para hoje) com talhão. */
function cargaColheitasAgora() {
  const t = today();
  return db.operations.filter(o => /^colheita/i.test(o.type || '') && o.fieldId && (o.status === 'Em andamento' || (o.status === 'Programada' && o.date === t)))
    .sort((a, b) => (a.status === 'Em andamento' ? 0 : 1) - (b.status === 'Em andamento' ? 0 : 1));
}
/** Caminhões da colheita (marcados na operação): {nome, placa, cam (cadastro com a tara, se houver)}. */
function cargaCaminhoesDaOp(o) {
  return [o.machineId, ...(o.maquinas || [])].map(id => find('machines', id)).filter(m => m && (m.type === 'Caminhão' || m.placa) && m.placa)
    .map(m => ({nome: m.name, placa: m.placa, cam: typeof caminhaoDaPlaca === 'function' ? caminhaoDaPlaca(m.placa) : null}));
}
/** Todos os caminhões para o "Chegou carga": primeiro os das colheitas de agora (com a colheita), depois os outros cadastrados. */
function cargaCaminhoes(cols = cargaColheitasAgora()) {
  const lista = [], ja = new Set(), k = p => String(p || '').replace(/\W/g, '').toUpperCase();
  const por = (c, op) => { const kk = k(c.placa); if (!kk || ja.has(kk)) return; ja.add(kk); lista.push({...c, op}); };
  cols.forEach(o => cargaCaminhoesDaOp(o).forEach(c => por(c, o)));
  db.machines.filter(m => m.type === 'Caminhão' && m.placa && m.state !== 'Inativa').forEach(m => por({nome: m.name, placa: m.placa, cam: typeof caminhaoDaPlaca === 'function' ? caminhaoDaPlaca(m.placa) : null}, null));
  (db.caminhoes || []).forEach(c => por({nome: c.motorista || '', placa: c.placa, cam: c}, null));
  return lista;
}
/** No "Chegou carga": um toque no caminhão (talhão, produto, placa, motorista e tara vêm juntos) e o resultado enquanto digita o peso. */
function cargaLigar(cols = cargaColheitasAgora()) {
  const f = document.querySelector('#dialog form'); if (!f) return;
  const el = f.elements, nb = x => String(x ?? '').trim() === '' ? undefined : typeof numeroBR === 'function' ? numeroBR(x) : Number(String(x).replace(',', '.'));
  const campoDe = k => el[k]?.closest('.field');
  const cams = cargaCaminhoes(cols), opDe = () => el.origem?.value.startsWith('op:') ? find('operations', el.origem.value.slice(3)) : null;
  const aoOrigem = () => {
    const v0 = el.origem.value, o = opDe(), fid = o ? o.fieldId : v0 && v0 !== 'terceiro' ? v0 : '';
    const pr = fid ? produtoDoTalhao(fid) : null;
    if (pr && el.produto) { el.produto.value = pr.produto; el.produto.dispatchEvent(new Event('change', {bubbles: true})); if (el.produtoNome) el.produtoNome.value = pr.nome; }
  };
  el.origem?.addEventListener('change', aoOrigem);
  if (el.origem?.value) aoOrigem();
  // Caminhões conhecidos: um toque escolhe; os campos de origem, placa e tara ficam escondidos (aparecem em "trocar" ou "Outro caminhão")
  const caixaCam = document.createElement('div'); caixaCam.className = 'carga-cam';
  (campoDe('origem') || f.firstElementChild).before(caixaCam);
  const verCampos = (mostrar, origemTambem = mostrar) => { ['caminhao', 'placa', 'tara'].forEach(k => { const c = campoDe(k); if (c) c.hidden = !mostrar; }); const co = campoDe('origem'); if (co) co.hidden = !origemTambem; };
  const resumo = c => {
    const o = opDe(), fld = o ? find('fields', o.fieldId) : el.origem?.value && el.origem.value !== 'terceiro' ? find('fields', el.origem.value) : null, comTara = Number(c.cam?.tara) > 0;
    return `🚚 <b>${esc(placaFmt(c.placa))}</b>${c.cam?.motorista ? ' • ' + esc(c.cam.motorista) : ''} • ${comTara ? 'tara ' + n0(c.cam.tara) + ' kg' : 'sem tara: pesa vazio depois de descarregar'}`
      + `${fld ? `<br>🌾 ${esc(fld.name)}${fld.crop ? ' (' + esc(fld.crop) + ')' : ''}` : el.origem?.value === 'terceiro' ? '<br>🌾 Carga de terceiro' : ''} <button type="button" class="link" data-cam-trocar>trocar</button>`;
  };
  const usarCaminhao = c => {
    if (c.cam && el.caminhao) { el.caminhao.value = c.cam.id; el.caminhao.dispatchEvent(new Event('change', {bubbles: true})); }
    else { if (el.caminhao) el.caminhao.value = ''; if (el.placa) { el.placa.value = c.placa; el.placa.dispatchEvent(new Event('input', {bubbles: true})); el.placa.dispatchEvent(new Event('change', {bubbles: true})); } }
    if (!(Number(c.cam?.tara) > 0) && el.tara) { el.tara.value = ''; el.tara.dispatchEvent(new Event('input', {bubbles: true})); }
    const ori = c.op ? 'op:' + c.op.id : cols.length === 1 ? 'op:' + cols[0].id : '';
    if (ori && el.origem && el.origem.value !== ori) { el.origem.value = ori; el.origem.dispatchEvent(new Event('change', {bubbles: true})); }
    verCampos(false, !el.origem?.value); // de onde vem só aparece se o caminhão não diz (sem colheita marcada)
    caixaCam.querySelectorAll('[data-cam]').forEach(b => b.classList.toggle('on', b.dataset.cam === c.placa));
    caixaCam.querySelector('.carga-cam-sel').innerHTML = resumo(c);
    setTimeout(() => el.pesoBruto?.focus(), 0);
  };
  if (!cams.length) { caixaCam.hidden = true; } // nenhum caminhão cadastrado: campos normais (placa e tara)
  else {
    caixaCam.innerHTML = `<span class="carga-cam-tit">Qual caminhão chegou?</span><div class="carga-cam-bts">${cams.map(c => `<button type="button" class="carga-cam-bt" data-cam="${esc(c.placa)}"><b>${esc(placaFmt(c.placa))}</b><small>${esc(c.op ? fieldName(c.op.fieldId) + (find('fields', c.op.fieldId)?.crop ? ' • ' + find('fields', c.op.fieldId).crop : '') : c.nome || 'Caminhão')}</small></button>`).join('')}<button type="button" class="carga-cam-bt outro" data-cam-outro><b>Outro</b><small>digitar a placa</small></button></div><div class="carga-cam-sel"><small>Toque no caminhão que chegou.</small></div>`;
    verCampos(false, false);
    caixaCam.addEventListener('click', e => {
      const b = e.target.closest('[data-cam]'); if (b) { const c = cams.find(x => x.placa === b.dataset.cam); if (c) usarCaminhao(c); }
      if (e.target.closest('[data-cam-outro]')) { if (el.caminhao) el.caminhao.value = ''; if (el.placa) el.placa.value = ''; if (el.tara) el.tara.value = ''; caixaCam.querySelectorAll('[data-cam]').forEach(x => x.classList.remove('on')); verCampos(true); caixaCam.querySelector('.carga-cam-sel').innerHTML = '<small>Digite a placa; com a tara o romaneio fecha na hora.</small>'; setTimeout(() => el.placa?.focus(), 0); }
      if (e.target.closest('[data-cam-trocar]')) verCampos(true);
    });
    const daColheita = cams.filter(c => c.op); // um caminhão só (ou um só marcado na colheita de agora): já vem escolhido; os outros ficam a um toque
    if (cams.length === 1 || daColheita.length === 1) usarCaminhao(cams.length === 1 ? cams[0] : daColheita[0]);
  }
  const box = document.createElement('div'); box.className = 'carga-res'; box.setAttribute('aria-live', 'polite');
  (campoDe('pesoBruto') || f.lastElementChild).after(box);
  const atualizar = () => {
    const r = {}; ['pesoBruto', 'tara', 'umidade', 'impureza', 'umidadePadrao', 'impurezaPadrao', 'fatorUmid', 'fatorImp', 'quebraTecnica', 'outrosDesc'].forEach(k => { r[k] = nb(el[k]?.value); });
    r.metodoDesc = el.metodoDesc?.value;
    const semTara = r.tara == null, dest = el.destino?.selectedOptions?.[0]?.textContent || '';
    if (!(r.pesoBruto > 0)) { box.innerHTML = '<b>Resultado</b><span>Digite o peso da balança para ver a carga.</span>'; box.className = 'carga-res'; return; }
    if (semTara) { box.className = 'carga-res patio'; box.innerHTML = `<b>Sem a tara: vai para o pátio</b><span>${n0(r.pesoBruto)} kg bruto. Depois de descarregar, pese o caminhão vazio e o romaneio fecha.</span>`; return; }
    if (!(r.pesoBruto > r.tara)) { box.className = 'carga-res erro'; box.innerHTML = '<b>Confira o peso</b><span>O peso da balança precisa ser maior que a tara do caminhão.</span>'; return; }
    const c = calcRomaneio(r), kgSc = typeof KG_SACA_GRAO !== 'undefined' ? KG_SACA_GRAO : 60;
    if (r.umidade == null) { box.className = 'carga-res ok'; box.innerHTML = `<b>Carga: ${n0(c.liquido)} kg (${n1(c.liquido / kgSc)} sc)</b><span>${n0(r.pesoBruto)} − tara ${n0(r.tara)} kg. A amostra pode ser lançada depois: a carga espera no pátio e o romaneio fecha com a umidade.</span>`; return; }
    box.className = 'carga-res ok';
    box.innerHTML = `<b>Carga: ${n0(c.liquido)} kg → final ${n0(c.pesoFinal)} kg (${n1(c.pesoFinal / kgSc)} sc)</b>
      <span>${c.descontoKg > 0 ? `Desconto ${n0(c.descontoKg)} kg (${n1(c.descontoPct)}%) de umidade e impureza acima do padrão.` : 'Sem desconto: dentro do padrão.'}${dest && el.destino.value ? ` Vai para: ${esc(dest)}.` : ''}</span>`;
  };
  ['pesoBruto', 'tara', 'umidade', 'impureza', 'placa', 'caminhao', 'metodoDesc', 'umidadePadrao', 'impurezaPadrao', 'fatorUmid', 'fatorImp', 'quebraTecnica', 'outrosDesc', 'destino'].forEach(k => { el[k]?.addEventListener('input', () => setTimeout(atualizar, 0)); el[k]?.addEventListener('change', () => setTimeout(atualizar, 0)); });
  atualizar();
}
/** Carga pesada esperando a amostra: só a umidade e a impureza → o romaneio fecha (tara, talhão e produto já estão na pesagem). */
function amostraForm(id) {
  const p = find('pesagens', id); if (!p || p.status !== 'patio') return;
  const destinos = destinosMoega(), {id: _i, status: _s, criadoEm: _c, usarTara: _u, aguardaAmostra: _a, ...dados} = p;
  const pd = padroesDoProduto(p.produto), gravados = Object.fromEntries(Object.keys(pd).filter(k => dados[k] !== '' && dados[k] != null).map(k => [k, dados[k]]));
  const base = {...dados, ...pd, ...gravados, pesagemId: id, entrada: `${p.date}T${p.time || '00:00'}`};
  openForm({title: `Amostra — ${placaFmt(p.placa)}`, sub: `${p.dono === 'terceiro' ? 'Terceiro: ' + p.depositante : fieldName(p.fieldId) || 'Próprio'} • ${nomeProd(p.produto, p.produtoNome)} • carga ${n0(p.pesoBruto - p.tara)} kg. Com a umidade o romaneio fecha.`,
    values: {destino: ''},
    fields: [{k: 'umidade', label: 'Umidade da amostra (%)', type: 'number', min: 0, required: true}, {k: 'impureza', label: 'Impureza (%)', type: 'number', min: 0},
      {k: 'destino', label: 'Da moega vai para', type: 'select', options: [{value: '', label: 'Escolher pela umidade'}, ...destinos], full: true, mais: true},
      {k: 'amostraRetida', label: 'Amostra de contraprova (nº / lacre)', mais: true}],
    submit: 'Fechar romaneio', maisRotulo: 'Destino e contraprova',
    onSubmit: v => {
      const val = {...base, umidade: v.umidade, impureza: v.impureza, amostraRetida: v.amostraRetida || base.amostraRetida || '', destino: v.destino || destinoAuto(destinos, v.umidade, base.umidadePadrao, base.produto)};
      delete val.pesagemId; delete val.entrada;
      const tv = typeof taraValida === 'function' ? taraValida(p.placa) : null;
      if (typeof taraNoForm !== 'undefined') taraNoForm = tv && Number(p.tara) === tv.kg ? {caminhaoId: tv.caminhaoId, kg: tv.kg, em: tv.em} : null; // tara do cadastro: fica no romaneio
      const erro = salvarRomaneio(base, val); if (erro) return erro;
      go('graos/moega');
    }});
}
// ---------- Pátio: pesagem em duas etapas (cheio na chegada, vazio depois da descarga) ----------
const noPatio = () => db.pesagens.filter(p => p.status === 'patio').sort((a, b) => ((a.date || '') + (a.time || '')).localeCompare((b.date || '') + (b.time || '')));
const minutosPatio = p => Math.max(0, Math.round((Date.now() - new Date(`${p.date}T${p.time || '00:00'}`)) / 60000));
// Destino da moega sugerido pela umidade da amostra (acima do padrão: secador; no padrão: silo). Só troca se ninguém escolheu.
function destinoPelaUmidade(destinos) {
  const f = document.querySelector('#dialog form'), d = f?.elements.destino, u = f?.elements.umidade; if (!d || !u) return;
  let auto = d.value === '';
  const sugerir = () => {
    if (!auto) return;
    const nb = x => String(x ?? '').trim() === '' ? NaN : typeof numeroBR === 'function' ? numeroBR(x) : Number(String(x).replace(',', '.'));
    const um = nb(u.value); if (!Number.isFinite(um)) return;
    const pu = nb(f.elements.umidadePadrao?.value), pad = Number.isFinite(pu) ? pu : padroesGrao(f.elements.produto?.value).umidade;
    const alvo = destinos.find(x => x.value.startsWith(um > pad ? 'secador|' : 'silo|')) || destinos[0];
    if (alvo) d.value = alvo.value;
  };
  d.addEventListener('change', () => { auto = false; });
  u.addEventListener('input', sugerir); u.addEventListener('change', sugerir); f.elements.produto?.addEventListener('change', sugerir);
  sugerir();
}
function chegadaForm() {
  const prod0 = db.romaneios.slice().sort(byDateDesc)[0]?.produto || 'soja';
  const destinos = [...equipDoTipo('Secador').map(m => ({value: 'secador|' + m.id, label: 'Secador — ' + m.name})), ...equipDoTipo('Silo/Armazém').map(m => ({value: 'silo|' + m.id, label: 'Silo direto — ' + m.name}))];
  openForm({title: 'Chegada do caminhão', sub: '1ª pesagem: caminhão cheio. A carga fica no pátio até a pesagem do caminhão vazio, depois da descarga.',
    values: {date: today(), time: nowTime(), produto: prod0, season: safrasConhecidas?.()[0] || '', dono: 'proprio', destino: '', usarTara: 'auto', caminhao: ''},
    fields: [
      {k: 'dono', label: 'Dono do grão', type: 'select', options: [{value: 'proprio', label: 'Próprio (da fazenda)'}, {value: 'terceiro', label: 'Terceiro'}], required: true},
      {k: 'depositante', label: 'Nome do terceiro', mostrarSe: ['dono', 'terceiro'], hint: depositantes().length ? 'Já cadastrados: ' + depositantes().join(', ') : ''},
      {k: 'fieldId', label: 'Talhão de origem', type: 'select', options: fieldOptions, mostrarSe: ['dono', 'proprio'], full: true},
      {k: 'produto', label: 'Produto', type: 'select', options: PRODUTOS_GRAO.map(([v, l]) => ({value: v, label: l})), required: true}, {k: 'produtoNome', label: 'Qual cultura', mostrarSe: ['produto', 'outro']},
      {k: 'season', label: 'Safra', mais: true}, {k: 'date', label: 'Data', type: 'date', required: true}, {k: 'time', label: 'Hora', type: 'time', required: true},
      ...(typeof camposCaminhao === 'function' ? camposCaminhao() : []),
      {k: 'placa', label: 'Placa', required: true, placeholder: 'ABC1D23'}, {k: 'motorista', label: 'Motorista'},
      {k: 'pesoBruto', label: 'Peso bruto — caminhão cheio (kg)', type: 'number', min: 0, required: true, hint: 'Para pesar o caminhão vazio antes de carregar, use “Tara do caminhão (vazio)” na Moega.'},
      {k: 'umidade', label: 'Umidade da amostra (%)', type: 'number', min: 0, hint: 'Pode medir agora ou na pesagem de saída.'}, {k: 'impureza', label: 'Impureza (%)', type: 'number', min: 0},
      {k: 'destino', label: 'Da moega vai para', type: 'select', options: [{value: '', label: 'Decidir pela umidade, no fechamento'}, ...destinos], full: true, hint: 'O caminhão descarrega na moega; daqui o grão vai para o secador (úmido) ou direto para o silo (seco).'},
      {k: 'usarTara', label: 'Tara do caminhão', type: 'select', full: true, options: [{value: 'auto', label: 'Usar a tara cadastrada, se a placa tiver (uma pesagem só)'}, {value: 'pesar', label: 'Pesar o caminhão vazio depois da descarga'}], hint: 'A tara vem do cadastro do caminhão; o romaneio e o ticket mostram que é a tara cadastrada.'},
      {k: 'amostraRetida', label: 'Amostra de contraprova (nº / lacre)', mais: true}, {k: 'notes', label: 'Observações', type: 'textarea', mais: true}],
    submit: 'Registrar chegada',
    onSubmit: v => salvarChegada(v)});
  if (typeof chegadaLigar === 'function') chegadaLigar();
  // Ao escolher o talhão, o produto vem da cultura dele
  const fm = $('#dialog form'), sf = fm?.elements.fieldId, sp = fm?.elements.produto;
  sf?.addEventListener('change', () => {
    const pr = produtoDoTalhao(sf.value); if (!pr || !sp) return;
    sp.value = pr.produto; sp.dispatchEvent(new Event('change', {bubbles: true}));
    if (fm.elements.produtoNome) fm.elements.produtoNome.value = pr.nome;
  });
}
/** Grava a chegada (caminhão cheio no pátio). Com tara cadastrada da placa, já abre o romaneio para fechar. Devolve o erro, se houver. */
function salvarChegada(v) {
      if (!(v.pesoBruto > 0)) return 'Informe o peso bruto';
      delete v.caminhao;
      if (v.dono === 'terceiro' && !v.depositante) return 'Informe o nome do terceiro dono da carga';
      if (v.produto === 'outro' && !v.produtoNome) return 'Escreva qual é a cultura';
      const placa = String(v.placa).trim().toUpperCase(), chave = placa.replace(/\W/g, '');
      const ja = noPatio().find(p => String(p.placa).replace(/\W/g, '') === chave);
      if (ja) return `A placa ${placa} já está no pátio desde ${fmtDate(ja.date)} ${ja.time} (${n0(ja.pesoBruto)} kg). Feche a pesagem dela antes.`;
      if (v.dono !== 'terceiro') v.depositante = '';
      if (v.aguardaAmostra) { // já pesada (com a tara): espera só a amostra
        if (!(Number(v.pesoBruto) > Number(v.tara))) return 'O peso da balança precisa ser maior que a tara do caminhão';
        upsert('pesagens', {id: uid(), ...v, placa, status: 'patio', chegadaPor: quemUsa(), criadoEm: Date.now()});
        showToast(`Placa ${placa}: carga de ${n0(v.pesoBruto - v.tara)} kg. Falta a amostra: lance em Pátio → Lançar amostra.`); go('graos/moega'); return;
      }
      const tv = v.usarTara !== 'pesar' && typeof taraValida === 'function' ? taraValida(placa) : null;
      if (tv && v.pesoBruto <= tv.kg) return `Peso bruto menor que a tara cadastrada da placa ${placa} (${n0(tv.kg)} kg). Confira o peso.`;
      const idP = uid();
      upsert('pesagens', {id: idP, ...v, placa, status: 'patio', chegadaPor: quemUsa(), criadoEm: Date.now()});
      if (tv) { showToast(`Placa ${placa}: tara cadastrada ${n0(tv.kg)} kg (${fmtDate(tv.em)}). Confira a amostra e feche o romaneio.`); const abrir = (n = 0) => document.getElementById('modal')?.classList.contains('open') && n < 60 ? setTimeout(() => abrir(n + 1), 50) : fecharPesagem(idP, true); setTimeout(abrir, 30); return; } // abre o romaneio só depois que a chegada fechou
      showToast(`Placa ${placa} no pátio: ${n0(v.pesoBruto)} kg bruto. Depois da descarga, pese o caminhão vazio.`); go('graos/moega');
}
function fecharPesagem(id, usarTaraCad = false) {
  const p = find('pesagens', id); if (!p || p.status !== 'patio') return;
  const {id: _i, status: _s, criadoEm: _c, usarTara: _u, aguardaAmostra: _a, ...dados} = p;
  const pd = padroesDoProduto(p.produto), gravados = Object.fromEntries(Object.keys(pd).filter(k => dados[k] !== '' && dados[k] != null).map(k => [k, dados[k]]));
  romaneioForm({...dados, pesagemId: id, entrada: `${p.date}T${p.time || '00:00'}`, ...pd, ...gravados, ...(usarTaraCad ? {usarTaraCad: true} : {})}); // contrato escolhido na chegada vale
}
const padroesDoProduto = prod => { const pd = padroesGrao(prod); return {umidadePadrao: pd.umidade, impurezaPadrao: pd.impureza, metodoDesc: pd.metodoDesc, fatorUmid: pd.fatorUmid, fatorImp: pd.fatorImp, quebraTecnica: pd.quebraTecnica}; };
function excluirPesagem(id) {
  const p = find('pesagens', id); if (!p) return;
  openForm({title: `Tirar placa ${p.placa} do pátio`, sub: 'Caminhão que saiu sem descarregar ou chegada lançada errada. Fica registrado.', fields: [{k: 'motivo', label: 'Motivo', required: true, full: true}], submit: 'Tirar do pátio',
    onSubmit: v => { upsert('pesagens', {...p, status: 'cancelada', canceladaEm: agoraISO(), canceladaPor: quemUsa(), motivo: v.motivo}); showToast(`Placa ${p.placa} retirada do pátio`); go('graos/moega'); }});
}
function blocoPatio() {
  const ps = noPatio(); if (!ps.length) return ''; // só aparece quando tem caminhão esperando pesar vazio ou a amostra
  const soAmostra = ps.every(p => p.aguardaAmostra), algumaAmostra = ps.some(p => p.aguardaAmostra);
  return `<section class="card panel"><div class="section-title" style="margin:0 0 8px"><h3>Pátio — ${soAmostra ? 'falta a amostra' : algumaAmostra ? 'falta pesar vazio ou a amostra' : 'falta pesar vazio'} (${ps.length})</h3></div>
    ${ps.length ? ps.map(p => { const m = minutosPatio(p); return `<div class="hoje-item patio-item"><span class="alert-icon ${m > 120 ? 'orange' : 'green'}">⚖</span><div><strong>${esc(p.placa)} • ${p.aguardaAmostra ? `carga ${n0(p.pesoBruto - p.tara)} kg • falta a amostra` : `${n0(p.pesoBruto)} kg bruto`}</strong><small>${esc(nomeProd(p.produto, p.produtoNome))} • ${esc(p.dono === 'terceiro' ? 'Terceiro: ' + p.depositante : fieldName(p.fieldId) || 'Próprio')} • chegou ${fmtDate(p.date).slice(0, 5)} ${esc(p.time || '')} (há ${m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'})</small></div><div class="btn-row" style="margin:0">${p.aguardaAmostra ? mini('Lançar amostra', 'gr-amostra', p.id) : `${typeof taraValida === 'function' && taraValida(p.placa) ? mini('Usar tara cadastrada', 'gr-tara-cad', p.id) : ''}${mini('Pesar vazio', 'gr-tara', p.id)}`}${mini('Tirar', 'gr-patio-del', p.id)}</div></div>`; }).join('')
      : '<p class="nota" style="margin:0">Nenhum caminhão esperando. Quando a carga chega sem a tara, ela fica aqui até pesar o caminhão vazio.</p>'}</section>`;
}
function blocoExcluidos() {
  const ex = db.checklistsGraos.filter(c => c.tipo === 'romaneio_excluido').sort((a, b) => (b.em || '').localeCompare(a.em || ''));
  if (!ex.length) return '';
  return `<section class="card panel"><details><summary><b>Romaneios excluídos (${ex.length})</b> <small class="nota">registro permanente</small></summary><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Nº</th><th>Carga</th><th class="num">Final</th><th>Excluído</th><th>Motivo</th></tr></thead><tbody>
    ${ex.map(c => `<tr><td><b>${c.numero}</b></td><td>${fmtDate(c.dataCarga || c.date)} • ${esc(c.placa || '—')}<br><small class="nota">${esc(nomeProd(c.produto))}${c.dono === 'terceiro' ? ' • ' + esc(c.depositante) : ''}</small></td><td class="num">${n0(c.pesoFinal)} kg</td><td>${fmtDH(c.em)}<br><small class="nota">${esc(c.por || '')}</small></td><td>${esc(c.motivo || '')}</td></tr>`).join('')}</tbody></table></div></details></section>`;
}
function excluirRomaneio(id) {
  const r = find('romaneios', id); if (!r) return;
  if (db.lotesSecagem.some(l => (l.romaneioIds || []).includes(id))) return showToast('Esta carga já entrou numa secagem. Exclua ou edite a secagem primeiro.', true);
  openForm({title: `Excluir romaneio nº ${r.numero}`, sub: `${r.placa || 'Sem placa'} • ${n0(r.calc?.pesoFinal)} kg. A colheita gerada por ele também sai de Produção. O número não é reaproveitado e a exclusão fica registrada.`,
    fields: [{k: 'motivo', label: 'Motivo da exclusão', required: true, full: true, placeholder: 'Ex.: lançado em dobro'}], submit: 'Excluir romaneio',
    onSubmit: v => {
      const c = r.calc || {};
      upsert('checklistsGraos', {id: uid(), tipo: 'romaneio_excluido', date: today(), em: agoraISO(), por: quemUsa(), motivo: v.motivo, numero: r.numero, placa: r.placa || '', produto: r.produto, dono: r.dono, depositante: r.depositante || '',
        dataCarga: r.date, pesoBruto: r.pesoBruto, tara: r.tara, umidade: r.umidade, impureza: r.impureza, liquido: c.liquido, pesoFinal: c.pesoFinal, destino: nomeEquip(r.destinoId), historico: r.historico || []});
      if (r.colheitaId) remove('colheitas', r.colheitaId); remove('romaneios', id); showToast(`Romaneio nº ${r.numero} excluído (registrado)`); go('graos/moega');
    }});
}

// ---------- Secador: secagem por lote ----------
const cargasEsperando = secadorId => db.romaneios.filter(r => r.destinoTipo === 'secador' && (!secadorId || r.destinoId === secadorId) && !db.lotesSecagem.some(l => (l.romaneioIds || []).includes(r.id)));
function iniciarSecagemForm(secadorId) {
  const sec = equipDoTipo('Secador'); if (!sec.length) return showToast('Cadastre o secador em Máquinas (tipo Secador).', true);
  const sid = secadorId || sec[0].id, todas = cargasEsperando(sid), aberta = db.lotesSecagem.find(l => l.secadorId === sid && l.status === 'Em andamento');
  if (aberta) return go('graos/lote/' + aberta.id);
  // Um lote seca um só produto: entram as cargas da cultura que chegou primeiro (soja e milho não se misturam no secador)
  const chave = r => r.produto === 'outro' ? 'outro|' + String(r.produtoNome || '').trim().toLowerCase() : r.produto;
  const ordem = [...todas].sort((a, b) => ((a.date || '') + (a.time || '')).localeCompare((b.date || '') + (b.time || '')) || (a.numero || 0) - (b.numero || 0));
  const espera = ordem.filter(r => chave(r) === chave(ordem[0] || {})), outras = todas.length - espera.length;
  // A pré-limpeza tira toda a impureza medida na amostra (o desconto do contrato é só o excesso sobre o padrão)
  const impMedida = r => numOuU(r.impureza) ?? r.calc?.linhas?.find(x => x.id === 'impureza')?.percentual ?? 0;
  const massa = espera.reduce((t, r) => t + (r.calc?.liquido || 0) * (1 - Math.min(100, impMedida(r)) / 100), 0);
  const uMed = espera.length ? espera.reduce((t, r) => t + (Number(r.umidade) || 0) * (r.calc?.liquido || 0), 0) / espera.reduce((t, r) => t + (r.calc?.liquido || 0), 0) : '';
  const prod = espera[0]?.produto || 'soja', ultimo = db.lotesSecagem.filter(l => l.secadorId === sid).sort((a, b) => (b.inicio || '').localeCompare(a.inicio || ''))[0];
  openForm({title: 'Iniciar secagem', sub: espera.length ? `${espera.length} ${espera.length === 1 ? 'carga' : 'cargas'} de ${esc(nomeProd(espera[0].produto, espera[0].produtoNome).toLowerCase())} esperando este secador: carga e umidade já calculadas (sem a impureza, que sai na pré-limpeza).${outras ? ` Outras ${outras} ${outras === 1 ? 'carga' : 'cargas'} de outra cultura ficam para o próximo lote.` : ''}` : 'Nenhuma carga da moega esperando: informe a carga e a umidade.',
    values: {secadorId: sid, produto: prod, produtoNome: espera[0]?.produtoNome || '', destino: ultimo?.destino || 'armazenamento_graos', massaT: massa ? Math.round(massa / 100) / 10 : '', umidadeEntrada: uMed !== '' ? Math.round(uMed * 10) / 10 : '', combTipo: ultimo?.combustivel?.tipo || 'lenha', umidadeMeta: ultimo?.umidadeMeta ?? 13, combPreco: ultimo?.combustivel?.preco || ''},
    fields: [
      {k: 'secadorId', label: 'Secador', type: 'select', options: sec.map(m => ({value: m.id, label: m.name})), required: true, mais: sec.length < 2},
      {k: 'produto', label: 'Produto', type: 'select', options: PRODUTOS_GRAO.map(([v, l]) => ({value: v, label: l})), required: true},
      {k: 'produtoNome', label: 'Qual cultura', mostrarSe: ['produto', 'outro']},
      {k: 'destino', label: 'Destino do produto', type: 'select', options: DESTINOS_GRAO.map(([v, l]) => ({value: v, label: l})), required: true, hint: 'Define a temperatura máxima e a umidade final de referência.', full: true},
      {k: 'umidadeMeta', label: 'Umidade final desejada (%) *', type: 'number', min: 0, hint: 'Normalmente 13%. O sistema avisa quando chegar.'},
      {k: 'massaT', label: 'Carga de entrada (toneladas)', type: 'number', min: 0, required: true, hint: 'Em toneladas: 21.300 kg = 21,3 t.'}, {k: 'umidadeEntrada', label: 'Umidade do grão úmido que entra (%)', type: 'number', min: 0, required: true, hint: 'Do medidor, antes de secar. Normalmente 14% a 25%.'},
      {k: 'lotId', label: 'Lote de semente (se for semente)', type: 'select', mais: true, options: db.lots.map(x => ({value: x.id, label: `${x.code} — ${[x.species, x.cultivar].filter(Boolean).join(' ')}`})), hint: 'A secagem entra no histórico do lote.'},
      {k: 'combTipo', label: 'Combustível', type: 'select', mais: true, options: COMBUSTIVEIS.map(([v, l, u]) => ({value: v, label: `${l} (${u})`}))}, {k: 'combPreco', label: 'Preço do combustível (R$ por unidade)', type: 'number', min: 0, mais: true, hint: 'Para o custo por saca. Lembra o último.'}],
    submit: 'Iniciar secagem',
    onSubmit: v => {
      if (!(v.massaT > 0)) return 'Informe a carga de entrada';
      const meta = numOuU(v.umidadeMeta);
      if (meta == null || meta < 8 || meta > 18) return 'Informe a umidade final desejada, normalmente entre 12% e 14% (ex.: 13). É ela que o sistema usa para prever o fim da secagem.';
      // Carga em toneladas: 21300 digitado como t quase sempre era 21.300 kg
      if (v.massaT > 500 && Math.abs(v.massaT - Math.round(massa / 100) / 10) > 0.05 && iniciarSecagemForm.avisoT !== v.massaT) { iniciarSecagemForm.avisoT = v.massaT; return `Carga de ${num(v.massaT)} t está muito alta. O campo é em TONELADAS: ${num(v.massaT)} kg = ${num(v.massaT / 1000, 1)} t. Corrija ou toque em iniciar de novo se for isso mesmo.`; }
      if (numOuU(v.umidadeEntrada) != null && v.umidadeEntrada <= meta && iniciarSecagemForm.avisoU !== v.umidadeEntrada) { iniciarSecagemForm.avisoU = v.umidadeEntrada; return `Umidade de entrada ${n1(v.umidadeEntrada)}% já está abaixo da umidade final desejada (${n1(meta)}%). O grão úmido costuma entrar no secador entre 14% e 25%. Confira a amostra ou toque em iniciar de novo.`; }
      if (numOuU(v.umidadeEntrada) != null && (v.umidadeEntrada < 5 || v.umidadeEntrada > 40)) return `Umidade de entrada ${n1(v.umidadeEntrada)}% parece digitada errada. Confira o medidor.`;
      if (v.produto === 'outro' && !v.produtoNome) return 'Escreva qual é a cultura';
      const l = {id: uid(), secadorId: v.secadorId, produto: v.produto, produtoNome: v.produto === 'outro' ? v.produtoNome : '', destino: v.destino, inicio: agoraISO(), status: 'Em andamento', massaEntradaKg: v.massaT * 1000, umidadeEntrada: v.umidadeEntrada,
        romaneioIds: v.secadorId === sid ? todas.filter(r => chave(r) === chave(v)).map(r => r.id) : [], leituras: [], lotId: v.lotId || '', umidadeMeta: v.umidadeMeta, combustivel: {tipo: v.combTipo, preco: v.combPreco === '' ? null : v.combPreco}};
      db.lotesSecagem.push(l); save(); showToast('Secagem iniciada: registre a leitura de hora em hora'); go('graos/lote/' + l.id);
    }});
}
// ---------- Sensores do secador: como estão os visores no painel (ex.: controlador do ar e alarme com P1…P4) ----------
const PONTOS_MAX = 8;
function sensoresSecador(secadorId) {
  const cfg = find('machines', secadorId)?.sensores || {};
  const pontos = Array.from({length: PONTOS_MAX}, (_, i) => { const id = 'P' + (i + 1), c = (cfg.pontos || []).find(x => x.id === id); return {id, local: c?.local || '', tipo: c?.tipo || (i < 4 ? 'massa' : 'nao')}; });
  return {arNome: cfg.arNome || '', alarmeNome: cfg.alarmeNome || '', temAr: cfg.temAr !== 'nao', pontos, ativos: pontos.filter(x => x.tipo !== 'nao')};
}
function sensoresForm(secadorId) {
  const m = find('machines', secadorId); if (!m) return;
  const sc = sensoresSecador(secadorId), tipos = [{value: 'massa', label: 'Massa de grãos (coluna)'}, {value: 'ar', label: 'Ar quente'}, {value: 'nao', label: 'Não usado'}];
  openForm({title: `Sensores — ${m.name}`, sub: 'Deixe a leitura igual ao painel do secador: o operador só copia os números dos visores. Configure uma vez.',
    values: {arNome: sc.arNome, alarmeNome: sc.alarmeNome, temAr: sc.temAr ? 'sim' : 'nao', ...Object.fromEntries(sc.pontos.flatMap(p => [['tipo_' + p.id, p.tipo], ['local_' + p.id, p.local]]))},
    fields: [
      {k: 'temAr', label: 'Tem visor da temperatura do ar quente?', type: 'select', options: [{value: 'sim', label: 'Sim'}, {value: 'nao', label: 'Não'}]},
      {k: 'arNome', label: 'Nome do aparelho do ar quente', placeholder: 'Ex.: Entringer (Fockink)'},
      {k: 'alarmeNome', label: 'Nome do aparelho com os pontos P1, P2…', placeholder: 'Ex.: TSW Winckieel', full: true},
      ...sc.pontos.flatMap((p, i) => [{k: 'tipo_' + p.id, label: `${p.id} mede`, type: 'select', options: tipos, mais: i >= 4}, {k: 'local_' + p.id, label: `${p.id} fica onde`, placeholder: 'Ex.: coluna, parte de baixo', mais: i >= 4}])],
    submit: 'Salvar sensores', maisRotulo: 'Pontos P5 a P8 (se o alarme tiver mais de 4)', 
    onSubmit: v => {
      const novo = {arNome: String(v.arNome || '').trim(), alarmeNome: String(v.alarmeNome || '').trim(), temAr: v.temAr, pontos: sc.pontos.map(p => ({id: p.id, tipo: v['tipo_' + p.id], local: String(v['local_' + p.id] || '').trim()}))};
      if (!novo.pontos.some(p => p.tipo !== 'nao') && v.temAr === 'nao') return 'Marque pelo menos um sensor';
      if (!novo.pontos.some(p => p.tipo === 'massa') && sensoresForm.aviso !== secadorId) { sensoresForm.aviso = secadorId; return 'Nenhum ponto está marcado como “Massa de grãos”. Sem isso o sistema não compara a temperatura do grão com o limite (é a que protege contra trinca e incêndio). No alarme com P1, P2… os pontos da coluna medem a massa. Toque em salvar de novo se o painel não tem nenhum.'; }
      m.sensores = novo;
      save(); showToast('Sensores salvos: a leitura do secador segue o painel'); render();
    }});
}
const nomeLimite = (l, ponto) => `${ponto === 'massa_graos' ? 'massa' : 'ar'} de ${nomeProd(l.produto, l.produtoNome).toLowerCase()}${l.destino ? ' para ' + ((DESTINOS_GRAO.find(d => d[0] === l.destino) || [, l.destino])[1] || '').toLowerCase() : ''}`;
// Corrigir os dados de início de uma secagem (carga, umidades, produto e destino) sem precisar excluir
function editarLoteForm(id) {
  const l = find('lotesSecagem', id); if (!l) return;
  openForm({title: 'Corrigir dados da secagem', sub: `${nomeEquip(l.secadorId)} • início ${fmtDH(l.inicio)}. As leituras são reavaliadas com os dados novos.`,
    values: {produto: l.produto, produtoNome: l.produtoNome || '', destino: l.destino, massaT: (Number(l.massaEntradaKg) || 0) / 1000, umidadeEntrada: l.umidadeEntrada, umidadeMeta: l.umidadeMeta ?? 13},
    fields: [{k: 'produto', label: 'Produto', type: 'select', options: PRODUTOS_GRAO.map(([v, n]) => ({value: v, label: n})), required: true}, {k: 'produtoNome', label: 'Qual cultura (se “Outro”)'},
      {k: 'destino', label: 'Destino do produto', type: 'select', options: DESTINOS_GRAO.map(([v, n]) => ({value: v, label: n})), required: true, full: true},
      {k: 'massaT', label: 'Carga de entrada (toneladas)', type: 'number', min: 0, required: true, hint: 'Em toneladas: 21.300 kg = 21,3 t.'},
      {k: 'umidadeEntrada', label: 'Umidade do grão úmido que entra (%)', type: 'number', min: 0, required: true}, {k: 'umidadeMeta', label: 'Umidade final desejada (%)', type: 'number', min: 0, required: true}],
    submit: 'Salvar correção',
    onSubmit: v => {
      if (!(v.massaT > 0)) return 'Informe a carga de entrada';
      if (v.umidadeMeta < 8 || v.umidadeMeta > 18) return 'Umidade final desejada normalmente entre 12% e 14% (ex.: 13).';
      if (v.massaT > 500 && editarLoteForm.avisoT !== v.massaT) { editarLoteForm.avisoT = v.massaT; return `Carga de ${num(v.massaT)} t está muito alta. O campo é em TONELADAS: ${num(v.massaT)} kg = ${num(v.massaT / 1000, 1)} t. Toque em salvar de novo se for isso mesmo.`; }
      if (v.umidadeEntrada <= v.umidadeMeta && editarLoteForm.avisoU !== v.umidadeEntrada) { editarLoteForm.avisoU = v.umidadeEntrada; return `Umidade de entrada ${n1(v.umidadeEntrada)}% já está abaixo da final desejada (${n1(v.umidadeMeta)}%). Confira a amostra ou toque em salvar de novo.`; }
      Object.assign(l, {produto: v.produto, produtoNome: v.produto === 'outro' ? v.produtoNome : '', destino: v.destino, massaEntradaKg: v.massaT * 1000, umidadeEntrada: v.umidadeEntrada, umidadeMeta: v.umidadeMeta});
      carregarRegrasGraos(); (l.leituras || []).forEach(x => { x.aval = avaliarLeituraSecador(l, x); });
      save(); showToast('Dados da secagem corrigidos'); render();
    }});
}
function leituraForm(id) {
  carregarRegrasGraos();
  const l = find('lotesSecagem', id); if (!l) return;
  const sc = sensoresSecador(l.secadorId), massa = sc.ativos.filter(p => p.tipo === 'massa'), arPts = sc.ativos.filter(p => p.tipo === 'ar');
  const rotP = p => `${p.id}${p.local ? ' — ' + p.local : ''} (°C)`;
  openForm({title: 'Leitura do secador', sub: `${nomeEquip(l.secadorId)} • ${nomeProd(l.produto, l.produtoNome)}. Copie os números que aparecem nos visores. Se um ponto mostrar OFF ou ficar apagado, deixe em branco.`, values: {hora: nowTime()},
    fields: [{k: 'hora', label: 'Hora da leitura', type: 'time', required: true},
      ...(sc.temAr ? [{k: 'tAr', label: `Ar quente — visor ${sc.arNome ? 'do ' + sc.arNome : 'do controlador do ar'} (°C)`, type: 'number', hint: 'Temperatura do ar que entra no secador.', full: true}] : []),
      ...[...arPts, ...massa].map((p, i) => ({k: 'p_' + p.id, label: rotP(p) + (p.tipo === 'ar' ? ' — ar' : ''), type: 'number', hint: i === 0 ? `Visor ${sc.alarmeNome ? 'do ' + sc.alarmeNome : 'do alarme'}: selecione ${p.id}, ${[...arPts, ...massa][1]?.id || ''}… e copie cada número.`.replace(', …', '…') : ''})),
      {k: 'tMassa', label: massa.length ? 'Massa — termômetro portátil (°C)' : 'Temperatura da massa de grãos (°C)', type: 'number', mais: massa.length > 0, hint: massa.length ? 'Só se o alarme mostrar OFF: espete o termômetro no grão da coluna, pela janela de inspeção da zona de secagem. O grão da descarga já passou pelo resfriamento e vai no campo de baixo.' : ''},
      {k: 'umidade', label: 'Umidade do grão na saída (%)', type: 'number', min: 0, hint: 'Amostra da descarga, no medidor de umidade.'},
      {k: 'tDescarga', label: 'Temperatura do grão na descarga (°C)', type: 'number', mais: true, hint: 'Opcional — amostra na bica de saída, em recipiente fechado, termômetro espetado no meio do grão.'}],
    submit: 'Salvar leitura', maisRotulo: 'Alarme em OFF ou grão da descarga',
    onSubmit: v => {
      const pontos = {}; sc.ativos.forEach(p => { if (v['p_' + p.id] !== '' && v['p_' + p.id] != null) pontos[p.id] = Number(v['p_' + p.id]); });
      if ([v.tAr, v.tMassa, v.umidade, v.tDescarga].every(x => x === '' || x == null) && !Object.keys(pontos).length) return 'Informe pelo menos um número dos visores ou a umidade';
      const vals = Object.values(pontos);
      if (vals.length >= 2 && numOuU(v.tAr) != null && vals.every(x => x === Number(v.tAr)) && leituraForm.avisoIguais !== id + v.tAr) { leituraForm.avisoIguais = id + v.tAr; return `Todos os pontos estão com ${n0(v.tAr)} °C, o mesmo número do ar quente. Os pontos ${Object.keys(pontos).join(', ')} são do outro aparelho (alarme): selecione cada P no alarme e copie o número dele. Se mostrar OFF, deixe em branco. Toque em salvar de novo se os números são esses mesmo.`; }
      // Número fora do possível: quase sempre erro de digitação (ex.: 410 em vez de 41)
      const errado = [...Object.entries(pontos).map(([k, x]) => [k, x, sc.pontos.find(p => p.id === k)?.tipo === 'ar' ? 200 : 100]), ['Ar quente', numOuU(v.tAr), 200], ['Massa', numOuU(v.tMassa), 100]].find(([, x, max]) => x != null && (x < 0 || x > max));
      if (errado) return `${errado[0]} com ${n0(errado[1])} °C parece digitado errado. Confira o visor.`;
      if (numOuU(v.umidade) != null && (v.umidade < 5 || v.umidade > 40)) return `Umidade ${n1(v.umidade)}% parece digitada errada. Confira o medidor.`;
      let em = `${today()}T${v.hora || nowTime()}`;
      if (new Date(em) - Date.now() > 10 * 60000) em = `${daysAgo(1)}T${v.hora}`;
      const vm = massa.filter(p => pontos[p.id] != null), quente = vm.sort((a, b) => pontos[b.id] - pontos[a.id])[0];
      const va = arPts.filter(p => pontos[p.id] != null).sort((a, b) => pontos[b.id] - pontos[a.id])[0];
      const manual = numOuU(v.tMassa), tMassa = quente && (manual == null || pontos[quente.id] >= manual) ? pontos[quente.id] : manual ?? '', tAr = numOuU(v.tAr) != null ? v.tAr : va ? pontos[va.id] : '';
      const leit = {em, tAr, tMassa, umidade: v.umidade, tDescarga: v.tDescarga, ...(Object.keys(pontos).length ? {pontos, pontoQuente: quente && tMassa === pontos[quente.id] ? quente.id : ''} : {}), ...(manual != null && tMassa === manual ? {massaManual: true} : {})};
      leit.aval = avaliarLeituraSecador(l, leit); l.leituras = [...(l.leituras || []), leit].sort((a, b) => (a.em || '').localeCompare(b.em || '')); save();
      const fora = leit.aval?.find(a => a.status === 'FORA_DO_PADRAO'), am = leit.aval?.find(a => a.ponto === 'massa_graos');
      if (fora) showToast(`Atenção: ${fora.ponto === 'massa_graos' ? `massa${quente ? ' no ' + quente.id : ''} com ${n0(tMassa)} °C` : `ar quente com ${n0(tAr)} °C`}, acima do limite de ${n0(fora.limite)} °C (${nomeLimite(l, fora.ponto)}). ${fora.acao || ''}`, true);
      else if (numOuU(tMassa) != null) showToast(`Leitura salva: massa ${n0(tMassa)} °C${leit.massaManual ? ' (termômetro portátil)' : leit.pontoQuente ? ' (' + leit.pontoQuente + ', o ponto mais quente)' : ''}${am?.limite != null ? ` — dentro do limite de ${n0(am.limite)} °C` : ''}`);
      else if (massa.length) showToast('Leitura salva SEM a temperatura da massa. Se o alarme está em OFF, meça com termômetro portátil e anote no campo “Massa — termômetro portátil”. Sem essa medida o sistema não protege o grão contra superaquecimento.', true);
      else showToast('Leitura salva');
    }});
}
function finalizarSecagemForm(id) {
  carregarRegrasGraos();
  const l = find('lotesSecagem', id); if (!l) return;
  const silos = equipDoTipo('Silo/Armazém'), ult = (l.leituras || []).at(-1);
  openForm({title: 'Finalizar secagem', sub: `${nomeEquip(l.secadorId)} • ${kgT(l.massaEntradaKg)} a ${n1(l.umidadeEntrada)}% • início ${fmtDH(l.inicio)}`,
    values: {umidadeSaida: [...(l.leituras || [])].reverse().find(x => numOuU(x.umidade) != null)?.umidade ?? '', siloId: silos[0]?.id || '', combPreco: l.combustivel?.preco ?? '', precoKwh: db.settings.precoKwh ?? ''},
    fields: [{k: 'umidadeSaida', label: 'Umidade final (%)', type: 'number', min: 0, required: true}, {k: 'siloId', label: 'Silo de destino', type: 'select', options: silos.map(m => ({value: m.id, label: m.name})), hint: silos.length ? '' : 'Cadastre os silos em Máquinas (tipo Silo/Armazém).'},
      {k: 'combQtd', mais: true, label: `${(COMBUSTIVEIS.find(c => c[0] === l.combustivel?.tipo) || COMBUSTIVEIS[0])[1]} gasto (${unComb(l.combustivel?.tipo)})`, type: 'number', min: 0}, {k: 'combPreco', mais: true, label: 'Preço (R$ por unidade)', type: 'number', min: 0},
      {k: 'tDescarga', mais: true, label: 'Temperatura do grão na descarga (°C)', type: 'number', hint: 'Opcional — registra o resfriamento antes do silo.'},
      {k: 'kwh', mais: true, label: 'Energia elétrica (kWh)', type: 'number', min: 0, hint: 'Opcional — leitura do medidor do secador (motores e ventiladores).'}, {k: 'precoKwh', mais: true, label: 'Preço do kWh (R$)', type: 'number', min: 0}],
    submit: 'Finalizar', maisRotulo: 'Combustível, energia e descarga (para o custo)',
    onSubmit: v => {
      const av = avaliarUmidadeSaida(l, v.umidadeSaida);
      if (av?.status === 'FORA_DO_PADRAO' && finalizarSecagemForm.aviso !== id + v.umidadeSaida) { finalizarSecagemForm.aviso = id + v.umidadeSaida; return `${av.acao} Toque em finalizar de novo para encerrar mesmo assim.`; }
      const cap = v.siloId ? avisoCapacidade(v.siloId, calcSecagem({...l, umidadeSaida: v.umidadeSaida}).mf) : '';
      if (cap && finalizarSecagemForm.avisoCap !== id + v.siloId) { finalizarSecagemForm.avisoCap = id + v.siloId; return `${cap} Escolha outro silo ou toque em finalizar de novo para confirmar.`; }
      if (v.precoKwh !== '') db.settings.precoKwh = v.precoKwh;
      Object.assign(l, {energia: v.kwh !== '' ? {kwh: v.kwh, preco: v.precoKwh === '' ? null : v.precoKwh} : null, umidadeSaida: v.umidadeSaida, siloId: v.siloId, tDescarga: v.tDescarga, fim: agoraISO(), status: 'Concluída', avalSaida: av, combustivel: {...(l.combustivel || {}), qtd: v.combQtd === '' ? null : v.combQtd, preco: v.combPreco === '' ? null : v.combPreco}});
      const c = calcSecagem(l); l.calc = {mf: c.mf, agua: c.agua, horas: c.horas};
      if (l.lotId && find('lots', l.lotId)) db.lotEvents.push({id: uid(), lotId: l.lotId, date: today(), title: `Secagem: ${nomeEquip(l.secadorId)}`, text: `${kgT(c.mi)} de ${n1(c.ui)}% para ${n1(c.uf)}% em ${um1(c.horas)} h • massa máx. ${(() => { const ms = (l.leituras || []).map(x => numOuU(x.tMassa)).filter(x => x != null); return ms.length ? n0(Math.max(...ms)) + ' °C' : 'não medida'; })()}${av ? ' — umidade final ' + (STATUS_INFO?.[av.status]?.rotulo || av.status) : ''}`});
      save();
      showToast(`Secagem concluída: ${kgT(c.mf)} a ${n1(c.uf)}%${v.siloId ? ' → ' + nomeEquip(v.siloId) : ''}`); go('graos/secador');
    }});
}

// ---------- Silos: saída, transferência, termometria, capacidade ----------
function saidaSiloForm(siloId) {
  const silos = equipDoTipo('Silo/Armazém'); if (!silos.length) return showToast('Cadastre os silos em Máquinas (tipo Silo/Armazém).', true);
  const deps = depositantes(), sf = typeof safrasConhecidas === 'function' ? safrasConhecidas()[0] : '';
  openForm({title: 'Saída do silo', sub: 'Expedição, transferência ou ajuste. Na expedição de grão próprio, a venda pode entrar em Produção e no Financeiro junto.', values: {date: today(), siloId: silos.some(s => s.id === siloId) ? siloId : silos[0].id, tipo: 'saida', dono: 'proprio', lancarVenda: 'sim', season: sf || '', recebimento: 'À vista'},
    fields: [{k: 'siloId', label: 'Silo', type: 'select', options: silos.map(m => ({value: m.id, label: `${m.name} (${kgT(saldoSilo(m).saldo)})`})), required: true},
      {k: 'tipo', label: 'Tipo', type: 'select', options: [{value: 'saida', label: 'Expedição / venda'}, {value: 'transferencia', label: 'Transferência para outro silo'}, {value: 'ajuste', label: 'Ajuste de estoque (quebra, conferência)'}], required: true},
      {k: 'date', label: 'Data', type: 'date', required: true}, {k: 'kg', label: 'Quantidade (kg)', type: 'number', required: true, hint: 'No ajuste, use negativo para baixar e positivo para somar.'},
      {k: 'dono', label: 'Grão de quem', type: 'select', options: [{value: 'proprio', label: 'Próprio'}, ...deps.map(d => ({value: 'terceiro|' + d, label: 'Terceiro — ' + d}))], required: true},
      {k: 'destinoSiloId', label: 'Silo de destino', mostrarSe: ['tipo', 'transferencia'], type: 'select', options: silos.map(m => ({value: m.id, label: m.name}))},
      {k: 'umidade', label: 'Umidade na expedição (%)', type: 'number', min: 0, mais: true, mostrarSe: ['tipo', 'saida']}, {k: 'impureza', label: 'Impureza na expedição (%)', type: 'number', min: 0, mais: true, mostrarSe: ['tipo', 'saida']},
      {k: 'comprador', label: 'Comprador / destino', mostrarSe: ['tipo', 'saida']}, {k: 'placa', label: 'Placa', mostrarSe: ['tipo', 'saida']}, {k: 'motorista', label: 'Motorista', mais: true, mostrarSe: ['tipo', 'saida']}, {k: 'doc', label: 'Nota fiscal / contrato', mais: true, mostrarSe: ['tipo', 'saida']},
      {k: 'lancarVenda', label: 'Lançar como venda', mostrarSe: [['tipo', 'saida'], ['dono', 'proprio']], type: 'select', options: [{value: 'sim', label: 'Sim — Produção e Financeiro'}, {value: 'nao', label: 'Não'}]},
      {k: 'preco', label: 'Preço por saca (R$)', type: 'number', min: 0, mostrarSe: ['lancarVenda', 'sim']}, {k: 'season', label: 'Safra da venda', mostrarSe: ['lancarVenda', 'sim']},
      {k: 'recebimento', label: 'Recebimento', type: 'select', options: ['À vista', 'A prazo'], mostrarSe: ['lancarVenda', 'sim']}, {k: 'vencimento', label: 'Vencimento', type: 'date', mostrarSe: ['recebimento', 'A prazo']},
      {k: 'notes', label: 'Observações', type: 'textarea', mais: true}],
    submit: 'Registrar', maisRotulo: 'Qualidade, motorista, nota e observações',
    onSubmit: v => {
      if (!v.kg) return 'Informe a quantidade';
      if (v.tipo !== 'ajuste' && v.kg < 0) return 'Use quantidade positiva';
      if (v.tipo === 'transferencia' && (!v.destinoSiloId || v.destinoSiloId === v.siloId)) return 'Escolha outro silo de destino';
      const s = find('machines', v.siloId), saldo = saldoSilo(s).saldo, exp = expurgoAtivo(v.siloId);
      if (v.tipo !== 'ajuste' && v.kg > saldo + 1) return `O silo tem ${kgT(saldo)}: a saída não pode passar do saldo`;
      const capT = v.tipo === 'transferencia' ? avisoCapacidade(v.destinoSiloId, v.kg) : '';
      if (capT && saidaSiloForm.avisoCap !== v.destinoSiloId + v.kg) { saidaSiloForm.avisoCap = v.destinoSiloId + v.kg; return `${capT} Toque em registrar de novo para confirmar.`; }
      const [dono, depositante] = v.dono.split('|');
      if (dono === 'terceiro' && v.tipo === 'saida') { const sd = extratoTerceiro(depositante).saldo; if (v.kg > sd + 1) return `${depositante} tem ${kgT(sd)} armazenados: a saída não pode passar disso`; }
      if (exp && v.tipo !== 'ajuste' && saidaSiloForm.aviso !== v.siloId + v.date) { saidaSiloForm.aviso = v.siloId + v.date; return `Silo em expurgo até ${fmtDH(exp.fimExposicao)} (${exp.produto}): não abrir nem movimentar antes do fim da exposição. Toque em registrar de novo só se a liberação já foi feita.`; }
      const venda = v.tipo === 'saida' && dono === 'proprio' && v.lancarVenda === 'sim';
      if (venda && !(v.preco > 0)) return 'Informe o preço por saca para lançar a venda (ou escolha “Não”)';
      if (venda && v.recebimento === 'A prazo' && !v.vencimento) return 'Informe o vencimento da venda a prazo';
      const mov = {id: uid(), siloId: v.siloId, tipo: v.tipo, date: v.date, kg: v.kg, dono, depositante: depositante || '', destinoSiloId: v.tipo === 'transferencia' ? v.destinoSiloId : '',
        umidade: v.umidade, impureza: v.impureza, comprador: v.comprador, placa: v.placa, motorista: v.motorista, doc: v.doc, notes: v.notes};
      if (venda) {
        const sc = v.kg / (typeof KG_SACA_GRAO !== 'undefined' ? KG_SACA_GRAO : 60), valor = Math.round(sc * v.preco * 100) / 100, cultura = culturaDoSilo(v.siloId);
        const vd = {id: uid(), cultura, season: v.season, date: v.date, sacas: Math.round(sc * 100) / 100, preco: v.preco, comprador: v.comprador, recebimento: v.recebimento, vencimento: v.vencimento, doc: v.doc, valor, movSiloId: mov.id, notes: `Expedição do ${s.name}`};
        const conta = {id: uid(), tipo: 'receber', descricao: `Venda de ${cultura.toLowerCase()} — ${n0(sc)} sc`, categoria: 'Venda de grãos', parceiro: v.comprador, valor, doc: v.doc, season: v.season, vendaId: vd.id,
          vencimento: v.recebimento === 'A prazo' ? v.vencimento : v.date, ...(v.recebimento === 'A prazo' ? {status: 'aberta'} : {status: 'paga', pagoEm: v.date, valorPago: valor})};
        vd.contaId = conta.id; mov.vendaId = vd.id; db.vendas.push(vd); db.contas.push(conta);
      }
      upsert('movSilo', mov);
      showToast(v.tipo === 'saida' ? `Saída de ${kgT(v.kg)} (${sacas(v.kg)}) registrada${venda ? ' e venda lançada' : ''}` : 'Registrado');
      if (v.tipo === 'saida') setTimeout(() => go('graos/saida/' + mov.id), 0);
    }});
}
const culturaDoSilo = siloId => { const r = db.romaneios.find(x => x.destinoId === siloId) || db.lotesSecagem.find(l => l.siloId === siloId); return nomeProd(r?.produto, r?.produtoNome) || 'Grão'; };
function excluirMovSilo(id) {
  const m = find('movSilo', id); if (!m) return;
  confirmDialog(`Excluir este movimento do silo?${m.vendaId ? ' A venda e a conta a receber lançadas junto também saem.' : ''}`, () => {
    if (m.vendaId) { const vd = find('vendas', m.vendaId); db.contas = db.contas.filter(c => c.id !== vd?.contaId && c.vendaId !== m.vendaId); remove('vendas', m.vendaId); }
    remove('movSilo', id); closeModal(); render();
  });
}
function termometriaForm(siloId) {
  const s = find('machines', siloId); if (!s) return;
  const n = Number(s.cabosTermometria) || termometriaSilo(siloId)?.cabos.length || 4;
  openForm({title: `Termometria — ${s.name}`, sub: 'Maior temperatura de cada cabo. O app compara com a leitura anterior.', values: {date: today(), time: nowTime(), nCabos: n},
    fields: [{k: 'date', label: 'Data', type: 'date', required: true}, {k: 'time', label: 'Hora', type: 'time'},
      ...Array.from({length: n}, (_, i) => ({k: 'c' + i, label: `Cabo ${i + 1} (°C)`, type: 'number'})),
      {k: 'insetos', label: 'Insetos vivos na amostra / calador', type: 'select', options: [{value: 'nao', label: 'Não encontrados'}, {value: 'poucos', label: 'Poucos'}, {value: 'muitos', label: 'Muitos'}]},
      {k: 'especie', label: 'Qual inseto', placeholder: 'Ex.: caruncho, traça, besourinho'},
      {k: 'nCabos', label: 'Cabos neste silo', type: 'number', min: 1, hint: 'Mude e salve para ajustar a quantidade de campos.'}],
    onSubmit: v => {
      const cabos = Array.from({length: n}, (_, i) => v['c' + i]);
      if (Number(v.nCabos) > 0 && Number(v.nCabos) !== n) { s.cabosTermometria = Number(v.nCabos); save(); setTimeout(() => termometriaForm(siloId), 0); return; }
      if (cabos.every(c => c === '')) return 'Informe a temperatura de pelo menos um cabo';
      s.cabosTermometria = n; upsert('termometrias', {id: uid(), siloId, date: v.date, time: v.time, cabos, insetos: v.insetos, especie: v.especie, criadoEm: Date.now()});
      const t = termometriaSilo(siloId); showToast(t.subindo.length ? `Atenção: ${t.subindo.map(c => 'cabo ' + c.cabo).join(', ')} subiu ${SUBIDA_CABO} °C ou mais — verifique e considere aerar` : 'Termometria registrada', t.subindo.length > 0);
    }});
}
function capacidadeForm(siloId) {
  const s = find('machines', siloId); if (!s) return;
  openForm({title: `Capacidade — ${s.name}`, values: {capacidadeT: s.capacidadeT ?? ''}, fields: [{k: 'capacidadeT', label: 'Capacidade (t)', type: 'number', min: 0, required: true}],
    onSubmit: v => { s.capacidadeT = v.capacidadeT; save(); showToast('Capacidade salva'); }});
}

// ---------- Telas ----------
const ABAS_GRAOS = [['', 'Painel'], ['moega', 'Moega'], ['secador', 'Secador'], ['silos', 'Silos'], ['terceiros', 'Terceiros']];
const abasGraos = atual => `<div class="filters graos-abas">${ABAS_GRAOS.map(([a, n]) => `<button class="${atual === a ? 'active' : ''}" data-act="nav" data-id="graos${a ? '/' + a : ''}">${n}</button>`).join('')}<button data-act="nav" data-id="secagem">Leituras avulsas</button></div>`;
const semEquip = tipo => tipo === 'Secador'
  ? `<section class="card">${empty('Nenhum secador cadastrado', 'Cadastre o secador uma vez: nome, tipo e capacidade. Depois o sistema pergunta quais visores de temperatura ele tem.', {act: 'gr-novo-secador', label: '+ Cadastrar secador'})}</section>`
  : `<section class="card">${empty('Nenhum silo cadastrado', 'Cadastre cada silo ou armazém com a capacidade em toneladas.', {act: 'gr-novo-silo', label: '+ Cadastrar silo'})}</section>`;
// Cadastro rápido de secador e silo direto pela tela de grãos (vira máquina em Máquinas e manutenção)
function novoSecadorForm() {
  openForm({title: 'Cadastrar secador', sub: 'Só o essencial. Depois você informa os visores de temperatura do painel.', values: {tipoSecador: 'continuo'},
    fields: [{k: 'name', label: 'Nome do secador', required: true, placeholder: 'Ex.: Secador 1 — Kepler 60', full: true},
      {k: 'tipoSecador', label: 'Tipo', type: 'select', options: (typeof TIPO_SECADOR !== 'undefined' ? TIPO_SECADOR : [['continuo', 'Contínuo']]).map(([value, label]) => ({value, label})), hint: 'Contínuo: o grão passa sem parar. Intermitente: o grão circula até secar. Estático: secagem em leito/silo.'},
      {k: 'model', label: 'Marca / modelo', placeholder: 'Ex.: Kepler Weber, Casp, Comil'}, {k: 'capacidadeTH', label: 'Capacidade (t/h)', type: 'number', min: 0, hint: 'Opcional — do catálogo do fabricante.'}],
    submit: 'Cadastrar e configurar visores',
    onSubmit: v => {
      const id = uid(); upsert('machines', {id, name: v.name, type: 'Secador', model: v.model, tipoSecador: v.tipoSecador, capacidadeTH: v.capacidadeTH, hours: 0, interval: '', nextService: '', state: 'Ativa'});
      showToast(`${v.name} cadastrado`); setTimeout(() => sensoresForm(id), 60);
    }});
}
function novoSiloForm() {
  openForm({title: 'Cadastrar silo ou armazém', fields: [{k: 'name', label: 'Nome', required: true, placeholder: 'Ex.: Silo 01 — soja', full: true}, {k: 'capacidadeT', label: 'Capacidade (t)', type: 'number', min: 0, required: true, hint: 'Usada na ocupação e no aviso de silo cheio.'}],
    submit: 'Cadastrar silo',
    onSubmit: v => { upsert('machines', {id: uid(), name: v.name, type: 'Silo/Armazém', capacidadeT: v.capacidadeT, hours: 0, interval: '', nextService: '', state: 'Ativa'}); showToast(`${v.name} cadastrado`); render(); }});
}
// Menu: Painel de grãos, Moega, Secador e Silos são telas próprias; o fluxo no topo liga uma à outra
function menuDaRota(name, arg) {
  if (name === 'secagem') return 'graos/secador';
  if (name !== 'graos') return '';
  const a = String(arg || '').split('/')[0];
  return ['moega', 'romaneio', 'pesagens'].includes(a) ? 'graos/moega' : ['secador', 'lote'].includes(a) ? 'graos/secador' : ['silos', 'terceiros', 'extrato', 'saida'].includes(a) ? 'graos/silos' : 'graos';
}
Object.assign(TITLES, {'graos/moega': 'Moega', 'graos/secador': 'Secador', 'graos/silos': 'Silos e armazém'});
// Faixa Moega → Secador → Silos: o número principal de cada etapa e o que está passando de uma para outra
function fluxoGraos(atual) {
  const t = today(), hoje = db.romaneios.filter(r => r.date === t), patio = typeof noPatio === 'function' ? noPatio().length : 0;
  const espera = cargasEsperando(), kgEsp = espera.reduce((a, r) => a + (r.calc?.liquido || 0), 0);
  const abertas = db.lotesSecagem.filter(l => l.status === 'Em andamento');
  const silos = equipDoTipo('Silo/Armazém').map(saldoSilo), saldo = silos.reduce((a, d) => a + d.saldo, 0), cap = silos.reduce((a, d) => a + (d.cap || 0), 0);
  const cheio = equipDoTipo('Silo/Armazém').some(m => { const d = saldoSilo(m); return d.cap && d.saldo > d.cap + 1; });
  const ultLeit = l => (l.leituras || []).at(-1);
  const etapas = [
    ['moega', 'Moega', hoje.length ? `${hoje.length} ${hoje.length === 1 ? 'carga' : 'cargas'} hoje` : 'Nenhuma carga hoje', [hoje.length ? kgT(hoje.reduce((a, r) => a + (r.calc?.pesoFinal || 0), 0)) + ' recebidas' : '', patio ? `${patio} no pátio esperando ${noPatio().every(p => p.aguardaAmostra) ? 'a amostra' : noPatio().some(p => p.aguardaAmostra) ? 'pesar vazio ou a amostra' : 'pesar vazio'}` : ''].filter(Boolean).join(' • ')],
    ['secador', 'Secador', abertas.length ? `Secando ${abertas.map(l => { const u = ultLeit(l); return nomeProd(l.produto, l.produtoNome).toLowerCase() + (numOuU(u?.umidade) != null ? ' a ' + n1(u.umidade) + '%' : ''); }).join(', ')}` : 'Parado', espera.length ? `${espera.length} ${espera.length === 1 ? 'carga' : 'cargas'} da moega esperando (${kgT(kgEsp)})` : 'Nenhuma carga esperando'],
    ['silos', 'Silos', silos.length ? `${kgT(saldo)} armazenadas` : 'Nenhum silo cadastrado', cheio ? 'Silo acima da capacidade' : cap ? `${n0(saldo / cap * 100)}% da capacidade` : '']];
  return `<nav class="fluxo-graos" aria-label="Etapas do grão">${etapas.map(([a, nome, linha1, linha2], k) => `${k ? '<span class="fluxo-seta" aria-hidden="true">→</span>' : ''}<button class="fluxo-etapa ${a === atual ? 'atual' : ''} ${a === 'silos' && cheio ? 'alerta' : ''}" data-act="nav" data-id="graos/${a}"${a === atual ? ' aria-current="page"' : ''}>${window.iconeMenu ? `<span class="fluxo-ic">${window.iconeMenu('graos/' + a, 38)}</span>` : ''}<small>${k + 1}. ${nome}</small><b>${esc(linha1)}</b>${linha2 ? `<span>${esc(linha2)}</span>` : ''}</button>`).join('')}</nav>`;
}
VIEWS.graos = arg => {
  carregarRegrasGraos();
  if (arg?.startsWith('lote/')) return telaLote(arg.slice(5));
  if (arg?.startsWith('romaneio/')) return comprovanteRomaneio(arg.slice(9));
  if (arg?.startsWith('saida/')) return comprovanteSaida(arg.slice(6));
  if (arg === 'relatorio' || arg?.startsWith('relatorio/')) return relatorioSafraGraos(decodeURIComponent(arg.slice(10)));
  if (arg?.startsWith('extrato/')) return telaExtrato(decodeURIComponent(arg.slice(8)));
  const aba = ['moega', 'secador', 'silos', 'terceiros'].includes(arg) ? arg : '';
  const rel = btn('Relatório da safra', 'nav', 'graos/relatorio', 'secondary');
  const topos = {
    '': ['Painel de grãos', 'Resumo do dia e da safra: recebimento, secagem e armazenagem.', btn('+ Chegou carga', 'gr-carga') + btn('Iniciar secagem', 'gr-secar', '', 'secondary') + btn('Saída do silo', 'gr-saida', '', 'secondary') + rel],
    moega: ['Moega', 'Pesagem, amostra e descontos. Cada carga segue para o secador ou direto ao silo e vira colheita do talhão.', btn('+ Chegou carga', 'gr-carga') + btn('Relatório de pesagem', 'nav', 'graos/pesagens', 'secondary') + rel],
    secador: ['Secador', 'Seca as cargas que a moega mandou. Ao finalizar, o grão seco entra no silo escolhido.', btn('Iniciar secagem', 'gr-secar') + btn('Leituras avulsas', 'nav', 'secagem', 'secondary') + rel],
    silos: ['Silos e armazém', 'Saldo, qualidade e expedição. As entradas vêm da moega (grão seco) e do secador.', btn('Saída do silo', 'gr-saida') + btn('Grão de terceiros', 'nav', 'graos/terceiros', 'secondary') + rel],
    terceiros: ['Grão de terceiros', 'Saldo e cobrança de cada produtor que deixou grão na unidade.', btn('← Silos', 'nav', 'graos/silos', 'secondary') + btn('Tarifas', 'gr-tarifas', '', 'secondary')]};
  const [tit, sub, acoes] = topos[aba];
  const topo = head(tit, sub, acoes) + fluxoGraos(aba === 'terceiros' ? 'silos' : aba);
  return topo + (aba === 'moega' ? telaMoega() : aba === 'secador' ? telaSecador() : aba === 'silos' ? telaSilos() : aba === 'terceiros' ? telaTerceiros() : telaPainelGraos());
};
TITLES.graos = 'Grãos';
function telaPainelGraos() {
  const t = today(), hoje = db.romaneios.filter(r => r.date === t), sf = safrasConhecidas?.()[0];
  const safra = sf ? db.romaneios.filter(r => r.season === sf) : db.romaneios, soma = rs => rs.reduce((s, r) => s + (r.calc?.pesoFinal || 0), 0);
  const abertas = db.lotesSecagem.filter(l => l.status === 'Em andamento'), espera = cargasEsperando();
  const silos = equipDoTipo('Silo/Armazém');
  return `<section class="kpis graos-kpis">
      <article class="card kpi kpi-destaque"><div class="label">Recebido hoje</div><div class="value">${kgT(soma(hoje))}</div><div class="hint">${hoje.length} ${hoje.length === 1 ? 'carga' : 'cargas'} • ${sacas(soma(hoje))}</div>${sf ? `<span class="kpi-safra">Safra ${esc(sf)}</span>` : ''}</article>
      <article class="card kpi"><div class="label">Recebido ${sf ? 'na safra ' + esc(sf) : 'no total'}</div><div class="value">${kgT(soma(safra))}</div><div class="hint">${sacas(soma(safra))} líquidas e limpas</div></article>
      <article class="card kpi"><div class="label">Esperando secagem</div><div class="value">${kgT(espera.reduce((s, r) => s + (r.calc?.liquido || 0), 0))}</div><div class="hint">${espera.length} ${espera.length === 1 ? 'carga' : 'cargas'}</div></article>
      <article class="card kpi"><div class="label">Nos silos</div><div class="value">${kgT(silos.reduce((s, m) => s + saldoSilo(m).saldo, 0))}</div><div class="hint">${silos.length} ${silos.length === 1 ? 'silo' : 'silos'}</div></article></section>
    ${blocoAguardandoAcao()}
    <div class="section-title"><h3>Secagem agora</h3></div>${abertas.length ? abertas.map(cartaoLote).join('') : `<section class="card panel"><p class="nota" style="margin:0">Nenhuma secagem em andamento.${espera.length ? ` ${espera.length} ${espera.length === 1 ? 'carga espera' : 'cargas esperam'} o secador.` : ''}</p>${espera.length ? `<div class="btn-row" style="margin-top:10px">${btn('Iniciar secagem', 'gr-secar')}</div>` : ''}</section>`}
    <div class="section-title"><h3>Silos</h3><button data-act="nav" data-id="graos/silos">Ver silos</button></div>${silos.length ? `<section class="silos-grade">${silos.map(cartaoSilo).join('')}</section>` : semEquip('Silo/Armazém')}`;
}
// “Aguardando ação” (padrão das prévias): o que precisa de alguém agora na unidade de grãos, do mais urgente ao menos
function acoesGraos() {
  const l = [], hora = (d, t) => d === today() ? (t || '') : fmtDate(d || today()).slice(0, 5);
  noPatio().forEach(p => l.push({nivel: 1, ic: 'graos/moega', tit: `Caminhão ${p.placa || ''}`.trim(), sub: 'No pátio aguardando a pesagem de saída (tara)', quando: hora(p.date, p.time), rota: 'graos/moega'}));
  const esp = cargasEsperando(); if (esp.length) l.push({nivel: 1, ic: 'graos/secador', tit: `${esp.length} ${esp.length === 1 ? 'carga espera' : 'cargas esperam'} o secador`, sub: `${kgT(esp.reduce((a, r) => a + (r.calc?.liquido || 0), 0))} úmidas na moega`, quando: '', rota: 'graos/secador'});
  db.lotesSecagem.filter(x => x.status === 'Em andamento').forEach(x => {
    const ult = (x.leituras || []).at(-1), fora = ult?.aval?.find(a => a.status === 'FORA_DO_PADRAO'), sem = ult ? horasEntre(ult.em, agoraISO()) : horasEntre(x.inicio, agoraISO());
    if (fora) l.push({nivel: 0, ic: 'graos/secador', tit: nomeEquip(x.secadorId), sub: 'Temperatura fora da referência', quando: ult?.em ? hhmmISO(ult.em) : '', rota: 'graos/lote/' + x.id});
    else if (sem > 2) l.push({nivel: 1, ic: 'graos/secador', tit: nomeEquip(x.secadorId), sub: `Sem leitura há ${um1(sem)} h`, quando: '', rota: 'graos/lote/' + x.id});
  });
  equipDoTipo('Silo/Armazém').forEach(m => {
    const sd = saldoSilo(m), tm = termometriaSilo(m.id);
    if (sd.ocupacao != null && sd.ocupacao >= 90) l.push({nivel: sd.ocupacao > 100 ? 0 : 1, ic: 'graos/silos', tit: m.name, sub: sd.ocupacao > 100 ? 'Acima da capacidade' : `Atingiu ${n0(sd.ocupacao)}% da capacidade`, quando: '', rota: 'graos/silos'});
    if (tm?.subindo.length) l.push({nivel: 0, ic: 'graos/silos', tit: m.name, sub: `Temperatura subindo: ${tm.subindo.map(c => `cabo ${c.cabo} +${n1(c.dif)} °C`).join(', ')}`, quando: tm.ult?.time || '', rota: 'graos/silos'});
  });
  if (typeof pmSituacao === 'function') equipDoTipo('Secador').concat(equipDoTipo('Moega'), equipDoTipo('Silo/Armazém')).forEach(m => (m.plano || []).forEach(t => {
    const st = pmSituacao(m, t); if (st.nivel === 'vencida' && !st.aberta) l.push({nivel: 1, ic: 'maquinas', tit: m.name, sub: `Manutenção vencida: ${t.nome}`, quando: '', rota: m.type === 'Moega' ? 'graos/moega' : m.type === 'Secador' ? 'graos/secador' : 'graos/silos'});
  }));
  return l.sort((a, b) => a.nivel - b.nivel);
}
const hhmmISO = iso => { const d = new Date(iso); return isNaN(d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
function blocoAguardandoAcao() {
  const l = acoesGraos();
  return `<section class="card panel acao-lista"><div class="section-title" style="margin:0 0 6px"><h3>Aguardando ação</h3>${l.length ? `<small class="nota">${l.length} ${l.length === 1 ? 'item' : 'itens'}</small>` : ''}</div>
    ${l.length ? l.slice(0, 8).map(x => `<button type="button" class="acao-item ${x.nivel === 0 ? 'urgente' : ''}" data-act="nav" data-id="${esc(x.rota)}"><span class="acao-ic">${window.iconeMenu ? window.iconeMenu(x.ic, 34) : ''}</span><span class="acao-txt"><b>${esc(x.tit)}</b><small>${esc(x.sub)}</small></span>${x.quando ? `<small class="acao-hora">${esc(x.quando)}</small>` : ''}<span class="acao-seta" aria-hidden="true">›</span></button>`).join('')
      : '<p class="nota" style="margin:0">✓ Nada esperando: pátio, secador e silos em dia.</p>'}</section>`;
}
function cartaoLote(l) {
  const c = calcSecagem(l), ult = (l.leituras || []).at(-1), fora = ult?.aval?.find(a => a.status === 'FORA_DO_PADRAO');
  const semLeitura = ult ? horasEntre(ult.em, agoraISO()) : horasEntre(l.inicio, agoraISO());
  return `<section class="card panel lote-card clickable" data-act="nav" data-id="graos/lote/${esc(l.id)}"><div class="lote-topo"><strong>${esc(nomeEquip(l.secadorId))} — ${esc(nomeProd(l.produto, l.produtoNome))}</strong><span class="chip ${fora ? 'sit-red' : semLeitura > 2 ? 'sit-orange' : 'sit-green'}">${fora ? 'Temperatura acima da referência' : semLeitura > 2 ? `Sem leitura há ${um1(semLeitura)} h` : 'Em andamento'}</span></div>
    <div class="lote-nums"><span><small>Carga</small><b>${kgT(c.mi)}</b></span><span><small>Umidade</small><b>${n1(c.ui)}% → ${c.uf != null ? n1(c.uf) + '%' : '—'}</b></span><span><small>Tempo</small><b>${um1(c.horas)} h</b></span><span><small>Previsão</small><b>${c.previsao?.chegou ? 'chegou à meta' : c.previsao?.fim ? `~${String(c.previsao.fim.getHours()).padStart(2, '0')}:${String(c.previsao.fim.getMinutes()).padStart(2, '0')} (${um1(c.previsao.faltamH)} h)` : '—'}</b></span><span><small>Última massa</small><b>${ult?.tMassa !== '' && ult?.tMassa != null ? n0(ult.tMassa) + ' °C' : '—'}</b></span></div></section>`;
}
function cartaoSilo(s) {
  const sd = saldoSilo(s), tm = termometriaSilo(s.id), aer = tm?.media != null ? horasAerar(tm.media) : null;
  return `<article class="card panel silo-card"><div class="lote-topo"><strong>${esc(s.name)}</strong>${tm?.subindo.length ? `<span class="chip sit-orange">Cabo subindo</span>` : ''}</div>
    <div class="silo-barra"><span style="width:${Math.min(100, sd.ocupacao ?? 0)}%" class="${(sd.ocupacao ?? 0) >= 95 ? 'cheio' : ''}"></span></div>
    <div class="lote-nums"><span><small>Saldo</small><b>${kgT(sd.saldo)}</b></span><span><small>Ocupação</small><b>${sd.ocupacao != null ? n0(sd.ocupacao) + '%' : `<button class="link" data-act="gr-cap" data-id="${esc(s.id)}">informar capacidade</button>`}</b></span><span><small>Umidade média</small><b>${sd.uMedia != null ? n1(sd.uMedia) + '%' : '—'}</b></span><span><small>Grãos</small><b>${tm?.media != null ? `${n1(tm.media)} °C (máx. ${n0(tm.max)})` : '—'}</b></span></div>
    ${tm ? `<p class="nota" style="margin:6px 0 0">Termometria ${fmtDate(tm.ult.date)} ${esc(tm.ult.time || '')}${tm.subindo.length ? ` • <b class="txt-red">${tm.subindo.map(c => `cabo ${c.cabo} +${n1(c.dif)} °C`).join(', ')}</b>` : ''}${aer ? (aer.length ? ` • Boas horas para aerar: ${aer.slice(0, 3).map(fmtFaixa).join(', ')}` : ' • Sem horas boas para aerar nas próximas 36 h') : ''}</p>` : ''}
    ${expurgoAtivo(s.id) ? `<p class="nota txt-red" style="margin:6px 0 0"><b>Em expurgo</b> (${esc(expurgoAtivo(s.id).produto)}) até ${fmtDH(expurgoAtivo(s.id).fimExposicao)} — não abrir nem movimentar. <button class="link" data-act="gr-expurgo-fim" data-id="${esc(expurgoAtivo(s.id).id)}">Liberar agora</button></p>` : ''}
    ${(() => { const iv = ultimoInventario(s.id); return iv ? `<p class="nota" style="margin:6px 0 0">Inventário ${fmtDate(iv.date)}: medido ${kgT(iv.medidoKg)}, sistema ${kgT(iv.sistemaKg)} → ${iv.difKg >= 0 ? '+' : '−'}${kgT(Math.abs(iv.difKg))} (${num(iv.difPct, 2)}%)</p>` : ''; })()}
    ${tm?.ult?.insetos && tm.ult.insetos !== 'nao' ? `<p class="nota txt-red" style="margin:6px 0 0">Insetos vivos (${tm.ult.insetos === 'muitos' ? 'muitos' : 'poucos'}${tm.ult.especie ? ': ' + esc(tm.ult.especie) : ''}) na última vistoria — avalie expurgo com o agrônomo.</p>` : ''}
    <div class="row-actions" style="justify-content:flex-start;margin-top:8px">${mini('Termometria', 'gr-termo', s.id)}${mini('Saída', 'gr-saida', s.id)}${mini('Inventário', 'gr-inventario', s.id)}${mini('Expurgo', 'gr-expurgo', s.id)}${mini('Movimentos', 'gr-movs', s.id)}</div></article>`;
}
function telaMoega() {
  return blocoPatio() + (typeof blocoCaminhoes === 'function' ? blocoCaminhoes() : '') + blocoMedidores() + telaMoegaLista() + blocoExcluidos();
}
function telaMoegaLista() {
  const lista = db.romaneios.slice().sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')));
  return lista.length ? `<section class="card panel"><div class="tbl-wrap"><table class="tbl tbl-moega"><thead><tr><th>Carga</th><th>Origem e destino</th><th class="num">Líquido</th><th class="num">Amostra e desconto</th><th class="num">Final</th><th>Tipo</th></tr></thead><tbody>
    ${lista.map(r => `<tr class="clickable" data-act="nav" data-id="graos/romaneio/${esc(r.id)}"><td><b>Nº ${r.numero}</b>${(r.historico || []).some(h => h.mudancas) ? ' <span class="chip sit-orange" title="Romaneio alterado depois de registrado">alterado</span>' : ''}<br><small class="nota">${fmtDate(r.date).slice(0, 5)} ${esc(r.time || '')}</small></td><td>${esc(r.dono === 'terceiro' ? 'Terceiro: ' + r.depositante : fieldName(r.fieldId) || 'Sem talhão')} • ${esc(nomeProd(r.produto, r.produtoNome))}<br><small class="nota">${esc([r.placa, '→ ' + nomeEquip(r.destinoId)].filter(Boolean).join(' '))}</small></td>
      <td class="num">${n0(r.calc?.liquido)} kg</td><td class="num">${n1(r.umidade)}%${r.impureza !== '' && r.impureza != null ? ' • ' + n1(r.impureza) + '%' : ''}<br><small class="nota">− ${n0(r.calc?.descontoKg)} kg (${num(r.calc?.descontoPct, 2)}%)</small></td>
      <td class="num"><b>${n0(r.calc?.pesoFinal)} kg</b><br><small class="nota">${sacas(r.calc?.pesoFinal)}</small></td>
      <td>${r.classif?.resultado?.enquadramento ? `<span class="chip sit-${/Fora|Desclass/.test(r.classif.resultado.enquadramento) ? 'red' : 'green'}">${esc(r.classif.resultado.enquadramento)}</span>` : '<small class="nota">—</small>'}</td></tr>`).join('')}
    </tbody></table></div><p class="nota">Toque na carga para ver o comprovante, classificar, editar ou excluir. Desconto por balanço de massa sobre o padrão do contrato: o grão seco e limpo se conserva, desconta-se só o excesso de água e impureza. Cada romaneio com talhão vira colheita em Produção.</p></section>`
    : `<section class="card">${empty('Nenhuma carga recebida', 'Registre a pesagem, a amostra e o destino de cada caminhão.', {act: 'gr-carga', label: '+ Chegou carga'})}</section>`;
}
// Cartão de comando de cada secador: o que está acontecendo agora e o próximo passo, com o botão certo em destaque
const INTERVALO_LEITURA_MIN = 60;
function painelSecador(m) {
  const l = db.lotesSecagem.find(x => x.secadorId === m.id && x.status === 'Em andamento'), u = ultimaLimpeza(m.id), dl = u ? diasEntreAuto(u.date, today()) : null;
  const rodape = `<div class="sec-rodape"><span class="${dl == null || dl > DIAS_LIMPEZA ? 'txt-laranja' : ''}">Limpeza: ${u ? `há ${dl} ${dl === 1 ? 'dia' : 'dias'}` : 'nenhuma registrada'}</span>${mini('Registrar limpeza', 'gr-limpeza', m.id)}${mini('Sensores', 'gr-sensores', m.id)}</div>`;
  if (!l) {
    const esp = cargasEsperando(m.id), kg = esp.reduce((a, r) => a + (r.calc?.liquido || 0), 0);
    return `<section class="card panel sec-painel parado"><div class="sec-topo"><strong>${esc(m.name)}</strong><span class="chip sit-gray">Parado</span></div>
      <p class="sec-estado">${esp.length ? `<b>${esp.length} ${esp.length === 1 ? 'carga' : 'cargas'} da moega esperando</b> — ${kgT(kg)}` : 'Nenhuma carga da moega esperando.'}</p>
      <div class="sec-acoes">${btn('Iniciar secagem', 'gr-secar', m.id, esp.length ? 'primary' : 'secondary')}</div>${rodape}</section>`;
  }
  const c = calcSecagem(l), ls = l.leituras || [], ult = ls.at(-1), uU = [...ls].reverse().find(x => numOuU(x.umidade) != null);
  const fora = ult?.aval?.find(a => a.status === 'FORA_DO_PADRAO'), desde = ult ? ult.em : l.inicio, minSem = Math.round(horasEntre(desde, agoraISO()) * 60);
  const prox = new Date(new Date(desde).getTime() + INTERVALO_LEITURA_MIN * 60000), proxTxt = `${String(prox.getHours()).padStart(2, '0')}:${String(prox.getMinutes()).padStart(2, '0')}`;
  const atrasada = minSem > INTERVALO_LEITURA_MIN + 10, chegou = c.previsao?.chegou;
  const chip = fora ? `<span class="chip sit-red">${fora.ponto === 'massa_graos' ? 'Massa' : 'Ar'} acima de ${n0(fora.limite)} °C</span>` : chegou ? '<span class="chip sit-green">Chegou à umidade final</span>' : atrasada ? `<span class="chip sit-orange">Leitura atrasada</span>` : '<span class="chip sit-green">Secando</span>';
  const proximo = chegou ? 'Confira a amostra e finalize a secagem.' : atrasada ? `Faça a leitura agora — a última foi há ${minSem >= 60 ? Math.floor(minSem / 60) + ' h ' + (minSem % 60) + ' min' : minSem + ' min'}.` : `Próxima leitura às ${proxTxt}.`;
  return `<section class="card panel sec-painel ${fora ? 'alerta' : ''}"><div class="sec-topo"><strong>${esc(m.name)} — secando ${esc(nomeProd(l.produto, l.produtoNome).toLowerCase())}</strong>${chip}</div>
    <div class="lote-nums"><span><small>Umidade</small><b>${n1(c.ui)}% → ${uU ? n1(uU.umidade) + '%' : '—'}</b><small>meta ${numOuU(l.umidadeMeta) != null ? n1(l.umidadeMeta) + '%' : '—'}</small></span>
      <span><small>Massa</small><b class="${fora?.ponto === 'massa_graos' ? 'txt-red' : ''}">${numOuU(ult?.tMassa) != null ? n0(ult.tMassa) + ' °C' : '—'}</b><small>${ult?.pontoQuente ? 'ponto ' + esc(ult.pontoQuente) : ult?.massaManual ? 'termômetro' : ''}</small></span>
      <span><small>Tempo</small><b>${um1(c.horas)} h</b><small>${kgT(c.mi)}</small></span>
      <span><small>Termina</small><b>${chegou ? 'agora' : c.previsao?.fim ? '~' + String(c.previsao.fim.getHours()).padStart(2, '0') + ':' + String(c.previsao.fim.getMinutes()).padStart(2, '0') : '—'}</b><small>${c.previsao?.fim && !chegou ? 'pelo ritmo atual' : ''}</small></span></div>
    <p class="sec-estado ${atrasada || fora ? 'atencao' : ''}">${esc(proximo)}${fora ? ' ' + esc(fora.acao || '') : ''}</p>
    <div class="sec-acoes">${btn('+ Leitura', 'gr-leitura', l.id, chegou ? 'secondary' : 'primary')}${btn('Finalizar', 'gr-finalizar', l.id, chegou ? 'primary' : 'secondary')}${btn('Planilha', 'nav', 'graos/lote/' + l.id, 'secondary')}</div>${rodape}</section>`;
}
function telaSecador() {
  const sec = equipDoTipo('Secador'); if (!sec.length) return semEquip('Secador');
  const abertas = db.lotesSecagem.filter(l => l.status === 'Em andamento'), feitas = db.lotesSecagem.filter(l => l.status === 'Concluída').sort((a, b) => (b.fim || '').localeCompare(a.fim || ''));
  const espera = cargasEsperando();
  const tot = feitas.reduce((a, l) => { const c = calcSecagem(l); a.mf += c.mf || 0; a.agua += c.agua || 0; a.h += c.horas; a.custo += c.custo || 0; return a; }, {mf: 0, agua: 0, h: 0, custo: 0});
  return `${sec.map(painelSecador).join('')}<div class="btn-row" style="margin:0 0 6px">${btn('+ Secador', 'gr-novo-secador', '', 'secondary')}</div>
    <p class="nota">Pó, palha e grãos acumulados no secador são a principal causa de incêndio: o sistema lembra a limpeza a cada ${DIAS_LIMPEZA} dias de uso (siga o manual do fabricante).</p>
    ${feitas.length ? `<details class="secagens-feitas"><summary><b>Secagens concluídas (${feitas.length})</b> <small class="nota">totais, rendimento e custo</small></summary><section class="kpis"><article class="card kpi"><div class="label">Grão seco</div><div class="value">${kgT(tot.mf)}</div><div class="hint">${sacas(tot.mf)}</div></article><article class="card kpi"><div class="label">Água retirada</div><div class="value">${kgT(tot.agua)}</div></article><article class="card kpi"><div class="label">Rendimento médio</div><div class="value">${tot.h ? n1(feitas.reduce((s, l) => s + (Number(l.massaEntradaKg) || 0), 0) / 1000 / tot.h) + ' t/h' : '—'}</div></article><article class="card kpi"><div class="label">Custo de combustível</div><div class="value">${tot.custo ? 'R$ ' + num(tot.custo / (tot.mf / (typeof KG_SACA_GRAO !== 'undefined' ? KG_SACA_GRAO : 60)), 2) + '/sc' : '—'}</div><div class="hint">${tot.custo ? 'R$ ' + n0(tot.custo) + ' no total' : 'informe o preço ao finalizar'}</div></article></section>
    <section class="card panel"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Fim</th><th>Secador / produto</th><th class="num">Entrada</th><th class="num">Umidade</th><th class="num">Saída</th><th class="num">Horas</th><th class="num">t/h</th><th class="num">Combustível</th><th class="num">R$/sc</th></tr></thead><tbody>
      ${feitas.map(l => { const c = calcSecagem(l); return `<tr class="clickable" data-act="nav" data-id="graos/lote/${esc(l.id)}"><td>${fmtDH(l.fim)}</td><td>${esc(nomeEquip(l.secadorId))}<br><small class="nota">${esc(nomeProd(l.produto, l.produtoNome))}</small></td><td class="num">${kgT(c.mi)}</td><td class="num">${n1(c.ui)} → ${n1(c.uf)}%</td><td class="num">${c.mf ? kgT(c.mf) : '—'}</td><td class="num">${um1(c.horas)}</td><td class="num">${c.tph ? n1(c.tph) : '—'}</td><td class="num">${c.combPorT ? num(c.combPorT, 2) + ' ' + unComb(l.combustivel?.tipo) + '/t' : '—'}</td><td class="num">${c.custoSc ? num(c.custoSc, 2) : '—'}</td></tr>`; }).join('')}
    </tbody></table></div></section></details>` : !abertas.length && !espera.length ? `<section class="card">${empty('Nenhuma secagem registrada', 'Inicie a secagem com as cargas da moega e registre a leitura de hora em hora.', {act: 'gr-secar', label: 'Iniciar secagem'})}</section>` : ''}`;
}
function telaLote(id) {
  const l = find('lotesSecagem', id); if (!l) return empty('Secagem não encontrada', '', {act: 'nav', id: 'graos/secador', label: 'Voltar'});
  const c = calcSecagem(l), aberta = l.status === 'Em andamento', roms = (l.romaneioIds || []).map(r => find('romaneios', r)).filter(Boolean);
  const pontosMassa = (l.leituras || []).filter(x => x.tMassa !== '' && x.tMassa != null);
  const lim = (l.leituras || []).flatMap(x => x.aval || []).find(a => a.ponto === 'massa_graos' && a.limite != null)?.limite;
  return head(`Secagem — ${nomeEquip(l.secadorId)}`, `${nomeProd(l.produto, l.produtoNome)} • ${(DESTINOS_GRAO.find(d => d[0] === l.destino) || [, l.destino])[1]} • início ${fmtDH(l.inicio)}${l.fim ? ' • fim ' + fmtDH(l.fim) : ''}`,
    btn('← Secador', 'nav', 'graos/secador', 'secondary') + (aberta ? btn('+ Leitura', 'gr-leitura', l.id) + btn('Finalizar', 'gr-finalizar', l.id, 'secondary') + btn('Corrigir dados', 'gr-lote-editar', l.id, 'secondary') : '') + `<button class="danger" data-act="gr-lote-del" data-id="${esc(l.id)}">Excluir</button>`) +
    `<section class="kpis"><article class="card kpi"><div class="label">Carga</div><div class="value">${kgT(c.mi)}</div><div class="hint">${roms.length ? roms.length + ' ' + (roms.length === 1 ? 'carga da moega' : 'cargas da moega') : 'informada'}</div></article>
      <article class="card kpi"><div class="label">Umidade</div><div class="value">${n1(c.ui)}% → ${c.uf != null ? n1(c.uf) + '%' : '—'}</div><div class="hint">${c.pontos != null ? n1(c.pontos) + ' pontos' + (c.ppH ? ` • ${num(c.ppH, 2)} pontos/h` : '') : 'sem umidade de saída ainda'}</div></article>
      <article class="card kpi"><div class="label">Grão seco ${aberta ? '(previsão)' : ''}</div><div class="value">${c.mf ? kgT(c.mf) : '—'}</div><div class="hint">${c.agua ? `água retirada ${kgT(c.agua)} • ${sacas(c.mf)}` : ''}</div></article>
      <article class="card kpi"><div class="label">Rendimento${aberta ? ' até agora' : ''}</div><div class="value">${c.tph ? n1(c.tph) + ' t/h' : '—'}</div><div class="hint">${um1(c.horas)} h${c.custoSc ? ` • R$ ${num(c.custoSc, 2)}/sc${c.energia ? ' (com energia)' : ''}` : ''}${c.combPorT ? ` • ${num(c.combPorT, 2)} ${unComb(l.combustivel?.tipo)}/t` : ''}</div></article></section>
    ${aberta && c.previsao ? `<section class="card panel previsao-secagem ${c.previsao.chegou ? 'ok' : ''}">${c.previsao.chegou ? `<strong>Chegou à umidade desejada (${n1(c.previsao.meta)}%).</strong> Confira a amostra e finalize a secagem.` : `<strong>Previsão de término: ~${String(c.previsao.fim.getHours()).padStart(2, '0')}:${String(c.previsao.fim.getMinutes()).padStart(2, '0')}</strong> (em ${um1(c.previsao.faltamH)} h) para chegar a ${n1(c.previsao.meta)}%, no ritmo atual de ${num(c.previsao.ritmo, 2)} pontos/h.`}</section>` : aberta && numOuU(l.umidadeMeta) != null ? `<section class="card panel"><p class="nota" style="margin:0">Registre a umidade na saída em duas leituras para o app prever quando chega a ${n1(l.umidadeMeta)}%.</p></section>` : ''}
    ${l.avalSaida ? `<section class="card panel"><span class="chip ${l.avalSaida.status === 'OK' ? 'sit-green' : l.avalSaida.status === 'ATENCAO' ? 'sit-orange' : l.avalSaida.status === 'FORA_DO_PADRAO' ? 'sit-red' : 'sit-gray'}">Umidade final: ${esc(STATUS_INFO?.[l.avalSaida.status]?.rotulo || l.avalSaida.status)}</span> <span class="nota">${esc(l.avalSaida.acao || '')}${l.avalSaida.regra ? ` (${esc(l.avalSaida.regra)})` : ''}</span>${l.avalSaida.status === 'SEM_REFERENCIA' && typeof botaoInserirNorma === 'function' ? ' ' + botaoInserirNorma(ctxNormaGrao(l, 'pos_secagem', 'amostra', 'umidade_graos', l.umidadeSaida), 'lote:' + l.id) : ''}</section>` : ''}
    ${pontosMassa.length > 1 ? `<section class="card panel"><h3>Temperatura da massa</h3>${graficoMassa(pontosMassa, lim)}</section>` : ''}
    <div class="section-title"><h3>Planilha de secagem (${(l.leituras || []).length})</h3>${aberta ? `<button data-act="gr-leitura" data-id="${esc(l.id)}">+ Leitura</button>` : ''}</div>
    <section class="card panel">${(l.leituras || []).length ? planilhaSecagem(l) : `<p class="nota" style="margin:0">De hora em hora, copie os números dos visores do secador (ar quente e pontos P1, P2…) e a umidade da saída. O sistema guarda tudo, pega o ponto mais quente da massa e compara com a referência do produto.</p>`}</section>
    ${roms.length ? `<div class="section-title"><h3>Cargas da moega</h3></div><section class="card panel"><table class="tbl"><tbody>${roms.map(r => `<tr><td>Nº ${r.numero} • ${fmtDate(r.date)}</td><td>${esc(fieldName(r.fieldId) || 'Terceiros')}</td><td class="num">${n0(r.calc?.liquido)} kg a ${n1(r.umidade)}%</td></tr>`).join('')}</tbody></table></section>` : ''}`;
}
function planilhaSecagem(l) {
  const ls = l.leituras || [], sc = sensoresSecador(l.secadorId);
  const ids = sc.pontos.map(p => p.id).filter(id => ls.some(x => x.pontos?.[id] != null)), rot = id => sc.pontos.find(p => p.id === id);
  const temp = v => v !== '' && v != null ? n0(v) + ' °C' : '—';
  return `<div class="tbl-wrap"><table class="tbl tbl-leituras"><thead><tr><th>Hora</th><th class="num">Ar quente</th>${ids.map(id => `<th class="num" title="${esc(rot(id)?.local || '')}">${id}${rot(id)?.tipo === 'ar' ? ' (ar)' : ''}</th>`).join('')}<th class="num">Massa máx.</th><th class="num">Umidade</th><th>Situação</th><th></th></tr></thead><tbody>
    ${ls.map((x, i) => { const f = x.aval?.find(a => a.status === 'FORA_DO_PADRAO'), am = x.aval?.find(a => a.ponto === 'massa_graos');
      const sit = f ? `<span class="chip sit-red">${f.ponto === 'massa_graos' ? 'Massa' : 'Ar'} acima de ${n0(f.limite)} °C${f.ponto === 'massa_graos' && x.pontoQuente ? ' (' + esc(x.pontoQuente) + ')' : ''}</span>` : am?.status === 'OK' ? `<span class="chip sit-green">Dentro do limite${x.massaManual ? ' (termômetro)' : ''}</span>` : numOuU(x.tMassa) == null && sc.ativos.some(p => p.tipo === 'massa') ? '<span class="chip sit-orange">Massa não medida</span>' : x.aval?.length ? '<span class="chip sit-gray">Sem limite para este uso</span>' : '<small class="nota">—</small>';
      return `<tr><td>${esc(x.em.slice(11, 16))}<br><small class="nota">${fmtDate(x.em.slice(0, 10))}</small></td><td class="num">${temp(x.tAr)}</td>${ids.map(id => `<td class="num ${f?.ponto === 'massa_graos' && x.pontoQuente === id ? 'txt-red' : ''}">${temp(x.pontos?.[id])}</td>`).join('')}<td class="num ${f?.ponto === 'massa_graos' ? 'txt-red' : ''}"><b>${temp(x.tMassa)}</b></td><td class="num">${x.umidade !== '' && x.umidade != null ? n1(x.umidade) + '%' : '—'}</td><td>${sit}</td><td><button class="link" data-act="gr-leit-del" data-id="${esc(l.id)}|${i}" title="Excluir esta leitura" aria-label="Excluir leitura das ${esc(x.em.slice(11, 16))}">Excluir</button></td></tr>`; }).join('')}
    </tbody></table></div>${ids.some(id => rot(id)?.local) ? `<p class="nota" style="margin:6px 0 0">${ids.filter(id => rot(id)?.local).map(id => `${id}: ${esc(rot(id).local)}`).join(' • ')}</p>` : ''}`;
}
function graficoMassa(pts, lim) {
  const vs = pts.map(p => Number(p.tMassa)), max = Math.max(...vs, lim || 0) + 5, min = Math.max(0, Math.min(...vs) - 5), W = 600, H = 160;
  const x = i => 30 + i / Math.max(1, pts.length - 1) * (W - 40), y = v => H - 20 - (v - min) / (max - min) * (H - 30);
  return `<svg class="massa-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Temperatura da massa de grãos ao longo da secagem">${lim ? `<line class="massa-lim" x1="30" x2="${W - 10}" y1="${y(lim).toFixed(1)}" y2="${y(lim).toFixed(1)}"/><text class="massa-rot" x="${W - 12}" y="${(y(lim) - 5).toFixed(1)}" text-anchor="end">limite ${n0(lim)} °C</text>` : ''}
    <polyline class="massa-linha" points="${vs.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/>${vs.map((v, i) => `<circle class="${lim && v > lim ? 'massa-fora' : 'massa-pt'}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="4"><title>${esc(pts[i].em.slice(11, 16))}: ${n0(v)} °C</title></circle>`).join('')}
    ${pts.map((p, i) => i % Math.ceil(pts.length / 8) === 0 ? `<text class="massa-rot" x="${x(i).toFixed(1)}" y="${H - 4}" text-anchor="middle">${esc(p.em.slice(11, 16))}</text>` : '').join('')}</svg>`;
}
function telaSilos() {
  const silos = equipDoTipo('Silo/Armazém'); if (!silos.length) return semEquip('Silo/Armazém');
  return `<div class="btn-row" style="margin:0 0 8px">${btn('+ Silo', 'gr-novo-silo', '', 'secondary')}</div><section class="silos-grade">${silos.map(cartaoSilo).join('')}</section><p class="nota">Saldo = cargas recebidas direto + grão seco que saiu do secador + transferências − saídas. Aeração: o ar deve estar pelo menos 5 °C abaixo da temperatura dos grãos (Embrapa Milho e Sorgo, Circular Técnica 55). Cabo que sobe ${SUBIDA_CABO} °C ou mais entre leituras é marcado para verificação (critério do app).</p>`;
}
function movimentosDialog(siloId) {
  const s = find('machines', siloId); if (!s) return;
  const {ent, sai} = movimentosSilo(siloId), linhas = [...ent.map(x => ({...x, sinal: 1})), ...sai.map(x => ({...x, sinal: -1}))].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const org = origemSilo(siloId);
  dialog.innerHTML = `<h3>Movimentos — ${esc(s.name)}</h3>${org.length ? `<p class="nota"><b>Origem do grão que entrou:</b> ${org.map(o => `${esc(o.nome)} ${n0(o.pct)}%`).join(' • ')}</p>` : ''}<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Data</th><th>Movimento</th><th class="num">kg</th><th></th></tr></thead><tbody>${linhas.map(x => `<tr><td>${fmtDate(x.date)}</td><td>${esc(x.tipo)}<br><small class="nota">${esc(x.ref || '')}</small></td><td class="num ${x.sinal < 0 ? 'txt-red' : ''}">${x.sinal < 0 ? '−' : '+'} ${n0(x.kg)}</td><td>${x.id ? mini('Excluir', 'gr-mov-del', x.id, 'del') : ''}</td></tr>`).join('') || '<tr><td colspan="4">Sem movimentos.</td></tr>'}</tbody></table></div><div class="actions"><button class="secondary" data-close>Fechar</button></div>`;
  $('[data-close]', dialog).onclick = closeModal; modal.classList.add('open');
}

Object.assign(ACTIONS, {
  // gr-carga: o formulário simples da moega; gr-romaneio e gr-chegada, os dois completos de antes (continuam para a bateria de testes)
  'gr-carga': cargaForm, 'gr-romaneio': () => romaneioForm(), 'gr-chegada': chegadaForm, 'gr-tara': fecharPesagem, 'gr-amostra': amostraForm, 'gr-patio-del': excluirPesagem, 'gr-rom-edit': id => romaneioForm(find('romaneios', id)), 'gr-rom-del': excluirRomaneio,
  'gr-secar': id => iniciarSecagemForm(id), 'gr-leitura': leituraForm, 'gr-finalizar': finalizarSecagemForm,
  'gr-lote-del': id => confirmDialog('Excluir esta secagem? As cargas voltam para “esperando secagem” e o grão seco sai do silo.', () => { remove('lotesSecagem', id); go('graos/secador'); }),
  'gr-saida': id => saidaSiloForm(id), 'gr-termo': termometriaForm, 'gr-cap': capacidadeForm, 'gr-movs': movimentosDialog,
  'gr-mov-del': excluirMovSilo, 'gr-classif': classificacaoForm, 'gr-tarifas': tarifasForm, 'gr-expurgo': expurgoForm, 'gr-limpeza': limpezaForm, 'gr-sensores': sensoresForm, 'gr-lote-editar': editarLoteForm,
  'gr-leit-del': ref => { const [lid, i] = String(ref).split('|'), l = find('lotesSecagem', lid), x = l?.leituras?.[Number(i)]; if (!x) return;
    confirmDialog(`Excluir a leitura das ${x.em.slice(11, 16)} de ${fmtDate(x.em.slice(0, 10))}?`, () => { l.leituras.splice(Number(i), 1); save(); showToast('Leitura excluída'); render(); }); }, 'gr-novo-secador': novoSecadorForm, 'gr-novo-silo': novoSiloForm, 'gr-inventario': inventarioForm, 'gr-medidor': medidorForm, 'gr-inmetro': inmetroForm,
  'gr-expurgo-fim': id => { const e = find('checklistsGraos', id); if (!e) return; e.liberadoEm = agoraISO(); save(); showToast('Silo liberado do expurgo'); render(); }
});
if (typeof NV_ROTA_TELA === 'object') NV_ROTA_TELA.graos = 'secagem';

// ---------- Avisos na tela inicial ----------
const alertasSemGraos = alerts;
alerts = function () {
  const lista = alertasSemGraos(), pode = typeof nvPodeRota !== 'function' || nvPodeRota('graos');
  if (!pode) return lista;
  db.lotesSecagem.filter(l => l.status === 'Em andamento').forEach(l => {
    const ult = (l.leituras || []).at(-1), fora = ult?.aval?.find(a => a.status === 'FORA_DO_PADRAO'), h = horasEntre(ult?.em || l.inicio, agoraISO());
    if (fora) lista.unshift({color: 'red', icon: '♨', title: `Secador acima da referência: ${nomeEquip(l.secadorId)}`, text: `${fora.ponto === 'massa_graos' ? 'Massa' : 'Ar'} a ${n0(fora.ponto === 'massa_graos' ? ult.tMassa : ult.tAr)} °C (limite ${n0(fora.limite)} °C). ${fora.acao}`, route: 'graos/lote/' + l.id});
    else if (h > 2) lista.push({color: 'orange', icon: '♨', title: `Secador sem leitura há ${um1(h)} h: ${nomeEquip(l.secadorId)}`, text: 'Registre temperatura e umidade de hora em hora.', route: 'graos/lote/' + l.id});
  });
  const esp = cargasEsperando(); if (esp.length && !db.lotesSecagem.some(l => l.status === 'Em andamento')) lista.push({color: 'blue', icon: '♨', title: `${esp.length} ${esp.length === 1 ? 'carga esperando' : 'cargas esperando'} secagem`, text: `${kgT(esp.reduce((s, r) => s + (r.calc?.liquido || 0), 0))} na moega.`, route: 'graos/secador'});
  equipDoTipo('Silo/Armazém').forEach(s => {
    const sd = saldoSilo(s), tm = termometriaSilo(s.id);
    if (sd.ocupacao != null && sd.ocupacao >= 95) lista.push({color: 'orange', icon: '□', title: `Silo quase cheio: ${s.name}`, text: `${n0(sd.ocupacao)}% (${kgT(sd.saldo)} de ${kgT(sd.cap)}).`, route: 'graos/silos'});
    if (tm?.subindo.length) lista.push({color: 'orange', icon: '!', title: `Temperatura subindo no ${s.name}`, text: `${tm.subindo.map(c => `cabo ${c.cabo}: +${n1(c.dif)} °C`).join(', ')} desde a leitura anterior. Verifique e considere aerar.`, route: 'graos/silos'});
  });
  return lista;
};

// Leituras avulsas (tela antiga): com as abas do módulo, para não perder o caminho
const secagemSemAbas = VIEWS.secagem, secagemAfter = VIEWS.secagem.after;
VIEWS.secagem = arg => { const html = secagemSemAbas(arg); if (arg) return html; const i = html.indexOf('</section>') + 10; return html.slice(0, i) + abasGraos('leituras').replace('<button data-act="nav" data-id="secagem">', '<button class="active" data-act="nav" data-id="secagem">') + html.slice(i); };
VIEWS.secagem.after = secagemAfter;


// ---------- Classificação completa da carga (tabela oficial do produto) ----------
function classificacaoForm(id) {
  const r = find('romaneios', id); if (!r) return;
  if (!regrasGraos) { carregarRegrasGraos(); return showToast('Carregando as tabelas de classificação… tente de novo em instantes.'); }
  const pk = chaveProduto(r.produto, r.produtoNome);
  const tabs0 = (regrasGraos.tabelasClassificacao || []).filter(t => t.produto === pk && t.statusValidacao === 'validada');
  const tabs = tabs0.filter(t => t.origem !== 'fazenda' || !tabs0.some(o => o.origem !== 'fazenda' && (o.grupo?.valor || '') === (t.grupo?.valor || '')));
  if (!tabs.length) {
    if (!podeEditarReferencias()) return showToast(`Não há norma de classificação para ${nomeProd(r.produto, r.produtoNome).toLowerCase()}. Peça ao agrônomo ou ao ADM para inserir.`, true);
    return confirmDialog(`Não há norma oficial conferida de classificação para ${nomeProd(r.produto, r.produtoNome).toLowerCase()}. Inserir a tabela usada pela fazenda (contrato, cooperativa ou recomendação técnica)? Depois o app volta para classificar esta carga.`, () => {
      normaCtx = {tipo: 'tabela', produto: pk, produtoSel: r.produto, produtoNome: r.produtoNome || '', produtoNomeExib: nomeProd(r.produto, r.produtoNome), retorno: {hash: location.hash, depois: 'classif:' + r.id}}; go('norma');
    }, 'Inserir norma');
  }
  const grupos = tabs.filter(t => t.grupo).map(t => ({value: t.grupo.valor, label: t.grupo.rotulo})), defs = [...new Map(tabs.flatMap(t => t.defeitos).map(d => [d.id, d])).values()];
  const atual = r.classif || {};
  openForm({title: `Classificação — romaneio nº ${r.numero}`, sub: `${nomeProd(r.produto, r.produtoNome)} • % em peso, como no laudo do classificador. Deixe em branco o que não foi determinado.`,
    values: {grupo: atual.grupo || (grupos.length ? 'II' : ''), ...Object.fromEntries(defs.map(d => [d.id, atual.valores?.[d.id] ?? '']))},
    fields: [...(grupos.length ? [{k: 'grupo', label: 'Grupo (uso proposto)', type: 'select', options: grupos, required: true, full: true}] : []), ...defs.map(d => ({k: d.id, label: `${d.rotulo} (%)`, type: 'number', min: 0, hint: d.ajuda || ''}))],
    submit: 'Classificar',
    onSubmit: v => {
      const valores = Object.fromEntries(defs.map(d => [d.id, numOuU(v[d.id])]).filter(([, x]) => x != null));
      if (!Object.keys(valores).length) return 'Informe pelo menos um defeito';
      const res = AV().classificarGraos({produto: pk, destino: 'comercializacao', etapa: 'recebimento', grupo: v.grupo || undefined, valores}, regrasGraos);
      r.classif = {grupo: v.grupo, valores, resultado: {status: res.status, enquadramento: res.enquadramento, motivos: res.motivos, consequencias: res.consequencias, pendencias: res.pendencias, tabelaId: res.tabelaId, grupoRotulo: res.grupoRotulo, origem: res.origem, fonte: res.fontes?.[0]?.organizacao || ''}};
      save(); showToast(res.enquadramento ? `Romaneio nº ${r.numero}: ${res.enquadramento}` : 'Classificação registrada — faltam defeitos para enquadrar em tipo');
    }});
}

// Contexto do “Inserir norma” para uma secagem (cultura, destino, etapa, ponto)
const ctxNormaGrao = (l, etapa, ponto, variavel, valor) => ({tipo: 'grao', produto: chaveProduto(l.produto, l.produtoNome), produtoSel: l.produto, produtoNome: l.produtoNome || '', produtoNomeExib: nomeProd(l.produto, l.produtoNome),
  destino: l.destino, etapa, ponto, variavel, valor: numOuU(valor) ?? null, tipoSecador: find('machines', l.secadorId)?.tipoSecador || ''});

// ---------- Comprovantes impressos ----------
// k é texto do próprio app (pode ter <b>); valores vindos do usuário são escapados por quem chama
const linhaC = (k, v) => v !== '' && v != null ? `<tr><td>${k}</td><td>${v}</td></tr>` : '';
const rotuloDefeito = (prod, id) => (regrasGraos?.tabelasClassificacao || []).filter(t => t.produto === prod || t.produto.startsWith('outro:')).flatMap(t => t.defeitos).find(d => d.id === id)?.rotulo || id.replace(/_/g, ' ');
function assinaturas(a, b) { return `<div class="insp-assinatura rom-assin"><div><span></span><small>${esc(a)}</small></div><div><span></span><small>${esc(b)}</small></div></div>`; }
function comprovanteRomaneio(id) {
  const r = find('romaneios', id); if (!r) return empty('Romaneio não encontrado', '', {act: 'nav', id: 'graos/moega', label: 'Voltar'});
  const c = r.calc || calcRomaneio(r), cl = r.classif?.resultado;
  return `<div class="no-print">${head(`Comprovante — romaneio nº ${r.numero}`, `${fmtDate(r.date)} ${r.time || ''} • ${nomeProd(r.produto, r.produtoNome)}`, btn('← Moega', 'nav', 'graos/moega', 'secondary') + btn('Classificar', 'gr-classif', r.id, 'secondary') + btn('Editar', 'gr-rom-edit', r.id, 'secondary') + `<button class="danger" data-act="gr-rom-del" data-id="${esc(r.id)}">Excluir</button>` + btn('Ticket PDF', 'gr-ticket', r.id, 'secondary') + btn('Enviar ticket', 'gr-ticket-enviar', r.id, 'secondary') + btn('Imprimir', 'af-imprimir'))}</div>
  <article class="card panel relatorio"><header class="rel-head"><div><strong>Romaneio de recebimento nº ${r.numero}</strong><br><small>${esc(db.settings.farm || '')}</small></div><small>${fmtDate(r.date)} ${esc(r.time || '')}</small></header>
    <h3>1. Carga</h3><table class="tbl"><tbody>${linhaC('Produto', esc(nomeProd(r.produto, r.produtoNome)))}${linhaC('Safra', esc(r.season || ''))}${linhaC('Dono do grão', esc(r.dono === 'terceiro' ? 'Terceiro — ' + r.depositante : 'Próprio'))}${linhaC('Talhão de origem', esc(fieldName(r.fieldId) || ''))}${linhaC('Placa', esc(r.placa || ''))}${linhaC('Motorista', esc(r.motorista || ''))}${linhaC('Descarga', 'Moega → ' + esc(nomeEquip(r.destinoId)))}${linhaC('Amostra de contraprova', esc(r.amostraRetida || ''))}</tbody></table>
    <h3>2. Pesagem</h3><table class="tbl"><tbody>${linhaC('Peso bruto', n0(r.pesoBruto) + ' kg' + (r.entrada ? ` <small class="nota">(entrada ${fmtDH(r.entrada)})</small>` : ''))}${linhaC('Tara', n0(r.tara) + ' kg' + (r.taraCadastrada ? ` <small class="nota">(tara cadastrada do caminhão, pesado vazio em ${fmtDate(r.taraCadastrada.em)})</small>` : r.saida ? ` <small class="nota">(saída ${fmtDH(r.saida)})</small>` : ''))}${linhaC('<b>Peso líquido</b>', '<b>' + n0(c.liquido) + ' kg</b>')}</tbody></table>
    <h3>3. Amostra e descontos</h3><table class="tbl"><tbody>${linhaC('Umidade', n1(r.umidade) + `% (padrão ${n1(r.umidadePadrao)}%)`)}${r.impureza !== '' && r.impureza != null ? linhaC('Impureza e matérias estranhas', n1(r.impureza) + `% (padrão ${n1(r.impurezaPadrao)}%)`) : ''}${linhaC('Método', r.metodoDesc === 'tabela' ? `Tabela: ${num(r.fatorUmid, 2)}% por ponto de umidade, ${num(r.fatorImp ?? 1, 2)}% por ponto de impureza` : 'Balanço de massa')}
      ${c.linhas.map(l => linhaC(esc('Desconto — ' + l.rotulo.toLowerCase()), `${num(l.percentual, 2)}% → − ${n0(l.descontoKg)} kg`)).join('')}${linhaC('<b>Peso final (líquido e limpo)</b>', `<b>${n0(c.pesoFinal)} kg = ${sacas(c.pesoFinal)}</b>`)}</tbody></table>
    ${cl ? `<h3>4. Classificação</h3><table class="tbl"><tbody>${linhaC('Grupo', esc(cl.grupoRotulo || ''))}${Object.entries(r.classif.valores || {}).map(([k, x]) => linhaC(esc(rotuloDefeito(r.produto, k)), num(x, 2) + '%')).join('')}${linhaC('<b>Enquadramento</b>', `<b>${esc(cl.enquadramento || 'faltam defeitos para enquadrar')}</b>`)}${(cl.consequencias || []).length ? linhaC('Observação', esc(cl.consequencias.join(' '))) : ''}</tbody></table><p class="nota">${cl.origem === 'fazenda' ? `Tabela da fazenda (${esc(cl.fonte || '')}) — não é norma oficial.` : `Tabela ${esc(cl.tabelaId || '')} (MAPA).`} A classificação oficial é feita por classificador credenciado.</p>` : ''}
    ${r.notes ? `<p><b>Observações:</b> ${esc(r.notes)}</p>` : ''}${assinaturas('Responsável pela balança / recebimento', 'Motorista' + (r.motorista ? ' — ' + r.motorista : ''))}
    ${(r.historico || []).length ? `<h3>Histórico</h3><table class="tbl"><tbody>${r.historico.map(h => `<tr><td>${fmtDH(h.em)}<br><small class="nota">${esc(h.por || '')}</small></td><td><b>${esc(h.acao)}</b>${h.motivo ? ` — ${esc(h.motivo)}` : ''}${(h.mudancas || []).map(m => `<br><small>${esc(m.campo)}: ${esc(m.antes)} → <b>${esc(m.depois)}</b></small>`).join('')}${h.finalAntes != null && h.finalDepois != null && Math.round(h.finalAntes) !== Math.round(h.finalDepois) ? `<br><small>Peso final: ${n0(h.finalAntes)} → <b>${n0(h.finalDepois)} kg</b></small>` : ''}</td></tr>`).join('')}</tbody></table>` : ''}</article>`;
}
function comprovanteSaida(id) {
  const m = find('movSilo', id); if (!m) return empty('Saída não encontrada', '', {act: 'nav', id: 'graos/silos', label: 'Voltar'});
  const vd = m.vendaId ? find('vendas', m.vendaId) : null;
  return `<div class="no-print">${head('Comprovante de expedição', `${fmtDate(m.date)} • ${nomeEquip(m.siloId)}`, btn('← Silos', 'nav', 'graos/silos', 'secondary') + btn('Imprimir / PDF', 'af-imprimir'))}</div>
  <article class="card panel relatorio"><header class="rel-head"><div><strong>Expedição de grãos</strong><br><small>${esc(db.settings.farm || '')}</small></div><small>${fmtDate(m.date)}</small></header>
    <table class="tbl"><tbody>${linhaC('Silo', esc(nomeEquip(m.siloId)))}${linhaC('Produto', esc(culturaDoSilo(m.siloId)))}${linhaC('Dono do grão', esc(m.dono === 'terceiro' ? 'Terceiro — ' + m.depositante : 'Próprio'))}${linhaC('<b>Quantidade</b>', `<b>${n0(m.kg)} kg = ${sacas(m.kg)}</b>`)}
      ${linhaC('Umidade na expedição', m.umidade !== '' && m.umidade != null ? n1(m.umidade) + '%' : '')}${linhaC('Impureza na expedição', m.impureza !== '' && m.impureza != null ? n1(m.impureza) + '%' : '')}${linhaC('Comprador / destino', esc(m.comprador || ''))}${linhaC('Placa', esc(m.placa || ''))}${linhaC('Motorista', esc(m.motorista || ''))}${linhaC('Nota / contrato', esc(m.doc || ''))}
      ${vd ? linhaC('Venda', `${num(vd.sacas, 2)} sc × R$ ${num(vd.preco, 2)} = <b>R$ ${num(vd.valor, 2)}</b> (${esc(vd.recebimento || '')})`) : ''}</tbody></table>
    ${m.notes ? `<p><b>Observações:</b> ${esc(m.notes)}</p>` : ''}${assinaturas('Responsável pela expedição', 'Motorista' + (m.motorista ? ' — ' + m.motorista : ''))}</article>`;
}

// ---------- Terceiros: grão de outros produtores (secagem e armazenagem como serviço) ----------
const depositantes = () => [...new Set([...db.romaneios.filter(r => r.dono === 'terceiro').map(r => r.depositante), ...db.movSilo.filter(m => m.dono === 'terceiro').map(m => m.depositante)].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
const tarifas = () => ({secagemT: '', armazenagemScMes: '', recepcaoT: '', quebraMes: '', ...(db.settings.tarifasGraos || {})});
function extratoTerceiro(nome, ate = today()) {
  const ent = db.romaneios.filter(r => r.dono === 'terceiro' && r.depositante === nome && r.date <= ate).map(r => ({date: r.date, kg: r.calc?.pesoFinal || 0, umido: r.calc?.liquido || 0, secou: r.destinoTipo === 'secador', ref: `Romaneio nº ${r.numero}`, id: r.id}));
  const sai = db.movSilo.filter(m => m.dono === 'terceiro' && m.depositante === nome && m.tipo === 'saida' && m.date <= ate).map(m => ({date: m.date, kg: Number(m.kg) || 0, ref: [m.comprador, m.placa].filter(Boolean).join(' • ') || 'Retirada', id: m.id}));
  const t = tarifas(), kgSc = typeof KG_SACA_GRAO !== 'undefined' ? KG_SACA_GRAO : 60;
  const entrou = ent.reduce((s, x) => s + x.kg, 0), saiu = sai.reduce((s, x) => s + x.kg, 0);
  const secagem = (Number(t.secagemT) || 0) * ent.filter(x => x.secou).reduce((s, x) => s + x.umido, 0) / 1000;
  const recepcao = (Number(t.recepcaoT) || 0) * ent.reduce((s, x) => s + x.umido, 0) / 1000;
  // Dia a dia, do primeiro recebimento até a data do extrato: armazenagem (R$/sc/mês ÷ 30) e quebra técnica (% ao mês ÷ 30) sobre o saldo do dia.
  // A quebra sai do saldo do depositante (perda de peso natural do grão armazenado, quando prevista no contrato).
  let arm = 0, quebra = 0; const tarDia = (Number(t.armazenagemScMes) || 0) / 30, qDia = (Number(t.quebraMes) || 0) / 100 / 30;
  if ((tarDia || qDia) && ent.length) {
    const mov = {}; ent.forEach(x => { mov[x.date] = (mov[x.date] || 0) + x.kg; }); sai.forEach(x => { mov[x.date] = (mov[x.date] || 0) - x.kg; });
    let d = ent.map(x => x.date).sort()[0], bruto = 0;
    while (d <= ate) { bruto += mov[d] || 0; const sd = Math.max(0, bruto - quebra); arm += sd / kgSc * tarDia; quebra += sd * qDia; d = addDias(d, 1); }
  }
  const saldo = Math.max(0, entrou - saiu - quebra);
  return {ent, sai, entrou, saiu, quebra, saldo, secagem, recepcao, armazenagem: arm, total: secagem + recepcao + arm};
}
function tarifasForm() {
  const t = tarifas();
  openForm({title: 'Tarifas para terceiros', sub: 'Preço do serviço cobrado de outros produtores. Usadas no extrato de cada um.', values: t,
    fields: [{k: 'recepcaoT', label: 'Recepção (R$ por tonelada recebida)', type: 'number', min: 0, hint: 'Descarga, pesagem e amostragem. Sobre o peso líquido de todas as cargas.'},
      {k: 'secagemT', label: 'Secagem e limpeza (R$ por tonelada recebida úmida)', type: 'number', min: 0, hint: 'Só nas cargas que passaram pelo secador.'},
      {k: 'armazenagemScMes', label: 'Armazenagem (R$ por saca por mês)', type: 'number', min: 0, hint: 'Cobrada por dia sobre o saldo de cada dia.'},
      {k: 'quebraMes', label: 'Quebra técnica de armazenagem (% ao mês)', type: 'number', min: 0, hint: 'Perda de peso descontada do saldo do depositante, se o contrato prevê. Ex.: 0,1.'}],
    onSubmit: v => { db.settings.tarifasGraos = v; save(); showToast('Tarifas salvas'); }});
}
function telaTerceiros() {
  const deps = depositantes(), t = tarifas();
  return `<section class="card panel"><div class="section-title" style="margin:0 0 8px"><h3>Grão de terceiros</h3><button data-act="gr-tarifas">Tarifas${t.secagemT || t.armazenagemScMes || t.recepcaoT || t.quebraMes ? `: ${[t.recepcaoT ? `recepção R$ ${num(t.recepcaoT, 2)}/t` : '', t.secagemT ? `secagem R$ ${num(t.secagemT, 2)}/t` : '', t.armazenagemScMes ? `armazenagem R$ ${num(t.armazenagemScMes, 2)}/sc/mês` : '', t.quebraMes ? `quebra ${num(t.quebraMes, 2)}%/mês` : ''].filter(Boolean).join(' • ')}` : ' (definir)'}</button></div>
    ${deps.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Produtor</th><th class="num">Recebido</th><th class="num">Retirado</th><th class="num">Saldo</th><th class="num">A cobrar</th><th></th></tr></thead><tbody>${deps.map(d => { const e = extratoTerceiro(d); return `<tr><td><b>${esc(d)}</b></td><td class="num">${kgT(e.entrou)}</td><td class="num">${kgT(e.saiu)}</td><td class="num"><b>${kgT(e.saldo)}</b><br><small class="nota">${sacas(e.saldo)}</small></td><td class="num">${e.total ? 'R$ ' + num(e.total, 2) : '—'}</td><td>${mini('Extrato', 'nav', 'graos/extrato/' + encodeURIComponent(d))}</td></tr>`; }).join('')}</tbody></table></div>`
      : `<p class="nota" style="margin:0">Na moega, escolha “Dono do grão: Terceiro” para receber carga de outro produtor. O app separa o saldo de cada um, não lança como colheita da fazenda e calcula a cobrança de secagem e armazenagem.</p>`}</section>`;
}
function telaExtrato(nome) {
  const e = extratoTerceiro(nome), t = tarifas();
  const linhas = [...e.ent.map(x => ({...x, tipo: 'Entrada', sinal: 1})), ...e.sai.map(x => ({...x, tipo: 'Retirada', sinal: -1}))].sort((a, b) => a.date.localeCompare(b.date));
  let saldo = 0;
  return `<div class="no-print">${head(`Extrato — ${nome}`, 'Grão de terceiro: entradas, retiradas, saldo e serviços', btn('← Terceiros', 'nav', 'graos/terceiros', 'secondary') + btn('Imprimir / PDF', 'af-imprimir'))}</div>
  <article class="card panel relatorio"><header class="rel-head"><div><strong>Extrato de grãos — ${esc(nome)}</strong><br><small>${esc(db.settings.farm || '')}</small></div><small>até ${fmtDate(today())}</small></header>
    <table class="tbl"><thead><tr><th>Data</th><th>Movimento</th><th class="num">kg</th><th class="num">Saldo</th></tr></thead><tbody>${linhas.map(x => { saldo += x.sinal * x.kg; return `<tr><td>${fmtDate(x.date)}</td><td>${x.tipo} — ${esc(x.ref)}</td><td class="num">${x.sinal < 0 ? '−' : '+'} ${n0(x.kg)}</td><td class="num">${n0(saldo)}</td></tr>`; }).join('')}${e.quebra >= 0.5 ? `<tr><td>${fmtDate(today())}</td><td>Quebra técnica de armazenagem acumulada (${num(t.quebraMes, 2)}% ao mês sobre o saldo de cada dia)</td><td class="num">− ${n0(e.quebra)}</td><td class="num">${n0(e.saldo)}</td></tr>` : ''}</tbody></table>
    <h3>Resumo</h3><table class="tbl"><tbody>${linhaC('Recebido (líquido e limpo)', `${n0(e.entrou)} kg = ${sacas(e.entrou)}`)}${linhaC('Retirado', `${n0(e.saiu)} kg = ${sacas(e.saiu)}`)}${e.quebra >= 0.5 ? linhaC('Quebra técnica de armazenagem', `${n0(e.quebra)} kg = ${sacas(e.quebra)}`) : ''}${linhaC('<b>Saldo armazenado</b>', `<b>${n0(e.saldo)} kg = ${sacas(e.saldo)}</b>`)}
      ${t.recepcaoT ? linhaC('Recepção', `R$ ${num(e.recepcao, 2)} (R$ ${num(t.recepcaoT, 2)}/t sobre o peso líquido recebido)`) : ''}${linhaC('Secagem e limpeza', t.secagemT ? `R$ ${num(e.secagem, 2)} (R$ ${num(t.secagemT, 2)}/t sobre o peso úmido que passou no secador)` : 'tarifa não definida')}${linhaC('Armazenagem', t.armazenagemScMes ? `R$ ${num(e.armazenagem, 2)} (R$ ${num(t.armazenagemScMes, 2)}/sc/mês, por dia sobre o saldo)` : 'tarifa não definida')}${linhaC('<b>Total a cobrar</b>', `<b>R$ ${num(e.total, 2)}</b>`)}</tbody></table>
    ${assinaturas('Armazém / responsável', nome)}</article>`;
}

// ---------- Expurgo (fumigação) e limpeza do secador ----------
function expurgoForm(siloId) {
  const s = find('machines', siloId); if (!s) return;
  openForm({title: `Expurgo — ${s.name}`, sub: 'Fumigação contra pragas de grãos armazenados. Produto, dose e tempo de exposição vêm do receituário e da bula.', values: {date: today(), time: nowTime(), exposicaoH: ''},
    fields: [{k: 'date', label: 'Início', type: 'date', required: true}, {k: 'time', label: 'Hora', type: 'time'},
      {k: 'produto', label: 'Produto (ingrediente ativo)', required: true, placeholder: 'Ex.: fosfina'}, {k: 'dose', label: 'Dose aplicada', placeholder: 'Ex.: 2 g/m³'},
      {k: 'exposicaoH', label: 'Tempo de exposição (horas, da bula)', type: 'number', min: 1, required: true}, {k: 'praga', label: 'Praga alvo', placeholder: 'Ex.: caruncho, traça'},
      {k: 'receituario', label: 'Receituário agronômico'}, {k: 'responsavel', label: 'Aplicador responsável'}, {k: 'notes', label: 'Observações', type: 'textarea'}],
    submit: 'Registrar expurgo',
    onSubmit: v => {
      const ini = new Date(`${v.date}T${v.time || '00:00'}`), fim = new Date(ini.getTime() + v.exposicaoH * 36e5);
      upsert('checklistsGraos', {id: uid(), tipo: 'expurgo', equipId: siloId, ...v, inicio: `${v.date}T${v.time || '00:00'}`, fimExposicao: `${isoDate(fim)}T${String(fim.getHours()).padStart(2, '0')}:${String(fim.getMinutes()).padStart(2, '0')}`});
      showToast(`Expurgo registrado: silo fechado até ${fmtDH(`${isoDate(fim)}T${String(fim.getHours()).padStart(2, '0')}:${String(fim.getMinutes()).padStart(2, '0')}`)}`);
    }});
}
const expurgoAtivo = siloId => db.checklistsGraos.filter(c => c.tipo === 'expurgo' && c.equipId === siloId && !c.liberadoEm && c.fimExposicao > agoraISO()).sort((a, b) => b.fimExposicao.localeCompare(a.fimExposicao))[0] || null;
const ITENS_LIMPEZA = [['camara', 'Câmara de ar quente e dutos sem pó e palha'], ['colunas', 'Colunas / calhas de secagem limpas (sem grão preso)'], ['fornalha', 'Fornalha: cinzas retiradas, grelha e portas conferidas'],
  ['ciclone', 'Ciclone, exaustor e coletores de pó limpos'], ['elevadores', 'Elevadores e transportadores sem acúmulo'], ['sensores', 'Termômetros / sensores de temperatura funcionando'], ['extintores', 'Extintores no lugar e dentro da validade']];
const DIAS_LIMPEZA = 7;
function limpezaForm(secadorId) {
  const m = find('machines', secadorId); if (!m) return;
  openForm({title: `Limpeza e inspeção — ${m.name}`, sub: 'Marque o que foi feito. Itens pendentes ficam registrados.', values: {date: today(), ...Object.fromEntries(ITENS_LIMPEZA.map(([k]) => [k, 'sim']))},
    fields: [{k: 'date', label: 'Data', type: 'date', required: true}, ...ITENS_LIMPEZA.map(([k, n]) => ({k, label: n, type: 'select', options: [{value: 'sim', label: 'Feito / ok'}, {value: 'nao', label: 'Pendente'}], full: true})), {k: 'responsavel', label: 'Responsável'}, {k: 'notes', label: 'Observações', type: 'textarea'}],
    onSubmit: v => { const pend = ITENS_LIMPEZA.filter(([k]) => v[k] === 'nao').length; upsert('checklistsGraos', {id: uid(), tipo: 'limpeza_secador', equipId: secadorId, ...v, pendentes: pend}); showToast(pend ? `Limpeza registrada com ${pend} ${pend === 1 ? 'pendência' : 'pendências'}` : 'Limpeza registrada'); }});
}
const ultimaLimpeza = secadorId => db.checklistsGraos.filter(c => c.tipo === 'limpeza_secador' && c.equipId === secadorId).sort((a, b) => b.date.localeCompare(a.date))[0] || null;

// ---------- Rastreabilidade: de quais talhões veio o grão do silo ----------
function origemSilo(siloId) {
  const por = {};
  const somar = (fieldId, kg, dono, dep) => { const k = dono === 'terceiro' ? 'Terceiro: ' + dep : fieldName(fieldId) || 'Sem talhão'; por[k] = (por[k] || 0) + kg; };
  db.romaneios.filter(r => r.destinoTipo === 'silo' && r.destinoId === siloId).forEach(r => somar(r.fieldId, r.calc?.pesoFinal || 0, r.dono, r.depositante));
  db.lotesSecagem.filter(l => l.status === 'Concluída' && l.siloId === siloId).forEach(l => {
    const rs = (l.romaneioIds || []).map(i => find('romaneios', i)).filter(Boolean), tot = rs.reduce((s, r) => s + (r.calc?.liquido || 0), 0), mf = calcSecagem(l).mf || 0;
    if (!rs.length || !tot) somar('', mf); else rs.forEach(r => somar(r.fieldId, mf * (r.calc?.liquido || 0) / tot, r.dono, r.depositante));
  });
  const total = Object.values(por).reduce((s, x) => s + x, 0);
  return total ? Object.entries(por).map(([nome, kg]) => ({nome, kg, pct: kg / total * 100})).sort((a, b) => b.kg - a.kg) : [];
}

// ---------- Avisos adicionais ----------
const alertasSemGraos2 = alerts;
alerts = function () {
  const lista = alertasSemGraos2();
  if (typeof nvPodeRota === 'function' && !nvPodeRota('graos')) return lista;
  equipDoTipo('Secador').forEach(m => {
    const usado = db.lotesSecagem.some(l => l.secadorId === m.id && (l.status === 'Em andamento' || (l.fim || '') >= daysAgo(DIAS_LIMPEZA) + 'T')), u = ultimaLimpeza(m.id);
    if (usado && (!u || diasEntreAuto(u.date, today()) > DIAS_LIMPEZA)) lista.push({color: 'orange', icon: '⚙', title: `Limpeza do secador: ${m.name}`, text: u ? `Última há ${diasEntreAuto(u.date, today())} dias. Pó e palha acumulados causam incêndio.` : 'Nenhuma limpeza registrada com o secador em uso.', route: 'graos/secador'});
  });
  equipDoTipo('Silo/Armazém').forEach(m => {
    const sd = saldoSilo(m);
    if (sd.cap && sd.saldo > sd.cap + 1) lista.push({color: 'red', icon: '⚠', title: `Silo acima da capacidade: ${m.name}`, text: `${kgT(sd.saldo)} lançados para ${kgT(sd.cap)} (${n0(sd.ocupacao)}%). Confira os lançamentos ou a capacidade cadastrada.`, route: 'graos/silos'});
  });
  equipDoTipo('Silo/Armazém').forEach(s => {
    const e = expurgoAtivo(s.id), tm = termometriaSilo(s.id);
    if (e) lista.push({color: 'purple', icon: '!', title: `${s.name} em expurgo`, text: `${e.produto} até ${fmtDH(e.fimExposicao)}: não abrir nem movimentar.`, route: 'graos/silos'});
    if (tm?.ult?.insetos && tm.ult.insetos !== 'nao' && !e) lista.push({color: tm.ult.insetos === 'muitos' ? 'red' : 'orange', icon: '✱', title: `Insetos no ${s.name}`, text: `${tm.ult.insetos === 'muitos' ? 'Muitos' : 'Poucos'} insetos vivos${tm.ult.especie ? ' (' + tm.ult.especie + ')' : ''} em ${fmtDate(tm.ult.date)}. Avalie expurgo com o agrônomo.`, route: 'graos/silos'});
  });
  return lista;
};

// ---------- Inventário do silo: medição real × saldo do sistema (quebra de armazenagem) ----------
function inventarioForm(siloId) {
  const s = find('machines', siloId); if (!s) return;
  const sd = saldoSilo(s).saldo;
  openForm({title: `Inventário — ${s.name}`, sub: `Saldo no sistema: ${kgT(sd)} (${sacas(sd)}). Informe o que foi medido; o app calcula a diferença e ajusta o estoque.`, values: {date: today(), metodo: 'cubagem'},
    fields: [{k: 'date', label: 'Data', type: 'date', required: true}, {k: 'medidoT', label: 'Quantidade medida (t)', type: 'number', min: 0, required: true},
      {k: 'metodo', label: 'Como foi medido', type: 'select', options: [{value: 'cubagem', label: 'Cubagem (altura × volume × densidade)'}, {value: 'balanca', label: 'Pesagem total na balança'}, {value: 'estimativa', label: 'Estimativa'}]},
      {k: 'responsavel', label: 'Responsável'}, {k: 'notes', label: 'Observações', type: 'textarea'}],
    submit: 'Registrar e ajustar',
    onSubmit: v => {
      const medido = v.medidoT * 1000, dif = medido - sd, pct = sd ? dif / sd * 100 : 0, id = uid();
      upsert('checklistsGraos', {id, tipo: 'inventario', equipId: siloId, date: v.date, metodo: v.metodo, responsavel: v.responsavel, notes: v.notes, medidoKg: medido, sistemaKg: sd, difKg: dif, difPct: pct});
      if (Math.abs(dif) >= 1) upsert('movSilo', {id: uid(), siloId, tipo: 'ajuste', date: v.date, kg: Math.round(dif), dono: 'proprio', inventarioId: id, notes: `Inventário (${v.metodo}): medido ${n0(medido)} kg, sistema ${n0(sd)} kg`});
      showToast(`Inventário: diferença de ${dif >= 0 ? '+' : '−'}${kgT(Math.abs(dif))} (${num(pct, 2)}%) — estoque ajustado`);
    }});
}
const ultimoInventario = siloId => db.checklistsGraos.filter(c => c.tipo === 'inventario' && c.equipId === siloId).sort((a, b) => b.date.localeCompare(a.date))[0] || null;

// ---------- Medidor de umidade da moega: conferência com referência e verificação anual do Inmetro ----------
// Portaria Inmetro nº 47/2022 (medidores de umidade de grãos): verificação periódica obrigatória, anual (subitem 6.3.1.1).
const medidores = () => [...new Set(db.checklistsGraos.filter(c => c.tipo === 'conf_umidade' || c.tipo === 'inmetro_umidade').map(c => c.medidor).filter(Boolean))].sort();
const ultimoDoMedidor = (nome, tipo) => db.checklistsGraos.filter(c => c.tipo === tipo && c.medidor === nome).sort((a, b) => b.date.localeCompare(a.date))[0] || null;
function medidorForm(nome = '') {
  const tol = db.settings.toleranciaMedidor ?? '';
  openForm({title: 'Conferir medidor de umidade', sub: 'Meça as mesmas amostras no medidor da moega e numa referência (estufa / laboratório / medidor verificado). O app calcula o erro e o efeito no desconto.',
    values: {medidor: nome || medidores()[0] || '', date: today(), ref: 'estufa', tolerancia: tol},
    fields: [{k: 'medidor', label: 'Medidor', required: true, placeholder: 'Ex.: Gehaka da moega'}, {k: 'date', label: 'Data', type: 'date', required: true},
      {k: 'ref', label: 'Referência', type: 'select', options: [{value: 'estufa', label: 'Estufa (método oficial)'}, {value: 'laboratorio', label: 'Laboratório / classificadora'}, {value: 'medidor', label: 'Outro medidor verificado pelo Inmetro'}]},
      {k: 'produto', label: 'Produto', type: 'select', options: PRODUTOS_GRAO.map(([v, l]) => ({value: v, label: l}))},
      ...[1, 2, 3, 4, 5].flatMap(i => [{k: 'm' + i, label: `Amostra ${i} — medidor (%)`, type: 'number', min: 0}, {k: 'r' + i, label: `Amostra ${i} — referência (%)`, type: 'number', min: 0}]),
      {k: 'tolerancia', label: 'Tolerância aceita (± pontos)', type: 'number', min: 0, hint: 'Do fabricante ou do Inmetro, se você tiver. Sem tolerância, o app só mostra o erro.'}],
    submit: 'Calcular e salvar',
    onSubmit: v => {
      const pares = [1, 2, 3, 4, 5].map(i => [numOuU(v['m' + i]), numOuU(v['r' + i])]).filter(([m, r]) => m != null && r != null);
      if (pares.length < 2) return 'Informe pelo menos 2 amostras (medidor e referência)';
      const erros = pares.map(([m, r]) => m - r), medio = erros.reduce((a, b) => a + b, 0) / erros.length, maior = erros.reduce((a, b) => Math.abs(b) > Math.abs(a) ? b : a, 0);
      const t = numOuU(v.tolerancia); if (t != null) db.settings.toleranciaMedidor = t;
      upsert('checklistsGraos', {id: uid(), tipo: 'conf_umidade', medidor: v.medidor, date: v.date, ref: v.ref, produto: v.produto, pares, erroMedio: medio, maiorErro: maior, tolerancia: t ?? null, ok: t == null ? null : erros.every(e => Math.abs(e) <= t)});
      showToast(`Erro médio ${medio >= 0 ? '+' : ''}${num(medio, 2)} ponto${t != null ? (erros.every(e => Math.abs(e) <= t) ? ' — dentro da tolerância' : ' — FORA da tolerância') : ''}`, t != null && !erros.every(e => Math.abs(e) <= t));
    }});
}
function inmetroForm(nome = '') {
  openForm({title: 'Verificação do Inmetro', sub: 'Obrigatória uma vez por ano (Portaria Inmetro nº 47/2022).', values: {medidor: nome || medidores()[0] || '', date: today()},
    fields: [{k: 'medidor', label: 'Medidor', required: true}, {k: 'date', label: 'Data da verificação', type: 'date', required: true}, {k: 'selo', label: 'Selo / certificado'}, {k: 'resultado', label: 'Resultado', type: 'select', options: ['Aprovado', 'Reprovado']}],
    onSubmit: v => { upsert('checklistsGraos', {id: uid(), tipo: 'inmetro_umidade', ...v}); showToast('Verificação registrada'); }});
}
function blocoMedidores() {
  const ms = medidores(), rec = db.romaneios.filter(r => r.date >= daysAgo(365)).reduce((s, r) => s + (r.calc?.liquido || 0), 0);
  return `<section class="card panel"><div class="section-title" style="margin:0 0 6px"><h3>Medidor de umidade</h3><div class="btn-row" style="margin:0">${btn('Conferir medidor', 'gr-medidor', '', 'secondary')}${btn('Verificação Inmetro', 'gr-inmetro', '', 'secondary')}</div></div>
    ${ms.length ? ms.map(n => { const c = ultimoDoMedidor(n, 'conf_umidade'), i = ultimoDoMedidor(n, 'inmetro_umidade'), venc = i ? addDias(i.date, 365) : null;
      return `<div class="hoje-item"><span class="alert-icon ${c?.ok === false || (venc && venc < today()) || !i ? 'orange' : 'green'}">◎</span><div><strong>${esc(n)}</strong><small>${c ? `Conferido em ${fmtDate(c.date)}: erro médio ${c.erroMedio >= 0 ? '+' : ''}${num(c.erroMedio, 2)} ponto${c.ok === false ? ' — <b class="txt-red">fora da tolerância</b>' : c.ok ? ' — dentro da tolerância' : ''}${Math.abs(c.erroMedio) >= 0.1 && rec ? ` • em 12 meses de recebimento (${kgT(rec)}) isso muda o desconto em cerca de ${kgT(Math.abs(c.erroMedio) / 100 * rec)} ${c.erroMedio > 0 ? 'a mais' : 'a menos'}` : ''}` : 'Sem conferência registrada'} • ${i ? `Inmetro ${fmtDate(i.date)} (${esc(i.resultado || '')}) — vence ${fmtDate(venc)}` : 'Sem verificação do Inmetro registrada'}</small></div>${mini('Conferir', 'gr-medidor', n)}</div>`; }).join('')
      : `<p class="nota" style="margin:0">O medidor de umidade decide o desconto de cada carga: meio ponto de erro numa safra vira muitas sacas. Confira com amostras de referência e registre a verificação anual obrigatória do Inmetro.</p>`}</section>`;
}

// ---------- Relatório da safra de grãos ----------
function relatorioSafraGraos(safraArg) {
  const safras = [...new Set(db.romaneios.map(r => r.season).filter(Boolean))].sort().reverse(), sf = safraArg || safras[0] || '';
  const rs = db.romaneios.filter(r => !sf || r.season === sf), proprio = rs.filter(r => r.dono !== 'terceiro');
  const porTalhao = {}; proprio.forEach(r => { const k = fieldName(r.fieldId) || 'Sem talhão', p = porTalhao[k] ||= {cargas: 0, liq: 0, desc: 0, fin: 0, um: 0}; p.cargas++; p.liq += r.calc?.liquido || 0; p.desc += r.calc?.descontoKg || 0; p.fin += r.calc?.pesoFinal || 0; p.um += (Number(r.umidade) || 0) * (r.calc?.liquido || 0); });
  const ids = new Set(rs.map(r => r.id)), lotes = db.lotesSecagem.filter(l => l.status === 'Concluída' && ((l.romaneioIds || []).some(i => ids.has(i)) || (!l.romaneioIds?.length && (!sf || true))));
  const sec = lotes.reduce((a, l) => { const c = calcSecagem(l); a.mi += c.mi; a.mf += c.mf || 0; a.agua += c.agua || 0; a.h += c.horas; a.custo += c.custo || 0; return a; }, {mi: 0, mf: 0, agua: 0, h: 0, custo: 0});
  const tot = Object.values(porTalhao).reduce((a, p) => ({cargas: a.cargas + p.cargas, liq: a.liq + p.liq, desc: a.desc + p.desc, fin: a.fin + p.fin}), {cargas: 0, liq: 0, desc: 0, fin: 0});
  const silos = equipDoTipo('Silo/Armazém'), deps = depositantes(), kgSc = typeof KG_SACA_GRAO !== 'undefined' ? KG_SACA_GRAO : 60;
  const saidas = db.movSilo.filter(m => m.tipo === 'saida' && m.dono !== 'terceiro' && (!sf || db.vendas.find(v => v.id === m.vendaId)?.season === sf || !m.vendaId));
  return `<div class="no-print">${head('Relatório da safra de grãos', sf ? `Safra ${sf}` : 'Todas as cargas', btn('← Grãos', 'nav', 'graos', 'secondary') + btn('PDF', 'graos-pdf', sf, 'secondary') + btn('Enviar PDF', 'graos-pdf-enviar', sf, 'secondary') + btn('Imprimir', 'af-imprimir'))}${safras.length > 1 ? `<div class="filters">${safras.map(x => `<button class="${x === sf ? 'active' : ''}" data-act="nav" data-id="graos/relatorio/${encodeURIComponent(x)}">${esc(x)}</button>`).join('')}</div>` : ''}</div>
  <article class="card panel relatorio"><header class="rel-head"><div><strong>Recebimento, secagem e armazenagem${sf ? ' — safra ' + esc(sf) : ''}</strong><br><small>${esc(db.settings.farm || '')}</small></div><small>até ${fmtDate(today())}</small></header>
    <h3>1. Recebido por talhão (grão próprio)</h3><table class="tbl"><thead><tr><th>Talhão</th><th class="num">Cargas</th><th class="num">Líquido</th><th class="num">Umidade média</th><th class="num">Descontos</th><th class="num">Final</th><th class="num">Sacas</th></tr></thead><tbody>
      ${Object.entries(porTalhao).sort((a, b) => b[1].fin - a[1].fin).map(([k, p]) => `<tr><td>${esc(k)}</td><td class="num">${p.cargas}</td><td class="num">${kgT(p.liq)}</td><td class="num">${p.liq ? n1(p.um / p.liq) + '%' : '—'}</td><td class="num">${kgT(p.desc)}</td><td class="num">${kgT(p.fin)}</td><td class="num">${sacas(p.fin)}</td></tr>`).join('') || '<tr><td colspan="7">Nenhuma carga própria.</td></tr>'}
      <tr><td><b>Total</b></td><td class="num"><b>${tot.cargas}</b></td><td class="num"><b>${kgT(tot.liq)}</b></td><td></td><td class="num"><b>${kgT(tot.desc)}</b> (${tot.liq ? num(tot.desc / tot.liq * 100, 2) : 0}%)</td><td class="num"><b>${kgT(tot.fin)}</b></td><td class="num"><b>${sacas(tot.fin)}</b></td></tr></tbody></table>
    <h3>2. Secagem</h3><table class="tbl"><tbody>${linhaC('Secagens concluídas', String(lotes.length))}${linhaC('Entrada no secador', kgT(sec.mi))}${linhaC('Grão seco', `${kgT(sec.mf)} = ${sacas(sec.mf)}`)}${linhaC('Água retirada', kgT(sec.agua))}${linhaC('Horas de secador', um1(sec.h) + ' h' + (sec.h ? ` • ${n1(sec.mi / 1000 / sec.h)} t/h` : ''))}${linhaC('Custo de combustível e energia', sec.custo ? `R$ ${num(sec.custo, 2)} • R$ ${num(sec.custo / (sec.mf / kgSc), 2)} por saca seca` : 'não informado')}</tbody></table>
    <h3>3. Silos hoje</h3><table class="tbl"><thead><tr><th>Silo</th><th class="num">Saldo</th><th class="num">Ocupação</th><th class="num">Umidade média</th><th>Último inventário</th></tr></thead><tbody>${silos.map(s => { const d = saldoSilo(s), iv = ultimoInventario(s.id); return `<tr><td>${esc(s.name)}</td><td class="num">${kgT(d.saldo)} (${sacas(d.saldo)})</td><td class="num">${d.ocupacao != null ? n0(d.ocupacao) + '%' : '—'}</td><td class="num">${d.uMedia != null ? n1(d.uMedia) + '%' : '—'}</td><td>${iv ? `${fmtDate(iv.date)}: ${num(iv.difPct, 2)}%` : '—'}</td></tr>`; }).join('') || '<tr><td colspan="5">Nenhum silo cadastrado.</td></tr>'}</tbody></table>
    <h3>4. Expedições de grão próprio</h3><table class="tbl"><tbody>${linhaC('Saídas', `${saidas.length} • ${kgT(saidas.reduce((a, m) => a + (Number(m.kg) || 0), 0))} = ${sacas(saidas.reduce((a, m) => a + (Number(m.kg) || 0), 0))}`)}${linhaC('Vendas lançadas pela expedição', (() => { const vs = saidas.map(m => find('vendas', m.vendaId)).filter(Boolean); return vs.length ? `${vs.length} • R$ ${num(vs.reduce((a, v) => a + (Number(v.valor) || 0), 0), 2)}` : 'nenhuma'; })())}</tbody></table>
    ${deps.length ? `<h3>5. Terceiros</h3><table class="tbl"><thead><tr><th>Produtor</th><th class="num">Recebido</th><th class="num">Retirado</th><th class="num">Saldo</th><th class="num">A cobrar</th></tr></thead><tbody>${deps.map(d => { const e = extratoTerceiro(d); return `<tr><td>${esc(d)}</td><td class="num">${kgT(e.entrou)}</td><td class="num">${kgT(e.saiu)}</td><td class="num">${kgT(e.saldo)}</td><td class="num">R$ ${num(e.total, 2)}</td></tr>`; }).join('')}</tbody></table>` : ''}
  </article>`;
}

// Números do relatório da safra de grãos (usado pelo PDF): mesmo critério da tela
function dadosSafraGraos(safraArg) {
  const safras = [...new Set(db.romaneios.map(r => r.season).filter(Boolean))].sort().reverse(), sf = safraArg || safras[0] || '';
  const rs = db.romaneios.filter(r => !sf || r.season === sf), proprio = rs.filter(r => r.dono !== 'terceiro');
  const somar = (lista, chave) => { const g = {}; lista.forEach(r => { const k = chave(r), p = g[k] ||= {nome: k, cargas: 0, liq: 0, desc: 0, fin: 0, um: 0}; p.cargas++; p.liq += r.calc?.liquido || 0; p.desc += r.calc?.descontoKg || 0; p.fin += r.calc?.pesoFinal || 0; p.um += (Number(r.umidade) || 0) * (r.calc?.liquido || 0); }); return Object.values(g).map(p => ({...p, uMedia: p.liq ? p.um / p.liq : null})).sort((a, b) => b.fin - a.fin); };
  const porTalhao = somar(proprio, r => fieldName(r.fieldId) || 'Sem talhão'), porProduto = somar(rs, r => nomeProd(r.produto, r.produtoNome));
  const tot = porTalhao.reduce((a, p) => ({cargas: a.cargas + p.cargas, liq: a.liq + p.liq, desc: a.desc + p.desc, fin: a.fin + p.fin}), {cargas: 0, liq: 0, desc: 0, fin: 0});
  const ids = new Set(rs.map(r => r.id)), lotes = db.lotesSecagem.filter(l => l.status === 'Concluída' && ((l.romaneioIds || []).some(i => ids.has(i)) || !l.romaneioIds?.length));
  const secPorProd = {}; const sec = {lotes: lotes.length, mi: 0, mf: 0, agua: 0, h: 0, custo: 0, massaMax: null};
  lotes.forEach(l => { const c = calcSecagem(l), k = nomeProd(l.produto, l.produtoNome), p = secPorProd[k] ||= {nome: k, lotes: 0, mi: 0, mf: 0, agua: 0, h: 0, custo: 0};
    [sec, p].forEach(o => { o.mi += c.mi || 0; o.mf += c.mf || 0; o.agua += c.agua || 0; o.h += c.horas || 0; o.custo += c.custo || 0; }); p.lotes++;
    (l.leituras || []).forEach(x => { const t = numOuU(x.tMassa); if (t != null && (sec.massaMax == null || t > sec.massaMax)) sec.massaMax = t; }); });
  const silos = equipDoTipo('Silo/Armazém').map(s => { const d = saldoSilo(s), iv = ultimoInventario(s.id), tm = termometriaSilo(s.id); return {nome: s.name, saldo: d.saldo, cap: d.cap, ocupacao: d.ocupacao, uMedia: d.uMedia, inventario: iv, tMax: tm?.max ?? null, insetos: tm?.ult?.insetos && tm.ult.insetos !== 'nao'}; });
  const saidas = db.movSilo.filter(m => m.tipo === 'saida' && m.dono !== 'terceiro' && (!sf || db.vendas.find(v => v.id === m.vendaId)?.season === sf || !m.vendaId));
  const vendas = saidas.map(m => find('vendas', m.vendaId)).filter(Boolean);
  const terceiros = depositantes().map(n => ({nome: n, ...extratoTerceiro(n)}));
  const excl = db.checklistsGraos.filter(c => c.tipo === 'romaneio_excluido' && (!sf || rs.length === 0 || true));
  const controle = {alterados: rs.filter(r => (r.historico || []).some(h => h.mudancas)).length, excluidos: excl.length, classificados: rs.filter(r => r.classif?.resultado?.enquadramento).length,
    foraTipo: rs.filter(r => /Fora|Desclass/.test(r.classif?.resultado?.enquadramento || '')).length, expurgos: db.checklistsGraos.filter(c => c.tipo === 'expurgo').length,
    inventarios: db.checklistsGraos.filter(c => c.tipo === 'inventario').length, medidor: db.checklistsGraos.filter(c => c.tipo === 'conf_umidade').sort((a, b) => b.date.localeCompare(a.date))[0] || null};
  return {sf, safras, porTalhao, porProduto, tot, sec, secPorProd: Object.values(secPorProd), silos, saidas: {n: saidas.length, kg: saidas.reduce((a, m) => a + (Number(m.kg) || 0), 0)}, vendas: {n: vendas.length, sc: vendas.reduce((a, v) => a + (Number(v.sacas) || 0), 0), valor: vendas.reduce((a, v) => a + (Number(v.valor) || 0), 0)}, terceiros, controle};
}

// ---------- Avisos: secagem na meta e Inmetro vencido ----------
const alertasSemGraos3 = alerts;
alerts = function () {
  const lista = alertasSemGraos3();
  if (typeof nvPodeRota === 'function' && !nvPodeRota('graos')) return lista;
  db.lotesSecagem.filter(l => l.status === 'Em andamento').forEach(l => {
    const ult = (l.leituras || []).slice(-2);
    if (ult.length === 2 && ult.every(x => numOuU(x.tMassa) == null) && sensoresSecador(l.secadorId).ativos.some(p => p.tipo === 'massa')) lista.unshift({color: 'red', icon: '!', title: `Secador sem temperatura da massa: ${nomeEquip(l.secadorId)}`, text: 'As duas últimas leituras não têm a temperatura do grão. Confira o alarme (OFF, apagado ou sensor com defeito) e meça com termômetro portátil até consertar.', route: 'graos/lote/' + l.id});
  });
  db.lotesSecagem.filter(l => l.status === 'Em andamento').forEach(l => { const c = calcSecagem(l); if (c.previsao?.chegou) lista.unshift({color: 'green', icon: '✓', title: `Secagem chegou a ${n1(c.previsao.meta)}%: ${nomeEquip(l.secadorId)}`, text: 'Confira a amostra e finalize para mandar ao silo.', route: 'graos/lote/' + l.id}); });
  medidores().forEach(n => {
    const i = ultimoDoMedidor(n, 'inmetro_umidade'), c = ultimoDoMedidor(n, 'conf_umidade');
    if (i && addDias(i.date, 365) < today()) lista.push({color: 'orange', icon: '◎', title: `Medidor de umidade com verificação vencida: ${n}`, text: `Última do Inmetro em ${fmtDate(i.date)}. A verificação é anual (Portaria Inmetro nº 47/2022).`, route: 'graos/moega'});
    if (c?.ok === false) lista.push({color: 'red', icon: '◎', title: `Medidor de umidade fora da tolerância: ${n}`, text: `Erro médio ${num(c.erroMedio, 2)} ponto em ${fmtDate(c.date)}. Ajuste ou leve para verificação antes de descontar cargas.`, route: 'graos/moega'});
  });
  return lista;
};

// Leituras avulsas (secagem.js) com a mesma lista de culturas
if (typeof PRODUTOS_SEC !== 'undefined') PRODUTOS_SEC.splice(0, PRODUTOS_SEC.length, ...PRODUTOS_GRAO.filter(([k]) => k !== 'outro'), ['outro', 'Outro']);
