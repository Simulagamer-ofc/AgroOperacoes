'use strict';
/* MercaPlant — Talhões no mapa de satélite.
   • Mapa da fazenda: todos os talhões com contorno pintados sobre a imagem de satélite (cor pela cultura), com nome e área.
   • Desenhar no satélite: toque nos cantos do talhão; arraste um ponto para ajustar, toque no ponto do meio de um lado
     para criar outro, toque num canto para tirar. Área geodésica e perímetro iguais aos do contorno por GPS.
   • Importar: KML/KMZ (Google Earth), Shapefile (.zip ou .shp + .dbf + .prj, inclusive em UTM), GeoJSON — do monitor
     da máquina, do CAR (SICAR) ou de outro sistema. Cada contorno do arquivo vira um talhão novo ou vai para um existente.
   A imagem de satélite precisa de internet; o contorno salvo fica no aparelho e sincroniza com o talhão. */

// Imagem de satélite. Para vender o sistema, use uma chave própria (Esri ArcGIS Location Platform ou Mapbox),
// restrita aos endereços do app. Sem chave, o serviço público da Esri (para testes).
const SAT_CHAVES = {esri: '', mapbox: ''};
function tmCamadaSatelite(L) {
  if (SAT_CHAVES.mapbox) return L.tileLayer(`https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}@2x.jpg90?access_token=${SAT_CHAVES.mapbox}`,
    {maxZoom: 20, maxNativeZoom: 19, tileSize: 512, zoomOffset: -1, attribution: '© Mapbox © Maxar'});
  const base = SAT_CHAVES.esri ? 'https://ibasemaps-api.arcgis.com' : 'https://server.arcgisonline.com';
  return L.tileLayer(`${base}/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}${SAT_CHAVES.esri ? `?token=${SAT_CHAVES.esri}` : ''}`,
    {maxZoom: 20, maxNativeZoom: 18, attribution: 'Imagem © Esri, Maxar, Earthstar Geographics'});
}
const tmErro = m => Object.assign(new Error(m), {amigavel: true});
const tmGestor = () => typeof mcpGestor !== 'function' || mcpGestor();
const tmR7 = v => Math.round(v * 1e7) / 1e7;
const tmAreaHa = p => p.length > 2 ? areaGeodesicaM2(p) / 1e4 : 0;
// Cor pela cultura (a mesma cultura, a mesma cor)
const TM_CORES = ['#f2c94c', '#6fcf97', '#56ccf2', '#f2994a', '#bb6bd9', '#eb5757', '#27ae60', '#2d9cdb', '#f78fb3', '#9b51e0'];
const tmCulturas = () => [...new Set(db.fields.filter(f => f.contorno?.pontos?.length > 2).map(f => (f.crop || '').trim() || 'Sem cultura'))].sort((a, b) => a === 'Sem cultura' ? 1 : b === 'Sem cultura' ? -1 : a.localeCompare(b, 'pt-BR'));
const tmCorCultura = c => typeof corCultura === 'function' ? ((c || '').trim() ? corCultura(c) : '#ffffff') : (c || '').trim() ? TM_CORES[tmCulturas().filter(x => x !== 'Sem cultura').indexOf(c.trim()) % TM_CORES.length] || '#ffffff' : '#ffffff';

let tm = {mapa: null, semImagem: 0};
let tmRetomar = null; // seguindo quando a tela redesenhou: volta a seguir no mapa novo
function tmNovoMapa(el, opcoes = {}) {
  if (tm.watch != null) tmRetomar = {alvo: tm.alvo, ultima: tm.ultima}; // a tela redesenha (salvou algo, abriu o roteiro): continua seguindo
  if (tm.alvo && typeof ptNavFim === 'function') ptNavFim();
  tmPararSeguir();
  if (tm.mapa) { try { tm.mapa.remove(); } catch { /* já removido com a tela */ } }
  const L = window.L, mapa = L.map(el, {doubleClickZoom: false, zoomControl: true, attributionControl: true, ...opcoes});
  tm = {mapa, semImagem: 0};
  if (tmRetomar) setTimeout(() => { if (tm.mapa !== mapa || !tmRetomar || !document.body.contains(el)) return; const r = tmRetomar; tmRetomar = null; tm.ultima = r.ultima; tmSeguir(mapa, false); if (r.alvo && typeof ptIniciarNav === 'function') ptIniciarNav(mapa, r.alvo); }, 0);
  const sat = tmCamadaSatelite(L).addTo(mapa);
  sat.on('tileerror', () => { if (++tm.semImagem === 4) { const av = $('.tm-aviso', el.parentElement); if (av) av.hidden = false; tmMapaGuardado(mapa, true, av); } });
  sat.on('tileload', () => { if (tm.semImagem >= 4) tmMapaGuardado(mapa, false); tm.semImagem = 0; const av = $('.tm-aviso', el.parentElement); if (av) av.hidden = true; });
  if (navigator.onLine === false) setTimeout(() => { if (tm.mapa === mapa) { const av = $('.tm-aviso', el.parentElement); if (av) av.hidden = false; tmMapaGuardado(mapa, true, av); } }, 0);
  return mapa;
}

