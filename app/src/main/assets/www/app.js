'use strict';
/* MercaPlant — app offline (dados salvos no dispositivo: IndexedDB pelo armazem.js; localStorage se não houver). */

// ---------- Utilidades ----------
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => isoDate(new Date());
const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtDate = s => s ? String(s).split('-').reverse().join('/').replace(/[&<>"']/g, '') : '—';
const num = (v, dec = 0) => Number(v || 0).toLocaleString('pt-BR', {minimumFractionDigits: dec, maximumFractionDigits: Math.max(dec, 2)});
// Exatamente uma casa decimal (consumo, rendimento, percentuais)
const um1 = v => Number(v).toLocaleString('pt-BR', {minimumFractionDigits: 1, maximumFractionDigits: 1});
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return isoDate(d); };
const byDateDesc = (a, b) => String((b.date || '') + (b.time || '')).localeCompare((a.date || '') + (a.time || ''));
// Dados grandes (banco, base da sincronização, cofres, cópias) vão para o armazém do aparelho (armazem.js, IndexedDB)
const mpGrande = k => !!window.mpArmazem?.cuida(k);
const safeStorage = {
  get(k) { if (mpGrande(k)) return mpArmazem.get(k); try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { if (mpGrande(k)) return mpArmazem.set(k, v); try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del(k) { if (mpGrande(k)) return mpArmazem.del(k); try { localStorage.removeItem(k); } catch { /* ignora */ } },
  // Todas as chaves guardadas (localStorage e armazém)
  chaves() { if (window.mpArmazem) return mpArmazem.chaves(); const l = []; try { for (let i = 0; i < localStorage.length; i++) l.push(localStorage.key(i)); } catch { /* ignora */ } return l; }
};

// ---------- Banco de dados local ----------
const DB_KEY = 'agro-db-v1';
const COLLECTIONS = ['operations', 'machines', 'hourLogs', 'maintenances', 'fields', 'lots', 'lotEvents', 'stock', 'movements', 'afericoes', 'secagem', 'expenses', 'ubs', 'fuel', 'contas', 'colheitas', 'vendas', 'chuvas', 'monitoramentos', 'aplicacoes', 'equipe', 'apontamentos', 'romaneios', 'lotesSecagem', 'movSilo', 'termometrias', 'checklistsGraos', 'referenciasFazenda', 'orcamentos', 'pesagens', 'avaliacoes', 'servicosManut', 'checklistsMaq', 'pecas', 'fornecedores', 'catalogosPecas', 'pedidosCompra', 'analisesSolo', 'analisesSementes', 'padroesSementes', 'caminhoes', 'pontosCampo', 'roteiros'];
const emptyDb = () => ({version: 1, settings: {farm: '', owner: ''}, ...Object.fromEntries(COLLECTIONS.map(c => [c, []]))});
// Completa um banco vindo de fora (armazenamento, backup, sincronização): todas as coleções como listas e configurações completas
function normalizarDb(data) {
  const d = {...emptyDb(), ...(data && typeof data === 'object' ? data : {})};
  for (const c of COLLECTIONS) if (!Array.isArray(d[c])) d[c] = [];
  d.settings = {...emptyDb().settings, ...(d.settings && typeof d.settings === 'object' ? d.settings : {})};
  return d;
}

let avisoBanco = ''; // mostrado depois que a tela abrir
function loadDb() {
  let data = null;
  const bruto = safeStorage.get(DB_KEY);
  try { data = JSON.parse(bruto || 'null'); } catch {
    // Dados ilegíveis: guarda uma cópia intacta antes de começar do zero (nada é sobrescrito sem cópia)
    const copia = 'agro-db-corrompido-' + Date.now();
    avisoBanco = safeStorage.set(copia, bruto) ? `Os dados salvos neste aparelho estavam danificados. Uma cópia foi guardada (${copia}); restaure um backup em Ajustes → Dados e backup.` : 'Os dados salvos neste aparelho estavam danificados e não puderam ser lidos. Restaure um backup em Ajustes → Dados e backup.';
    data = null;
  }
  if (data && typeof data !== 'object') data = null;
  if (!data) {
    data = emptyDb();
    // Migra operações da versão 0.1.0-beta1
    try {
      const legacy = JSON.parse(safeStorage.get('agro-operations') || '[]');
      legacy.forEach(op => data.operations.push({id: uid(), date: today(), time: op.time || '', type: op.type || 'Outra', fieldId: '', place: op.place || '', machineId: '', status: 'Programada', notes: op.notes || ''}));
    } catch { /* ignora */ }
  }
  return normalizarDb(data);
}
let db = loadDb();
// Marca a data de alteração de cada registro e as exclusões (usado na sincronização entre aparelhos).
// Funciona para qualquer forma de gravação: compara cada registro com o que estava salvo antes.
let impressoes = null;
const impressao = r => { const {_mod, ...resto} = r; return JSON.stringify(resto); };
// Versão dos dados: muda a cada gravação (o topo só recalcula o que falta enviar quando ela muda)
var mpVersaoDados = 0;
function carimbar() {
  mpVersaoDados++;
  const agora = Date.now(), novo = {};
  db._removidos ||= [];
  for (const c of COLLECTIONS) {
    const antes = impressoes?.[c] || null, mapa = novo[c] = {};
    for (const r of db[c]) {
      if (!r || !r.id) continue;
      const h = impressao(r); mapa[r.id] = h;
      if (antes && antes[r.id] !== h) r._mod = agora;
    }
    if (antes) for (const id of Object.keys(antes)) if (!(id in mapa)) db._removidos.push({c, id, at: agora});
  }
  if (db._removidos.length > 5000) db._removidos = db._removidos.slice(-5000);
  impressoes = novo;
}
// Retorna false se não conseguiu gravar (o aviso de erro fica na tela e não é coberto pelo “salvo” do formulário)
function save() {
  carimbar();
  const ok = safeStorage.set(DB_KEY, JSON.stringify(db));
  if (!ok) showToast('Não foi possível salvar no dispositivo (armazenamento cheio?)', true);
  return ok;
}
carimbar(); // estado carregado = referência (nada é marcado como alterado ao abrir)

const find = (col, id) => db[col].find(x => x.id === id);
const upsert = (col, item) => {
  const i = db[col].findIndex(x => x.id === item.id);
  if (i >= 0) db[col][i] = item; else db[col].push(item);
  return save();
};
const remove = (col, id) => { const r = db[col].find(x => x.id === id); if (r?.fotos?.length && typeof fotosAoExcluir === 'function') fotosAoExcluir(col, r); db[col] = db[col].filter(x => x.id !== id); return save(); };

// ---------- Regras de negócio ----------
// Operações fora do talhão: não têm área trabalhada (beneficiamento e tratamento de sementes medem a quantidade em kg)
// Operações na unidade de grãos: cada uma com o seu equipamento (secador, moega ou silo).
// "Limpeza de secador/silo" é o tipo antigo (antes da separação): continua valendo nos registros já gravados.
const OP_LIMPEZA_ANTIGA = 'Limpeza de secador/silo';
const EQUIP_DA_OP = {'Secagem': ['Secador'], 'Recebimento de grãos': ['Moega'], 'Limpeza de secador': ['Secador'], 'Limpeza de moega': ['Moega'], 'Limpeza de silo': ['Silo/Armazém'], [OP_LIMPEZA_ANTIGA]: ['Secador', 'Moega', 'Silo/Armazém']};
const OP_GRAOS = Object.keys(EQUIP_DA_OP);
const OP_SEM_AREA = ['Beneficiamento de sementes', 'Tratamento de sementes', 'Transporte', 'Manutenção', ...OP_GRAOS];
const OP_COM_KG = ['Beneficiamento de sementes', 'Tratamento de sementes'];
const opTemArea = o => !OP_SEM_AREA.includes(o?.type);
const OP_TYPES = ['Plantio', 'Aplicação', 'Adubação', 'Colheita', 'Preparo de solo', 'Transporte', 'Secagem', 'Recebimento de grãos', 'Limpeza de secador', 'Limpeza de moega', 'Limpeza de silo', 'Beneficiamento de sementes', 'Tratamento de sementes', 'Manutenção', 'Outra'];
const OP_TYPES_TODOS = [...OP_TYPES, OP_LIMPEZA_ANTIGA]; // para listas e totais de registros antigos
const OP_STATUS = ['Programada', 'Em andamento', 'Concluída', 'Cancelada'];
const STATUS_COLOR = {'Programada': 'blue', 'Em andamento': 'green', 'Concluída': 'gray', 'Cancelada': 'red'};
// Tipos de máquina e veículo, em grupos (o campo Tipo mostra os grupos). Implemento tem cadastro próprio.
const GRUPOS_TIPO_MAQ = [
  ['Veículos', ['Caminhonete', 'Carro', 'Moto', 'Quadriciclo/UTV', 'Caminhão', 'Van/Ônibus']],
  ['Máquinas de campo', ['Trator', 'Microtrator / tobata', 'Pulverizador', 'Plantadeira', 'Distribuidor autopropelido', 'Drone de pulverização', 'Avião agrícola']],
  ['Colheita', ['Colheitadeira', 'Colhedora de forragem', 'Colhedora de cana', 'Colhedora de café', 'Colhedora de algodão']],
  ['Construção e movimentação', ['Pá carregadeira', 'Retroescavadeira', 'Escavadeira', 'Motoniveladora', 'Trator de esteira', 'Rolo compactador', 'Minicarregadeira', 'Manipulador telescópico', 'Empilhadeira']],
  ['Florestal', ['Harvester', 'Forwarder', 'Skidder', 'Feller buncher', 'Picador de madeira']],
  ['Unidade de grãos', ['Secador', 'Moega', 'Silo/Armazém', 'Beneficiamento', 'Pré-limpeza', 'Elevador / transportador', 'Tombador', 'Balança', 'Termometria / aeração']],
  ['Pecuária e leite', ['Ordenhadeira', 'Resfriador de leite', 'Fábrica de ração', 'Vagão misturador autopropelido']],
  ['Irrigação e energia', ['Pivô central', 'Carretel de irrigação', 'Motobomba / irrigação', 'Gerador', 'Compressor']],
  ['Equipamentos e ferramentas', ['Preparador de calda', 'Cortador de grama', 'Roçadeira costal', 'Motosserra', 'Lavadora de alta pressão', 'Máquina de solda']],
  ['Outros', ['Outro']]];
// Categoria de um tipo (para agrupar e filtrar as telas)
const grupoDoTipoMaq = t => GRUPOS_TIPO_MAQ.find(([, l]) => l.includes(t))?.[0] || 'Outros';
const MACHINE_TYPES = [...GRUPOS_TIPO_MAQ.flatMap(([, l]) => l), 'Implemento'];
const CARROCERIAS = ['Graneleiro', 'Caçamba', 'Pipa / tanque', 'Comboio de abastecimento', 'Baú', 'Prancha', 'Boiadeiro', 'Outra'];
// Medidor de uso: veículo de estrada conta km (odômetro); máquina conta horas (horímetro); unidade de grãos e implemento, nenhum.
// O cadastro sugere pelo tipo e pode ser trocado (ex.: caminhão com tomada de força revisado por horas).
const TIPOS_KM = ['Caminhonete', 'Carro', 'Moto', 'Caminhão', 'Van/Ônibus'];
const TIPOS_SEM_MEDIDOR = ['Secador', 'Moega', 'Silo/Armazém', 'Beneficiamento', 'Pré-limpeza', 'Elevador / transportador', 'Tombador', 'Balança', 'Termometria / aeração',
  'Ordenhadeira', 'Resfriador de leite', 'Fábrica de ração', 'Carretel de irrigação', 'Roçadeira costal', 'Motosserra', 'Lavadora de alta pressão', 'Máquina de solda', 'Outro', 'Implemento', 'Preparador de calda'];
// Sem combustível: unidade de grãos, elétricos e equipamentos sem motor (não aparecem no abastecimento)
const TIPOS_SEM_COMBUSTIVEL = ['Secador', 'Moega', 'Silo/Armazém', 'Beneficiamento', 'Pré-limpeza', 'Elevador / transportador', 'Tombador', 'Balança', 'Termometria / aeração',
  'Ordenhadeira', 'Resfriador de leite', 'Fábrica de ração', 'Pivô central', 'Carretel de irrigação', 'Preparador de calda', 'Lavadora de alta pressão', 'Máquina de solda', 'Implemento'];
const usaCombustivel = m => !!m && !TIPOS_SEM_COMBUSTIVEL.includes(m.type);
const medidorPadrao = t => TIPOS_KM.includes(t) ? 'km' : TIPOS_SEM_MEDIDOR.includes(t) ? 'nenhum' : 'horas';
// Cadastro antigo (sem o campo): quem já tinha horas lançadas continua no horímetro
const medidorDe = m => !m || m.type === 'Implemento' ? 'nenhum' : ['horas', 'km', 'nenhum'].includes(m.medidor) ? m.medidor : Number(m.hours) > 0 ? 'horas' : medidorPadrao(m.type);
const porKm = m => medidorDe(m) === 'km';
const temMedidor = m => medidorDe(m) !== 'nenhum';
const unidMed = m => porKm(m) ? 'km' : 'h';
const nomeMed = m => porKm(m) ? 'odômetro' : 'horímetro';
const NomeMed = m => porKm(m) ? 'Odômetro' : 'Horímetro';
const avisoRevisao = m => porKm(m) ? 500 : SERVICE_WARN_HOURS;
const LOT_STATUS = ['Em campo', 'Colhido', 'Em beneficiamento', 'Aguardando análise', 'Aprovado', 'Reprovado', 'Expedido'];
const LOT_COLOR = {'Em campo': 'green', 'Colhido': 'blue', 'Em beneficiamento': 'purple', 'Aguardando análise': 'orange', 'Aprovado': 'green', 'Reprovado': 'red', 'Expedido': 'gray'};
const UNITS = ['L', 'mL', 'kg', 'g', 't', 'sc', 'un', 'dose', 'm³', 'big bag'];
const SERVICE_WARN_HOURS = 25;

const fieldName = id => find('fields', id)?.name || '';
const machineName = id => find('machines', id)?.name || '';
const opPlace = op => fieldName(op.fieldId) || op.place || 'Local não informado';
// Em aberto = aberta, em execução ou a conferir (a programada para uma data futura não deixa a máquina “em manutenção”;
// o pedido aguardando autorização e o recusado também não — o pedido só conta quando a máquina ficou parada)
const MANUT_FORA_ABERTA = ['Concluída', 'Programada', 'Aguardando autorização', 'Recusada'];
const openMaintenances = machineId => db.maintenances.filter(m => !MANUT_FORA_ABERTA.includes(m.status) && (!machineId || m.machineId === machineId));
const pedidoParado = machineId => db.maintenances.some(m => m.status === 'Aguardando autorização' && m.parada === 'Sim' && m.machineId === machineId);
const manutProgramadas = machineId => db.maintenances.filter(m => m.status === 'Programada' && (!machineId || m.machineId === machineId));
const isInactive = m => m.state === 'Inativa';
const machineStatus = m => openMaintenances(m.id).length || pedidoParado(m.id) ? 'Em manutenção' : (isInactive(m) ? 'Inativa' : 'Disponível');
const hoursToService = m => (Number(m.nextService) || 0) - (Number(m.hours) || 0);
const diasAte = iso => Math.round((new Date(iso + 'T12:00:00') - new Date(today() + 'T12:00:00')) / 864e5);
// Revisão por tempo: a cada N meses desde a última preventiva concluída (ou desde quando o prazo foi cadastrado)
function revisaoTempo(m) {
  const n = Number(m.revMeses); if (!(n > 0)) return null;
  const ult = db.maintenances.filter(x => x.machineId === m.id && x.kind !== 'Corretiva' && x.status === 'Concluída').map(x => x.doneDate || x.date).filter(Boolean).sort().at(-1) || m.revDesde || '';
  if (!ult) return null;
  const d = new Date(ult + 'T12:00:00'); d.setMonth(d.getMonth() + n);
  const vence = isoDate(d); return {vence, dias: diasAte(vence), desde: ult, meses: n};
}
// Documentos do veículo com vencimento (aviso 30 dias antes)
const DOCS_MAQ = [['docLicenciamento', 'Licenciamento (CRLV)'], ['docIpva', 'IPVA'], ['docSeguro', 'Seguro'], ['docTacografo', 'Aferição do tacógrafo']];
const docsMaquina = m => DOCS_MAQ.filter(([k]) => m[k]).map(([k, nome]) => ({k, nome, vence: m[k], dias: diasAte(m[k])}));
const stockLow = s => Number(s.min) > 0 && Number(s.qty) <= Number(s.min);

function alerts() {
  const list = [];
  db.stock.filter(stockLow).forEach(s => list.push({color: 'red', icon: '!', title: `Estoque baixo: ${s.name}`, text: `Saldo ${num(s.qty)} ${s.unit} (mínimo ${num(s.min)} ${s.unit}).`, route: 'estoque'}));
  const prevRev = m => typeof previsaoRevisao === 'function' ? previsaoRevisao(m) : null;
  db.machines.filter(m => !isInactive(m) && Number(m.nextService) > 0 && (hoursToService(m) <= avisoRevisao(m) || prevRev(m)?.dias <= 7)).forEach(m => {
    const left = hoursToService(m), pr = prevRev(m);
    const pct = Math.max(0, Math.min(100, 100 - (left / (Number(m.interval) || 250)) * 100));
    const u = unidMed(m);
    list.push({color: 'orange', icon: '⚙', title: left <= 0 ? `Revisão vencida: ${m.name}` : `Revisão em ${num(left)} ${u}: ${m.name}`, text: `${NomeMed(m)} em ${num(m.hours)} ${u}; revisão programada para ${num(m.nextService)} ${u}.${pr?.data && left > 0 ? ` Pelo ritmo de uso (~${um1(pr.ritmo)} ${u}/dia), por volta de ${fmtDate(pr.data)}.` : ''}`, progress: pct, route: 'maquinas',
      acao: openMaintenances(m.id).length ? null : {act: 'rev-abrir', id: m.id, label: 'Abrir revisão'}});
  });
  db.machines.filter(m => !isInactive(m)).forEach(m => {
    const rt = revisaoTempo(m);
    if (rt && rt.dias <= 15 && !(Number(m.nextService) > 0 && hoursToService(m) <= avisoRevisao(m))) list.push({color: rt.dias < 0 ? 'red' : 'orange', icon: '⚙', title: rt.dias < 0 ? `Revisão vencida pelo tempo: ${m.name}` : `Revisão pelo tempo em ${rt.dias} ${rt.dias === 1 ? 'dia' : 'dias'}: ${m.name}`, text: `A cada ${rt.meses} ${rt.meses === 1 ? 'mês' : 'meses'}; última em ${fmtDate(rt.desde)}, vence em ${fmtDate(rt.vence)}.`, route: 'maquinas', acao: openMaintenances(m.id).length ? null : {act: 'rev-abrir', id: m.id, label: 'Abrir revisão'}});
    docsMaquina(m).filter(d => d.dias <= 30).forEach(d => list.push({color: d.dias < 0 ? 'red' : 'orange', icon: '📄', title: `${d.nome} ${d.dias < 0 ? 'vencido' : d.dias === 0 ? 'vence hoje' : `vence em ${d.dias} ${d.dias === 1 ? 'dia' : 'dias'}`}: ${m.name}`, text: `${m.placa ? `Placa ${m.placa} • ` : ''}vencimento ${fmtDate(d.vence)}. Atualize a data em Editar depois de renovar.`, route: 'maquinas'}));
  });
  manutProgramadas().forEach(mt => { const d = mt.dataPrevista ? diasEntre(today(), mt.dataPrevista) : null; if (d == null || d > 7) return;
    list.push({color: d < 0 ? 'red' : 'orange', icon: '⚙', title: `${d < 0 ? 'Manutenção programada atrasada' : d === 0 ? 'Manutenção programada para hoje' : `Manutenção programada em ${d} ${d === 1 ? 'dia' : 'dias'}`}: ${machineName(mt.machineId) || 'equipamento'}`, text: `${mt.description || mt.kind} — ${fmtDate(mt.dataPrevista)}.`, route: 'maquinas', acao: {act: 'mt-iniciar', id: mt.id, label: '▶ Iniciar'}}); });
  openMaintenances().forEach(mt => list.push({color: 'orange', icon: '⚙', title: `Manutenção aberta: ${machineName(mt.machineId) || 'máquina'}`, text: `${mt.kind} — ${mt.description || 'sem descrição'} (desde ${fmtDate(mt.date)}).`, route: 'maquinas'}));
  db.lots.filter(l => l.status === 'Aguardando análise').forEach(l => list.push({color: 'purple', icon: '⌁', title: `Lote aguardando análise: ${l.code}`, text: 'Registre o resultado de germinação/vigor.', route: 'lotes/' + l.id}));
  db.operations.filter(o => o.status === 'Programada' && o.date && o.date < today()).forEach(o => list.push({color: 'red', icon: '◷', title: `Operação atrasada: ${o.type} — ${opPlace(o)}`, text: `Programada para ${fmtDate(o.date)}.`, route: 'operacoes'}));
  return list;
}

// ---------- Interface: elementos gerais ----------
const root = document.documentElement, sidebar = $('#sidebar'), overlay = $('#overlay'), modal = $('#modal'), dialog = $('#dialog'), toastEl = $('#toast'), view = $('#view');
let toastTimer, toastErroAte = 0;
// erro = true: o aviso fica ~4 s e as mensagens comuns desse intervalo não o substituem
function showToast(message, erro = false) {
  const agora = Date.now();
  if (!erro && agora < toastErroAte) return;
  if (erro) toastErroAte = agora + 4000;
  toastEl.textContent = message; toastEl.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), erro ? 4500 : 2800);
}
save(); // grava migrações do banco (agora o aviso de armazenamento cheio já pode ser exibido)
// Temas: Noturno, Claro, Campo (claro de alto contraste, para ler no sol) e Automático (Campo de dia, Noturno à noite)
const TEMAS = [['dark', 'Noturno'], ['light', 'Claro'], ['campo', 'Campo — alto contraste para sol forte'], ['auto', 'Automático — Campo de dia, Noturno à noite']];
let temaEscolhido = TEMAS.some(([t]) => t === safeStorage.get('agro-theme')) ? safeStorage.get('agro-theme') : 'light'; // padrão: Claro (o escuro fica como opção)
const temaAtual = () => temaEscolhido === 'auto' ? (new Date().getHours() >= 6 && new Date().getHours() < 18 ? 'campo' : 'dark') : temaEscolhido;
const ICONE_SOL = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.5 1.5M17.2 17.2l1.5 1.5M5.3 18.7l1.5-1.5M17.2 6.8l1.5-1.5"/></svg>';
const ICONE_LUA = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/></svg>';
const ICONE_CAMPO = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="12" r="5.2" style="fill:currentColor"/><path d="M12 1.8v3M12 19.2v3M1.8 12h3M19.2 12h3M4.8 4.8l2.1 2.1M17.1 17.1l2.1 2.1M4.8 19.2l2.1-2.1M17.1 6.9l2.1-2.1" style="stroke-width:2.4"/></svg>';
const ICONE_AUTO = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18z" style="fill:currentColor"/><circle cx="12" cy="12" r="9"/></svg>';
function iconeTema() {
  const b = $('#themeBtn'), nome = TEMAS.find(([t]) => t === temaEscolhido)[1];
  b.innerHTML = {dark: ICONE_LUA, light: ICONE_SOL, campo: ICONE_CAMPO, auto: ICONE_AUTO}[temaEscolhido];
  b.title = `Tema: ${nome}. Toque para trocar.`; b.setAttribute('aria-label', b.title);
}
function aplicarTema() { const t = temaAtual(); root.dataset.theme = t === 'campo' ? 'light' : t; root.classList.toggle('modo-campo', t === 'campo'); iconeTema(); document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'dark' ? '#0a2134' : '#ffffff'); }
$('#themeBtn').onclick = () => {
  const i = TEMAS.findIndex(([t]) => t === temaEscolhido); temaEscolhido = TEMAS[(i + 1) % TEMAS.length][0];
  safeStorage.set('agro-theme', temaEscolhido); aplicarTema(); showToast('Tema: ' + TEMAS.find(([t]) => t === temaEscolhido)[1]);
};
aplicarTema(); setInterval(() => { if (temaEscolhido === 'auto') aplicarTema(); }, 600000);
const closeMenu = () => { sidebar.classList.remove('open'); overlay.classList.remove('show'); marcarTrilho(); };
const openMenu = () => { sidebar.classList.add('open'); overlay.classList.add('show'); marcarTrilho(); };
// Menu lateral recolhível: no computador e tablet deitado vira uma faixa estreita (escolha guardada);
// no tablet em pé fica sempre estreito e abre por cima do conteúdo
const trilho = Object.assign(document.createElement('button'), {className: 'menu-trilho', type: 'button'});
sidebar.prepend(trilho);
const telaMedia = () => matchMedia('(min-width: 761px) and (max-width: 900px)').matches;
function marcarTrilho() {
  const fechado = telaMedia() ? !sidebar.classList.contains('open') : root.classList.contains('menu-recolhido');
  trilho.textContent = fechado ? '☰' : '«';
  trilho.setAttribute('aria-label', fechado ? 'Mostrar o menu' : 'Recolher o menu'); trilho.title = trilho.getAttribute('aria-label');
}
trilho.onclick = () => {
  if (telaMedia()) { if (sidebar.classList.contains('open')) closeMenu(); else openMenu(); return; }
  root.classList.toggle('menu-recolhido');
  safeStorage.set('agro-menu', root.classList.contains('menu-recolhido') ? 'recolhido' : '');
  marcarTrilho();
};
if (safeStorage.get('agro-menu') === 'recolhido') root.classList.add('menu-recolhido');
matchMedia('(min-width: 761px) and (max-width: 900px)').addEventListener?.('change', () => { closeMenu(); });
marcarTrilho();
$('#menuBtn').onclick = openMenu; $('#moreBtn').onclick = openMenu; overlay.onclick = closeMenu;
$('#bellBtn').onclick = () => { safeStorage.set('agro-hoje-aberto', '1'); go('inicio', 'hojeFazer'); };
$$('[data-route]').forEach(b => b.addEventListener('click', () => { go(b.dataset.route); closeMenu(); }));
$('#date').textContent = new Date().toLocaleDateString('pt-BR', {weekday: 'long', day: '2-digit', month: 'long'});
$('#searchForm').onsubmit = e => { e.preventDefault(); const q = $('#searchInput').value.trim(); if (q) { go('busca/' + encodeURIComponent(q)); $('#searchInput').blur(); } };
function applySettings() {
  $('#farmName').textContent = db.settings.farm || 'Minha fazenda';
  const initials = (db.settings.owner || db.settings.farm || 'MercaPlant').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  $('#avatar').textContent = initials || 'NA';
}
applySettings();

