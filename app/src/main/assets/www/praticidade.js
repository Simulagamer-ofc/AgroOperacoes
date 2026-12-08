/* Praticidade (1.2.29-beta17): menos rolagem, menos digitação e um só caminho para cada coisa.
   • Telas longas (Clima, Estoque, Talhão): os blocos de consulta ficam recolhidos, com o título e o número principal;
     o que a pessoa abrir fica aberto da próxima vez (neste aparelho).
   • Botão “+” some ao rolar para baixo e volta ao rolar para cima: não cobre os botões da tela.
   • Tabelas largas no celular (Aplicações, Comparativo, Lotes, Pragas) viram cartões, sem rolar para o lado.
   • Entrada por nota: um só botão no Estoque e em Compras (SEFAZ ou arquivo XML; com pedido aberto, recebe pelo pedido).
   • Colheita: cultura e safra vêm do talhão escolhido.
   • Monitoramento: lista das pragas, doenças e plantas daninhas mais comuns das culturas da fazenda, com a unidade usual;
     estádio provável do talhão como sugestão. */

// ---------------- Blocos recolhíveis ----------------
const RC_CHAVE = 'agro-recolher';
const rcLer = () => { try { return JSON.parse(safeStorage.get(RC_CHAVE) || '{}') || {}; } catch { return {}; } };
const rcGuardar = (k, aberto) => { const e = rcLer(); e[k] = aberto; safeStorage.set(RC_CHAVE, JSON.stringify(e)); };
const rcTexto = el => (el?.textContent || '').replace(/\s+/g, ' ').trim();
// Número principal do bloco (o que aparece ao lado do título quando recolhido)
const rcResumo = {
  agua: el => rcTexto(el.querySelector('.value, .tec-agua-nivel, b')),
  solo: el => rcTexto(el.querySelector('.lote-nums b, .value')) && `${rcTexto(el.querySelector('.lote-nums b, .value'))} a 6 cm`,
  chuva: el => { const b = el.querySelectorAll('.lote-nums b, .value'); return b.length ? `7 dias: ${rcTexto(b[0])}` : ''; },
  detalhes: el => rcTexto(el.querySelector('.cd-dest-sub, .cd-sub, small')).slice(0, 48),
  atencao: el => { const n = el.querySelectorAll('.nx-barra, .es-barra, [data-item], li').length; return n ? `${n} ${n === 1 ? 'item' : 'itens'}` : ''; },
  movs: () => 'últimos 30 dias',
  ultmovs: (el, extra) => { const n = extra?.querySelectorAll('.list-item, li, article, .item').length || 0; return n ? `${n}` : ''; },
  linha: () => 'operações, aplicações e chuva no tempo',
  contorno: el => (rcTexto(el).match(/[\d.,]+ ha[^•]*/) || [''])[0].trim().slice(0, 40)
};
const RC_REGRAS = {
  clima: [['.tec-agua', 'agua', 'Água no solo'], ['#stCard', 'solo', 'Temperatura do solo'], ['.cd-chuva-card', 'chuva', 'Chuva registrada'],
    ['.cd-detalhes', 'detalhes', 'Detalhes do dia'], ['.clima-mapa-largo', 'mapa', 'Mapa do tempo — radar, raios e nuvens']],
  estoque: [['.nx-estoque-painel', 'atencao', 'Estoque × mínimo (gráfico)'], ['.es-movs', 'movs', 'Entradas e saídas (gráfico)'], ['ultmovs', 'ultmovs', 'Últimas movimentações']],
  talhao: [['.tl-card', 'linha', 'Linha do tempo da safra'], ['.ctn-resumo', 'contorno', 'Contorno medido por GPS']]
};
function rcEmbrulhar(el, extra, tela, chave, titulo) {
  if (!el || el.closest('details.rc-secao')) return;
  const k = `${tela}.${chave}`, aberto = rcLer()[k] === true;
  let resumo = ''; try { resumo = rcResumo[chave]?.(el, extra) || ''; } catch { resumo = ''; }
  const d = document.createElement('details'); d.className = 'rc-secao'; d.dataset.rc = k; if (aberto) d.open = true;
  d.innerHTML = `<summary class="rc-cab"><span class="rc-tit">${esc(titulo)}</span>${resumo ? `<span class="rc-res">${esc(resumo)}</span>` : ''}<span class="rc-seta" aria-hidden="true"></span></summary>`;
  el.before(d); d.append(el); if (extra) d.append(extra);
  if (extra?.classList.contains('section-title')) extra.hidden = true; // o título já está no cabeçalho do bloco
  d.addEventListener('toggle', () => { rcGuardar(k, d.open); if (d.open) setTimeout(() => dispatchEvent(new Event('resize')), 30); });
}
function rcAplicar() {
  const view = document.getElementById('view'); if (!view) return;
  const {name} = parseRoute(), tela = name === 'talhao' ? 'talhao' : name, regras = RC_REGRAS[tela]; if (!regras) return;
  regras.forEach(([sel, chave, titulo]) => {
    if (sel === 'ultmovs') { const t = $$('.section-title', view).find(x => /Últimas movimentações/.test(x.textContent)); if (t?.nextElementSibling) rcEmbrulhar(t.nextElementSibling, t, tela, chave, titulo); return; }
    rcEmbrulhar(view.querySelector(sel), null, tela, chave, titulo);
  });
}

