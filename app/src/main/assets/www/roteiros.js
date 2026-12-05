'use strict';
/* MercaPlant — Roteiros no campo (GPS, funciona sem internet).
   • Monitoramento com roteiro: o app sorteia os pontos de amostragem dentro do talhão (1 a cada N ha, em zigue-zague),
     leva você de ponto em ponto (seta e distância) e em cada um você lança o que achou. No fim vira o monitoramento
     do talhão (média dos pontos) e sai o mapa da infestação: onde está pior.
   • Amostra de solo em grade: a grade de pontos no talhão (1 a cada N ha), numerada (T07-A01, A02…), para coletar e
     etiquetar o saco; a análise de solo do laboratório pode ser ligada ao ponto.
   O roteiro fica no celular e sincroniza depois (coleção roteiros). */

const RT_TIPOS = {monitoramento: {nome: 'Monitoramento com roteiro', haPorPonto: 10, min: 5}, solo: {nome: 'Amostra de solo em grade', haPorPonto: 5, min: 3}};
const rtTodos = () => db.roteiros || [];
const rtComContorno = () => db.fields.filter(f => f.contorno?.pontos?.length > 2);
const rtPrefixo = f => { const n = String(f?.name || 'T').match(/\d+/)?.[0]; return 'T' + (n ? n.padStart(2, '0') : String(f?.name || 'T').slice(0, 3).toUpperCase()); };
const rtEtiqueta = (r, p) => `${rtPrefixo(find('fields', r.fieldId))}-A${String(p.n).padStart(2, '0')}`;
const rtProximo = r => r.pontos.find(p => !p.feito && !p.pulado);
const rtFeitos = r => r.pontos.filter(p => p.feito);

// ---------- Pontos dentro do contorno (grade em zigue-zague) ----------
/** Pontos de amostragem: grade quadrada de 1 ponto a cada haPorPonto ha, só os de dentro do contorno (afastados da borda),
 *  em zigue-zague (fileira sim, fileira não, no sentido contrário). desloc (0–1): onde começa a grade (sorteio). */
function rtGerarPontos(contorno, haPorPonto, min = 3, desloc = [0.5, 0.5]) {
  const ref = contorno[0], k = Math.PI / 180, R = 6371000, cos = Math.cos(ref[0] * k);
  const xy = p => [(p[1] - ref[1]) * k * R * cos, (p[0] - ref[0]) * k * R], ll = ([x, y]) => [ref[0] + y / (k * R), ref[1] + x / (k * R * cos)];
  const P = contorno.map(xy), xs = P.map(p => p[0]), ys = P.map(p => p[1]);
  const dentro = (x, y) => { let d = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, yi] = P[i], [xj, yj] = P[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) d = !d; } return d; };
  const borda = (x, y) => Math.min(...P.map((a, i) => { const b = P[(i + 1) % P.length], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0; return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); }));
  let areaM2 = 0; for (let i = 0, j = P.length - 1; i < P.length; j = i++) areaM2 += (P[j][0] + P[i][0]) * (P[j][1] - P[i][1]);
  const alvo = Math.max(min, Math.round(Math.abs(areaM2) / 2 / 10000 / Math.max(0.05, haPorPonto))); // quantos pontos a área pede
  let s = Math.sqrt(Math.max(0.05, haPorPonto) * 10000), pts = [];
  for (let tent = 0; tent < 25; tent++) {
    const folga = Math.min(20, s / 4), linhas = [];
    for (let y = Math.min(...ys) + s * desloc[1]; y <= Math.max(...ys); y += s) {
      const l = [];
      for (let x = Math.min(...xs) + s * desloc[0]; x <= Math.max(...xs); x += s) if (dentro(x, y) && borda(x, y) >= folga) l.push([x, y]);
      if (l.length) linhas.push(l);
    }
    pts = linhas.flatMap((l, i) => i % 2 ? l.reverse() : l);
    if (pts.length >= Math.ceil(alvo * 0.9)) break; // a borda e o formato do talhão cortam pontos: aperta a grade até chegar perto do que a área pede
    s *= 0.93;
  }
  return pts.map((p, i) => { const [la, lo] = ll(p); return {n: i + 1, lat: +la.toFixed(7), lon: +lo.toFixed(7)}; });
}