// ---------- Modal e formulários genéricos ----------
function closeModal() { modal.classList.remove('open'); dialog.innerHTML = ''; descartarAte = 0; }
// Campo alterado pelo usuário desde que o diálogo abriu (valor diferente do original)
const tocados = new WeakSet();
['input', 'change'].forEach(t => dialog.addEventListener(t, e => tocados.add(e.target)));
const modalAlterado = () => $$('input, select, textarea', dialog).some(el => tocados.has(el) && (el.type === 'checkbox' || el.type === 'radio' ? el.checked !== el.defaultChecked : el.tagName === 'SELECT' ? [...el.options].some(o => o.selected !== o.defaultSelected) : el.value !== el.defaultValue));
// Toque fora, Esc ou voltar do Android: com dados digitados, só fecha se repetir em até 3 s (Cancelar fecha direto)
let descartarAte = 0;
function pedirFecharModal() {
  if (modalAlterado() && Date.now() > descartarAte) { descartarAte = Date.now() + 3000; showToast('Descartar o que foi digitado? Repita para descartar ou toque em Cancelar.'); return; }
  closeModal();
}
modal.addEventListener('click', e => { if (e.target === modal) pedirFecharModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && modal.classList.contains('open')) pedirFecharModal(); });
// Botão voltar do Android (MainActivity): fecha diálogo ou menu antes de voltar a tela; true = tratado aqui
window.voltarApp = () => {
  if (modal.classList.contains('open')) { pedirFecharModal(); return true; }
  if (sidebar.classList.contains('open')) { closeMenu(); return true; }
  return false;
};

// Número digitado no padrão brasileiro: "1250", "1250,5", "1.250,50", "1250.5" (ponto decimal só sem 3 dígitos depois dele).
// "1.250" (ponto + 3 dígitos, sem vírgula) é ambíguo: undefined, como texto inválido.
const ambiguoBR = t => /^-?[1-9]\d{0,2}\.\d{3}$/.test(String(t ?? '').trim());
function numeroBR(str) {
  const t = String(str ?? '').trim();
  let s = null;
  if (/^-?\d+$|^-?\d*,\d+$/.test(t)) s = t.replace(',', '.');
  else if (/^-?\d*\.\d+$/.test(t) && (!/\.\d{3}$/.test(t) || /^-?0?\./.test(t))) s = t;
  else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t) && !ambiguoBR(t)) s = t.replace(/\./g, '').replace(',', '.');
  const n = s === null ? NaN : Number(s);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Abre um formulário.
 * fields: [{k, label, type, options, required, full, hint, step, placeholder}]
 * onSubmit(values) → retorna string de erro para manter aberto, ou nada para fechar.
 */
// Campos: mais: true → ficam em “Mais opções” (recolhido); mostrarSe: [campo, valor ou lista] → só aparece quando o outro campo tem esse valor
//   mostrarSeAlgum: [[campo, valor], [outro, valor]] → aparece quando QUALQUER uma das condições vale (ex.: placa: medidor em km OU tipo veículo)
// Ganchos dos formulários (agil.js): FORM_PRE ajusta campos e valores antes de abrir; FORM_POS age no formulário aberto
const FORM_PRE = [], FORM_POS = [];
// Conferência de valores fora do comum (conferir.js): devolve um aviso; salvar de novo confirma
const FORM_CONFERIR = [];
const normSug = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
function openForm(cfg) {
  cfg.values = cfg.values || {};
  FORM_PRE.forEach(h => { try { h(cfg); } catch (e) { console.warn(e); } });
  const {title, sub, fields, values, submit = 'Salvar', onSubmit, maisRotulo = 'Mais opções'} = cfg;
  // Sugestões (lista ao digitar): nomes já usados ou cadastrados; com canon, o que bate (sem acento/maiúscula) é gravado igual ao da lista
  const sugDe = f => f.sugestoes ? [...new Set((typeof f.sugestoes === 'function' ? f.sugestoes() : f.sugestoes).map(x => String(x || '').trim()).filter(Boolean))] : [];
  const input = f => {
    const v = values[f.k] ?? f.default ?? '';
    const common = `name="${f.k}" id="f_${f.k}" ${f.required ? 'required' : ''}`;
    if (f.type === 'select') {
      const opts = (typeof f.options === 'function' ? f.options() : f.options).map(o => typeof o === 'string' ? {value: o, label: o} : o);
      // Valor gravado que não está mais entre as opções (máquina inativa/removida, talhão excluído): mantém em vez de trocar em silêncio
      if (v !== '' && !opts.some(o => String(o.value) === String(v))) opts.unshift({value: v, label: f.labelAusente?.(v) || '(registro removido ou inativo)'});
      const opt = o => `<option value="${esc(o.value)}" ${String(o.value) === String(v) ? 'selected' : ''}>${esc(o.label)}</option>`;
      // Opções com grupo: mostradas em grupos (optgroup), na ordem em que vieram
      const html = opts.some(o => o.grupo) ? opts.reduce((acc, o) => { const g = o.grupo || ''; if (!acc.length || acc.at(-1)[0] !== g) acc.push([g, []]); acc.at(-1)[1].push(o); return acc; }, []).map(([g, l]) => g ? `<optgroup label="${esc(g)}">${l.map(opt).join('')}</optgroup>` : l.map(opt).join('')).join('') : opts.map(opt).join('');
      return `<select ${common}>${f.required ? '' : `<option value="">${esc(f.vazio || '—')}</option>`}${html}</select>`; // vazio: rótulo da opção em branco (ex.: Sede da fazenda)
    }
    if (f.type === 'textarea') return `<textarea ${common} rows="3" placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea>`;
    // Números como texto (o campo numérico do navegador lê "1.250" como 1,25 e "1250,50" como 125050): lidos por numeroBR
    if (f.type === 'number') return `<input ${common} type="text" inputmode="decimal" autocomplete="off" value="${esc(typeof v === 'number' ? String(v).replace('.', ',') : v)}" placeholder="${esc(f.placeholder || '')}">`;
    const sug = sugDe(f);
    return `<input ${common} type="${f.type || 'text'}" value="${esc(v)}" ${f.min != null ? `min="${f.min}"` : ''} placeholder="${esc(f.placeholder || '')}"${sug.length ? ` list="dl_${f.k}" autocomplete="off"` : ''}>${sug.length ? `<datalist id="dl_${f.k}">${sug.map(x => `<option value="${esc(x)}">`).join('')}</datalist>` : ''}`;
  };
  const campo = f => `<div class="field ${f.full || f.type === 'textarea' ? 'full' : ''}"${f.mostrarSe ? ` data-se="${esc((typeof f.mostrarSe[0] === 'string' ? [f.mostrarSe] : f.mostrarSe).map(([c, v]) => c + '=' + [].concat(v).join('|')).join(';'))}"` : ''}${f.mostrarSeAlgum ? ` data-se-ou="${esc(f.mostrarSeAlgum.map(([c, v]) => c + '=' + [].concat(v).join('|')).join(';'))}"` : ''}><label for="f_${f.k}">${esc(f.label)}${f.required ? ' *' : ''}</label>${input(f)}${f.hint ? `<span class="hint">${esc(f.hint)}</span>` : ''}</div>`;
  const mais = fields.filter(f => f.mais);
  dialog.innerHTML = `<h3>${esc(title)}</h3>${sub ? `<p class="sub">${esc(sub)}</p>` : ''}<form novalidate><div class="form">${fields.filter(f => !f.mais).map(campo).join('')}</div>${mais.length ? `<details class="form-mais"><summary>${esc(maisRotulo)}</summary><div class="form">${mais.map(campo).join('')}</div></details>` : ''}<div class="actions"><button type="button" class="secondary" data-close>Cancelar</button><button class="primary" type="submit">${esc(submit)}</button></div></form>`;
  const form = $('form', dialog);
  $('[data-close]', dialog).onclick = closeModal;
  // Erro de um campo numérico: aparece abaixo do campo e no aviso do navegador
  const marcar = (el, msg) => { el.setCustomValidity(msg); let s = el.parentElement.querySelector('.erro-campo'); if (!s && msg) { s = Object.assign(document.createElement('span'), {className: 'hint erro-campo'}); s.style.color = 'var(--red)'; el.after(s); } if (s) s.textContent = msg; };
  form.addEventListener('input', e => { if (e.target.parentElement?.querySelector('.erro-campo')) marcar(e.target, ''); });
  // Campos condicionais: escondidos (e fora da validação) enquanto a condição não vale
  // Condições: "campo=valor|valor2;outro=!valor" (todas valem; "!x" = diferente de x; campo escondido não conta)
  const vale = cond => { const [c, vs] = cond.split('='), ctl = form.elements[c]; if (!ctl || ctl.closest('.field')?.hidden) return false; return vs.split('|').some(x => x.startsWith('!') ? ctl.value !== x.slice(1) : ctl.value === x); };
  const aplicarSe = () => { for (let i = 0; i < 3; i++) form.querySelectorAll('[data-se],[data-se-ou]').forEach(d => { const vis = (!d.dataset.se || d.dataset.se.split(';').every(vale)) && (!d.dataset.seOu || d.dataset.seOu.split(';').some(vale)); d.hidden = !vis; d.querySelectorAll('input,select,textarea').forEach(el => { el.disabled = !vis; }); }); };
  form.addEventListener('change', aplicarSe); aplicarSe();
  form.onsubmit = e => {
    e.preventDefault();
    const out = {};
    fields.forEach(f => {
      const el = form.elements[f.k], raw = el.value.trim();
      if (f.type !== 'number') { const igual = f.canon && raw ? sugDe(f).find(x => normSug(x) === normSug(raw)) : ''; out[f.k] = igual || raw; return; }
      const n = raw === '' ? '' : numeroBR(raw);
      marcar(el, n === undefined ? (ambiguoBR(raw) ? `Valor ambíguo: escreva ${raw.replace('.', '')} ou ${raw},00` : 'Número inválido') : n !== '' && f.min != null && n < f.min ? `O valor mínimo é ${num(f.min)}` : '');
      out[f.k] = n;
    });
    if (!form.checkValidity()) { const inv = form.querySelector(':invalid'); const det = inv?.closest('details'); if (det) det.open = true; form.reportValidity(); if (inv?.validity.customError) showToast(inv.validationMessage); return; }
    const aviso = FORM_CONFERIR.map(h => { try { return h(cfg, out) || ''; } catch (e) { console.warn(e); return ''; } }).find(Boolean);
    if (aviso && form.dataset.conferido !== aviso) { form.dataset.conferido = aviso; showToast(`${aviso} Se estiver certo, toque em ${submit} de novo.`, true); return; }
    const err = onSubmit(out);
    if (err) { showToast(err, true); return; }
    closeModal(); render();
  };
  modal.classList.add('open');
  FORM_POS.forEach(h => { try { h(cfg, form); } catch (e) { console.warn(e); } });
  // Foca o primeiro campo só se o usuário ainda não tocou em outro (evita mandar o texto para o campo errado)
  setTimeout(() => { if (!dialog.contains(document.activeElement)) form.elements[0]?.focus(); }, 50);
}

function confirmDialog(message, onYes, yesLabel = 'Excluir') {
  dialog.innerHTML = `<h3>Confirmar</h3><p>${esc(message)}</p><div class="actions"><button class="secondary" data-close>Cancelar</button><button class="primary" style="background:var(--red);box-shadow:none" data-yes>${esc(yesLabel)}</button></div>`;
  $('[data-close]', dialog).onclick = closeModal;
  $('[data-yes]', dialog).onclick = () => { onYes(); closeModal(); render(); };
  modal.classList.add('open');
}

// ---------- Formulários de cada entidade ----------
const fieldOptions = () => db.fields.map(f => ({value: f.id, label: f.name}));
// Máquinas para a operação: na unidade de grãos só secador, moega e silo; no campo, as máquinas (implemento tem campo próprio)
const TIPOS_GRAOS_EQUIP = ['Secador', 'Moega', 'Silo/Armazém'];
const rotuloMaquina = m => temMedidor(m) ? `${m.name} (${num(m.hours)} ${unidMed(m)})` : m.name;
const OP_QUALQUER_MAQ = ['Manutenção', 'Outra'];
// Máquinas que servem para cada operação de campo (tipo “Outro” sempre aparece)
const MAQ_DA_OP = {'Plantio': ['Trator', 'Microtrator / tobata', 'Plantadeira'], 'Aplicação': ['Trator', 'Microtrator / tobata', 'Pulverizador', 'Drone de pulverização', 'Avião agrícola'], 'Adubação': ['Trator', 'Microtrator / tobata', 'Plantadeira', 'Distribuidor autopropelido', 'Drone de pulverização', 'Avião agrícola'], 'Preparo de solo': ['Trator', 'Microtrator / tobata', 'Trator de esteira', 'Motoniveladora', 'Pá carregadeira', 'Escavadeira', 'Rolo compactador'], 'Colheita': ['Colheitadeira', 'Colhedora de forragem', 'Colhedora de cana', 'Colhedora de café', 'Colhedora de algodão', 'Harvester', 'Forwarder', 'Trator', 'Caminhão'], 'Transporte': ['Caminhão', 'Trator', 'Caminhonete', 'Van/Ônibus', 'Quadriciclo/UTV', 'Pá carregadeira', 'Forwarder', 'Skidder'], 'Beneficiamento de sementes': ['Beneficiamento', 'Pré-limpeza'], 'Tratamento de sementes': ['Beneficiamento']};
const maqServe = (tipoOp, tm) => typeof tipoOp !== 'string' || OP_QUALQUER_MAQ.includes(tipoOp) ? true : EQUIP_DA_OP[tipoOp] ? EQUIP_DA_OP[tipoOp].includes(tm) : MAQ_DA_OP[tipoOp] ? MAQ_DA_OP[tipoOp].includes(tm) || tm === 'Outro' : !TIPOS_GRAOS_EQUIP.includes(tm);
const machineOptions = (tipoOp, manter) => db.machines.filter(m => m.type !== 'Implemento' && ((!isInactive(m) && maqServe(tipoOp, m.type)) || (manter && m.id === manter)))
  .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR', {numeric: true})).map(m => ({value: m.id, label: rotuloMaquina(m)}));
// Campos do formulário de operação conforme o tipo: só aparece o que vale para aquela operação.
// talhao: 'sim' | 'origem' (opcional, de onde veio o grão) | 'nao'; local: rótulo ou '' (sem local); maquina: rótulo ou '' ; obrig: máquina obrigatória
const OP_LAVOURA = ['Plantio', 'Aplicação', 'Adubação', 'Colheita', 'Preparo de solo'];
function camposDaOp(t) {
  const equip = EQUIP_DA_OP[t];
  if (equip) {
    const nome = equip.length > 1 ? 'Secador, moega ou silo' : equip[0] === 'Silo/Armazém' ? 'Silo / armazém' : equip[0];
    return {talhao: ['Secagem', 'Recebimento de grãos'].includes(t) ? 'origem' : 'nao', local: '', maquina: nome, obrig: true, implemento: false, area: false, kg: false,
      notas: t === 'Secagem' ? 'Ex.: umidade de entrada e saída, lenha usada…' : t === 'Recebimento de grãos' ? 'Ex.: cargas recebidas, placa, observações…' : 'Ex.: pó e palha retirados, fosso, dutos, sem focos de insetos…'};
  }
  if (OP_LAVOURA.includes(t)) return {talhao: 'sim', local: 'Local (sem talhão)', maquina: {'Aplicação': 'Pulverizador, drone ou trator', 'Plantio': 'Trator / plantadeira', 'Adubação': 'Trator / distribuidor', 'Colheita': 'Colheitadeira / colhedora', 'Preparo de solo': 'Trator'}[t] || 'Máquina', implemento: true, area: true, kg: t === 'Plantio',
    notas: t === 'Plantio' ? 'Ex.: cultivar, população, espaçamento, adubo de base…' : t === 'Colheita' ? 'Ex.: umidade, perdas, destino das cargas…' : t === 'Preparo de solo' ? 'Ex.: profundidade, condição do solo…' : 'Ex.: produto, dose, vazão, condições do tempo…'};
  if (t === 'Transporte') return {talhao: 'origem', local: 'Origem / destino', maquina: 'Caminhão / trator', implemento: true, area: false, kg: false, notas: 'Ex.: o que foi levado, quantidade, destino…'};
  if (OP_COM_KG.includes(t)) return {talhao: 'nao', local: 'Local', maquina: 'Máquina / equipamento', implemento: false, area: false, kg: true, notas: t === 'Tratamento de sementes' ? 'Ex.: produtos e doses do tratamento, lote…' : 'Ex.: lote, peneira, descarte…'};
  if (t === 'Manutenção') return {talhao: 'nao', local: 'Local (opcional)', maquina: 'Máquina', obrig: true, implemento: false, area: false, kg: false, notas: 'Ex.: serviço feito, peças trocadas…', dica: 'Para registrar custo, peças e o plano de revisões, use Máquinas → Manutenção.'};
  return {talhao: 'sim', local: 'Local (sem talhão)', maquina: 'Máquina', implemento: true, area: true, kg: false, notas: 'Descreva a operação'};
}
// Rótulo para máquina inativa que já está gravada no registro
const maquinaAusente = id => { const m = find('machines', id); return m ? `${m.name} (inativa)` : '(máquina removida)'; };
const stockOptions = () => db.stock.map(s => ({value: s.id, label: `${s.name} — ${num(s.qty)} ${s.unit}`}));

let avisoColheitaOk = '';
// ---------- Cultura pelo plantio e pela colheita ----------
const opPlantio = t => /^(plantio|replantio|semeadura)/i.test(String(t || ''));
const opComCultura = t => opPlantio(t) || /^colheita/i.test(String(t || ''));
/** Plantio em cima de outra cultura plantada há menos de 150 dias: confirma antes de trocar a cultura do talhão. */
const culturaIgual = (a, b) => (typeof culturaNorm === 'function' ? culturaNorm(a) === culturaNorm(b) : String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase());
function culturaTrocaAviso(o) {
  const f = find('fields', o.fieldId), cu = typeof culturaCanon === 'function' ? culturaCanon(o.cultura) : String(o.cultura || '').trim();
  if (!f || !cu || !opPlantio(o.type) || !f.crop || culturaIgual(f.crop, cu) || !f.plantingDate) return '';
  if (diasEntreAuto(f.plantingDate, o.date || today()) > 150) return ''; // safra nova
  return typeof pedirConfirmacao === 'function' ? pedirConfirmacao(`cult|${f.id}|${cu}`, `${f.name} está com ${f.crop} plantada em ${fmtDate(f.plantingDate)}: a cultura do talhão vai mudar para ${cu}`) : '';
}
/** Plantio (em andamento ou concluído): a cultura, a cultivar e a safra vão para o talhão; ao concluir, a data de plantio.
 *  Colheita: se o talhão estava sem cultura, fica com a colhida. */
function culturaNoTalhao(o) {
  const f = o.fieldId && find('fields', o.fieldId), cu = typeof culturaCanon === 'function' ? culturaCanon(o.cultura) : String(o.cultura || '').trim();
  if (!f || !cu || !opComCultura(o.type)) return;
  const antes = JSON.stringify([f.crop, f.cultivar, f.season, f.plantingDate]), data = o.date || today();
  const cicloNovo = !f.plantingDate || diasEntreAuto(f.plantingDate, data) > 150;
  if (opPlantio(o.type)) {
    const trocou = !f.crop || !culturaIgual(f.crop, cu);
    if (trocou || cicloNovo) { f.plantingDate = ''; f.ciclo = ''; if (trocou && !o.cultivar) f.cultivar = ''; } // outra cultura ou safra nova: o plantio começa de novo
    f.crop = cu; if (o.cultivar) f.cultivar = String(o.cultivar).trim();
    if (cicloNovo || trocou || !f.season) { const sf = typeof safraDaData === 'function' ? safraDaData(data, f.season || '') : ''; if (sf) f.season = sf; }
    if (o.status === 'Concluída' && !f.plantingDate) f.plantingDate = data;
  } else if (!f.crop) { f.crop = cu; if (!f.season && typeof safraDaData === 'function') f.season = safraDaData(data); }
  if (JSON.stringify([f.crop, f.cultivar, f.season, f.plantingDate]) !== antes) { save(); setTimeout(() => showToast(`${f.name}: ${f.crop}${f.cultivar ? ' • ' + f.cultivar : ''}${f.season ? ' • safra ' + f.season : ''}`), 2600); }
}

