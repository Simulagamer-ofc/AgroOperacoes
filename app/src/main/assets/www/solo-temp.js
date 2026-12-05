'use strict';
/* MercaPlant — Temperatura do solo (estimativa do modelo de previsão do tempo, Open-Meteo, para o ponto da fazenda).
   • A 6 cm (perto da semente) e a 18 cm: agora, mínima e máxima do dia e os próximos 7 dias.
   • Para semear: soja pede solo de 20 °C para cima (20 a 30 °C, 25 °C o ideal) e milho acima de 10 °C — faixas do
     Zoneamento Agrícola de Risco Climático. Superfície acima de 45 °C prejudica raízes e nodulação.
   • Aviso "Solo frio para semear" quando há plantio programado para os próximos dias e o solo está abaixo da faixa.
   É estimativa para a região, não medição no talhão: palhada, umidade e tipo de solo mudam a temperatura real. */

const ST_CHAVE = 'agro-solo-temp', ST_QUENTE = 45;
const ST_CULTURAS = [
  {re: /soja/i, nome: 'soja', min: 20, ideal: 25, max: 30, faixa: '20 a 30 °C, ideal 25 °C'},
  {re: /milho/i, nome: 'milho', min: 10, faixa: 'acima de 10 °C'}
];
let stPedido = null;
const stLer = () => { try { return JSON.parse(safeStorage.get(ST_CHAVE) || 'null'); } catch { return null; } };

