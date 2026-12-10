/* Acabamento (1.2.29-beta18): ajustes da revisão crítica.
   • “+” com Chegou carga quando a fazenda tem unidade de grãos (e para a função da moega/secador).
   • Abastecimento sem máquina cadastrada: abre o cadastro da máquina (como monitoramento e colheita já faziam com o talhão).
   • Telas vazias sem fileiras de zeros: Compras e Financeiro mostram só o essencial até o primeiro lançamento.
   • Moega: o medidor de umidade fica recolhido (consulta), abaixo do que se usa todo dia.
   • Talhão: “Registrar operação” e “Últimas operações” (o mesmo nome do menu). */

// ---------- “+”: Chegou carga ----------
const acTemGraos = () => (db.romaneios || []).length > 0 || db.machines.some(m => /secador|moega|silo|armaz/i.test(m.type || ''))
  || (typeof nvTemTelaComum === 'function' && nvTemTelaComum('secagem'));
ATALHOS_REGISTRO.push(['gr-carga', 'graos', 'Chegou carga', 'graos']);
const acAbrirAtalhosBase = abrirAtalhos;
abrirAtalhos = function (...a) {
  const i = ATALHOS_REGISTRO.findIndex(x => x[0] === 'gr-carga'), item = i >= 0 && !acTemGraos() ? ATALHOS_REGISTRO.splice(i, 1)[0] : null;
  try { return acAbrirAtalhosBase.apply(this, a); } finally { if (item) ATALHOS_REGISTRO.splice(i, 0, item); }
};
// O “+” aparece para quem tem ao menos um atalho (a função da moega/secador agora tem o Chegou carga)
function acFabVisivel() {
  const f = document.getElementById('fabBtn'); if (!f) return;
  const pode = r => typeof nvPodeRota !== 'function' || nvPodeRota(r);
  const algum = ATALHOS_REGISTRO.some(([act, , , r]) => ACTIONS[act] && pode(r) && (act !== 'gr-carga' || acTemGraos()));
  f.style.display = algum ? '' : 'none';
}

// ---------- Abastecimento sem máquina ----------
const acAbastBase = abastecimentoForm;
abastecimentoForm = function (machineId) {
  const ativas = db.machines.filter(m => !isInactive(m) && usaCombustivel(m));
  if (!ativas.length) { showToast('Cadastre a máquina primeiro: o abastecimento é lançado nela.'); return machineForm(); }
  return acAbastBase.call(this, machineId);
};

// ---------- Depois de cada tela ----------
function acDepois() {
  const view = document.getElementById('view'); if (!view) return;
  const {name, arg} = parseRoute();
  // Compras sem nenhum pedido: sem os contadores e filtros zerados
  if (name === 'compras' && typeof CPR_COL !== 'undefined' && !(db[CPR_COL] || []).length) $$('.cpr-kpis, .cpr-filtros, .catm-busca', view).forEach(e => { e.style.display = 'none'; });
  // Financeiro sem nenhuma conta: sem os números zerados e os filtros
  if (name === 'financeiro' && !(db.contas || []).length) $$('.es-kpis, .fin-abas', view).forEach(e => { e.style.display = 'none'; });
  // Moega: medidor de umidade recolhido e abaixo da lista de cargas
  if (name === 'graos' && arg === 'moega' && typeof rcEmbrulhar === 'function') {
    const med = $$('section.card', view).find(s => /^Medidor de umidade/.test((s.querySelector('h3')?.textContent || '').trim()));
    if (med && !med.closest('.rc-secao')) { const resto = med.parentElement; rcEmbrulhar(med, null, 'graos', 'medidor', 'Medidor de umidade (conferência e Inmetro)'); resto.append(med.closest('.rc-secao')); }
  }
  // Talhão: mesmo nome do menu (Operações)
  if (name === 'talhao') {
    $$('.ini-tit', view).forEach(h => { if (h.textContent.trim() === 'Últimas atividades') h.textContent = 'Últimas operações'; });
    $$('[data-act="op-field"]', view).forEach(b => { for (const n of b.childNodes) if (n.nodeType === 3 && /Registrar atividade/.test(n.textContent)) n.textContent = n.textContent.replace('Registrar atividade', 'Registrar operação'); });
  }
  acFabVisivel();
}
const acRenderBase = render;
render = function (...a) { const r = acRenderBase.apply(this, a); try { acDepois(); } catch (e) { console.warn(e); } return r; };
