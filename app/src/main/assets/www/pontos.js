'use strict';
/* MercaPlant — Pontos no campo e "Ir até".
   • Marcar ponto: no lugar do problema (praga, erva daninha, falha, pedra, erosão…), o GPS do celular marca o ponto,
     com o talhão onde ele está, observação e fotos. Funciona sem internet: fica no celular e sincroniza depois.
   • Ir até: seta e distância até o ponto, um talhão ou a sede. Usa só os satélites (sem internet) e a bússola do
     celular quando houver; sem bússola, a seta aponta com o norte para cima (como o mapa).
   Os pontos aparecem no mapa dos talhões e na lista embaixo dele. */

const PT_TIPOS = [['praga', '🐛', 'Foco de praga'], ['doenca', '🍂', 'Doença'], ['daninha', '🌿', 'Erva daninha'], ['falha', '🌱', 'Falha de plantio'],
  ['pedra', '🪨', 'Pedra / toco'], ['erosao', '〰️', 'Erosão'], ['alagado', '💧', 'Área alagada'], ['cerca', '🚧', 'Cerca / porteira'], ['outro', '📍', 'Outro']];
const ptTipo = t => PT_TIPOS.find(x => x[0] === t) || PT_TIPOS.at(-1);
const ptTodos = () => db.pontosCampo || [];
const ptAbertos = () => ptTodos().filter(p => !p.resolvido).sort(byDateDesc);
const ptTalhaoEm = (lat, lon) => db.fields.find(f => f.contorno?.pontos?.length > 2 && confDentro(lat, lon, f.contorno.pontos));
const ptNome = p => `${ptTipo(p.tipo)[1]} ${ptTipo(p.tipo)[2]}${p.fieldId && fieldName(p.fieldId) ? ' — ' + fieldName(p.fieldId) : ''}`;
let ptAlvoPendente = null, ptBussola = null;

// ---------- Distância, rumo e direção ----------
function ptDistRumo(a, b) {
  const R = 6371000, k = Math.PI / 180, f1 = a.lat * k, f2 = b.lat * k, dl = (b.lon - a.lon) * k;
  const d = 2 * R * Math.asin(Math.min(1, Math.sqrt(Math.sin((f2 - f1) / 2) ** 2 + Math.cos(f1) * Math.cos(f2) * Math.sin(dl / 2) ** 2)));
  const y = Math.sin(dl) * Math.cos(f2), x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return {d, rumo: (Math.atan2(y, x) / k + 360) % 360};
}
const PT_DIRS = ['norte', 'nordeste', 'leste', 'sudeste', 'sul', 'sudoeste', 'oeste', 'noroeste'];
const ptDir = g => PT_DIRS[Math.round(((g % 360) + 360) % 360 / 45) % 8];
const ptDistTxt = d => d >= 1000 ? `${(d / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(d)} m`;