// ---------- Criar ----------
function rtNovoForm(tipo, fieldId = '') {
  const cfg = RT_TIPOS[tipo], com = rtComContorno();
  if (!com.length) { showToast('Desenhe o contorno do talhão no mapa antes (Talhões → Mapa → + Novo talhão ou Desenhar)', true); return; }
  const mon = tipo === 'monitoramento';
  openForm({title: mon ? '🐛 Monitoramento com roteiro' : '🧪 Amostra de solo em grade',
    sub: mon ? 'O app sorteia os pontos no talhão e leva você de um em um. Em cada ponto você lança o que achou; no fim sai a média e o mapa da infestação.' : 'A grade de pontos numerados no talhão, para coletar a amostra de cada ponto e etiquetar o saco.',
    values: {fieldId: com.some(f => f.id === fieldId) ? fieldId : com[0].id, haPorPonto: cfg.haPorPonto, tipoPraga: 'Praga', profundidade: '0–20 cm'},
    fields: [{k: 'fieldId', label: 'Talhão', type: 'select', options: com.map(f => ({value: f.id, label: `${f.name} — ${um1(f.contorno.areaHa)} ha`})), required: true, full: true},
      {k: 'haPorPonto', label: 'Um ponto a cada (ha)', type: 'number', min: 0.5, step: 0.5, required: true, hint: mon ? 'Comum: 1 ponto a cada 10 ha (mínimo 5 pontos por talhão).' : 'Grade comum: 1 ponto a cada 2 a 5 ha.'},
      ...(mon ? [{k: 'tipoPraga', label: 'Tipo', type: 'select', options: ['Praga', 'Doença', 'Planta daninha', 'Inimigo natural'], required: true},
        {k: 'alvo', label: 'Praga / doença / planta', required: true, placeholder: 'Ex.: Percevejo-marrom'},
        {k: 'unidade', label: 'Unidade', required: true, placeholder: 'Ex.: percevejos/pano'},
        {k: 'nivelAcao', label: 'Nível de ação (da recomendação)', type: 'number', min: 0, hint: 'Opcional: pinta o mapa de verde, amarelo e vermelho.'},
        {k: 'estadio', label: 'Estádio da cultura', placeholder: 'Ex.: R5.1', mais: true}]
        : [{k: 'profundidade', label: 'Profundidade', placeholder: '0–20 cm'}])],
    submit: 'Gerar os pontos',
    onSubmit: v => {
      const f = find('fields', v.fieldId), sorteio = mon ? [Math.random(), Math.random()] : [0.5, 0.5];
      const pontos = rtGerarPontos(f.contorno.pontos, Number(v.haPorPonto) || cfg.haPorPonto, cfg.min, sorteio);
      if (!pontos.length) return 'O contorno deste talhão é pequeno demais para a grade: diminua os hectares por ponto';
      const id = uid();
      upsert('roteiros', {id, tipo, ...v, haPorPonto: Number(v.haPorPonto), date: today(), criadoEm: Date.now(), status: 'aberto', pontos, por: (typeof nv !== 'undefined' && nv?.sessao?.usuario) || ''});
      setTimeout(() => go('roteiro/' + id), 0);
    }});
}