// ---------- Mapa sem internet: foto de satélite da fazenda guardada no celular ----------
// Sentinel-2 (Copernicus, 10 m): uso livre, inclusive comercial, com o crédito. A imagem da Esri não pode ser guardada
// para uso offline fora dos aplicativos da Esri, por isso o mapa sem internet usa a do Sentinel.
const TM_OFF_CHAVE = 'agro-mapa-offline', TM_OFF_CACHE = 'mapa-offline', TM_OFF_ARQ = 'mapa-offline/fazenda.jpg';
let tmOffUrl = null;
const tmOffInfo = () => { try { return JSON.parse(safeStorage.get(TM_OFF_CHAVE) || 'null'); } catch { return null; } };
/** Caixa da fazenda [oeste, sul, leste, norte]: todos os contornos com 300 m de folga (sem contorno, 1,5 km em volta da sede). */
function tmCaixaFazenda() {
  const pts = db.fields.flatMap(f => f.contorno?.pontos?.length > 2 ? f.contorno.pontos : []), l = typeof localDaFazenda === 'function' ? localDaFazenda() : null;
  if (!pts.length && !l) return null;
  const la = pts.length ? pts.map(p => p[0]) : [l.lat], lo = pts.length ? pts.map(p => p[1]) : [l.lon], m = pts.length ? 300 : 1500;
  const dLa = m / 111320, dLo = m / (111320 * Math.cos(la[0] * Math.PI / 180)), r = v => Math.round(v * 1e6) / 1e6;
  return [r(Math.min(...lo) - dLo), r(Math.min(...la) - dLa), r(Math.max(...lo) + dLo), r(Math.max(...la) + dLa)];
}
async function tmGuardarMapa() {
  if (navigator.onLine === false) { showToast('Para guardar o mapa precisa de internet (faça em casa ou na sede, no Wi-Fi)', true); return; }
  const cx = tmCaixaFazenda(); if (!cx) { showToast('Desenhe os talhões (ou marque a sede) antes de guardar o mapa', true); return; }
  if (!globalThis.caches) { showToast('Este aparelho não deixa guardar o mapa', true); return; }
  showToast('Baixando a imagem de satélite da fazenda… pode levar até 1 minuto.');
  try {
    const r = await fetch(`${NUVEM.url}/functions/v1/satelite?acao=foto&o=${cx[0]}&s=${cx[1]}&l=${cx[2]}&n=${cx[3]}`, {headers: {apikey: NUVEM.chave}});
    if (!r.ok) { const j = await r.json().catch(() => ({})); showToast(j.erro || 'Não deu para baixar a imagem agora. Tente de novo.', true); return; }
    const blob = await r.blob(), cache = await caches.open(TM_OFF_CACHE);
    await cache.put(TM_OFF_ARQ, new Response(blob, {headers: {'Content-Type': 'image/jpeg'}}));
    if (tmOffUrl) { URL.revokeObjectURL(tmOffUrl); tmOffUrl = null; }
    const data = r.headers.get('X-Data') || today();
    safeStorage.set(TM_OFF_CHAVE, JSON.stringify({caixa: cx, data, em: today(), kb: Math.round(blob.size / 1024)}));
    showToast(`Mapa da fazenda guardado (imagem de ${fmtDate(data)}). Sem internet, ele aparece no lugar do satélite.`);
    render();
  } catch { showToast('Não deu para baixar a imagem agora. Tente de novo.', true); }
}
async function tmMapaGuardado(mapa, liga, av) {
  if (!liga) { try { tm.offCamada?.remove(); } catch { /* mapa fechado */ } tm.offCamada = null; return; }
  const info = tmOffInfo(); if (!info || tm.offCamada || !globalThis.caches) return;
  try {
    if (!tmOffUrl) { const r = await (await caches.open(TM_OFF_CACHE)).match(TM_OFF_ARQ); if (!r) return; tmOffUrl = URL.createObjectURL(await r.blob()); }
    if (tm.mapa !== mapa) return;
    if (!mapa.getPane('offline')) mapa.createPane('offline').style.zIndex = 250; // acima do satélite (que falhou), abaixo dos contornos
    const [o, s, l, n] = info.caixa;
    tm.offCamada = window.L.imageOverlay(tmOffUrl, [[s, o], [n, l]], {pane: 'offline', interactive: false, attribution: `Contains modified Copernicus Sentinel data ${String(info.data).slice(0, 4)}`}).addTo(mapa);
    if (av) av.textContent = `Sem internet: mostrando o mapa guardado da fazenda (Sentinel-2, 10 m, de ${fmtDate(info.data)}). Os contornos e o GPS funcionam.`;
  } catch { /* sem a imagem guardada */ }
}
function tmOffSecao() {
  const info = tmOffInfo();
  return `<section class="card panel tm-off"><div><b>🛰 Mapa sem internet</b><small>${info ? `Imagem da fazenda guardada no celular: ${fmtDate(info.data)} (Sentinel-2, 10 m), ${num(info.kb)} KB. Aparece sozinha quando não há sinal.` : 'Guarde a imagem de satélite da fazenda no celular (no Wi-Fi) para ver o mapa no campo sem sinal.'}</small></div>${btn(info ? 'Atualizar' : 'Guardar mapa da fazenda', 'tm-off-guardar', '', info ? 'secondary' : 'primary')}</section>`;
}
const tmAvisoSemImagem = '<div class="tm-aviso" hidden>Sem internet: a imagem de satélite não carregou. Os contornos e o GPS (📍 Onde estou) funcionam mesmo assim.</div>';
// Onde abrir: contornos, local da sede, ou o Brasil
function tmEnquadrar(mapa, grupos) {
  const L = window.L, b = L.latLngBounds([]);
  grupos.forEach(p => p.forEach(([la, lo]) => b.extend([la, lo])));
  if (b.isValid()) mapa.fitBounds(b, {padding: [24, 24], maxZoom: 17});
  else if (typeof localDaFazenda === 'function' && localDaFazenda()) { const l = localDaFazenda(); mapa.setView([l.lat, l.lon], 15); }
  else mapa.setView([-15.8, -52], 4);
}
// GPS do celular: vem dos satélites, funciona sem internet (sem internet a primeira leitura pode demorar 1 a 2 min em área aberta)
const TM_GPS = {enableHighAccuracy: true, maximumAge: 5000, timeout: 120000};
const TM_OUVINTES = []; // quem quer cada leitura do GPS (rastro, chegada no talhão, roteiro)
function tmMinhaPosicao(mapa, zoom = 17) {
  if (!navigator.geolocation) { showToast('Este aparelho não oferece localização'); return; }
  showToast(navigator.onLine === false ? 'Procurando satélites… sem internet pode levar 1 a 2 min em área aberta.' : 'Lendo o GPS…');
  navigator.geolocation.getCurrentPosition(p => {
    const ll = [p.coords.latitude, p.coords.longitude];
    if (tm.posicao) tm.posicao.remove();
    tm.posicao = window.L.circleMarker(ll, {radius: 8, color: '#fff', weight: 3, fillColor: '#2f80ed', fillOpacity: 1}).addTo(mapa);
    mapa.setView(ll, Math.max(mapa.getZoom(), zoom));
  }, e => showToast(e.code === 1 ? 'Localização negada: libere nos ajustes do celular' : 'GPS sem sinal: vá para uma área aberta e tente de novo', true), {...TM_GPS, maximumAge: 30000});
}
// Onde estou: ponto azul que acompanha, círculo da precisão e em qual talhão você está
function tmOndeEstou(lat, lon, prec) {
  const com = db.fields.filter(f => f.contorno?.pontos?.length > 2), dentro = com.find(f => confDentro(lat, lon, f.contorno.pontos));
  const pr = ` • precisão ${prec} m${navigator.onLine === false ? ' • sem internet' : ''}`;
  if (dentro) return `📍 Você está no <b>${esc(dentro.name)}</b>${dentro.crop ? ' (' + esc(dentro.crop) + ')' : ''}${pr}`;
  const perto = com.map(f => ({f, d: confDistContorno(lat, lon, f.contorno.pontos)})).sort((a, b) => a.d - b.d)[0];
  return perto ? `📍 Fora dos talhões • ${perto.d >= 1000 ? (perto.d / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(perto.d) + ' m'} do <b>${esc(perto.f.name)}</b>${pr}` : `📍 Você está aqui${pr}`;
}
function tmPararSeguir() {
  if (tm.alvo && typeof ptNavFim === 'function') ptNavFim();
  if (tm.watch != null && navigator.geolocation) navigator.geolocation.clearWatch(tm.watch);
  tm.watch = null; ['posicao', 'precisao'].forEach(k => { try { tm[k]?.remove(); } catch { /* mapa fechado */ } tm[k] = null; });
  document.querySelector('.tm-gps')?.remove();
  document.querySelectorAll('[data-act="tm-eu"]').forEach(b => { b.textContent = '📍 Onde estou'; });
}
function tmSeguir(mapa, centrar = true) {
  if (tm.watch != null) { tmPararSeguir(); return; }
  if (!navigator.geolocation) { showToast('Este aparelho não oferece localização'); return; }
  const L = window.L, caixa = mapa.getContainer().parentElement, chip = document.createElement('div');
  chip.className = 'tm-gps'; chip.innerHTML = tm.ultima ? tmOndeEstou(tm.ultima.lat, tm.ultima.lon, tm.ultima.prec) : `🛰 Procurando satélites…${navigator.onLine === false ? ' Sem internet pode levar 1 a 2 min: fique em área aberta.' : ''}`;
  caixa.before(chip); // acima do mapa: sempre à vista (embaixo ficaria atrás da barra e do botão +)
  document.querySelectorAll('[data-act="tm-eu"]').forEach(b => { b.textContent = '■ Parar localização'; });
  let primeira = centrar;
  tm.watch = navigator.geolocation.watchPosition(p => {
    const ll = [p.coords.latitude, p.coords.longitude], prec = Math.max(1, Math.round(p.coords.accuracy || 0));
    if (!tm.posicao) {
      tm.precisao = L.circle(ll, {radius: prec, color: '#2f80ed', weight: 1, fillColor: '#2f80ed', fillOpacity: .12, interactive: false}).addTo(mapa);
      tm.posicao = L.circleMarker(ll, {radius: 8, color: '#fff', weight: 3, fillColor: '#2f80ed', fillOpacity: 1, interactive: false}).addTo(mapa);
    } else { tm.posicao.setLatLng(ll); tm.precisao.setLatLng(ll).setRadius(prec); }
    tm.ultima = {lat: ll[0], lon: ll[1], prec, em: Date.now(), rumo: p.coords.speed > 1 && Number.isFinite(p.coords.heading) ? p.coords.heading : tm.ultima?.rumo ?? null};
    if (primeira && !tm.alvo) mapa.setView(ll, Math.max(mapa.getZoom(), 17));
    primeira = false;
    chip.innerHTML = tm.alvo && typeof ptNavHtml === 'function' ? ptNavHtml() : tmOndeEstou(ll[0], ll[1], prec);
    if (typeof ptAoMover === 'function') ptAoMover();
    TM_OUVINTES.forEach(fn => { try { fn(tm.ultima); } catch (err) { console.warn(err); } });
  }, e => {
    if (e.code === 1) { tmPararSeguir(); showToast('Localização negada: libere nos ajustes do celular', true); return; }
    chip.innerHTML = '🛰 Ainda sem sinal de GPS: vá para uma área aberta. Continua procurando…';
  }, TM_GPS);
}
// Saiu do mapa: desliga o GPS (economiza bateria)
addEventListener('hashchange', () => { if (/mapatalhoes|desenhar|roteiro|zonas/.test(location.hash) || (typeof rs !== 'undefined' && rs)) return; tmRetomar = null; if (tm.watch != null) tmPararSeguir(); }); // gravando rastro: continua