// ---------- Marcar ponto ----------
function ptLerPosicao() {
  if (typeof tm !== 'undefined' && tm.watch != null && tm.ultima && Date.now() - tm.ultima.em < 15000) return Promise.resolve(tm.ultima);
  return new Promise((ok, erro) => {
    if (!navigator.geolocation) return erro(new Error('Este aparelho não oferece localização'));
    showToast(navigator.onLine === false ? 'Procurando satélites… sem internet pode levar 1 a 2 min em área aberta.' : 'Lendo o GPS…');
    navigator.geolocation.getCurrentPosition(p => ok({lat: p.coords.latitude, lon: p.coords.longitude, prec: Math.max(1, Math.round(p.coords.accuracy || 0)), em: Date.now()}),
      e => erro(new Error(e.code === 1 ? 'Localização negada: libere nos ajustes do celular' : 'GPS sem sinal: vá para uma área aberta e tente de novo')),
      {enableHighAccuracy: true, timeout: 120000, maximumAge: 10000});
  });
}
async function ptMarcar() {
  try { const pos = await ptLerPosicao(); ptForm({lat: +pos.lat.toFixed(7), lon: +pos.lon.toFixed(7), prec: pos.prec}); }
  catch (e) { showToast(e.message, true); }
}
function ptForm(p0) {
  const novo = !p0.id, id = p0.id || uid(), f = ptTalhaoEm(p0.lat, p0.lon);
  openForm({title: novo ? '📌 Marcar ponto aqui' : ptNome(p0),
    sub: `${f ? f.name + (f.crop ? ' (' + f.crop + ')' : '') : 'Fora dos talhões'}${p0.prec ? ` • precisão ${p0.prec} m` : ''}${novo ? '' : ` • marcado em ${fmtDate(p0.date)}${p0.time ? ' ' + p0.time : ''}`}${p0.resolvido ? ' • resolvido' : ''}`,
    values: {tipo: p0.tipo || 'praga', notes: p0.notes || ''},
    fields: [{k: 'tipo', label: 'O que é', type: 'select', options: PT_TIPOS.map(([v, e, l]) => ({value: v, label: `${e} ${l}`})), required: true, full: true},
      {k: 'notes', label: 'Observação', type: 'textarea', placeholder: 'Ex.: lagarta no baixeiro, mancha de uns 20 m'}],
    submit: novo ? 'Salvar ponto' : 'Salvar',
    onSubmit: v => {
      upsert('pontosCampo', {...p0, ...v, id, fieldId: f?.id || '', date: p0.date || today(), time: p0.time || nowTime(), por: p0.por || (typeof nv !== 'undefined' && nv?.sessao?.usuario) || ''});
      if (typeof fotosAoSalvar === 'function') fotosAoSalvar('pontosCampo', id);
      showToast(novo ? (navigator.onLine === false ? 'Ponto salvo no celular: sincroniza quando tiver internet' : 'Ponto salvo') : 'Ponto salvo');
    }});
  if (typeof anexarCampoFotos === 'function') anexarCampoFotos('pontosCampo', id, p0.fotos || []);
  if (!novo) document.querySelector('#dialog form')?.insertAdjacentHTML('afterbegin', `<div class="btn-row pt-bts">${btn('🧭 Ir até aqui', 'pt-ir', id)}${p0.resolvido ? btn('Reabrir', 'pt-reabrir', id, 'secondary') : btn('✓ Resolvido', 'pt-ok', id, 'secondary')}</div>`);
}