// ---------- Tela do roteiro ----------
const rtCor = (r, p) => {
  if (!p.feito) return p.pulado ? '#8a96a3' : '#ffffff';
  if (r.tipo !== 'monitoramento') return '#24a672';
  const n = Number(r.nivelAcao), v = Number(p.valor) || 0;
  if (!(n > 0)) return v > 0 ? '#f2994a' : '#24a672';
  return v >= n ? '#eb5757' : v >= n / 2 ? '#f2c94c' : '#24a672';
};
VIEWS.roteiro = id => {
  const r = find('roteiros', id);
  if (!r) return head('Roteiro', 'Não encontrado', btn('← Mapa', 'nav', 'mapatalhoes', 'secondary'));
  const f = find('fields', r.fieldId), prox = rtProximo(r), feitos = rtFeitos(r), mon = r.tipo === 'monitoramento';
  const media = feitos.length ? feitos.reduce((s, p) => s + (Number(p.valor) || 0), 0) / feitos.length : null;
  const painel = r.status === 'concluido'
    ? `<section class="card panel rt-fim"><b>${mon ? `Média: ${um1(media ?? 0)} ${esc(r.unidade || '')}` : `${feitos.length} amostras coletadas`}</b><small>${mon ? `${feitos.length} pontos • ${r.nivelAcao ? `nível de ação ${esc(String(r.nivelAcao))} • ${feitos.filter(p => Number(p.valor) >= Number(r.nivelAcao)).length} pontos no nível ou acima` : 'sem nível de ação informado'}` : `Profundidade ${esc(r.profundidade || '—')}`} • concluído em ${fmtDate(r.concluidoEm || r.date)}</small>
       ${mon ? '<div class="rt-leg"><span><i style="background:#24a672"></i>abaixo da metade do nível</span><span><i style="background:#f2c94c"></i>perto do nível</span><span><i style="background:#eb5757"></i>no nível ou acima</span></div>' : ''}</section>`
    : prox ? `<section class="card panel rt-prox"><div><b>Próximo: ponto ${prox.n}${mon ? '' : ` (${rtEtiqueta(r, prox)})`}</b><small>${feitos.length} de ${r.pontos.length} feitos</small></div>
        <div class="btn-row">${btn('🧭 Ir até o ponto ' + prox.n, 'rt-ir', r.id)}${btn((mon ? '✍ Lançar ponto ' : '✓ Coletei o ponto ') + prox.n, 'rt-lancar', r.id, 'secondary')}${btn('Pular', 'rt-pular', r.id, 'secondary')}</div></section>`
    : `<section class="card panel rt-prox"><b>Todos os pontos feitos</b><div class="btn-row">${btn('Concluir roteiro', 'rt-concluir', r.id)}</div></section>`;
  const linhas = r.pontos.map(p => `<tr><td><b>${p.n}</b></td>${mon ? '' : `<td>${rtEtiqueta(r, p)}</td>`}<td>${p.feito ? (mon ? `<b>${num(p.valor ?? 0, 0)}</b> ${esc(r.unidade || '')}` : '✓ coletada') : p.pulado ? 'pulado' : '—'}</td><td>${esc(p.nota || '')}</td><td>${p.feito || p.pulado ? mini('Refazer', 'rt-refazer', r.id + '|' + p.n) : ''}</td></tr>`).join('');
  return head(`${mon ? '🐛' : '🧪'} ${RT_TIPOS[r.tipo].nome}`, `${esc(f?.name || '')} • ${mon ? esc(r.alvo || '') + ' • ' : ''}${r.pontos.length} pontos • 1 a cada ${um1(r.haPorPonto)} ha • ${fmtDate(r.date)}`,
    btn('← Mapa', 'nav', 'mapatalhoes', 'secondary') + btn(tm.watch != null ? '■ Parar localização' : '📍 Onde estou', 'tm-eu', '', 'secondary') + btn('PDF', 'rt-pdf', r.id, 'secondary') + btn('Enviar PDF', 'rt-pdf-enviar', r.id, 'secondary') + btn('Excluir', 'rt-del', r.id, 'secondary del')) +
    painel + `<section class="card tm-caixa"><div class="tm-mapa" id="tmMapa" aria-label="Mapa do roteiro"></div>${tmAvisoSemImagem}</section>
    <div class="section-title"><h3>Pontos</h3></div><section class="card panel"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Nº</th>${mon ? '' : '<th>Etiqueta</th>'}<th>${mon ? 'Encontrado' : 'Amostra'}</th><th>Obs.</th><th></th></tr></thead><tbody>${linhas}</tbody></table></div>
    ${mon ? '' : '<p class="nota">Escreva a etiqueta no saco de cada ponto. Quando o laudo chegar, lance a análise de solo e escolha o ponto da grade (em mais opções).</p>'}</section>`;
};
VIEWS.roteiro.after = () => {
  const el = $('#tmMapa'), r = find('roteiros', parseRoute().arg); if (!el || !r) return;
  carregarLeaflet().then(() => {
    if (!document.body.contains(el)) return;
    const L = window.L, mapa = tmNovoMapa(el), f = find('fields', r.fieldId), prox = rtProximo(r);
    if (f?.contorno?.pontos?.length > 2) L.polygon(f.contorno.pontos, {color: '#ffffff', weight: 2, fillOpacity: 0.08, interactive: false}).addTo(mapa);
    L.polyline(r.pontos.map(p => [p.lat, p.lon]), {color: '#ffffff', weight: 1.5, opacity: .55, dashArray: '4 6', interactive: false}).addTo(mapa);
    r.pontos.forEach(p => {
      const cor = rtCor(r, p), eProx = prox && p.n === prox.n && r.status !== 'concluido';
      L.marker([p.lat, p.lon], {icon: L.divIcon({className: 'rt-mk', html: `<span style="background:${cor};${cor === '#ffffff' ? 'color:#14202b' : 'color:#fff'}"${eProx ? ' class="prox"' : ''}>${p.n}</span>`, iconSize: [28, 28], iconAnchor: [14, 14]}), keyboard: false})
        .on('click', () => rtLancar(r.id, p.n)).addTo(mapa);
    });
    tmEnquadrar(mapa, [f?.contorno?.pontos || r.pontos.map(p => [p.lat, p.lon])]);
    setTimeout(() => { if (tm.mapa === mapa) mapa.invalidateSize(); }, 50);
  }).catch(() => { el.innerHTML = '<p class="viz-vazio">Não foi possível abrir o mapa.</p>'; });
};
TITLES.roteiro = 'Roteiro';