function operationForm(op = {}) {
  avisoColheitaOk = '';
  const travada = typeof confTravada === 'function' ? confTravada(op) : ''; if (travada) { showToast(travada, true); return; }
  // Registro antigo "Limpeza de secador/silo": abre já no tipo separado, pelo equipamento gravado
  if (op.type === OP_LIMPEZA_ANTIGA) { const tq = find('machines', op.machineId)?.type; op = {...op, type: tq === 'Moega' ? 'Limpeza de moega' : tq === 'Silo/Armazém' ? 'Limpeza de silo' : 'Limpeza de secador'}; }
  const tipoIni = op.type || null; // operação nova: o tipo vem vazio e o resto só aparece depois de escolher
  openForm({form: 'op', editando: !!op.id,
    title: op.id ? 'Editar operação' : 'Nova operação',
    values: {date: today(), time: nowTime(), status: 'Programada', ...op, cultura: op.cultura ?? (find('fields', op.fieldId)?.crop || ''), cultivar: op.cultivar ?? (find('fields', op.fieldId)?.cultivar || '')},
    fields: [
      {k: 'type', label: 'Tipo de operação', type: 'select', options: [...(op.type ? [] : [{value: '', label: 'Escolha o tipo…'}]), ...OP_TYPES], required: true, full: true},
      {k: 'machineId', label: 'Máquina', type: 'select', options: () => machineOptions(tipoIni, op.machineId), labelAusente: maquinaAusente},
      {k: 'fieldId', label: 'Talhão', type: 'select', options: fieldOptions, hint: db.fields.length ? '' : 'Cadastre talhões para selecioná-los aqui'},
      {k: 'place', label: 'Local (sem talhão)', placeholder: 'Ex.: Unidade de beneficiamento'},
      // Plantio e colheita: a cultura vai para o talhão (o mapa e os relatórios mostram na hora)
      {k: 'cultura', label: 'Cultura', placeholder: 'Ex.: Soja', sugestoes: () => typeof culturasUsadas === 'function' ? culturasUsadas() : [], canon: true},
      {k: 'cultivar', label: 'Cultivar', placeholder: 'Ex.: BMX Zeus (opcional)'},
      ...(typeof implementoOptions === 'function' ? [{k: 'implementoId', label: 'Implemento', type: 'select', options: () => implementoOptions(tipoIni), labelAusente: maquinaAusente, hint: db.machines.some(m => m.type === 'Implemento') ? ' ' : 'Nenhum implemento cadastrado: cadastre em Máquinas → Implementos.'}] : []),
      {k: 'date', label: 'Data', type: 'date', required: true},
      {k: 'time', label: 'Horário', type: 'time'},
      {k: 'status', label: 'Situação', type: 'select', options: OP_STATUS, required: true},
      {k: 'area', label: 'Área trabalhada (ha)', type: 'number', min: 0},
      {k: 'kg', label: 'Quantidade de sementes (kg)', type: 'number', min: 0},
      {k: 'operator', label: 'Operador / equipe'},
      {k: 'notes', label: 'Observações', type: 'textarea', placeholder: 'Insumos, dose, condições do tempo...', mais: true}
    ],
    onSubmit: v => {
      const semComprovar = typeof confValidarEdicao === 'function' ? confValidarEdicao(op, v) : ''; if (semComprovar) return semComprovar;
      const c = camposDaOp(v.type);
      // Limpa o que não vale para o tipo (campos escondidos não são gravados)
      if (c.talhao === 'nao') v.fieldId = ''; if (!c.local || (c.talhao === 'sim' && v.fieldId)) v.place = '';
      if (!c.implemento) v.implementoId = ''; if (!c.area) v.area = ''; if (!c.kg) v.kg = '';
      if (!opComCultura(v.type) || !v.fieldId) { v.cultura = ''; v.cultivar = ''; } else if (!opPlantio(v.type)) v.cultivar = '';
      if (opComCultura(v.type) && v.fieldId && v.status !== 'Programada') { const tc = culturaTrocaAviso({...op, ...v}); if (tc) return tc; }
      if (c.obrig && !v.machineId) return `Informe ${c.maquina === 'Máquina' ? 'a máquina' : EQUIP_DA_OP[v.type] ? 'o equipamento: ' + c.maquina.toLowerCase() : 'a máquina'}`;
      if (c.talhao === 'sim' && !v.fieldId && !v.place) return 'Informe o talhão ou o local da operação';
      if (OP_COM_KG.includes(v.type) && !v.place && !v.machineId) return 'Informe o local ou a máquina';
      const lib = v.type === 'Colheita' && v.fieldId && typeof liberacaoColheita === 'function' ? liberacaoColheita(v.fieldId) : null;
      if (lib && v.date < lib.libera && avisoColheitaOk !== v.fieldId + v.date) { avisoColheitaOk = v.fieldId + v.date; return `Atenção: ${fieldName(v.fieldId)} está na carência de ${lib.a.produto} (aplicado em ${fmtDate(lib.a.date)}); a colheita só está liberada a partir de ${fmtDate(lib.libera)}. Toque em salvar de novo para registrar mesmo assim.`; }
      // Precisão: a mesma máquina (ou implemento) em duas operações em andamento conta as horas duas vezes
      if (v.status === 'Em andamento' && op.status !== 'Em andamento' && typeof opMaquinaOcupada === 'function') { const oc = opMaquinaOcupada({...op, ...v}); if (oc) return oc; }
      // Área maior que o talhão (5% de folga): confirma antes de gravar
      if (v.status === 'Concluída' && typeof opAreaAcima === 'function') { const ac = opAreaAcima({...op, ...v}, v.area); if (ac) return ac; }
      // Programar em vários talhões de uma vez: uma operação para cada talhão marcado
      const outros = !op.id && v.status === 'Programada' && c.talhao === 'sim' && v.fieldId ? $$('[data-op-talhoes] input:checked', dialog).map(x => x.value).filter(id => id !== v.fieldId) : [];
      const boxM = $('[data-op-maqs]', dialog);
      v.maquinas = boxM && !boxM.hidden ? $$('input:checked', boxM).map(x => x.value).filter(id => id && id !== v.machineId) : [];
      const item = {...op, ...v, id: op.id || uid(), createdAt: op.createdAt || new Date().toISOString()};
      // Produtos da operação (aplicação, adubação, plantio, tratamento de sementes)
      const errProd = typeof prodAoSalvarOp === 'function' ? prodAoSalvarOp(item, op) : ''; if (errProd) return errProd;
      upsert('operations', item);
      if (item.status !== 'Programada') culturaNoTalhao(item);
      outros.forEach(fid => { const f = find('fields', fid); if (!f) return;
        db.operations.push({...JSON.parse(JSON.stringify(item)), id: uid(), fieldId: fid, place: '', area: c.area && item.area !== '' && item.area != null && Number(f.area) > 0 ? Number(f.area) : '', createdAt: new Date().toISOString()}); });
      if (outros.length) save();
      showToast(outros.length ? `Operação programada em ${outros.length + 1} talhões` : 'Operação salva no dispositivo');
    }
  });
  // Mostra só os campos do tipo escolhido e troca a lista de máquinas/equipamentos (secagem: só secadores; moega; silo…)
  // Lista com grupos: as indicadas para o tipo primeiro, depois todas as outras cadastradas (qualquer uma pode ser escolhida)
  const opcao = o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`;
  const trocarLista = (sel, indicadas, outras = [], rotIndicadas = '', rotOutras = '') => { if (!sel) return; const atual = sel.value, todas = [...indicadas, ...outras];
    sel.innerHTML = '<option value="">—</option>' + (outras.length && indicadas.length ? `<optgroup label="${esc(rotIndicadas)}">${indicadas.map(opcao).join('')}</optgroup><optgroup label="${esc(rotOutras)}">${outras.map(opcao).join('')}</optgroup>` : todas.map(opcao).join(''));
    sel.value = todas.some(o => o.value === atual) ? atual : ''; };
  const campo = k => $('#f_' + k, dialog)?.closest('.field');
  const rotulo = (k, txt, obrig) => { const l = campo(k)?.querySelector('label'); if (l) l.textContent = txt + (obrig ? ' *' : ''); };
  const dica = (k, txt) => { const f = campo(k); if (!f) return; let h = f.querySelector('.hint'); if (!h) { h = Object.assign(document.createElement('span'), {className: 'hint'}); f.append(h); } h.textContent = txt; };
  const tipo = $('#f_type', dialog);
  // Sem tipo escolhido: só o campo do tipo. Escolhido: só os campos que valem para ele (mais data, situação, operador e observações)
  const COMUNS = ['date', 'time', 'status', 'operator'];
  const mostrar = () => {
    const t = tipo.value, semTipo = !t;
    $$('.form > .field, .form-mais', $('form', dialog)).forEach(el => { if (!el.contains(tipo)) el.classList.toggle('sem-tipo', semTipo); });
    if (semTipo) return;
    COMUNS.forEach(k => { const f = campo(k); if (f) f.hidden = false; });
    const c = camposDaOp(t), temTalhao = !!$('#f_fieldId', dialog).value;
    campo('fieldId').hidden = c.talhao === 'nao';
    rotulo('fieldId', c.talhao === 'origem' ? 'Talhão de origem (opcional)' : 'Talhão');
    campo('place').hidden = !c.local || (c.talhao === 'sim' && temTalhao);
    rotulo('place', c.local || 'Local');
    campo('area').hidden = !c.area; campo('kg').hidden = !c.kg;
    campo('cultura').hidden = !opComCultura(t) || c.talhao === 'nao'; campo('cultivar').hidden = !opPlantio(t) || c.talhao === 'nao';
    rotulo('cultura', opPlantio(t) ? 'Cultura plantada' : 'Cultura colhida');
    // Na unidade de grãos e na manutenção o equipamento vem primeiro; no campo, o talhão
    const fm = campo('machineId'), im0 = campo('implementoId');
    if (c.obrig) campo('type').after(fm); else campo('place').after(fm);
    if (im0) fm.after(im0);
    // Equipamento da unidade de grãos (secador, moega, silo): só aquele tipo. Demais operações: qualquer máquina cadastrada,
    // com as indicadas para o tipo no topo da lista
    const equip = EQUIP_DA_OP[t], indicadas = machineOptions(t, op.machineId);
    const outras = equip ? [] : machineOptions(null, op.machineId).filter(o => !indicadas.some(x => x.value === o.value));
    const minus = t.toLowerCase();
    trocarLista($('#f_machineId', dialog), indicadas, outras, `Indicadas para ${minus}`, 'Outras máquinas cadastradas');
    rotulo('machineId', c.maquina, c.obrig);
    dica('machineId', indicadas.length || outras.length ? (c.dica || '') : equip ? `Nenhum ${c.maquina.toLowerCase()} cadastrado: cadastre em Grãos → ${equip[0] === 'Silo/Armazém' ? 'Silos' : equip[0]}.` : 'Nenhuma máquina cadastrada: cadastre em Máquinas.');
    const im = $('#f_implementoId', dialog);
    if (im) { const ii = implementoOptions(t), io = implementoOptions(null).filter(o => !ii.some(x => x.value === o.value));
      trocarLista(im, ii, io, `Indicados para ${minus}`, 'Outros implementos'); campo('implementoId').hidden = !c.implemento;
      const hi = campo('implementoId').querySelector('.hint'); if (hi && db.machines.some(m => m.type === 'Implemento')) hi.textContent = ''; }
    const notas = $('#f_notes', dialog); if (notas) notas.placeholder = c.notas;
  };
  if (!op.id && db.fields.length > 1) {
    const box = Object.assign(document.createElement('details'), {className: 'field full op-talhoes'}); box.dataset.opTalhoes = '';
    box.innerHTML = `<summary>+ Programar também em outros talhões <small data-op-talhoes-n></small></summary><div class="op-talhoes-lista">${db.fields.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR', {numeric: true})).map(f => `<label class="pce-mod"><input type="checkbox" value="${esc(f.id)}"><span><b>${esc(f.name)}</b><small>${esc([f.crop, Number(f.area) > 0 ? num(f.area) + ' ha' : ''].filter(Boolean).join(' • '))}</small></span></label>`).join('')}</div><span class="hint">Cria uma operação para cada talhão marcado, com a área de cada um. Os produtos e a dose valem para todos.</span>`;
    campo('fieldId')?.after(box);
    const contar = () => { if (!box.isConnected) return; const n = $$('input:checked', box).filter(x => x.value !== $('#f_fieldId', dialog)?.value).length; $('[data-op-talhoes-n]', box).textContent = n ? `(${n} marcado${n > 1 ? 's' : ''})` : ''; };
    box.addEventListener('change', contar);
    const verTalhoes = () => { if (!box.isConnected) return; const fld = campo('fieldId'), st = $('#f_status', dialog)?.value; box.hidden = !fld || fld.hidden || !!fld.classList.contains('sem-tipo') || st !== 'Programada';
      $$('input', box).forEach(x => { const eu = x.value === $('#f_fieldId', dialog)?.value; x.disabled = eu; x.closest('label').hidden = eu; }); contar(); };
    ['#f_type', '#f_fieldId', '#f_status'].forEach(q => $(q, dialog)?.addEventListener('change', () => setTimeout(verTalhoes, 0))); verTalhoes();
  }
  // Outras máquinas na operação (ex.: na colheita, a colheitadeira + os caminhões e o trator com graneleiro).
  // Os caminhões marcados aparecem sozinhos na moega ao escolher esta colheita: placa, motorista e tara já vêm.
  const extras = db.machines.filter(m => m.state !== 'Inativa' && !['Implemento', ...TIPOS_GRAOS_EQUIP].includes(m.type))
    .sort((a, b) => Number(b.type === 'Caminhão') - Number(a.type === 'Caminhão') || String(a.name).localeCompare(String(b.name), 'pt-BR', {numeric: true}));
  if (extras.length > 1) {
    const marcadas = new Set(op.maquinas || []), box = Object.assign(document.createElement('details'), {className: 'field full op-talhoes op-maqs'}); box.dataset.opMaqs = '';
    if (marcadas.size) box.open = true;
    box.innerHTML = `<summary><span data-op-maqs-rot>+ Outras máquinas na operação</span> <small data-op-maqs-n></small></summary><div class="op-talhoes-lista">${extras.map(m => `<label class="pce-mod"><input type="checkbox" value="${esc(m.id)}" ${marcadas.has(m.id) ? 'checked' : ''}><span><b>${esc(m.name)}</b><small>${esc([m.type, m.placa].filter(Boolean).join(' • '))}</small></span></label>`).join('')}</div><span class="hint" data-op-maqs-dica></span>`;
    campo('machineId')?.after(box);
    const verMaqs = () => { if (!box.isConnected) return; const t = tipo?.value || '', fld = campo('machineId'), prin = $('#f_machineId', dialog)?.value;
      if (fld && box.previousElementSibling !== fld) fld.after(box); // a ordem dos campos muda com o tipo: fica logo abaixo da máquina principal
      box.hidden = !t || !fld || fld.hidden || camposDaOp(t).talhao === 'nao';
      const col = /^colheita/i.test(t); $('[data-op-maqs-rot]', box).textContent = col ? '+ Caminhões e outras máquinas da colheita' : '+ Outras máquinas na operação';
      $('[data-op-maqs-dica]', box).textContent = col ? 'Marque os caminhões que levam a colheita: na moega, ao escolher esta colheita, o caminhão já vem com placa, motorista e tara — só falta o peso.' : 'Para registrar todas as máquinas que trabalharam juntas.';
      $$('input', box).forEach(x => { const eu = x.value === prin; x.disabled = eu; x.closest('label').hidden = eu; });
      const n = $$('input:checked', box).filter(x => !x.disabled).length; $('[data-op-maqs-n]', box).textContent = n ? `(${n} marcada${n > 1 ? 's' : ''})` : ''; };
    box.addEventListener('change', verMaqs);
    ['#f_type', '#f_machineId'].forEach(q => $(q, dialog)?.addEventListener('change', () => setTimeout(verMaqs, 0))); verMaqs(); setTimeout(verMaqs, 0);
  }
  // Trocou o talhão: a cultura e a cultivar vêm do talhão novo (se a pessoa não tinha escrito outra)
  let culturaAuto = $('#f_cultura', dialog)?.value || '', cultivarAuto = $('#f_cultivar', dialog)?.value || '';
  $('#f_fieldId', dialog)?.addEventListener('change', e => { const f = find('fields', e.target.value), cu = $('#f_cultura', dialog), cv = $('#f_cultivar', dialog);
    if (cu && cu.value === culturaAuto) { cu.value = culturaAuto = f?.crop || ''; } if (cv && cv.value === cultivarAuto) { cv.value = cultivarAuto = f?.cultivar || ''; } });
  if (tipo) { tipo.addEventListener('change', mostrar); $('#f_fieldId', dialog)?.addEventListener('change', mostrar); mostrar(); }
  if (typeof prodAoAbrirOp === 'function') prodAoAbrirOp(op);
}

function machineForm(m = {}) {
  const med0 = m.id ? medidorDe(m) : medidorPadrao(m.type || 'Trator');
  const rotMed = {horas: 'Horímetro (horas)', km: 'Odômetro (km)', nenhum: 'Sem medidor'};
  openForm({
    title: m.id ? 'Editar máquina' : 'Nova máquina', maisRotulo: 'Documentos e mais opções',
    values: {state: 'Ativa', type: 'Trator', ...m, medidor: med0, interval: m.interval ?? (med0 === 'km' ? 10000 : 250),
      // Tara do caminhão: fica no cadastro de caminhões da moega (pela placa)
      ...(() => { const c = m.placa && typeof caminhaoDaPlaca === 'function' ? caminhaoDaPlaca(m.placa) : null; return {taraKg: c?.tara ?? '', taraEm: c?.taraEm ? String(c.taraEm).slice(0, 10) : today()}; })()},
    fields: [
      {k: 'name', label: 'Identificação', required: true, placeholder: 'Ex.: Trator 7230J, Hilux branca', full: true},
      {k: 'type', label: 'Tipo', type: 'select', options: GRUPOS_TIPO_MAQ.flatMap(([g, l]) => l.map(t => ({value: t, label: t, grupo: g}))).concat(m.type === 'Implemento' ? [{value: 'Implemento', label: 'Implemento'}] : []), required: true, hint: 'Plantadeira, grade, pulverizador de arrasto e outros implementos: cadastre em Máquinas → Implementos.'},
      {k: 'carroceria', label: 'Carroceria / uso', type: 'select', options: CARROCERIAS, mostrarSe: ['type', 'Caminhão']},
      {k: 'model', label: 'Marca / modelo'},
      {k: 'tanqueL', label: 'Capacidade do tanque de calda (L)', type: 'number', min: 0, mostrarSe: ['type', ['Pulverizador', 'Drone de pulverização', 'Avião agrícola', 'Preparador de calda']], hint: 'Para o app calcular quantos tanques e quanto de cada produto vai por tanque.'},
      {k: 'placa', label: 'Placa', placeholder: 'Ex.: ABC1D23', mostrarSeAlgum: [['medidor', 'km'], ['type', TIPOS_KM]]}, // caminhão revisado por horas também tem placa
      {k: 'taraKg', label: 'Tara — caminhão vazio (kg)', type: 'number', min: 0, mostrarSe: ['type', 'Caminhão'], hint: 'Peso do caminhão vazio na balança. Na moega, ao escolher este caminhão, a tara vem sozinha. Altere se trocar a carroceria.'},
      {k: 'taraEm', label: 'Data da pesagem vazia', type: 'date', mostrarSe: ['type', 'Caminhão']},
      {k: 'medidor', label: 'Medidor de uso', type: 'select', options: Object.entries(rotMed).map(([value, label]) => ({value, label})), required: true, hint: 'O app escolhe pelo tipo: veículo conta km, máquina conta horas. Pode trocar (ex.: caminhão com tomada de força revisado por horas).'},
      {k: 'hours', label: 'Leitura atual', type: 'number', min: 0, mostrarSe: ['medidor', '!nenhum']},
      {k: 'interval', label: 'Revisão a cada', type: 'number', min: 0, mostrarSe: ['medidor', '!nenhum']},
      {k: 'nextService', label: 'Próxima revisão em', type: 'number', min: 0, mostrarSe: ['medidor', '!nenhum'], hint: 'Vazio = leitura atual + intervalo'},
      {k: 'revMeses', label: 'Ou revisão a cada (meses)', type: 'number', min: 0, hint: 'Opcional. Vale o que vencer primeiro: o uso ou o tempo. Ex.: óleo a cada 10.000 km ou 6 meses.'},
      {k: 'state', label: 'Situação', type: 'select', options: ['Ativa', 'Inativa'], required: true},
      {k: 'docLicenciamento', label: 'Licenciamento (CRLV) vence em', type: 'date', mostrarSeAlgum: [['medidor', 'km'], ['type', TIPOS_KM]], mais: true},
      {k: 'docIpva', label: 'IPVA vence em', type: 'date', mostrarSeAlgum: [['medidor', 'km'], ['type', TIPOS_KM]], mais: true},
      {k: 'docSeguro', label: 'Seguro vence em', type: 'date', mais: true},
      {k: 'docTacografo', label: 'Aferição do tacógrafo vence em', type: 'date', mostrarSe: ['type', ['Caminhão', 'Van/Ônibus']], mais: true, hint: 'O app avisa 30 dias antes de cada vencimento.'}
    ],
    onSubmit: v => {
      const u = v.medidor === 'km' ? 'km' : 'h';
      if (v.medidor === 'nenhum') { v.hours = Number(m.hours) || 0; if (!m.id) { v.interval = ''; v.nextService = ''; } }
      else if (v.hours === '' || v.hours == null) return `Informe ${v.medidor === 'km' ? 'o odômetro' : 'o horímetro'} atual (${u})`;
      if (m.id && medidorDe(m) !== v.medidor && Number(m.hours) > 0 && Number(v.hours) === Number(m.hours) && v.medidor !== 'nenhum' && typeof pedirConfirmacao === 'function') {
        const c = pedirConfirmacao(`med|${m.id}|${v.medidor}`, `Você trocou o medidor: confira a leitura atual em ${u} (a anterior, ${num(m.hours)}, era em ${unidMed(m)})`); if (c) return c; }
      if (v.medidor !== 'nenhum' && v.nextService === '' && v.interval) v.nextService = Number(v.hours) + Number(v.interval);
      if (v.revMeses && !m.revDesde) v.revDesde = today();
      if (v.type !== 'Caminhão') v.carroceria = '';
      const tara = {kg: Number(v.taraKg) || 0, em: v.taraEm || today()}; delete v.taraKg; delete v.taraEm;
      const taraAntes = m.placa && typeof caminhaoDaPlaca === 'function' ? Number(caminhaoDaPlaca(m.placa)?.tara) || 0 : 0;
      if (m.id && v.type === 'Caminhão' && (m.carroceria || '') !== (v.carroceria || '') && taraAntes > 0 && tara.kg === taraAntes && typeof pedirConfirmacao === 'function') {
        const c = pedirConfirmacao(`tara|${m.id}|${v.carroceria}`, `Você trocou a carroceria: confira a tara do caminhão vazio (hoje ${n0(taraAntes)} kg). Se não mudou, salve de novo.`); if (c) return c; }
      if (v.type === 'Caminhão' && tara.kg > 0 && !v.placa) return 'Informe a placa do caminhão para guardar a tara';
      if (v.type === 'Caminhão' && tara.kg > 0 && tara.em > today()) return 'A data da pesagem vazia não pode ser no futuro';
      if (v.medidor !== 'km' && !TIPOS_KM.includes(v.type)) { v.placa = ''; v.docLicenciamento = ''; v.docIpva = ''; } // placa: veículo de estrada (mesmo revisado por horas) ou medidor em km
      const idM = m.id || uid();
      upsert('machines', {...m, ...v, id: idM});
      if (v.type === 'Caminhão' && tara.kg > 0 && typeof taraDaMaquina === 'function') taraDaMaquina({...v, id: idM}, tara);
      showToast(v.type === 'Caminhão' && tara.kg > 0 ? `Caminhão salvo com tara de ${n0(tara.kg)} kg` : 'Máquina salva');
    }
  });
  // Tipo escolhido → medidor sugerido; medidor → rótulos em horas ou km
  const form = $('form', dialog); if (!form) return;
  const el = k => form.elements[k], rot = (k, t) => { const l = el(k)?.closest('.field')?.querySelector('label'); if (l) l.textContent = t; };
  const rotulos = () => { const km = el('medidor').value === 'km', u = km ? 'km' : 'h';
    rot('hours', `${km ? 'Odômetro' : 'Horímetro'} atual (${u}) *`); rot('interval', `Revisão a cada (${u})`); rot('nextService', `Próxima revisão em (${u})`); };
  const aplicarMedidor = novo => {
    const antes = el('medidor').value; el('medidor').value = novo;
    const iv = el('interval'); if (novo !== antes && (iv.value === '' || iv.value === '250' || iv.value === '10000')) iv.value = novo === 'km' ? '10000' : novo === 'horas' ? '250' : '';
    form.dispatchEvent(new Event('change')); rotulos();
  };
  // Escolha à mão vale: depois dela o app não troca mais o tipo nem o medidor pelo nome
  let tipoManual = !!m.id && m.type !== 'Outro', medManual = !!m.medidor;
  el('type').addEventListener('change', () => { tipoManual = true; // (a troca pelo nome não dispara este evento)
    aplicarMedidor(medidorPadrao(el('type').value)); });
  el('medidor').addEventListener('change', () => { medManual = true; rotulos(); }); rotulos();
  // Identifica pelo nome e pelo modelo (caminhonete, moto, Hilux, Scania, gerador, balança…) o tipo e o medidor
  const dica = Object.assign(document.createElement('span'), {className: 'hint maq-identificado'}); el('model').closest('.field').append(dica);
  const identificar = () => {
    if (typeof rmqSugestao !== 'function') return;
    const nome = el('name').value, modelo = el('model').value; if (!(nome + modelo).trim()) { dica.textContent = ''; return; }
    const achou = RMQ_SUGESTOES.some(([re]) => re.test(`${nome} ${modelo}`)), s = rmqSugestao({name: nome, model: modelo, type: 'Outro', hours: 0});
    if (!achou) { dica.textContent = ''; return; }
    if (s.tipo === 'Implemento') { dica.textContent = `Parece um implemento (${s.tipoImpl.toLowerCase()}): sem motor, cadastre em Máquinas → Implementos.`; return; }
    const texto = `Identificado pelo nome: ${s.tipo === 'Outro' ? 'outro equipamento' : s.tipo.toLowerCase()} → ${s.medidor === 'km' ? 'km (odômetro)' : s.medidor === 'horas' ? 'horas (horímetro)' : 'sem medidor'}`;
    if (!tipoManual && el('type').value !== s.tipo) { el('type').value = s.tipo; aplicarMedidor(medidorPadrao(s.tipo)); }
    if (!medManual && el('type').value === s.tipo && el('medidor').value !== s.medidor) aplicarMedidor(s.medidor);
    dica.textContent = el('type').value === s.tipo ? texto : `${texto} (você escolheu ${el('type').value}: vale a sua escolha)`;
  };
  if (!m.id) { el('name').addEventListener('input', identificar); el('model').addEventListener('input', identificar); }
}

