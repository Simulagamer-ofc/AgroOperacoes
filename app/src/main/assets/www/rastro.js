'use strict';
/* MercaPlant — Rastro da operação e aviso ao chegar no talhão (GPS, funciona sem internet).
   • Gravar rastro: durante a operação em andamento, grava por onde a máquina (ou você) passou e mostra no mapa a faixa
     já feita, com a largura de trabalho, e quanto do talhão foi coberto. Fica na operação (conferência de aplicação
     e plantio feitos com máquina sem monitor). O app precisa ficar aberto (tela ligada) enquanto grava.
   • Chegou no talhão: com o GPS ligado no mapa, ao entrar num talhão que tem operação programada, o app pergunta se
     quer iniciar (a hora e o lugar do início ficam registrados). */

const RS_LARGURA = [[/pulveriz|aplica/i, 24], [/plant|semead/i, 9], [/colheit/i, 9], [/adub|calc|distrib/i, 18], [/grade|subsol|escarif|ro[cç]/i, 4]];
const rsLarguraPadrao = o => Number(find('machines', o?.machineId)?.larguraM) || (RS_LARGURA.find(([re]) => re.test(o?.type || ''))?.[1] ?? 6);
let rs = null; // gravando: {opId, largura, pts, celulas:Set, dentro, passo, linha, wake}

// ---------- Cobertura: grade de células de alguns metros dentro do contorno ----------
function rsGrade(contorno) {
  const ref = contorno[0], k = Math.PI / 180, R = 6371000, cos = Math.cos(ref[0] * k), xy = p => [(p[1] - ref[1]) * k * R * cos, (p[0] - ref[0]) * k * R];
  const P = contorno.map(xy), xs = P.map(p => p[0]), ys = P.map(p => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys);
  const area = Math.max(1, (Math.max(...xs) - x0) * (Math.max(...ys) - y0)), passo = Math.max(3, Math.sqrt(area / 40000)); // até ~40 mil células
  const nx = Math.ceil((Math.max(...xs) - x0) / passo) + 1, ny = Math.ceil((Math.max(...ys) - y0) / passo) + 1, dentro = new Set();
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + (i + .5) * passo, y = y0 + (j + .5) * passo; let d = false;
    for (let a = 0, b = P.length - 1; a < P.length; b = a++) { const [xi, yi] = P[a], [xj, yj] = P[b]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) d = !d; }
    if (d) dentro.add(j * nx + i);
  }
  return {xy, x0, y0, nx, ny, passo, dentro};
}
/** Marca as células a até meia largura do trecho a→b (em lat/lon). */
function rsMarcar(g, cel, a, b, largura) {
  const [ax, ay] = g.xy(a), [bx, by] = g.xy(b), r = largura / 2, dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - r - g.x0) / g.passo)), i1 = Math.min(g.nx - 1, Math.floor((Math.max(ax, bx) + r - g.x0) / g.passo));
  const j0 = Math.max(0, Math.floor((Math.min(ay, by) - r - g.y0) / g.passo)), j1 = Math.min(g.ny - 1, Math.floor((Math.max(ay, by) + r - g.y0) / g.passo));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const c = j * g.nx + i; if (!g.dentro.has(c) || cel.has(c)) continue;
    const x = g.x0 + (i + .5) * g.passo, y = g.y0 + (j + .5) * g.passo, t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    if (Math.hypot(x - ax - t * dx, y - ay - t * dy) <= r) cel.add(c);
  }
}
/** Cobertura de um rastro salvo: {km, pct} (pct null sem contorno). */
function rsResumo(o) {
  const pts = o?.rastro?.pts || []; if (pts.length < 2) return null;
  let m = 0; for (let i = 1; i < pts.length; i++) m += ptDistRumo({lat: pts[i - 1][0], lon: pts[i - 1][1]}, {lat: pts[i][0], lon: pts[i][1]}).d;
  const f = find('fields', o.fieldId), ct = f?.contorno?.pontos; let pct = null;
  if (ct?.length > 2) { const g = rsGrade(ct), cel = new Set(); for (let i = 1; i < pts.length; i++) rsMarcar(g, cel, pts[i - 1], pts[i], o.rastro.largura || 6); pct = g.dentro.size ? cel.size / g.dentro.size * 100 : null; }
  return {km: m / 1000, pct};
}
const rsTexto = o => { const r = rsResumo(o); return r ? `${r.km.toFixed(1).replace('.', ',')} km${r.pct != null ? ` • ${Math.round(r.pct)}% do talhão coberto` : ''}` : ''; };

