// ============================================================
//  CONTROL_VAS - servidor do app (ponte MQTT <-> paginas web)
//  - Conecta no broker uma unica vez
//  - Guarda o ultimo estado publicado pelo ESP
//  - Expoe API REST para o navegador/celular (nao precisa MQTT)
//  - Recebe comandos (reset MQTT, trocar WiFi) e publica no ESP
// ============================================================

const express = require('express');
const mqtt = require('mqtt');
const path = require('path');
const os = require('os');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { criarAlarme } = require('./alarme');
const { criarEventos } = require('./eventos');
const { criarDispositivos } = require('./dispositivos');
const { criarDashboards } = require('./dashboards');
const { criarSites } = require('./sites');

// ---------- Plataforma de expansão ----------
// Barramento de eventos (desacopla fontes x consumidores)
const eventos = criarEventos();

// Data dir é computado abaixo (DATA_DIR); os registros leem dele.
const _dataDirExpand = process.env.DATA_DIR || path.join(__dirname, 'data');

const PORT = process.env.PORT || 8080;
const HTTPS_PORT = process.env.HTTPS_PORT || 8443;

// Certificado local (opcional) -> permite instalar o app no celular (Chrome exige HTTPS)
// Em producao (EasyPanel/reverse proxy) o TLS e feito pelo proxy -> defina HTTPS=0
let tlsOptions = null;
const CERT_DIR = process.env.CERT_DIR || path.join(__dirname, 'certs');
try {
  if (String(process.env.HTTPS || '1') === '0') {
    console.log('[HTTPS] desativado por HTTPS=0 (TLS do proxy)')
  } else {
    const key = path.join(CERT_DIR, 'key.pem');
    const cert = path.join(CERT_DIR, 'cert.pem');
    if (fs.existsSync(key) && fs.existsSync(cert)) {
      tlsOptions = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
    }
  }
} catch (e) {
  console.log('[HTTPS] certificado nao carregado:', e.message);
}
const MQTT_HOST = process.env.MQTT_HOST || 'broker.hivemq.com';
const MQTT_PORT = Number(process.env.MQTT_PORT || 1883);
const TOPIC_BASE = process.env.MQTT_TOPIC_BASE || 'contvas/hidrometro';
const TOPIC_DADOS = TOPIC_BASE + '/dados';
const TOPIC_RESET = TOPIC_BASE + '/reset';
const TOPIC_WIFI = TOPIC_BASE + '/wifi';
const TOPIC_ALARME = TOPIC_BASE + '/alarme';   // estado do alarme p/ ESP32 + replicas

// ---------- Estado em memoria ----------
const estado = {
  conectado: false,
  ultimaMensagem: null,   // Date ISO da ultima mensagem recebida
  dados: {},              // ultimo JSON publicado pelo ESP
  erroMqtt: null,
  topic: TOPIC_DADOS,
  broker: MQTT_HOST + ':' + MQTT_PORT,
};

// ---------- Alarme de vazao anormal / provavel rompimento ----------
const alarme = criarAlarme({
  MIN_DIAS_APRENDIZADO: Number(process.env.ALARME_MIN_DIAS || 7),
  LIMIAR_AMARELO: Number(process.env.ALARME_LIMIAR_AMARELO || 1.6),
  LIMIAR_VERMELHO_DIA: Number(process.env.ALARME_LIMIAR_VERMELHO_DIA || 5.0),
  LIMIAR_VERMELHO_VAZAO: Number(process.env.ALARME_LIMIAR_VERMELHO_VAZAO || 4.0),
  JANELA_ROMPIMENTO_MS: Number(process.env.ALARME_JANELA_MS || 2 * 60 * 60 * 1000),
  JANELA_ROMPIMENTO_MIN: Number(process.env.ALARME_JANELA_MIN || 0),
  MIN_PICO_VAZAO_LPM: Number(process.env.ALARME_MIN_PICO_LPM || 2.0),
  LITROS_MINIMOS_ROMPIMENTO: Number(process.env.ALARME_MIN_LITROS || 30),
});
let ultimoNivelAlarme = 'verde';

// ---------- MQTT ----------
const MQTT_USER = process.env.MQTT_USER || '';
const MQTT_PASS = process.env.MQTT_PASS || '';
const client = mqtt.connect('mqtt://' + MQTT_HOST + ':' + MQTT_PORT, {
  clientId: 'contvas-app-' + Math.random().toString(16).slice(2, 10),
  reconnectPeriod: 5000,
  keepalive: 60,
  ...(MQTT_USER ? { username: MQTT_USER, password: MQTT_PASS } : {}),
});