// ---------------- Tabelas largas viram cartões no celular ----------------
const TC_TELAS = ['aplicacoes', 'comparativo', 'lotes', 'pragas'];
function tcAplicar() {
  const {name} = parseRoute(); if (!TC_TELAS.includes(name)) return;
  $$('#view table.tbl', document).forEach(t => {
    const ths = $$('thead th', t); if (!ths.length || t.tFoot) return;
    const rot = ths.map(th => rcTexto(th));
    t.classList.add('tbl-cartoes');
    $$('tbody tr', t).forEach(tr => [...tr.children].forEach((td, i) => { if (rot[i] && !td.dataset.label) td.dataset.label = rot[i]; }));
  });
}

// ---------------- Depois de cada tela ----------------
const renderSemPratico = render;
render = function (...a) {
  const r = renderSemPratico.apply(this, a);
  try { rcAplicar(); tcAplicar(); } catch (e) { console.warn(e); }
  document.getElementById('fabBtn')?.classList.remove('fab-escondido'); fabY = scrollY;
  return r;
};

// ---------------- Botão “+”: some ao rolar para baixo, volta ao rolar para cima ----------------
let fabY = 0;
addEventListener('scroll', () => {
  const f = document.getElementById('fabBtn'), y = scrollY; if (!f) return;
  if (y > fabY + 6 && y > 60) f.classList.add('fab-escondido');
  else if (y < fabY - 6 || y <= 60) f.classList.remove('fab-escondido');
  fabY = y;
}, {passive: true});