// ---------- Ir até (seta e distância) ----------
function ptOrientacao(e) {
  const h = e.webkitCompassHeading != null ? e.webkitCompassHeading : e.absolute && e.alpha != null ? (360 - e.alpha) % 360 : null;
  if (h == null) return;
  const ang = (screen.orientation?.angle || 0); ptBussola = (h + ang) % 360;
  const s = document.querySelector('.pt-seta');
  if (s && tm.alvo && tm.ultima) s.style.transform = `rotate(${ptDistRumo(tm.ultima, tm.alvo).rumo - ptBussola}deg)`;
}
const ptBussolaLigar = liga => { const f = liga ? addEventListener : removeEventListener; f('deviceorientationabsolute', ptOrientacao); f('deviceorientation', ptOrientacao); if (!liga) ptBussola = null; };
function ptNavHtml() {
  const a = tm.alvo, u = tm.ultima, parar = '<button type="button" class="link" data-act="pt-nav-fim">Parar</button>';
  if (!u) return `<div class="pt-nav"><span class="pt-seta">🛰</span><div><b>Indo até ${esc(a.nome)}</b><small>Procurando satélites…${navigator.onLine === false ? ' sem internet pode levar 1 a 2 min em área aberta.' : ''}</small></div>${parar}</div>`;
  const {d, rumo} = ptDistRumo(u, a), cheguei = d <= Math.max(8, Math.min(u.prec || 0, 25)), cab = ptBussola ?? u.rumo;
  return `<div class="pt-nav${cheguei ? ' ok' : ''}"><span class="pt-seta" style="transform:rotate(${cab != null ? rumo - cab : rumo}deg)">${cheguei ? '✓' : '⬆'}</span><div>
    <b>${cheguei ? 'Você chegou' : `${ptDistTxt(d)} ao ${ptDir(rumo)}`}</b><small>${esc(a.nome)} • precisão ${u.prec} m${cab == null ? ' • seta com o norte para cima' : ''}${navigator.onLine === false ? ' • sem internet' : ''}</small></div>${parar}</div>`;
}
// A cada leitura do GPS (chamado pelo "Onde estou"): linha até o alvo
function ptAoMover() {
  if (!tm.alvo || !tm.mapa || !tm.ultima) return;
  const ll = [[tm.ultima.lat, tm.ultima.lon], [tm.alvo.lat, tm.alvo.lon]];
  if (tm.linha) tm.linha.setLatLngs(ll); else tm.linha = window.L.polyline(ll, {color: '#ffd84d', weight: 3, dashArray: '6 8', interactive: false}).addTo(tm.mapa);
}
function ptIniciarNav(mapa, alvo) {
  tm.alvo = alvo; ptBussolaLigar(true);
  if (tm.watch == null) tmSeguir(mapa);
  const chip = document.querySelector('.tm-gps'); if (chip) chip.innerHTML = ptNavHtml();
  ptAoMover();
  if (tm.alvoMk) tm.alvoMk.remove();
  tm.alvoMk = window.L.circleMarker([alvo.lat, alvo.lon], {radius: 13, color: '#ffd84d', weight: 3, fill: false, interactive: false}).addTo(mapa);
  if (!tm.ultima) mapa.setView([alvo.lat, alvo.lon], Math.max(mapa.getZoom(), 16));
  else mapa.fitBounds([[tm.ultima.lat, tm.ultima.lon], [alvo.lat, alvo.lon]], {padding: [40, 40], maxZoom: 18});
}
function ptIr(alvo) {
  if (!alvo || !Number.isFinite(alvo.lat) || !Number.isFinite(alvo.lon)) { showToast('Esse lugar não tem localização no mapa', true); return; }
  closeModal();
  if (/mapatalhoes/.test(location.hash) && typeof tm !== 'undefined' && tm.mapa) ptIniciarNav(tm.mapa, alvo);
  else { ptAlvoPendente = alvo; go('mapatalhoes'); }
}
function ptNavFim() {
  ptBussolaLigar(false);
  ['linha', 'alvoMk'].forEach(k => { try { tm[k]?.remove(); } catch { /* mapa fechado */ } tm[k] = null; });
  tm.alvo = null;
  const chip = document.querySelector('.tm-gps'); if (chip && tm.ultima) chip.innerHTML = tmOndeEstou(tm.ultima.lat, tm.ultima.lon, tm.ultima.prec);
}
function ptAlvoTalhao(id) {
  const f = find('fields', id), pts = f?.contorno?.pontos;
  const c = pts?.length > 2 ? (typeof i2PontoDentro === 'function' ? i2PontoDentro(pts) : pts[0]) : null;
  return c ? {lat: Number(c[0]), lon: Number(c[1]), nome: f.name} : null;
}