function hourForm(machineId) {
  if (!db.machines.length) { showToast('Cadastre uma máquina primeiro'); return machineForm(); }
  if (machineId && (!find('machines', machineId) || isInactive(find('machines', machineId)))) { showToast('Máquina inativa: reative-a em Editar para registrar o horímetro'); return; }
  if (!db.machines.some(m => !isInactive(m))) { showToast('Nenhuma máquina ativa'); return; }
  const m0 = machineId ? find('machines', machineId) : null;
  openForm({form: 'horimetro',
    title: m0 && porKm(m0) ? 'Registrar odômetro' : 'Registrar horímetro / odômetro',
    values: {machineId, date: today()},
    fields: [
      {k: 'machineId', label: 'Máquina / veículo', type: 'select', options: () => machineOptions().filter(o => temMedidor(find('machines', o.value))), required: true, full: true},
      {k: 'hours', label: m0 && porKm(m0) ? 'Leitura do odômetro (km)' : 'Leitura do horímetro (h)', type: 'number', min: 0, required: true},
      {k: 'date', label: 'Data', type: 'date', required: true},
      {k: 'notes', label: 'Observações', type: 'textarea'}
    ],
    onSubmit: v => {
      const m = find('machines', v.machineId);
      if (!m) return 'Selecione a máquina';
      if (Number(v.hours) < Number(m.hours || 0)) return `Leitura menor que ${porKm(m) ? 'o odômetro' : 'o horímetro'} atual (${num(m.hours)} ${unidMed(m)})`;
      const salto = typeof conferirSalto === 'function' ? conferirSalto(m, v.hours, v.date) : ''; if (salto) return salto;
      db.hourLogs.push({id: uid(), machineId: m.id, date: v.date, hours: v.hours, previous: Number(m.hours || 0), notes: v.notes});
      m.hours = v.hours; save();
      showToast(`${NomeMed(m)} de ${m.name}: ${num(v.hours)} ${unidMed(m)} (+${num(v.hours - (db.hourLogs.at(-1).previous))} ${unidMed(m)})`);
    }
  });
  // Rótulo da leitura conforme a máquina escolhida (horas ou km)
  const sel = $('#f_machineId', dialog), rotular = () => { const m = find('machines', sel?.value), l = $('#f_hours', dialog)?.closest('.field')?.querySelector('label'); if (l && m) l.textContent = `Leitura do ${nomeMed(m)} (${unidMed(m)}) *`; };
  sel?.addEventListener('change', rotular); rotular();
}

// Ordem da lista: em aberto, programadas (pela data), concluídas (mais recentes primeiro)
const pesoManut = mt => mt.status === 'Concluída' || mt.status === 'Recusada' ? 2 : mt.status === 'Programada' ? 1 : 0;
const ordemManut = (a, b) => pesoManut(a) - pesoManut(b) || (a.status === 'Programada' ? String(a.dataPrevista || '').localeCompare(String(b.dataPrevista || '')) : String(b.date || '').localeCompare(String(a.date || '')));
function linhaManutencao(mt, semNome = 'Máquina removida') {
  const prog = mt.status === 'Programada', d = prog && mt.dataPrevista ? diasEntre(today(), mt.dataPrevista) : null;
  const pedido = mt.status === 'Aguardando autorização', recusada = mt.status === 'Recusada', vePreco = typeof mcpVeValores !== 'function' || mcpVeValores(), gestor = typeof mcpGestor !== 'function' || mcpGestor();
  const color = mt.status === 'Concluída' || recusada ? 'gray' : mt.status === 'Em execução' ? 'blue' : mt.status === 'A conferir' ? 'purple' : pedido ? 'red' : prog ? (d != null && d < 0 ? 'red' : 'purple') : 'orange';
  const quando = prog ? `programada para ${fmtDate(mt.dataPrevista)}${d != null ? (d < 0 ? ` (atrasada ${-d} d)` : d === 0 ? ' (hoje)' : ` (em ${d} d)`) : ''}` : 'aberta ' + fmtDate(mt.date);
  return `<div class="row"><span class="status ${color === 'gray' ? 'green' : color}"></span><div><strong>${esc(mt.kind)} — ${esc(machineName(mt.machineId) || semNome)}</strong><small>${esc([mt.description, quando, mt.doneDate ? 'concluída ' + fmtDate(mt.doneDate) : '', mt.cost && vePreco ? 'R$ ' + num(mt.cost, 2) : '', mt.fotos?.length ? '📷 ' + mt.fotos.length : ''].filter(Boolean).join(' • '))}</small></div><div class="row-actions">${chip(mt.status, color)}${pedido || recusada ? mini(pedido ? 'Ver pedido' : 'Ver', 'nav', 'ordem/' + mt.id, pedido && gestor ? 'ok' : '') : prog ? mini('▶ Iniciar', 'mt-iniciar', mt.id) : mt.status !== 'Concluída' ? mini('☑ Checklist' + (typeof mcProgresso === 'function' && mt.checklist?.length ? ` ${mcProgresso(mt).feitos}/${mt.checklist.length}` : ''), 'mt-done', mt.id, 'ok') : mt.checklist?.length ? mini('Ver checklist', 'nav', 'ordem/' + mt.id) : ''}${gestor ? mini('Editar', 'mt-edit', mt.id) : ''}${mini('Excluir', 'mt-del', mt.id, 'del')}</div></div>`;
}
function maintenanceForm(mt = {}) {
  // Usuário comum não abre nem edita a ordem: informa o problema pelo checklist da máquina (quem autoriza abre a ordem)
  if (typeof mcpSoChecklist === 'function' && mcpSoChecklist(mt)) return;
  if (!db.machines.length) { showToast('Cadastre uma máquina primeiro'); return machineForm(); }
  const idMt = mt.id || uid(); // id já na abertura, para as fotos
  openForm({
    title: mt.id ? 'Editar manutenção' : 'Abrir manutenção',
    values: {date: today(), kind: 'Preventiva', status: 'Aberta', ...mt, ...(mt.custoOutros != null ? {cost: mt.custoOutros} : {})},
    sub: 'Para deixar marcada para um dia, escolha a situação “Programada” e a data prevista.',
    fields: [
      {k: 'machineId', label: 'Máquina', type: 'select', options: () => db.machines.map(m => ({value: m.id, label: m.name})), required: true, full: true},
      {k: 'kind', label: 'Tipo', type: 'select', options: ['Preventiva', 'Corretiva'], required: true},
      {k: 'date', label: 'Data de abertura', type: 'date', required: true},
      {k: 'description', label: 'Serviço', placeholder: 'Ex.: Troca de óleo e filtros', full: true, required: true},
      {k: 'sintoma', label: 'O que aconteceu (defeito / sintoma)', type: 'textarea', mostrarSe: ['kind', 'Corretiva'], placeholder: 'Ex.: barulho no rolamento da roda dianteira; perdeu força; vazamento no hidráulico'},
      {k: 'causa', label: 'Causa provável', mostrarSe: ['kind', 'Corretiva'], placeholder: 'Ex.: rolamento gasto, mangueira rompida'},
      {k: 'parada', label: 'A máquina ficou parada?', type: 'select', options: ['Não', 'Sim'], mostrarSe: ['kind', 'Corretiva'], hint: 'Sim: o app conta o tempo parado até concluir.'},
      {k: 'cost', label: 'Outros custos (R$)', type: 'number', min: 0, hint: 'Peças compradas fora do estoque e outras despesas. Mão de obra e serviço de terceiros: na tela da ordem.'},
      {k: 'status', label: 'Situação', type: 'select', options: ['Programada', 'Aberta', 'Em execução', 'Concluída'], required: true, hint: mt.id && mt.status !== 'Concluída' ? 'Para concluir, use o checklist da ordem.' : 'Concluída: só para registrar uma manutenção que já foi feita (sem checklist).'},
      {k: 'dataPrevista', label: 'Data prevista', type: 'date', mostrarSe: ['status', 'Programada'], hint: 'O app avisa 7 dias antes e no dia.'},
      {k: 'notes', label: 'Peças e observações', type: 'textarea'}
    ],
    onSubmit: v => {
      if (v.status === 'Programada' && !v.dataPrevista) return 'Informe a data prevista da manutenção programada';
      if (v.status === 'Programada' && v.dataPrevista < today() && !mt.id) return 'A data prevista já passou: escolha uma data a partir de hoje ou abra a manutenção agora';
      if (v.status !== 'Programada') v.dataPrevista = mt.dataPrevista || '';
      if (v.kind === 'Corretiva' && !String(v.sintoma || '').trim()) return 'Corretiva: descreva o que aconteceu (defeito ou sintoma)';
      // Ordem aberta só conclui pelo checklist (itens obrigatórios e teste de funcionamento)
      if (mt.id && v.status === 'Concluída' && mt.status !== 'Concluída' && typeof mcAbrirOrdem === 'function') return 'Para concluir esta ordem, abra o checklist (botão ☑ Checklist) e marque os itens obrigatórios e o teste de funcionamento.';
      if (v.kind !== 'Corretiva') { v.sintoma = ''; v.causa = ''; v.parada = ''; }
      const item = {...mt, ...v, id: idMt};
      if (v.status === 'Concluída' && mt.status !== 'Concluída') { item.semChecklist = true; finishMaintenance(item, false); }
      if (typeof mcAoSalvarOrdem === 'function') mcAoSalvarOrdem(item, mt);
      upsert('maintenances', item);
      if (typeof fotosAoSalvar === 'function') fotosAoSalvar('maintenances', idMt);
      showToast('Manutenção salva');
      if (typeof mcAbrirOrdem === 'function' && ['Aberta', 'Em execução'].includes(item.status)) setTimeout(() => mcAbrirOrdem(item.id), 0);
    }
  });
  if (typeof anexarCampoFotos === 'function') anexarCampoFotos('maintenances', idMt, mt.fotos || []);
}

function finishMaintenance(mt, persist = true) {
  mt.status = 'Concluída'; mt.doneDate = mt.doneDate || today();
  const m = find('machines', mt.machineId);
  if (m) {
    mt.doneHours = Number(m.hours || 0);
    if (mt.kind === 'Preventiva' && Number(m.interval) > 0) m.nextService = Number(m.hours || 0) + Number(m.interval);
  }
  if (persist) { upsert('maintenances', mt); showToast('Manutenção concluída' + (m && mt.kind === 'Preventiva' ? ` — próxima revisão em ${num(m.nextService)} h` : '')); }
}

function fieldForm(f = {}) {
  openForm({
    title: f.id ? 'Editar talhão' : 'Novo talhão',
    values: f, form: 'talhao',
    fields: [
      {k: 'name', label: 'Nome / número', required: true, placeholder: 'Ex.: Talhão 07'},
      {k: 'area', label: 'Área (ha)', type: 'number', min: 0, required: true},
      {k: 'crop', label: 'Cultura atual', placeholder: 'Ex.: Soja', sugestoes: () => typeof culturasUsadas === 'function' ? culturasUsadas() : [], canon: true},
      {k: 'cultivar', label: 'Cultivar'},
      {k: 'season', label: 'Safra', placeholder: 'Ex.: 2026/27', sugestoes: () => typeof safrasUsadas === 'function' ? safrasUsadas() : [], hint: f.id && f.crop ? 'Ao mudar a safra, a cultura atual fica guardada no histórico do talhão.' : ''},
      {k: 'plantingDate', label: 'Data de plantio', type: 'date', hint: 'Preenchida sozinha ao concluir uma operação de plantio.'},
      {k: 'ciclo', label: 'Ciclo da cultivar (dias)', type: 'number', min: 0, hint: 'Opcional: do plantio à colheita. Gera a previsão de colheita.'},
      {k: 'notes', label: 'Observações', type: 'textarea'}
    ],
    onSubmit: v => { const novo = {...f, ...v, id: f.id || uid()}; if (f.id && typeof culturaHistorico === 'function') novo.historico = culturaHistorico(f, novo); upsert('fields', novo); showToast('Talhão salvo'); }
  });
}

function lotForm(l = {}) {
  openForm({
    title: l.id ? 'Editar lote' : 'Novo lote de sementes',
    values: {status: 'Em campo', ...l},
    fields: [
      {k: 'code', label: 'Código do lote', required: true, placeholder: 'Ex.: SM-027'},
      {k: 'species', label: 'Espécie', placeholder: 'Ex.: Soja', sugestoes: () => typeof labTodosPadroes === 'function' ? labTodosPadroes().map(p => p.especie) : [], canon: true, hint: 'Pelo nome do padrão de sementes: a análise do lote classifica sozinha.'},
      {k: 'cultivar', label: 'Cultivar', required: true},
      {k: 'category', label: 'Categoria', type: 'select', options: ['Genética', 'Básica', 'C1', 'C2', 'S1', 'S2']},
      {k: 'fieldId', label: 'Talhão de origem', type: 'select', options: fieldOptions},
      {k: 'season', label: 'Safra'},
      {k: 'weight', label: 'Peso (kg)', type: 'number', min: 0},
      {k: 'status', label: 'Situação', type: 'select', options: LOT_STATUS, required: true},
      {k: 'germination', label: 'Germinação (%)', type: 'number', min: 0},
      {k: 'vigor', label: 'Vigor (%)', type: 'number', min: 0},
      {k: 'notes', label: 'Observações', type: 'textarea'}
    ],
    onSubmit: v => {
      const dup = db.lots.find(x => String(x.code || '').toLowerCase() === v.code.toLowerCase() && x.id !== l.id);
      if (dup) return 'Já existe um lote com esse código';
      // Teste de germinação vencido: não vende (expede) antes da reanálise
      if (v.status === 'Expedido' && l.id && l.status !== 'Expedido' && typeof labValidadeLote === 'function' && labValidadeLote(l)?.estado === 'vencido') return `Teste de germinação vencido em ${fmtDate(labValidadeLote(l).validade)}: faça a reanálise antes de expedir (vender) o lote`;
      const item = {...l, ...v, id: l.id || uid()};
      if (!l.id) db.lotEvents.push({id: uid(), lotId: item.id, date: today(), title: 'Lote cadastrado', text: `Situação inicial: ${v.status}`});
      else if (l.status !== v.status) db.lotEvents.push({id: uid(), lotId: item.id, date: today(), title: `Situação: ${v.status}`, text: `Anterior: ${l.status}`});
      if (l.germination !== v.germination && v.germination !== '') db.lotEvents.push({id: uid(), lotId: item.id, date: today(), title: 'Análise registrada', text: `Germinação ${num(v.germination)}%` + (v.vigor !== '' ? ` • vigor ${num(v.vigor)}%` : '')});
      upsert('lots', item);
      showToast('Lote salvo');
    }
  });
}

function lotEventForm(lotId) {
  openForm({
    title: 'Registrar evento do lote',
    values: {date: today()},
    fields: [
      {k: 'date', label: 'Data', type: 'date', required: true},
      {k: 'title', label: 'Evento', required: true, placeholder: 'Ex.: Colheita, secagem, tratamento, expedição'},
      {k: 'text', label: 'Detalhes', type: 'textarea'}
    ],
    onSubmit: v => { db.lotEvents.push({id: uid(), lotId, ...v}); save(); showToast('Evento registrado'); }
  });
}

// ---------- Cadastro de item do estoque ----------
const CAT_ESTOQUE = ['Defensivo', 'Adjuvante', 'Fertilizante', 'Corretivo (calcário/gesso)', 'Semente', 'Inoculante', 'Tratamento de sementes', 'Combustível', 'Lubrificante / óleo', 'Peças', 'Embalagem', 'Outro'];
// Unidade sugerida para cada categoria (a pessoa pode trocar)
const UNID_DA_CAT = {'Defensivo': 'L', 'Adjuvante': 'L', 'Fertilizante': 'kg', 'Corretivo (calcário/gesso)': 't', 'Semente': 'sc', 'Inoculante': 'dose', 'Tratamento de sementes': 'L', 'Combustível': 'L', 'Lubrificante / óleo': 'L', 'Peças': 'un', 'Embalagem': 'un', 'Outro': 'un'};
const TIPOS_EMBALAGEM = ['Saco', 'Big bag', 'Galão', 'Bombona', 'Frasco', 'Caixa', 'Balde', 'Tambor', 'Outra'];
const CLASSES_DEFENSIVO = ['Herbicida', 'Inseticida', 'Fungicida', 'Acaricida', 'Nematicida', 'Inseticida/Fungicida', 'Biológico', 'Regulador de crescimento', 'Adjuvante', 'Outro'];
const CAT_DEFENSIVO = ['Defensivo', 'Adjuvante', 'Tratamento de sementes'];
const normNome = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// “1 saco = 50 kg” (texto da embalagem do item) ou ''
const textoEmbalagem = s => s?.embalagem && Number(s.conteudoEmb) > 0 ? `1 ${String(s.embalagem).toLowerCase()} = ${num(s.conteudoEmb)} ${s.unit}` : '';
let stockDupConfirmado = '';
function stockForm(s = {}) {
  stockDupConfirmado = '';
  const novo = !s.id, cat0 = s.category || '';
  openForm({
    title: s.id ? 'Editar item' : 'Novo item de estoque',
    sub: novo ? 'Só o nome, a categoria e a unidade são obrigatórios. Os outros dados ajudam nas entradas, nas aplicações e nos avisos.' : '',
    values: {unit: UNID_DA_CAT[cat0] || 'L', qty: 0, ...s, category: cat0},
    fields: [
      {k: 'name', label: 'Produto / insumo', required: true, full: true, placeholder: 'Ex.: Glifosato 480 SL, Ureia 46%, Soja BMX Zeus'},
      {k: 'category', label: 'Categoria *', type: 'select', options: CAT_ESTOQUE.concat(cat0 && !CAT_ESTOQUE.includes(cat0) ? [cat0] : [])},
      {k: 'unit', label: 'Unidade do estoque', type: 'select', options: UNITS.concat(s.unit && !UNITS.includes(s.unit) ? [s.unit] : []), required: true, hint: 'Em que unidade o saldo é contado (entradas, saídas e aplicações usam esta unidade).'},
      ...(novo ? [{k: 'qty', label: 'Saldo inicial', type: 'number', min: 0, required: true, hint: 'O que tem hoje no depósito (0 se ainda vai comprar).'}] : []),
      {k: 'min', label: 'Estoque mínimo', type: 'number', min: 0, hint: 'Gera alerta quando o saldo ficar abaixo'},
      {k: 'embalagem', label: 'Embalagem', type: 'select', options: TIPOS_EMBALAGEM, hint: 'Opcional: para lançar entradas em sacos, galões…'},
      {k: 'conteudoEmb', label: 'Conteúdo de 1 embalagem', type: 'number', min: 0, mostrarSe: ['embalagem', '!'], hint: 'Na unidade do estoque. Ex.: saco de 50 kg → 50.'},
      // Defensivo, adjuvante e tratamento de sementes
      {k: 'classe', label: 'Classe', type: 'select', options: CLASSES_DEFENSIVO, mostrarSe: ['category', CAT_DEFENSIVO]},
      {k: 'principioAtivo', label: 'Princípio ativo e concentração', placeholder: 'Ex.: glifosato 480 g/L', mostrarSe: ['category', CAT_DEFENSIVO]},
      {k: 'carencia', label: 'Carência (dias, da bula)', type: 'number', min: 0, mostrarSe: ['category', CAT_DEFENSIVO], hint: 'Preenche sozinha na aplicação (dá para mudar lá).'},
      {k: 'reentrada', label: 'Reentrada (horas, da bula)', type: 'number', min: 0, mostrarSe: ['category', CAT_DEFENSIVO]},
      {k: 'registroMapa', label: 'Registro no MAPA', mostrarSe: ['category', CAT_DEFENSIVO], mais: true},
      // Semente
      {k: 'cultivar', label: 'Cultivar', mostrarSe: ['category', 'Semente']},
      {k: 'peneira', label: 'Peneira', placeholder: 'Ex.: 6,5 mm', mostrarSe: ['category', 'Semente']},
      {k: 'germinacao', label: 'Germinação (%)', type: 'number', min: 0, mostrarSe: ['category', 'Semente']},
      {k: 'vigor', label: 'Vigor (%)', type: 'number', min: 0, mostrarSe: ['category', 'Semente']},
      // Lote do saldo inicial (entra como uma entrada com lote, para o aviso de validade)
      ...(novo ? [{k: 'loteIni', label: 'Lote do saldo inicial', mais: true}, {k: 'validadeIni', label: 'Validade do saldo inicial', type: 'date', mais: true, hint: 'Avisa 60 dias antes de vencer.'}] : []),
      {k: 'location', label: 'Local de armazenagem', mais: true},
      {k: 'fornecedor', label: 'Fornecedor habitual', mais: true},
      {k: 'codigo', label: 'Código do produto (do fornecedor / NF-e)', mais: true},
      {k: 'avgCost', label: 'Custo médio atual (R$ por unidade)', type: 'number', min: 0, full: true, mais: true, hint: 'Opcional — informe só se souber o custo do saldo atual. Depois ele é recalculado pelas entradas com valor.'}
    ],
    maisRotulo: 'Mais opções (lote e validade, local, fornecedor, código, custo)',
    onSubmit: v => {
      v.name = String(v.name || '').replace(/\s+/g, ' ').trim();
      if (!v.name) return 'Informe o nome do produto';
      if (!v.category) return 'Escolha a categoria (define os campos e a unidade sugerida)';
      if (v.embalagem && !(Number(v.conteudoEmb) > 0)) return `Informe quanto cabe em 1 ${v.embalagem.toLowerCase()} (em ${v.unit})`;
      if (!v.embalagem) v.conteudoEmb = '';
      if ((v.germinacao !== '' && v.germinacao > 100) || (v.vigor !== '' && v.vigor > 100)) return 'Germinação e vigor vão de 0 a 100%';
      if (!CAT_DEFENSIVO.includes(v.category)) ['classe', 'principioAtivo', 'carencia', 'reentrada', 'registroMapa'].forEach(k => { v[k] = ''; });
      if (v.category !== 'Semente') ['cultivar', 'peneira', 'germinacao', 'vigor'].forEach(k => { v[k] = ''; });
      if (novo && (v.loteIni || v.validadeIni) && !(v.qty > 0)) return 'Lote e validade são do saldo inicial: informe o saldo (ou deixe lote e validade para a primeira entrada).';
      // Mesmo produto já cadastrado (nome igual, sem contar acentos e maiúsculas)
      const igual = db.stock.find(x => x.id !== s.id && normNome(x.name) === normNome(v.name));
      if (igual && stockDupConfirmado !== normNome(v.name)) { stockDupConfirmado = normNome(v.name); return `Já existe “${igual.name}” no estoque (${num(igual.qty)} ${igual.unit}). Para não duplicar, use + Entrada nele. Se for outro produto, toque em salvar de novo.`; }
      if (!novo && s.unit && v.unit !== s.unit && Number(s.qty) > 0 && stockDupConfirmado !== 'un:' + v.unit) { stockDupConfirmado = 'un:' + v.unit; return `Atenção: o saldo atual (${num(s.qty)} ${s.unit}) não é convertido ao trocar a unidade para ${v.unit}. Se a troca estiver certa, ajuste o saldo depois em ⇄ Ajuste de inventário. Toque em salvar de novo para confirmar.`; }
      const {loteIni, validadeIni, qty, ...dados} = v;
      if (!novo) { upsert('stock', {...s, ...dados}); showToast('Item salvo'); return; }
      const item = {...dados, id: uid(), qty: 0};
      db.stock.push(item);
      if (qty > 0) {
        const valor = Number(dados.avgCost) > 0 ? Math.round(qty * Number(dados.avgCost) * 100) / 100 : 0;
        const mov = aplicarMovimento(item, 'Entrada', qty, valor);
        db.movements.push({id: uid(), itemId: item.id, kind: 'Entrada', qty, date: today(), notes: 'Saldo inicial', inicial: true, lote: loteIni || undefined, validade: validadeIni || undefined, ...mov});
      }
      save(); showToast(`${item.name} cadastrado${qty > 0 ? `: saldo ${num(item.qty)} ${item.unit}` : ''}`);
    }
  });
  // Unidade acompanha a categoria enquanto a pessoa não escolher outra
  const cat = $('#f_category', dialog), un = $('#f_unit', dialog); let unMexida = !novo;
  un?.addEventListener('change', () => { unMexida = true; });
  cat?.addEventListener('change', () => { if (!unMexida && UNID_DA_CAT[cat.value]) un.value = UNID_DA_CAT[cat.value]; });
}