// ---------------- Entrada por nota (um só botão) ----------------
function btnEntradaNota() {
  const sef = typeof sfPode === 'function' && sfPode();
  if (sef && typeof sfAtualizarFundo === 'function') sfAtualizarFundo();
  const n = sef && typeof sfProntas === 'function' ? sfProntas().length : 0;
  return btn(`📄 Entrada por nota${n ? ` (${n})` : ''}`, 'nota-entrada', '', n ? 'primary' : 'secondary');
}
function notaArquivoXml() {
  const inp = Object.assign(document.createElement('input'), {type: 'file', accept: '.xml,text/xml,application/xml'});
  inp.onchange = async () => {
    const f = inp.files?.[0]; if (!f) return;
    let nf; try { nf = lerXmlNfe(await f.text()); if (!nf.itens.length) throw new Error('Nota sem itens'); } catch (e) { showToast('Não foi possível ler a nota: ' + (e.message || e), true); return; }
    notaDestino(nf);
  };
  inp.click();
}
// Nota com itens de pedidos de compra abertos: recebe pelos pedidos (baixa o que falta em cada um); senão, entrada direta no estoque
function notaDestino(nf) {
  const doEstoque = () => { nfeLida = nf; go('nfe'); };
  const casados = typeof cprCasarNota === 'function' && typeof cprDecide === 'function' && cprDecide() ? cprCasarNota(nf).filter(l => l.cands.length).length : 0;
  if (!casados) return doEstoque();
  dialog.innerHTML = `<h3>Entrada por nota${nf.numero ? ' nº ' + esc(nf.numero) : ''}</h3>
    <p class="sub">${esc(nf.emitente || 'Fornecedor')} • ${casados} de ${nf.itens.length} ${nf.itens.length === 1 ? 'item é' : 'itens são'} de pedidos de compra abertos.</p>
    <div class="nota-opcoes"><button type="button" class="nota-op primary" data-op="pedido"><b>Receber pelos pedidos</b><small>confere cada item com o pedido e dá baixa no que faltava</small></button>
    <button type="button" class="nota-op" data-op="estoque"><b>Só dar entrada no estoque</b><small>sem ligar aos pedidos</small></button></div>
    <div class="actions"><button class="secondary" data-close>Cancelar</button></div>`;
  $('[data-close]', dialog).onclick = closeModal;
  $('[data-op=pedido]', dialog).onclick = () => { closeModal(); cprReceberNota(nf); };
  $('[data-op=estoque]', dialog).onclick = () => { closeModal(); doEstoque(); };
  modal.classList.add('open');
}
ACTIONS['nota-entrada'] = () => {
  const sef = typeof sfPode === 'function' && sfPode();
  if (!sef) return notaArquivoXml();
  const n = typeof sfProntas === 'function' ? sfProntas().length : 0;
  dialog.innerHTML = `<h3>Entrada por nota</h3><p class="sub">De onde vem a nota?</p>
    <div class="nota-opcoes"><button type="button" class="nota-op${n ? ' primary' : ''}" data-op="sefaz"><b>🧾 Notas da SEFAZ${n ? ` (${n} para conferir)` : ''}</b><small>as notas emitidas para o CNPJ ou CPF da fazenda</small></button>
    <button type="button" class="nota-op" data-op="xml"><b>📄 Arquivo XML da nota</b><small>o arquivo que o fornecedor mandou</small></button></div>
    <div class="actions"><button class="secondary" data-close>Cancelar</button></div>`;
  $('[data-close]', dialog).onclick = closeModal;
  $('[data-op=sefaz]', dialog).onclick = () => { closeModal(); go('notassefaz'); };
  $('[data-op=xml]', dialog).onclick = () => { closeModal(); notaArquivoXml(); };
  modal.classList.add('open');
};

// ---------------- Colheita: cultura e safra do talhão escolhido ----------------
document.addEventListener('change', e => {
  if (e.target?.id !== 'f_fieldId' || !/colheita/i.test(dialog.querySelector('h3')?.textContent || '')) return;
  const f = find('fields', e.target.value); if (!f) return;
  const troca = (id, novo, de) => { const i = $(`#${id}`, dialog); if (!i || !novo) return; const atual = normSug(i.value); if (!atual || db.fields.some(x => normSug(x[de]) === atual)) i.value = novo; };
  troca('f_cultura', f.crop, 'crop'); troca('f_season', f.season, 'season');
});

