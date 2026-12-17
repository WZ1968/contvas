// ============================================================
//  eventos.js — barramento de eventos em memória
//  Permite que novos módulos (dispositivos, dashboards, integrações,
//  alarmes, n8n/webhook, etc.) se conectem sem alterar o server.js
//  a cada nova funcionalidade.
//
//  Uso:
//    const bus = criarEventos();
//    bus.on('leitura', (ev) => { ... });
//    bus.emit('leitura', { dispositivo: 'principal', dados: {...} });
//
//  Vantagens:
//    - desacopla produtores (MQTT, serial, webhook) de consumidores
//      (dashboards, alarmes, pushes, histórico);
//    - permite adicionar qualquer fonte de dados nova sem tocar no core.
// ============================================================

function criarEventos (opts = {}) {
  const log = opts.log || ((...a) => console.log('[EVENTOS]', ...a));
  const maxListeners = Number(opts.maxListeners || 50);
  const ouvintes = new Map();     // evento -> [fn]
  const contagem = new Map();     // evento -> total emitido (métricas)
  const ultimos = new Map();      // evento -> último payload (para debug)

  function on (nome, fn) {
    if (typeof nome !== 'string' || typeof fn !== 'function') {
      throw new Error('eventos.on: esperado (nome:string, fn:function)');
    }
    if (!ouvintes.has(nome)) ouvintes.set(nome, []);
    const arr = ouvintes.get(nome);
    if (arr.length >= maxListeners) {
      log('muitos ouvintes para', nome, '— ignorando adicional');
      return () => {};
    }
    arr.push(fn);
    return () => off(nome, fn);
  }

  function once (nome, fn) {
    let off = null;
    off = on(nome, (payload) => { try { off && off(); } catch (e) {} fn(payload); });
    return off;
  }

  function off (nome, fn) {
    const arr = ouvintes.get(nome);
    if (!arr) return false;
    const i = arr.indexOf(fn);
    if (i < 0) return false;
    arr.splice(i, 1);
    if (arr.length === 0) ouvintes.delete(nome);
    return true;
  }

  // Dispara um evento. Cada ouvinte recebe uma cópia rasa do payload
  // para que um não sobrescreva o outro por engano.
  function emit (nome, payload) {
    contagem.set(nome, (contagem.get(nome) || 0) + 1);
    ultimos.set(nome, payload);
    const arr = ouvintes.get(nome);
    if (!arr || arr.length === 0) return 0;
    let ok = 0;
    for (const fn of arr.slice()) {
      try { fn(payload); ok++; }
      catch (e) { log('ouvinte de', nome, 'falhou:', e.message); }
    }
    return ok;
  }

  function stats () {
    const eventos = {};
    for (const [k, v] of contagem) eventos[k] = v;
    const ativos = {};
    for (const [k, v] of ouvintes) ativos[k] = v.length;
    return { eventos, ouvintes: ativos };
  }

  function ultimo (nome) { return ultimos.get(nome); }

  return { on, once, off, emit, stats, ultimo };
}

module.exports = { criarEventos };
