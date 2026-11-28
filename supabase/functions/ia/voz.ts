// MercaPlant — voz do Edy: partes puras (texto para falar, áudio da resposta, WAV), testadas em voz_test.ts.
export const MAX_FALA = 1600; // por pedaço (o app divide as respostas longas e pede um pedaço de cada vez)
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
// unidade depois de um número → por extenso (as mais longas primeiro)
const UNIDADES: [string, string][] = [
  ['sc/ha', 'sacas por hectare'], ['kg/ha', 'quilos por hectare'], ['g/ha', 'gramas por hectare'], ['L/ha', 'litros por hectare'], ['l/ha', 'litros por hectare'],
  ['mL/ha', 'mililitros por hectare'], ['t/ha', 'toneladas por hectare'], ['plantas/m²', 'plantas por metro quadrado'], ['plantas/m2', 'plantas por metro quadrado'],
  ['plantas/m', 'plantas por metro'], ['sementes/m²', 'sementes por metro quadrado'], ['sementes/m', 'sementes por metro'], ['mg/dm³', 'miligramas por decímetro cúbico'],
  ['cmolc/dm³', 'centimol de carga por decímetro cúbico'], ['g/kg', 'gramas por quilo'], ['km/h', 'quilômetros por hora'], ['m/s', 'metros por segundo'],
  ['m²', 'metros quadrados'], ['°C', 'graus'], ['mm', 'milímetros'], ['cm', 'centímetros'], ['ha', 'hectares'], ['kg', 'quilos'], ['mL', 'mililitros'],
  ['sc', 'sacas'], ['t', 'toneladas'], ['L', 'litros'], ['g', 'gramas'], ['m', 'metros'], ['h', 'horas'],
];
const RE_UNIDADE = new RegExp(`(\\d)\\s?(${UNIDADES.map(([u]) => u.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})(?![\\p{L}\\d²³])`, 'gu');
const POR_UNIDADE = new Map(UNIDADES);
/** Texto da resposta → texto para falar: sem marcação, links e símbolos; datas, unidades e listas como a gente fala. */
export function textoParaFala(t: string): string {
  const linhas = String(t || '').replace(/https?:\/\/\S+/g, '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{29C9}]/gu, '')
    .replace(/\*\*|__|`/g, '').replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, '$1$2')
    .split('\n').map(l => l.replace(/^\s*#{1,4}\s+/, '').replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean)
    .map(l => /[.!?:;,]$/.test(l) ? l : l + '.');
  return linhas.join(' ')
    .replace(/\s*(?:→|=>|->)\s*/g, ': ').replace(/\s*×\s*/g, ' por ').replace(/\s*[·|]\s*/g, ', ').replace(/\s+[—–]\s+/g, ', ')
    .replace(/\bR\$\s?([\d.,]+)/g, '$1 reais').replace(/\b(?:n[º°]|N[º°])\s?(\d)/g, 'número $1').replace(/\bex\.:?\s/gi, 'por exemplo, ')
    .replace(/\b(\d{2})\/(\d{2})(?:\/(\d{4}))?\b/g, (x, d, m, a) => { const mm = Number(m), dd = Number(d); return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31 ? `${dd === 1 ? 'primeiro' : dd} de ${MESES[mm - 1]}${a ? ` de ${a}` : ''}` : x; })
    .replace(RE_UNIDADE, (_, n, u) => `${n} ${POR_UNIDADE.get(u)}`).replace(/\/ha\b/g, ' por hectare')
    .replace(/\s+([.,:;!?])/g, '$1').replace(/([.,:;])\1+/g, '$1').replace(/\s{2,}/g, ' ').trim().slice(0, MAX_FALA);
}

/** Áudio na resposta da API de interações do Gemini: steps[] → model_output → content[] → audio. */
export function audioDaInteracao(j: Record<string, unknown>): {dados: string, mime: string} | null {
  const passos = (Array.isArray(j?.steps) ? j.steps : []) as {type?: string, content?: {type?: string, data?: string, mime_type?: string}[]}[];
  const a = passos.filter(p => p?.type === 'model_output').flatMap(p => p.content || []).filter(c => c?.type === 'audio' && c.data).at(-1);
  return a ? {dados: String(a.data), mime: String(a.mime_type || 'audio/wav')} : null;
}
/** Tokens gastos (os nomes dos campos variam entre versões da API). */
export function usoDaInteracao(j: Record<string, unknown>): {entrada: number, saida: number} {
  const u = (j?.usage || j?.usage_metadata || j?.usageMetadata || {}) as Record<string, unknown>;
  const n = (...k: string[]) => k.map(x => Number(u[x])).find(x => Number.isFinite(x) && x > 0) || 0;
  return {entrada: n('total_input_tokens', 'input_tokens', 'promptTokenCount', 'prompt_token_count'), saida: n('total_output_tokens', 'output_tokens', 'candidatesTokenCount', 'candidates_token_count')};
}
/** Cabeçalho do WAV (RIFF): canais, taxa, bits e duração. null se não for WAV. */
export function infoWav(b: Uint8Array): {canais: number, taxa: number, bits: number, segundos: number} | null {
  if (b.length < 44 || String.fromCharCode(...b.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...b.subarray(8, 12)) !== 'WAVE') return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 12, canais = 0, taxa = 0, bits = 0, dados = 0;
  while (p + 8 <= b.length) {
    const id = String.fromCharCode(...b.subarray(p, p + 4)), tam = v.getUint32(p + 4, true);
    if (id === 'fmt ') { canais = v.getUint16(p + 10, true); taxa = v.getUint32(p + 12, true); bits = v.getUint16(p + 22, true); }
    if (id === 'data') { dados = Math.min(tam, b.length - p - 8); break; }
    p += 8 + tam + (tam % 2);
  }
  return canais && taxa && bits ? {canais, taxa, bits, segundos: Math.round(dados / (canais * taxa * bits / 8) * 10) / 10} : null;
}
/** PCM 16 bits sem cabeçalho (audio/l16) → WAV (para tocar no celular). */
export function pcmParaWav(pcm: Uint8Array, taxa = 24000): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(44 + pcm.length), v = new DataView(b.buffer);
  const txt = (p: number, s: string) => [...s].forEach((c, i) => b[p + i] = c.charCodeAt(0));
  txt(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); txt(8, 'WAVE'); txt(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, taxa, true); v.setUint32(28, taxa * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); txt(36, 'data'); v.setUint32(40, pcm.length, true);
  b.set(pcm, 44); return b;
}
/** WAV 16 bits mono → outra taxa (a voz vem a 24 kHz; 16 kHz basta para fala e pesa 1/3 menos nos dados móveis). */
export function reamostrarWav(wav: Uint8Array, taxa = 16000): Uint8Array<ArrayBuffer> {
  const i = infoWav(wav);
  if (!i || i.canais !== 1 || i.bits !== 16 || i.taxa <= taxa) return wav.slice();
  let p = 12, ini = 0, tam = 0; const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  while (p + 8 <= wav.length) { const id = String.fromCharCode(...wav.subarray(p, p + 4)), t = v.getUint32(p + 4, true); if (id === 'data') { ini = p + 8; tam = Math.min(t, wav.length - ini); break; } p += 8 + t + (t % 2); }
  const n = Math.floor(tam / 2), m = Math.floor(n * taxa / i.taxa), saida = new Uint8Array(m * 2), o = new DataView(saida.buffer), k = i.taxa / taxa;
  for (let j = 0; j < m; j++) {
    const x = j * k, a = Math.floor(x), f = x - a, s0 = v.getInt16(ini + a * 2, true), s1 = a + 1 < n ? v.getInt16(ini + (a + 1) * 2, true) : s0;
    o.setInt16(j * 2, Math.round(s0 + (s1 - s0) * f), true);
  }
  return pcmParaWav(saida, taxa);
}