/** Busca (no máximo de hora em hora) a temperatura do solo de ontem até 7 dias à frente. */
function soloTemp(forcar = false) {
  const loc = typeof localDaFazenda === 'function' ? localDaFazenda() : null, h = stLer();
  if (!loc || navigator.onLine === false) return Promise.resolve(h);
  const perto = h && Math.abs(h.lat - loc.lat) < 0.01 && Math.abs(h.lon - loc.lon) < 0.01;
  if (!forcar && perto && Date.now() - h.em < 3600000) return Promise.resolve(h);
  if (stPedido) return stPedido;
  const q = new URLSearchParams({latitude: loc.lat.toFixed(4), longitude: loc.lon.toFixed(4), timezone: 'auto', past_days: '1', forecast_days: '8',
    hourly: 'soil_temperature_0cm,soil_temperature_6cm,soil_temperature_18cm'});
  stPedido = fetch('https://api.open-meteo.com/v1/forecast?' + q).then(r => r.ok ? r.json() : Promise.reject(new Error('solo ' + r.status)))
    .then(j => {
      const hr = j.hourly || {};
      if (!Array.isArray(hr.time) || !hr.time.length) return h;
      const novo = {em: Date.now(), lat: loc.lat, lon: loc.lon, t: hr.time, s0: hr.soil_temperature_0cm, s6: hr.soil_temperature_6cm, s18: hr.soil_temperature_18cm};
      safeStorage.set(ST_CHAVE, JSON.stringify(novo));
      return novo;
    }).catch(() => h).finally(() => { stPedido = null; });
  return stPedido;
}
/** Resumo: agora e cada dia (mínima, máxima e média a 6 cm, média a 18 cm, máxima na superfície). */
function stResumo(h = stLer(), agora = new Date()) {
  if (!h?.t?.length) return null;
  const hora = `${today()}T${String(agora.getHours()).padStart(2, '0')}:00`;
  let i = h.t.findIndex(t => t >= hora); if (i < 0) i = h.t.length - 1;
  const val = (arr, k) => Number.isFinite(arr?.[k]) ? arr[k] : null, dias = {};
  h.t.forEach((t, k) => {
    const d = t.slice(0, 10), x = dias[d] ||= {d, v6: [], v18: [], v0: []};
    if (val(h.s6, k) != null) x.v6.push(h.s6[k]); if (val(h.s18, k) != null) x.v18.push(h.s18[k]); if (val(h.s0, k) != null) x.v0.push(h.s0[k]);
  });
  const media = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
  const lista = Object.values(dias).filter(x => x.d >= today() && x.v6.length >= 12).map(x => ({d: x.d, min6: Math.min(...x.v6), max6: Math.max(...x.v6), med6: media(x.v6), med18: media(x.v18), max0: x.v0.length ? Math.max(...x.v0) : null}));
  if (!lista.length) return null;
  return {agora: {s6: val(h.s6, i), s18: val(h.s18, i), s0: val(h.s0, i)}, hoje: lista[0], dias: lista, em: h.em};
}
/** Situação para semear a cultura num dia (média do dia a 6 cm) e o primeiro dia em que o solo entra na faixa. */
function stSemeadura(cultura, r = stResumo(), dia = today()) {
  const c = ST_CULTURAS.find(x => x.re.test(String(cultura || ''))); if (!c || !r) return null;
  const d = r.dias.find(x => x.d === dia) || (dia < r.dias[0].d ? r.dias[0] : null); if (!d) return null;
  const frio = d.med6 < c.min, quente = c.max && d.med6 > c.max;
  const quando = frio ? r.dias.find(x => x.d > d.d && x.med6 >= c.min) : null;
  return {c, d, frio, quente, ok: !frio && !quente, quando};
}
const stGraus = v => v == null ? '—' : `${n1(v)} °C`;
const stSemana = (d, tipo = 'long') => new Date(d + 'T12:00:00').toLocaleDateString('pt-BR', {weekday: tipo}).replace('.', '').replace('-feira', '');
const stDiaNome = d => d === today() ? 'hoje' : d === addDias(today(), 1) ? 'amanhã' : `${stSemana(d)} (${fmtDate(d).slice(0, 5)})`;
const stDiaCurto = d => d === today() ? 'hoje' : stSemana(d, 'short').slice(0, 3);
/** Gráfico dos 7 dias: média a 6 cm (barra mín–máx) com a linha dos 20 °C da soja. */
function stGrafico(r) {
  const ds = r.dias.slice(0, 8), W = 320, H = 120, lo = Math.min(5, ...ds.map(d => d.min6)) - 1, hi = Math.max(35, ...ds.map(d => d.max6)) + 1;
  const y = v => H - 18 - (v - lo) / (hi - lo) * (H - 30), x = k => 24 + k * ((W - 34) / Math.max(1, ds.length - 1)), l20 = y(20);
  return `<svg class="st-graf" viewBox="0 0 ${W} ${H}" role="img" aria-label="Temperatura do solo a 6 cm nos próximos dias">
    <line x1="18" x2="${W - 6}" y1="${l20}" y2="${l20}" class="st-ref"/><text x="${W - 6}" y="${l20 - 4}" text-anchor="end" class="st-reft">20 °C</text>
    ${ds.map((d, k) => `<line x1="${x(k)}" x2="${x(k)}" y1="${y(d.max6)}" y2="${y(d.min6)}" class="st-faixa"/>`).join('')}
    <polyline points="${ds.map((d, k) => `${x(k)},${y(d.med6)}`).join(' ')}" class="st-linha"/>
    ${ds.map((d, k) => `<circle cx="${x(k)}" cy="${y(d.med6)}" r="3.5" class="${d.med6 >= 20 ? 'st-ok' : 'st-frio'}"/><text x="${x(k)}" y="${H - 4}" text-anchor="middle" class="st-dia">${esc(stDiaCurto(d.d))}</text>`).join('')}
  </svg>`;
}
/** Texto para semear (as culturas da faixa, ou só a do plantio programado). */
function stTextoSemeadura(r, culturas) {
  return culturas.map(cu => {
    const s = stSemeadura(cu.cultura, r, cu.data && cu.data >= today() ? cu.data : today()); if (!s) return '';
    const quando = cu.data && cu.data > today() ? ` ${stDiaNome(s.d.d)}` : '';
    return `<p class="st-sem ${s.ok ? 'ok' : 'aviso'}">${s.ok ? '✓' : '⚠'} <b>${esc(s.c.nome[0].toUpperCase() + s.c.nome.slice(1))}${cu.programado ? ` (plantio programado${cu.talhao ? ' no ' + esc(cu.talhao) : ''})` : ''}:</b> solo a ${stGraus(s.d.med6)}${quando} a 6 cm (média do dia). ${s.frio ? `Frio para semear (precisa de ${s.c.faixa})${s.quando ? `; deve chegar a ${s.c.min} °C ${stDiaNome(s.quando.d)}.` : '; não chega nos próximos 7 dias.'}` : s.quente ? `Acima de ${s.c.max} °C: quente para a semente.` : `Bom para semear (${s.c.faixa}).`}</p>`;
  }).join('');
}
function stPlantiosProgramados(fieldId) {
  return db.operations.filter(o => o.status === 'Programada' && typeof opPlantio === 'function' && opPlantio(o.type) && (!fieldId || o.fieldId === fieldId))
    .map(o => ({o, cultura: o.cultura || find('fields', o.fieldId)?.crop || '', data: o.date || today()})).filter(x => ST_CULTURAS.some(c => c.re.test(x.cultura)));
}
/** Detalhe (talhão e Clima): agora, hoje, gráfico, para semear, calor na superfície e o aviso de estimativa. */
function stDetalhe(r, fieldId) {
  const prog = stPlantiosProgramados(fieldId).map(x => ({cultura: x.cultura, data: x.data, programado: true, talhao: fieldId ? '' : fieldName(x.o.fieldId)}));
  const culturas = prog.length ? prog : ST_CULTURAS.map(c => ({cultura: c.nome}));
  const quente = r.dias.find(d => d.max0 != null && d.max0 >= ST_QUENTE);
  return `<p>Hoje a 6 cm: mínima ${stGraus(r.hoje.min6)}, máxima ${stGraus(r.hoje.max6)} (média ${stGraus(r.hoje.med6)}). A 18 cm: média ${stGraus(r.hoje.med18)}.</p>
    ${stGrafico(r)}${stTextoSemeadura(r, culturas)}
    ${quente ? `<p class="st-sem aviso">⚠ A superfície do solo pode passar de ${ST_QUENTE} °C ${stDiaNome(quente.d)} (${stGraus(quente.max0)}): calor assim prejudica raízes e nodulação. A palhada segura a temperatura.</p>` : ''}
    <p class="nota">Estimativa da previsão do tempo para a região, não medição no talhão: palhada, umidade e tipo de solo mudam a temperatura real. Faixas para semear do Zoneamento Agrícola de Risco Climático.</p>`;
}
/** Linha "Temperatura do solo" no bloco técnico do talhão. */
function stLinhaTalhao(f) {
  const r = stResumo();
  if (!r) { soloTemp().then(n => { if (n && parseRoute().name === 'talhao' && !document.querySelector('[data-tec="solotemp"]')) render(); }); return ''; }
  if (Date.now() - r.em > 3600000) soloTemp();
  const prog = stPlantiosProgramados(f.id)[0], s = prog ? stSemeadura(prog.cultura, r, prog.data >= today() ? prog.data : today()) : null;
  return tecLinha(tecHex('termo'), 'Temperatura do solo', `${stGraus(r.agora.s6 ?? r.hoje.med6)} a 6 cm agora${s ? ` • ${s.ok ? 'bom' : s.frio ? 'frio' : 'quente'} para ${s.c.nome} ${s.d.d === today() ? 'hoje' : s.d.d === addDias(today(), 1) ? 'amanhã' : stDiaCurto(s.d.d)}` : ''}`,
    s && !s.ok ? 'st-alerta' : '', stDetalhe(r, f.id), 'solotemp');
}
/** Cartão na tela do Clima. */
function stCartaoClima() {
  const r = stResumo();
  return `<section class="card panel st-card" id="stCard"><h3 style="margin:0 0 6px">Temperatura do solo</h3>${r
    ? `<div class="lote-nums"><span><small>Agora a 6 cm</small><b>${stGraus(r.agora.s6)}</b></span><span><small>Agora a 18 cm</small><b>${stGraus(r.agora.s18)}</b></span><span><small>Hoje a 6 cm</small><b>${Math.round(r.hoje.min6)}–${Math.round(r.hoje.max6)} °C</b></span></div>${stDetalhe(r)}`
    : `<p class="nota" style="margin:0">${navigator.onLine === false ? 'Sem internet: a temperatura do solo aparece quando houver sinal.' : 'Buscando a temperatura do solo…'}</p>`}</section>`;
}

