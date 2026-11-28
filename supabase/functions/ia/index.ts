// MercaPlant — IA do sistema (Gemini, do Google).
// Ações (POST, com o login do usuário e a fazenda):
//   status    a IA está ligada no servidor? (não gasta)
//   boletim   lê a foto ou o PDF do boletim de análise de sementes e devolve os campos para o formulário do app
//             {farm_id, acao, especie, cientifico, grupos:[{id, rot}], arquivo:{tipo, dados(base64)}}
//   perguntar Edy, o assistente: responde a pergunta com os dados da fazenda que o app manda (o app só manda o que a pessoa vê)
//             {farm_id, acao, pergunta, historico:[{de:'pessoa'|'ia', texto}], contexto(JSON em texto), modo?:'tecnica'}
//             → {resposta, acoes:[registros prontos para a pessoa conferir], fontes:[{titulo, url}]}
//             modo 'tecnica': agrônomo com busca no Google (Embrapa, MAPA/ZARC, CQFS-RS/SC…) e as fontes da resposta;
//             no modo normal, se a pergunta for dúvida agronômica geral, o chat marca e o agrônomo responde na mesma hora
//   foto      Edy agrônomo pela foto: identifica praga, doença, planta daninha ou deficiência e diz como manejar (com fontes)
//             {farm_id, acao, fotos:[{tipo, dados(base64)}] (1 a 3), pergunta?, contexto} → {resposta, diagnostico:{alvo, tipo, confianca}, fontes}
//   falar     voz do Edy: lê em voz alta um pedaço da resposta (IA de voz do Google) e devolve o áudio (WAV)
//             {farm_id, acao, texto} → audio/wav. Modelo: GEMINI_MODELO_VOZ (padrão gemini-3.8-flash-tts); voz: GEMINI_VOZ (padrão Charon).
//             Conta à parte das perguntas: IA_VOZ_LIMITE_DIA pedaços por pessoa por dia (padrão 150).
// A chave fica só aqui (segredo GEMINI_API_KEY); o app nunca vê. Modelo: GEMINI_MODELO (padrão gemini-3.1-flash-lite);
// GEMINI_MODELO_CHAT troca o modelo só da conversa; GEMINI_MODELO_TECNICA, o do modo técnico (padrão gemini-3.5-flash-lite, que faz a busca);
// GEMINI_MODELO_FOTO, o da foto (padrão gemini-3.5-flash, que enxerga melhor; se estiver ocupado, usa o técnico).
// Limite por pessoa por dia (IA_LIMITE_DIA, padrão 50), contado na tabela ia_uso (só o servidor acessa).
// A IA só sugere: o app mostra o que leu para a pessoa conferir antes de salvar.
// Publicar com verify_jwt = false: a própria função confere o login (getUser + farm_role) e o teste (ia_teste).
import {createClient, type SupabaseClient} from 'npm:@supabase/supabase-js@2';
import {audioDaInteracao, infoWav, pcmParaWav, reamostrarWav, textoParaFala, usoDaInteracao} from './voz.ts';
import {buscarOficiais, type Oficial, textoOficiais, URL_AGROFIT, URL_ZARC} from './oficiais.ts';
import {acoesQuebradas, conversa, erroGemini, esquemaBoletim, esquemaChat, fontesDaResposta, type Grupo, instrucaoAssistente, instrucaoFoto, instrucaoGuia, instrucaoTecnica, lerChat, lerDiagnostico, MAX_FOTOS, TIPOS_FOTO, MAX_BASE64, MAX_CONTEXTO, MAX_PERGUNTA, normalizarBoletim, promptBoletim, textoDaResposta, TIPOS_ARQUIVO, type Turno} from './nucleo.ts';

const cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-ia-teste', 'Access-Control-Allow-Methods': 'POST, OPTIONS'};
const resposta = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), {status, headers: {...cors, 'Content-Type': 'application/json'}});
const erro = (status: number, message: string) => resposta(status, {message});
const CHAVE_APP = 'sb_publishable_BxbOeMIvyAlyTkCMy3sUWg__PpRKnYK'; // chave pública do app (mesma do nuvem.js)
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';

