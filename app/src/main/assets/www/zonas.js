'use strict';
/* MercaPlant — Vigor do talhão: queda de vigor e zonas.
   • Histórico do NDVI de cada talhão (a cada imagem nova do satélite). Quando o vigor cai de uma imagem para a outra
     (sem colheita nem dessecação no meio), vira aviso "Vigor caiu no Talhão X", que abre a tela das zonas.
   • Zonas do talhão: o NDVI do talhão em grade de 10 m (Sentinel-2) dividido em três partes iguais em área
     (vigor baixo, médio e alto), com o último monitoramento com roteiro e a grade de solo por cima, a parte mais fraca
     marcada e "Ir até a parte mais fraca". Ajuda a decidir onde olhar e coletar; a recomendação de manejo é do agrônomo. */

const ZV_HIST = 'agro-ndvi-hist', ZV_CACHE = 'mapa-offline', ZV_QUEDA = 0.08;
const zvHist = () => { try { return JSON.parse(safeStorage.get(ZV_HIST) || '{}') || {}; } catch { return {}; } };
/** Guarda a leitura nova de cada talhão (chamado quando chega o NDVI do satélite). */
function zvRegistrar(n) {
  if (!n?.data || !Array.isArray(n.talhoes)) return;
  const h = zvHist(), dia = String(n.data).slice(0, 10);
  n.talhoes.forEach(t => {
    if (t.ndvi == null) return;
    const l = (h[t.id] || []).filter(x => x.data !== dia);
    l.push({data: dia, ndvi: t.ndvi}); l.sort((a, b) => a.data.localeCompare(b.data)); h[t.id] = l.slice(-12);
  });
  safeStorage.set(ZV_HIST, JSON.stringify(h));
}
/** Queda de vigor entre as duas últimas imagens (até 45 dias), sem colheita, dessecação ou roçada no meio. */
function zvQueda(f, h = zvHist()) {
  const l = h[f.id] || []; if (l.length < 2) return null;
  const a = l[l.length - 2], b = l[l.length - 1], cai = a.ndvi - b.ndvi;
  if (!(cai >= ZV_QUEDA) || cai / Math.max(.05, a.ndvi) < .12 || diasEntre(a.data, b.data) > 45 || a.ndvi < 0.3) return null;
  const explica = db.operations.some(o => o.fieldId === f.id && /colheit|desseca|ro[cç]ad|incorpora/i.test(o.type || '') && (o.date || '') >= a.data && (o.date || '') <= b.data);
  return explica ? null : {antes: a, agora: b, cai, pct: Math.round(cai / a.ndvi * 100)};
}

// ---------- Grade de NDVI do talhão ----------
async function zvGrade(f, forcar = false) {
  const arq = `grade/${f.id}.json`, cache = globalThis.caches ? await caches.open(ZV_CACHE).catch(() => null) : null;
  const guardada = cache ? await cache.match(arq).then(r => r?.json()).catch(() => null) : null;
  const chave = JSON.stringify(f.contorno.pontos[0]) + f.contorno.pontos.length;
  if (guardada?.chave === chave && (!forcar || navigator.onLine === false) && Date.now() - guardada.em < (navigator.onLine === false ? Infinity : 24 * 3600000)) return guardada;
  if (navigator.onLine === false || typeof NUVEM === 'undefined') return guardada || {erro: 'Sem internet: abra esta tela uma vez com sinal para baixar o vigor do talhão.'};
  try {
    const r = await fetch(`${NUVEM.url}/functions/v1/satelite?acao=grade`, {method: 'POST', headers: {'Content-Type': 'application/json', apikey: NUVEM.chave}, body: JSON.stringify({pontos: f.contorno.pontos.map(p => [Number(p[0]), Number(p[1])])})});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return guardada || {erro: j.erro || 'Não deu para buscar o vigor agora.'};
    const g = {...j, chave, em: Date.now()};
    if (cache) await cache.put(arq, new Response(JSON.stringify(g), {headers: {'Content-Type': 'application/json'}})).catch(() => {});
    return g;
  } catch { return guardada || {erro: 'Não deu para buscar o vigor agora.'}; }
}
const zvLatLon = (g, x, y) => { const [o, s, l, n] = g.caixa; return {lat: n - (y + .5) / g.h * (n - s), lon: o + (x + .5) / g.w * (l - o)}; };
/** Zonas: limites dos terços (em área), parte mais fraca (média de 5 × 5 pontos, ~50 m) e resumo de cada zona. */
function zvZonas(g) {
  const val = g.v.filter(x => x != null).sort((a, b) => a - b); if (val.length < 9) return null;
  const c1 = val[Math.floor(val.length / 3)], c2 = val[Math.floor(val.length * 2 / 3)], zonaDe = v => v == null ? -1 : v < c1 ? 0 : v < c2 ? 1 : 2;
  let fraco = null;
  for (let y = 2; y < g.h - 2; y++) for (let x = 2; x < g.w - 2; x++) {
    if (g.v[y * g.w + x] == null) continue;
    let s = 0, n = 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const v = g.v[(y + dy) * g.w + x + dx]; if (v != null) { s += v; n++; } }
    if (n >= 18 && (!fraco || s / n < fraco.media)) fraco = {x, y, media: s / n};
  }
  const [o, s, l, n] = g.caixa, celHa = ((l - o) * 111320 * Math.cos((s + n) / 2 * Math.PI / 180) / g.w) * ((n - s) * 111320 / g.h) / 10000;
  const zonas = [0, 1, 2].map(z => { const vs = g.v.filter(v => zonaDe(v) === z); return {z, ha: vs.length * celHa, media: vs.reduce((a, b) => a + b, 0) / Math.max(1, vs.length) / 1000}; });
  return {c1, c2, zonaDe, zonas, fraco: fraco && {...zvLatLon(g, fraco.x, fraco.y), ndvi: fraco.media / 1000}};
}
const ZV_CORES = [[215, 48, 39], [254, 224, 99], [26, 152, 80]], ZV_NOMES = ['Vigor baixo', 'Vigor médio', 'Vigor alto'];
/** Em que zona cai um ponto [lat, lon]. */
function zvZonaDoPonto(g, zz, lat, lon) {
  const [o, s, l, n] = g.caixa, x = Math.floor((lon - o) / (l - o) * g.w), y = Math.floor((n - lat) / (n - s) * g.h);
  return x < 0 || y < 0 || x >= g.w || y >= g.h ? -1 : zz.zonaDe(g.v[y * g.w + x]);
}