// ---------- Lançar o ponto ----------
function rtLancar(id, n) {
  const r = find('roteiros', id); if (!r) return;
  const p = r.pontos.find(x => x.n === Number(n)) || rtProximo(r); if (!p) return;
  const u = tm.ultima, dist = u ? ptDistRumo(u, p).d : null, mon = r.tipo === 'monitoramento';
  openForm({title: mon ? `Ponto ${p.n} — ${r.alvo || ''}` : `Amostra ${rtEtiqueta(r, p)}`,
    sub: dist != null ? (dist > 30 ? `⚠ Você está a ${ptDistTxt(dist)} do ponto ${p.n}. Dá para lançar mesmo assim.` : `Você está no ponto ${p.n} (${ptDistTxt(dist)}).`) : 'Sem a sua posição agora (ligue o 📍 Onde estou para conferir).',
    values: {valor: p.valor ?? '', nota: p.nota || ''},
    fields: [...(mon ? [{k: 'valor', label: `Encontrado (${r.unidade || 'quantidade'})`, type: 'number', min: 0, required: true, full: true}] : []),
      {k: 'nota', label: 'Observação', placeholder: mon ? 'Ex.: ninfas, bordadura' : 'Ex.: solo úmido, perto da curva de nível'}],
    submit: mon ? 'Salvar ponto' : 'Coletei',
    onSubmit: v => {
      const pts = r.pontos.map(x => x.n !== p.n ? x : {...x, ...v, ...(mon ? {valor: Number(v.valor)} : {}), feito: true, pulado: false, em: new Date().toISOString(), ...(u ? {latReal: +u.lat.toFixed(7), lonReal: +u.lon.toFixed(7), prec: u.prec} : {})});
      upsert('roteiros', {...r, pontos: pts});
      const prox = rtProximo({...r, pontos: pts});
      if (tm.alvo && prox) setTimeout(() => ptIniciarNav(tm.mapa, {lat: prox.lat, lon: prox.lon, nome: `Ponto ${prox.n}`}), 50); // segue para o próximo
      else if (tm.alvo && !prox && typeof ptNavFim === 'function') setTimeout(ptNavFim, 50);
      showToast(prox ? `Ponto ${p.n} salvo. Próximo: ponto ${prox.n}` : 'Todos os pontos feitos: toque em Concluir roteiro');
    }});
}
// Chegou perto do próximo ponto (com o GPS ligado): avisa uma vez
function rtAoMover() {
  if (parseRoute().name !== 'roteiro' || !tm.ultima) return;
  const r = find('roteiros', parseRoute().arg), p = r && r.status !== 'concluido' && rtProximo(r); if (!p) return;
  const d = ptDistRumo(tm.ultima, p).d;
  if (d <= Math.max(10, Math.min(tm.ultima.prec || 0, 20)) && rtAoMover.avisado !== r.id + p.n) {
    rtAoMover.avisado = r.id + p.n; try { navigator.vibrate?.(250); } catch { /* sem vibração */ }
    showToast(`Você chegou no ponto ${p.n}: toque em ${r.tipo === 'monitoramento' ? 'Lançar' : 'Coletei'}`);
  }
}
function rtConcluir(id) {
  const r = find('roteiros', id); if (!r) return;
  const feitos = rtFeitos(r); if (!feitos.length) { showToast('Nenhum ponto lançado ainda', true); return; }
  let monId = r.monitoramentoId || '';
  if (r.tipo === 'monitoramento') {
    const media = feitos.reduce((s, p) => s + (Number(p.valor) || 0), 0) / feitos.length;
    monId = monId || uid();
    upsert('monitoramentos', {...(find('monitoramentos', monId) || {}), id: monId, fieldId: r.fieldId, date: r.date, tipo: r.tipoPraga || 'Praga', alvo: r.alvo, estadio: r.estadio || '', valor: Math.round(media * 100) / 100,
      unidade: r.unidade, pontos: feitos.length, nivelAcao: r.nivelAcao ?? '', responsavel: (typeof nv !== 'undefined' && nv?.nomes?.[r.por]) || '', notes: `Roteiro com GPS: ${feitos.length} pontos (1 a cada ${um1(r.haPorPonto)} ha).`, roteiroId: r.id});
  }
  upsert('roteiros', {...r, status: 'concluido', concluidoEm: today(), monitoramentoId: monId});
  if (tm.alvo && typeof ptNavFim === 'function') ptNavFim();
  render(); showToast(r.tipo === 'monitoramento' ? 'Roteiro concluído: entrou no monitoramento do talhão' : 'Grade concluída');
}