client.on('connect', () => {
  estado.conectado = true;
  estado.erroMqtt = null;
  console.log('[MQTT] conectado em', estado.broker);
  client.subscribe(TOPIC_DADOS, { qos: 0 }, (err) => {
    if (err) console.log('[MQTT] falha ao assinar:', err.message);
    else console.log('[MQTT] assinando', TOPIC_DADOS);
  });
});

client.on('reconnect', () => console.log('[MQTT] reconectando...'));
client.on('close', () => { estado.conectado = false; });
client.on('error', (err) => {
  estado.erroMqtt = err.message;
  console.log('[MQTT] erro:', err.message);
});

// ---------- Historico (em memoria + arquivo) ----------
const DATA_DIR = process.env.DATA_DIR || __dirname;
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { /* volume ja existe */ }
// --- Plataforma de expansão: dispositivos / dashboards / sites ---
// (compartilham DATA_DIR se definido; senão, vão para ./data)
const EXPAND_DIR = path.join(DATA_DIR, '_config');
const dispositivosReg = criarDispositivos({
  dataDir: EXPAND_DIR,
  sitePadrao: process.env.SITE_PADRAO || 'default',
  dispositivoPadrao: {
    id: process.env.DISPOSITIVO_ID || 'principal',
    nome: 'Hidrômetro principal',
    tipo: 'hidrometro',
    site: process.env.SITE_PADRAO || 'default',
    barramento: 'mqtt-padrao',
    endereco: TOPIC_BASE,
    ativo: true,
  },
  barramentoPadrao: {
    id: 'mqtt-padrao',
    tipo: 'mqtt',
    nome: 'Broker MQTT principal',
    parametros: { host: MQTT_HOST, porta: MQTT_PORT, topico_base: TOPIC_BASE },
    ativo: true,
  },
});
const dashboardsReg = criarDashboards({ dataDir: EXPAND_DIR });
const sitesReg = criarSites({ dataDir: EXPAND_DIR, padrao: process.env.SITE_PADRAO || 'default' });
console.log('[EXPAND] dispositivos/dashboards/sites carregados de', EXPAND_DIR);

// Watchdog de dispositivos offline (marca e emite evento "dispositivo:offline")
const DISP_OFFLINE_MS = Number(process.env.DISP_OFFLINE_MS || 5 * 60 * 1000);
setInterval(() => {
  try {
    const offs = dispositivosReg.offlineApos(DISP_OFFLINE_MS);
    for (const o of offs) eventos.emit('dispositivo:offline', o);
  } catch (e) { console.log('[DISP] watchdog falhou:', e.message); }
}, 60 * 1000).unref();

// Quando chega uma leitura pelo MQTT, registra no dispositivo padrão
eventos.on('leitura:principal', (ev) => {
  try {
    if (!ev || !ev.dados) return;
    dispositivosReg.registrarLeitura('principal', ev.dados, { origem: ev.origem || 'mqtt' });
  } catch (e) { console.log('[DISP] registrarLeitura falhou:', e.message); }
});

const HIST_FILE = process.env.HIST_FILE || path.join(DATA_DIR, 'historico.json');
const HIST_MAX = Number(process.env.HIST_MAX || 5000);          // pontos guardados
const HIST_MIN_INTERVAL_MS = Number(process.env.HIST_MIN_INTERVAL_MS || 5000);
const historico = [];   // { t: epoch_ms, vazao, total, temp, umid, pres, rssi }
let lastHistMs = 0;

try {
  if (fs.existsSync(HIST_FILE)) {
    const arr = JSON.parse(fs.readFileSync(HIST_FILE, 'utf8'));
    if (Array.isArray(arr)) historico.push(...arr);
    console.log('[HIST] carregado', historico.length, 'pontos');
  }
} catch (e) {
  console.log('[HIST] falha ao carregar:', e.message);
}

// ---------- Agregacao: dias e horas do dia (consumo em litros) ----------
// consumo = delta do contador total_l entre leituras consecutivas.
// diario: { 'YYYY-MM-DD': { litros, leituras, primeiro, ultimo } }
const DIARIO_FILE = process.env.DIARIO_FILE || path.join(DATA_DIR, 'diario.json');
const diario = {};            // acumulado por dia (persistido)
const porHora = {};           // 'YYYY-MM-DD' -> [24] litros por hora (em memoria)
let ultimoTotalL = null;      // ultima leitura de total_l (para delta)
let ultimoTotalT = 0;
let diarioDirty = false;