// ---------- Ligações ----------
if (typeof TEC_IC !== 'undefined') TEC_IC.termo = '<path d="M10 4.5a2 2 0 0 1 4 0v9.2a4 4 0 1 1-4 0z"/><path d="M12 9v7"/><path d="M3 21h18"/>';
if (typeof tecBlocoTalhao === 'function') {
  const tecSemSolo = tecBlocoTalhao;
  // eslint-disable-next-line no-global-assign
  tecBlocoTalhao = (f, completo = false) => {
    const html = tecSemSolo(f, completo), linha = stLinhaTalhao(f);
    if (!linha) return html;
    if (!html) return `<div class="tec-bloco" data-tec-talhao="${esc(f.id)}">${linha}</div>`;
    const i = html.indexOf('<details class="tec-linha', html.indexOf('data-tec="agua"') + 1); // logo depois da água no solo
    return i > 0 ? html.slice(0, i) + linha + html.slice(i) : html.replace(/<\/div>$/, linha + '</div>');
  };
}
if (typeof VIEWS !== 'undefined' && VIEWS.clima) {
  const climaSemSolo = VIEWS.clima, depois = VIEWS.clima.after;
  VIEWS.clima = (...a) => {
    const html = climaSemSolo(...a), marca = '<section class="card panel cd-chuva-card">';
    return html.includes(marca) ? html.replace(marca, stCartaoClima() + marca) : html;
  };
  VIEWS.clima.after = (...a) => {
    const r = depois?.(...a);
    soloTemp().then(() => { const c = document.getElementById('stCard'); if (c) c.outerHTML = stCartaoClima(); });
    return r;
  };
}
setTimeout(() => soloTemp(), 4000); // deixa pronta para os avisos e as telas