// ---------------- Mapa da fazenda ----------------
VIEWS.mapatalhoes = () => {
  const fs = db.fields.slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR', {numeric: true}));
  const com = fs.filter(f => f.contorno?.pontos?.length > 2), sem = fs.filter(f => !(f.contorno?.pontos?.length > 2)), g = tmGestor();
  const haMapa = com.reduce((s, f) => s + Number(f.contorno.areaHa || 0), 0);
  const legenda = tmCulturas().map(c => `<span class="tm-leg"><i style="background:${tmCorCultura(c === 'Sem cultura' ? '' : c)}"></i>${esc(c)}</span>`).join('');
  return head('Talhões', `${com.length} de ${fs.length} no mapa • ${um1(haMapa)} ha medidos`, (g ? btn('Importar contornos', 'nav', 'importartalhoes', 'secondary') : '') + btn(tm.watch != null ? '■ Parar localização' : '📍 Onde estou', 'tm-eu', '', 'secondary') + btn('📌 Marcar ponto', 'pt-marcar', '', 'secondary') + (g ? btn('+ Novo talhão', 'fd-new') : '')) +
    `<section class="card tm-caixa"><div class="tm-mapa" id="tmMapa" aria-label="Mapa de satélite dos talhões"></div>${tmAvisoSemImagem}${legenda ? `<div class="tm-legenda">${legenda}</div>` : ''}</section>` + tmOffSecao() + (typeof ptSecao === 'function' ? ptSecao() : '') + (typeof rtSecao === 'function' ? rtSecao() : '') +
    (sem.length ? `<div class="section-title"><h3>Sem contorno (${sem.length})</h3></div><section class="card list">${sem.map(f => `<div class="list-row"><div><strong>${esc(f.name)}</strong><small>${num(f.area)} ha no cadastro${f.crop ? ' • ' + esc(f.crop) : ''}</small></div><div class="row-actions">${g ? mini('🛰 Desenhar no satélite', 'nav', 'desenhar/' + f.id) + mini('⌖ Caminhar (GPS)', 'nav', 'contorno/' + f.id) : ''}</div></div>`).join('')}</section>` : '') +
    (fs.length ? '' : `<section class="card">${empty('Nenhum talhão cadastrado', 'Cadastre os talhões, desenhe no satélite ou importe de um arquivo (Google Earth, monitor da máquina, CAR).', g ? {act: 'nav', id: 'importartalhoes', label: 'Importar contornos'} : null)}</section>`);
};
VIEWS.mapatalhoes.after = () => {
  const el = $('#tmMapa'); if (!el) return;
  carregarLeaflet().then(() => {
    if (!document.body.contains(el)) return;
    const L = window.L, mapa = tmNovoMapa(el), com = db.fields.filter(f => f.contorno?.pontos?.length > 2);
    com.forEach(f => {
      const cor = tmCorCultura(f.crop);
      L.polygon(f.contorno.pontos.map(([la, lo]) => [la, lo]), {color: cor, weight: 2, fillColor: cor, fillOpacity: 0.28})
        .bindTooltip(`<b>${esc(f.name)}</b><br>${um1(f.contorno.areaHa)} ha${f.crop ? ' • ' + esc(f.crop) : ''}`, {permanent: true, direction: 'center', className: 'tm-rot'})
        .on('click', () => go('talhao/' + f.id)).addTo(mapa);
    });
    tmEnquadrar(mapa, com.map(f => f.contorno.pontos));
    if (typeof ptDesenhar === 'function') ptDesenhar(mapa);
    if (typeof rsAposMapa === 'function') rsAposMapa();
    setTimeout(() => { if (tm.mapa === mapa) mapa.invalidateSize(); }, 50);
  }).catch(() => { el.innerHTML = '<p class="viz-vazio">Não foi possível abrir o mapa.</p>'; });
};
TITLES.mapatalhoes = 'Talhões';