// ---------- Gravar ----------
function rsGravarForm() {
  const ops = db.operations.filter(o => o.status === 'Em andamento' && o.fieldId);
  if (!ops.length) { showToast('Nenhuma operação em andamento num talhão. Inicie a operação primeiro.', true); return; }
  const aqui = tm.ultima && ptTalhaoEm(tm.ultima.lat, tm.ultima.lon), o0 = ops.find(o => o.fieldId === aqui?.id) || ops[0];
  openForm({title: '🚜 Gravar rastro da operação', sub: `Grava por onde a máquina passa e mostra a faixa feita no mapa. Funciona sem internet. ${window.AndroidBridge?.rastroIniciar ? 'Continua gravando com a tela desligada (aviso fixo na barra do celular).' : 'Deixe o app aberto e a tela ligada enquanto grava.'}`,
    values: {opId: o0.id, largura: o0.rastro?.largura || rsLarguraPadrao(o0)},
    fields: [{k: 'opId', label: 'Operação', type: 'select', options: ops.map(o => ({value: o.id, label: `${o.type} — ${fieldName(o.fieldId)}${o.machineId ? ' • ' + machineName(o.machineId) : ''}`})), required: true, full: true},
      {k: 'largura', label: 'Largura de trabalho (m)', type: 'number', min: 1, step: 0.5, required: true, hint: 'Barra do pulverizador, plantadeira, plataforma… fica lembrada na máquina.'}],
    submit: '● Começar a gravar',
    onSubmit: v => {
      const o = find('operations', v.opId), m = find('machines', o.machineId), largura = Number(v.largura);
      if (m && Number(m.larguraM) !== largura) upsert('machines', {...m, larguraM: largura});
      upsert('operations', {...o, rastro: {...(o.rastro || {pts: []}), largura, inicio: o.rastro?.inicio || new Date().toISOString()}});
      setTimeout(() => rsIniciar(o.id), 0);
    }});
}
async function rsIniciar(opId, continuar = false) {
  const o = find('operations', opId); if (!o) return;
  if (!continuar && !/mapatalhoes/.test(location.hash)) { go('mapatalhoes'); setTimeout(() => rsIniciar(opId), 900); return; }
  const f = find('fields', o.fieldId), g = f?.contorno?.pontos?.length > 2 ? rsGrade(f.contorno.pontos) : null, cel = new Set(), pts = o.rastro?.pts || [];
  if (g) for (let i = 1; i < pts.length; i++) rsMarcar(g, cel, pts[i - 1], pts[i], o.rastro.largura);
  rs = {opId, largura: o.rastro.largura, g, cel, novos: 0, wake: null, nativo: false, lidos: 0};
  // No app Android: o próprio Android grava com a tela desligada (aviso fixo na barra); a página busca os pontos
  const br = window.AndroidBridge, titulo = `Rastro: ${o.type} — ${fieldName(o.fieldId)}`;
  if (br?.rastroIniciar) {
    try { rs.nativo = continuar ? !!br.rastroContinuar(titulo) : !!br.rastroIniciar(titulo); } catch { rs.nativo = false; }
    if (rs.nativo) { rs.lidos = continuar ? (rsEstado()?.lidos || 0) : 0; rsGuardarEstado(); rs.puxar = setInterval(rsPuxar, 4000); rsPuxar(); }
  }
  if (!rs.nativo) { try { rs.wake = await navigator.wakeLock?.request?.('screen'); } catch { /* o aparelho não deixa manter a tela ligada */ } }
  if (tm.watch == null && tm.mapa) tmSeguir(tm.mapa);
  rsDesenhar(); rsChip();
}
// Situação guardada (o app pode ser fechado pelo Android enquanto o serviço grava): volta a gravar ao abrir
const RS_ESTADO = 'agro-rastro-ativo';
const rsEstado = () => { try { return JSON.parse(safeStorage.get(RS_ESTADO) || 'null'); } catch { return null; } };
const rsGuardarEstado = () => { try { if (rs?.nativo) safeStorage.set(RS_ESTADO, JSON.stringify({opId: rs.opId, lidos: rs.lidos})); else safeStorage.del(RS_ESTADO); } catch { /* sem armazenamento */ } };
/** Pontos novos gravados pelo Android: entram no rastro da operação. */
function rsPuxar() {
  if (!rs?.nativo) return;
  let r; try { r = JSON.parse(window.AndroidBridge.rastroPontos(rs.lidos)); } catch { return; }
  (r.pontos || []).forEach(([lat, lon, prec]) => rsGravarPonto({lat, lon, prec: Math.round(prec)}));
  if (Number.isFinite(r.total) && r.total !== rs.lidos) { rs.lidos = r.total; rsGuardarEstado(); save(); }
}
addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') rsPuxar(); });
setTimeout(() => { // abriu o app com o Android ainda gravando (ou fechado no meio): continua
  const e = rsEstado(), br = window.AndroidBridge;
  if (!e?.opId || rs || !br?.rastroAtivo) return;
  const o = find('operations', e.opId);
  if (o && o.status === 'Em andamento' && o.rastro && !o.rastro.fim) rsIniciar(e.opId, true);
  else { try { br.rastroParar(); } catch { /* ok */ } safeStorage.del(RS_ESTADO); }
}, 1500);
function rsParar(salvar = true) {
  if (!rs) return;
  const o = find('operations', rs.opId);
  if (salvar && o) { upsert('operations', {...o, rastro: {...o.rastro, fim: new Date().toISOString()}}); }
  if (rs.nativo) { rsPuxar(); clearInterval(rs.puxar); try { window.AndroidBridge.rastroParar(); } catch { /* ok */ } safeStorage.del(RS_ESTADO); }
  try { rs.wake?.release?.(); } catch { /* já solto */ }
  try { rs.linha?.remove(); } catch { /* mapa fechado */ }
  const txt = o ? rsTexto(find('operations', rs.opId)) : '';
  rs = null; document.querySelector('.rs-chip')?.remove();
  if (salvar) showToast(`Rastro salvo na operação${txt ? ': ' + txt : ''}`);
}
function rsAposMapa() { if (rs) { rs.linha = null; rsDesenhar(); rsChip(); } } // a tela do mapa redesenhou
const rsMetrosPorPixel = (mapa, lat) => 40075016.686 * Math.cos(lat * Math.PI / 180) / Math.pow(2, mapa.getZoom() + 8);
function rsDesenhar() {
  if (!rs || !tm.mapa || !document.body.contains(tm.mapa.getContainer())) return; // fora do mapa: só grava
  const o = find('operations', rs.opId), pts = o?.rastro?.pts || []; if (!pts.length) return;
  const peso = Math.max(3, rs.largura / rsMetrosPorPixel(tm.mapa, pts[0][0]));
  if (!rs.linha || !tm.mapa.hasLayer(rs.linha)) {
    rs.linha = window.L.polyline(pts.map(p => [p[0], p[1]]), {color: '#3ddc84', weight: peso, opacity: .45, lineCap: 'butt', lineJoin: 'round', interactive: false}).addTo(tm.mapa);
    tm.mapa.on('zoomend', () => { if (rs?.linha) rs.linha.setStyle({weight: Math.max(3, rs.largura / rsMetrosPorPixel(tm.mapa, pts[0][0]))}); });
  } else rs.linha.setLatLngs(pts.map(p => [p[0], p[1]]));
}
function rsChip() {
  if (!rs) return;
  const o = find('operations', rs.opId); let c = document.querySelector('.rs-chip');
  if (!c) { c = document.createElement('div'); c.className = 'rs-chip'; (document.querySelector('.tm-gps') || document.querySelector('.tm-caixa'))?.before(c); }
  const pts = o?.rastro?.pts || []; let m = 0; for (let i = 1; i < pts.length; i++) m += ptDistRumo({lat: pts[i - 1][0], lon: pts[i - 1][1]}, {lat: pts[i][0], lon: pts[i][1]}).d;
  const pct = rs.g?.dentro.size ? Math.round(rs.cel.size / rs.g.dentro.size * 100) : null;
  c.innerHTML = `<span class="rs-rec">●</span><div><b>Gravando rastro — ${esc(o?.type || '')} ${esc(fieldName(o?.fieldId))}</b><small>${(m / 1000).toFixed(2).replace('.', ',')} km${pct != null ? ` • ${pct}% do talhão coberto` : ''} • largura ${um1(rs.largura)} m${rs.nativo ? ' • grava com a tela desligada' : ' • deixe o app aberto'}</small></div><button type="button" class="secondary" data-act="rs-parar">■ Parar</button>`;
}
// A cada leitura do GPS: grava o ponto (a cada 3 m, com precisão de até 30 m) e atualiza a cobertura
function rsAoMover(u) { if (rs && !rs.nativo) rsGravarPonto(u); }
function rsGravarPonto(u) {
  if (!rs || !u || u.prec > 30) return;
  const o = find('operations', rs.opId); if (!o) { rsParar(false); return; }
  const pts = o.rastro.pts || (o.rastro.pts = []), ult = pts.at(-1), novo = [+u.lat.toFixed(7), +u.lon.toFixed(7), Math.round(Date.now() / 1000)];
  if (ult && ptDistRumo({lat: ult[0], lon: ult[1]}, u).d < 3) return;
  pts.push(novo);
  if (ult && rs.g && ptDistRumo({lat: ult[0], lon: ult[1]}, u).d < 200) rsMarcar(rs.g, rs.cel, ult, novo, rs.largura); // salto grande (GPS perdido) não conta
  if (++rs.novos % 10 === 0) save(); // grava no aparelho de tempos em tempos
  rsDesenhar(); rsChip();
}

