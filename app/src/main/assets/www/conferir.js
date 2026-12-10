/* Conferência de valores fora do comum (1.2.29-beta18).
   Antes de salvar, compara o valor com o histórico da própria fazenda (ou com um limite folgado, sem histórico).
   Não bloqueia: avisa uma vez e salva se a pessoa tocar em salvar de novo — pega erro de digitação (5.000 em vez de 500). */
const cfValor = v => v === '' || v == null ? null : Number(v);
const cfMaior = l => l.reduce((m, x) => Math.max(m, Number(x) || 0), 0);
const cfFmt = (v, d = 0) => num(v, d);
const cfTitulo = cfg => String(cfg.title || '');

FORM_CONFERIR.push((cfg, v) => {
  const id = cfg.values?.id;
  // Abastecimento: litros muito acima do maior abastecimento da máquina; preço por litro fora do comum
  if (cfg.form === 'abastecimento') {
    const l = cfValor(v.liters); if (!l) return '';
    const hist = db.fuel.filter(f => f.machineId === v.machineId && f.id !== id).map(f => f.liters), maior = cfMaior(hist), m = machineName(v.machineId);
    if (maior && l > maior * 2 && l - maior > 50) return `${cfFmt(l)} L é mais que o dobro do maior abastecimento de ${m} (${cfFmt(maior)} L).`;
    if (!maior && l > 1500) return `${cfFmt(l)} L num só abastecimento de ${m} é muito.`;
    const val = cfValor(v.value); if (val && (val / l > 15 || val / l < 2)) return `R$ ${cfFmt(val / l, 2)} por litro está fora do comum.`;
  }
  // Movimentar estoque (entrada): custo por unidade muito diferente do custo médio do item
  if (cfg.form === 'mov' && (v.kind || cfg.values?.kind) === 'Entrada') {
    const s = find('stock', v.itemId), q = cfValor(v.qty), val = cfValor(v.value); if (!s || !q || !val) return '';
    const unit = val / q, medio = custoMedio(s);
    if (medio && (unit > medio * 10 || unit < medio / 10)) return `R$ ${cfFmt(unit, 2)} por ${s.unit || 'unidade'} é muito diferente do custo médio de ${s.name} (R$ ${cfFmt(medio, 2)}).`;
    if (!medio && val > 1e6) return `Nota de R$ ${cfFmt(val, 2)} para ${cfFmt(q)} ${s.unit || ''} de ${s.name}.`;
  }
  // Contas e gastos: valor muito acima do maior já lançado; vencimento muito longe
  const conta = /conta a (pagar|receber)/i.test(cfTitulo(cfg)), gasto = cfg.form === 'gasto';
  if (conta || gasto) {
    const val = cfValor(conta ? v.valor : v.value); if (!val) return '';
    const hist = conta ? (db.contas || []).filter(c => c.id !== id).map(c => c.valor) : db.expenses.filter(e => e.id !== id).map(e => e.value);
    const maior = cfMaior(hist);
    if ((hist.length >= 5 && val > maior * 10) || val > 5e6) return `R$ ${cfFmt(val, 2)} é bem acima do maior valor já lançado (R$ ${cfFmt(maior, 2)}).`;
    const venc = v.vencimento; if (venc && venc > addDias(today(), 730)) return `Vencimento em ${fmtDate(venc)}, daqui a mais de 2 anos.`;
  }
  // Talhão: área zero, área enorme, nome repetido
  if (cfg.form === 'talhao') {
    const a = cfValor(v.area);
    if (!a) return 'Talhão sem área: as contas por hectare (custo, produtividade, dose) ficam erradas. Informe a área ou desenhe o contorno depois.';
    if (a > 5000) return `${cfFmt(a)} ha num só talhão é muito. Confira se não é m² ou a área da fazenda inteira.`;
    const igual = db.fields.find(f => f.id !== id && normSug(f.name) === normSug(v.name));
    if (igual) return `Já existe um talhão chamado “${igual.name}”.`;
  }
  // Monitoramento: contagem muito alta para a unidade
  if (cfg.form === 'mip') {
    const n = cfValor(v.valor), u = String(v.unidade || ''); if (n == null) return '';
    if (/%/.test(u) && n > 100) return `${cfFmt(n)}% passa de 100%.`;
    if (/pano|planta|m²|folíolo/.test(u) && n > 50) return `${cfFmt(n)} ${u} é uma contagem muito alta.`;
  }
  // Aplicação: carência muito longa
  if (cfg.form === 'aplicacao') { const c = cfValor(v.carencia); if (c && c > 120) return `Carência de ${cfFmt(c)} dias é muito longa. Confira na bula.`; }
  // Colheita: produtividade impossível
  if (/colheita/i.test(cfTitulo(cfg)) && v.kg && v.fieldId) {
    const f = find('fields', v.fieldId), a = Number(f?.area); const kgha = a ? Number(v.kg) / a : 0;
    if (kgha > 15000) return `${cfFmt(v.kg)} kg em ${cfFmt(a)} ha dá ${cfFmt(kgha / 60)} sc/ha. Confira se o peso está em kg.`;
  }
  // Chuva: volume muito alto (acima de 400 mm o app já não aceita)
  if (cfg.form === 'chuva') { const mm = cfValor(v.mm); if (mm && mm > 200) return `${cfFmt(mm)} mm numa só chuva é muito.`; }
  // Operação de lavoura sem talhão: não entra no histórico de nenhum talhão
  if (cfg.form === 'op' && v.type && typeof opTemArea === 'function' && opTemArea({type: v.type}) && !v.fieldId && !String(v.place || '').trim()) return `${v.type} sem talhão não entra no histórico de nenhum talhão.`;
  return '';
});