// ---------------- Desenhar no satélite ----------------
let tmd = null; // {fieldId, pontos: [[lat, lon]]}
// Contorno salvo fica trancado (trava.js): só olha; para mudar, alguém autorizado libera com a senha
const tmdTrancado = () => !!tmd && typeof trvTrancado === 'function' && trvTrancado(tmd.fieldId);
function tmdPainel() {
  const f = find('fields', tmd.fieldId), p = tmd.pontos, area = tmAreaHa(p), per = perimetroM(p);
  if (tmdTrancado()) return `<div class="ctn-num"><div><span>Pontos</span><b>${p.length}</b></div><div><span>Área</span><b>${um1(area)} ha</b></div><div><span>Perímetro</span><b>${num(Math.round(per))} m</b></div></div>${trvCartao(tmd.fieldId)}`;
  return `<div class="ctn-num"><div><span>Pontos</span><b>${p.length}</b></div><div><span>Área</span><b>${p.length > 2 ? um1(area) + ' ha' : '—'}</b></div><div><span>Perímetro</span><b>${p.length > 1 ? num(Math.round(per)) + ' m' : '—'}</b></div><div><span>No cadastro</span><b>${f ? num(f.area) + ' ha' : '—'}</b></div></div>
    ${tmd.auto ? '<p class="tmd-auto-dica">✨ Toque no <b>meio do talhão</b> no mapa: o MercaPlant desenha o contorno pela imagem de satélite.</p>' : tmd.msg ? `<p class="tmd-auto-msg">${tmd.msg}</p>` : ''}
    ${!tmd.auto && tmd.opcoes?.length > 1 ? `<div class="tmd-opcoes"><button class="secondary" data-act="tmd-op" data-id="1" ${tmd.op >= tmd.opcoes.length - 1 ? 'disabled' : ''}>− Menor</button><span>Opção ${tmd.op + 1} de ${tmd.opcoes.length}<small>${tmd.opcoes.map((o, i) => `<i class="${i === tmd.op ? 'on' : ''}">${um1(o.ha)} ha</i>`).join('')}</small></span><button class="secondary" data-act="tmd-op" data-id="-1" ${tmd.op <= 0 ? 'disabled' : ''}>+ Maior</button></div>` : ''}
    <div class="btn-row">${btn(tmd.auto ? 'Cancelar desenho automático' : '✨ Toque e o MercaPlant desenha', 'tmd-auto', '', tmd.auto ? 'secondary' : 'secondary tmd-auto-btn')}${btn(tm.watch != null ? '■ Parar localização' : '📍 Onde estou', 'tm-eu', '', 'secondary')}${p.length ? btn('Desfazer', 'tmd-desfazer', '', 'secondary') + btn('Limpar', 'tmd-limpar', '', 'secondary') : ''}${p.length > 2 ? btn('Salvar contorno', 'tmd-salvar') : ''}</div>`;
}
function tmdRedesenhar(soLinha = false) {
  const L = window.L, mapa = tm.mapa; if (!mapa || !tmd) return;
  const ll = tmd.pontos.map(([la, lo]) => [la, lo]);
  if (!tmd.poli) tmd.poli = L.polygon([], {color: '#ffd400', weight: 3, fillColor: '#ffd400', fillOpacity: 0.18, interactive: false}).addTo(mapa);
  tmd.poli.setLatLngs(ll);
  const pn = $('#tmdPainel'); if (pn) pn.innerHTML = tmdPainel();
  if (soLinha) return;
  (tmd.marcas || []).forEach(m => m.remove()); tmd.marcas = [];
  if (tmdTrancado()) return; // trancado: sem cantos para arrastar
  // Contorno com muitos cantos (GPS ou desenho automático): cantos menores para não cobrir a imagem
  const muitos = tmd.pontos.length > 150, varios = tmd.pontos.length > 30, lado = muitos ? 10 : varios ? 14 : 20;
  tmd.pontos.forEach((pt, i) => {
    const m = L.marker(pt, {draggable: true, icon: L.divIcon({className: `tm-vert${i === 0 ? ' prim' : ''}${varios ? ' peq' : ''}`, iconSize: [lado, lado]}), keyboard: false}).addTo(mapa);
    m.on('dragstart', () => tmdGuardar());
    m.on('drag', e => { const q = e.target.getLatLng(); tmd.pontos[i] = [q.lat, q.lng]; tmdRedesenhar(true); });
    m.on('dragend', () => tmdRedesenhar());
    m.on('click', () => { tmdGuardar(); tmd.pontos.splice(i, 1); tmdRedesenhar(); });
    tmd.marcas.push(m);
  });
  // Ponto no meio de cada lado: toque para criar um canto ali. Só nos lados com espaço na tela
  // (em contorno com muitos cantos, os lados curtinhos ficam sem, para não amontoar; aproxime o mapa para ver mais).
  if (tmd.pontos.length > 1 && !muitos) tmd.pontos.forEach((a, i) => {
    if (tmd.pontos.length < 3 && i === tmd.pontos.length - 1) return;
    const b = tmd.pontos[(i + 1) % tmd.pontos.length], meio = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (mapa.latLngToLayerPoint(a).distanceTo(mapa.latLngToLayerPoint(b)) < lado * 2.5) return;
    const m = L.marker(meio, {icon: L.divIcon({className: 'tm-meio', iconSize: varios ? [10, 10] : [14, 14]}), keyboard: false}).addTo(mapa);
    m.on('click', () => { tmdGuardar(); tmd.pontos.splice(i + 1, 0, meio); tmdRedesenhar(); });
    tmd.marcas.push(m);
  });
}
// Desfazer volta o último passo, qualquer que seja (canto posto, arrastado, tirado, opção do desenho automático)
function tmdGuardar() { tmd.hist = [...(tmd.hist || []).slice(-29), tmd.pontos.map(([la, lo]) => [la, lo])]; }
/** Lado do contorno (fechado) mais perto do ponto tocado: o canto novo entra nele, e não no fim da lista. */
function tmdLadoMaisPerto(mapa, ll) {
  const p = mapa.latLngToLayerPoint(ll), n = tmd.pontos.length; let melhor = n - 1, dmin = Infinity;
  for (let i = 0; i < n; i++) {
    const a = mapa.latLngToLayerPoint(tmd.pontos[i]), b = mapa.latLngToLayerPoint(tmd.pontos[(i + 1) % n]);
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    const d = Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    if (d <= dmin + 0.5) { dmin = Math.min(d, dmin); melhor = i; } // empate: fica com o último lado (o que fecha), como quem desenha em volta
  }
  return melhor + 1;
}
VIEWS.desenhar = id => {
  const f = find('fields', id); if (!f) return empty('Talhão não encontrado', '');
  if (!tmGestor()) return head('Desenhar no satélite', 'Só para o ADM e o supervisor.', btn('← Talhão', 'nav', 'talhao/' + id, 'secondary')) + `<section class="card">${empty('Sem acesso', 'Seu nível de acesso é Usuário comum.')}</section>`;
  if (!tmd || tmd.fieldId !== id) tmd = {fieldId: id, pontos: (f.contorno?.pontos || []).map(([la, lo]) => [la, lo])};
  return head(`Desenhar no satélite — ${f.name}`, tmdTrancado() ? '🔒 Contorno trancado: aqui só dá para ver. Para mudar, toque em “Liberar para mudar” embaixo do mapa.' : 'Toque nos cantos do talhão. Depois do terceiro, cada toque entra no lado mais perto. Arraste um canto para ajustar; toque no ponto do meio de um lado para criar outro canto; toque num canto para tirar.',
    btn('← Talhão', 'nav', 'talhao/' + id, 'secondary') + btn('⌖ Caminhar (GPS)', 'nav', 'contorno/' + id, 'secondary')) +
    `<div class="tm-desenho"><section class="card tm-caixa"><div class="tm-mapa" id="tmMapa" aria-label="Mapa de satélite para desenhar o talhão"></div>${tmAvisoSemImagem}</section>
     <section class="card panel" id="tmdPainel">${tmdPainel()}</section></div>
     <p class="nota">Os outros talhões aparecem em branco, para não sobrepor. A área é calculada no elipsoide WGS 84, igual ao contorno medido com GPS.</p>`;
};
VIEWS.desenhar.after = () => {
  const el = $('#tmMapa'); if (!el || !tmd) return;
  carregarLeaflet().then(() => {
    if (!document.body.contains(el)) return;
    const L = window.L, mapa = tmNovoMapa(el); tmd.poli = null; tmd.marcas = [];
    const outros = db.fields.filter(f => f.id !== tmd.fieldId && f.contorno?.pontos?.length > 2);
    outros.forEach(f => L.polygon(f.contorno.pontos.map(([la, lo]) => [la, lo]), {color: '#fff', weight: 1.5, dashArray: '4 4', fillOpacity: 0.06, interactive: false})
      .bindTooltip(esc(f.name), {permanent: true, direction: 'center', className: 'tm-rot fraco'}).addTo(mapa));
    tmEnquadrar(mapa, tmd.pontos.length ? [tmd.pontos] : outros.map(f => f.contorno.pontos));
    mapa.on('click', e => {
      if (tmdTrancado()) { trvPedir(tmd.fieldId, () => { render(); }); return; }
      if (tmd.auto) { tmdAuto(e.latlng); return; }
      tmdGuardar(); tmd.msg = '';
      const novo = [e.latlng.lat, e.latlng.lng];
      if (tmd.pontos.length < 3) tmd.pontos.push(novo); else tmd.pontos.splice(tmdLadoMaisPerto(mapa, e.latlng), 0, novo);
      tmdRedesenhar();
    });
    mapa.on('zoomend', () => tmdRedesenhar());
    tmdRedesenhar();
    setTimeout(() => { if (tm.mapa === mapa) mapa.invalidateSize(); }, 50);
  }).catch(() => { el.innerHTML = '<p class="viz-vazio">Não foi possível abrir o mapa.</p>'; });
};
TITLES.desenhar = 'Talhões';