try {
  if (fs.existsSync(DIARIO_FILE)) {
    const obj = JSON.parse(fs.readFileSync(DIARIO_FILE, 'utf8'));
    if (obj && typeof obj === 'object') Object.assign(diario, obj);
    console.log('[DIARIO] carregado', Object.keys(diario).length, 'dias');
  }
} catch (e) {
  console.log('[DIARIO] falha ao carregar:', e.message);
}

function salvarDiario() {
  if (!diarioDirty) return;
  diarioDirty = false;
  fs.writeFile(DIARIO_FILE, JSON.stringify(diario), (err) => {
    if (err) console.log('[DIARIO] falha ao salvar:', err.message);
  });
}

function diaISO(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function registrarConsumo(totalL, now) {
  if (totalL === null || isNaN(totalL)) return;
  // primeira leitura: so guarda a referencia
  if (ultimoTotalL === null) { ultimoTotalL = totalL; ultimoTotalT = now; return; }

  let delta = totalL - ultimoTotalL;
  // contador reiniciou (reset do ESP) -> nao inventa litros
  if (delta < 0) { ultimoTotalL = totalL; ultimoTotalT = now; return; }
  // variacao pequena demais (ruido) -> ignora
  if (delta < 0.0005) { ultimoTotalL = totalL; return; }

  const dia = diaISO(now);
  if (!diario[dia]) diario[dia] = { litros: 0, leituras: 0, primeiro: now, ultimo: now };
  diario[dia].litros += delta;
  diario[dia].leituras++;
  diario[dia].ultimo = now;
  diarioDirty = true;

  if (!porHora[dia]) porHora[dia] = new Array(24).fill(0);
  porHora[dia][new Date(now).getHours()] += delta;

  ultimoTotalL = totalL;
  ultimoTotalT = now;
}

let histDirty = false;
function salvarHistorico() {
  if (!histDirty) return;
  histDirty = false;
  fs.writeFile(HIST_FILE, JSON.stringify(historico), (err) => {
    if (err) console.log('[HIST] falha ao salvar:', err.message);
  });
}
setInterval(salvarHistorico, 15000);
setInterval(salvarDiario, 15000);
process.on('SIGINT', () => {
  histDirty = true; diarioDirty = true;
  salvarHistorico(); salvarDiario();
  process.exit(0);
});
process.on('SIGTERM', () => {
  histDirty = true; diarioDirty = true;
  salvarHistorico(); salvarDiario();
  process.exit(0);
});

function registrarHistorico(dados) {
  const now = Date.now();
  if (now - lastHistMs < HIST_MIN_INTERVAL_MS) return;
  lastHistMs = now;
  const n = (v) => (v === undefined || v === null) ? null : Number(v);
  historico.push({
    t: now,
    vazao: n(dados.vazao_lpm),
    total: n(dados.total_l),
    temp:  n(dados.temp_c),
    umid:  n(dados.umid_pct),
    pres:  n(dados.pres_hpa),
    rssi:  n(dados.rssi),
  });
  if (historico.length > HIST_MAX) historico.splice(0, historico.length - HIST_MAX);
  histDirty = true;

  registrarConsumo(n(dados.total_l), now);

  // ---- Alarme de vazao anormal / provavel rompimento ----
  try {
    const r = alarme.processar({
      t: now,
      vazao: n(dados.vazao_lpm),
      total: n(dados.total_l),
      r24: litros24h(now),
    });
    estado.alarme = r;
    if (r.nivel !== ultimoNivelAlarme) {
      ultimoNivelAlarme = r.nivel;
      console.log('[ALARME] nivel ->', r.nivel.toUpperCase(), '|', r.motivo);
    }
    publicarAlarme(r);
  } catch (e) {
    console.log('[ALARME] falha ao processar:', e.message);
  }
}

// Litros consumidos nas ultimas 24h (soma dos deltas do contador)
function litros24h(now) {
  const corte = now - 24 * 60 * 60 * 1000;
  let soma = 0;
  for (let i = historico.length - 1; i >= 0; i--) {
    const p = historico[i];
    if (p.t < corte) break;
    const ant = historico[i - 1];
    if (ant && ant.total !== null && p.total !== null && p.total >= ant.total) {
      soma += p.total - ant.total;
    }
  }
  return soma;
}

// Publica o estado do alarme no topico MQTT (ESP32 principal + replicas)
function publicarAlarme(r) {
  estado.alarme = r;
  if (!client.connected) return;
  const payload = JSON.stringify({
    nivel: r.nivel,
    motivo: r.motivo,
    evento: r.evento ? { desde: r.evento.desde, vazaoPico: r.evento.vazaoPico } : null,
  });
  client.publish(TOPIC_ALARME, payload, { qos: 0, retain: true }, (err) => {
    if (err) console.log('[ALARME] falha ao publicar:', err.message);
  });
}

client.on('message', (topic, payload) => {
  if (topic !== TOPIC_DADOS) return;
  const texto = payload.toString();
  try {
    const obj = JSON.parse(texto);
    estado.dados = obj;
    estado.ultimaMensagem = new Date().toISOString();
    registrarHistorico(obj);
    // emite evento no barramento + registra no dispositivo correspondente
    eventos.emit('leitura', { dispositivo: 'principal', dados: obj, origem: 'mqtt' });
    eventos.emit('leitura:principal', { dados: obj, origem: 'mqtt' });
    console.log('[MQTT] dados:', texto);
  } catch (e) {
    console.log('[MQTT] mensagem nao-JSON ignorada:', texto);
  }
});

// ---------- HTTP ----------
const app = express();
app.use(express.json());
// HTML/SW sempre revalidam (evita navegador/telefone servir versao antiga)
app.use((req, res, next) => {
  if (req.path === '/' || req.path.endsWith('.html') || req.path.endsWith('sw.js')) {
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

// Liveness para Docker/Easypanel/Uptime: responde 200 se o processo esta de pe.
// Nao exige MQTT conectado (o broker pode estar reiniciando sem derrubar o app).
app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    uptime: Math.round(process.uptime()),
    mqtt: !!estado.conectado,
    broker: estado.broker,
  });
});