// Custo médio ponderado (R$ por unidade). Desconhecido = null: o app nunca supõe preço.
const custoMedio = s => Number(s?.avgCost) > 0 ? Number(s.avgCost) : null;
const CAT_GASTO_DO_ITEM = {'Combustível': 'Combustível', 'Peças': 'Peças'};
// Entrada/saída em embalagens: “40 sacos” vira 2.000 kg (o saldo continua na unidade do item)
function ligarEmbalagem() {
  const sel = $('#f_itemId', dialog), q = $('#f_qty', dialog); if (!sel || !q) return;
  const caixa = document.createElement('div'); caixa.className = 'field full emb-ajuda'; caixa.hidden = true;
  caixa.innerHTML = '<label for="f_emb">Em embalagens</label><input id="f_emb" type="text" inputmode="decimal" autocomplete="off"><span class="hint"></span>';
  q.closest('.field').after(caixa);
  const emb = $('#f_emb', dialog), dica = caixa.querySelector('.hint');
  const atual = () => find('stock', sel.value);
  const mostrar = () => { const s = atual(), t = textoEmbalagem(s); caixa.hidden = !t; if (t) { caixa.querySelector('label').textContent = `Em ${String(s.embalagem).toLowerCase()}s (opcional)`; dica.textContent = `${t}. Preencha aqui e a quantidade é calculada.`; } };
  emb.addEventListener('input', () => { const s = atual(), n = numeroBR(emb.value.trim()); if (s && n > 0) { q.value = String(Math.round(n * Number(s.conteudoEmb) * 1e4) / 1e4).replace('.', ','); q.dispatchEvent(new Event('input', {bubbles: true})); } });
  sel.addEventListener('change', () => { emb.value = ''; mostrar(); });
  mostrar();
}
function aplicarMovimento(s, kind, qty, value) {
  const before = Number(s.qty || 0), avg = custoMedio(s), mov = {before};
  if (kind === 'Entrada') {
    s.qty = before + qty;
    if (value > 0 && qty > 0) {
      mov.value = value; mov.unitCost = value / qty;
      // Saldo anterior sem custo conhecido: não dá para calcular a média sem supor preço
      s.avgCost = before <= 0 ? value / qty : avg != null ? (before * avg + value) / (before + qty) : '';
    } else if (qty > 0) s.avgCost = ''; // entrada sem valor: o custo das novas unidades é desconhecido
  } else if (kind === 'Saída') {
    s.qty = before - qty;
    if (avg != null) { mov.unitCost = avg; mov.value = qty * avg; }
  } else s.qty = qty; // ajuste de inventário: saldo contado, custo unitário mantido
  mov.after = s.qty;
  return mov;
}
function movementForm(itemId, kind) {
  if (!db.stock.length) { showToast('Cadastre um item de estoque primeiro'); return stockForm(); }
  const s0 = find('stock', itemId), entrada = kind === 'Entrada', saida = kind === 'Saída', ajuste = kind === 'Ajuste de inventário';
  openForm({form: 'mov', kind: kind || '',
    title: entrada ? `Entrada — ${s0?.name || 'estoque'}` : saida ? `Saída — ${s0?.name || 'estoque'}` : ajuste ? `Ajuste de inventário — ${s0?.name || 'estoque'}` : 'Movimentar estoque',
    sub: entrada ? 'Compra ou recebimento. Com o valor da nota, o custo médio do item é recalculado.' : saida ? 'Consumo ou aplicação. O custo sai pelo custo médio do item, quando conhecido.' : ajuste ? `Informe o saldo contado. Saldo atual no app: ${num(s0?.qty)} ${s0?.unit || ''}. O custo médio não muda.` : '',
    values: {itemId, kind: kind || 'Saída', date: today(), gasto: 'Sim'},
    fields: [
      ...(kind ? [] : [{k: 'kind', label: 'Movimento', type: 'select', options: ['Saída', 'Entrada', 'Ajuste de inventário'], required: true, full: true}]),
      {k: 'itemId', label: 'Item', type: 'select', options: stockOptions, required: true, full: true},
      {k: 'qty', label: entrada ? 'Quantidade recebida' : saida ? 'Quantidade usada' : ajuste ? 'Saldo contado' : 'Quantidade', type: 'number', min: 0, required: true, hint: kind ? '' : 'Saída: o que foi usado. Ajuste: o saldo contado.'},
      {k: 'date', label: 'Data', type: 'date', required: true},
      ...(saida || ajuste ? [] : [
        ...[{k: 'value', label: 'Valor total da nota (R$)', type: 'number', min: 0, hint: 'Opcional, mas sem ele o custo médio deixa de ser calculado.'},
          {k: 'supplier', label: 'Fornecedor'}, {k: 'doc', label: 'Nota fiscal / documento'},
          {k: 'lote', label: 'Lote do fabricante'}, {k: 'validade', label: 'Validade', type: 'date'},
          {k: 'gasto', label: 'Lançar o valor em Controle de gastos', type: 'select', options: ['Sim', 'Não'], required: true, hint: 'Quando houver valor.'}].map(f => kind ? f : {...f, mostrarSe: ['kind', 'Entrada']})]),
      ...(entrada || ajuste ? [] : [{k: 'fieldId', label: 'Talhão (consumo)', type: 'select', options: fieldOptions, ...(kind ? {} : {mostrarSe: ['kind', 'Saída']})}]),
      ...(saida && s0 && typeof lotesDoItem === 'function' && lotesDoItem(s0.id).length ? [{k: 'lote', label: 'Lote usado', type: 'select', options: () => lotesDoItem(s0.id).map(x => ({value: x.lote, label: `${x.lote} — ${num(x.saldo)} ${s0.unit}${x.validade ? ' • vence ' + fmtDate(x.validade) : ''}`})), hint: 'Sem lote: baixa do lote que vence primeiro.'}] : []),
      {k: 'notes', label: 'Observações', type: 'textarea'}
    ],
    onSubmit: v => {
      const s = find('stock', v.itemId), k = kind || v.kind;
      if (!s) return 'Selecione o item';
      if (k === 'Saída' && v.qty > Number(s.qty || 0)) return `Saldo insuficiente (${num(s.qty)} ${s.unit})`;
      if (k !== 'Ajuste de inventário' && !(v.qty > 0)) return 'Informe uma quantidade maior que zero';
      if (k === 'Saída' && v.lote && typeof lotesDoItem === 'function') { const l = lotesDoItem(s.id).find(x => x.lote === v.lote); if (l && v.qty > l.saldo + 1e-9) return `Saldo do lote ${v.lote}: ${num(l.saldo)} ${s.unit}`; }
      if (k !== 'Entrada') { delete v.validade; if (k !== 'Saída') delete v.lote; }
      const valor = k === 'Entrada' && Number(v.value) > 0 ? Number(v.value) : 0;
      const tinhaCusto = custoMedio(s) != null || Number(s.qty || 0) <= 0;
      const mov = aplicarMovimento(s, k, Number(v.qty), valor);
      const {gasto, value, supplier, doc, ...resto} = v;
      const reg = {id: uid(), ...resto, kind: k, ...mov, ...(k === 'Entrada' ? {supplier, doc} : {}), ...(k === 'Saída' && v.fieldId ? {season: typeof safraDoLancamento === 'function' ? safraDoLancamento({fieldId: v.fieldId, date: v.date}) : find('fields', v.fieldId)?.season || ''} : {})};
      db.movements.push(reg);
      if (valor && gasto === 'Sim') db.expenses.push({id: uid(), date: v.date, category: CAT_GASTO_DO_ITEM[s.category] || 'Insumos', description: `Compra: ${s.name} — ${num(v.qty)} ${s.unit}`, value: valor, supplier, doc, movementId: reg.id, notes: v.notes});
      save();
      const aviso = k === 'Entrada' && custoMedio(s) == null ? (valor && !tinhaCusto ? ' • informe o custo do saldo anterior em Editar para calcular o custo médio' : ' • entrada sem valor: custo médio não calculado') : '';
      showToast(`${s.name}: saldo ${num(s.qty)} ${s.unit}${aviso}`);
    }
  });
  ligarEmbalagem();
  // Mostra o custo unitário e o novo custo médio enquanto digita
  if (!saida && !ajuste) {
    const qEl = $('#f_qty', dialog), vEl = $('#f_value', dialog), itEl = $('#f_itemId', dialog), hint = vEl?.parentElement.querySelector('.hint');
    const base = hint?.textContent || '';
    const atual = () => {
      const s = find('stock', itEl.value), q = numeroBR(qEl.value), val = numeroBR(vEl.value);
      if (!hint) return;
      if (!(s && q > 0 && val > 0)) { hint.textContent = base; return; }
      const avg = custoMedio(s), before = Number(s.qty || 0), novo = before <= 0 ? val / q : avg != null ? (before * avg + val) / (before + q) : null;
      hint.textContent = `R$ ${num(val / q, 2)}/${s.unit}` + (novo != null ? ` • custo médio ${avg != null && before > 0 ? `de R$ ${num(avg, 2)} ` : ''}passa a R$ ${num(novo, 2)}/${s.unit}` : ' • saldo anterior sem custo: informe-o em Editar para calcular o custo médio');
    };
    [qEl, vEl, itEl].forEach(el => el && el.addEventListener('input', atual));
  }
}

// ---------- Componentes de lista ----------
const chip = (text, color) => `<span class="chip ${color || 'gray'}">${esc(text)}</span>`;
const empty = (title, text, action) => `<div class="empty"><strong>${esc(title)}</strong>${esc(text)}${action ? `<div><button class="primary" data-act="${action.act}"${action.id ? ` data-id="${esc(action.id)}"` : ''}>${esc(action.label)}</button></div>` : ''}</div>`;
const head = (title, text, buttons = '') => `<section class="view-head"><div><h2>${esc(title)}</h2><p>${esc(text)}</p></div><div class="btns">${buttons}</div></section>`;
const btn = (label, act, id = '', cls = 'primary') => `<button class="${cls}" data-act="${act}" ${id ? `data-id="${esc(id)}"` : ''}>${esc(label)}</button>`;
const mini = (label, act, id, cls = '') => `<button class="${cls}" data-act="${act}" data-id="${esc(id)}">${esc(label)}</button>`;

function operationRow(o, actions = true) {
  const color = STATUS_COLOR[o.status] || 'blue';
  const horas = Number(o.km) > 0 ? `${num(o.km)} km` : Number(o.horas) > 0 ? `${um1(o.horas)} h${Number(o.area) > 0 && opTemArea(o) ? ` (${um1(o.area / o.horas)} ha/h)` : Number(o.kg) > 0 ? ` (${num(o.kg / o.horas)} kg/h)` : ''}` : '';
  const por = typeof quemLancou === 'function' ? quemLancou(o) : '';
  const prev = typeof duracaoPrevista === 'function' ? duracaoPrevista(o) : null, custo = typeof custoOperacao === 'function' ? custoOperacao(o) : null;
  const parts = [fmtDate(o.date) + (o.time ? ' ' + o.time : ''), [machineName(o.machineId), machineName(o.implementoId), ...(o.maquinas || []).map(machineName)].filter(Boolean).join(' + '), o.area && opTemArea(o) ? `${num(o.area)} ha` : '', Number(o.kg) > 0 ? `${num(o.kg)} kg` : '', o.produtos?.length && typeof prodResumo === 'function' ? '🧪 ' + prodResumo(o) : '', horas, prev ? `previsto ~${um1(prev.horas)} h` : '', custo ? `máquina ≈ R$ ${num(custo, 0)}` : '', o.operator, o.notes, por ? 'lançado por ' + por : ''].filter(Boolean);
  const acts = !actions ? chip(o.status, color) : `<div class="row-actions">${chip(o.status, color)}${o.status === 'Programada' ? mini('▶ Iniciar', 'op-start', o.id) : ''}${o.status === 'Em andamento' ? mini('✓ Concluir', 'op-done', o.id, 'ok') : ''}${mini('Editar', 'op-edit', o.id)}${mini('Excluir', 'op-del', o.id, 'del')}</div>`;
  return `<div class="row"><span class="status ${color === 'gray' ? 'green' : color}"></span><div><strong>${esc(o.type)} — ${esc(opPlace(o))}</strong><small>${esc(parts.join(' • '))}</small></div>${acts}</div>`;
}

// ---------- Telas ----------
const VIEWS = {};
const TITLES = {inicio: 'Visão geral', operacoes: 'Operações do dia', maquinas: 'Máquinas e manutenção', talhoes: 'Talhões', sementes: 'Sementes e lotes', lotes: 'Lotes e rastreabilidade', estoque: 'Estoque e insumos', relatorios: 'Relatórios', cadastros: 'Ajustes', busca: 'Pesquisa'};

// Visão geral = painel do dia (operação). Custos ficam no Financeiro e insumos no Estoque.
// O clima, o “Hoje” e o resumo do dia vêm de automacao.js; aqui, o primeiro uso e as operações do período.
VIEWS.inicio = (anchor) => {
  const isEmpty = COLLECTIONS.every(c => !db[c].length);
  return `${isEmpty ? `<section class="card" style="margin-top:18px">${empty('Nenhum dado cadastrado ainda', 'Comece cadastrando talhões, máquinas e insumos.', {act: 'nav', id: 'cadastros', label: 'Abrir ajustes e backup'})}</section>` : ''}
    ${!isEmpty && typeof painelOperacoes === 'function' && (typeof nvPodeRota !== 'function' || nvPodeRota('operacoes')) ? painelOperacoes() : ''}`;
};
VIEWS.inicio.after = anchor => {
  if (!anchor) return;
  document.getElementById(anchor)?.scrollIntoView({behavior: 'smooth'});
};

let opFilter = 'hoje';
VIEWS.operacoes = () => {
  const t = today();
  const filters = {hoje: ['Hoje', o => o.date === t || o.status === 'Em andamento'], proximas: ['Próximas', o => o.date > t && o.status === 'Programada'], abertas: ['Em aberto', o => o.status === 'Programada' || o.status === 'Em andamento'], concluidas: ['Concluídas', o => o.status === 'Concluída'], todas: ['Todas', () => true]};
  const list = db.operations.filter(filters[opFilter][1]).sort(byDateDesc);
  return head('Operações', 'Planeje, inicie e conclua as atividades de campo.', btn('+ Nova operação', 'op-new')) +
    `<div class="filters">${Object.entries(filters).map(([k, [label, fn]]) => `<button class="${k === opFilter ? 'active' : ''}" data-act="op-filter" data-id="${k}">${label} (${db.operations.filter(fn).length})</button>`).join('')}</div>` +
    `<section class="card list">${list.length ? list.map(o => operationRow(o)).join('') : empty('Nenhuma operação neste filtro', '', {act: 'op-new', label: '+ Nova operação'})}</section>`;
};

VIEWS.maquinas = () => {
  const ms = db.machines.filter(m => m.type !== 'Implemento').sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR', {numeric: true})); // implementos: aba própria
  const mts = db.maintenances.filter(mt => find('machines', mt.machineId)?.type !== 'Implemento').sort(ordemManut);
  return head('Máquinas e manutenção', 'Horímetro e km, revisões programadas e ordens de manutenção.', btn('📷 Ler QR', 'ag-ler-qr', '', 'secondary') + btn('Registrar horímetro / km', 'hour-new', '', 'secondary') + (typeof rmqPendentes === 'function' && (typeof mcpGestor !== 'function' || mcpGestor()) && rmqPendentes().length ? btn(`⚠ Revisar cadastro (${rmqPendentes().length})`, 'nav', 'revisarmaq', 'secondary') : '') + btn('☑ Checklists', 'nav', 'checklists', 'secondary') + (typeof mcpGestor !== 'function' || mcpGestor() ? btn('📊 Indicadores', 'nav', 'manutind', 'secondary') + btn('Abrir manutenção', 'mt-new', '', 'secondary') : btn('☑ Fazer checklist', 'mcp-novo', '', 'secondary')) + btn('+ Nova máquina', 'mc-new')) +
    (ms.length ? (typeof catmLista === 'function' ? catmLista('maquinas', ms, {nome: 'máquina', grupos: GRUPOS_TIPO_MAQ.map(([g]) => g), grupoDe: m => grupoDoTipoMaq(m.type), cartao: cartaoMaquina, atencao: catmAtencaoMaq, texto: catmTextoMaq})
      : `<section class="cards">${ms.map(cartaoMaquina).join('')}</section>`) : `<section class="card">${empty('Nenhuma máquina cadastrada', 'Cadastre tratores, colheitadeiras e implementos para controlar horímetro e revisões.', {act: 'mc-new', label: '+ Nova máquina'})}</section>`) +
    `<div class="section-title"><h3>Ordens de manutenção</h3></div><section class="card list">${mts.length ? mts.map(mt => linhaManutencao(mt, 'Máquina removida')).join('') : empty('Nenhuma manutenção registrada', 'Abra uma ordem de manutenção para acompanhar custo e revisões.', {act: 'mt-new', label: '+ Abrir manutenção'})}</section>`;
};
// Cartão de uma máquina na tela Máquinas
function cartaoMaquina(m) {
  const st = machineStatus(m), left = hoursToService(m), temRev = Number(m.nextService) > 0;
  const color = st === 'Em manutenção' ? 'orange' : st === 'Inativa' ? 'gray' : 'green';
  // Barra até a próxima revisão: horas desde a última revisão ÷ intervalo
  const intervalo = Number(m.interval) || 250, pct = temRev ? Math.max(0, Math.min(100, 100 - left / intervalo * 100)) : 0;
  const corRev = !temRev ? '' : left <= 0 ? 'rev-vencida' : left <= SERVICE_WARN_HOURS ? 'rev-alerta' : 'rev-ok';
  const pr = temRev && left > 0 && typeof previsaoRevisao === 'function' ? previsaoRevisao(m) : null;
  const u = unidMed(m), rt = revisaoTempo(m), docs = docsMaquina(m);
  const textoRev = !temRev ? (rt ? `Revisão pelo tempo: ${rt.dias < 0 ? `vencida há ${-rt.dias} dias` : `vence em ${fmtDate(rt.vence)}`}` : 'Sem revisão programada') : left <= 0 ? `! Revisão vencida há ${num(-left)} ${u}` : `Revisão em ${num(left)} ${u} (${num(m.nextService)} ${u})${pr?.data ? ` — por volta de ${fmtDate(pr.data)}` : ''}${rt ? (rt.dias < 0 ? ' • ! vencida pelo tempo' : ` ou em ${fmtDate(rt.vence)}`) : ''}`;
  const af = db.afericoes.filter(a => a.maquina?.id === m.id).sort((a, b) => String((b.data || '') + (b.hora || '')).localeCompare((a.data || '') + (a.hora || '')))[0];
  const cfgN = m.config ? Object.keys(m.config).length : 0;
  const ch = typeof custoHoraMaquina === 'function' && (typeof nvVeFinanceiro !== 'function' || nvVeFinanceiro()) ? custoHoraMaquina(m.id) : null;
  const extras = [(cs => cs.length ? `<button class="link ctp-link" data-act="nav" data-id="pecas/${esc(m.id)}">📘 Catálogo de peças: ${esc(cs.map(c => [c.fabricante, c.titulo].filter(Boolean).join(' ')).join(', '))} (${num(cs.reduce((t, c) => t + c.total, 0))} peças)</button>` : '')(typeof ctpDaMaquina === 'function' ? ctpDaMaquina(m) : []), m.placa || m.carroceria ? esc([m.placa ? `Placa ${m.placa}` : '', m.carroceria].filter(Boolean).join(' • ')) : '', ...docs.map(d => `${d.dias < 0 ? '⚠ ' : d.dias <= 30 ? '! ' : ''}${esc(d.nome)}: ${d.dias < 0 ? 'vencido em' : 'vence em'} ${fmtDate(d.vence)}`),
    m.type === 'Preparador de calda' ? (n => n ? `Usado em ${n} ${n === 1 ? 'aplicação' : 'aplicações'} nos últimos 30 dias` : '')(db.operations.filter(o => o.preparadorId === m.id && (o.date || '') >= daysAgo(30)).length) : '',
    ch ? `Custo: R$ ${num(ch.porHora, 2)}/${u} (combustível + manutenção, ${num(ch.horas)} ${u} em 12 meses)` : '', cfgN ? `Configuração para aferição: ${cfgN} ${cfgN === 1 ? 'parâmetro' : 'parâmetros'}` : '', m.catalogo ? `Catálogo: ${esc(m.catalogo.marca)} ${esc(m.catalogo.nome)}` : '', af ? `Última aferição: ${fmtDate(af.data)} — ${esc({OK: 'dentro da referência', ATENCAO: 'atenção', FORA_DO_PADRAO: 'fora da referência', SEM_REFERENCIA: 'não avaliada', DADOS_INSUFICIENTES: 'dados insuficientes'}[af.resultado.status] || '')}` : '', typeof textoReaferir === 'function' ? textoReaferir(m) : ''].filter(Boolean);
  // Aferição só para quem aplica, planta, distribui ou colhe (veículo, obra, grãos e ferramentas não)
  const afere = typeof afAferivel !== 'function' || afAferivel(m);
  return `<article class="card item-card maq-card"><header><div><h4>${esc(m.name)}</h4><div class="meta">${esc([m.type, m.model].filter(Boolean).join(' • '))}</div></div>${chip(st, color)}</header>
    <div class="maq-horas">${temMedidor(m) ? `<span class="big">${num(m.hours)} ${u}</span><small>último registro ${fmtDate(db.hourLogs.filter(h => h.machineId === m.id).sort(byDateDesc)[0]?.date)}</small>` : '<small>Sem medidor de uso</small>'}</div>
    <div class="maq-rev ${corRev}"><small>${textoRev}</small>${temRev ? `<div class="progress"><span style="width:${pct}%"></span></div>` : ''}</div>
    ${extras.length ? `<div class="meta">${extras.map(x => `<span>${x}</span>`).join('')}</div>` : ''}
    <div class="maq-acoes">${isInactive(m) ? '' : (temMedidor(m) ? mini(porKm(m) ? '◷ Odômetro' : '◷ Horímetro', 'hour-new', m.id) : '') + mini('☑ Checklist', 'mcp-novo', m.id)}${mini('⚙ Manutenção', 'mt-new', m.id)}
      <details class="menu-mais"><summary aria-label="Mais ações" title="Mais ações">⋯</summary><div class="menu-lista">
        ${mini('📘 Catálogo de peças', 'nav', 'pecas/' + m.id)}${mini('🏷 Etiqueta QR', 'nav', 'etiquetasmaq/' + m.id)}${isInactive(m) || !usaCombustivel(m) ? '' : mini('⛽ Abastecimento', 'cb-new', m.id)}${typeof mcpGestor !== 'function' || mcpGestor() ? mini('📊 Indicadores de manutenção', 'nav', 'manutind/' + m.id) : ''}${afere ? mini('◎ Aferição e calibragem', 'af-nova', m.id) : ''}${afere && typeof agaGestor === 'function' && agaGestor() && !isInactive(m) ? mini('📅 Programar aferição', 'aga-nova', m.id) : ''}${afere || af ? mini('Histórico de aferições', 'af-maq', m.id) : ''}${afere ? mini('⚙ Configuração para aferição', 'mc-config', m.id) : ''}${m.catalogo ? mini('Ficha técnica', 'mc-ficha', m.id) : ''}${afere || m.catalogo ? mini(m.catalogo ? 'Trocar vínculo do catálogo' : 'Vincular ao catálogo', 'mc-cat', m.id) : ''}${mini('Editar', 'mc-edit', m.id)}${mini('Excluir', 'mc-del', m.id, 'del')}
      </div></details></div></article>`;
}