// Desenho automático: o servidor pega até 4 imagens limpas (Sentinel-2, 10 m) em volta do toque e cresce a região
// parecida com o ponto tocado, parando nas divisas. Quando a divisa com o vizinho é fraca, vêm opções (menor / maior).
// O contorno entra aqui como pontos ajustáveis (dá para arrastar e corrigir).
async function tmdAuto(ll) {
  if (!tmd || tmd.ocupado) return;
  if (navigator.onLine === false || typeof NUVEM === 'undefined') { showToast('O desenho automático precisa de internet', true); return; }
  tmd.auto = false; tmd.ocupado = true; tmd.opcoes = null; tmd.msg = '⏳ Desenhando pelo satélite… (alguns segundos)'; tmdRedesenhar(true);
  const L = window.L, alvo = tm.mapa ? L.circleMarker(ll, {radius: 9, color: '#fff', weight: 3, fillColor: '#24a672', fillOpacity: 1, className: 'tmd-alvo'}).addTo(tm.mapa) : null;
  try {
    const r = await fetch(`${NUVEM.url}/functions/v1/satelite?acao=desenhar&lat=${ll.lat.toFixed(6)}&lon=${ll.lng.toFixed(6)}`, {headers: {apikey: NUVEM.chave}})
      .then(x => x.ok ? x.json() : Promise.reject(new Error('servidor ' + x.status)));
    const lista = (Array.isArray(r.opcoes) && r.opcoes.length ? r.opcoes : [r]).map(o => {
      let pts = (o.pontos || []).map(([la, lo]) => [Number(la), Number(lo)]).filter(([la, lo]) => Number.isFinite(la) && Number.isFinite(lo));
      if (pts.length > 45) pts = tmSimplificar(pts, 45); // ~10 m de tolerância: o mesmo detalhe da imagem
      return {pontos: pts, ha: tmAreaHa(pts)};
    }).filter(o => o.pontos.length > 2);
    if (!lista.length) { tmd.msg = `⚠ ${esc(r.aviso || 'Não deu para desenhar este ponto.')}`; tmdRedesenhar(true); return; }
    tmd.opcoes = lista; tmd.op = Math.min(Math.max(0, Number(r.padrao) || 0), lista.length - 1);
    tmd.datas = (r.datas || []).map(d => fmtDate(d).slice(0, 5)); tmd.avisoAuto = r.aviso || '';
    tmdOpcao();
    if (tm.mapa) tm.mapa.fitBounds(L.latLngBounds(lista[0].pontos), {padding: [30, 30], maxZoom: 17});
  } catch {
    tmd.msg = '⚠ Não foi possível desenhar agora (sem resposta do servidor de imagens). Tente de novo ou desenhe tocando nos cantos.'; tmdRedesenhar(true);
  } finally { tmd.ocupado = false; alvo?.remove(); }
}
function tmdOpcao() {
  const o = tmd.opcoes[tmd.op]; tmdGuardar(); tmd.pontos = o.pontos.map(([la, lo]) => [la, lo]);
  const outras = tmd.opcoes.length > 1 ? ' Se pegou o vizinho junto (ou ficou faltando um pedaço), use <b>Menor / Maior</b>.' : '';
  tmd.msg = `✓ Desenhado pela imagem de satélite${tmd.datas?.length ? ` (${tmd.datas.join(', ')})` : ''}: <b>${um1(o.ha)} ha</b>.${outras} Confira a divisa e arraste os cantos se precisar; depois salve.${tmd.avisoAuto ? `<br>⚠ ${esc(tmd.avisoAuto)}` : ''}`;
  tmdRedesenhar();
}

Object.assign(ACTIONS, {
  'tmd-auto': () => { if (!tmd) return; tmd.auto = !tmd.auto; tmd.msg = ''; tmd.opcoes = null; tmdRedesenhar(true); if (tmd.auto) showToast('Toque no meio do talhão'); },
  'tmd-op': passo => { if (!tmd?.opcoes) return; tmd.op = Math.min(Math.max(0, tmd.op + Number(passo)), tmd.opcoes.length - 1); tmdOpcao(); },
  'tm-off-guardar': () => tmGuardarMapa(),
  'tm-eu': () => { tmRetomar = null; if (tm.watch != null && typeof rs !== 'undefined' && rs) rsParar(); if (tm.mapa) tmSeguir(tm.mapa); },
  'tmd-desfazer': () => { if (!tmd) return; if (tmd.hist?.length) tmd.pontos = tmd.hist.pop(); else tmd.pontos.pop(); tmdRedesenhar(); },
  'tmd-limpar': () => confirmDialog('Apagar os pontos desenhados?', () => { tmdGuardar(); tmd.pontos = []; tmd.opcoes = null; tmd.msg = ''; setTimeout(tmdRedesenhar, 0); }, 'Limpar'),
  'tmd-salvar': () => {
    if (!tmd || tmd.pontos.length < 3 || !tmGestor()) return;
    // Mesmo caminho do contorno por GPS: grava e pergunta se a área medida vai para o cadastro
    ctn = {fieldId: tmd.fieldId, pontos: tmd.pontos.map(([la, lo]) => [tmR7(la), tmR7(lo), 0]), watch: null};
    ACTIONS['ctn-salvar']();
    const f = find('fields', tmd.fieldId); if (f?.contorno) { f.contorno.origem = 'satélite'; save(); }
    tmd = null;
  }
});