// ---------- Chegou no talhão com operação programada ----------
const rsAvisados = new Set();
function rsChegada(u) {
  if (!u || u.prec > 40) return;
  const f = ptTalhaoEm(u.lat, u.lon); if (!f || rsAvisados.has(f.id)) return;
  const o = db.operations.filter(x => x.fieldId === f.id && x.status === 'Programada' && (x.date || '') <= today()).sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
  rsAvisados.add(f.id); if (!o) return;
  try { navigator.vibrate?.([150, 80, 150]); } catch { /* sem vibração */ }
  document.querySelector('.rs-chegou')?.remove();
  const c = document.createElement('div'); c.className = 'rs-chegou';
  c.innerHTML = `<div><b>Você chegou no ${esc(f.name)}</b><small>Tem ${esc(o.type)} programada${o.machineId ? ' • ' + esc(machineName(o.machineId)) : ''}. Iniciar agora?</small></div><div class="btn-row">${btn('▶ Iniciar', 'rs-iniciar-op', o.id)}${btn('Agora não', 'rs-fechar', '', 'secondary')}</div>`;
  (document.querySelector('.tm-gps') || document.querySelector('.tm-caixa'))?.before(c);
}

if (typeof TM_OUVINTES !== 'undefined') TM_OUVINTES.push(rsAoMover, rsChegada);
Object.assign(ACTIONS, {
  'rs-gravar': () => rs ? rsParar() : rsGravarForm(),
  'rs-parar': () => { rsParar(); render(); },
  'rs-fechar': () => document.querySelector('.rs-chegou')?.remove(),
  'rs-iniciar-op': id => {
    const o = find('operations', id); if (!o) return;
    const u = tm.ultima; // onde estava ao chegar (vai junto quando a operação começar; o início segue o fluxo normal: horímetro, checklist, foto)
    if (u) o.chegadaGps = {lat: +u.lat.toFixed(6), lon: +u.lon.toFixed(6), prec: u.prec, em: new Date().toISOString()};
    document.querySelector('.rs-chegou')?.remove();
    ACTIONS['op-start'](id);
  },
});
