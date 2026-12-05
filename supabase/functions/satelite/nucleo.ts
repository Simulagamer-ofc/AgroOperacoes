// MercaPlant — vigor da lavoura (NDVI) por talhão, a partir de imagens Sentinel-2 (nível 2A) e Landsat 8/9 (coleção 2, nível 2),
// ambas de reflectância de superfície. A nuvem é medida só sobre a fazenda (a cena inteira pode estar nublada e a fazenda limpa).
// Funções puras: conferência do que chega do app, área de busca e escolha da imagem.

export type Talhao = {id: string, pontos: [number, number][]}; // pontos em [lat, lon], como o app guarda
export type Col = 's2' | 'ls';
export type Item = {id: string, col: Col, data: string, nuvens: number, bbox: [number, number, number, number]};

const ID_OK = /^[A-Za-z0-9_-]{1,64}$/;
/** Talhões válidos (até 80, cada um com 3 a 600 pontos dentro do Brasil e arredores). */
export function lerTalhoes(corpo: unknown): Talhao[] {
  const lista = (corpo as {talhoes?: unknown})?.talhoes;
  if (!Array.isArray(lista)) return [];
  const out: Talhao[] = [];
  for (const t of lista.slice(0, 80)) {
    const id = String((t as Talhao)?.id ?? ''), pts = (t as Talhao)?.pontos;
    if (!ID_OK.test(id) || !Array.isArray(pts) || pts.length < 3 || pts.length > 600) continue;
    const pontos = pts.map(p => [Number(p?.[0]), Number(p?.[1])] as [number, number])
      .filter(([la, lo]) => Number.isFinite(la) && Number.isFinite(lo) && la > -40 && la < 10 && lo > -80 && lo < -30);
    if (pontos.length >= 3) out.push({id, pontos});
  }
  return out;
}

/** Caixa [oeste, sul, leste, norte] que cobre todos os talhões. */
export function caixa(ts: Talhao[]): [number, number, number, number] {
  let o = 180, s = 90, l = -180, n = -90;
  for (const t of ts) for (const [la, lo] of t.pontos) { o = Math.min(o, lo); l = Math.max(l, lo); s = Math.min(s, la); n = Math.max(n, la); }
  return [o, s, l, n];
}

/** Polígono GeoJSON (lon, lat) fechado. */
export function poligono(t: Talhao) {
  const anel = t.pontos.map(([la, lo]) => [lo, la]);
  const [a, b] = [anel[0], anel[anel.length - 1]];
  if (a[0] !== b[0] || a[1] !== b[1]) anel.push(a);
  return {type: 'Polygon', coordinates: [anel]};
}

const contem = (fora: number[], dentro: number[]) => fora[0] <= dentro[0] && fora[1] <= dentro[1] && fora[2] >= dentro[2] && fora[3] >= dentro[3];
/** Imagem mais recente que cobre a fazenda inteira e tem poucas nuvens; senão, a mais recente com poucas nuvens. */
export function escolherImagem(itens: Item[], area: number[], maxNuvens = 20): Item | null {
  const boas = itens.filter(i => i.nuvens <= maxNuvens).sort((a, b) => b.data.localeCompare(a.data));
  return boas.find(i => contem(i.bbox, area)) || boas[0] || null;
}
/** Candidatas a conferir a nuvem sobre a fazenda: as mais recentes que cobrem a fazenda inteira,
 *  sem as cenas quase todas nubladas (acima de 90% no Sentinel, 70% no Landsat), no máximo `max`. */
export function candidatas(itens: Item[], area: number[], max = 8): Item[] {
  return itens.filter(i => contem(i.bbox, area) && i.nuvens <= (i.col === 's2' ? 90 : 70))
    .sort((a, b) => b.data.localeCompare(a.data)).slice(0, max);
}
/** Fazenda limpa: no máximo 10% de nuvem ou sombra de nuvem sobre ela. */
export const LIMPA = 0.1;

/** Itens da busca STAC → Item (só Sentinel-2 L2A e Landsat 8/9 L2). */
export function lerItens(fc: unknown): Item[] {
  const fs = (fc as {features?: unknown[]})?.features;
  if (!Array.isArray(fs)) return [];
  return fs.map(f => {
    const x = f as {id?: string, bbox?: number[], properties?: Record<string, unknown>};
    const id = String(x.id || ''), col = colecaoDe(id);
    return {id, col: col || 's2', ok: !!col, data: String(x.properties?.datetime || ''), nuvens: Number(x.properties?.['eo:cloud_cover'] ?? 100), bbox: (x.bbox || [0, 0, 0, 0]) as [number, number, number, number]};
  }).filter(i => i.ok && i.data).map(({ok: _o, ...i}) => i);
}