// ---------------- Importar contornos ----------------
// Formato interno: {nome, pontos: [[lat, lon]], camada}
const tmNormNome = s => semAcentoApp(s).replace(/\btalhao\b|\btal\b|\bt\b/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b0+(\d)/g, '$1').trim();
function tmTirarFecho(anel) { const a = anel.slice(); if (a.length > 1 && a[0][0] === a.at(-1)[0] && a[0][1] === a.at(-1)[1]) a.pop(); return a; }
// Douglas-Peucker em metros, até no máximo `max` pontos (o registro do talhão tem limite de tamanho)
function tmSimplificar(pts, max = 800) {
  if (pts.length <= 4) return pts;
  const lat0 = rad(pts[0][0]), xy = pts.map(([la, lo]) => [rad(lo) * RAIO_TERRA * Math.cos(lat0), rad(la) * RAIO_TERRA]);
  const dp = tol => {
    const manter = new Uint8Array(xy.length); manter[0] = manter[xy.length - 1] = 1; const pilha = [[0, xy.length - 1]];
    while (pilha.length) {
      const [i, j] = pilha.pop(); let dmax = 0, k = -1;
      const [x1, y1] = xy[i], [x2, y2] = xy[j], dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
      for (let n = i + 1; n < j; n++) {
        const [x, y] = xy[n]; let t = l2 ? ((x - x1) * dx + (y - y1) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)); if (d > dmax) { dmax = d; k = n; }
      }
      if (dmax > tol && k > 0) { manter[k] = 1; pilha.push([i, k], [k, j]); }
    }
    return pts.filter((_, n) => manter[n]);
  };
  let tol = 0.3, r = dp(tol);
  while (r.length > max) { tol *= 1.6; r = dp(tol); }
  return r;
}
const tmAssinada = anel => anel.reduce((s, p, i) => { const q = anel[(i + 1) % anel.length]; return s + (p[0] * q[1] - q[0] * p[1]); }, 0) / 2;

// KML (Google Earth): Placemark → Polygon → outerBoundaryIs
function tmLerKml(texto, camada = '') {
  const doc = new DOMParser().parseFromString(texto, 'text/xml'), out = [];
  const tags = (el, t) => [...el.getElementsByTagNameNS('*', t)];
  tags(doc, 'Placemark').forEach((pm, n) => {
    const nome = tags(pm, 'name')[0]?.textContent.trim() || `${camada || 'Contorno'} ${n + 1}`;
    const polis = tags(pm, 'Polygon');
    polis.forEach((pg, k) => {
      const c = tags(tags(pg, 'outerBoundaryIs')[0] || pg, 'coordinates')[0]?.textContent || '';
      const pts = c.trim().split(/\s+/).map(t => t.split(',').map(Number)).filter(v => v.length >= 2 && isFinite(v[0]) && isFinite(v[1])).map(([lo, la]) => [la, lo]);
      if (pts.length > 2) out.push({nome: polis.length > 1 ? `${nome} (parte ${k + 1})` : nome, pontos: tmTirarFecho(pts), camada});
    });
  });
  return out;
}
// GeoJSON: Polygon e MultiPolygon (anel externo)
function tmLerGeojson(texto, camada = '') {
  const j = JSON.parse(texto), out = [];
  const feats = j.type === 'FeatureCollection' ? j.features : j.type === 'Feature' ? [j] : [{type: 'Feature', properties: {}, geometry: j}];
  const nomeDe = p => p && (p.name ?? p.nome ?? p.Name ?? p.NOME ?? p.talhao ?? p.TALHAO ?? p.Talhao ?? p.field ?? p.FIELD_NAME ?? p.id);
  feats.forEach((f, n) => {
    const g = f?.geometry; if (!g) return;
    const polis = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    const nome = String(nomeDe(f.properties) ?? `${camada || 'Contorno'} ${n + 1}`);
    polis.forEach((pl, k) => { const pts = (pl[0] || []).map(([lo, la]) => [la, lo]); if (pts.length > 2) out.push({nome: polis.length > 1 ? `${nome} (parte ${k + 1})` : nome, pontos: tmTirarFecho(pts), camada}); });
  });
  return out;
}
// UTM → graus (SIRGAS 2000 / WGS 84, elipsoide GRS 80)
function tmUtmParaGeo(x, y, zona, sul) {
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  x -= 500000; if (sul) y -= 10000000;
  const mu = y / k0 / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256)), e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const fi = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const s = Math.sin(fi), c = Math.cos(fi), t = Math.tan(fi), N = a / Math.sqrt(1 - e2 * s * s), T = t * t, C = ep2 * c * c, R = a * (1 - e2) / (1 - e2 * s * s) ** 1.5, D = x / (N * k0);
  const lat = fi - (N * t / R) * (D ** 2 / 2 - (5 + 3 * T + 10 * C - 4 * C * C - 9 * ep2) * D ** 4 / 24 + (61 + 90 * T + 298 * C + 45 * T * T - 252 * ep2 - 3 * C * C) * D ** 6 / 720);
  const lon = (D - (1 + 2 * T + C) * D ** 3 / 6 + (5 - 2 * C + 28 * T - 3 * C * C + 8 * ep2 + 24 * T * T) * D ** 5 / 120) / c;
  return [lat * 180 / Math.PI, zona * 6 - 183 + lon * 180 / Math.PI];
}
// .prj: graus, ou UTM com zona e hemisfério
function tmPrj(txt) {
  if (!txt) return {geo: null};
  const t = txt.toUpperCase().replace(/\s+/g, ''), sad = /SAD/.test(t);
  if (!/PROJCS/.test(t)) return {geo: true, sad};
  if (!/TRANSVERSE_MERCATOR|UTM/.test(t)) return {erro: 'O arquivo está numa projeção que o app não lê. Exporte em graus (WGS 84 ou SIRGAS 2000) ou em UTM.'};
  let zona = Number((t.match(/UTM_?ZONE_?(\d{1,2})/) || [])[1]);
  if (!zona) { const cm = t.match(/CENTRAL_MERIDIAN",(-?[\d.]+)/); if (cm) zona = Math.round((Number(cm[1]) + 183) / 6); }
  const sul = /ZONE_?\d{1,2}S\b|ZONE_?\d{1,2}S"|SOUTH/.test(t) || /FALSE_NORTHING",10000000/.test(t);
  return zona ? {zona, sul, sad} : {erro: 'Não achei a zona UTM no arquivo .prj.'};
}
function tmDbf(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf), n = dv.getUint32(4, true), hl = dv.getUint16(8, true), rl = dv.getUint16(10, true), campos = [];
  const utf = new TextDecoder('utf-8', {fatal: true}), lat = new TextDecoder('windows-1252');
  const texto = b => { try { return utf.decode(b); } catch { return lat.decode(b); } };
  for (let p = 32; p < hl - 1 && u8[p] !== 0x0d; p += 32) campos.push({nome: lat.decode(u8.subarray(p, p + 11)).replace(/\0.*$/s, '').trim(), tam: u8[p + 16]});
  const regs = [];
  for (let r = 0; r < n; r++) {
    let p = hl + r * rl + 1; const o = {};
    campos.forEach(c => { o[c.nome] = texto(u8.subarray(p, p + c.tam)).trim(); p += c.tam; });
    regs.push(o);
  }
  return regs;
}
function tmShp(buf) {
  const dv = new DataView(buf), out = []; let p = 100;
  while (p + 12 <= buf.byteLength) {
    const len = dv.getInt32(p + 4) * 2, tipo = dv.getInt32(p + 8, true), aneis = [];
    if ([5, 15, 25].includes(tipo)) {
      const np = dv.getInt32(p + 44, true), npt = dv.getInt32(p + 48, true), partes = [];
      for (let i = 0; i < np; i++) partes.push(dv.getInt32(p + 52 + i * 4, true));
      partes.push(npt); const base = p + 52 + np * 4;
      for (let i = 0; i < np; i++) { const anel = []; for (let k = partes[i]; k < partes[i + 1]; k++) anel.push([dv.getFloat64(base + k * 16, true), dv.getFloat64(base + k * 16 + 8, true)]); aneis.push(anel); }
    }
    out.push(aneis); p += 8 + len;
  }
  return out;
}
// Shapefile: anéis externos (o de maior área define o sentido; os do sentido contrário são buracos)
function tmLerShapefile({shp, dbf, prj}, camada) {
  const proj = tmPrj(prj); if (proj.erro) throw tmErro(proj.erro);
  const regs = dbf ? tmDbf(dbf) : [], recs = tmShp(shp), out = [];
  const chaves = regs[0] ? Object.keys(regs[0]) : [];
  const chaveNome = chaves.find(k => /^(nome|name|talhao|talhão|tal|field|field_name|descricao|desc|cod_imovel|id)$/i.test(k)) || chaves.find(k => /nom|name|talh/i.test(k)) || '';
  let projetado = proj.zona ? true : proj.geo === true ? false : null;
  recs.forEach((aneis, n) => {
    if (!aneis.length) return;
    if (projetado === null) projetado = aneis.some(a => a.some(([x, y]) => Math.abs(x) > 180 || Math.abs(y) > 90));
    if (projetado && !proj.zona) throw tmErro('Arquivo em metros (UTM) sem o .prj: envie junto o arquivo .prj, ou exporte em graus.');
    const conv = projetado ? ([x, y]) => tmUtmParaGeo(x, y, proj.zona, proj.sul) : ([x, y]) => [y, x];
    const maior = aneis.reduce((m, a) => Math.abs(tmAssinada(a)) > Math.abs(tmAssinada(m)) ? a : m, aneis[0]), sentido = Math.sign(tmAssinada(maior));
    const externos = aneis.length === 1 ? aneis : aneis.filter(a => Math.sign(tmAssinada(a)) === sentido);
    const nome = (chaveNome && regs[n]?.[chaveNome]) || `${camada} ${n + 1}`;
    externos.forEach((a, k) => { const pts = tmTirarFecho(a.map(conv)); if (pts.length > 2) out.push({nome: externos.length > 1 ? `${nome} (parte ${k + 1})` : nome, pontos: pts, camada}); });
  });
  if (proj.sad) out.forEach(o => { o.aviso = 'SAD 69: pode ficar deslocado uns 60 m'; });
  return out;
}
// ZIP / KMZ (sem biblioteca): diretório central + descompressão do navegador
async function tmUnzip(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf); let fim = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { fim = i; break; }
  if (fim < 0) throw tmErro('Arquivo compactado inválido.');
  const n = dv.getUint16(fim + 10, true), ents = []; let p = dv.getUint32(fim + 16, true);
  for (let k = 0; k < n && dv.getUint32(p, true) === 0x02014b50; k++) {
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    ents.push({nome: new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl)), metodo: dv.getUint16(p + 10, true), comp: dv.getUint32(p + 20, true), off: dv.getUint32(p + 42, true)});
    p += 46 + nl + xl + cl;
  }
  const ler = async e => {
    const ini = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true), dados = u8.slice(ini, ini + e.comp);
    if (e.metodo === 0) return dados.buffer;
    if (e.metodo !== 8 || typeof DecompressionStream !== 'function') throw tmErro('Não consegui abrir o arquivo compactado neste aparelho.');
    return new Response(new Blob([dados]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  };
  return Promise.all(ents.filter(e => !e.nome.endsWith('/') && !/__MACOSX/.test(e.nome)).map(async e => ({nome: e.nome, dados: await ler(e)})));
}
// Junta os arquivos escolhidos (soltos ou dentro de .zip/.kmz) e lê cada formato
async function tmLerArquivos(lista) {
  let arqs = [];
  for (const f of lista) {
    const nome = f.name, buf = await f.arrayBuffer();
    if (/\.(zip|kmz)$/i.test(nome)) arqs.push(...await tmUnzip(buf)); else arqs.push({nome, dados: buf});
  }
  const txt = b => new TextDecoder().decode(b), base = n => n.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, ''), out = [];
  const shps = {};
  arqs.forEach(a => { const ext = (a.nome.match(/\.([^.]+)$/) || [])[1]?.toLowerCase(); if (['shp', 'dbf', 'prj'].includes(ext)) (shps[a.nome.replace(/\.[^.]+$/, '').toLowerCase()] ||= {nome: base(a.nome)})[ext] = ext === 'prj' ? txt(a.dados) : a.dados; });
  for (const a of arqs) {
    if (/\.kml$/i.test(a.nome)) out.push(...tmLerKml(txt(a.dados), base(a.nome)));
    else if (/\.(geo)?json$/i.test(a.nome)) out.push(...tmLerGeojson(txt(a.dados), base(a.nome)));
  }
  for (const s of Object.values(shps)) if (s.shp) out.push(...tmLerShapefile(s, s.nome.replace(/_/g, ' ')));
  return out.map(o => { const pontos = tmSimplificar(o.pontos).map(([la, lo]) => [tmR7(la), tmR7(lo)]); return {...o, pontos, areaHa: Math.round(tmAreaHa(pontos) * 100) / 100}; })
    .filter(o => o.areaHa > 0 && o.pontos.every(([la, lo]) => Math.abs(la) <= 90 && Math.abs(lo) <= 180));
}