// ---------- Tela ----------
let zv = null; // {fieldId, g, zz}
VIEWS.zonas = id => {
  const f = find('fields', id);
  if (!f) return head('Zonas do talhão', 'Talhão não encontrado', btn('← Talhões', 'nav', 'talhoes', 'secondary'));
  if (!(f.contorno?.pontos?.length > 2)) return head(`Zonas — ${f.name}`, 'Precisa do contorno do talhão', btn('← Talhão', 'nav', 'talhao/' + f.id, 'secondary')) + `<section class="card">${empty('Sem contorno', 'Desenhe o talhão no mapa para ver as zonas de vigor.', {act: 'nav', id: 'mapatalhoes', label: 'Ir ao mapa'})}</section>`;
  const q = zvQueda(f), est = zv?.fieldId === f.id ? zv : null, zz = est?.zz;
  const ultMon = (db.roteiros || []).filter(r => r.fieldId === f.id && r.tipo === 'monitoramento' && r.status === 'concluido').sort(byDateDesc)[0];
  const solo = (db.roteiros || []).filter(r => r.fieldId === f.id && r.tipo === 'solo').sort(byDateDesc)[0];
  const cards = zz ? zz.zonas.map(z => {
    const mons = ultMon ? rtFeitos(ultMon).filter(p => zvZonaDoPonto(est.g, zz, p.lat, p.lon) === z.z) : [], ams = solo ? solo.pontos.filter(p => zvZonaDoPonto(est.g, zz, p.lat, p.lon) === z.z) : [];
    return `<article class="card zv-zona"><i style="background:rgb(${ZV_CORES[z.z].join(',')})"></i><div><b>${ZV_NOMES[z.z]}</b><small>${um1(z.ha)} ha • NDVI médio ${num(z.media, 2)}</small>
      ${mons.length ? `<small>${esc(ultMon.alvo || 'Monitoramento')}: média ${um1(mons.reduce((a, p) => a + (Number(p.valor) || 0), 0) / mons.length)} ${esc(ultMon.unidade || '')} em ${mons.length} ${mons.length === 1 ? 'ponto' : 'pontos'}</small>` : ''}
      ${ams.length ? `<small>Solo: ${ams.map(p => rtEtiqueta(solo, p)).slice(0, 6).join(', ')}${ams.length > 6 ? '…' : ''}</small>` : ''}</div></article>`;
  }).join('') : '';
  return head(`Zonas — ${f.name}`, `${f.crop ? esc(f.crop) + ' • ' : ''}vigor pelo satélite${est?.g?.data ? ` de ${fmtDate(est.g.data)}` : ''}`,
    btn('← Talhão', 'nav', 'talhao/' + f.id, 'secondary') + btn(tm.watch != null ? '■ Parar localização' : '📍 Onde estou', 'tm-eu', '', 'secondary') + (zz?.fraco ? btn('🧭 Ir até a parte mais fraca', 'zv-ir', f.id) : '')) +
    (q ? `<section class="card panel zv-queda"><b>⚠ O vigor caiu ${q.pct}%</b><small>NDVI médio do talhão de ${num(q.antes.ndvi, 2)} (${fmtDate(q.antes.data)}) para ${num(q.agora.ndvi, 2)} (${fmtDate(q.agora.data)}). Vá conferir a parte mais fraca: pode ser praga, doença, falta de água, falha ou mancha de solo.</small></section>` : '') +
    `<section class="card tm-caixa"><div class="tm-mapa" id="tmMapa" aria-label="Zonas de vigor do talhão"></div>${tmAvisoSemImagem}</section>
    <div class="zv-msg" id="zvMsg">${est?.g?.erro ? esc(est.g.erro) : est ? '' : 'Buscando o vigor do talhão…'}</div>
    ${cards ? `<div class="zv-zonas">${cards}</div>` : ''}
    <p class="nota">Zonas pelo vigor (NDVI) da imagem de satélite Sentinel-2 (10 m), divididas em três partes iguais em área. ${ultMon ? `Pontos: monitoramento de ${fmtDate(ultMon.date)} (${esc(ultMon.alvo || '')}). ` : ''}${solo ? 'Quadradinhos: grade de solo. ' : ''}Use para decidir onde olhar e coletar; a recomendação de manejo é do agrônomo.</p>`;
};
VIEWS.zonas.after = () => {
  const el = $('#tmMapa'), f = find('fields', parseRoute().arg); if (!el || !f?.contorno?.pontos?.length) return;
  carregarLeaflet().then(async () => {
    if (!document.body.contains(el)) return;
    const L = window.L, mapa = tmNovoMapa(el);
    L.polygon(f.contorno.pontos, {color: '#ffffff', weight: 2.5, fill: false, interactive: false}).addTo(mapa);
    tmEnquadrar(mapa, [f.contorno.pontos]); setTimeout(() => { if (tm.mapa === mapa) mapa.invalidateSize(); }, 50);
    if (zv?.fieldId !== f.id) {
      const g = await zvGrade(f);
      zv = {fieldId: f.id, g, zz: g?.v ? zvZonas(g) : null};
      if (parseRoute().name === 'zonas' && parseRoute().arg === f.id) render();
      return;
    }
    const {g, zz} = zv; if (!zz) return;
    // Zonas: imagem da grade (cada ponto da grade pintado pela zona)
    const cv = Object.assign(document.createElement('canvas'), {width: g.w, height: g.h}), c = cv.getContext('2d'), im = c.createImageData(g.w, g.h);
    g.v.forEach((v, i) => { const z = zz.zonaDe(v); if (z < 0) return; const [r, gg, b] = ZV_CORES[z]; im.data.set([r, gg, b, 170], i * 4); });
    c.putImageData(im, 0, 0);
    if (!mapa.getPane('zonas')) mapa.createPane('zonas').style.zIndex = 380;
    const [o, s, l, n] = g.caixa;
    L.imageOverlay(cv.toDataURL(), [[s, o], [n, l]], {pane: 'zonas', interactive: false, className: 'zv-img'}).addTo(mapa);
    const ultMon = (db.roteiros || []).filter(r => r.fieldId === f.id && r.tipo === 'monitoramento' && r.status === 'concluido').sort(byDateDesc)[0];
    if (ultMon) rtFeitos(ultMon).forEach(p => L.marker([p.lat, p.lon], {icon: L.divIcon({className: 'rt-mk', html: `<span style="background:${rtCor(ultMon, p)};color:${rtCor(ultMon, p) === '#f2c94c' ? '#14202b' : '#fff'}">${esc(num(p.valor, 0))}</span>`, iconSize: [28, 28], iconAnchor: [14, 14]}), keyboard: false, interactive: false}).addTo(mapa));
    const solo = (db.roteiros || []).filter(r => r.fieldId === f.id && r.tipo === 'solo').sort(byDateDesc)[0];
    if (solo) solo.pontos.forEach(p => L.rectangle([[p.lat - .00004, p.lon - .00005], [p.lat + .00004, p.lon + .00005]], {color: '#14202b', weight: 1.5, fillColor: '#ffffff', fillOpacity: .9, interactive: false}).addTo(mapa));
    if (zz.fraco) L.marker([zz.fraco.lat, zz.fraco.lon], {icon: L.divIcon({className: 'zv-fraco', html: '<span>⚠</span>', iconSize: [34, 34], iconAnchor: [17, 17]}), title: 'Parte mais fraca', keyboard: false}).addTo(mapa);
  }).catch(() => { el.innerHTML = '<p class="viz-vazio">Não foi possível abrir o mapa.</p>'; });
};
TITLES.zonas = 'Zonas do talhão';
addEventListener('hashchange', () => { if (!/^#\/zonas/.test(location.hash)) zv = null; }); // volta à tela: busca de novo (ou usa a guardada)

Object.assign(ACTIONS, {
  'zv-ir': id => { if (zv?.fieldId === id && zv.zz?.fraco && tm.mapa) ptIniciarNav(tm.mapa, {lat: zv.zz.fraco.lat, lon: zv.zz.fraco.lon, nome: `Parte mais fraca — ${fieldName(id)}`}); },
});