/** Só imagens Sentinel-2 nível 2A e Landsat 8/9 nível 2 (o nome vem da busca e volta no pedido do mosaico). */
export const ITEM_OK = /^S2[ABC]_MSIL2A_\d{8}T\d{6}_[A-Z0-9_]{5,40}$/;
export const ITEM_LS = /^LC0[89]_L2SP_\d{6}_\d{8}_02_T[12]$/;
export const colecaoDe = (id: string): Col | null => ITEM_OK.test(id) ? 's2' : ITEM_LS.test(id) ? 'ls' : null;
export const COLECAO: Record<Col, string> = {s2: 'sentinel-2-l2a', ls: 'landsat-c2-l2'};
export const DETALHE: Record<Col, number> = {s2: 10, ls: 30}; // metros por ponto
// NDVI = (infravermelho − vermelho) ÷ (infravermelho + vermelho). Landsat L2: reflectância = valor × 0,0000275 − 0,2
export const NDVI_DE: Record<Col, string> = {s2: '(B08-B04)/(B08+B04)', ls: '(nir08*0.0000275-red*0.0000275)/(nir08*0.0000275+red*0.0000275-0.4)'};
export const NDVI = NDVI_DE.s2;
// Fração com nuvem ou sombra: Sentinel pela classificação da cena (SCL 3, 8, 9, 10); Landsat pelo que NÃO é "limpo" no QA_PIXEL
export const NUVEM_DE: Record<Col, string> = {s2: '((SCL==3)|(SCL==8)|(SCL==9)|(SCL==10))*1.0', ls: '1-((qa_pixel==21824)|(qa_pixel==21952))*1.0'};

/** Caixa de `meio` metros para cada lado em volta de um ponto: [oeste, sul, leste, norte]. */
export function caixaDoPonto(lat: number, lon: number, meio = 1200): [number, number, number, number] {
  const dLat = meio / 111320, dLon = meio / (111320 * Math.cos(lat * Math.PI / 180));
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  return [r(lon - dLon), r(lat - dLat), r(lon + dLon), r(lat + dLat)];
}
/** Até `max` datas limpas, afastadas pelo menos `dias` entre si (cada talhão muda numa época: separa vizinhos). */
export function datasEspacadas<T extends {data: string}>(limpas: T[], max = 3, dias = 12): T[] {
  const out: T[] = [];
  for (const i of limpas.slice().sort((a, b) => b.data.localeCompare(a.data))) {
    if (out.every(o => Math.abs(Date.parse(o.data) - Date.parse(i.data)) >= dias * 86400000)) out.push(i);
    if (out.length >= max) break;
  }
  return out;
}

/** Mapa sem internet: caixa [oeste, sul, leste, norte] válida (Brasil e vizinhos, até 40 km de lado). */
export function caixaFoto(q: URLSearchParams): [number, number, number, number] | null {
  const v = ['o', 's', 'l', 'n'].map(k => Number(q.get(k)));
  if (!v.every(Number.isFinite)) return null;
  const [o, s, l, n] = v;
  if (o >= l || s >= n || s < -40 || n > 10 || o < -80 || l > -30) return null;
  const lado = Math.max((n - s) * 111320, (l - o) * 111320 * Math.cos((s + n) / 2 * Math.PI / 180));
  return lado <= 40000 ? [o, s, l, n] : null;
}
/** Tamanho da foto em pontos: 10 m por ponto (resolução do Sentinel-2), no máximo 2400 no lado maior. */
export function tamanhoFoto([o, s, l, n]: number[]): [number, number] {
  const w = (l - o) * 111320 * Math.cos((s + n) / 2 * Math.PI / 180) / 10, h = (n - s) * 111320 / 10, k = Math.min(1, 2400 / Math.max(w, h));
  return [Math.max(64, Math.round(w * k)), Math.max(64, Math.round(h * k))];
}

/** Zonas do talhão: tamanho da grade de NDVI (10 m por ponto, no máximo 160 no lado maior). */
export function tamanhoGrade([o, s, l, n]: number[]): [number, number] {
  const w = (l - o) * 111320 * Math.cos((s + n) / 2 * Math.PI / 180) / 10, h = (n - s) * 111320 / 10, k = Math.min(1, 160 / Math.max(w, h));
  return [Math.max(8, Math.round(w * k)), Math.max(8, Math.round(h * k))];
}
/** Ponto [lat, lon] dentro do contorno (pontos em [lat, lon]). */
export function dentroDe(lat: number, lon: number, pts: [number, number][]): boolean {
  let d = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [yi, xi] = pts[i], [yj, xj] = pts[j];
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) d = !d;
  }
  return d;
}
/** Grade de NDVI do talhão: camada 0–1 (do PNG com rescale −0,2 a 1) → NDVI × 1000 dentro do contorno, null fora ou sem dado. */
export function gradeNdvi(camada: Float32Array, w: number, h: number, [o, s, l, n]: number[], pts: [number, number][]): (number | null)[] {
  const v: (number | null)[] = new Array(w * h).fill(null);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = camada[y * w + x], lat = n - (y + .5) / h * (n - s), lon = o + (x + .5) / w * (l - o);
    if (!Number.isNaN(c) && dentroDe(lat, lon, pts)) v[y * w + x] = Math.round((c * 1.2 - 0.2) * 1000);
  }
  return v;
}