let tmi = null; // {arquivo, itens: [{nome, pontos, areaHa, camada, destino}], usarArea}
function tmiDestinoInicial(o, usados) {
  const alvo = tmNormNome(o.nome), f = alvo && db.fields.find(x => !usados.has(x.id) && tmNormNome(x.name) === alvo);
  if (f) { usados.add(f.id); return f.id; }
  return tmi.itens.length > 60 ? '' : 'novo';
}
VIEWS.importartalhoes = () => {
  if (!tmGestor()) return head('Importar contornos', 'Só para o ADM e o supervisor.', btn('← Mapa', 'nav', 'mapatalhoes', 'secondary')) + `<section class="card">${empty('Sem acesso', 'Seu nível de acesso é Usuário comum.')}</section>`;
  const topo = head('Importar contornos', 'Traga os talhões já desenhados de outro lugar: cada contorno do arquivo vira um talhão novo ou vai para um que já existe.', btn('← Mapa', 'nav', 'mapatalhoes', 'secondary'));
  if (!tmi?.itens?.length) return topo + `<section class="card panel tmi-escolher">
      <label class="tmi-arquivo"><input type="file" data-tmi-arquivo multiple accept=".kml,.kmz,.zip,.shp,.dbf,.prj,.geojson,.json"><span class="primary">Escolher arquivo</span></label>
      <ul class="tmi-fontes">
        <li><b>Google Earth</b> — KML ou KMZ (clique com o botão direito na pasta → Salvar lugar como).</li>
        <li><b>Monitor da plantadeira ou colheitadeira</b> (John Deere, FieldView, Trimble…) — limites em Shapefile (.zip) ou GeoJSON.</li>
        <li><b>CAR</b> — no SICAR, baixe o shapefile do imóvel (.zip). Aparecem a área do imóvel e as outras camadas; escolha o que importar.</li>
      </ul>
      <p class="nota">Shapefile em UTM (SIRGAS 2000 ou WGS 84) é convertido sozinho, desde que venha o arquivo .prj junto. Nada é gravado antes de você conferir no mapa.</p></section>`;
  const opts = sel => `<option value="" ${sel === '' ? 'selected' : ''}>Não importar</option><option value="novo" ${sel === 'novo' ? 'selected' : ''}>+ Criar talhão novo</option>` +
    db.fields.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR', {numeric: true})).map(f => `<option value="${esc(f.id)}" ${sel === f.id ? 'selected' : ''}>${esc(f.name)}${f.contorno ? ' (troca o contorno)' : ''}</option>`).join('');
  const n = tmi.itens.filter(i => i.destino).length;
  return topo + `<div class="tm-desenho"><section class="card tm-caixa"><div class="tm-mapa" id="tmMapa" aria-label="Contornos do arquivo no mapa"></div>${tmAvisoSemImagem}</section>
    <section class="card panel tmi-lista"><p class="nota" style="margin-top:0"><b>${esc(tmi.arquivo)}</b>: ${tmi.itens.length} ${tmi.itens.length === 1 ? 'contorno' : 'contornos'}. Escolha para onde vai cada um.</p>
      ${tmi.itens.map((o, i) => `<div class="tmi-it" data-tmi="${i}"><span class="tmi-n">${i + 1}</span><div><strong>${esc(o.nome)}</strong><small>${um1(o.areaHa)} ha${o.camada ? ' • ' + esc(o.camada) : ''}${o.aviso ? ' • ⚠ ' + esc(o.aviso) : ''}</small>
        <select data-tmi-destino="${i}" aria-label="Destino de ${esc(o.nome)}">${opts(o.destino)}</select></div></div>`).join('')}
      <label class="tmi-area"><input type="checkbox" data-tmi-area ${tmi.usarArea ? 'checked' : ''}> Usar a área medida no cadastro dos talhões que já existem</label>
      <div class="btn-row">${btn('Escolher outro arquivo', 'tmi-outro', '', 'secondary')}${btn(`Importar ${n}`, 'tmi-importar')}</div></section></div>`;
};
VIEWS.importartalhoes.after = () => {
  const el = $('#tmMapa'); if (!el || !tmi?.itens?.length) return;
  carregarLeaflet().then(() => {
    if (!document.body.contains(el)) return;
    const L = window.L, mapa = tmNovoMapa(el);
    db.fields.filter(f => f.contorno?.pontos?.length > 2).forEach(f => L.polygon(f.contorno.pontos.map(([la, lo]) => [la, lo]), {color: '#fff', weight: 1, dashArray: '4 4', fillOpacity: 0.05, interactive: false}).addTo(mapa));
    tmi.itens.forEach((o, i) => L.polygon(o.pontos, {color: o.destino ? '#ffd400' : '#9aa5b1', weight: 2, fillColor: o.destino ? '#ffd400' : '#9aa5b1', fillOpacity: o.destino ? 0.22 : 0.08})
      .bindTooltip(`${i + 1}`, {permanent: true, direction: 'center', className: 'tm-rot num'}).on('click', () => $(`[data-tmi="${i}"]`)?.scrollIntoView({block: 'center', behavior: 'smooth'})).addTo(mapa));
    tmEnquadrar(mapa, tmi.itens.map(o => o.pontos));
    setTimeout(() => { if (tm.mapa === mapa) mapa.invalidateSize(); }, 50);
  }).catch(() => { el.innerHTML = '<p class="viz-vazio">Não foi possível abrir o mapa.</p>'; });
};
TITLES.importartalhoes = 'Talhões';
document.addEventListener('change', async e => {
  const t = e.target;
  if (t?.matches?.('[data-tmi-arquivo]')) {
    const arqs = [...t.files]; if (!arqs.length) return;
    showToast('Lendo o arquivo…');
    try {
      const itens = await tmLerArquivos(arqs);
      if (!itens.length) { showToast('Nenhum contorno (polígono) encontrado no arquivo', true); return; }
      const lim = itens.slice(0, 300);
      tmi = {arquivo: arqs.map(a => a.name).join(', '), itens: [], usarArea: false}; tmi.itens = lim;
      const usados = new Set(); lim.forEach(o => { o.destino = tmiDestinoInicial(o, usados); });
      if (itens.length > lim.length) showToast(`O arquivo tem ${itens.length} contornos; aparecem os 300 primeiros`, true);
      render();
    } catch (err) { console.warn(err); showToast(err?.amigavel ? err.message : 'Não consegui ler este arquivo', true); }
  } else if (t?.matches?.('[data-tmi-destino]')) { tmi.itens[Number(t.dataset.tmiDestino)].destino = t.value; render(); }
  else if (t?.matches?.('[data-tmi-area]')) tmi.usarArea = t.checked;
});
Object.assign(ACTIONS, {
  'tmi-outro': () => { tmi = null; render(); },
  'tmi-importar': () => {
    if (!tmi || !tmGestor()) return;
    const sel = tmi.itens.filter(o => o.destino); if (!sel.length) { showToast('Escolha pelo menos um contorno para importar', true); return; }
    const repetidos = sel.filter(o => o.destino !== 'novo').map(o => o.destino).filter((id, i, l) => l.indexOf(id) !== i);
    if (repetidos.length) { showToast(`Dois contornos foram para o mesmo talhão (${fieldName(repetidos[0])}). Escolha um só.`, true); return; }
    let novos = 0, atual = 0, trancados = 0;
    sel.forEach(o => {
      if (o.destino !== 'novo' && typeof trvTrancado === 'function' && trvTrancado(o.destino)) { trancados++; return; }
      const contorno = {pontos: o.pontos.map(([la, lo]) => [la, lo, 0]), areaHa: o.areaHa, perimetroM: Math.round(perimetroM(o.pontos)), data: today(), origem: 'arquivo'};
      if (o.destino === 'novo') { db.fields.push({id: uid(), name: o.nome.slice(0, 60), area: o.areaHa, contorno}); novos++; }
      else { const f = find('fields', o.destino); if (!f) return; f.contorno = contorno; if (tmi.usarArea) f.area = o.areaHa; atual++; }
    });
    save(); tmi = null;
    showToast(`${[novos ? `${novos} ${novos === 1 ? 'talhão novo' : 'talhões novos'}` : '', atual ? `${atual} ${atual === 1 ? 'contorno atualizado' : 'contornos atualizados'}` : ''].filter(Boolean).join(' e ') || 'Nada importado'}${trancados ? ` • 🔒 ${trancados} ${trancados === 1 ? 'talhão trancado ficou' : 'talhões trancados ficaram'} como ${trancados === 1 ? 'estava' : 'estavam'} (libere no Desenhar no satélite)` : ''}`, !!trancados);
    go('mapatalhoes');
  }
});

// Abas: Lista | Mapa; acesso igual ao dos talhões
ABAS.talhoes = [['talhoes', 'Lista'], ['mapatalhoes', 'Mapa']];
GRUPO_DA_ROTA.talhoes = 'talhoes'; GRUPO_DA_ROTA.mapatalhoes = 'talhoes'; GRUPO_DA_ROTA.desenhar = 'talhoes';
if (typeof NV_ROTA_TELA === 'object') Object.assign(NV_ROTA_TELA, {mapatalhoes: 'talhoes', desenhar: 'talhoes', importartalhoes: 'talhoes', contorno: 'talhoes'});
addEventListener('hashchange', () => { if (!/^#\/(mapatalhoes|desenhar|importartalhoes|dividir|roteiro|zonas)/.test(location.hash) && tm.mapa) { try { tm.mapa.remove(); } catch { /* ok */ } tm.mapa = null; } });
