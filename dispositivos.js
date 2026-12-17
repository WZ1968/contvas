// ============================================================
//  dispositivos.js — registro de dispositivos e barramentos
//
//  Modela o mundo físico de forma genérica:
//    site        -> cliente/unidade (ex.: "prefeitura", "condominio-a")
//    barramento  -> rede de comunicação (mqtt, rs485, lora, mesh, http, ...)
//    dispositivo -> nó físico (esp32, sensor, atuador, relé, hidrômetro...)
//    canal       -> variável publicada pelo dispositivo (vazao_lpm, nivel_pct...)
//    comando     -> ações que o dispositivo aceita (ligar, desligar, reboot...)
//
//  Cada dispositivo pode pertencer a um site (multi-tenant) e a um
//  barramento. A comunicação concreta (MQTT/RS485/LoRa/...) é responsabilidade
//  de um "driver" que o server.js registra. Aqui só se descreve e se guarda
//  estado/última leitura — assim adicionar um novo meio de rede NÃO pede mexer
//  no resto do código.
//
//  Persistência: data/dispositivos.json (config editável)
//                data/estado-dispositivos.json (última leitura, saúde, etc.)
// ============================================================

const path = require('path');
const { slug, diaISO, lerJSON, gravarJSON } = require('./ferramentas');

// Tipos de barramento suportados nativamente (extensível via config)
const BARRAMENTOS = {
  mqtt:  { nome: 'MQTT',      desc: 'Wi-Fi/Ethernet via broker MQTT',          parametros: ['host', 'porta', 'topico_base', 'usuario', 'tls'] },
  rs485: { nome: 'RS-485',    desc: 'Barramento serial industrial (Modbus)',    parametros: ['porta', 'baud', 'paridade', 'escravo'] },
  lora:  { nome: 'LoRa/LoRaWAN', desc: 'Longo alcance, baixo consumo',          parametros: ['frequencia', 'app_eui', 'dev_eui', 'spreading'] },
  mesh:  { nome: 'ESP-NOW / Mesh', desc: 'Rede mesh entre ESP32 (ponto a ponto)', parametros: ['canal', 'chave', 'no_coordenador'] },
  http:  { nome: 'HTTP/Webhook', desc: 'Dispositivo publica via HTTP',           parametros: ['url', 'token'] },
  serial:{ nome: 'Serial/USB',  desc: 'Ligado via USB/COM no gateway',          parametros: ['porta', 'baud'] },
};

// Tipos de dispositivo suportados nativamente (extensível via config)
const TIPOS = {
  hidrometro: { nome: 'Hidrômetro',       canais: ['vazao_lpm', 'total_l'], comandos: ['reset'] },
  sensor:     { nome: 'Sensor genérico',  canais: [], comandos: [] },
  temperatura:{ nome: 'Sensor de temperatura', canais: ['temp_c'], comandos: [] },
  umidade:    { nome: 'Sensor de umidade',     canais: ['umid_pct'], comandos: [] },
  pressao:    { nome: 'Sensor de pressão',     canais: ['pres_hpa'], comandos: [] },
  nivel:      { nome: 'Sensor de nível (caixa/cisterna)', canais: ['nivel_pct', 'dist_cm'], comandos: [] },
  bomba:      { nome: 'Motobomba',        canais: ['estado', 'corrente_a', 'horas'], comandos: ['ligar', 'desligar', 'reset'] },
  rele:       { nome: 'Relé / atuador',   canais: ['estado'], comandos: ['ligar', 'desligar', 'pulsar'] },
  esp32:      { nome: 'Controlador ESP32',canais: ['rssi', 'ip', 'uptime'], comandos: ['reset', 'wifi', 'reboot'] },
};

