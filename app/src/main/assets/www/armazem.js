/* Armazém do aparelho (1.2.29-beta18).
   Os dados grandes (banco da fazenda, base da sincronização, cofres de outras fazendas e cópias de segurança)
   ficam no IndexedDB do próprio aparelho: funciona sem internet e o limite é o espaço livre do celular,
   não os ~5 milhões de caracteres do localStorage. O resto (preferências pequenas) continua no localStorage.
   O app continua lendo e gravando de forma síncrona: tudo é lido para a memória antes de os scripts do app
   rodarem, e cada gravação vai para o IndexedDB logo em seguida (a mais recente de cada chave).
   Na primeira abertura, o que estava no localStorage é copiado para cá e só depois de gravado é apagado de lá.
   Sem IndexedDB (aparelho muito antigo ou navegação privada), tudo continua no localStorage como antes. */
(function () {
  'use strict';
  const GRANDE = /^(agro-db-|agro-nuvem-base$|agro-cofre-)/;
  const mem = new Map(), pend = new Map(); // pend: chave → texto (gravar) ou null (apagar)
  let banco = null, ativo = false, gravando = false, parado = false;

  const ls = {
    chaves() { const l = []; try { for (let i = 0; i < localStorage.length; i++) l.push(localStorage.key(i)); } catch { /* sem localStorage */ } return l; },
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignora */ } }
  };
  const abrir = () => new Promise((ok, erro) => {
    const r = indexedDB.open('mercaplant', 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('kv')) r.result.createObjectStore('kv'); };
    r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error); r.onblocked = () => erro(new Error('bloqueado'));
  });
  const lerTudo = () => new Promise((ok, erro) => {
    const out = new Map(), t = banco.transaction('kv', 'readonly'), c = t.objectStore('kv').openCursor();
    c.onsuccess = () => { const cur = c.result; if (cur) { out.set(String(cur.key), cur.value); cur.continue(); } else ok(out); };
    c.onerror = () => erro(c.error);
  });
  const gravarLote = itens => new Promise((ok, erro) => {
    const t = banco.transaction('kv', 'readwrite'), s = t.objectStore('kv');
    for (const [k, v] of itens) { if (v === null) s.delete(k); else s.put(v, k); }
    t.oncomplete = () => ok(); t.onerror = () => erro(t.error); t.onabort = () => erro(t.error || new Error('gravação cancelada'));
  });
  // Grava o que está pendente; se chegar coisa nova enquanto grava, grava de novo em seguida
  function descarregar() {
    if (gravando || !pend.size || !banco) return;
    const itens = [...pend]; pend.clear(); gravando = true;
    gravarLote(itens).then(() => { gravando = false; descarregar(); }, e => {
      gravando = false;
      for (const [k, v] of itens) if (!pend.has(k)) pend.set(k, v); // tenta de novo na próxima gravação
      console.error('armazém:', e);
      try { window.showToast?.('Não foi possível gravar os dados no aparelho. Libere espaço no celular.', true); } catch { /* ignora */ }
    });
  }
  // Maior data de alteração dentro do texto do banco (decide qual cópia é a mais nova, se houver duas)
  const maiorMod = s => { let m = 0; for (const x of String(s || '').matchAll(/"_mod":(\d+)/g)) m = Math.max(m, +x[1]); return m; };

  window.mpArmazem = {
    get ativo() { return ativo; },
    cuida: k => ativo && GRANDE.test(k),
    get(k) { return mem.has(k) ? mem.get(k) : ls.get(k); },
    set(k, v) { v = String(v); mem.set(k, v); if (parado) return true; pend.set(k, v); ls.del(k); queueMicrotask(descarregar); return true; },
    del(k) { mem.delete(k); if (parado) return; pend.set(k, null); ls.del(k); queueMicrotask(descarregar); },
    get parado() { return parado; },
    chaves() { return [...new Set([...ls.chaves(), ...(ativo ? mem.keys() : [])])]; },
    tamanho() { let n = 0; for (const v of mem.values()) n += v.length; return n; },
    descarregar
  };
  // Grava o pendente ao sair ou ir para segundo plano
  addEventListener('pagehide', descarregar);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') descarregar(); });

  async function iniciar() {
    if (!window.indexedDB) return;
    banco = await abrir();
    for (const [k, v] of await lerTudo()) mem.set(k, v);
    // Copia do localStorage o que ainda está lá (primeira abertura, ou gravado por uma versão anterior do app)
    const migrar = [];
    for (const k of ls.chaves()) {
      if (!GRANDE.test(k)) continue;
      const v = ls.get(k); if (v == null) continue;
      if (!mem.has(k) || (k === 'agro-db-v1' && maiorMod(v) > maiorMod(mem.get(k)))) { mem.set(k, v); migrar.push([k, v]); }
      else migrar.push([k, undefined]); // a cópia daqui já é a mais nova: só limpa o localStorage
    }
    const gravar = migrar.filter(([, v]) => v !== undefined);
    if (gravar.length) await gravarLote(gravar);
    for (const [k] of migrar) ls.del(k); // só depois de gravado no IndexedDB
    ativo = true;
    try { navigator.storage?.persist?.(); } catch { /* o navegador decide */ }
  }

  // Os scripts do app rodam depois que os dados estão na memória. Os avisos de “página carregada” que eles
  // registram são guardados e entregues na ordem, depois do último script (a página já terá carregado).
  function carregarScripts() {
    const lista = [...document.querySelectorAll('script[type="mp/adiado"]')].map(s => s.getAttribute('src'));
    const fila = {DOMContentLoaded: [], load: []}, original = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (tipo, fn, op) {
      const alvo = this ?? window; // addEventListener(...) solto, em modo estrito, chega sem “this”: é a janela
      if ((alvo === window || alvo === document) && tipo in fila && typeof fn === 'function') { fila[tipo].push([alvo, fn]); return; }
      return original.call(alvo, tipo, fn, op);
    };
    const fim = () => {
      EventTarget.prototype.addEventListener = original;
      try { umaAbaSo(); } catch (e) { console.warn(e); }
      const chamar = tipo => { for (const [alvo, fn] of fila[tipo]) { try { fn.call(alvo, new Event(tipo)); } catch (e) { console.error(e); } } };
      chamar('DOMContentLoaded');
      if (document.readyState === 'complete') chamar('load'); else original.call(window, 'load', () => chamar('load'));
    };
    if (!lista.length) return fim();
    lista.forEach((src, i) => {
      const s = document.createElement('script'); s.src = src; s.async = false;
      if (i === lista.length - 1) { s.onload = fim; s.onerror = fim; }
      document.body.appendChild(s);
    });
  }
  // Uma aba de cada vez: quando o app abre em outra aba (no computador), esta para de gravar e avisa.
  // Duas abas gravando o banco inteiro apagavam o que a outra tinha lançado (a última a gravar vencia).
  function umaAbaSo() {
    if (!ativo || typeof BroadcastChannel !== 'function') return;
    const eu = Math.random().toString(36).slice(2), canal = new BroadcastChannel('mercaplant-abas');
    canal.onmessage = e => {
      if (e.data?.tipo !== 'assumi' || e.data.id === eu || parado) return;
      descarregar(); parado = true;
      const d = document.createElement('div'); d.id = 'mpAbaParada';
      d.setAttribute('style', 'position:fixed;inset:0;z-index:99999;display:grid;place-items:center;background:rgba(15,23,42,.72);padding:24px;font-family:system-ui,sans-serif');
      d.innerHTML = '<div style="max-width:420px;background:#fff;color:#0f172a;border-radius:18px;padding:22px 22px 18px;box-shadow:0 20px 50px rgba(0,0,0,.3)">'
        + '<h2 style="margin:0 0 8px;font-size:1.2rem">O MercaPlant foi aberto em outra aba</h2>'
        + '<p style="margin:0 0 16px;line-height:1.45;color:#334155">Esta aba parou de gravar para uma não apagar o que a outra lançou. Continue na outra aba ou use esta (ela carrega os dados mais novos).</p>'
        + '<button type="button" style="width:100%;padding:13px;border:0;border-radius:12px;background:#15803d;color:#fff;font-weight:700;font-size:1rem">Usar nesta aba</button></div>';
      d.querySelector('button').onclick = () => location.reload();
      document.body.appendChild(d);
    };
    canal.postMessage({tipo: 'assumi', id: eu});
  }

  iniciar().catch(e => { ativo = false; console.warn('IndexedDB indisponível; dados no localStorage', e); }).finally(carregarScripts);
})();