// ---------- Lista (no mapa dos talhões) ----------
function rtSecao() {
  const abertos = rtTodos().filter(r => r.status !== 'concluido'), fim = rtTodos().filter(r => r.status === 'concluido').sort(byDateDesc).slice(0, 10);
  const linha = r => `<div class="list-row"><div><strong>${r.tipo === 'monitoramento' ? '🐛' : '🧪'} ${esc(fieldName(r.fieldId))} — ${r.tipo === 'monitoramento' ? esc(r.alvo || '') : 'solo'}</strong><small>${fmtDate(r.date)} • ${rtFeitos(r).length} de ${r.pontos.length} pontos${r.status === 'concluido' ? ' • concluído' : ''}</small></div><div class="row-actions">${btn(r.status === 'concluido' ? 'Ver' : 'Continuar', 'nav', 'roteiro/' + r.id, r.status === 'concluido' ? 'secondary' : 'primary')}</div></div>`;
  return `<div class="section-title"><h3>Roteiros e rastro</h3></div>
    <section class="card panel rt-novos"><div class="btn-row">${btn('🐛 Monitoramento com roteiro', 'rt-novo', 'monitoramento', 'secondary')}${btn('🧪 Amostra de solo em grade', 'rt-novo', 'solo', 'secondary')}${btn(typeof rs !== 'undefined' && rs ? '■ Parar rastro' : '🚜 Gravar rastro da operação', 'rs-gravar', '', 'secondary')}</div>
    ${abertos.length || fim.length ? `<div class="list">${[...abertos, ...fim].map(linha).join('')}</div>` : '<p class="nota">O app marca os pontos dentro do talhão e leva você de um em um, sem internet.</p>'}</section>`;
}