// ---------- No mapa e na lista ----------
function ptDesenhar(mapa) {
  const L = window.L;
  ptAbertos().forEach(p => L.marker([p.lat, p.lon], {icon: L.divIcon({className: 'pt-mk', html: `<span>${ptTipo(p.tipo)[1]}</span>`, iconSize: [32, 32], iconAnchor: [16, 16]}), title: ptNome(p), keyboard: false})
    .on('click', () => ptForm(p)).addTo(mapa));
  if (ptAlvoPendente) { const a = ptAlvoPendente; ptAlvoPendente = null; setTimeout(() => ptIniciarNav(mapa, a), 300); }
}
function ptSecao() {
  const ab = ptAbertos(), res = ptTodos().filter(p => p.resolvido).sort(byDateDesc), u = typeof tm !== 'undefined' ? tm.ultima : null;
  const destinos = [...(typeof localDaFazenda === 'function' && localDaFazenda() && db.settings.local ? [`<option value="sede">🏠 Sede</option>`] : []),
    ...db.fields.filter(f => f.contorno?.pontos?.length > 2).map(f => `<option value="${esc(f.id)}">${esc(f.name)}</option>`)].join('');
  const linha = p => `<div class="list-row pt-row${p.resolvido ? ' feito' : ''}"><div><strong>${ptTipo(p.tipo)[1]} ${esc(ptTipo(p.tipo)[2])}</strong>
    <small>${esc(fieldName(p.fieldId) || 'Fora dos talhões')} • ${fmtDate(p.date)}${p.time ? ' ' + esc(p.time) : ''}${u ? ' • a ' + ptDistTxt(ptDistRumo(u, p).d) : ''}${p.notes ? ' • ' + esc(p.notes) : ''}${typeof contFotos === 'function' ? contFotos(p) : ''}</small></div>
    <div class="row-actions">${p.resolvido ? '' : btn('🧭 Ir', 'pt-ir', p.id)}${btn(p.resolvido ? 'Abrir' : 'Ver', 'pt-ver', p.id, 'secondary')}${btn('Excluir', 'pt-del', p.id, 'secondary del')}</div></div>`;
  const rows = ab.map(linha).join('');
  const html = `<div class="section-title"><h3>Pontos marcados${ab.length ? ` (${ab.length})` : ''}</h3>${btn('📌 Marcar ponto', 'pt-marcar', '', 'secondary')}</div>
    ${destinos ? `<section class="card pt-irpara"><label for="ptIrSel">🧭 Ir até</label><select id="ptIrSel">${destinos}</select>${btn('Ir', 'pt-ir-sel')}</section>` : ''}
    <section class="card list">${rows || '<p class="nota">Toque em <b>📌 Marcar ponto</b> no lugar do problema (praga, erva daninha, falha, pedra…). Funciona sem internet: o ponto fica no celular e aparece no mapa. Depois, <b>🧭 Ir</b> leva você de volta até ele.</p>'}
    ${res.length ? `<details class="pt-res"><summary>Resolvidos (${res.length})</summary>${res.map(linha).join('')}</details>` : ''}</section>`;
  return typeof pvAgruparAcoes === 'function' ? pvAgruparAcoes(html, /^pt-(del|ver)$/) : html;
}

Object.assign(ACTIONS, {
  'pt-marcar': () => ptMarcar(),
  'pt-ver': id => { const p = find('pontosCampo', id); if (p) ptForm(p); },
  'pt-ir': id => { const p = find('pontosCampo', id); if (p) ptIr({lat: p.lat, lon: p.lon, nome: ptNome(p)}); },
  'pt-ir-sel': () => { const v = document.getElementById('ptIrSel')?.value; if (!v) return; const l = typeof localDaFazenda === 'function' ? localDaFazenda() : null; ptIr(v === 'sede' ? l && {lat: l.lat, lon: l.lon, nome: 'Sede'} : ptAlvoTalhao(v)); },
  'pt-ok': id => { const p = find('pontosCampo', id); if (!p) return; closeModal(); upsert('pontosCampo', {...p, resolvido: true, resolvidoEm: today()}); render(); showToast('Ponto resolvido: sai do mapa e fica em Resolvidos'); },
  'pt-reabrir': id => { const p = find('pontosCampo', id); if (!p) return; closeModal(); const {resolvido, resolvidoEm, ...r} = p; upsert('pontosCampo', r); render(); },
  'pt-del': id => confirmDialog('Excluir este ponto?', () => remove('pontosCampo', id)),
  'pt-nav-fim': () => ptNavFim(),
});