const admin = () => createClient(Deno.env.get('SUPABASE_URL')!, chaveSecreta(), {auth: {persistSession: false, autoRefreshToken: false}});
function chaveSecreta() {
  try { const k = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default; if (k) return k; } catch { /* chave antiga */ }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
}

const MODELO_PADRAO = 'gemini-3.1-flash-lite'; // leu o boletim de teste igual ao 3.5 Flash, por ~1/25 do custo
const MODELO_TECNICA = 'gemini-3.5-flash-lite'; // o 3.1 Flash-Lite não faz a busca no Google; o 3.5 Flash-Lite faz e cita as fontes
const MODELO_FOTO = 'gemini-3.5-flash'; // identifica melhor praga, doença e planta daninha na foto
async function gemini(partes: unknown[], esquema: unknown, outroModelo = '') {
  const r = await chamarGemini({contents: [{role: 'user', parts: partes}], generationConfig: {temperature: 0, responseMimeType: 'application/json', responseSchema: esquema}}, outroModelo);
  return {...r, dados: JSON.parse(r.texto) as Record<string, unknown>};
}
async function chamarGemini(pedido: unknown, outroModelo = '', espera = 90000) {
  const chave = (Deno.env.get('GEMINI_API_KEY') || '').trim(), modelo = (outroModelo || Deno.env.get('GEMINI_MODELO') || MODELO_PADRAO).trim();
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), espera);
  try {
    const r = await fetch(`${GEMINI}/${encodeURIComponent(modelo)}:generateContent`, {method: 'POST', signal: ctl.signal,
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': chave},
      body: JSON.stringify(pedido)});
    const corpo = await r.text();
    if (!r.ok) { console.warn('gemini', r.status, corpo.slice(0, 400)); throw Object.assign(new Error(erroGemini(r.status, corpo).msg), {status: erroGemini(r.status, corpo).status}); }
    const j = JSON.parse(corpo), uso = j.usageMetadata || {};
    const texto = textoDaResposta(j);
    if (!texto) throw Object.assign(new Error('A IA não devolveu resposta. Tente de novo (ou uma foto mais nítida).'), {status: 502});
    const gm = j.candidates?.[0]?.groundingMetadata; // só para o teste do servidor: a busca aconteceu?
    const busca = gm ? {consultas: gm.webSearchQueries || [], pedacos: (gm.groundingChunks || []).length, chaves: Object.keys(gm)} : null;
    return {texto, fontes: fontesDaResposta(j), busca, entrada: Number(uso.promptTokenCount) || 0, saida: (Number(uso.candidatesTokenCount) || 0) + (Number(uso.thoughtsTokenCount) || 0), modelo};
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw Object.assign(new Error('A IA demorou demais para responder. Tente de novo.'), {status: 504});
    throw e;
  } finally { clearTimeout(t); }
}

// ---------- Voz do Edy ----------
const MODELO_VOZ = 'gemini-3.8-flash-tts', VOZ_PADRAO = 'Charon';
const ESTILO_VOZ = 'calmo, claro e cordial, no ritmo de uma conversa tranquila';
const b64Bytes = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function falar(texto: string, outroModelo = '', outraVoz = '') {
  const fala = textoParaFala(texto);
  if (!fala) throw Object.assign(new Error('Nada para ler nesta resposta.'), {status: 400});
  const chave = (Deno.env.get('GEMINI_API_KEY') || '').trim(), modelo = (outroModelo || Deno.env.get('GEMINI_MODELO_VOZ') || MODELO_VOZ).trim();
  const voz = (outraVoz || Deno.env.get('GEMINI_VOZ') || VOZ_PADRAO).trim();
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60000), t0 = Date.now();
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {method: 'POST', signal: ctl.signal,
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': chave},
      body: JSON.stringify({model: modelo, store: false,
        input: [{type: 'user_input', content: [{type: 'text', text: fala, annotations: [{type: 'speech_metadata', style: ESTILO_VOZ}]}]}],
        response_format: {type: 'audio'}, generation_config: {speech_config: [{voice: voz}]}})});
    const corpo = await r.text();
    if (!r.ok) { console.warn('voz', r.status, corpo.slice(0, 400)); const e = erroGemini(r.status, corpo); throw Object.assign(new Error(r.status === 429 ? e.msg : 'Não deu para gerar a voz agora. Tente de novo.'), {status: e.status, detalhe: corpo.slice(0, 300)}); }
    const j = JSON.parse(corpo), a = audioDaInteracao(j);
    if (!a) throw Object.assign(new Error('A IA não devolveu o áudio. Tente de novo.'), {status: 502});
    let bytes: Uint8Array<ArrayBuffer> = b64Bytes(a.dados);
    if (!infoWav(bytes)) bytes = pcmParaWav(bytes, Number(a.mime.match(/rate=(\d+)/)?.[1]) || 24000); // veio PCM sem cabeçalho
    bytes = reamostrarWav(bytes, 16000); // vem a 24 kHz: 16 kHz basta para fala e pesa menos nos dados móveis
    return {bytes, fala, modelo, voz, ms: Date.now() - t0, ...usoDaInteracao(j)};
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw Object.assign(new Error('A voz demorou demais. Tente de novo.'), {status: 504});
    throw e;
  } finally { clearTimeout(t); }
}