Object.assign(ACTIONS, {
  'rt-novo': tipo => rtNovoForm(tipo || 'monitoramento'),
  'rt-ir': id => { const r = find('roteiros', id), p = r && rtProximo(r); if (p && tm.mapa) ptIniciarNav(tm.mapa, {lat: p.lat, lon: p.lon, nome: `Ponto ${p.n}`}); },
  'rt-lancar': id => { const r = find('roteiros', id), p = r && rtProximo(r); if (p) rtLancar(id, p.n); },
  'rt-pular': id => { const r = find('roteiros', id), p = r && rtProximo(r); if (!p) return; const pts = r.pontos.map(x => x.n === p.n ? {...x, pulado: true} : x); upsert('roteiros', {...r, pontos: pts}); const prox = rtProximo({...r, pontos: pts}); if (tm.alvo && prox) setTimeout(() => ptIniciarNav(tm.mapa, {lat: prox.lat, lon: prox.lon, nome: `Ponto ${prox.n}`}), 50); render(); },
  'rt-refazer': ref => { const [id, n] = String(ref).split('|'); const r = find('roteiros', id); if (r) rtLancar(id, n); },
  'rt-concluir': id => rtConcluir(id),
  'rt-del': id => confirmDialog('Excluir este roteiro? (o monitoramento já lançado continua)', () => { remove('roteiros', id); go('mapatalhoes'); }),
});

if (typeof TM_OUVINTES !== 'undefined') TM_OUVINTES.push(rtAoMover);