VIEWS.talhoes = () => {
  const fs = db.fields.slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR', {numeric: true}));
  const total = fs.reduce((s, f) => s + Number(f.area || 0), 0);
  return head('Talhões', `${fs.length} talhões • ${num(total)} ha cadastrados`, btn('+ Novo talhão', 'fd-new')) +
    (fs.length ? `<section class="cards">${fs.map(f => {
      const ops = db.operations.filter(o => o.fieldId === f.id).sort(byDateDesc);
      const lots = db.lots.filter(l => l.fieldId === f.id);
      return `<article class="card item-card"><header><div><h4>${esc(f.name)}</h4><div class="meta">${esc([f.crop, f.cultivar, f.season].filter(Boolean).join(' • ') || 'Sem cultura informada')}${f.parteDe ? ` <span class="tdv-selo">parte do ${esc(f.parteDe.nome)}</span>` : ''}</div></div><div class="row-actions">${typeof chipSituacao === 'function' ? chipSituacao(f) : ''}${chip(num(f.area) + ' ha', 'gray')}</div></header>
        <div class="meta"><span>Plantio: ${fmtDate(f.plantingDate)}${typeof infoCiclo === 'function' ? infoCiclo(f) : ''}</span><span>Operações: ${ops.length}${ops[0] ? ` • última: ${esc(ops[0].type)} em ${fmtDate(ops[0].date)}` : ''}</span><span>Lotes de semente: ${esc(lots.map(l => l.code).join(', ') || '—')}</span></div>
        <div class="row-actions" style="justify-content:flex-start">${mini('+ Operação', 'op-field', f.id)}${mini('Histórico', 'fd-hist', f.id)}${mini('Editar', 'fd-edit', f.id)}${mini('Excluir', 'fd-del', f.id, 'del')}</div></article>`;
    }).join('')}</section>` : `<section class="card">${empty('Nenhum talhão cadastrado', 'Cadastre os talhões para vincular operações, consumo de insumos e lotes de sementes.', {act: 'fd-new', label: '+ Novo talhão'})}</section>`);
};

VIEWS.talhao = id => {
  const f = find('fields', id);
  if (!f) return empty('Talhão não encontrado', '');
  const ops = db.operations.filter(o => o.fieldId === id).sort(byDateDesc);
  const movs = db.movements.filter(m => m.fieldId === id && m.kind === 'Saída').sort(byDateDesc);
  const gastos = db.expenses.filter(g => g.fieldId === id && Number(g.value) > 0).sort(byDateDesc), totG = gastos.reduce((s, g) => s + Number(g.value), 0);
  return head(f.name, `${num(f.area)} ha • ${[f.crop, f.cultivar, f.season, f.parteDe && 'parte do ' + f.parteDe.nome].filter(Boolean).join(' • ')}`, btn('← Talhões', 'nav', 'talhoes', 'secondary') + (typeof tmGestor !== 'function' || tmGestor() ? btn('🛰 Desenhar no satélite', 'nav', 'desenhar/' + id, 'secondary') + (VIEWS.dividir ? btn('✂ Dividir talhão', 'nav', 'dividir/' + id, 'secondary') : '') + (f.parteDe && typeof tdvJuntar === 'function' ? btn('⊕ Juntar as partes', 'tdv-juntar', id, 'secondary') : '') : '') + btn('⌖ Contorno (GPS)', 'nav', 'contorno/' + id, 'secondary') + btn('Relatório da safra', 'nav', 'safra/' + id, 'secondary') + btn('+ Colheita', 'pd-colheita', id, 'secondary') + btn('+ Operação', 'op-field', id)) +
    (f.contorno && typeof svgContorno === 'function' ? `<section class="card panel ctn-resumo">${svgContorno(f.contorno.pontos, {tam: 120, classe: 'ctn-mini', rotulo: 'Contorno de ' + f.name})}<div><strong>Contorno medido por GPS</strong><small>${um1(f.contorno.areaHa)} ha • perímetro ${num(f.contorno.perimetroM)} m • ${fmtDate(f.contorno.data)}${Math.abs(f.contorno.areaHa - Number(f.area || 0)) > 0.05 ? ` • cadastro: ${num(f.area)} ha` : ''}</small></div></section>` : '') +
    `<div class="section-title"><h3>Operações (${ops.length})</h3></div><section class="card list">${ops.length ? ops.map(o => operationRow(o)).join('') : empty('Nenhuma operação neste talhão', 'Registre plantio, aplicação, colheita e o que mais for feito aqui.', {act: 'op-new', label: '+ Nova operação'})}</section>` +
    `<div class="section-title"><h3>Insumos aplicados</h3></div><section class="card panel"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Data</th><th>Item</th><th class="num">Quantidade</th><th class="num">Por ha</th><th class="num">Custo</th></tr></thead><tbody>${movs.map(m => { const s = find('stock', m.itemId); return `<tr><td>${fmtDate(m.date)}</td><td>${esc(s?.name || 'Item removido')}</td><td class="num">${num(m.qty)} ${esc(s?.unit || '')}</td><td class="num">${Number(f.area) ? num(m.qty / f.area) : '—'}</td><td class="num">${Number(m.value) > 0 ? `R$ ${num(m.value, 2)}${Number(f.area) ? `<br><small>R$ ${num(m.value / f.area, 2)}/ha</small>` : ''}` : '—'}</td></tr>`; }).join('') || '<tr><td colspan="5">Nenhuma saída de estoque vinculada a este talhão.</td></tr>'}</tbody></table></div></section>` +
    `<div class="section-title"><h3>Gastos (R$ ${num(totG, 2)}${Number(f.area) > 0 && totG ? ` • R$ ${num(totG / f.area, 2)}/ha` : ''})</h3><button data-act="gs-talhao" data-id="${esc(id)}">+ Lançar gasto</button></div><section class="card panel">${gastos.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th class="num">Valor</th></tr></thead><tbody>${gastos.map(g => `<tr><td>${fmtDate(g.date)}</td><td>${esc(g.description)}</td><td>${esc(g.category)}</td><td class="num">R$ ${num(g.value, 2)}</td></tr>`).join('')}</tbody></table></div>` : 'Nenhum gasto vinculado a este talhão.'}</section>`;
};

VIEWS.sementes = () => {
  const counts = LOT_STATUS.map(s => [s, db.lots.filter(l => l.status === s)]);
  const totalKg = db.lots.reduce((s, l) => s + Number(l.weight || 0), 0);
  const approved = db.lots.filter(l => l.status === 'Aprovado' || l.status === 'Expedido');
  return head('Produção de sementes', `${db.lots.length} lotes • ${num(totalKg / 1000, 1)} t registradas`, btn('+ Novo lote', 'lot-new')) +
    `<section class="kpis">
      <article class="card kpi"><div class="badge green">◉</div><div class="label">Em campo</div><div class="value">${db.lots.filter(l => l.status === 'Em campo').length}</div><div class="hint">lotes em produção</div></article>
      <article class="card kpi"><div class="badge purple">⚙</div><div class="label">Pós-colheita</div><div class="value">${db.lots.filter(l => ['Colhido', 'Em beneficiamento'].includes(l.status)).length}</div><div class="hint">colhidos ou em beneficiamento</div></article>
      <article class="card kpi"><div class="badge orange">⌁</div><div class="label">Aguardando análise</div><div class="value">${db.lots.filter(l => l.status === 'Aguardando análise').length}</div><div class="hint">germinação e vigor</div></article>
      <article class="card kpi"><div class="badge blue">✓</div><div class="label">Aprovados / expedidos</div><div class="value">${approved.length}</div><div class="hint">${num(approved.reduce((s, l) => s + Number(l.weight || 0), 0) / 1000, 1)} t</div></article>
    </section>` +
    `<div class="section-title"><h3>Lotes por etapa</h3></div>` +
    (db.lots.length ? `<section class="card list">${counts.filter(([, ls]) => ls.length).map(([s, ls]) => ls.map(l => `<div class="row"><span class="status ${LOT_COLOR[s] === 'gray' ? 'green' : LOT_COLOR[s]}"></span><div><strong>${esc(l.code)} — ${esc([l.species, l.cultivar].filter(Boolean).join(' '))}</strong><small>${esc([l.category, fieldName(l.fieldId), l.season, l.weight ? num(l.weight) + ' kg' : '', l.germination !== '' && l.germination != null ? 'germ. ' + num(l.germination) + '%' : ''].filter(Boolean).join(' • '))}</small></div><div class="row-actions">${chip(s, LOT_COLOR[s])}${typeof labChipValidade === 'function' ? labChipValidade(l) : ''}${mini('Rastrear', 'nav', 'lotes/' + l.id)}${mini('Editar', 'lot-edit', l.id)}</div></div>`).join('')).join('')}</section>` : `<section class="card">${empty('Nenhum lote cadastrado', 'Registre os lotes de sementes desde o campo até a expedição.', {act: 'lot-new', label: '+ Novo lote'})}</section>`);
};

VIEWS.lotes = id => {
  if (id) return lotDetail(id);
  const lots = db.lots.slice().sort((a, b) => String(b.code || '').localeCompare(String(a.code || ''), 'pt-BR', {numeric: true}));
  return head('Lotes e rastreabilidade', 'Histórico completo de cada lote: origem, operações, análises e eventos.', btn('+ Novo lote', 'lot-new')) +
    (lots.length ? `<section class="card panel"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Lote</th><th>Cultivar</th><th>Origem</th><th class="num">Peso (kg)</th><th class="num">Germ.</th><th>Situação</th></tr></thead><tbody>${lots.map(l => `<tr class="clickable" data-act="nav" data-id="lotes/${esc(l.id)}" style="cursor:pointer"><td><strong>${esc(l.code)}</strong></td><td>${esc(l.cultivar)}</td><td>${esc(fieldName(l.fieldId) || '—')}</td><td class="num">${l.weight ? num(l.weight) : '—'}</td><td class="num">${l.germination !== '' && l.germination != null ? num(l.germination) + '%' : '—'}</td><td>${chip(l.status, LOT_COLOR[l.status])}${typeof labChipValidade === 'function' ? ' ' + labChipValidade(l) : ''}</td></tr>`).join('')}</tbody></table></div></section>` : `<section class="card">${empty('Nenhum lote cadastrado', '', {act: 'lot-new', label: '+ Novo lote'})}</section>`);
};

function lotDetail(id) {
  const l = find('lots', id);
  if (!l) return empty('Lote não encontrado', '');
  const f = find('fields', l.fieldId);
  const events = [
    ...db.lotEvents.filter(e => e.lotId === id).map(e => ({...e, color: 'purple', icon: '⌁'})),
    ...(f ? db.operations.filter(o => o.fieldId === f.id && (o.status === 'Concluída' || o.status === 'Em andamento')).map(o => ({date: o.date, title: `${o.type} — ${f.name}`, text: [o.status, machineName(o.machineId), o.notes].filter(Boolean).join(' • '), color: 'green', icon: '◷'})) : []),
    ...(f ? db.movements.filter(m => m.fieldId === f.id && m.kind === 'Saída').map(m => { const s = find('stock', m.itemId); return {date: m.date, title: `Insumo aplicado: ${s?.name || 'item'}`, text: `${num(m.qty)} ${s?.unit || ''} no ${f.name}`, color: 'blue', icon: '□'}; }) : [])
  ].sort(byDateDesc);
  const ordem = db.ubs.filter(o => o.lotId === id).sort((a, b) => (b.inicio || '').localeCompare(a.inicio || ''))[0];
  return head(`Lote ${l.code}`, [l.species, l.cultivar, l.category, l.season].filter(Boolean).join(' • '), btn('← Lotes', 'nav', 'lotes', 'secondary') + btn('Etiqueta / QR', 'nav', 'etiqueta/' + id, 'secondary') + (ordem ? btn('Beneficiamento', 'nav', 'ubs/' + ordem.id, 'secondary') : '') + btn('Editar', 'lot-edit', id, 'secondary') + btn('+ Evento', 'lot-event', id)) +
    `<section class="kpis">
      <article class="card kpi"><div class="label">Situação</div><div class="value" style="font-size:1.1rem">${chip(l.status, LOT_COLOR[l.status])}</div></article>
      <article class="card kpi"><div class="label">Talhão de origem</div><div class="value" style="font-size:1.2rem">${esc(f?.name || '—')}</div><div class="hint">${f ? num(f.area) + ' ha' : ''}</div></article>
      <article class="card kpi"><div class="label">Peso</div><div class="value">${l.weight ? num(l.weight) : '—'}</div><div class="hint">kg</div></article>
      <article class="card kpi"><div class="label">Germinação / vigor</div><div class="value">${l.germination !== '' && l.germination != null ? num(l.germination) + '%' : '—'}</div><div class="hint">${l.vigor !== '' && l.vigor != null ? 'vigor ' + num(l.vigor) + '%' : 'vigor não informado'}</div></article>
    </section>
    <div class="section-title"><h3>Linha do tempo</h3></div>
    <section class="card panel"><div class="timeline">${events.length ? events.map(e => `<div class="tl-item"><span class="tl-dot ${e.color}">${e.icon}</span><div><strong>${esc(e.title)}</strong><small>${fmtDate(e.date)}${e.text ? ' • ' + esc(e.text) : ''}</small></div></div>`).join('') : 'Nenhum evento registrado.'}</div></section>`;
}

// VIEWS.estoque fica em estoque.js

let reportDays = 30;
// Valores em R$ só para quem tem a tela Financeiro (ADM e uso local sem login: liberado)
const relVerCustos = () => typeof nvTemTela !== 'function' || nvTemTela('financeiro');
function dadosRelatorio() {
  const from = daysAgo(reportDays - 1); // mesmo período de “N dias” usado no Controle de gastos
  const ops = db.operations.filter(o => o.date >= from && o.date <= today() && o.status !== 'Cancelada');
  const byType = OP_TYPES_TODOS.map(t => [t, ops.filter(o => o.type === t)]).filter(([, l]) => l.length);
  const maxType = Math.max(1, ...byType.map(([, l]) => l.length));
  const hoursBy = db.machines.filter(m => !porKm(m)).map(m => [m, db.hourLogs.filter(h => h.machineId === m.id && h.date >= from && h.date <= today()).reduce((s, h) => s + (Number(h.hours) - Number(h.previous || 0)), 0)]).filter(([, h]) => h > 0).sort((a, b) => b[1] - a[1]);
  const maxH = Math.max(1, ...hoursBy.map(([, h]) => h));
  const consumption = db.stock.map(s => [s, db.movements.filter(m => m.itemId === s.id && m.kind === 'Saída' && m.date >= from && m.date <= today()).reduce((t, m) => t + Number(m.qty), 0)]).filter(([, q]) => q > 0).sort((a, b) => b[1] - a[1]);
  // Mesmo critério de datas do Controle de gastos (manutenção pela data de conclusão, ou de abertura)
  const custos = lancamentosCusto(from, today()), custosManut = custos.filter(x => x.origem === 'manutencao');
  const maintCost = somaValor(custosManut), outrosGastos = somaValor(custos.filter(x => x.origem === 'gasto'));
  const area = ops.filter(o => o.status === 'Concluída' && opTemArea(o)).reduce((s, o) => s + Number(o.area || 0), 0);
  return {from, ops, byType, maxType, hoursBy, maxH, consumption, custosManut, maintCost, outrosGastos, area};
}
VIEWS.relatorios = () => {
  const {from, ops, byType, maxType, hoursBy, maxH, consumption, custosManut, maintCost, outrosGastos, area} = dadosRelatorio();
  return head('Relatórios', `Resumo dos últimos ${reportDays} dias (desde ${fmtDate(from)})`, btn('Baixar relatório (PDF)', 'relatorio-pdf') + btn('Enviar PDF (WhatsApp)', 'relatorio-pdf-enviar', '', 'secondary') + btn('Exportar planilha (CSV)', 'csv-escolher', '', 'secondary')) +
    `<div class="filters">${[7, 30, 90, 365].map(d => `<button class="${d === reportDays ? 'active' : ''}" data-act="rep-days" data-id="${d}">${d === 365 ? '12 meses' : d + ' dias'}</button>`).join('')}</div>
    <section class="kpis">
      <article class="card kpi"><div class="label">Operações no período</div><div class="value">${ops.length}</div><div class="hint">${ops.filter(o => o.status === 'Concluída').length} concluídas</div></article>
      <article class="card kpi"><div class="label">Área trabalhada</div><div class="value">${num(area)}</div><div class="hint">ha em operações concluídas</div></article>
      <article class="card kpi"><div class="label">Horas de máquina</div><div class="value">${num(hoursBy.reduce((s, [, h]) => s + h, 0))}</div><div class="hint">pelos registros de horímetro</div></article>
      ${relVerCustos() ? `      <article class="card kpi"><div class="label">Custo de manutenção</div><div class="value">R$ ${num(maintCost, 2)}</div><div class="hint">${custosManut.length} ${custosManut.length === 1 ? 'ordem concluída com custo' : 'ordens concluídas com custo'}</div></article>
      <article class="card kpi clickable" data-act="nav" data-id="gastos" style="cursor:pointer"><div class="label">Outros gastos</div><div class="value">R$ ${num(outrosGastos, 2)}</div><div class="hint">combustível, peças, mão de obra e demais • ver detalhes</div></article>` : ''}
    </section>
    <section class="grid">
      <article class="card panel"><h3>Operações por tipo</h3>${byType.length ? `<table class="tbl"><tbody>${byType.map(([t, l]) => `<tr><td>${esc(t)}</td><td style="width:45%"><div class="bar"><span style="width:${l.length / maxType * 100}%"></span></div></td><td class="num">${l.length}</td></tr>`).join('')}</tbody></table>` : 'Sem operações no período.'}</article>
      <article class="card panel"><h3>Horas trabalhadas por máquina</h3>${hoursBy.length ? `<table class="tbl"><tbody>${hoursBy.map(([m, h]) => `<tr><td>${esc(m.name)}</td><td style="width:45%"><div class="bar"><span style="width:${h / maxH * 100}%;background:var(--orange)"></span></div></td><td class="num">${num(h)} h</td></tr>`).join('')}</tbody></table>` : 'Sem registros de horímetro no período.'}</article>
    </section>
    <div class="section-title"><h3>Consumo de insumos</h3></div>
    <section class="card panel">${consumption.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Item</th><th class="num">Consumo</th><th class="num">Saldo atual</th></tr></thead><tbody>${consumption.map(([s, q]) => `<tr><td>${esc(s.name)}</td><td class="num">${num(q)} ${esc(s.unit)}</td><td class="num">${num(s.qty)} ${esc(s.unit)}</td></tr>`).join('')}</tbody></table></div>` : 'Nenhuma saída de estoque no período.'}</section>`;
};

// Backup só para quem administra: Admin do sistema, administrador da fazenda ou quem usa sem nuvem (aí ele é a única cópia)
const backupVisivel = () => typeof nvVinculado !== 'function' || !nvVinculado() || !!nv.sysadm || nvPapel() === 'admin';
VIEWS.cadastros = () => {
  const counts = [['Operações', 'operations'], ['Máquinas', 'machines'], ['Registros de horímetro', 'hourLogs'], ['Manutenções', 'maintenances'], ['Talhões', 'fields'], ['Lotes', 'lots'], ['Itens de estoque', 'stock'], ['Movimentações', 'movements'], ['Gastos', 'expenses'], ['Ordens de beneficiamento', 'ubs'], ['Abastecimentos', 'fuel'], ['Contas a pagar e receber', 'contas'], ['Colheitas', 'colheitas'], ['Vendas', 'vendas'], ['Chuvas', 'chuvas'], ['Monitoramentos de pragas', 'monitoramentos'], ['Aplicações', 'aplicacoes'], ['Equipe', 'equipe'], ['Apontamentos de trabalho', 'apontamentos']];
  return head('Ajustes', 'Escolha a seção: fazenda, equipe, sua conta, alertas ou dados e backup.').replace('<section class="view-head">', '<section class="view-head" data-eyebrow="Configurações">') +
    `<section class="settings">
      <article class="card panel"><h3>Propriedade</h3><p>Nome exibido no aplicativo e nos arquivos exportados.</p>
        <form id="settingsForm"><div class="form"><div class="field full"><label for="s_farm">Fazenda / unidade</label><input id="s_farm" value="${esc(db.settings.farm)}" placeholder="Ex.: Fazenda Boa Vista"></div><div class="field full"><label for="s_owner">Responsável</label><input id="s_owner" value="${esc(db.settings.owner)}" placeholder="Nome do responsável"></div><div class="field"><label for="s_rt">Responsável técnico (agrônomo)</label><input id="s_rt" value="${esc(db.settings.respTecnico || '')}" placeholder="Sai nos relatórios impressos"></div><div class="field"><label for="s_rtreg">CREA / CFTA</label><input id="s_rtreg" value="${esc(db.settings.respRegistro || '')}" placeholder="Ex.: CREA-MG 123456/D"></div></div><div class="actions"><button class="primary" type="submit">Salvar</button></div></form>
      </article>
      <article class="card panel"><h3>Registros no dispositivo</h3><p>${num(counts.reduce((a, [, c]) => a + db[c].length, 0))} registros guardados neste aparelho.</p><details class="cfg-det"><summary>Ver por tipo</summary><table class="tbl"><tbody>${counts.map(([l, c]) => `<tr><td>${l}</td><td class="num">${db[c].length}</td></tr>`).join('')}</tbody></table></details></article>
      ${backupVisivel() ? `<article class="card panel"><h3>Backup</h3><p>${typeof nvVinculado === 'function' && nvVinculado() ? 'Os dados ficam na nuvem da fazenda. O backup é uma cópia extra, para o administrador guardar fora do sistema.' : 'Sem conta na nuvem, os dados ficam somente neste aparelho. Exporte um backup regularmente e guarde em local seguro (Drive, e-mail, computador).'}</p>
        <div class="btn-row">${btn('⬇ Exportar backup', 'backup')}${btn('⬆ Restaurar backup', 'restore', '', 'secondary')}</div><input type="file" id="restoreInput" accept="application/json,.json" hidden></article>` : ''}
      ${typeof cartaoSincronizacao === 'function' ? cartaoSincronizacao() : ''}
      ${typeof cartaoAtualizacoes === 'function' ? cartaoAtualizacoes() : ''}
      ${typeof cartaoAlertas === 'function' ? cartaoAlertas() : ''}
      <article class="card panel"><h3>Dados de exemplo e limpeza</h3><p>Carregue exemplos para treinar a equipe, ou apague todos os registros deste dispositivo.</p>
        <div class="btn-row">${btn('Carregar exemplos', 'seed', '', 'secondary')}<button class="danger" data-act="wipe">Apagar todos os dados</button></div></article>
    </section>`;
};
// Configurações em seções: um menu (Fazenda, Equipe e acesso, Minha conta, Alertas, Dados e backup, Administração do sistema)
// e só os cartões da seção escolhida. No computador o menu fica à esquerda; no celular a lista abre cada seção em tela própria.
const CFG_ICONE = {
  fazenda: '<path d="M3.5 11 12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5.5h4V20"/>',
  equipe: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c.7-3.4 2.9-5.2 5.5-5.2s4.8 1.8 5.5 5.2"/><circle cx="16.8" cy="9.5" r="2.5"/><path d="M15.5 14.4c2.4.2 4.2 1.9 4.8 4.6"/>',
  conta: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c.9-4 3.8-6.2 7.5-6.2s6.6 2.2 7.5 6.2"/>',
  alertas: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2H4.5z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  dados: '<ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8"/>',
  sistema: '<path d="M12 3.5 19 6v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>'};
const CFG_GRUPOS = [
  ['fazenda', 'Fazenda', 'Nome, responsáveis e proprietário', /^(Propriedade|Proprietário)$/],
  ['equipe', 'Equipe e acesso', 'Pedidos de acesso, nível e telas de cada pessoa', /^Usuários da fazenda$/],
  ['conta', 'Minha conta', 'Senha, conexão com a nuvem e troca de fazenda', /^(Minha conta|Nuvem da equipe|Dados guardados neste aparelho|Atualizações do app)$/],
  ['alertas', 'Alertas', 'Avisos de chuva, pulverização, revisão e estoque', /Alerta|Aviso/],
  ['dados', 'Dados e backup', 'Backup, registros no aparelho e limpeza', /.*/],
  ['sistema', 'Administração do sistema', 'Todas as fazendas e criar fazenda', /^Administração do sistema$/]];