function criarDispositivos (opts = {}) {
  const log = opts.log || ((...a) => console.log('[DISP]', ...a));
  const dataDir = opts.dataDir || path.join(__dirname, 'data');
  const arquivoConfig = opts.arquivoConfig || path.join(dataDir, 'dispositivos.json');
  const arquivoEstado = opts.arquivoEstado || path.join(dataDir, 'estado-dispositivos.json');

  // Dispositivo padrão: preserva a configuração atual do CONTROL_VAS
  const padraoBase = opts.dispositivoPadrao || {
    id: 'principal',
    nome: 'Hidrômetro principal',
    tipo: 'hidrometro',
    site: opts.sitePadrao || 'default',
    barramento: 'mqtt-padrao',
    endereco: opts.enderecoPadrao || 'contvas/hidrometro',
    ativo: true,
  };

  const barraPadrao = opts.barramentoPadrao || {
    id: 'mqtt-padrao',
    tipo: 'mqtt',
    nome: 'Broker MQTT principal',
    parametros: {},
    ativo: true,
  };

  // ---------- estado em memória ----------
  const dispositivos = new Map();   // id -> config
  const barramentos = new Map();    // id -> config
  const estadoDispositivo = new Map(); // id -> { vistoEm, online, ultimaLeitura, contadores, comandos }

  // ---------- carga inicial ----------
  function carregar () {
    const cfg = lerJSON(arquivoConfig, null);

    // Barramentos
    if (cfg && Array.isArray(cfg.barramentos)) {
      for (const b of cfg.barramentos) {
        if (b && b.id) barramentos.set(b.id, { ...b });
      }
    }
    if (!barramentos.has(barraPadrao.id)) barramentos.set(barraPadrao.id, { ...barraPadrao });

    // Dispositivos
    if (cfg && Array.isArray(cfg.dispositivos)) {
      for (const d of cfg.dispositivos) {
        if (d && d.id) dispositivos.set(d.id, { ...d });
      }
    }
    if (!dispositivos.has(padraoBase.id)) dispositivos.set(padraoBase.id, { ...padraoBase });

    // Estado salvo
    const est = lerJSON(arquivoEstado, null);
    if (est && typeof est === 'object') {
      for (const [id, e] of Object.entries(est)) {
        if (e && typeof e === 'object') estadoDispositivo.set(id, e);
      }
    }
    log('carregados', dispositivos.size, 'dispositivos e', barramentos.size, 'barramentos');
  }

  function salvarConfig () {
    gravarJSON(arquivoConfig, {
      _versao: 1,
      atualizadoEm: new Date().toISOString(),
      barramentos: [...barramentos.values()],
      dispositivos: [...dispositivos.values()],
    });
  }

  function salvarEstado () {
    const out = {};
    for (const [id, e] of estadoDispositivo) out[id] = e;
    gravarJSON(arquivoEstado, out);
  }

  // ---------- CRUD barramentos ----------
  function listarBarramentos () {
    return [...barramentos.values()].map((b) => {
      const nDisp = [...dispositivos.values()].filter((d) => d.barramento === b.id).length;
      return { ...b, tiposConhecidos: Object.keys(BARRAMENTOS), dispositivos: nDisp };
    });
  }

  function obterBarramento (id) { return barramentos.get(id) || null; }

  function criarBarramento (b) {
    if (!b || !b.id) throw new Error('barramento precisa de id');
    const existente = barramentos.get(b.id);
    if (existente) throw new Error('barramento já existe: ' + b.id);
    const novo = {
      id: slug(b.id),
      tipo: String(b.tipo || 'mqtt').toLowerCase(),
      nome: String(b.nome || b.id),
      parametros: (b.parametros && typeof b.parametros === 'object') ? { ...b.parametros } : {},
      ativo: b.ativo !== false,
      criadoEm: new Date().toISOString(),
    };
    barramentos.set(novo.id, novo);
    salvarConfig();
    log('barramento criado:', novo.id, '(' + novo.tipo + ')');
    return novo;
  }

  function atualizarBarramento (id, patch = {}) {
    const b = barramentos.get(id);
    if (!b) throw new Error('barramento não encontrado: ' + id);
    const atualizado = {
      ...b,
      ...(patch.nome !== undefined ? { nome: String(patch.nome) } : {}),
      ...(patch.tipo !== undefined ? { tipo: String(patch.tipo).toLowerCase() } : {}),
      ...(patch.parametros !== undefined ? { parametros: { ...(patch.parametros || {}) } } : {}),
      ...(patch.ativo !== undefined ? { ativo: patch.ativo !== false } : {}),
      atualizadoEm: new Date().toISOString(),
    };
    barramentos.set(id, atualizado);
    salvarConfig();
    return atualizado;
  }

  function removerBarramento (id) {
    if (!barramentos.has(id)) return false;
    const emUso = [...dispositivos.values()].filter((d) => d.barramento === id).length;
    if (emUso > 0) throw new Error('barramento em uso por ' + emUso + ' dispositivo(s)');
    barramentos.delete(id);
    salvarConfig();
    return true;
  }

  // ---------- CRUD dispositivos ----------
  function listarDispositivos (filtro = {}) {
    let arr = [...dispositivos.values()];
    if (filtro.site) arr = arr.filter((d) => d.site === filtro.site);
    if (filtro.tipo) arr = arr.filter((d) => d.tipo === filtro.tipo);
    if (filtro.barramento) arr = arr.filter((d) => d.barramento === filtro.barramento);
    return arr.map((d) => ({ ...d, estado: estadoDispositivo.get(d.id) || null }));
  }

  function obterDispositivo (id) {
    const d = dispositivos.get(id);
    if (!d) return null;
    return { ...d, estado: estadoDispositivo.get(id) || null };
  }

  function criarDispositivo (d) {
    if (!d || !d.id) throw new Error('dispositivo precisa de id');
    const id = slug(d.id);
    if (dispositivos.has(id)) throw new Error('dispositivo já existe: ' + id);
    const novo = {
      id,
      nome: String(d.nome || id),
      tipo: String(d.tipo || 'sensor').toLowerCase(),
      site: d.site ? slug(d.site) : (padraoBase.site || 'default'),
      barramento: d.barramento || barraPadrao.id,
      endereco: d.endereco || '',
      canais: Array.isArray(d.canais) ? d.canais.map(String) : (TIPOS[String(d.tipo || '').toLowerCase()]?.canais || []),
      comandos: Array.isArray(d.comandos) ? d.comandos.map(String) : (TIPOS[String(d.tipo || '').toLowerCase()]?.comandos || []),
      meta: (d.meta && typeof d.meta === 'object') ? { ...d.meta } : {},
      ativo: d.ativo !== false,
      criadoEm: new Date().toISOString(),
    };
    if (!barramentos.has(novo.barramento)) barramentos.set(novo.barramento, { ...barraPadrao, id: novo.barramento, nome: novo.barramento });
    dispositivos.set(id, novo);
    salvarConfig();
    log('dispositivo criado:', id, '(' + novo.tipo + ')');
    return novo;
  }

  function atualizarDispositivo (id, patch = {}) {
    const d = dispositivos.get(id);
    if (!d) throw new Error('dispositivo não encontrado: ' + id);
    const atualizado = {
      ...d,
      ...(patch.nome !== undefined ? { nome: String(patch.nome) } : {}),
      ...(patch.tipo !== undefined ? { tipo: String(patch.tipo).toLowerCase() } : {}),
      ...(patch.site !== undefined ? { site: slug(patch.site) } : {}),
      ...(patch.barramento !== undefined ? { barramento: patch.barramento } : {}),
      ...(patch.endereco !== undefined ? { endereco: String(patch.endereco) } : {}),
      ...(patch.canais !== undefined && Array.isArray(patch.canais) ? { canais: patch.canais.map(String) } : {}),
      ...(patch.comandos !== undefined && Array.isArray(patch.comandos) ? { comandos: patch.comandos.map(String) } : {}),
      ...(patch.meta !== undefined && patch.meta !== null && typeof patch.meta === 'object' ? { meta: { ...patch.meta } } : {}),
      ...(patch.ativo !== undefined ? { ativo: patch.ativo !== false } : {}),
      atualizadoEm: new Date().toISOString(),
    };
    dispositivos.set(id, atualizado);
    salvarConfig();
    return atualizado;
  }

  function removerDispositivo (id) {
    if (!dispositivos.has(id)) return false;
    dispositivos.delete(id);
    estadoDispositivo.delete(id);
    salvarConfig();
    salvarEstado();
    return true;
  }

  // ---------- leitura / estado ----------
  // Registra uma leitura vinda de qualquer origem (MQTT, RS485, LoRa, HTTP...)
  // e devolve o registro enriquecido. O server.js chama isso ao receber um pacote.
  function registrarLeitura (id, dados, meta = {}) {
    const d = dispositivos.get(id);
    if (!d) return null;
    const e = estadoDispositivo.get(id) || {
      vistoEm: null,
      online: false,
      ultimaLeitura: null,
      contadores: {},
      comandos: [],
    };
    const agora = Date.now();
    e.vistoEm = agora;
    e.online = true;
    e.ultimaLeitura = dados || {};
    e.contadores = e.contadores || {};
    e.contadores.leituras = (e.contadores.leituras || 0) + 1;
    e.contadores.ultimosCanais = e.contadores.ultimosCanais || {};
    for (const [k, v] of Object.entries(dados || {})) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        e.contadores.ultimosCanais[k] = {
          valor: v,
          vistoEm: agora,
          minimo: e.contadores.ultimosCanais[k] ? Math.min(e.contadores.ultimosCanais[k].minimo, v) : v,
          maximo: e.contadores.ultimosCanais[k] ? Math.max(e.contadores.ultimosCanais[k].maximo, v) : v,
        };
      }
    }
    if (meta && meta.origem) e.origem = meta.origem;
    estadoDispositivo.set(id, e);
    return { id, estado: e, dispositivo: d };
  }

  function registrarComando (id, comando, valor) {
    const e = estadoDispositivo.get(id);
    if (!e) return false;
    e.comandos = Array.isArray(e.comandos) ? e.comandos : [];
    e.comandos.push({ comando: String(comando), valor: valor ?? null, quando: Date.now() });
    if (e.comandos.length > 100) e.comandos.splice(0, e.comandos.length - 100);
    return true;
  }

  function marcarOffline (id, agora = Date.now()) {
    const e = estadoDispositivo.get(id);
    if (!e) return false;
    e.online = false;
    e.vistoEm = agora;
    return true;
  }

  // Dispositivos com último contato mais velho que `timeoutMs`
  function offlineApos (timeoutMs, agora = Date.now()) {
    const out = [];
    for (const d of dispositivos.values()) {
      const e = estadoDispositivo.get(d.id);
      if (!e || !e.vistoEm) continue;
      if ((agora - e.vistoEm) > timeoutMs) {
        if (e.online) e.online = false;
        out.push({ id: d.id, nome: d.nome, vistoEm: e.vistoEm });
      }
    }
    return out;
  }

  function resolverPorEndereco (endereco) {
    for (const d of dispositivos.values()) {
      if (d.endereco === endereco) return d;
    }
    return null;
  }

  function stats () {
    const porTipo = {};
    const porSite = {};
    const porBarramento = {};
    for (const d of dispositivos.values()) {
      porTipo[d.tipo] = (porTipo[d.tipo] || 0) + 1;
      porSite[d.site || 'default'] = (porSite[d.site || 'default'] || 0) + 1;
      porBarramento[d.barramento || 'sem'] = (porBarramento[d.barramento || 'sem'] || 0) + 1;
    }
    return {
      totalDispositivos: dispositivos.size,
      totalBarramentos: barramentos.size,
      porTipo,
      porSite,
      porBarramento,
      tipos: Object.keys(TIPOS),
      barramentosConhecidos: Object.keys(BARRAMENTOS),
    };
  }

  carregar();

  return {
    // config (re)load
    carregar, salvarConfig, salvarEstado,
    // barramentos
    listarBarramentos, obterBarramento, criarBarramento, atualizarBarramento, removerBarramento,
    // dispositivos
    listarDispositivos, obterDispositivo, criarDispositivo, atualizarDispositivo, removerDispositivo,
    // estado
    registrarLeitura, registrarComando, marcarOffline, offlineApos, resolverPorEndereco,
    stats,
    // catálogos
    TIPOS, BARRAMENTOS,
    // caminhos (útil em testes)
    arquivos: { config: arquivoConfig, estado: arquivoEstado },
  };
}

module.exports = { criarDispositivos, TIPOS, BARRAMENTOS };