// Estado atual (o navegador consulta periodicamente)
app.get('/api/estado', (_req, res) => {
  res.json(estado);
});

// ============================================================
//  PLATAFORMA DE EXPANSÃO — endpoints genéricos
//  /api/site        identidade visual do site (multi-cliente)
//  /api/dispositivos /api/barramentos  cadastro de dispositivos/redes
//  /api/dashboard   dashboards configuráveis (widgets JSON)
//  /api/eventos     métricas do barramento (debug)
// ============================================================

// Identidade do site que deve ser exibida (por ?site= / X-Site / Host / padrão)
app.get('/api/site', (req, res) => {
  const s = sitesReg.resolver(req);
  if (!s) return res.status(404).json({ ok: false, erro: 'site não encontrado' });
  res.json({ ok: true, ...s });
});

// CRUD de sites (multi-cliente com logo/cores/nome)
app.get('/api/sites', (_req, res) => {
  res.json({ ok: true, sites: sitesReg.listar() });
});
app.post('/api/sites', (req, res) => {
  try { res.json({ ok: true, site: sitesReg.criar(req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.put('/api/sites/:id', (req, res) => {
  try { res.json({ ok: true, site: sitesReg.atualizar(req.params.id, req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.delete('/api/sites/:id', (req, res) => {
  try { res.json({ ok: sitesReg.remover(req.params.id) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});

// Catálogo de tipos/barramentos (para formulários)
app.get('/api/catalogo', (_req, res) => {
  res.json({ ok: true, tipos: dispositivosReg.TIPOS, barramentos: dispositivosReg.BARRAMENTOS, widgets: dashboardsReg.TIPOS_WIDGET });
});

// CRUD de barramentos (MQTT, RS485, LoRa, Mesh, HTTP, serial...)
app.get('/api/barramentos', (_req, res) => {
  res.json({ ok: true, barramentos: dispositivosReg.listarBarramentos() });
});
app.post('/api/barramentos', (req, res) => {
  try { res.json({ ok: true, barramento: dispositivosReg.criarBarramento(req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.put('/api/barramentos/:id', (req, res) => {
  try { res.json({ ok: true, barramento: dispositivosReg.atualizarBarramento(req.params.id, req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.delete('/api/barramentos/:id', (req, res) => {
  try { res.json({ ok: dispositivosReg.removerBarramento(req.params.id) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});

// CRUD de dispositivos (sensores, hidrômetros, relés, bombas, ESP32...)
app.get('/api/dispositivos', (req, res) => {
  res.json({ ok: true, dispositivos: dispositivosReg.listarDispositivos(req.query || {}) });
});
app.post('/api/dispositivos', (req, res) => {
  try { res.json({ ok: true, dispositivo: dispositivosReg.criarDispositivo(req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.put('/api/dispositivos/:id', (req, res) => {
  try { res.json({ ok: true, dispositivo: dispositivosReg.atualizarDispositivo(req.params.id, req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.delete('/api/dispositivos/:id', (req, res) => {
  try { res.json({ ok: dispositivosReg.removerDispositivo(req.params.id) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});

// Ingestão genérica de leituras (qualquer barramento: RS485, LoRa, Mesh, HTTP...)
// POST /api/dispositivos/:id/leitura  { ...dados }
// POST /api/ingestao { dispositivo, barramento, dados }  (gateway/ponte única)
app.post('/api/dispositivos/:id/leitura', (req, res) => {
  const r = dispositivosReg.registrarLeitura(req.params.id, req.body || {}, { origem: 'http' });
  if (!r) return res.status(404).json({ ok: false, erro: 'dispositivo não encontrado' });
  eventos.emit('leitura', { dispositivo: r.id, dados: req.body || {}, origem: 'http' });
  res.json({ ok: true, id: r.id, vistoEm: r.estado.vistoEm });
});
app.post('/api/ingestao', (req, res) => {
  const { dispositivo, barramento, dados } = req.body || {};
  if (!dispositivo) return res.status(400).json({ ok: false, erro: 'informe dispositivo' });
  const r = dispositivosReg.registrarLeitura(dispositivo, dados || {}, { origem: barramento || 'ingestao' });
  if (!r) return res.status(404).json({ ok: false, erro: 'dispositivo não encontrado: ' + dispositivo });
  eventos.emit('leitura', { dispositivo: r.id, dados: dados || {}, origem: barramento || 'ingestao' });
  res.json({ ok: true, id: r.id, vistoEm: r.estado.vistoEm });
});

// Dashboards configuráveis
app.get('/api/dashboards', (_req, res) => {
  res.json({ ok: true, dashboards: dashboardsReg.listar() });
});
app.post('/api/dashboards', (req, res) => {
  try { res.json({ ok: true, dashboard: dashboardsReg.criar(req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.put('/api/dashboards/:id', (req, res) => {
  try { res.json({ ok: true, dashboard: dashboardsReg.atualizar(req.params.id, req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.delete('/api/dashboards/:id', (req, res) => {
  try { res.json({ ok: dashboardsReg.remover(req.params.id) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.post('/api/dashboards/:id/widgets', (req, res) => {
  try { res.json({ ok: true, widget: dashboardsReg.adicionarWidget(req.params.id, req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.put('/api/dashboards/:id/widgets/:wid', (req, res) => {
  try { res.json({ ok: true, widget: dashboardsReg.atualizarWidget(req.params.id, req.params.wid, req.body || {}) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});
app.delete('/api/dashboards/:id/widgets/:wid', (req, res) => {
  try { res.json({ ok: dashboardsReg.removerWidget(req.params.id, req.params.wid) }); }
  catch (e) { res.status(400).json({ ok: false, erro: e.message }); }
});

// Dashboard resolvido (widgets + valores atuais) p/ o site/domínio atual
// GET /api/dashboard            -> dashboard padrão (ou do site no Host/?site)
// GET /api/dashboard?id=xxx     -> dashboard específico
function ctxDashboard () {
  return {
    leituraDe (id) {
      if (id === 'principal') return estado.dados || {};
      const d = dispositivosReg.obterDispositivo(id);
      return (d && d.estado && d.estado.ultimaLeitura) || {};
    },
    historicoDe (canal) {
      const mapa = { vazao_lpm: 'vazao', total_l: 'total', temp_c: 'temp', umid_pct: 'umid', pres_hpa: 'pres', rssi: 'rssi' };
      const k = mapa[canal] || canal;
      return historico.map((p) => ({ t: p.t, v: p[k] }));
    },
    apiLocal (caminho) {
      // resolve apenas o que o dashboard precisa para tipos 'barra'
      try {
        if (String(caminho).startsWith('/api/consumo/horas')) {
          const n = Number((caminho.match(/\d+/) || [7])[0] || 7);
          return respostaConsumoHoras(n);
        }
      } catch (e) { /* ignora */ }
      return null;
    },
  };
}

// Helpers para não duplicar a lógica de /api/consumo/horas
function respostaConsumoHoras (nDias) {
  const dias = Object.keys(diario).sort().slice(-nDias);
  const soma = new Array(24).fill(0);
  for (const dia of dias) {
    const h = porHora[dia] || [];
    for (let i = 0; i < 24; i++) soma[i] += (h[i] || 0);
  }
  return {
    diasConsiderados: dias.length,
    horas: soma.map((v, i) => ({ hora: i, litros: Number(v.toFixed(4)) })),
  };
}

app.get('/api/dashboard', (req, res) => {
  const site = sitesReg.resolver(req);
  const alvo = req.query.id
    ? dashboardsReg.obter(String(req.query.id))
    : dashboardsReg.buscarPorSite((site && site.site) || 'default', null);
  if (!alvo) return res.status(404).json({ ok: false, erro: 'sem dashboard configurado' });
  res.json({ ok: true, dashboard: dashboardsReg.montarResposta(alvo.id, ctxDashboard()) });
});

// Diagnóstico do barramento de eventos
app.get('/api/eventos', (_req, res) => {
  res.json({ ok: true, ...eventos.stats() });
});

// Estado do alarme de vazao anormal / provavel rompimento
app.get('/api/alarme', (_req, res) => {
  res.json({ ok: true, ...(estado.alarme || alarme.estadoAtual('verde', Date.now(), 'sem dados')) });
});

// Reconhece/limpa o evento ativo (ex.: apos atendimento do vazamento)
app.post('/api/alarme/reconhecer', (_req, res) => {
  const r = alarme.reconhecer();
  estado.alarme = r;
  ultimoNivelAlarme = 'verde';
  publicarAlarme(r);
  res.json({ ok: true, ...r });
});

// ---------- Consumo por dia / semana / hora do dia ----------
// GET /api/consumo/dias?desde=YYYY-MM-DD&ate=YYYY-MM-DD
app.get('/api/historico', (req, res) => {
  const min = Number(req.query.min || 0);
  let pontos = historico;
  if (min > 0) {
    const corte = Date.now() - min * 60000;
    pontos = historico.filter((p) => p.t >= corte);
  }
  res.json({ ok: true, total: pontos.length, pontos });
});

// Calcula a curva normal a partir do diario + historico e disponibiliza
// no estado assim que o servidor sobe.
function atualizarCurvaAlarme() {
  try {
    const c = alarme.recalcularCurva(diario, historico);
    estado.alarme = alarme.estadoAtual(ultimoNivelAlarme, Date.now(), 'curva atualizada');
    estado.alarme.curva = { ...estado.alarme.curva, ...c };
    publicarAlarme(estado.alarme);
  } catch (e) {
    console.log('[ALARME] falha ao recalcular curva:', e.message);
  }
}
atualizarCurvaAlarme();
setInterval(atualizarCurvaAlarme, 10 * 60 * 1000); // recalcula a cada 10 min

// ---------- Endpoints de SIMULACAO (somente com SIM=1) ----------
if (process.env.SIM === '1') {
  // injeta uma leitura como se fosse o ESP, passando pelo mesmo processamento
  app.post('/api/sim/leitura', (req, res) => {
    const b = req.body || {};
    const dados = {
      vazao_lpm: Number(b.vazao_lpm) || 0,
      total_l: Number(b.total_l) || 0,
      temp_c: 25, umid_pct: 50, pres_hpa: 1000,
      hora: '00:00:00', rssi: -60, ip: 'sim',
    };
    estado.dados = dados;
    estado.ultimaMensagem = new Date().toISOString();
    lastHistMs = 0;                    // forca registrar no historico
    registrarHistorico(dados);
    res.json({ ok: true, ...(estado.alarme || {}) });
  });

  // injeta um dia de consumo no diario (para montar o aprendizado)
  app.post('/api/sim/dia', (req, res) => {
    const { dia, litros } = req.body || {};
    if (!dia || !Number.isFinite(Number(litros))) {
      return res.status(400).json({ ok: false, erro: 'dia e litros obrigatorios' });
    }
    diario[dia] = { litros: Number(litros), leituras: 1, primeiro: Date.now(), ultimo: Date.now() };
    diarioDirty = true;
    atualizarCurvaAlarme();
    res.json({ ok: true, dia, litros: Number(litros) });
  });

  // reseta o diario simulado (e o historico/window do alarme)
  app.post('/api/sim/reset', (_req, res) => {
    for (const k of Object.keys(diario)) delete diario[k];
    diarioDirty = true;
    historico.length = 0;
    histDirty = true;
    ultimoNivelAlarme = 'verde';
    atualizarCurvaAlarme();
    res.json({ ok: true });
  });
}

// ---------- Consumo por dia / semana / hora do dia ----------
// GET /api/consumo/dias?desde=YYYY-MM-DD&ate=YYYY-MM-DD
app.get('/api/consumo/dias', (req, res) => {
  const desde = String(req.query.desde || '');
  const ate = String(req.query.ate || '');
  const out = [];
  for (const dia of Object.keys(diario).sort()) {
    if (desde && dia < desde) continue;
    if (ate && dia > ate) continue;
    out.push({ dia, litros: Number(diario[dia].litros.toFixed(4)) });
  }
  res.json({ ok: true, dias: out });
});

// GET /api/consumo/horas?dias=7  -> litros por hora do dia (0..23), media diaria
app.get('/api/consumo/horas', (req, res) => {
  const nDias = Number(req.query.dias || 7);
  const dias = Object.keys(diario).sort().slice(-nDias);
  const soma = new Array(24).fill(0);
  for (const dia of dias) {
    const h = porHora[dia] || [];
    for (let i = 0; i < 24; i++) soma[i] += (h[i] || 0);
  }
  const horas = soma.map((v, i) => ({ hora: i, litros: Number(v.toFixed(4)) }));
  let pico = { hora: 0, litros: 0 };
  for (const h of horas) if (h.litros > pico.litros) pico = h;
  res.json({
    ok: true,
    diasConsiderados: dias.length,
    horas,
    picoHora: pico.litros > 0 ? pico.hora : null,
    picoLitros: Number(pico.litros.toFixed(4)),
  });
});

// GET /api/relatorio/semanal?semana=YYYY-MM-DD  (semana comecando segunda-feira)
app.get('/api/relatorio/semanal', (req, res) => {
  const alvo = req.query.semana ? new Date(req.query.semana + 'T12:00:00') : new Date();
  // ajusta para a segunda-feira da semana do dia alvo (getDay: 0=domingo)
  const d = new Date(alvo.getFullYear(), alvo.getMonth(), alvo.getDate());
  const dow = (d.getDay() + 6) % 7;         // 0=segunda .. 6=domingo
  d.setDate(d.getDate() - dow);
  const dias = [];
  let totalSemana = 0;
  for (let i = 0; i < 7; i++) {
    const dt = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    const iso = diaISO(dt.getTime());
    const litros = diario[iso] ? diario[iso].litros : 0;
    totalSemana += litros;
    dias.push({
      dia: iso,
      diaSemana: ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'][i],
      litros: Number(litros.toFixed(4)),
    });
  }
  const media = totalSemana / 7;
  const maior = dias.reduce((a, b) => (b.litros > a.litros ? b : a), dias[0]);
  res.json({
    ok: true,
    inicio: diaISO(d.getTime()),
    fim: diaISO(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 6).getTime()),
    total: Number(totalSemana.toFixed(4)),
    mediaDia: Number(media.toFixed(4)),
    maiorDia: maior,
    dias,
  });
});

// Monta o relatorio completo de uma semana (usado no PDF/CSV)
function montarRelatorioSemana(semanaStr) {
  const alvo = semanaStr ? new Date(semanaStr + 'T12:00:00') : new Date();
  const d = new Date(alvo.getFullYear(), alvo.getMonth(), alvo.getDate());
  const dow = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - dow);
  const dias = [];
  const somaHoras = new Array(24).fill(0);
  let totalSemana = 0;

  for (let i = 0; i < 7; i++) {
    const dt = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    const iso = diaISO(dt.getTime());
    const litros = diario[iso] ? diario[iso].litros : 0;
    totalSemana += litros;
    dias.push({
      dia: iso,
      diaSemana: ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'][i],
      litros: Number(litros.toFixed(4)),
    });
    const h = porHora[iso] || [];
    for (let k = 0; k < 24; k++) somaHoras[k] += (h[k] || 0);
  }

  const horas = somaHoras.map((v, i) => ({ hora: i, litros: Number(v.toFixed(4)) }));
  let pico = { hora: 0, litros: 0 };
  for (const h of horas) if (h.litros > pico.litros) pico = h;
  const maior = dias.reduce((a, b) => (b.litros > a.litros ? b : a), dias[0]);

  return {
    ok: true,
    geradoEm: new Date().toISOString(),
    inicio: diaISO(d.getTime()),
    fim: diaISO(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 6).getTime()),
    total: Number(totalSemana.toFixed(4)),
    mediaDia: Number((totalSemana / 7).toFixed(4)),
    maiorDia: maior,
    dias,
    horas,
    picoHora: pico.litros > 0 ? pico.hora : null,
    picoLitros: Number(pico.litros.toFixed(4)),
  };
}

// GET /api/relatorio/completo?semana=YYYY-MM-DD
app.get('/api/relatorio/completo', (req, res) => {
  res.json(montarRelatorioSemana(req.query.semana ? String(req.query.semana) : null));
});

// GET /api/relatorio/csv?semana=YYYY-MM-DD  -> baixa em CSV (Excel)
app.get('/api/relatorio/csv', (req, res) => {
  const r = montarRelatorioSemana(req.query.semana ? String(req.query.semana) : null);
  const linhas = [];
  linhas.push('CONTROL_VAS - Relatorio de consumo de agua');
  linhas.push('Semana,' + r.inicio + ' a ' + r.fim);
  linhas.push('');
  linhas.push('Consumo por dia');
  linhas.push('Dia,Dia da semana,Litros');
  for (const d of r.dias) linhas.push(d.dia + ',' + d.diaSemana + ',' + String(d.litros).replace('.', ','));
  linhas.push('TOTAL,,' + String(r.total).replace('.', ','));
  linhas.push('Media por dia,,' + String(r.mediaDia).replace('.', ','));
  linhas.push('');
  linhas.push('Consumo por hora do dia (litros)');
  linhas.push('Hora,Litros');
  for (const h of r.horas) {
    linhas.push(String(h.hora).padStart(2, '0') + 'h,' + String(h.litros).replace('.', ','));
  }
  linhas.push('');
  linhas.push('Horario de pico,' + (r.picoHora === null ? 'sem dados' : String(r.picoHora).padStart(2, '0') + 'h'));
  linhas.push('Litros no pico,' + String(r.picoLitros).replace('.', ','));
  linhas.push('');
  linhas.push('Gerado em,' + r.geradoEm);

  const csv = '\uFEFF' + linhas.join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="relatorio_semanal_' + r.inicio + '.csv"');
  res.send(csv);
});

// Comandos -> publica no ESP
app.post('/api/comando', (req, res) => {
  const { comando, valor } = req.body || {};
  if (!client.connected) {
    return res.status(503).json({ ok: false, erro: 'MQTT desconectado' });
  }

  if (comando === 'reset') {
    client.publish(TOPIC_RESET, '1', { qos: 0 }, (err) => {
      if (err) return res.status(500).json({ ok: false, erro: err.message });
      res.json({ ok: true, topic: TOPIC_RESET, valor: '1' });
    });
    return;
  }

  if (comando === 'wifi') {
    if (!valor || !String(valor).includes('|')) {
      return res.status(400).json({ ok: false, erro: 'Formato esperado: SSID|SENHA' });
    }
    client.publish(TOPIC_WIFI, String(valor), { qos: 0 }, (err) => {
      if (err) return res.status(500).json({ ok: false, erro: err.message });
      res.json({ ok: true, topic: TOPIC_WIFI });
    });
    return;
  }

  res.status(400).json({ ok: false, erro: 'Comando desconhecido: ' + comando });
});

// Comando genérico por dispositivo (expansão: relé, bomba, ESP32 em outro
// barramento...). Aqui o comando é registrado; drivers específicos podem
// ouvir o evento "comando" e despachar via RS485/LoRa/Mesh/HTTP.
// POST /api/dispositivos/:id/comando  { comando, valor }
app.post('/api/dispositivos/:id/comando', (req, res) => {
  const d = dispositivosReg.obterDispositivo(req.params.id);
  if (!d) return res.status(404).json({ ok: false, erro: 'dispositivo não encontrado' });
  const { comando, valor } = req.body || {};
  if (!comando) return res.status(400).json({ ok: false, erro: 'informe comando' });
  const permitidos = d.comandos || [];
  if (permitidos.length && !permitidos.includes(comando)) {
    return res.status(400).json({ ok: false, erro: 'comando não suportado: ' + comando, permitidos });
  }
  dispositivosReg.registrarComando(d.id, comando, valor);
  eventos.emit('comando', { dispositivo: d.id, comando, valor: valor ?? null });
  // compat: dispositivos no barramento MQTT padrão ainda usam /api/comando
  res.json({ ok: true, dispositivo: d.id, comando, valor: valor ?? null });
});

// ---------- Start ----------
const ips = [];
const ifs = os.networkInterfaces();
for (const nome of Object.keys(ifs)) {
  for (const i of ifs[nome] || []) {
    if (i.family === 'IPv4' && !i.internal) ips.push(i.address);
  }
}

http.createServer(app).listen(PORT, '0.0.0.0', () => {
  console.log('=========================================');
  console.log('  CONTROL_VAS - App web rodando');
  console.log('  Local:   http://localhost:' + PORT);
  for (const ip of ips) console.log('  Celular: http://' + ip + ':' + PORT);
  if (tlsOptions) {
    https.createServer(tlsOptions, app).listen(HTTPS_PORT, '0.0.0.0', () => {
      console.log('  HTTPS:   https://localhost:' + HTTPS_PORT);
      for (const ip of ips) console.log('  HTTPS:   https://' + ip + ':' + HTTPS_PORT);
      console.log('  (use HTTPS no celular para "Instalar app")');
    });
  } else {
    console.log('  HTTPS:   desativado (adicione certs/key.pem e certs/cert.pem)');
  }
  console.log('  MQTT:    ' + estado.broker + '  topico ' + TOPIC_DADOS);
  console.log('=========================================');
});