const cfgLargo = () => window.matchMedia('(min-width: 900px)').matches;
function cfgPendencias() {
  const adm = typeof nvPapel === 'function' && nvPapel() === 'admin';
  const p = !adm ? 0 : Array.isArray(nvUsuarios) ? nvUsuarios.filter(u => nvStatusDe(u) === 'pendente').length : (nv.pedidos || 0);
  const orf = typeof nvCofresOrfaos === 'function' && nv?.sessao ? nvCofresOrfaos().length : 0;
  return {equipe: p, conta: orf};
}
// Selo de pendências (pedidos de acesso, dados sem fazenda) no menu, depois que a lista de usuários carrega
function cfgAtualizarSelos() {
  const pend = cfgPendencias();
  $$('.cfg-item[data-id]').forEach(b => {
    const n = pend[b.dataset.id] || 0; let s = b.querySelector('.nv-badge');
    if (!n) { s?.remove(); return; }
    if (!s) { s = Object.assign(document.createElement('span'), {className: 'nv-badge'}); b.querySelector('.cfg-seta').before(s); }
    s.textContent = n;
  });
}
function montarMenuConfig() {
  const v = $('#view'), head = v?.querySelector('.view-head'), sec = v?.querySelector('.settings'); if (!v || !head || !sec || v.querySelector('.cfg-nav')) return;
  // Cada cartão vai para a primeira seção cujo título combina (o que sobrar fica em Dados e backup)
  const cards = [...sec.children].filter(c => c.matches('.card') && c.querySelector(':scope > h3'));
  cards.forEach(c => { const t = c.querySelector(':scope > h3').textContent.trim(); c.dataset.cfgSec = (CFG_GRUPOS.find(([id, , , re]) => id !== 'dados' && re.test(t)) || ['dados'])[0]; });
  const grupos = CFG_GRUPOS.filter(([id]) => cards.some(c => c.dataset.cfgSec === id));
  if (!grupos.length) return;
  const pend = cfgPendencias(), pedido = parseRoute().arg || '';
  let atual = grupos.some(([id]) => id === pedido) ? pedido : '';
  // No computador sempre há uma seção aberta: primeiro o que pede atenção
  if (!atual && cfgLargo()) atual = (pend.equipe && grupos.some(([id]) => id === 'equipe') && 'equipe') || (pend.conta && 'conta')
    || (nv?.sysadm && typeof nvVinculado === 'function' && !nvVinculado() && grupos.some(([id]) => id === 'sistema') && 'sistema') || grupos[0][0];
  const item = ([id, tit, sub]) => `<button type="button" class="cfg-item ${id === atual ? 'on' : ''}" data-act="cfg-sec" data-id="${id}" ${id === atual ? 'aria-current="page"' : ''}><svg class="cfg-ic" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">${CFG_ICONE[id] || ''}</svg><span><strong>${esc(tit)}</strong><small>${esc(sub)}</small></span>${pend[id] ? `<span class="nv-badge" title="${pend[id]} ${id === 'equipe' ? (pend[id] === 1 ? 'pedido de acesso' : 'pedidos de acesso') : 'aviso'}">${pend[id]}</span>` : ''}<span class="cfg-seta" aria-hidden="true">›</span></button>`;
  const g = grupos.find(([id]) => id === atual);
  sec.classList.add('cfg-conteudo'); sec.dataset.cfgAtual = atual;
  head.classList.toggle('cfg-head-sec', !!atual);
  const wrap = document.createElement('div'); wrap.className = 'cfg-wrap' + (atual ? '' : ' cfg-so-menu');
  wrap.innerHTML = `<nav class="cfg-nav" aria-label="Seções das configurações">${grupos.map(item).join('')}</nav>`;
  sec.before(wrap); wrap.append(sec);
  if (g) sec.insertAdjacentHTML('afterbegin', `<div class="cfg-topo"><button type="button" class="cfg-voltar" data-act="cfg-sec" data-id="">‹ Ajustes</button><h2>${esc(g[1])}</h2><p>${esc(g[2])}</p></div>`);
  cards.forEach(c => { c.hidden = c.dataset.cfgSec !== atual; });
  // Apagar dados: zona de perigo no fim de Dados e backup
  cards.filter(c => /limpeza/i.test(c.querySelector(':scope > h3').textContent)).forEach(c => c.classList.add('cfg-perigo'));
  // Em Dados e backup: primeiro o backup, depois a contagem de registros, e a limpeza por último
  const tit = re => cards.find(c => re.test(c.querySelector(':scope > h3').textContent)), lim = tit(/limpeza/i), reg = tit(/^Registros no dispositivo/);
  if (lim && reg) lim.before(reg);
}
VIEWS.cadastros.after = () => {
  setTimeout(montarMenuConfig, 0);
  $('#settingsForm').onsubmit = e => { e.preventDefault(); db.settings.farm = $('#s_farm').value.trim(); db.settings.owner = $('#s_owner').value.trim(); db.settings.respTecnico = $('#s_rt').value.trim(); db.settings.respRegistro = $('#s_rtreg').value.trim(); save(); applySettings(); showToast('Dados da propriedade salvos'); };
  $('#restoreInput').onchange = e => { const file = e.target.files[0]; if (file) file.text().then(restoreBackup).catch(() => showToast('Não foi possível ler o arquivo')); e.target.value = ''; };
};

VIEWS.busca = q => {
  q = decodeURIComponent(q || '');
  const n = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const term = n(q);
  const hit = (...vals) => vals.some(v => n(v).includes(term));
  const ops = db.operations.filter(o => hit(o.type, opPlace(o), o.notes, o.operator, machineName(o.machineId))).sort(byDateDesc);
  const ms = db.machines.filter(m => hit(m.name, m.type, m.model));
  const fs = db.fields.filter(f => hit(f.name, f.crop, f.cultivar, f.season));
  const ls = db.lots.filter(l => hit(l.code, l.cultivar, l.species, l.status));
  const ss = db.stock.filter(s => hit(s.name, s.category, s.location));
  const gs = db.expenses.filter(g => hit(g.description, g.category, g.supplier, g.doc, machineName(g.machineId), fieldName(g.fieldId))).sort(byDateDesc);
  const total = ops.length + ms.length + fs.length + ls.length + ss.length + gs.length;
  const group = (title, items) => items.length ? `<div class="section-title"><h3>${title} (${items.length})</h3></div><section class="card list">${items.join('')}</section>` : '';
  const simple = (title, sub, route) => `<div class="row clickable" data-act="nav" data-id="${esc(route)}" style="cursor:pointer"><span class="status blue"></span><div><strong>${esc(title)}</strong><small>${esc(sub)}</small></div><span class="chip">Abrir</span></div>`;
  return head(`Resultados para “${q}”`, `${total} registro(s) encontrado(s)`) + (total ? '' : `<section class="card">${empty('Nada encontrado', 'Tente outro termo.')}</section>`) +
    group('Operações', ops.map(o => operationRow(o))) +
    group('Máquinas', ms.map(m => simple(m.name, `${m.type || ''} • ${num(m.hours)} h`, 'maquinas'))) +
    group('Talhões', fs.map(f => simple(f.name, `${num(f.area)} ha • ${f.crop || ''}`, 'talhao/' + f.id))) +
    group('Lotes', ls.map(l => simple(l.code, `${l.cultivar} • ${l.status}`, 'lotes/' + l.id))) +
    group('Estoque', ss.map(s => simple(s.name, `${num(s.qty)} ${s.unit}`, 'estoque'))) +
    group('Gastos', gs.map(g => simple(g.description, `${fmtDate(g.date)} • ${g.category} • R$ ${num(g.value, 2)}`, 'gastos')));
};

// ---------- Backup, CSV e exemplos ----------
function downloadFile(name, mime, content) {
  if (window.AndroidBridge?.saveFile) { window.AndroidBridge.saveFile(name, mime, content); return; }
  const url = URL.createObjectURL(new Blob([content], {type: mime}));
  const a = Object.assign(document.createElement('a'), {href: url, download: name});
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  showToast('Arquivo exportado: ' + name);
}
// Chamado pelo app Android após salvar o arquivo
window.onNativeFileSaved = ok => showToast(ok ? 'Arquivo salvo com sucesso' : 'Exportação cancelada');

function exportBackup() {
  const payload = JSON.stringify({app: 'agro-operacoes', exportedAt: new Date().toISOString(), data: db}, null, 1);
  downloadFile(`mercaplant-backup-${today()}.json`, 'application/json', payload);
}
function restoreBackup(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { showToast('Arquivo inválido'); return; }
  const data = parsed?.app === 'agro-operacoes' ? parsed.data : null;
  if (!data || !COLLECTIONS.some(c => Array.isArray(data[c]))) { showToast('Este arquivo não é um backup do MercaPlant'); return; }
  const n = COLLECTIONS.reduce((s, c) => s + (data[c]?.length || 0), 0);
  confirmDialog(`Restaurar backup de ${parsed.exportedAt ? new Date(parsed.exportedAt).toLocaleString('pt-BR') : 'data desconhecida'} com ${n} registros? Os dados atuais deste dispositivo serão substituídos.`, () => {
    const deste = db.settings;
    db = normalizarDb(data);
    // Identidade deste aparelho e última sincronização continuam as daqui (o backup pode ter vindo de outro aparelho)
    for (const k of ['aparelhoId', 'nomeAparelho', 'ultimaSync']) { if (deste[k] !== undefined) db.settings[k] = deste[k]; else delete db.settings[k]; }
    impressoes = null; save(); applySettings(); showToast('Backup restaurado');
  }, 'Restaurar');
}

const CSV_DEFS = {
  operations: ['operacoes', [['Data', o => fmtDate(o.date)], ['Hora', o => o.time], ['Tipo', o => o.type], ['Local', opPlace], ['Máquina', o => machineName(o.machineId)], ['Outras máquinas', o => (o.maquinas || []).map(machineName).filter(Boolean).join(', ')], ['Área (ha)', o => opTemArea(o) ? o.area : ''], ['Sementes (kg)', o => o.kg], ['Operador', o => o.operator], ['Situação', o => o.status], ['Observações', o => o.notes]], db => db.operations.slice().sort(byDateDesc)],
  stock: ['estoque', [['Item', s => s.name], ['Categoria', s => s.category], ['Saldo', s => s.qty], ['Unidade', s => s.unit], ['Mínimo', s => s.min], ['Local', s => s.location], ['Custo médio (R$/un)', s => custoMedio(s) ?? ''], ['Valor em estoque (R$)', s => custoMedio(s) != null ? Math.round(custoMedio(s) * Number(s.qty || 0) * 100) / 100 : '']], db => db.stock],
  fuel: ['abastecimentos', [['Data', f => fmtDate(f.date)], ['Máquina', f => machineName(f.machineId) || 'Máquina removida'], ['Litros', f => Number(f.liters) || ''], ['Horímetro/odômetro', f => Number(f.hours) || ''], ['Tanque', f => f.cheio === 'Sim' ? 'Cheio' : 'Parcial'], ['Origem', f => f.origem === 'estoque' ? 'Estoque' : 'Posto'], ['Valor (R$)', f => Number(f.value) > 0 ? Number(f.value) : ''], ['Operador', f => f.operator], ['Observações', f => f.notes]], db => db.fuel.slice().sort(byDateDesc)],
  colheitas: ['colheitas', [['Data', c => fmtDate(c.date)], ['Talhão', c => fieldName(c.fieldId) || 'Talhão removido'], ['Cultura', c => c.cultura], ['Safra', c => c.season], ['Peso (kg)', c => Number(c.kg) || ''], ['Sacas (60 kg)', c => Number(c.kg) > 0 ? Math.round(Number(c.kg) / KG_SACA_GRAO * 10) / 10 : ''], ['Umidade (%)', c => c.umidade ?? ''], ['Destino', c => c.destino], ['Observações', c => c.notes]], db => db.colheitas.slice().sort(byDateDesc)],
  chuvas: ['chuvas', [['Data', c => fmtDate(c.date)], ['Hora', c => c.hora], ['Local', c => fieldName(c.fieldId) || 'Sede'], ['Chuva (mm)', c => Number(c.mm)], ['Origem', c => c.fonte || 'pluviômetro'], ['Observações', c => c.notes]], db => db.chuvas.slice().sort(byDateDesc)]
};
// Relatórios: um botão só; a pessoa escolhe o que exportar (abre no Excel e no Google Planilhas)
const CSV_NOMES = {operations: 'Operações', stock: 'Estoque', fuel: 'Abastecimentos', colheitas: 'Colheitas', chuvas: 'Chuvas'};
function escolherCsv() {
  const lista = {operations: db.operations, stock: db.stock, fuel: db.fuel, colheitas: db.colheitas, chuvas: db.chuvas};
  openForm({title: 'Exportar planilha (CSV)', sub: 'Abre no Excel ou no Google Planilhas. Todos os registros, do mais novo para o mais antigo.', values: {tipo: 'operations'}, submit: 'Baixar',
    fields: [{k: 'tipo', label: 'O que exportar', type: 'select', required: true, full: true, options: Object.entries(CSV_NOMES).map(([value, nome]) => ({value, label: `${nome} (${(lista[value] || []).length})`}))}],
    onSubmit: v => { if (!CSV_DEFS[v.tipo]) return 'Escolha o que exportar'; exportCsv(v.tipo); }});
}
function exportCsv(kind) {
  const [name, cols, rows] = CSV_DEFS[kind];
  const cell = v => { const s = typeof v === 'number' ? String(v).replace('.', ',') : String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = '﻿' + [cols.map(c => c[0]).join(';'), ...rows(db).map(r => cols.map(c => cell(c[1](r))).join(';'))].join('\r\n');
  downloadFile(`mercaplant-${name}-${today()}.csv`, 'text/csv', csv);
}

function loadSamples() {
  const f1 = uid(), f2 = uid(), f3 = uid(), m1 = uid(), m2 = uid(), m3 = uid(), s1 = uid(), s2 = uid(), s3 = uid(), l1 = uid(), l2 = uid(), grupo = uid(), conta = uid(), venda = uid();
  db.fields.push({id: f1, name: 'Talhão 07', area: 84.5, crop: 'Soja', cultivar: 'BMX Zeus', season: '2026/27', plantingDate: today()}, {id: f2, name: 'Talhão 08', area: 62, crop: 'Soja', cultivar: 'NS 7709', season: '2026/27'}, {id: f3, name: 'Talhão 12', area: 110, crop: 'Milho', cultivar: 'P3898', season: '2026/27'});
  db.machines.push({id: m1, name: 'Trator 7230J', type: 'Trator', model: 'John Deere 7230J', hours: 1492, interval: 250, nextService: 1500}, {id: m2, name: 'Colheitadeira 01', type: 'Colheitadeira', model: 'S540', hours: 3120, interval: 250, nextService: 3250}, {id: m3, name: 'Pulverizador 4730', type: 'Pulverizador', model: 'JD 4730', hours: 860, interval: 200, nextService: 1000});
  db.hourLogs.push({id: uid(), machineId: m1, date: daysAgo(1), hours: 1492, previous: 1480});
  [[20, 1452, 0], [10, 1471, 190], [1, 1492, 215]].forEach(([d, h, l]) => db.fuel.push({id: uid(), machineId: m1, date: daysAgo(d), hours: h, liters: l || 180, cheio: 'Sim', origem: 'posto', value: ''}));
  // Histórico das últimas semanas (exemplo) para os indicadores da Visão Geral
  [[m1, 1480, [9, 7, 11, 8, 10, 6]], [m2, 3120, [12, 14, 9, 13, 0, 0]], [m3, 860, [6, 0, 8, 5, 7, 9]]].forEach(([id, h, semanas]) => {
    let atual = h;
    semanas.forEach((d, i) => { if (!d) return; db.hourLogs.push({id: uid(), machineId: id, date: daysAgo(3 + i * 7), hours: atual, previous: atual - d}); atual -= d; });
  });
  [[f3, 'Colheita', m2, 55, 6], [f3, 'Colheita', m2, 55, 8], [f1, 'Preparo de solo', m1, 42, 13], [f2, 'Adubação', m1, 31, 15], [f2, 'Preparo de solo', m1, 31, 20], [f1, 'Aplicação', m3, 84.5, 22], [f3, 'Aplicação', m3, 110, 27]]
    .forEach(([fieldId, type, machineId, area, d]) => db.operations.push({id: uid(), date: daysAgo(d), time: '07:00', type, fieldId, machineId, status: 'Concluída', area}));
  db.maintenances.push({id: uid(), machineId: m2, kind: 'Preventiva', date: today(), description: 'Troca de filtros e inspeção', status: 'Aberta'},
    {id: uid(), machineId: m1, kind: 'Preventiva', date: daysAgo(20), doneDate: daysAgo(19), description: 'Revisão de 1.250 h — óleo e filtros', status: 'Concluída', cost: 3200},
    {id: uid(), machineId: m3, kind: 'Corretiva', date: daysAgo(9), doneDate: daysAgo(8), description: 'Troca de mangueiras da barra', status: 'Concluída', cost: 1650});
  db.operations.push(
    {id: uid(), date: today(), time: '07:10', type: 'Plantio', fieldId: f1, machineId: m1, status: 'Em andamento', area: 40, operator: 'Equipe A', notes: 'Plantadeira 30 linhas'},
    {id: uid(), date: today(), time: '09:00', type: 'Tratamento de sementes', place: 'Unidade de beneficiamento', status: 'Programada', notes: 'Lote SM-026'},
    {id: uid(), date: today(), time: '06:30', type: 'Aplicação', fieldId: f3, machineId: m3, status: 'Concluída', area: 110, notes: 'Concluída 10:35'},
    {id: uid(), date: daysAgo(-1), time: '07:00', type: 'Plantio', fieldId: f2, machineId: m1, status: 'Programada'});
  db.stock.push({id: s1, name: 'Tratamento TS-04', category: 'Tratamento de sementes', unit: 'L', qty: 18, min: 20, location: 'Galpão 2', avgCost: 96.5}, {id: s2, name: 'Óleo diesel S10', category: 'Combustível', unit: 'L', qty: 4200, min: 1500, location: 'Tanque', avgCost: 6.1}, {id: s3, name: 'Fertilizante 04-14-08', category: 'Fertilizante', unit: 't', qty: 36, min: 10, location: 'Armazém', avgCost: 3150});
  db.expenses.push({id: uid(), date: daysAgo(4), category: 'Combustível', description: 'Diesel S10 — 1.500 L', value: 9150, machineId: '', fieldId: '', season: '2026/27'},
    {id: uid(), date: daysAgo(15), category: 'Mão de obra', description: 'Diárias de plantio', value: 2400, fieldId: f1, season: '2026/27'},
    {id: uid(), date: daysAgo(2), category: 'Peças', description: 'Pontas de pulverização', value: 980, machineId: m3, season: '2026/27'});
  db.contas.push({id: uid(), tipo: 'pagar', grupo, descricao: 'Fertilizante 04-14-08', categoria: 'Insumos', parceiro: 'Revenda', valor: 18900, vencimento: daysAgo(-5), parcela: '1/2', status: 'aberta', lancarGasto: 'Sim'},
    {id: uid(), tipo: 'pagar', grupo, descricao: 'Fertilizante 04-14-08', categoria: 'Insumos', parceiro: 'Revenda', valor: 18900, vencimento: daysAgo(-35), parcela: '2/2', status: 'aberta', lancarGasto: 'Sim'},
    {id: conta, tipo: 'receber', descricao: 'Venda de soja — 1.200 sc', categoria: 'Venda de grãos', parceiro: 'Cooperativa', valor: 156000, vencimento: daysAgo(-20), status: 'aberta', season: '2025/26', vendaId: venda});
  db.vendas.push({id: venda, cultura: 'Soja', season: '2025/26', date: daysAgo(10), sacas: 1200, preco: 130, valor: 156000, comprador: 'Cooperativa', recebimento: 'A prazo', vencimento: daysAgo(-20), contaId: conta});
  [[1, 18], [6, 32.5], [14, 12], [25, 41]].forEach(([d, mm]) => db.chuvas.push({id: uid(), date: daysAgo(d), mm, fieldId: ''}));
  db.monitoramentos.push({id: uid(), fieldId: f3, date: daysAgo(2), tipo: 'Praga', alvo: 'Lagarta-do-cartucho', estadio: 'V6', valor: 12, unidade: '% plantas atacadas', pontos: 10});
  db.colheitas.push({id: uid(), fieldId: f1, cultura: 'Soja', season: '2025/26', date: daysAgo(160), kg: 324480, umidade: 13}, {id: uid(), fieldId: f2, cultura: 'Soja', season: '2025/26', date: daysAgo(158), kg: 230640, umidade: 13.5});
  db.expenses.push({id: uid(), date: daysAgo(300), category: 'Insumos', description: 'Custeio da safra 2025/26 (resumo)', value: 380250, fieldId: f1, season: '2025/26'}, {id: uid(), date: daysAgo(300), category: 'Insumos', description: 'Custeio da safra 2025/26 (resumo)', value: 279000, fieldId: f2, season: '2025/26'});
  db.movements.push({id: uid(), itemId: s1, kind: 'Entrada', qty: 18, date: daysAgo(30), before: 0, after: 18, lote: 'TS4-2611', validade: daysAgo(-40), supplier: 'Revenda'});
  db.movements.push({id: uid(), itemId: s3, kind: 'Saída', qty: 12, date: today(), fieldId: f1, before: 48, after: 36, unitCost: 3150, value: 37800, notes: 'Adubação de plantio'});
  db.lots.push({id: l1, code: 'SM-024', species: 'Soja', cultivar: 'BMX Zeus', category: 'C1', fieldId: f1, season: '2025/26', weight: 42000, status: 'Aguardando análise', germination: '', vigor: ''}, {id: l2, code: 'SM-026', species: 'Soja', cultivar: 'NS 7709', category: 'S1', fieldId: f2, season: '2025/26', weight: 38500, status: 'Em beneficiamento', germination: 92, vigor: 86});
  db.ubs.push({id: uid(), lotId: l2, lote: {code: 'SM-026', species: 'Soja', cultivar: 'NS 7709', category: 'S1', season: '2025/26'}, inicio: daysAgo(2), status: 'Em andamento',
    etapas: ['recebimento', 'pre_limpeza', 'secagem', 'ar_peneiras', 'espiral', 'mesa', 'tratamento', 'ensaque'], pulos: [],
    registros: {recebimento: {data: daysAgo(2), pesoKg: 38500, umidade: 13}, pre_limpeza: {data: daysAgo(2), descarteKg: 580, regulagem: ''}}});
  db.lotEvents.push({id: uid(), lotId: l1, date: daysAgo(12), title: 'Colheita', text: 'Umidade 13%'}, {id: uid(), lotId: l1, date: daysAgo(5), title: 'Amostra enviada ao laboratório', text: ''}, {id: uid(), lotId: l2, date: daysAgo(10), title: 'Análise registrada', text: 'Germinação 92% • vigor 86%'});
  save(); showToast('Dados de exemplo carregados'); render();
}

// ---------- Ações (delegação de eventos) ----------
const ACTIONS = {
  'nav': id => go(id),
  'op-new': () => operationForm(), 'op-field': id => operationForm({fieldId: id}),
  'op-edit': id => operationForm(find('operations', id)),
  'op-del': id => confirmDialog('Excluir esta operação?', () => remove('operations', id)),
  'op-start': id => { const o = find('operations', id); o.status = 'Em andamento'; o.startedAt = new Date().toISOString(); if (!o.time) o.time = nowTime(); save(); showToast('Operação iniciada'); render(); },
  'op-done': id => { const o = find('operations', id); o.status = 'Concluída'; o.finishedAt = new Date().toISOString(); save(); showToast('Operação concluída'); render(); },
  'op-filter': id => { opFilter = id; render(); },
  'mc-new': () => machineForm(), 'mc-edit': id => machineForm(find('machines', id)),
  'mc-del': id => {
    const abertas = openMaintenances(id).length;
    confirmDialog(`Excluir esta máquina? Os registros de horímetro${abertas ? ` e ${abertas} ${abertas === 1 ? 'ordem de manutenção em aberto' : 'ordens de manutenção em aberto'}` : ''} dela também serão removidos. Manutenções concluídas e seus custos ficam no histórico. Se a máquina só saiu de uso, prefira marcá-la como Inativa em Editar.`, () => {
      remove('machines', id); db.hourLogs = db.hourLogs.filter(h => h.machineId !== id);
      const sai = db.maintenances.filter(m => m.machineId === id && m.status !== 'Concluída');
      if (typeof fotosAoExcluir === 'function') fotosAoExcluir('maintenances', sai);
      db.maintenances = db.maintenances.filter(m => !sai.includes(m)); save();
    });
  },
  'hour-new': id => hourForm(id),
  'mt-new': id => maintenanceForm(id ? {machineId: id} : {}), 'mt-edit': id => maintenanceForm(find('maintenances', id)),
  'mt-done': id => { finishMaintenance(find('maintenances', id)); render(); },
  'mt-iniciar': id => { const mt = find('maintenances', id); if (!mt) return; mt.status = 'Aberta'; mt.date = today(); upsert('maintenances', mt); showToast(`Manutenção iniciada: ${mt.description || mt.kind}`); render(); },
  'mt-del': id => confirmDialog('Excluir esta ordem de manutenção?', () => remove('maintenances', id)),
  'fd-new': () => fieldForm(), 'fd-edit': id => fieldForm(find('fields', id)), 'fd-hist': id => go('talhao/' + id),
  'fd-del': id => confirmDialog('Excluir este talhão? Operações e lotes vinculados ficarão sem talhão.', () => remove('fields', id)),
  'lot-new': () => lotForm(), 'lot-edit': id => lotForm(find('lots', id)), 'lot-event': id => lotEventForm(id),
  'st-new': () => stockForm(), 'st-edit': id => stockForm(find('stock', id)),
  // As movimentações ficam: são o histórico de insumos aplicados nos talhões e lotes (aparecem como “Item removido”)
  'st-del': id => confirmDialog('Excluir este item do estoque? O histórico de movimentações e de insumos aplicados nos talhões é mantido.', () => { if (remove('stock', id) !== false) showToast('Excluído'); }),
  'mov-new': id => movementForm(id),
  'st-ajuste': id => movementForm(id, 'Ajuste de inventário'),
  'rep-days': id => { reportDays = Number(id); render(); },
  'csv': id => exportCsv(id),
  'csv-escolher': escolherCsv,
  'backup': exportBackup,
  'restore': () => $('#restoreInput').click(),
  'seed': () => db.lots.some(l => ['SM-024', 'SM-026'].includes(l.code)) ? showToast('Os dados de exemplo já foram carregados neste aparelho') : confirmDialog('Adicionar dados de exemplo aos registros deste dispositivo?', loadSamples, 'Carregar'),
  'wipe': () => confirmDialog('Apagar TODOS os dados deste dispositivo? Faça um backup antes. Esta ação não pode ser desfeita.', () => { const settings = db.settings; db = emptyDb(); db.settings = settings; impressoes = null; /* apagar este aparelho não apaga os outros na sincronização */ save(); showToast('Dados apagados'); }, 'Apagar tudo')
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || !ACTIONS[el.dataset.act]) return;
  e.preventDefault();
  try { const r = ACTIONS[el.dataset.act](el.dataset.id); if (r?.catch) r.catch(falhaInesperada); } catch (err) { falhaInesperada(err); }
});
// Erro inesperado: avisa o usuário em vez de deixar a tela travada (os dados já salvos não são afetados)
let ultimaFalha = 0;
function falhaInesperada(err) {
  console.error(err);
  if (Date.now() - ultimaFalha < 2000) return;
  ultimaFalha = Date.now();
  showToast('Algo deu errado nesta tela. Seus dados salvos não foram afetados — tente de novo ou volte ao início.', true);
}
addEventListener('error', e => falhaInesperada(e.error || e.message));
addEventListener('unhandledrejection', e => falhaInesperada(e.reason));