// ---------- PDF do roteiro (mapa da infestação ou grade de solo) ----------
/** Desenha o talhão e os pontos num quadro (para o PDF). Fundo: a foto guardada da fazenda (Sentinel-2), se cobrir. */
async function rtMapaImagem(r, W = 1400, H = 900) {
  const f = find('fields', r.fieldId), ct = f?.contorno?.pontos?.length > 2 ? f.contorno.pontos : [], todos = [...ct, ...r.pontos.map(p => [p.lat, p.lon])];
  const la = todos.map(p => p[0]), lo = todos.map(p => p[1]), lat0 = (Math.min(...la) + Math.max(...la)) / 2, k = Math.cos(lat0 * Math.PI / 180);
  let s = Math.min(...la), n = Math.max(...la), o = Math.min(...lo), l = Math.max(...lo);
  const mLa = (n - s) * .12 || .002, mLo = (l - o) * .12 || .002; s -= mLa; n += mLa; o -= mLo; l += mLo;
  // mesma escala nos dois eixos (metros)
  const larM = (l - o) * k, altM = n - s, esc = Math.min(W / larM, H / altM), dx = (W - larM * esc) / 2, dy = (H - altM * esc) / 2;
  const X = lon => dx + (lon - o) * k * esc, Y = lat => H - dy - (lat - s) * esc;
  const cv = Object.assign(document.createElement('canvas'), {width: W, height: H}), c = cv.getContext('2d');
  c.fillStyle = '#dfe7dc'; c.fillRect(0, 0, W, H);
  // Fundo de satélite guardado no celular (mapa sem internet)
  try {
    const info = typeof tmOffInfo === 'function' ? tmOffInfo() : null, cache = info && globalThis.caches ? await caches.open(TM_OFF_CACHE) : null, resp = cache && await cache.match(TM_OFF_ARQ);
    if (resp) {
      const img = await createImageBitmap(await resp.blob()), [io, is, il, in_] = info.caixa;
      c.drawImage(img, X(io), Y(in_), X(il) - X(io), Y(is) - Y(in_));
    }
  } catch { /* sem fundo */ }
  if (ct.length) {
    c.beginPath(); ct.forEach(([a, b], i) => i ? c.lineTo(X(b), Y(a)) : c.moveTo(X(b), Y(a))); c.closePath();
    c.fillStyle = 'rgba(255,255,255,.12)'; c.fill(); c.lineWidth = 5; c.strokeStyle = '#ffffff'; c.stroke(); c.lineWidth = 2; c.strokeStyle = '#1d2a36'; c.stroke();
  }
  c.setLineDash([8, 10]); c.lineWidth = 2; c.strokeStyle = 'rgba(29,42,54,.55)'; c.beginPath(); r.pontos.forEach((p, i) => i ? c.lineTo(X(p.lon), Y(p.lat)) : c.moveTo(X(p.lon), Y(p.lat))); c.stroke(); c.setLineDash([]);
  const mon = r.tipo === 'monitoramento';
  r.pontos.forEach(p => {
    const x = X(p.lon), y = Y(p.lat), cor = rtCor(r, p);
    c.beginPath(); c.arc(x, y, 20, 0, 2 * Math.PI); c.fillStyle = cor; c.fill(); c.lineWidth = 3; c.strokeStyle = '#14202b'; c.stroke();
    c.fillStyle = cor === '#ffffff' || cor === '#f2c94c' ? '#14202b' : '#ffffff'; c.font = 'bold 20px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(String(p.n), x, y + 1);
    const rot = mon ? (p.feito ? num(p.valor, 0) : '') : rtEtiqueta(r, p);
    if (rot) { c.font = 'bold 17px sans-serif'; c.lineWidth = 4; c.strokeStyle = 'rgba(255,255,255,.9)'; c.strokeText(rot, x, y + 36); c.fillStyle = '#14202b'; c.fillText(rot, x, y + 36); }
  });
  // Norte e escala
  c.fillStyle = 'rgba(255,255,255,.88)'; c.fillRect(W - 78, 18, 58, 74); c.fillStyle = '#14202b'; c.beginPath(); c.moveTo(W - 49, 28); c.lineTo(W - 62, 66); c.lineTo(W - 49, 58); c.lineTo(W - 36, 66); c.closePath(); c.fill();
  c.font = 'bold 18px sans-serif'; c.textAlign = 'center'; c.fillText('N', W - 49, 84);
  const pxM = esc / 111320, metros = [50, 100, 200, 250, 500, 1000, 2000].find(m => m * pxM >= W * .12) || 2000, px = metros * pxM; // esc é por grau
  c.fillStyle = 'rgba(255,255,255,.88)'; c.fillRect(18, H - 58, px + 24, 40); c.fillStyle = '#14202b'; c.fillRect(30, H - 32, px, 6);
  c.font = '16px sans-serif'; c.textAlign = 'left'; c.fillText(metros >= 1000 ? `${metros / 1000} km` : `${metros} m`, 30, H - 42);
  return {src: cv.toDataURL('image/jpeg', .9), w: W, h: H};
}
async function rtPdf(id, enviar = false) {
  const r = find('roteiros', id); if (!r) return;
  if (!window.jspdf?.jsPDF || typeof pdfMercaPlant !== 'function') return showToast('Gerador de PDF não carregou. Atualize a página.', true);
  const f = find('fields', r.fieldId), mon = r.tipo === 'monitoramento', feitos = rtFeitos(r);
  const media = feitos.length ? feitos.reduce((s, p) => s + (Number(p.valor) || 0), 0) / feitos.length : 0, nivel = Number(r.nivelAcao);
  const titulo = mon ? 'Monitoramento com roteiro' : 'Amostra de solo em grade', linha2 = `${f?.name || ''}${mon ? ' - ' + (r.alvo || '') : ''} - ${fmtDate(r.date)}`;
  const P = pdfMercaPlant({titulo, linha2, continuacao: `${titulo} - ${f?.name || ''}`});
  P.secao('Resumo');
  P.cartoes(mon ? [['Média', `${um1(media)}`, r.unidade || ''], ['Pontos', `${feitos.length} de ${r.pontos.length}`, `1 a cada ${um1(r.haPorPonto)} ha`],
    ['Nível de ação', nivel > 0 ? um1(nivel) : '-', nivel > 0 ? `${feitos.filter(p => Number(p.valor) >= nivel).length} pontos no nível ou acima` : 'não informado', nivel > 0 && media >= nivel ? [205, 64, 64] : undefined]]
    : [['Pontos', String(r.pontos.length), `1 a cada ${um1(r.haPorPonto)} ha`], ['Coletadas', `${feitos.length} de ${r.pontos.length}`, ''], ['Profundidade', r.profundidade || '-', f?.contorno?.areaHa ? `${um1(f.contorno.areaHa)} ha no talhão` : '']]);
  P.secao(mon ? 'Mapa da infestação' : 'Mapa da grade', f?.crop ? `${f.name} - ${f.crop}` : f?.name || '');
  P.figura(await rtMapaImagem(r), mon ? 'Verde: abaixo da metade do nível de ação. Amarelo: perto do nível. Vermelho: no nível ou acima. Branco: não lançado. Número embaixo: o que foi encontrado.' : 'Etiqueta de cada ponto (escreva no saco da amostra).');
  P.secao('Pontos');
  const conferido = p => p.latReal != null ? (ptDistRumo({lat: p.latReal, lon: p.lonReal}, p).d <= 30 ? 'sim' : `a ${Math.round(ptDistRumo({lat: p.latReal, lon: p.lonReal}, p).d)} m`) : '-';
  P.tabela(mon ? [{t: 'Nº', w: .7}, {t: 'Encontrado', w: 1.6, dir: true, negrito: true}, {t: 'Hora', w: 1.1}, {t: 'No ponto (GPS)', w: 1.4}, {t: 'Observação', w: 3.4}]
    : [{t: 'Etiqueta', w: 1.4, negrito: true}, {t: 'Latitude', w: 1.5}, {t: 'Longitude', w: 1.5}, {t: 'Coletada', w: 1.1}, {t: 'Observação', w: 2.8}],
    r.pontos.map(p => mon ? [String(p.n), p.feito ? `${num(p.valor, 0)} ${r.unidade || ''}` : p.pulado ? 'pulado' : '-', p.em ? new Date(p.em).toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit'}) : '-', conferido(p), p.nota || '']
      : [rtEtiqueta(r, p), p.lat.toFixed(6), p.lon.toFixed(6), p.feito ? 'sim' : p.pulado ? 'pulado' : '-', p.nota || '']));
  P.nota(mon ? `Pontos sorteados pelo app dentro do contorno do talhão (1 a cada ${um1(r.haPorPonto)} ha, em zigue-zague) e visitados com o GPS. "No ponto (GPS)": se quem lançou estava a até 30 m do ponto. O nível de ação é o informado pela recomendação técnica.`
    : `Grade de pontos gerada pelo app dentro do contorno do talhão (1 a cada ${um1(r.haPorPonto)} ha). Coordenadas em graus decimais (WGS 84).`);
  if (typeof assinaturasPadrao === 'function') P.assinaturas(assinaturasPadrao());
  entregarPdf(P.finalizar(), `mercaplant-${mon ? 'monitoramento' : 'grade-solo'}-${(f?.name || 'talhao').replace(/\W+/g, '-').toLowerCase()}-${r.date}.pdf`, enviar,
    mon ? `${titulo} - ${f?.name || ''} - ${r.alvo || ''}: média ${um1(media)} ${r.unidade || ''} em ${feitos.length} pontos` : `${titulo} - ${f?.name || ''}: ${r.pontos.length} pontos`);
}
Object.assign(ACTIONS, {'rt-pdf': id => rtPdf(id), 'rt-pdf-enviar': id => rtPdf(id, true)});
