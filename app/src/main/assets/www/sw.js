// Versão nova: baixa todos os arquivos direto do servidor (cache "reload"), sem reaproveitar cópias antigas do navegador
const CACHE = "agro-ops-v231";
const ASSETS = ["./", "index.html", "styles.css", "splash.js", "img/nexus-globo.jpg", "app.js", "sugestoes.js", "lib/jspdf.umd.min.js", "relatorio-pdf.js", "pesagens-relatorio.js", "grupo.js", "icones.js", "avaliador.js", "inteligencia.js", "afericao.js", "inspecao.js", "agendaaf.js", "secagem.js", "gastos.js", "estoque.js", "ubs.js", "combustivel.js", "financeiro.js", "producao.js", "orcamento.js", "lib/qrcode.js", "lib/webp/webp_enc.js", "lib/webp/webp_enc.wasm", "rastreio.js", "campo.js", "nfe.js", "sync.js", "nuvem.js", "mapa.js", "lcdpr.js", "graficos.js", "automacao.js", "alertas.js", "comparativo.js", "graos.js", "taras.js", "referencias.js", "fotos.js", "agronomo.js", "lavoura.js", "mapa-tempo.js", "clima-fazenda.js", "clima.js", "implementos.js", "manutplano.js", "manutcheck.js", "manutpedido.js", "manutind.js", "produtos.js", "revisarmaq.js", "catmaq.js", "talhaomapa.js", "pontos.js", "roteiros.js", "rastro.js", "zonas.js", "solo-temp.js", "pecas.js", "catpdf.js", "compras.js", "agil.js", "sefaz.js", "lib/jsqr/jsqr.min.js", "conferencia.js", "inicio.js", "previas.js", "sede.js", "culturas.js", "inicio-cartoes.js", "mapa-inicio.js", "proprietario.js", "lib/leaflet/leaflet.js", "lib/leaflet/leaflet.css", "visual.js", "tecnico.js", "campo-auto.js", "trava.js", "divisao.js", "padroes-sementes.js", "laboratorio.js", "ia-boletim.js", "ia-assistente.js", "edy.js", "edy-globo.js", "praticidade.js", "conferir.js", "acabamento.js", "armazem.js", "img/edy-globo.mp4", "img/edy-globo.jpg", "termo-sementes.js", "catalogo.js", "maqconfig.js", "pontas.js", "dados/pontas.json", "dados/regras-afericao.json", "dados/catalogo-modelos.json", "dados/finame.json", "dados/marcas.json", "manifest.webmanifest", "icon.svg", "img/centro-operacoes.jpg", "img/logo-nexus.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"];
self.addEventListener("install", event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS.map(a => new Request(a, {cache: "reload"})))).then(() => self.skipWaiting())));
self.addEventListener("activate", event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET" || !event.request.url.startsWith(self.location.origin)) return;
  // Cache primeiro (abre rápido mesmo com sinal fraco); a cópia é atualizada pela rede em segundo plano para a próxima abertura
  const rede = fetch(event.request.mode === "navigate" ? event.request.url : event.request, {cache: "no-cache"}).then(response => {
    if (!response.ok) return response;
    const copy = response.clone();
    return caches.open(CACHE).then(cache => cache.put(event.request, copy)).then(() => response, () => response);
  });
  event.waitUntil(rede.catch(() => {}));
  event.respondWith(caches.match(event.request, {ignoreSearch: true}).then(cached => cached || rede.catch(() => caches.match("index.html"))));
});
// Toque na notificação de alerta: abre (ou traz para frente) o MercaPlant na tela do aviso
self.addEventListener("notificationclick", event => {
  event.notification.close();
  // Botão da notificação (ex.: "Ver previsão") leva à tela dele; o toque no corpo, à tela do aviso
  const d = event.notification.data || {}, botao = /^r\d$/.test(event.action || "") ? d.rotas?.[Number(event.action.slice(1))] : "";
  const rota = String(botao || d.rota || "inicio").replace(/[^a-z0-9/_-]/gi, "");
  const url = new URL("./#/" + rota, self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({type: "window", includeUncontrolled: true}).then(lista => {
    const aberto = lista.find(c => c.url.startsWith(self.registration.scope));
    if (aberto) return aberto.focus().then(c => c.navigate ? c.navigate(url) : c);
    return self.clients.openWindow(url);
  }));
});