const hojeBR = () => new Date().toLocaleDateString('pt-BR', {timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric'});
const hojeIso = () => new Date().toLocaleDateString('en-CA', {timeZone: 'America/Sao_Paulo'});
/** Município da sede (o app descobre pelo ponto da sede, no aparelho, e manda o nome): para o ZARC. */
const municipioDe = (contexto: string) => { try { const m = JSON.parse(contexto)?.municipio; return m && typeof m.nome === 'string' ? {nome: m.nome, uf: String(m.uf || '')} : undefined; } catch { return undefined; } };
/** Nomes dos itens do estoque (para conferir o registro no Agrofit pelo nome comercial). */
const estoqueDe = (contexto: string): string[] => { try { const e = JSON.parse(contexto)?.estoque; return Array.isArray(e) ? e.map(x => typeof x === 'string' ? x : x?.item).filter(x => typeof x === 'string').map(x => x.slice(0, 80)).slice(0, 150) : []; } catch { return []; } };
/** Fontes: as bases oficiais consultadas entram primeiro. */
const fontesCom = (o: Oficial[], f: {titulo: string, url: string, oficial?: boolean}[] = []) =>
  [...o.map(x => ({titulo: x.url === URL_ZARC ? 'ZARC/MAPA' : x.url === URL_AGROFIT ? 'Agrofit/MAPA' : x.fonte, url: x.url, oficial: true})), ...f].slice(0, 7);
async function perguntar(b: Record<string, unknown>, outroModelo = '', adm?: SupabaseClient) {
  const pergunta = String(b.pergunta || '').trim(), contexto = String(b.contexto || '{}'), tecnica = b.modo === 'tecnica';
  if (!pergunta) throw Object.assign(new Error('Escreva a pergunta.'), {status: 400});
  if (pergunta.length > MAX_PERGUNTA) throw Object.assign(new Error(`Pergunta longa demais (até ${MAX_PERGUNTA} letras).`), {status: 400});
  if (contexto.length > MAX_CONTEXTO * 1.2) throw Object.assign(new Error('Dados da fazenda grandes demais para a IA.'), {status: 400});
  const modelo = outroModelo || (Deno.env.get('GEMINI_MODELO_CHAT') || '').trim(), contexto2 = contexto, contents = conversa(b.historico as Turno[], pergunta, contexto2);
  const comBusca = (instrucao: string, conteudo: unknown, mod: string) => chamarGemini({systemInstruction: {parts: [{text: instrucao}]}, contents: conteudo, tools: [{google_search: {}}],
    generationConfig: {temperature: 0.2, maxOutputTokens: 3072}}, mod, 120000);
  const modTec = outroModelo || (Deno.env.get('GEMINI_MODELO_TECNICA') || '').trim() || MODELO_TECNICA;
  if (tecnica) {
    // Agrônomo com fontes: busca no Google (a busca não combina com resposta em JSON: volta texto + fontes)
    const r = await comBusca(instrucaoTecnica(hojeBR()), contents, modTec);
    return {...r, resposta: r.texto, acoes: [], modo: 'tecnica', oficiais: [] as Oficial[]};
  }
  const pedido = (temperature: number) => ({systemInstruction: {parts: [{text: instrucaoAssistente(hojeBR())}]}, contents,
    generationConfig: {temperature, maxOutputTokens: 2048, responseMimeType: 'application/json', responseSchema: esquemaChat()}});
  let r = await chamarGemini(pedido(0.2), modelo);
  if (acoesQuebradas(r.texto)) { // registro quebrado: pede de novo uma vez
    const r2 = await chamarGemini(pedido(0), modelo).catch(() => null);
    if (r2) r = {...r2, entrada: r.entrada + r2.entrada, saida: r.saida + r2.saida};
  }
  const lido = lerChat(r.texto, hojeIso());
  if (lido.tecnica) { // dúvida agronômica: o agrônomo pesquisa (com as bases oficiais do MAPA, se a pergunta pedir) e responde com as fontes
    const oficiais = adm && lido.consulta ? await buscarOficiais(adm, lido.consulta, municipioDe(contexto), estoqueDe(contexto)) : [];
    const cont = oficiais.length ? conversa(b.historico as Turno[], pergunta, contexto2 + textoOficiais(oficiais)) : contents;
    const t = lido.guia // guia completo da cultura: resposta longa, com seções
      ? await chamarGemini({systemInstruction: {parts: [{text: instrucaoGuia(hojeBR())}]}, contents: cont, tools: [{google_search: {}}], generationConfig: {temperature: 0.2, maxOutputTokens: 6144}}, modTec, 125000)
      : await comBusca(instrucaoTecnica(hojeBR()), cont, modTec);
    return {...t, entrada: r.entrada + t.entrada, saida: r.saida + t.saida, resposta: t.texto, acoes: [], modo: 'tecnica', guia: !!lido.guia, oficiais, fontes: fontesCom(oficiais, t.fontes), consulta: lido.consulta};
  }
  return {...r, ...lido, fontes: [], modo: '', oficiais: [] as Oficial[]};
}

/** Edy agrônomo pela foto. */
async function diagnosticar(b: Record<string, unknown>, outroModelo = '', adm?: SupabaseClient) {
  const fotos = (Array.isArray(b.fotos) ? b.fotos : []) as {tipo?: string, dados?: string}[];
  if (!fotos.length || fotos.length > MAX_FOTOS) throw Object.assign(new Error(`Envie de 1 a ${MAX_FOTOS} fotos.`), {status: 400});
  for (const f of fotos) {
    if (!TIPOS_FOTO.includes(String(f?.tipo))) throw Object.assign(new Error('Envie foto (JPG, PNG ou WebP).'), {status: 400});
    if (!f.dados || f.dados.length > MAX_BASE64 || !/^[A-Za-z0-9+/=]+$/.test(f.dados.slice(0, 200))) throw Object.assign(new Error('Foto grande demais ou inválida.'), {status: 400});
  }
  const pergunta = String(b.pergunta || '').trim().slice(0, MAX_PERGUNTA), contexto = String(b.contexto || '{}').slice(0, MAX_CONTEXTO);
  const partes = [...fotos.map(f => ({inline_data: {mime_type: f.tipo, data: f.dados}})),
    {text: `DADOS (JSON):\n${contexto}\n\n${pergunta ? `O PRODUTOR DIZ: ${pergunta}` : 'O que é isto na lavoura e como manejar?'}`}];
  const pedido = {systemInstruction: {parts: [{text: instrucaoFoto(hojeBR())}]}, contents: [{role: 'user', parts: partes}], tools: [{google_search: {}}],
    generationConfig: {temperature: 0.2, maxOutputTokens: 3072}};
  const principal = outroModelo || (Deno.env.get('GEMINI_MODELO_FOTO') || '').trim() || MODELO_FOTO;
  let r;
  try { r = await chamarGemini(pedido, principal, 110000); }
  catch (e) { // modelo ocupado ou fora: tenta o mais leve uma vez
    const st = (e as {status?: number}).status || 0;
    if (outroModelo || ![429, 502, 504].includes(st)) throw e;
    r = await chamarGemini(pedido, (Deno.env.get('GEMINI_MODELO_TECNICA') || '').trim() || MODELO_TECNICA, 110000);
  }
  const lido = lerDiagnostico(r.texto), d = lido.diagnostico;
  // O que está registrado no MAPA para esse alvo na cultura (Agrofit): vem junto, embaixo do diagnóstico
  const oficiais = adm && d && ['Praga', 'Doença', 'Planta daninha'].includes(d.tipo) && d.cultura ? await buscarOficiais(adm, {agrofitCultura: d.cultura, agrofitAlvo: d.alvo}, undefined, estoqueDe(contexto)) : [];
  return {...r, ...lido, oficiais, fontes: fontesCom(oficiais, r.fontes)};
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', {headers: cors});
  if (req.method !== 'POST') return erro(405, 'Use POST.');
  try {
    const b = await req.json().catch(() => ({}));
    const ligada = !!(Deno.env.get('GEMINI_API_KEY') || '').trim();
    // Teste do servidor (sem usuário): código de teste temporário na tabela ia_teste (só o servidor lê; vence sozinho)
    const codTeste = req.headers.get('x-ia-teste') || '';
    const modoTeste = codTeste.length >= 32 && !!(await createClient(Deno.env.get('SUPABASE_URL')!, chaveSecreta(), {auth: {persistSession: false, autoRefreshToken: false}})
      .from('ia_teste').select('token').eq('token', codTeste).gt('expira', new Date().toISOString()).maybeSingle()).data;
    if (codTeste && !modoTeste) return erro(403, 'Código de teste inválido ou vencido.');
    if (modoTeste && !ligada) return erro(503, 'A IA ainda não foi ligada no servidor (falta a GEMINI_API_KEY).');
    if (modoTeste && b.acao === 'boletim') {
      // No teste, o arquivo pode vir por endereço do repositório do MercaPlant (boletim fictício de referencias/ia)
      let dadosTeste = String(b.arquivo?.dados || '');
      const urlTeste = String(b.arquivo?.url || '');
      if (!dadosTeste && /^https:\/\/raw\.githubusercontent\.com\/Simulagamer-ofc\/AgroOperacoes\//.test(urlTeste)) {
        const bytes = new Uint8Array(await (await fetch(urlTeste)).arrayBuffer());
        let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        dadosTeste = btoa(bin);
      }
      const r = await gemini([{inline_data: {mime_type: String(b.arquivo?.tipo || 'image/jpeg'), data: dadosTeste}}, {text: promptBoletim(String(b.especie || ''), String(b.cientifico || ''), b.grupos || [])}], esquemaBoletim(b.grupos || []), /^gemini-[\w.-]+$/.test(String(b.modelo || '')) ? String(b.modelo) : '');
      return resposta(200, {ok: true, teste: true, modelo: r.modelo, entrada: r.entrada, saida: r.saida, dados: normalizarBoletim(r.dados, b.grupos || [])});
    }
    if (modoTeste && b.acao === 'perguntar') {
      const r = await perguntar(b, /^gemini-[\w.-]+$/.test(String(b.modelo || '')) ? String(b.modelo) : '', admin());
      return resposta(200, {ok: true, teste: true, modelo: r.modelo, entrada: r.entrada, saida: r.saida, resposta: r.resposta, acoes: r.acoes, fontes: r.fontes, modo: r.modo, guia: (r as {guia?: boolean}).guia || false, oficiais: r.oficiais, consulta: (r as {consulta?: unknown}).consulta, busca: r.busca, bruto: r.texto.slice(0, 1500)});
    }
    if (modoTeste && b.acao === 'foto') {
      // No teste, as fotos podem vir por endereço (repositório do MercaPlant ou Wikimedia Commons)
      const fotos = [];
      for (const f of (Array.isArray(b.fotos) ? b.fotos : []).slice(0, MAX_FOTOS)) {
        if (f?.dados || !/^https:\/\/(raw\.githubusercontent\.com\/Simulagamer-ofc\/AgroOperacoes\/|upload\.wikimedia\.org\/)/.test(String(f?.url || ''))) { fotos.push(f); continue; }
        const resp = await fetch(String(f.url), {headers: {'User-Agent': 'MercaPlant-teste/1.0 (https://github.com/Simulagamer-ofc/AgroOperacoes)'}});
        const bytes = new Uint8Array(await resp.arrayBuffer());
        let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        fotos.push({tipo: (resp.headers.get('content-type') || 'image/jpeg').split(';')[0], dados: btoa(bin)});
      }
      const r = await diagnosticar({...b, fotos}, /^gemini-[\w.-]+$/.test(String(b.modelo || '')) ? String(b.modelo) : '', admin());
      return resposta(200, {ok: true, teste: true, modelo: r.modelo, entrada: r.entrada, saida: r.saida, resposta: r.resposta, diagnostico: r.diagnostico, oficiais: r.oficiais, fontes: r.fontes, busca: r.busca});
    }
    if (modoTeste && b.acao === 'falar') { // no teste, volta o resumo do áudio (não o áudio)
      const nome = (x: unknown) => /^[\w./-]{2,80}$/.test(String(x || '')) ? String(x) : '';
      try {
        const r = await falar(String(b.texto || ''), nome(b.modelo), nome(b.voz));
        const dv = new DataView(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength); let pico = 0; for (let i = 44; i + 1 < r.bytes.length; i += 2) pico = Math.max(pico, Math.abs(dv.getInt16(i, true)));
        return resposta(200, {ok: true, teste: true, modelo: r.modelo, voz: r.voz, ms: r.ms, entrada: r.entrada, saida: r.saida, bytes: r.bytes.length, wav: infoWav(r.bytes), pico, fala: r.fala});
      } catch (e) { return resposta((e as {status?: number}).status || 500, {message: (e as Error).message, detalhe: (e as {detalhe?: string}).detalhe}); }
    }
    if (modoTeste && b.acao === 'vozes') { // no teste: vozes da biblioteca do Google para um idioma (ex.: pt-BR)
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/voices?language_code=${encodeURIComponent(String(b.idioma || 'pt-BR'))}&page_size=100`, {headers: {'x-goog-api-key': (Deno.env.get('GEMINI_API_KEY') || '').trim()}});
      return resposta(r.status, {status: r.status, corpo: (await r.text()).slice(0, 12000)});
    }
    const fazenda = String(b.farm_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(fazenda)) return erro(400, 'Fazenda inválida.');
    const auth = req.headers.get('Authorization') || '';
    const eu = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY') || CHAVE_APP, {global: {headers: {Authorization: auth}}, auth: {persistSession: false}});
    const [{data: papel}, {data: quem}] = await Promise.all([eu.rpc('farm_role', {p_farm: fazenda}), eu.auth.getUser()]);
    if (!papel || !quem?.user?.id) return erro(403, 'Sem acesso a esta fazenda.');
    if (b.acao === 'status') return resposta(200, {ligada, modelo: (Deno.env.get('GEMINI_MODELO') || MODELO_PADRAO).trim()});
    if (!ligada) return erro(503, 'A IA ainda não foi ligada no servidor (falta a GEMINI_API_KEY).');

    if (b.acao === 'boletim') {
      const tipo = String(b.arquivo?.tipo || ''), dados = String(b.arquivo?.dados || '');
      if (!TIPOS_ARQUIVO.includes(tipo)) return erro(400, 'Envie uma foto (JPG, PNG) ou o PDF do boletim.');
      if (!dados || dados.length > MAX_BASE64 || !/^[A-Za-z0-9+/=]+$/.test(dados.slice(0, 200))) return erro(400, 'Arquivo grande demais ou inválido (até 5 MB).');
      const grupos: Grupo[] = (Array.isArray(b.grupos) ? b.grupos : []).map((g: Grupo) => ({id: String(g?.id || '').slice(0, 30), rot: String(g?.rot || '').slice(0, 80)})).filter((g: Grupo) => g.id).slice(0, 40);
      // Limite do dia (conta antes de chamar, para não passar do limite com pedidos ao mesmo tempo)
      const adm = createClient(Deno.env.get('SUPABASE_URL')!, chaveSecreta(), {auth: {persistSession: false, autoRefreshToken: false}});
      const limite = Number(Deno.env.get('IA_LIMITE_DIA')) || 50;
      const {data: usados, error: eUso} = await adm.rpc('ia_contar', {p_user: quem.user.id, p_farm: fazenda, p_limite: limite});
      if (eUso) { console.warn('ia_contar', eUso.message); return erro(500, 'Não foi possível conferir o limite de uso da IA.'); }
      if (Number(usados) < 0) return erro(429, `Você chegou ao limite de ${limite} leituras com IA hoje. Amanhã libera de novo.`);
      const r = await gemini([{inline_data: {mime_type: tipo, data: dados}}, {text: promptBoletim(String(b.especie || '').slice(0, 80), String(b.cientifico || '').slice(0, 80), grupos)}], esquemaBoletim(grupos));
      await adm.rpc('ia_tokens', {p_user: quem.user.id, p_entrada: r.entrada, p_saida: r.saida}).then(() => {}, () => {});
      return resposta(200, {ok: true, modelo: r.modelo, dados: normalizarBoletim(r.dados, grupos), usados: Number(usados), limite});
    }
    if (b.acao === 'perguntar') {
      const adm = createClient(Deno.env.get('SUPABASE_URL')!, chaveSecreta(), {auth: {persistSession: false, autoRefreshToken: false}});
      const limite = Number(Deno.env.get('IA_LIMITE_DIA')) || 50;
      const {data: usados, error: eUso} = await adm.rpc('ia_contar', {p_user: quem.user.id, p_farm: fazenda, p_limite: limite});
      if (eUso) { console.warn('ia_contar', eUso.message); return erro(500, 'Não foi possível conferir o limite de uso da IA.'); }
      if (Number(usados) < 0) return erro(429, `Você chegou ao limite de ${limite} usos da IA hoje. Amanhã libera de novo.`);
      const r = await perguntar(b, '', adm);
      await adm.rpc('ia_tokens', {p_user: quem.user.id, p_entrada: r.entrada, p_saida: r.saida}).then(() => {}, () => {});
      return resposta(200, {ok: true, modelo: r.modelo, resposta: r.resposta, acoes: r.acoes, fontes: r.fontes, modo: r.modo, guia: (r as {guia?: boolean}).guia || false, oficiais: r.oficiais, usados: Number(usados), limite});
    }
    if (b.acao === 'foto') {
      const adm = createClient(Deno.env.get('SUPABASE_URL')!, chaveSecreta(), {auth: {persistSession: false, autoRefreshToken: false}});
      const limite = Number(Deno.env.get('IA_LIMITE_DIA')) || 50;
      const {data: usados, error: eUso} = await adm.rpc('ia_contar', {p_user: quem.user.id, p_farm: fazenda, p_limite: limite});
      if (eUso) { console.warn('ia_contar', eUso.message); return erro(500, 'Não foi possível conferir o limite de uso da IA.'); }
      if (Number(usados) < 0) return erro(429, `Você chegou ao limite de ${limite} usos da IA hoje. Amanhã libera de novo.`);
      const r = await diagnosticar(b, '', adm);
      await adm.rpc('ia_tokens', {p_user: quem.user.id, p_entrada: r.entrada, p_saida: r.saida}).then(() => {}, () => {});
      return resposta(200, {ok: true, modelo: r.modelo, resposta: r.resposta, diagnostico: r.diagnostico, oficiais: r.oficiais, fontes: r.fontes, usados: Number(usados), limite});
    }
    if (b.acao === 'falar') {
      const texto = String(b.texto || '').slice(0, 4000);
      if (!texto.trim()) return erro(400, 'Nada para ler.');
      const adm = createClient(Deno.env.get('SUPABASE_URL')!, chaveSecreta(), {auth: {persistSession: false, autoRefreshToken: false}});
      const limite = Number(Deno.env.get('IA_VOZ_LIMITE_DIA')) || 150;
      const {data: usados, error: eUso} = await adm.rpc('ia_contar_voz', {p_user: quem.user.id, p_farm: fazenda, p_limite: limite});
      if (eUso) { console.warn('ia_contar_voz', eUso.message); return erro(500, 'Não foi possível conferir o limite de uso da voz.'); }
      if (Number(usados) < 0) return erro(429, 'Você chegou ao limite de respostas em voz hoje. Amanhã libera de novo.');
      const r = await falar(texto);
      await adm.rpc('ia_tokens', {p_user: quem.user.id, p_entrada: r.entrada, p_saida: r.saida}).then(() => {}, () => {});
      return new Response(r.bytes, {status: 200, headers: {...cors, 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store'}});
    }
    return erro(400, 'Ação desconhecida.');
  } catch (e) {
    const st = (e as {status?: number}).status;
    if (!st) console.error(e);
    return erro(st || 500, st ? (e as Error).message : 'Erro na IA. Tente de novo.');
  }
});