// ---------- Roteamento por hash (permite voltar com o botão do Android) ----------
function parseRoute() {
  const [name, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  return {name: VIEWS[name] ? name : 'inicio', arg: rest.join('/')};
}
function go(route, anchor) {
  const target = '#/' + route;
  if (location.hash === target) render(anchor); else { pendingAnchor = anchor; location.hash = target; }
}
let pendingAnchor;
// Telas agrupadas num só item do menu, com abas no topo (a rota de cada aba continua valendo em links e atalhos)
const ABAS = {
  financeiro: [['gastos', 'Gastos'], ['financeiro', 'Contas'], ['lcdpr', 'LCDPR']],
  sementes: [['sementes', 'Painel'], ['lotes', 'Lotes'], ['ubs', 'Beneficiamento']],
  maquinas: [['maquinas', 'Máquinas'], ['implementos', 'Implementos']]
};
const GRUPO_DA_ROTA = Object.fromEntries(Object.entries(ABAS).flatMap(([g, l]) => l.map(([r]) => [r, g])));
const barraAbas = name => { const g = GRUPO_DA_ROTA[name]; return g ? `<nav class="abas" aria-label="Seções">${ABAS[g].map(([r, t]) => `<button class="${r === name ? 'active' : ''}" data-act="nav" data-id="${r}"${r === name ? ' aria-current="page"' : ''}>${esc(t)}</button>`).join('')}</nav>` : ''; };
function render(anchor = pendingAnchor) {
  pendingAnchor = undefined;
  const {name, arg} = parseRoute();
  const key = name === 'talhao' ? 'talhoes' : name;
  try { view.innerHTML = VIEWS[name](arg || anchor); } catch (err) {
    console.error(err);
    view.innerHTML = `<section class="card">${empty('Não foi possível abrir esta tela', 'Seus dados salvos não foram afetados. Volte ao início e tente de novo; se continuar, faça um backup em Ajustes → Dados e backup.', {act: 'nav', id: 'inicio', label: 'Voltar ao início'})}</section>`;
    return;
  }
  document.querySelector('.app').classList.toggle('nx-home', key === 'inicio');
  const menu = (typeof menuDaRota === 'function' && menuDaRota(name, arg)) || GRUPO_DA_ROTA[key] || key;
  const subTela = GRUPO_DA_ROTA[key] && !ABAS[GRUPO_DA_ROTA[key]]?.some(([r]) => r === key) && TITLES[key];
  const titulo = subTela || TITLES[menu] || TITLES[key];
  $('#viewTitle').textContent = titulo || (name === 'talhao' ? 'Talhões' : 'MercaPlant');
  document.title = `${titulo || 'MercaPlant'} — MercaPlant`;
  const ativo = $$('[data-route]').some(b => b.dataset.route === menu) ? menu : String(menu).split('/')[0];
  $$('[data-route]').forEach(b => b.classList.toggle('active', b.dataset.route === ativo));
  // Abas só nas telas de lista do grupo (não no detalhe de um lote ou de uma ordem)
  if (GRUPO_DA_ROTA[name] && !arg) view.querySelector('.view-head')?.insertAdjacentHTML('afterend', barraAbas(name));
  try { VIEWS[name].after?.(anchor); } catch (err) { falhaInesperada(err); }
  const h2 = view.querySelector('.view-head h2'), igual = t => semAcentoApp(t).replace(/[^a-z]/g, '');
  if (h2 && igual(h2.textContent) === igual($('#viewTitle').textContent)) h2.classList.add('repetido');
  // Linha pequena acima do título (padrão das prévias): o grupo do menu da tela — ex.: “Grãos e sementes”
  if (h2) { let g = $('.sidebar .nav [data-route].active'); while (g && !g.classList.contains('nav-grupo')) g = g.previousElementSibling;
    const ext = view.querySelector('.view-head')?.dataset.eyebrow, txt = ext || g?.textContent.replace(/[▾▸▼►]/g, '').trim(); if (txt) h2.insertAdjacentHTML('beforebegin', `<span class="eyebrow">${esc(ext || txt.charAt(0) + txt.slice(1).toLowerCase())}</span>`); }
}
const semAcentoApp = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// Menus "⋯ Mais": fecham ao tocar fora ou ao escolher uma opção
document.addEventListener('click', e => $$('.menu-mais[open]').forEach(d => { if (!d.contains(e.target) || e.target.closest('.menu-lista button')) d.open = false; }));
// Menu ⋯ abre para o lado que cabe na tela: perto da borda esquerda, abre para a direita (o texto não fica cortado)
function menuNaTela(d) {
  const m = d.querySelector(':scope > .menu-lista'); if (!m) return;
  Object.assign(m.style, {left: '', right: '', maxWidth: `${Math.max(200, innerWidth - 16)}px`});
  const r = m.getBoundingClientRect(), s = d.getBoundingClientRect();
  if (r.left < 8) Object.assign(m.style, {right: 'auto', left: `${Math.max(8, Math.min(s.left, innerWidth - 8 - r.width)) - s.left}px`});
  else if (r.right > innerWidth - 8) Object.assign(m.style, {left: 'auto', right: `${r.right - (innerWidth - 8)}px`});
  // Embaixo: não fica atrás da barra de baixo, do Edy nem do botão +. Cabe acima? Abre para cima; senão rola a tela até caber
  Object.assign(m.style, {top: '', bottom: ''});
  const vis = el => { const b = el?.getBoundingClientRect(); return b && b.width && b.height && getComputedStyle(el).visibility !== 'hidden' ? b : null; }; // fixos não têm offsetParent
  const nav = vis(document.querySelector('.mobile-nav')), fab = vis(document.querySelector('.fab'));
  const limite = Math.min(innerHeight - 8, nav ? nav.top - 44 : Infinity, fab && fab.left < s.right + 8 ? fab.top - 8 : Infinity);
  const r2 = m.getBoundingClientRect(), topo = (vis(document.querySelector('.topbar, header.top, .app-top')) || {bottom: 0}).bottom + 8;
  if (r2.bottom <= limite) return;
  if (s.top - 6 - r2.height >= topo) Object.assign(m.style, {top: 'auto', bottom: 'calc(100% + 6px)'});
  else scrollBy({top: r2.bottom - limite, behavior: 'smooth'});
}
document.addEventListener('toggle', e => { if (e.target?.matches?.('details.menu-mais') && e.target.open) menuNaTela(e.target); }, true);
let lastRoute = '';
addEventListener('hashchange', () => { const r = location.hash; if (r !== lastRoute) { lastRoute = r; if (modal.classList.contains('open')) closeModal(); render(); scrollTo(0, 0); } });
lastRoute = location.hash;
// Renderiza depois que todos os scripts (inclusive afericao.js) foram carregados
addEventListener('DOMContentLoaded', () => { render(); if (avisoBanco) showToast(avisoBanco, true); });

// ---------- Rede, instalação e service worker ----------
const setNetwork = () => { $('#netStatus').textContent = navigator.onLine ? 'Disponível offline' : 'Modo offline ativo'; };
addEventListener('online', setNetwork); addEventListener('offline', setNetwork); setNetwork();
let installPrompt = null; const installBtn = $('#installBtn');
addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; installBtn.classList.add('show'); });
installBtn.onclick = async () => { if (!installPrompt) { showToast('Abra o menu do navegador e escolha “Instalar aplicativo”'); return; } installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; installBtn.classList.remove('show'); };
addEventListener('appinstalled', () => showToast('Aplicativo instalado com sucesso'));
// No app Android os arquivos já vêm do APK; o service worker serve apenas à versão web (PWA).
if ('serviceWorker' in navigator && !window.AndroidBridge) addEventListener('load', () => {
  const jaControlado = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', {updateViaCache: 'none'}).then(reg => {
    // Procura versão nova ao voltar para o app (e a cada hora com ele aberto)
    const conferir = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') conferir(); });
    setInterval(conferir, 3600000);
  }).catch(() => {});
  // A versão nova assumiu: oferece recarregar (só quando já havia uma versão antes, não na primeira instalação)
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!jaControlado || document.getElementById('novaVersao')) return;
    const bar = Object.assign(document.createElement('div'), {id: 'novaVersao', className: 'nova-versao', role: 'status'});
    bar.innerHTML = '<span>Nova versão do MercaPlant disponível.</span><button type="button">Atualizar agora</button>';
    bar.querySelector('button').onclick = () => location.reload();
    document.body.append(bar);
  });
});
// App Android (APK). As telas novas chegam SEM REINSTALAR: o app confere o site, baixa só o que mudou e avisa
// "Versão nova pronta" (entra na hora, sem sair do app). O APK novo só é pedido quando muda a parte Android;
// então ele instala por cima — sem perguntar no Android 12+ depois da 1ª vez (já baixado no Wi-Fi, instala ao sair do app).
const APK_RELEASES = 'https://api.github.com/repos/Simulagamer-ofc/AgroOperacoes/releases/latest';
const versaoNums = v => (String(v).match(/\d+/g) || []).map(Number);
function versaoMaior(a, b) {
  const x = versaoNums(a), y = versaoNums(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; }
  return false;
}
// Versão das telas em uso (a que aparece no menu); pode ser mais nova que a do APK
const versaoTelas = () => (document.querySelector('.versao')?.textContent || '').trim().replace(/^v/i, '');
// "Adiar": o aviso some agora e volta na próxima vez que o app for aberto (ou em 4 horas, se o app ficar aberto).
// Vale para as telas e para o APK. Ao abrir, o app sempre procura versão nova e mostra o aviso se houver.
const ADIAR_HORAS = 4;
const VOLTA_CONTA_COMO_ABRIR = 5 * 60000; // voltar para o app depois de 5 min fora conta como abrir de novo
const atualizacaoAdiada = () => Number(safeStorage.get('mp-atualizar-adiado-ate') || 0) > Date.now();
function adiarAtualizacao() {
  safeStorage.set('mp-atualizar-adiado-ate', String(Date.now() + ADIAR_HORAS * 3600000));
  document.querySelectorAll('#novaVersaoTelas, #novaVersaoApk').forEach(b => b.remove());
  showToast('Combinado. Aviso de novo na próxima vez que você abrir o app.');
  setTimeout(() => { avisoTelas(window.otaEstado); const v = window.AndroidBridge?.appVersion?.(); if (v) avisoApk(v); }, ADIAR_HORAS * 3600000 + 1000);
}
function avisoApk(instalada) {
  let nova = null; try { nova = JSON.parse(safeStorage.get('agro-apk-nova') || 'null'); } catch { nova = null; }
  if (!nova || !versaoMaior(nova.versao, instalada) || atualizacaoAdiada()) return;
  const antiga = document.getElementById('novaVersaoApk');
  if (antiga) { if (antiga.querySelector('button:disabled')) return; antiga.remove(); }
  const bar = Object.assign(document.createElement('div'), {id: 'novaVersaoApk', className: 'nova-versao', role: 'status'});
  // App com atualizador: baixa e instala por cima; app antigo: link para baixar
  const porDentro = !!window.AndroidBridge?.atualizarApp && /\.apk$/i.test(nova.url || '');
  const e = window.otaEstado, baixado = !!(e?.apkBaixado && e?.silencioso);
  const txt = `Nova versão disponível${baixado ? '<small>Se preferir, instala sozinha quando você sair do app.</small>' : ''}`;
  bar.innerHTML = `<span class="nova-versao-txt">${txt}</span>${porDentro ? '<button type="button" class="nova-versao-baixar nova-versao-atualizar">Atualizar agora</button>' : `<a class="nova-versao-baixar" href="${esc(nova.url)}">Baixar</a>`}<button type="button" class="nova-versao-adiar">Adiar</button>`;
  bar.querySelector('.nova-versao-adiar').onclick = adiarAtualizacao;
  const at = bar.querySelector('.nova-versao-atualizar');
  if (at) at.onclick = () => apkAtualizar(nova.url, at);
  bar.dataset.url = nova.url || '';
  document.body.append(bar);
}
function apkAtualizar(url, bt) {
  const e = window.otaEstado;
  if (bt) { bt.disabled = true; bt.textContent = e?.apkBaixado ? 'Instalando…' : 'Baixando…'; }
  if (e?.apkBaixado && window.AndroidBridge?.apkInstalarAgora) window.AndroidBridge.apkInstalarAgora();
  else window.AndroidBridge.atualizarApp(url);
}
// Andamento da atualização do APK (chamado pelo Android)
window.onAtualizacao = ({etapa, pct, msg} = {}) => {
  if (etapa === 'baixado') { try { window.onOta?.(JSON.parse(window.AndroidBridge.otaEstado())); } catch { /* sem estado */ } return; }
  const bar = document.getElementById('novaVersaoApk'), bt = bar?.querySelector('.nova-versao-atualizar'), txt = bar?.querySelector('.nova-versao-txt');
  if (etapa === 'baixando') { if (bt) bt.textContent = pct >= 0 ? `Baixando ${pct}%` : 'Baixando…'; return; }
  if (etapa === 'instalando') { if (bt) bt.textContent = 'Instalando…'; if (txt) txt.innerHTML = msg || 'Confirme <b>Atualizar</b> na tela do Android. Seus dados continuam no app.'; return; }
  if (etapa === 'permissao') { if (bt) bt.textContent = 'Aguardando…'; if (txt) txt.textContent = msg; return; }
  // Troca de chave (só uma vez): precisa desinstalar; o botão vira o link para baixar o APK
  if (etapa === 'chave' && bt) { const a = Object.assign(document.createElement('a'), {className: 'nova-versao-baixar', href: bar.dataset.url, textContent: 'Baixar'}); bt.replaceWith(a); }
  // erro ou permissão negada: mostra o motivo e libera o botão
  else if (bt) { bt.disabled = false; bt.textContent = 'Atualizar agora'; }
  if (txt) txt.textContent = msg; else if (msg) showToast(msg, true);
};
// Sem o pacote das telas no site (ou sem internet para ele): confere a página de versões do GitHub
function conferirApkGithub(instalada) {
  if (navigator.onLine === false || Date.now() - Number(safeStorage.get('agro-apk-conferido') || 0) < 6 * 3600000) return;
  fetch(APK_RELEASES, {headers: {Accept: 'application/vnd.github+json'}}).then(r => r.ok ? r.json() : null).then(rel => {
    if (!rel?.tag_name) return;
    const apk = (rel.assets || []).find(a => /\.apk$/i.test(a.name)), versao = rel.tag_name.replace(/^v/i, '');
    safeStorage.set('agro-apk-conferido', String(Date.now()));
    // Telas já atualizadas sem reinstalar até essa versão: não precisa do APK
    if (window.otaEstado?.suporta && !versaoMaior(versao, versaoTelas())) return;
    safeStorage.set('agro-apk-nova', JSON.stringify({versao, url: apk?.browser_download_url || rel.html_url}));
    avisoApk(instalada);
  }).catch(() => {});
}
// ---- Telas novas sem reinstalar
let otaGithubFeito = false;
function otaAplicarAgora() {
  const v = window.otaEstado?.pronta?.versao || '';
  try { sessionStorage.setItem('mp-ota-aplicada', v || '-'); } catch { /* sem sessionStorage: só não mostra o aviso depois */ }
  window.AndroidBridge?.otaAplicar?.();
}
function avisoTelas(e) {
  let bar = document.getElementById('novaVersaoTelas');
  if (!e?.pronta || atualizacaoAdiada()) { bar?.remove(); return; }
  if (bar) return;
  bar = Object.assign(document.createElement('div'), {id: 'novaVersaoTelas', className: 'nova-versao', role: 'status'});
  bar.innerHTML = '<span class="nova-versao-txt">Nova versão disponível</span><button type="button" class="nova-versao-atualizar">Atualizar agora</button><button type="button" class="nova-versao-adiar">Adiar</button>';
  bar.querySelector('.nova-versao-atualizar').onclick = ev => { ev.currentTarget.disabled = true; ev.currentTarget.textContent = 'Atualizando…'; otaAplicarAgora(); };
  bar.querySelector('.nova-versao-adiar').onclick = adiarAtualizacao;
  document.body.append(bar);
}
function cartaoAtualizacoes() {
  const e = window.otaEstado; if (!e?.suporta) return '';
  const hora = e.verificadoEm ? new Date(e.verificadoEm).toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit'}) : '';
  let sit, bt = '';
  if (e.verificando) sit = `Procurando atualização…${e.progresso >= 0 ? ` baixando ${e.progresso}%` : ''}`;
  else if (e.pronta) { sit = `<b>Versão nova pronta${e.pronta.versao ? `: ${esc(e.pronta.versao)}` : ''}.</b> Atualiza em segundos, sem sair do app.`; bt = btn('Atualizar agora', 'ota-aplicar'); }
  else if (e.precisaApk) { sit = `<b>Versão nova do app: ${esc(e.precisaApk.versao)}.</b> Esta muda a parte do Android, então instala o app por cima${e.silencioso ? ', sem precisar confirmar' : ''}.`; bt = btn(e.apkBaixado ? 'Instalar agora' : 'Atualizar o app', 'apk-atualizar'); }
  else if (e.situacao === 'atual') sit = 'Você está com a versão mais nova.';
  else if (e.situacao === 'erro') sit = `Não foi possível conferir agora${e.erro ? ` (${esc(e.erro)})` : ''}. O app tenta de novo sozinho.`;
  else sit = 'O app confere sozinho a cada abertura.';
  return `<article class="card panel"><h3>Atualizações do app</h3>
    <p>Telas novas chegam <b>sem reinstalar</b>: o app baixa só o que mudou e atualiza em segundos, sem sair. Quando muda a parte do Android, o app avisa e instala por cima${e.silencioso ? ' sem perguntar' : ''}.</p>
    <p class="ota-sit">${sit}</p>
    <p class="muted">Versão das telas: <b>${esc(versaoTelas() || e.telas || '—')}</b> · App Android: <b>${esc(e.apk || '—')}</b>${hora ? ` · conferido às ${hora}` : ''}</p>
    <div class="btn-row">${bt}${btn(e.verificando ? 'Procurando…' : 'Procurar atualização', 'ota-verificar', '', 'secondary')}</div></article>`;
}
window.onOta = e => {
  if (!e?.suporta) return;
  const antes = window.otaEstado; window.otaEstado = e;
  const instalada = e.apk || window.AndroidBridge?.appVersion?.() || '';
  avisoTelas(e);
  if (e.precisaApk?.url) { safeStorage.set('agro-apk-nova', JSON.stringify({versao: e.precisaApk.versao, url: e.precisaApk.url})); avisoApk(instalada); }
  else if (antes?.apkBaixado !== e.apkBaixado) avisoApk(instalada);
  if (e.situacao === 'erro' && !otaGithubFeito) { otaGithubFeito = true; conferirApkGithub(instalada); }
  // Cartão em Ajustes → Minha conta: atualiza no lugar
  const c = [...document.querySelectorAll('.settings > .card')].find(x => x.querySelector(':scope > h3')?.textContent === 'Atualizações do app');
  if (c) { const t = document.createElement('div'); t.innerHTML = cartaoAtualizacoes(); const n = t.firstElementChild; if (n) { n.dataset.cfgSec = c.dataset.cfgSec || ''; n.hidden = c.hidden; c.replaceWith(n); } }
};
// Abrir o app: procura versão nova na hora (sem esperar o intervalo) e, se houver, mostra o aviso — mesmo que antes tenha adiado
function aoAbrirApp() {
  safeStorage.del('mp-atualizar-adiado-ate');
  if (navigator.onLine !== false) window.AndroidBridge?.otaVerificar?.();
  const e = window.otaEstado; if (!e) return;
  avisoTelas(e);
  const v = e.apk || window.AndroidBridge?.appVersion?.(); if (v) avisoApk(v);
}
// Voltou para o app (o Android avisa quanto tempo ficou fora): depois de um tempo fora, é como abrir de novo
window.onVoltouAoApp = ms => {
  if (ms >= VOLTA_CONTA_COMO_ABRIR) aoAbrirApp();
  else if (navigator.onLine !== false) window.AndroidBridge?.otaVerificar?.();
};
ACTIONS['ota-verificar'] = () => { window.AndroidBridge?.otaVerificar?.(); showToast('Procurando atualização…'); };
ACTIONS['ota-aplicar'] = () => otaAplicarAgora();
ACTIONS['apk-atualizar'] = () => { const u = window.otaEstado?.precisaApk?.url; if (u) { apkAtualizar(u); showToast(window.otaEstado?.apkBaixado ? 'Instalando a atualização…' : 'Baixando a atualização do app…'); } };
if (window.AndroidBridge?.appVersion) addEventListener('load', () => {
  const instalada = window.AndroidBridge.appVersion(); if (!instalada) return;
  let e = null; try { e = JSON.parse(window.AndroidBridge.otaEstado?.() || 'null'); } catch { e = null; }
  if (!e?.suporta) { avisoApk(instalada); conferirApkGithub(instalada); return; }
  window.onOta(e);
  aoAbrirApp();
  try {
    const v = sessionStorage.getItem('mp-ota-aplicada');
    if (v) { sessionStorage.removeItem('mp-ota-aplicada'); showToast(`MercaPlant atualizado${v !== '-' ? ` para a versão ${v}` : ''}. Seus dados continuam aqui.`); }
  } catch { /* sem sessionStorage */ }
});
// Confirma ao Android que esta versão das telas abriu direitinho (senão ele volta para a anterior em 30 s).
// Logo depois de montar a tela, sem esperar imagens e mapas (internet lenta não pode desfazer uma versão boa).
if (window.AndroidBridge?.otaOk) addEventListener('DOMContentLoaded', () => setTimeout(() => {
  if (document.getElementById('view')?.children.length || document.getElementById('nvPortao')) window.AndroidBridge.otaOk();
}, 1500));
// Ajustes: abrir uma seção (no celular, vazio volta para a lista)
ACTIONS['cfg-sec'] = id => { go(id ? 'cadastros/' + id : 'cadastros'); window.scrollTo(0, 0); };