// ---------------- Monitoramento: lista base das culturas da fazenda ----------------
// Nomes e unidades de amostragem usuais (não é recomendação de controle: o nível de ação continua sendo o da recomendação técnica)
const MIP_BASE = {
  soja: [['Percevejo-marrom', 'Praga', 'percevejos/pano'], ['Percevejo-verde-pequeno', 'Praga', 'percevejos/pano'], ['Percevejo-barriga-verde', 'Praga', 'percevejos/pano'],
    ['Lagarta-da-soja', 'Praga', 'lagartas/pano'], ['Lagarta-falsa-medideira', 'Praga', 'lagartas/pano'], ['Helicoverpa', 'Praga', 'lagartas/pano'], ['Desfolha', 'Praga', '% desfolha'],
    ['Mosca-branca', 'Praga', 'adultos/folíolo'], ['Ferrugem-asiática', 'Doença', '% severidade'], ['Mancha-alvo', 'Doença', '% severidade'], ['Oídio', 'Doença', '% severidade'],
    ['Antracnose', 'Doença', '% plantas com sintoma'], ['Buva', 'Planta daninha', 'plantas/m²'], ['Capim-amargoso', 'Planta daninha', 'plantas/m²']],
  milho: [['Lagarta-do-cartucho', 'Praga', '% plantas atacadas'], ['Cigarrinha-do-milho', 'Praga', 'insetos/planta'], ['Percevejo-barriga-verde', 'Praga', 'percevejos/m²'],
    ['Pulgão-do-milho', 'Praga', '% plantas com colônia'], ['Mancha-branca', 'Doença', '% severidade'], ['Cercosporiose', 'Doença', '% severidade'], ['Ferrugem-polissora', 'Doença', '% severidade'],
    ['Enfezamento', 'Doença', '% plantas com sintoma'], ['Buva', 'Planta daninha', 'plantas/m²'], ['Capim-amargoso', 'Planta daninha', 'plantas/m²']],
  trigo: [['Pulgão', 'Praga', '% afilhos com pulgão'], ['Lagarta-do-trigo', 'Praga', 'lagartas/m²'], ['Ferrugem-da-folha', 'Doença', '% severidade'], ['Oídio', 'Doença', '% severidade'],
    ['Mancha-amarela', 'Doença', '% severidade'], ['Giberela', 'Doença', '% espigas com sintoma'], ['Brusone', 'Doença', '% espigas com sintoma'], ['Azevém', 'Planta daninha', 'plantas/m²']]
};
const MIP_UNIDADES = ['percevejos/pano', 'lagartas/pano', '% desfolha', '% plantas atacadas', 'insetos/planta', '% severidade', '% incidência', '% plantas com sintoma', 'plantas/m²'];
const mipCulturaDe = f => { const c = normSug(f?.crop); return c.includes('soja') ? 'soja' : c.includes('milho') ? 'milho' : c.includes('trigo') ? 'trigo' : ''; };
function mipBase(fieldId) {
  const f = fieldId && find('fields', fieldId), so = mipCulturaDe(f);
  const culturas = so ? [so] : [...new Set(db.fields.map(mipCulturaDe).filter(Boolean))];
  return (culturas.length ? culturas : Object.keys(MIP_BASE)).flatMap(c => MIP_BASE[c]);
}
const mipAchar = (nome, fieldId) => { const n = normSug(nome); return n ? [...mipBase(fieldId), ...Object.values(MIP_BASE).flat()].find(x => normSug(x[0]) === n) : null; };
FORM_PRE.push(cfg => {
  if (cfg.form !== 'mip') return;
  const somar = (k, extra) => { const f = (cfg.fields || []).find(x => x.k === k); if (!f) return; const antes = f.sugestoes;
    f.sugestoes = () => [...(typeof antes === 'function' ? antes() : antes || []), ...extra()]; };
  somar('alvo', () => mipBase(cfg.values.fieldId).map(x => x[0]));
  somar('unidade', () => MIP_UNIDADES);
});
FORM_POS.push((cfg, form) => {
  if (cfg.form !== 'mip' || !form.elements.alvo) return;
  // Praga da lista base sem histórico na fazenda: tipo e unidade usuais (o histórico da fazenda vem antes, pelo agil.js)
  form.elements.alvo.addEventListener('change', () => setTimeout(() => {
    const b = mipAchar(form.elements.alvo.value, form.elements.fieldId?.value); if (!b) return;
    if (form.elements.tipo && !db.monitoramentos.some(m => normSug(m.alvo) === normSug(b[0]))) agSet(form, 'tipo', b[1]);
    if (form.elements.unidade && !form.elements.unidade.value) { form.elements.unidade.value = b[2]; agDica(form, 'alvo', `Unidade usual de amostragem: <b>${esc(b[2])}</b>. Troque se a sua for outra.`); }
  }, 0));
  // Estádio provável do talhão como sugestão (quem vê a lavoura confirma)
  const est = () => {
    const i = form.elements.estadio, f = find('fields', form.elements.fieldId?.value); if (!i) return;
    const r = f && typeof estadioTalhao === 'function' ? estadioTalhao(f) : null, cod = r?.observado?.estadio || r?.cod || '';
    i.placeholder = cod ? `Provável: ${cod} — confira` : 'Ex.: R5.1';
    let dl = document.getElementById('dl_estadio'); if (!dl) { dl = document.createElement('datalist'); dl.id = 'dl_estadio'; form.append(dl); i.setAttribute('list', 'dl_estadio'); }
    dl.innerHTML = cod ? `<option value="${esc(cod)}">` : '';
  };
  form.elements.fieldId?.addEventListener('change', () => setTimeout(est, 0)); est();
});
